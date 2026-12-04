import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import express from 'express';
import os from 'os';
import { spawnSync } from 'child_process';
import { createApp } from './app.js';
import * as db from '../src/db.js';
import { assertValidEnvironment } from '../src/config.js';
import { resolveYtdlpBinary, initCookiesFromEnv } from './services/ytdlp.js';
import { sweepExpiredJobs } from './services/jobManager.js';
import { assertDataDirWritable } from './services/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Helper to load .env into process.env if not already set
function loadLocalEnv() {
  const envPath = path.resolve(rootDir, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx !== -1) {
        const key = line.slice(0, eqIdx).trim();
        const val = line.slice(eqIdx + 1).trim();
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

// Helper to retrieve active local IPv4 address for Wi-Fi/LAN access
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        candidates.push({ name, address: iface.address });
      }
    }
  }
  const preferred = candidates.find(c => /wi-?fi|ethernet|en\d|wlan/i.test(c.name))
    || candidates.find(c => c.address.startsWith('192.168.') || c.address.startsWith('10.'))
    || candidates[0];
  return preferred ? preferred.address : null;
}

export async function startServer() {
  // 1. Load local environment configuration
  loadLocalEnv();

  // 1a. Verify DATA_DIR permissions
  assertDataDirWritable();

  // 1b. Initialize cookies from YTDLP_COOKIES_B64 if provided
  initCookiesFromEnv();

  // 2. Validate environment configuration
  assertValidEnvironment(process.env);

  // 3. Initialize SQLite database schema
  await db.initDatabase();
  console.log(`[ClapClip Server] SQLite database initialized at: ${db.getDatabasePath()}`);

  // 3a. Clean up any orphaned temp job folders from previous crashed sessions
  try {
    const cleaned = sweepExpiredJobs(Date.now() + 31 * 60 * 1000);
    if (cleaned > 0) {
      console.log(`[ClapClip Server] Cleaned up ${cleaned} orphaned temp job folder(s) from previous session.`);
    }
  } catch (sweepErr) {
    console.warn(`[ClapClip Server] Warning during startup temp cleanup: ${sweepErr.message}`);
  }

  // 3b. Log yt-dlp version at startup
  try {
    const ytdlpBin = await resolveYtdlpBinary();
    const verProc = spawnSync(ytdlpBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
    const ytdlpVer = (verProc.stdout || '').trim();
    console.log(`[ClapClip Server] yt-dlp version: ${ytdlpVer || 'unknown'} (${ytdlpBin})`);
  } catch (ytdlpErr) {
    console.warn(`[ClapClip Server] Warning: Could not determine yt-dlp version: ${ytdlpErr.message}`);
  }

  // 4. Create base Express app with middleware and routes
  const app = createApp();

  const isProduction = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(rootDir, 'dist');

  // 5. Frontend Serving
  if (!isProduction && fs.existsSync(path.resolve(rootDir, 'vite.config.js'))) {
    // In development mode, mount Vite middleware for instant HMR
    console.log('[ClapClip Server] Starting in DEVELOPMENT mode with Vite middleware...');
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: rootDir,
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    // In production mode, serve compiled static dist/ assets
    console.log(`[ClapClip Server] Starting in PRODUCTION mode serving from: ${distPath}`);
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.use((req, res, next) => {
        if (req.method === 'GET' && !req.path.startsWith('/api')) {
          return res.sendFile(path.resolve(distPath, 'index.html'));
        }
        next();
      });
    } else {
      console.warn('[ClapClip Server] WARNING: dist/ directory not found. Run "npm run build" first.');
    }
  }

  // 6. Listen on configured port
  const port = parseInt(process.env.PORT, 10) || 5173;
  const host = process.env.HOST || '0.0.0.0';

  const server = app.listen(port, host, () => {
    const localIp = getLocalIpAddress();
    console.log(`\n==================================================`);
    console.log(`  CLAPCLIP STUDIO SERVER RUNNING`);
    console.log(`  Local:   http://localhost:${port}/`);
    if (localIp) {
      console.log(`  Network: http://${localIp}:${port}/  (Open on phone over same Wi-Fi)`);
    }
    console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`==================================================\n`);
  });

  // Disable HTTP request/socket/headers timeouts so arbitrarily long clip downloads & streams never abort mid-flight
  server.timeout = 0;
  server.requestTimeout = 0;
  server.headersTimeout = 0;

  // 7. Graceful shutdown handler
  const shutdown = async (signal) => {
    console.log(`\n[ClapClip Server] Received ${signal}. Initiating graceful shutdown...`);
    server.close(async () => {
      await db.closeDb();
      console.log('[ClapClip Server] Database connection closed. Shutdown complete.');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, server };
}

// Auto-run if executed directly as script
const isDirectRun = process.argv[1] && (
  process.argv[1].endsWith('server\\index.js') ||
  process.argv[1].endsWith('server/index.js')
);

if (isDirectRun) {
  startServer().catch(err => {
    console.error('[ClapClip Server] Startup failed:', err);
    process.exit(1);
  });
}

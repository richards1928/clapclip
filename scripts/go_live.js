import { spawn, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

/**
 * Extracts a Cloudflare Quick Tunnel URL (https://*.trycloudflare.com) from text output.
 */
export function parseTunnelUrl(text) {
  if (!text || typeof text !== 'string') return null;
  const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/i);
  return match ? match[0] : null;
}

/**
 * Updates the /api/:path* rewrite destination in vercel.json.
 * Returns { changed: boolean, config: object }.
 */
export function updateVercelRewrite(vercelPath, newTunnelUrl) {
  if (!fs.existsSync(vercelPath)) {
    throw new Error(`vercel.json not found at: ${vercelPath}`);
  }
  const raw = fs.readFileSync(vercelPath, 'utf8');
  const config = JSON.parse(raw);
  if (!Array.isArray(config.rewrites)) {
    config.rewrites = [];
  }

  const cleanTunnel = newTunnelUrl.replace(/\/+$/, '');
  const targetDestination = `${cleanTunnel}/api/:path*`;

  const apiRewrite = config.rewrites.find(r => r.source === '/api/:path*');
  if (apiRewrite) {
    if (apiRewrite.destination === targetDestination) {
      return { changed: false, config };
    }
    apiRewrite.destination = targetDestination;
  } else {
    const spaIdx = config.rewrites.findIndex(r => r.source === '/(.*)');
    const newRule = { source: '/api/:path*', destination: targetDestination };
    if (spaIdx !== -1) {
      config.rewrites.splice(spaIdx, 0, newRule);
    } else {
      config.rewrites.unshift(newRule);
    }
  }

  fs.writeFileSync(vercelPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return { changed: true, config };
}

/**
 * Attempts to locate the cloudflared executable in PATH or standard install paths.
 */
export function findCloudflaredBinary() {
  if (process.env.CLOUDFLARED_PATH && fs.existsSync(process.env.CLOUDFLARED_PATH)) {
    return process.env.CLOUDFLARED_PATH;
  }

  // Check system PATH
  try {
    const cmd = process.platform === 'win32' ? 'where.exe cloudflared' : 'which cloudflared';
    const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) {
      const firstLine = out.split(/\r?\n/)[0].trim();
      if (fs.existsSync(firstLine)) return firstLine;
    }
  } catch (e) { /* ignore */ }

  // Check standard Windows install locations
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
      path.join(process.env.USERPROFILE || '', 'bin', 'cloudflared.exe'),
      path.join(process.env.USERPROFILE || '', 'go', 'bin', 'cloudflared.exe')
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand)) return cand;
    }
  }

  return null;
}

/**
 * Helper to load .env into a dictionary without overriding existing process.env
 */
function readEnvFile(envPath) {
  const env = {};
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx !== -1) {
        const k = line.slice(0, eqIdx).trim();
        const v = line.slice(eqIdx + 1).trim();
        env[k] = v;
      }
    }
  }
  return env;
}

/**
 * Commits vercel.json if changed and pushes to git remote to trigger Vercel deployment.
 */
export function gitCommitAndPush(workDir) {
  try {
    const status = execSync('git status --porcelain vercel.json', { cwd: workDir, encoding: 'utf8' }).trim();
    if (!status) {
      console.log('[go-live] vercel.json tunnel URL is unchanged. Skipping git commit.');
      return false;
    }
    console.log('[go-live] Staging and committing updated vercel.json...');
    execSync('git add vercel.json', { cwd: workDir, stdio: 'inherit' });
    execSync('git commit -m "chore: update tunnel URL"', { cwd: workDir, stdio: 'inherit' });

    console.log('[go-live] Pushing to remote to trigger automatic Vercel redeployment...');
    execSync('git push', { cwd: workDir, stdio: 'inherit' });
    console.log('[go-live] ✓ Git push complete. Vercel build triggered.');
    return true;
  } catch (err) {
    console.warn(`[go-live] Warning: git commit/push failed: ${err.message}`);
    console.warn('[go-live] Note: You can commit and push vercel.json manually to update Vercel.');
    return false;
  }
}

/**
 * Cleanly terminates a child process and all its children across Windows/Linux.
 */
function terminateProcess(proc) {
  if (!proc || !proc.pid) return;
  if (process.platform === 'win32') {
    try {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } catch (e) { /* ignore */ }
  } else {
    try {
      proc.kill('SIGINT');
    } catch (e) { /* ignore */ }
  }
}

/**
 * Main Go-Live runner
 */
async function runGoLive() {
  const envFromFile = readEnvFile(path.resolve(rootDir, '.env'));
  const port = process.env.PORT || envFromFile.PORT || 5173;
  const frontendUrl = process.env.FRONTEND_URL || envFromFile.FRONTEND_URL || 'https://clapclip-lordwillprovide.vercel.app';

  console.log('\n======================================================================');
  console.log('🚀 ClapClip Studio — Initializing Free Go-Live Quick Tunnel');
  console.log('======================================================================\n');

  // 1. Locate cloudflared binary
  const cloudflaredBin = findCloudflaredBinary();
  if (!cloudflaredBin) {
    console.error('❌ ERROR: cloudflared was not found in PATH or standard directories.');
    console.error('\nTo install cloudflared on Windows, open PowerShell and run:');
    console.error('  winget install --id Cloudflare.cloudflared');
    console.error('\nAfter installation finishes, restart your terminal and re-run:');
    console.error('  npm run go-live\n');
    process.exit(1);
  }

  console.log(`[go-live] Found cloudflared binary at: ${cloudflaredBin}`);
  console.log(`[go-live] Starting Cloudflare Quick Tunnel on http://localhost:${port}...`);

  // 2. Start cloudflared process and capture tunnel URL
  let cloudflaredProc = null;
  let serverProc = null;
  let isShuttingDown = false;

  const cleanup = () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log('\n\n🛑 Shutting down Cloudflare tunnel and backend server...');
    if (serverProc) terminateProcess(serverProc);
    if (cloudflaredProc) terminateProcess(cloudflaredProc);
    console.log('✅ Clean shutdown complete. Goodbye!\n');
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  if (process.platform === 'win32') {
    process.on('SIGBREAK', cleanup);
  }

  const tunnelUrl = await new Promise((resolve, reject) => {
    cloudflaredProc = spawn(cloudflaredBin, ['tunnel', '--url', `http://localhost:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let detected = null;
    let accumulated = '';

    const onData = (data) => {
      const str = data.toString();
      accumulated += str;
      if (!detected) {
        const found = parseTunnelUrl(str);
        if (found) {
          detected = found;
          resolve(found);
        }
      }
    };

    cloudflaredProc.stdout.on('data', onData);
    cloudflaredProc.stderr.on('data', onData);

    cloudflaredProc.on('error', (err) => {
      reject(new Error(`Failed to start cloudflared process: ${err.message}`));
    });

    cloudflaredProc.on('close', (code) => {
      if (!detected) {
        reject(new Error(`cloudflared exited unexpectedly with code ${code}.\n${accumulated.slice(-500)}`));
      }
    });

    // 45s connection timeout
    setTimeout(() => {
      if (!detected) {
        reject(new Error(`Timed out waiting for trycloudflare.com tunnel URL.\nOutput:\n${accumulated.slice(-500)}`));
      }
    }, 45000);
  }).catch((err) => {
    console.error(`\n❌ Failed to establish Cloudflare Tunnel: ${err.message}`);
    cleanup();
  });

  console.log(`[go-live] ✓ Tunnel established: ${tunnelUrl}`);

  // 3. Update vercel.json and git push if changed
  const vercelPath = path.resolve(rootDir, 'vercel.json');
  try {
    const { changed } = updateVercelRewrite(vercelPath, tunnelUrl);
    if (changed) {
      console.log(`[go-live] Updated vercel.json rewrite destination to: ${tunnelUrl}/api/:path*`);
      gitCommitAndPush(rootDir);
    } else {
      console.log('[go-live] vercel.json is already pointing to this tunnel destination.');
    }
  } catch (err) {
    console.warn(`[go-live] Could not update vercel.json automatically: ${err.message}`);
  }

  // 4. Start backend server with PUBLIC_BACKEND_URL set to tunnel URL
  console.log('[go-live] Starting production backend server...');
  const serverEnv = {
    ...process.env,
    ...envFromFile,
    PORT: String(port),
    NODE_ENV: 'production',
    PUBLIC_BACKEND_URL: tunnelUrl,
    ALLOWED_ORIGINS: frontendUrl
  };

  serverProc = spawn(process.execPath, [path.resolve(rootDir, 'server/index.js')], {
    cwd: rootDir,
    env: serverEnv,
    stdio: 'inherit'
  });

  serverProc.on('error', (err) => {
    console.error(`[go-live] Backend server error: ${err.message}`);
    cleanup();
  });

  serverProc.on('close', (code) => {
    console.log(`[go-live] Backend server exited with code ${code}.`);
    cleanup();
  });

  // 5. Print status banner clearly
  console.log('\n======================================================================');
  console.log('🎉 CLAPCLIP STUDIO IS GOING LIVE!');
  console.log('======================================================================');
  console.log(`📡 Cloudflare Tunnel URL: ${tunnelUrl}`);
  console.log(`🌐 Vercel Frontend URL:   ${frontendUrl}`);
  console.log('⚡ Deployment Status:     Live in about 1 minute after the Vercel deploy finishes.');
  console.log('💻 Host PC Power Note:    Keep this PC awake while running (prevent Windows sleep).');
  console.log('🛑 Stop Service:          Press Ctrl+C to stop both the tunnel and server cleanly.');
  console.log('======================================================================\n');
}

// Only auto-run if called directly from CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runGoLive().catch((err) => {
    console.error('\n❌ Fatal error in go-live:', err.message);
    process.exit(1);
  });
}

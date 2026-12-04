import { defineConfig, loadEnv } from 'vite';
import { createApp } from './server/app.js';
import * as db from './src/db.js';
import { assertValidEnvironment } from './src/config.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, val] of Object.entries(env)) {
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }

  return {
    server: {
      host: "0.0.0.0",
      port: Number(process.env.PORT) || 5173,
      strictPort: false
    },
    plugins: [
      {
        name: 'youtube-downloader-api',
        async configureServer(server) {
          // Assert environment configuration on startup
          assertValidEnvironment(process.env);

          // Initialize SQLite database
          await db.initDatabase();

          // Mount decoupled modular Express application
          const app = createApp();
          server.middlewares.use(app);

          // Disable HTTP timeouts on Vite dev server so long clip downloads never abort
          if (server.httpServer) {
            server.httpServer.timeout = 0;
            server.httpServer.requestTimeout = 0;
            server.httpServer.headersTimeout = 0;
          }
        }
      }
    ]
  };
});

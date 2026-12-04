import express from 'express';
import { securityHeaders } from './middleware/security.js';
import { sessionCookie } from './middleware/auth.js';
import { rateLimiter } from './middleware/rateLimit.js';
import { requestLogger } from './utils/logger.js';
import apiRouter from './routes/index.js';

import { AppError } from './utils/errors.js';

export function createApp() {
  const app = express();

  // 1. Trust proxy: set to 2 reverse proxy hops (Vercel Edge Proxy -> Railway Ingress -> Express)
  // Prevents clients from spoofing their IP via client-injected X-Forwarded-For headers
  app.set('trust proxy', 2);

  // 2. CORS: allow only origins in ALLOWED_ORIGINS (comma-separated), with credentials
  app.use((req, res, next) => {
    const rawOrigins = process.env.ALLOWED_ORIGINS || process.env.FRONTEND_URL || '';
    const allowedOrigins = rawOrigins
      .split(',')
      .map(o => o.trim().replace(/\/+$/, ''))
      .filter(Boolean);

    const origin = req.headers.origin;

    if (allowedOrigins.length > 0) {
      if (origin && allowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Range');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Range, Accept-Ranges');
      }
    } else if (!process.env.NODE_ENV || process.env.NODE_ENV === 'development') {
      // In local dev without explicit ALLOWED_ORIGINS, allow origin with credentials
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Range');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Range, Accept-Ranges');
      }
    }

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }

    next();
  });

  // 3. Global Security Headers
  app.use(securityHeaders);

  // 4. Session cookie middleware
  app.use(sessionCookie);

  // 3. Body parsers
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // 4. Request logging
  app.use(requestLogger);

  // 5. Rate limiting on /api endpoints
  app.use('/api', rateLimiter);

  // 6. Mount all API routes
  app.use('/api', apiRouter);

  // 7. Global centralized error handler
  app.use((err, req, res, next) => {
    console.error(`[EXPRESS ERROR] ${req.method} ${req.originalUrl}:`, err.stack || err.message);
    if (!res.headersSent) {
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({
          error: err.code,
          message: err.userMessage,
          details: err.details || null
        });
      }
      res.status(500).json({
        error: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred. Please try again.'
      });
    }
  });

  return app;
}

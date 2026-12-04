import { logAuditEvent } from '../utils/logger.js';

// In-memory sliding window rate limit cache
const rateLimitDb = new Map();
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_LIMIT = 100;

/**
 * In-memory sliding window rate limiter
 */
export function rateLimiter(req, res, next) {
  // Exempt read-only status polling, health checks, and file streaming/range requests
  // so long-running clip/upload jobs polling every 1s never hit HTTP 429
  const reqPath = req.path || req.url || '';
  if (
    req.method === 'GET' &&
    (reqPath.endsWith('/status') || reqPath === '/health' || reqPath.startsWith('/health?') || reqPath.endsWith('/file') || reqPath.includes('/file?'))
  ) {
    return next();
  }

  const ip = req.ip || (req.headers && req.headers['x-forwarded-for']) || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();

  let clientRecord = rateLimitDb.get(ip);
  if (!clientRecord) {
    clientRecord = { count: 0, resetTime: now + WINDOW_MS };
    rateLimitDb.set(ip, clientRecord);
  }

  if (now > clientRecord.resetTime) {
    clientRecord.count = 0;
    clientRecord.resetTime = now + WINDOW_MS;
  }

  clientRecord.count += 1;
  const remaining = Math.max(0, MAX_LIMIT - clientRecord.count);
  const resetSeconds = Math.ceil((clientRecord.resetTime - now) / 1000);

  res.setHeader('X-RateLimit-Limit', MAX_LIMIT.toString());
  res.setHeader('X-RateLimit-Remaining', remaining.toString());
  res.setHeader('X-RateLimit-Reset', resetSeconds.toString());

  if (clientRecord.count > MAX_LIMIT) {
    logAuditEvent('rate_limit_exceeded', { ip, url: req.originalUrl || req.url, count: clientRecord.count });
    res.status(429).json({ error: 'Too many requests, please try again later.' });
    return;
  }
  next();
}

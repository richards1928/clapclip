import { logAuditEvent } from '../utils/logger.js';

// In-memory sliding window rate limit caches
const rateLimitDb = new Map();
const heavyLimitDb = new Map();
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_LIMIT = 100;
const HEAVY_MAX_LIMIT = 20; // Stricter limit for expensive clip download & YouTube upload jobs

function checkBucket(store, key, limit, now) {
  let rec = store.get(key);
  if (!rec || now > rec.resetTime) {
    rec = { count: 0, resetTime: now + WINDOW_MS };
    store.set(key, rec);
  }
  rec.count += 1;
  return rec;
}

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

  const isHeavyRoute =
    (req.method === 'POST' && (reqPath === '/clips' || reqPath === '/clips/' || reqPath === '/uploads' || reqPath === '/uploads/' || reqPath === '/upload-youtube')) ||
    (req.method === 'GET' && (reqPath === '/download' || reqPath.startsWith('/download?')));

  if (isHeavyRoute) {
    const heavyRec = checkBucket(heavyLimitDb, ip, HEAVY_MAX_LIMIT, now);
    if (heavyRec.count > HEAVY_MAX_LIMIT) {
      logAuditEvent('rate_limit_exceeded', { ip, bucket: 'heavy', url: req.originalUrl || req.url, count: heavyRec.count });
      res.status(429).json({ error: 'Too many download or upload requests. Please wait a few minutes and try again.' });
      return;
    }
  }

  const clientRecord = checkBucket(rateLimitDb, ip, MAX_LIMIT, now);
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

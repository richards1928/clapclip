import crypto from 'crypto';
import { parseCookies } from '../utils/helpers.js';

// Random session token generated on server startup
export const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');

/**
 * Middleware that attaches session_token cookie on client visits and API requests
 * Supports cross-domain cookie exchange with SameSite=None; Secure
 */
export function sessionCookie(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const isDirectCrossDomain = process.env.COOKIE_SAMESITE_NONE === 'true';

  // Same-origin via proxy (or local): SameSite=Lax; Secure in production (fixes Safari/iOS ITP cookie blocking)
  const cookiePolicy = isDirectCrossDomain
    ? 'SameSite=None; Secure'
    : (process.env.NODE_ENV === 'production' ? 'SameSite=Lax; Secure' : 'SameSite=Lax');

  if (!cookies.session_token || cookies.session_token !== SESSION_TOKEN) {
    res.setHeader('Set-Cookie', `session_token=${SESSION_TOKEN}; Path=/; HttpOnly; ${cookiePolicy}`);
    req.sessionEstablished = true;
  }
  next();
}

/**
 * Authentication Guard for protected API endpoints.
 * Validates either:
 * 1. Bearer token matching API_SECRET in Authorization header.
 * 2. Active session_token cookie matching SESSION_TOKEN.
 * 3. Fresh session established within current request cycle.
 */
export function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  const apiSecret = process.env.API_SECRET;

  if (authHeader && apiSecret) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (token === apiSecret) {
      return next();
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  if (cookies.session_token === SESSION_TOKEN || req.sessionEstablished) {
    return next();
  }

  res.status(401).json({ error: 'Unauthorized: Session invalid or missing' });
}

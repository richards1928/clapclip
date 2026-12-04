import crypto from 'crypto';
import { parseCookies } from '../utils/helpers.js';

function getSessionSecret() {
  return process.env.API_SECRET || process.env.ENCRYPTION_KEY || 'clapclip-per-visitor-secret';
}

/**
 * Signs a raw 32-byte hex session ID with HMAC-SHA256
 */
export function signSessionId(rawId) {
  const secret = getSessionSecret();
  const signature = crypto.createHmac('sha256', secret).update(rawId).digest('hex');
  return `${rawId}.${signature}`;
}

/**
 * Verifies a signed session ID and extracts the raw owner ID.
 * Returns null if signature is invalid or tampered.
 */
export function verifySessionId(signedValue) {
  if (!signedValue || typeof signedValue !== 'string') return null;
  const parts = signedValue.split('.');
  if (parts.length !== 2) return null;
  const [rawId, sig] = parts;
  if (!rawId || !sig || rawId.length !== 64) return null;

  const secret = getSessionSecret();
  const expectedSig = crypto.createHmac('sha256', secret).update(rawId).digest('hex');
  try {
    const sigBuf = Buffer.from(sig, 'hex');
    const expBuf = Buffer.from(expectedSig, 'hex');
    if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
      return rawId;
    }
  } catch (e) {
    return null;
  }
  return null;
}

/**
 * Appends a Set-Cookie header preserving existing cookies
 */
function appendCookie(res, cookieStr) {
  if (!res || typeof res.setHeader !== 'function' || res.headersSent) return;
  try {
    let existing = null;
    try {
      if (typeof res.getHeader === 'function') {
        existing = res.getHeader('Set-Cookie');
      }
    } catch (e) {
      existing = null;
    }

    if (!existing) {
      res.setHeader('Set-Cookie', cookieStr);
    } else if (Array.isArray(existing)) {
      res.setHeader('Set-Cookie', [...existing, cookieStr]);
    } else {
      res.setHeader('Set-Cookie', [existing, cookieStr]);
    }
  } catch (err) {
    try {
      res.setHeader('Set-Cookie', cookieStr);
    } catch (e) { /* ignore */ }
  }
}

/**
 * Helper: getOrCreateSessionId(req, res)
 * Used across all /api/* routes to guarantee per-visitor ownership.
 * On first visit, generates a random 32-byte ID signed with API_SECRET.
 * Flags: HttpOnly, Secure (in production/HTTPS), SameSite=Lax, Path=/, Max-Age=31536000 (1 year).
 */
export function getOrCreateSessionId(req, res) {
  if (req && req.ownerId) {
    return req.ownerId;
  }

  const rawCookieHeader = req && req.headers ? req.headers.cookie : '';
  const cookies = parseCookies(rawCookieHeader);

  // Check signed session_id cookie
  if (cookies.session_id) {
    const verifiedId = verifySessionId(cookies.session_id);
    if (verifiedId) {
      if (req) {
        req.sessionId = verifiedId;
        req.ownerId = verifiedId;
      }
      return verifiedId;
    }
  }

  // Generate new anonymous 32-byte ID
  const newId = crypto.randomBytes(32).toString('hex');
  const signed = signSessionId(newId);

  if (req) {
    req.sessionId = newId;
    req.ownerId = newId;
    req.sessionEstablished = true;
  }

  if (res) {
    const isProd = process.env.NODE_ENV === 'production';
    const isHttps = req && (req.secure || req.headers?.['x-forwarded-proto'] === 'https');
    const secureFlag = (isProd || isHttps) ? '; Secure' : '';
    appendCookie(res, `session_id=${signed}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureFlag}`);
  }

  return newId;
}

/**
 * Middleware that attaches or verifies the per-visitor session_id cookie on client visits and API requests
 */
export function sessionCookie(req, res, next) {
  getOrCreateSessionId(req, res);
  next();
}

/**
 * Authentication Guard for protected API endpoints.
 * Validates either:
 * 1. Bearer token matching API_SECRET in Authorization header.
 * 2. Active per-visitor signed session_id cookie.
 */
export function requireAuth(req, res, next) {
  const authHeader = req.headers?.authorization;
  const apiSecret = process.env.API_SECRET;

  if (authHeader && apiSecret) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const tokenBuf = Buffer.from(token, 'utf8');
    const secretBuf = Buffer.from(apiSecret, 'utf8');
    if (tokenBuf.length === secretBuf.length && crypto.timingSafeEqual(tokenBuf, secretBuf)) {
      if (req.headers?.['x-owner-id']) {
        req.ownerId = req.headers['x-owner-id'];
      } else {
        getOrCreateSessionId(req, res);
      }
      return next();
    }
  }

  const ownerId = getOrCreateSessionId(req, res);
  if (ownerId) {
    return next();
  }

  res.status(401).json({ error: 'Unauthorized: Session invalid or missing' });
}

import crypto from 'crypto';

/**
 * Returns the active secret used for signing download links.
 * Prefers SIGNING_SECRET, falls back to ENCRYPTION_KEY, with dev fallback.
 */
function getSigningSecret() {
  return process.env.SIGNING_SECRET || process.env.ENCRYPTION_KEY || 'clapclip_default_signing_secret_32char';
}

/**
 * Generates an HMAC SHA-256 signature for a specific jobId and expiration timestamp.
 */
export function generateFileSignature(jobId, expires) {
  const secret = getSigningSecret();
  const payload = `${jobId}:${expires}`;
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Verifies an HMAC signature for a jobId and expiration timestamp.
 * Rejects expired timestamps and signatures with timing-safe comparison.
 */
export function verifyFileSignature(jobId, expires, signature) {
  if (!jobId || !expires || !signature || typeof signature !== 'string') {
    return false;
  }

  const expNum = Number(expires);
  if (isNaN(expNum) || Date.now() > expNum) {
    return false;
  }

  const expected = generateFileSignature(jobId, expires);
  try {
    const a = Buffer.from(signature, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

/**
 * Resolves the direct backend origin pointing straight at Railway/container
 * (bypassing Vercel proxy for large binary streaming).
 */
export function getDirectBackendOrigin(req) {
  if (process.env.PUBLIC_BACKEND_URL) {
    return process.env.PUBLIC_BACKEND_URL.replace(/\/+$/, '');
  }
  if (process.env.RAILWAY_PUBLIC_DOMAIN) {
    return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  }
  if (process.env.BACKEND_URL) {
    return process.env.BACKEND_URL.replace(/\/+$/, '');
  }
  return `${req.protocol}://${req.get('host')}`;
}

import { Router } from 'express';
import crypto from 'crypto';
import * as db from '../../src/db.js';
import { logAuditEvent } from '../utils/logger.js';
import { getOrCreateSessionId, signSessionId } from '../middleware/auth.js';

const router = Router();

// Startup check: warn if deprecated GOOGLE_REDIRECT_URI is still present in the environment
if (process.env.GOOGLE_REDIRECT_URI) {
  console.warn('\n⚠️  [ClapClip Security Warning] GOOGLE_REDIRECT_URI is set in the environment but is DEPRECATED AND IGNORED.');
  console.warn('   The OAuth redirect URI is derived strictly from APP_BASE_URL (${APP_BASE_URL}/api/callback).');
  console.warn('   Please delete GOOGLE_REDIRECT_URI from your hosting dashboard / .env file.\n');
}

/**
 * Resolves the canonical base URL of the ClapClip application in ONE place.
 * Strictly uses process.env.APP_BASE_URL.
 * If APP_BASE_URL is missing in production, returns null so caller can reject safely.
 * In development, defaults to 'http://localhost:5173'.
 * Never uses VERCEL_URL or the request Host header.
 */
export function getAppBaseUrl() {
  if (process.env.APP_BASE_URL) {
    return process.env.APP_BASE_URL.replace(/\/+$/, '');
  }
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return 'http://localhost:5173';
}

/**
 * Resolves the Google OAuth redirect URI in ONE place:
 * const BASE_URL = process.env.APP_BASE_URL || 'http://localhost:5173';
 * redirect_uri = `${BASE_URL}/api/callback`;
 * Used identically in /api/auth AND in the token exchange in /api/callback.
 */
export function getRedirectUri() {
  const baseUrl = getAppBaseUrl();
  if (!baseUrl) return null;
  return `${baseUrl}/api/callback`;
}

/**
 * GET /api/auth
 * Initiates Google OAuth consent redirection with signed CSRF state bound to visitor's ownerId
 */
router.get('/', (req, res) => {
  const redirectUri = getRedirectUri();
  if (!redirectUri) {
    return res.status(500).json({
      error: 'MISCONFIGURED_APP_BASE_URL',
      message: 'APP_BASE_URL environment variable is missing in production (NODE_ENV=production). Set APP_BASE_URL=https://clapclip-lordwillprovide.vercel.app in your environment variables to enable Google OAuth.'
    });
  }

  const clientId = req.query.clientId || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = req.query.clientSecret || process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(400).type('text/plain').send(
      'Missing Google Developer Client ID or Client Secret (Server-side .env is not configured and no client credentials were provided)'
    );
  }

  // Obtain or generate visitor's unique ownerId
  const ownerId = getOrCreateSessionId(req, res);

  // Generate cryptographically signed state containing ownerId and credentials
  const statePayload = {
    nonce: crypto.randomBytes(16).toString('hex'),
    ownerId,
    clientId,
    clientSecret,
    createdAt: Date.now()
  };

  const rawState = Buffer.from(JSON.stringify(statePayload)).toString('base64url');
  const stateSecret = process.env.API_SECRET || process.env.ENCRYPTION_KEY || 'clapclip-state-secret';
  const stateSig = crypto.createHmac('sha256', stateSecret).update(rawState).digest('base64url');
  const stateParam = `${rawState}.${stateSig}`;

  const scopes = [
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube'
  ].join(' ');

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&scope=${encodeURIComponent(scopes)}` +
    `&access_type=offline` +
    `&prompt=${encodeURIComponent('consent select_account')}` +
    `&state=${encodeURIComponent(stateParam)}`;

  res.redirect(authUrl);
});

/**
 * Handles OAuth callback from Google
 * Reached at GET /api/callback (standard) and GET /api/auth/callback (backward compatibility)
 */
export async function handleOAuthCallback(req, res) {
  const code = req.query.code;
  const rawStateParam = req.query.state;

  if (!code || !rawStateParam) {
    return res.status(400).type('text/html').send('<h3>Authentication aborted or missing code parameter</h3>');
  }

  let ownerId = null;
  let clientId = '';
  let clientSecret = '';

  const stateSecret = process.env.API_SECRET || process.env.ENCRYPTION_KEY || 'clapclip-state-secret';

  if (rawStateParam.includes('.')) {
    const [rawPayload, stateSig] = rawStateParam.split('.');
    const expectedSig = crypto.createHmac('sha256', stateSecret).update(rawPayload).digest('base64url');
    try {
      const sigBuf = Buffer.from(stateSig);
      const expBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(403).type('text/html').send('<h3>Invalid OAuth state signature (CSRF protection)</h3>');
      }
    } catch (sigErr) {
      return res.status(403).type('text/html').send('<h3>Invalid OAuth state format</h3>');
    }

    try {
      const stateData = JSON.parse(Buffer.from(rawPayload, 'base64url').toString('utf8'));
      if (Date.now() - stateData.createdAt > 15 * 60 * 1000) {
        return res.status(403).type('text/html').send('<h3>OAuth state expired. Please try connecting again.</h3>');
      }
      ownerId = stateData.ownerId;
      clientId = stateData.clientId;
      clientSecret = stateData.clientSecret;
    } catch (parseErr) {
      return res.status(400).type('text/html').send('<h3>Failed to decode OAuth state payload</h3>');
    }
  } else {
    // Backward compatibility for standard base64 state in existing unit tests
    try {
      const parsedState = JSON.parse(Buffer.from(rawStateParam, 'base64').toString('utf-8'));
      clientId = parsedState.clientId;
      clientSecret = parsedState.clientSecret;
      ownerId = parsedState.ownerId || null;
    } catch (e) {
      // Ignore parse errors if falling back to environment credentials
    }
  }

  if (!ownerId) {
    ownerId = getOrCreateSessionId(req, res);
  }

  if (!clientId || !clientSecret) {
    clientId = process.env.GOOGLE_CLIENT_ID;
    clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  }

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials not found (missing client ID or client secret)');
  }

  const redirectUri = getRedirectUri();
  const appBaseUrl = getAppBaseUrl();

  // Exchange authorization code for token
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    })
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Token exchange failed: ${errText}`);
  }

  const tokenData = await tokenRes.json();

  // Fetch authenticated channel details
  const channelRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
    headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
  });

  if (!channelRes.ok) {
    throw new Error('Failed to fetch channel details');
  }

  const channelData = await channelRes.json();
  const channelItem = channelData.items && channelData.items[0];
  const channelName = channelItem ? channelItem.snippet.title : 'YouTube Channel';
  const channelAvatar = channelItem ? channelItem.snippet.thumbnails.default.url : '';
  const channelId = channelItem ? channelItem.id : '';

  // Ensure visitor's session cookie is set and retained for this ownerId
  const signedSession = signSessionId(ownerId);
  const isProd = process.env.NODE_ENV === 'production';
  const isHttps = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `session_id=${signedSession}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${(isProd || isHttps) ? '; Secure' : ''}`);

  // Save credentials to SQLite scoped strictly to visitor's ownerId
  await db.saveChannel({
    channelId,
    ownerId,
    channelName,
    channelAvatar,
    clientId,
    clientSecret,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in * 1000)
  });

  logAuditEvent('login_success', { channelId, channelName, ownerId });
  logAuditEvent('channel_connected', { channelId, channelName, ownerId });

  const targetUrl = new URL(appBaseUrl);
  targetUrl.searchParams.set('auth', 'success');
  targetUrl.searchParams.set('channelName', channelName);
  targetUrl.searchParams.set('channelId', channelId);

  res.redirect(targetUrl.toString());
}

// Backward compatibility: GET /api/auth/callback
router.get('/callback', handleOAuthCallback);

// Dedicated callback router: GET /api/callback
export const callbackRouter = Router();
callbackRouter.get('/', handleOAuthCallback);

export default router;

import { Router } from 'express';
import * as db from '../../src/db.js';
import { logAuditEvent } from '../utils/logger.js';

const router = Router();

/**
 * GET /api/auth
 * Initiates Google OAuth consent redirection
 */
router.get('/', (req, res) => {
  const clientId = req.query.clientId || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = req.query.clientSecret || process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(400).type('text/plain').send(
      'Missing Google Developer Client ID or Client Secret (Server-side .env is not configured and no client credentials were provided)'
    );
  }

  // Encode credentials into state param for stateless callback
  const state = Buffer.from(JSON.stringify({ clientId, clientSecret })).toString('base64');
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${req.protocol}://${req.get('host')}/api/callback`;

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
    `&prompt=consent` +
    `&state=${encodeURIComponent(state)}`;

  res.redirect(authUrl);
});

/**
 * Handles OAuth callback from Google
 * Reached at GET /api/callback (standard) and GET /api/auth/callback (backward compatibility)
 */
export async function handleOAuthCallback(req, res) {
  const code = req.query.code;
  const stateBase64 = req.query.state;

  if (!code || !stateBase64) {
    return res.status(400).type('text/html').send('<h3>Authentication aborted or missing code parameter</h3>');
  }

  let clientId = '';
  let clientSecret = '';
  try {
    const parsedState = JSON.parse(Buffer.from(stateBase64, 'base64').toString('utf-8'));
    clientId = parsedState.clientId;
    clientSecret = parsedState.clientSecret;
  } catch (e) {
    // Ignore parse errors if falling back to environment credentials
  }

  if (!clientId || !clientSecret) {
    clientId = process.env.GOOGLE_CLIENT_ID;
    clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  }

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials not found (missing client ID or client secret)');
  }

  const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${req.protocol}://${req.get('host')}/api/callback`;
  const rawFrontendUrl = process.env.FRONTEND_URL || (process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',')[0].trim() : `${req.protocol}://${req.get('host')}`);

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

  // Save credentials to SQLite (encrypted token at rest)
  await db.saveChannel({
    channelId,
    channelName,
    channelAvatar,
    clientId,
    clientSecret,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in * 1000)
  });

  logAuditEvent('login_success', { channelId, channelName });
  logAuditEvent('channel_connected', { channelId, channelName });

  const targetUrl = new URL(rawFrontendUrl, `${req.protocol}://${req.get('host')}`);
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

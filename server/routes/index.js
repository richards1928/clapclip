import { Router } from 'express';
import healthRouter from './health.js';
import configRouter from './config.js';
import authRouter, { callbackRouter, getRedirectUri, getAppBaseUrl, handleOAuthCallback } from './auth.js';
import channelsRouter from './channels.js';
import playlistsRouter from './playlists.js';
import uploadsRouter from './uploads.js';
import downloadRouter from './download.js';
import clipsRouter from './clips.js';

const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/config', configRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/callback', callbackRouter);
// Direct alias for backward compatibility ensuring /api/auth/callback also hits handleOAuthCallback
apiRouter.get('/auth/callback', handleOAuthCallback);
apiRouter.use('/channels', channelsRouter);
apiRouter.use('/playlists', playlistsRouter);
apiRouter.use('/uploads', uploadsRouter);
apiRouter.use('/upload-youtube', uploadsRouter);
apiRouter.use('/download', downloadRouter);
apiRouter.use('/clips', clipsRouter);

// Environment version and OAuth configuration endpoint
apiRouter.get('/version', (req, res) => {
  res.json({
    commit: process.env.VERCEL_GIT_COMMIT_SHA || process.env.RAILWAY_GIT_COMMIT_SHA || 'local',
    redirectUri: getRedirectUri(),
    appBaseUrl: getAppBaseUrl()
  });
});

// Temporary debug endpoint to confirm live redirect URI after deploying
apiRouter.get('/debug-oauth', (req, res) => {
  res.json({ redirectUri: getRedirectUri() });
});

export default apiRouter;

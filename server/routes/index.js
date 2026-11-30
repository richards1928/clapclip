import { Router } from 'express';
import healthRouter from './health.js';
import configRouter from './config.js';
import authRouter, { callbackRouter, getRedirectUri } from './auth.js';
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
apiRouter.use('/channels', channelsRouter);
apiRouter.use('/playlists', playlistsRouter);
apiRouter.use('/uploads', uploadsRouter);
apiRouter.use('/upload-youtube', uploadsRouter);
apiRouter.use('/download', downloadRouter);
apiRouter.use('/clips', clipsRouter);

// Temporary debug endpoint to confirm live redirect URI after deploying
apiRouter.get('/debug-oauth', (req, res) => {
  res.json({ redirectUri: getRedirectUri() });
});

export default apiRouter;

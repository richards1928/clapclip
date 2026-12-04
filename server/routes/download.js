import { Router } from 'express';
import fs from 'fs';
import { requireAuth } from '../middleware/auth.js';
import { clipYoutubeVideo } from '../services/videoProcessor.js';
import { AppError } from '../utils/errors.js';

const router = Router();

// GET /api/download - Stream local trimmed MP4 file download
router.get('/', requireAuth, async (req, res, next) => {
  // Disable per-request/response timeouts so arbitrarily long clips never abort mid-download
  if (typeof req.setTimeout === 'function') req.setTimeout(0);
  if (typeof res.setTimeout === 'function') res.setTimeout(0);

  const videoId = req.query.v;
  const start = req.query.start || '0';
  const end = req.query.end || '0';
  const title = req.query.title || 'clip';

  const safeTitle = (title || 'clip').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();

  try {
    console.log(`[DownloadRoute] Initiating download request: v=${videoId}, start=${start}s, end=${end}s`);

    const { outputPath, cleanup } = await clipYoutubeVideo(videoId, start, end, title, req);
    const stat = fs.statSync(outputPath);

    res.status(200);
    res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.mp4"`);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', stat.size);

    const fileStream = fs.createReadStream(outputPath);

    let cleanedUp = false;
    const doCleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (cleanup) cleanup();
    };

    fileStream.on('error', (streamErr) => {
      console.error('[DownloadRoute] File stream error:', streamErr);
      doCleanup();
    });

    res.on('finish', doCleanup);
    res.on('close', () => {
      if (!res.writableEnded) {
        fileStream.destroy();
      }
      doCleanup();
    });

    fileStream.pipe(res);

  } catch (err) {
    if (!res.headersSent) {
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({
          error: err.code,
          message: err.userMessage,
          details: err.details || null
        });
      }
      console.error('[DownloadRoute] Unexpected error:', err.stack || err.message);
      return res.status(500).json({
        error: 'PROCESSING_FAILED',
        message: 'An unexpected error occurred during video clipping. Please try again.'
      });
    }
  }
});

export default router;

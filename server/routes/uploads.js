import { Router } from 'express';
import fs from 'fs';
import * as db from '../../src/db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateVideoId } from '../utils/helpers.js';
import { logAuditEvent } from '../utils/logger.js';
import { enqueueUploadJob } from '../services/queue.js';
import { clipYoutubeVideo } from '../services/videoProcessor.js';
import { getValidAccessTokenForChannel, uploadClipToYouTube, assignVideoToPlaylist } from '../services/youtube.js';
import { safeUnlink } from '../services/storage.js';
import { getJob, isValidUUID } from '../services/jobManager.js';
import { AppError } from '../utils/errors.js';

const router = Router();

// GET /api/uploads - Retrieve upload history metrics
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const logs = await db.getUploadLogs();
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

// POST /api/upload-youtube - Upload ready clip by jobId (or fallback clip) and assign to playlist
router.post(['/', '/upload-youtube'], requireAuth, async (req, res) => {
  const { jobId, v, start, end, title, description, playlistId, channelId, privacyStatus } = req.body;

  if (!channelId || channelId === 'none' || channelId === 'connect') {
    return res.status(400).json({ error: 'MISSING_CHANNEL', message: 'Please select a valid connected YouTube channel.' });
  }

  // If jobId is provided, retrieve already ready clip
  let readyJob = null;
  if (jobId && isValidUUID(jobId)) {
    readyJob = getJob(jobId);
  }

  const effectiveVideoId = readyJob ? readyJob.videoId : v;
  const effectiveStart = readyJob ? readyJob.start : (parseFloat(start) || 0);
  const effectiveEnd = readyJob ? readyJob.end : (parseFloat(end) || 0);
  const effectiveTitle = title || (readyJob ? readyJob.title : 'Clip');

  if (!effectiveVideoId) {
    return res.status(400).json({ error: 'MISSING_VIDEO_ID', message: 'Missing parameter v or valid ready jobId.' });
  }

  if (!validateVideoId(effectiveVideoId)) {
    return res.status(400).json({ error: 'INVALID_VIDEO', message: 'Invalid YouTube video ID format.' });
  }

  const queued = enqueueUploadJob(async () => {
    let outputPath = null;
    let clipResult = null;
    let logId = null;

    try {
      // 1. Create database metrics record log
      logId = await db.createUploadLog({
        videoId: effectiveVideoId,
        title: effectiveTitle,
        startTime: effectiveStart,
        endTime: effectiveEnd,
        playlistId: (playlistId && playlistId !== 'none') ? playlistId : null,
        channelId
      });

      console.log(`[UploadJob] Record created: logId=${logId}, videoId=${effectiveVideoId}, title=${effectiveTitle}`);
      await db.updateUploadLog(logId, 'uploading');

      // 2. Validate / refresh channel OAuth token
      const accessToken = await getValidAccessTokenForChannel(channelId);

      // 3. Obtain clip file: Reuse existing ready job file if available; otherwise clip
      if (readyJob && readyJob.outputPath && fs.existsSync(readyJob.outputPath)) {
        console.log(`[UploadJob] Reusing already ready clip from jobId ${jobId}: ${readyJob.outputPath}`);
        outputPath = readyJob.outputPath;
        readyJob.lastAccessedAt = Date.now(); // Extend TTL
      } else {
        console.log(`[UploadJob] No ready clip file found for jobId ${jobId || 'none'}. Clipping locally...`);
        clipResult = await clipYoutubeVideo(effectiveVideoId, effectiveStart, effectiveEnd, effectiveTitle, req);
        outputPath = clipResult.outputPath;
      }

      // 4. Upload file to YouTube using Resumable Upload (Defaulting strictly to private)
      const targetPrivacy = (privacyStatus === 'unlisted') ? 'unlisted' : 'private';
      console.log(`[UploadJob] Uploading clip to YouTube via resumable protocol: ${outputPath} (privacy=${targetPrivacy})`);
      const newVideoId = await uploadClipToYouTube(accessToken, outputPath, effectiveTitle, description, targetPrivacy);
      console.log(`[UploadJob] Uploaded successfully: videoId=${newVideoId}`);

      // 5. Clean up temporary output only if it was a standalone one-off clip (not a tracked ready job)
      if (clipResult) {
        if (clipResult.cleanup) {
          clipResult.cleanup();
        } else {
          safeUnlink(outputPath);
        }
      }

      // 6. Assign to playlist if specified
      if (playlistId && playlistId !== 'none') {
        await assignVideoToPlaylist(accessToken, newVideoId, playlistId);
      }

      // 7. Update database record to completed
      await db.updateUploadLog(logId, 'completed', { youtubeVideoId: newVideoId });
      logAuditEvent('upload_completed', { videoId: effectiveVideoId, youtubeVideoId: newVideoId, channelId });

      // 8. Respond to client
      if (!res.headersSent) {
        res.json({
          success: true,
          videoId: newVideoId,
          youtubeUrl: `https://www.youtube.com/watch?v=${newVideoId}`,
          playlistUrl: (playlistId && playlistId !== 'none') ? `https://www.youtube.com/playlist?list=${playlistId}` : null
        });
      }

    } catch (err) {
      console.error('[UploadJob] Processing error:', err);
      if (clipResult) {
        if (clipResult.cleanup) clipResult.cleanup();
        else safeUnlink(outputPath);
      }

      if (logId) {
        await db.updateUploadLog(logId, 'failed', { errorMessage: err.userMessage || err.message });
      }

      if (!res.headersSent) {
        if (err instanceof AppError) {
          res.status(err.statusCode).json({
            error: err.code,
            message: err.userMessage,
            details: err.details || null
          });
        } else {
          res.status(500).json({
            error: 'UPLOAD_FAILED',
            message: err.message,
            details: err.stack || null
          });
        }
      }
    }
  });

  if (!queued) {
    return res.status(503).json({ error: 'QUEUE_FULL', message: 'Upload queue is full. Please try again in a few moments.' });
  }
});

export default router;

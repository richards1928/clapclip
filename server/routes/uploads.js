import { Router } from 'express';
import fs from 'fs';
import crypto from 'crypto';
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

// In-memory upload jobs store
export const uploadJobs = new Map();

/**
 * Calculates weighted progress for YouTube upload stage (5% -> 95%)
 */
export function calculateUploadProgress(uploadPercent) {
  const p = Math.min(100, Math.max(0, Number(uploadPercent) || 0));
  return Math.round(5 + (p * 0.90));
}

export function getUploadJob(uploadId) {
  return uploadJobs.get(uploadId) || null;
}

// GET /api/uploads - Retrieve upload history metrics strictly for caller's ownerId
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const logs = await db.getUploadLogs(req.ownerId);
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

// GET /api/uploads/:uploadId/status - Poll status of an asynchronous upload job
router.get('/:uploadId/status', requireAuth, (req, res) => {
  const { uploadId } = req.params;
  const job = uploadJobs.get(uploadId);

  if (!job || (job.ownerId && req.ownerId && job.ownerId !== req.ownerId)) {
    return res.status(404).json({
      error: 'UPLOAD_NOT_FOUND',
      message: 'Upload job not found or has expired.'
    });
  }

  res.json({
    uploadId: job.uploadId,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    title: job.title,
    playlistId: job.playlistId,
    playlistName: job.playlistName,
    error: job.error,
    details: job.details,
    videoUrl: job.videoUrl,
    playlistUrl: job.playlistUrl,
    lastProgressAt: job.lastProgressAt || job.createdAt
  });
});

// POST /api/uploads & POST /api/upload-youtube - Create async upload job
router.post(['/', '/upload-youtube'], requireAuth, async (req, res, next) => {
  try {
  const { jobId, v, start, end, title, description, playlistId, channelId, privacyStatus } = req.body;
  const ownerId = req.ownerId;

  if (!channelId || channelId === 'none' || channelId === 'connect') {
    return res.status(400).json({ error: 'MISSING_CHANNEL', message: 'Please select a valid connected YouTube channel.' });
  }

  // Ensure requesting visitor owns this channel
  const creds = await db.getChannelCredentials(channelId, ownerId);
  if (!creds) {
    return res.status(404).json({ error: 'CHANNEL_NOT_FOUND', message: 'Channel not found or does not belong to your session.' });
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

  const uploadId = crypto.randomUUID();
  const now = Date.now();

  const uploadJob = {
    uploadId,
    ownerId,
    title: effectiveTitle,
    playlistId: (playlistId && playlistId !== 'none') ? playlistId : null,
    playlistName: null,
    status: 'running',
    stage: 'Preparing video...',
    progress: 2,
    error: null,
    details: null,
    videoUrl: null,
    playlistUrl: null,
    createdAt: now,
    lastProgressAt: now
  };

  uploadJobs.set(uploadId, uploadJob);

  const queued = enqueueUploadJob(async () => {
    let outputPath = null;
    let clipResult = null;
    let logId = null;

    try {
      // 1. Create database metrics record log scoped to ownerId
      logId = await db.createUploadLog({
        videoId: effectiveVideoId,
        title: effectiveTitle,
        startTime: effectiveStart,
        endTime: effectiveEnd,
        playlistId: uploadJob.playlistId,
        channelId,
        ownerId
      });

      console.log(`[UploadJob:${uploadId}] Record created: logId=${logId}, videoId=${effectiveVideoId}, title=${effectiveTitle}`);
      await db.updateUploadLog(logId, 'uploading');
      uploadJob.progress = 5;
      uploadJob.lastProgressAt = Date.now();

      // 2. Validate / refresh channel OAuth token
      const accessToken = await getValidAccessTokenForChannel(channelId, ownerId);

      // 3. Obtain clip file: Reuse existing ready job file if available; otherwise clip
      if (readyJob && readyJob.outputPath && fs.existsSync(readyJob.outputPath)) {
        console.log(`[UploadJob:${uploadId}] Reusing already ready clip from jobId ${jobId}: ${readyJob.outputPath}`);
        outputPath = readyJob.outputPath;
        readyJob.lastAccessedAt = Date.now(); // Extend TTL
      } else {
        console.log(`[UploadJob:${uploadId}] No ready clip file found for jobId ${jobId || 'none'}. Clipping locally...`);
        // Pass null instead of req because this runs asynchronously after HTTP 202 has closed
        clipResult = await clipYoutubeVideo(effectiveVideoId, effectiveStart, effectiveEnd, effectiveTitle, null);
        outputPath = clipResult.outputPath;
      }

      // 4. Upload file to YouTube using Resumable Upload (5% -> 95%)
      const targetPrivacy = ['public', 'unlisted', 'private'].includes(privacyStatus) ? privacyStatus : 'unlisted';
      console.log(`[UploadJob:${uploadId}] Uploading clip to YouTube via resumable protocol: ${outputPath} (privacy=${targetPrivacy})`);

      uploadJob.stage = 'Uploading to YouTube...';
      uploadJob.lastProgressAt = Date.now();

      const onProgressHandler = (percent) => {
        const weighted = calculateUploadProgress(percent);
        uploadJob.progress = Math.min(95, Math.max(uploadJob.progress, weighted));
        uploadJob.stage = `Uploading to YouTube (${Math.round(percent)}%)...`;
        uploadJob.lastProgressAt = Date.now();
      };

      const newVideoId = await uploadClipToYouTube(
        accessToken,
        outputPath,
        effectiveTitle,
        description,
        targetPrivacy,
        onProgressHandler
      );

      console.log(`[UploadJob:${uploadId}] Uploaded successfully: videoId=${newVideoId}`);

      // 5. Clean up temporary output only if it was a standalone one-off clip
      if (clipResult) {
        if (clipResult.cleanup) clipResult.cleanup();
        else safeUnlink(outputPath);
      }

      // 6. Assign to playlist if specified (95% -> 99%)
      let finalPlaylistUrl = null;
      if (playlistId && playlistId !== 'none') {
        uploadJob.stage = 'Adding to playlist...';
        uploadJob.progress = 96;
        uploadJob.lastProgressAt = Date.now();
        await assignVideoToPlaylist(accessToken, newVideoId, playlistId);
        finalPlaylistUrl = `https://www.youtube.com/playlist?list=${playlistId}`;

        // Retrieve cached playlist title for success card
        try {
          const cachedPlaylists = await db.getCachedPlaylists(channelId, ownerId);
          const matched = cachedPlaylists.find(p => p.id === playlistId);
          if (matched) {
            uploadJob.playlistName = matched.title;
          }
        } catch (e) { /* ignore */ }
      }

      // 7. Update database record to completed
      await db.updateUploadLog(logId, 'completed', { youtubeVideoId: newVideoId });
      logAuditEvent('upload_completed', { videoId: effectiveVideoId, youtubeVideoId: newVideoId, channelId });

      // 8. Finalize upload job state
      const videoUrl = `https://www.youtube.com/watch?v=${newVideoId}`;
      uploadJob.status = 'completed';
      uploadJob.stage = 'Upload complete';
      uploadJob.progress = 100;
      uploadJob.videoUrl = videoUrl;
      uploadJob.playlistUrl = finalPlaylistUrl;
      uploadJob.lastProgressAt = Date.now();

      console.log(`[UploadJob:${uploadId}] Completed successfully: ${videoUrl}`);

    } catch (err) {
      console.error(`[UploadJob:${uploadId}] Processing error:`, err);
      if (clipResult) {
        if (clipResult.cleanup) clipResult.cleanup();
        else safeUnlink(outputPath);
      }

      if (logId) {
        await db.updateUploadLog(logId, 'failed', { errorMessage: err.userMessage || err.message });
      }

      uploadJob.status = 'failed';
      uploadJob.stage = 'Upload failed';
      uploadJob.error = err.userMessage || err.message || 'YouTube upload failed.';
      uploadJob.details = err.details || null;
      uploadJob.lastProgressAt = Date.now();
    }
  });

  if (!queued) {
    uploadJobs.delete(uploadId);
    return res.status(503).json({ error: 'QUEUE_FULL', message: 'Upload queue is full. Please try again in a few moments.' });
  }

  // Return asynchronous job ID
  res.status(202).json({
    uploadId,
    status: uploadJob.status,
    stage: uploadJob.stage,
    progress: uploadJob.progress
  });
  } catch (err) {
    next(err);
  }
});

export default router;

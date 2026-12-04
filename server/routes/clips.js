import { Router } from 'express';
import fs from 'fs';
import { requireAuth } from '../middleware/auth.js';
import { AppError, ErrorCodes } from '../utils/errors.js';
import { createClipJob, getJob, cancelJob, clearAllJobs, isValidUUID } from '../services/jobManager.js';
import { generateFileSignature, verifyFileSignature, getDirectBackendOrigin } from '../services/signing.js';

const router = Router();

/**
 * Builds Content-Disposition header with dual ASCII fallback and RFC 5987 UTF-8 encoding
 */
export function buildContentDisposition(title, start, end) {
  const cleanTitle = (title || 'clip').trim().replace(/[\r\n\t"]/g, ' ');
  const asciiClean = cleanTitle.replace(/[^a-zA-Z0-9_\-\. ]/g, '_').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').trim();
  const asciiBase = asciiClean || 'clip';
  const s = Math.floor(Number(start) || 0);
  const e = Math.ceil(Number(end) || 0);
  const asciiFilename = `${asciiBase}_${s}-${e}.mp4`;

  const fullFilename = `${cleanTitle}_${s}-${e}.mp4`;
  const encodedFilename = encodeURIComponent(fullFilename)
    .replace(/['()]/g, escape)
    .replace(/\*/g, '%2A');

  return `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`;
}

// POST /api/clips - Create and enqueue a new clipping job
router.post('/', requireAuth, async (req, res, next) => {
  const videoId = req.body.v || req.body.videoId;
  const start = req.body.start !== undefined ? req.body.start : '0';
  const end = req.body.end !== undefined ? req.body.end : '0';
  const title = req.body.title || 'clip';

  try {
    const jobResult = await createClipJob({
      videoId,
      start,
      end,
      title
    });

    res.status(202).json({
      jobId: jobResult.jobId,
      status: jobResult.status,
      stage: jobResult.stage,
      progress: jobResult.progress
    });
  } catch (err) {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({
        error: err.code,
        message: err.userMessage,
        details: err.details || null
      });
    }
    next(err);
  }
});

// GET /api/clips/:jobId/status - Poll status of an existing job
router.get('/:jobId/status', requireAuth, (req, res) => {
  const { jobId } = req.params;

  if (!isValidUUID(jobId)) {
    return res.status(400).json({
      error: 'INVALID_JOB_ID',
      message: 'Job ID must be a valid UUID.'
    });
  }

  const job = getJob(jobId);
  if (!job) {
    return res.status(404).json({
      error: 'JOB_NOT_FOUND',
      message: 'Job not found or has expired.'
    });
  }

  res.json({
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    speed: job.speed || null,
    eta: job.eta || null,
    title: job.title,
    error: job.error,
    details: job.details,
    fileSize: job.fileSize,
    durationMs: job.durationMs || 0,
    lastProgressAt: job.lastProgressAt || job.createdAt || Date.now()
  });
});

// DELETE /api/clips - Clear all clips and temporary files from media bin
router.delete('/', requireAuth, (req, res) => {
  const count = clearAllJobs();
  res.json({
    success: true,
    message: 'Media bin cleared.',
    clearedCount: count
  });
});

// DELETE /api/clips/:jobId - Cancel a running or queued job
router.delete('/:jobId', requireAuth, (req, res) => {
  const { jobId } = req.params;

  if (!isValidUUID(jobId)) {
    return res.status(400).json({
      error: 'INVALID_JOB_ID',
      message: 'Job ID must be a valid UUID.'
    });
  }

  const cancelled = cancelJob(jobId);
  if (!cancelled) {
    return res.status(404).json({
      error: 'JOB_NOT_FOUND',
      message: 'Job not found or already finished.'
    });
  }

  res.json({
    success: true,
    message: 'Job cancelled successfully.'
  });
});

// GET /api/clips/:jobId/file-link - Generates a 10-minute HMAC signed direct download URL pointing straight at Railway
router.get('/:jobId/file-link', requireAuth, (req, res) => {
  const { jobId } = req.params;

  if (!isValidUUID(jobId)) {
    return res.status(400).json({
      error: 'INVALID_JOB_ID',
      message: 'Job ID must be a valid UUID.'
    });
  }

  const job = getJob(jobId);
  if (!job) {
    return res.status(404).json({
      error: 'JOB_NOT_FOUND',
      message: 'Job not found or has expired.'
    });
  }

  if (job.status !== 'ready' || !job.outputPath || !fs.existsSync(job.outputPath)) {
    return res.status(409).json({
      error: 'FILE_NOT_READY',
      message: 'The clip file is not ready for download yet.'
    });
  }

  const expires = Date.now() + (30 * 60 * 1000); // 30 minutes expiry for long downloads
  const sig = generateFileSignature(jobId, expires);
  const backendOrigin = getDirectBackendOrigin(req);
  const downloadUrl = `${backendOrigin}/api/clips/${jobId}/file?expires=${expires}&sig=${sig}`;

  res.json({
    jobId,
    downloadUrl,
    expiresAt: expires
  });
});

// GET /api/clips/:jobId/file - Download the generated MP4 clip with Range support
// Supports either HMAC signature verification (?expires=...&sig=...) or session auth
router.get('/:jobId/file', (req, res, next) => {
  const { jobId } = req.params;
  const { expires, sig } = req.query;

  if (!isValidUUID(jobId)) {
    return res.status(400).json({
      error: 'INVALID_JOB_ID',
      message: 'Job ID must be a valid UUID.'
    });
  }

  // Check signed URL authentication first
  if (sig && expires) {
    if (verifyFileSignature(jobId, expires, sig)) {
      return handleFileStream(req, res, jobId);
    }
    return res.status(403).json({
      error: 'FORBIDDEN',
      message: 'Signed file download link has expired or is invalid.'
    });
  }

  // Fallback to cookie / bearer session authentication
  requireAuth(req, res, () => handleFileStream(req, res, jobId));
});

function handleFileStream(req, res, jobId) {
  // Disable per-request/response timeouts for streaming large video files
  if (typeof req.setTimeout === 'function') req.setTimeout(0);
  if (typeof res.setTimeout === 'function') res.setTimeout(0);

  const job = getJob(jobId);
  if (!job) {
    return res.status(404).json({
      error: 'JOB_NOT_FOUND',
      message: 'Job not found or has expired.'
    });
  }

  if (job.status !== 'ready' || !job.outputPath || !fs.existsSync(job.outputPath)) {
    return res.status(409).json({
      error: 'FILE_NOT_READY',
      message: 'The clip file is not ready for download yet.'
    });
  }

  const filePath = job.outputPath;
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const disposition = buildContentDisposition(job.title, job.start, job.end);

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Range, Accept-Ranges');

  const range = req.headers.range;
  let stream;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const startByte = parseInt(parts[0], 10);
    const endByte = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (startByte >= fileSize || endByte >= fileSize) {
      res.status(416);
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.end();
    }

    const chunkSize = (endByte - startByte) + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${startByte}-${endByte}/${fileSize}`);
    res.setHeader('Content-Length', chunkSize);

    stream = fs.createReadStream(filePath, { start: startByte, end: endByte });
  } else {
    res.status(200);
    res.setHeader('Content-Length', fileSize);
    stream = fs.createReadStream(filePath);
  }

  stream.on('error', (streamErr) => {
    console.error(`[ClipsRoute] Stream error for job ${jobId}:`, streamErr);
    if (!res.headersSent) {
      res.status(500).json({ error: 'STREAM_ERROR', message: 'Failed to stream clip file.' });
    } else {
      res.destroy();
    }
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      stream.destroy();
    }
  });

  stream.pipe(res);
}

export default router;

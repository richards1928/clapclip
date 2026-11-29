import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import EventEmitter from 'events';
import { validateVideoId } from '../utils/helpers.js';
import { AppError, ErrorCodes, classifyYtdlpError } from '../utils/errors.js';
import { checkDiskSpace, getJobPaths, cleanupJobDirectory, safeUnlink, tempDir } from './storage.js';
import { fetchVideoMetadata, downloadSourceVideo } from './ytdlp.js';
import { inspectMediaStreams, trimVideo, validateOutputVideo } from './ffmpeg.js';

export const MAX_CONCURRENT_JOBS = 2;
export const MAX_CLIP_SECONDS = 600; // 10 minutes maximum clip length
export const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes retention

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUUID(id) {
  return typeof id === 'string' && UUID_REGEX.test(id);
}

// In-memory job repository
export const jobs = new Map();
export const jobQueue = [];
let activeCount = 0;
let sweepIntervalId = null;

/**
 * Creates and enqueues a new video clipping job
 */
export async function createClipJob({ videoId, start, end, title = 'clip' }) {
  // 1. Validate Video ID
  if (!videoId || !validateVideoId(videoId)) {
    throw new AppError(
      ErrorCodes.INVALID_VIDEO,
      400,
      'Invalid YouTube video ID format. Must be an 11-character alphanumeric string.'
    );
  }

  // 2. Validate Timestamps
  const numStart = Number(start);
  const numEnd = Number(end);
  if (isNaN(numStart) || isNaN(numEnd) || numStart < 0 || numEnd <= numStart) {
    throw new AppError(
      ErrorCodes.INVALID_TIMESTAMP,
      400,
      'Invalid start or end timestamps: end must be greater than start (>= 0).'
    );
  }

  // 3. Max clip length validation (10 minutes)
  const clipDuration = numEnd - numStart;
  if (clipDuration > MAX_CLIP_SECONDS) {
    throw new AppError(
      ErrorCodes.INVALID_TIMESTAMP,
      400,
      `Requested clip length (${Math.round(clipDuration)}s) exceeds the maximum limit of ${MAX_CLIP_SECONDS / 60} minutes.`
    );
  }

  // 4. Generate UUID jobId
  const jobId = crypto.randomUUID();
  const now = Date.now();

  const job = {
    jobId,
    videoId,
    start: numStart,
    end: numEnd,
    title: (title || 'clip').trim(),
    status: 'queued',
    stage: 'Queued in line',
    progress: 5,
    lastProgressAt: now,
    error: null,
    details: null,
    outputPath: null,
    fileSize: 0,
    createdAt: now,
    lastAccessedAt: now,
    cancelled: false,
    abortEmitter: new EventEmitter(),
    cleanup: () => cleanupJobDirectory(jobId)
  };

  jobs.set(jobId, job);
  jobQueue.push(jobId);

  console.log(`[JobManager] Job created: ${jobId} (v=${videoId}, range=${numStart}s-${numEnd}s). Total queued: ${jobQueue.length}`);

  // Schedule queue pump
  setImmediate(pumpQueue);

  return {
    jobId,
    status: 'queued',
    stage: 'Queued in line',
    progress: 5,
    lastProgressAt: now
  };
}

/**
 * Returns current status of a job
 */
export function getJob(jobId) {
  if (!isValidUUID(jobId)) {
    return null;
  }
  const job = jobs.get(jobId);
  if (job) {
    job.lastAccessedAt = Date.now(); // Extend TTL on status poll
  }
  return job;
}

/**
 * Cancels a job if still active or queued
 */
export function cancelJob(jobId) {
  if (!isValidUUID(jobId)) return false;
  const job = jobs.get(jobId);
  if (!job) return false;

  console.log(`[JobManager] Cancelling job ${jobId}...`);
  job.cancelled = true;
  job.status = 'cancelled';
  job.stage = 'Cancelled by user';

  // If in queue and not active yet, remove from queue
  const qIdx = jobQueue.indexOf(jobId);
  if (qIdx !== -1) {
    jobQueue.splice(qIdx, 1);
  }

  // If running, emit abort event to kill child processes
  if (job.abortEmitter) {
    job.abortEmitter.destroyed = true;
    job.abortEmitter.emit('close');
  }

  if (job.cleanup) {
    job.cleanup();
  }

  return true;
}

/**
 * Sweeps expired jobs older than 30 minutes and cleans up orphaned temp directories
 */
export function sweepExpiredJobs(now = Date.now()) {
  let cleanedCount = 0;

  for (const [jobId, job] of jobs.entries()) {
    if (now - job.lastAccessedAt > JOB_TTL_MS) {
      console.log(`[JobManager] Evicting expired job ${jobId} (age: ${Math.round((now - job.createdAt) / 1000)}s)`);
      if (job.cleanup) {
        job.cleanup();
      }
      jobs.delete(jobId);
      cleanedCount++;
    }
  }

  // Sweep orphaned temp job folders older than 30 minutes
  try {
    if (fs.existsSync(tempDir)) {
      const entries = fs.readdirSync(tempDir);
      for (const entry of entries) {
        if (entry.startsWith('job-')) {
          const dirPath = path.join(tempDir, entry);
          try {
            const stat = fs.statSync(dirPath);
            if (now - stat.mtimeMs > JOB_TTL_MS) {
              console.log(`[JobManager] Removing orphaned temp folder: ${entry}`);
              fs.rmSync(dirPath, { recursive: true, force: true });
              cleanedCount++;
            }
          } catch (e) {
            /* ignore race conditions */
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[JobManager] Warning during temp directory sweep: ${err.message}`);
  }

  return cleanedCount;
}

/**
 * Starts periodic 10-minute sweep timer
 */
export function startSweepTimer() {
  if (!sweepIntervalId) {
    sweepIntervalId = setInterval(() => sweepExpiredJobs(), 10 * 60 * 1000);
    if (sweepIntervalId.unref) sweepIntervalId.unref();
  }
}

/**
 * Pumps the queue up to MAX_CONCURRENT_JOBS
 */
async function pumpQueue() {
  if (activeCount >= MAX_CONCURRENT_JOBS || jobQueue.length === 0) {
    return;
  }

  const nextJobId = jobQueue.shift();
  const job = jobs.get(nextJobId);

  if (!job || job.cancelled) {
    return pumpQueue();
  }

  activeCount++;
  runJob(job).finally(() => {
    activeCount--;
    pumpQueue();
  });
}

/**
 * Executes a single clipping job through the pipeline
 */
async function runJob(job) {
  const { jobId, videoId, start, end, title, abortEmitter } = job;
  const { jobDir, sourcePath, outputPath } = getJobPaths(jobId, title);

  const startTime = Date.now();
  console.log(`[JOB:${jobId}] [Queue START] Active: ${activeCount}/${MAX_CONCURRENT_JOBS}. videoId=${videoId}, range=${start}s-${end}s`);

  const touchProgress = () => {
    job.lastProgressAt = Date.now();
  };

  try {
    // Stage 1: Disk Space Check
    await checkDiskSpace(jobDir);
    touchProgress();

    if (job.cancelled) return;

    // Stage 2: Metadata Pre-Check (15s timeout)
    job.status = 'fetching';
    job.stage = 'Validating video with YouTube...';
    job.progress = 20;
    touchProgress();

    const meta = await fetchVideoMetadata({
      videoId,
      jobId,
      req: abortEmitter,
      timeoutMs: 15000
    });

    if (meta.duration !== null && meta.duration > 0 && end > meta.duration) {
      throw new AppError(
        ErrorCodes.INVALID_TIMESTAMP,
        400,
        `Requested end timestamp (${end}s) exceeds video duration (${meta.duration}s).`
      );
    }

    if (job.cancelled) return;

    // Stage 3: Section Download via yt-dlp
    job.status = 'fetching';
    job.stage = 'Downloading video segment...';
    job.progress = 45;
    touchProgress();

    await downloadSourceVideo({
      videoId,
      sourcePath,
      start,
      end,
      jobId,
      req: abortEmitter,
      onActivity: touchProgress
    });

    if (job.cancelled) return;

    // Stage 4: Stream Inspection & Cutting
    job.status = 'cutting';
    job.stage = 'Inspecting and trimming streams...';
    job.progress = 75;
    touchProgress();

    const inspection = inspectMediaStreams(sourcePath);
    let strategyUsed = 'ytdlp-direct';

    if (inspection.size > 0 && inspection.hasAudio && inspection.hasVideo) {
      console.log(`[JOB:${jobId}] [Pipeline] Section output valid (size=${Math.round(inspection.size / 1024)}KB). Skipping extra transcode.`);
      fs.copyFileSync(sourcePath, outputPath);
      safeUnlink(sourcePath);
      touchProgress();
    } else {
      console.warn(`[JOB:${jobId}] [Pipeline] Section lacks audio/video or 0 bytes. Transcoding via FFmpeg...`);
      const trimResult = await trimVideo({
        sourcePath,
        outputPath,
        start,
        end,
        jobId,
        req: abortEmitter,
        onActivity: touchProgress
      });
      strategyUsed = trimResult.strategyUsed;
      safeUnlink(sourcePath);
      touchProgress();
    }

    if (job.cancelled) return;

    // Stage 5: Output Validation
    await validateOutputVideo(outputPath, end - start, jobId);
    const outputStat = fs.statSync(outputPath);
    touchProgress();

    // Stage 6: Ready for Delivery
    const durationMs = Date.now() - startTime;
    job.status = 'ready';
    job.stage = 'Ready for download';
    job.progress = 100;
    job.outputPath = outputPath;
    job.fileSize = outputStat.size;
    job.strategyUsed = strategyUsed;
    job.durationMs = durationMs;
    touchProgress();

    console.log(`[JOB:${jobId}] [Queue SUCCESS] Completed in ${durationMs}ms. Size: ${Math.round(outputStat.size / 1024)}KB via ${strategyUsed}`);

  } catch (err) {
    if (job.cancelled) {
      console.log(`[JOB:${jobId}] Cancelled during execution.`);
      return;
    }

    const durationMs = Date.now() - startTime;
    console.error(`[JOB:${jobId}] [Queue FAILED] Failed after ${durationMs}ms:`, err.message);

    job.status = 'failed';
    job.stage = 'Failed';
    job.error = err.userMessage || err.message || 'Video processing failed.';
    job.details = err.details || (typeof err.internalDetails === 'string' ? err.internalDetails.slice(-500) : null);
    touchProgress();

    // Guaranteed directory cleanup on failure
    cleanupJobDirectory(jobId);
  }
}

// Auto-start sweep timer on module load
startSweepTimer();

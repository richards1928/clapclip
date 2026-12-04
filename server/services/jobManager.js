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
  if (isNaN(numStart) || isNaN(numEnd) || !isFinite(numStart) || !isFinite(numEnd) || numStart < 0 || numEnd <= numStart) {
    throw new AppError(
      ErrorCodes.INVALID_TIMESTAMP,
      400,
      'Invalid start or end timestamps: end must be greater than start (>= 0).'
    );
  }

  // 3. No clip length limit — any valid start/end range is allowed
  const clipDuration = numEnd - numStart;
  const isLongClip = clipDuration >= 300;
  const initialStage = isLongClip ? 'Processing long clip… Checking video...' : 'Checking video...';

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
    stage: initialStage,
    progress: 2,
    speed: null,
    eta: null,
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
    stage: initialStage,
    progress: 2,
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
    // Never evict jobs that are currently queued or actively processing
    if (job.status === 'queued' || job.status === 'fetching' || job.status === 'cutting') {
      continue;
    }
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
 * Clears all active/completed jobs and sweeps all temp files immediately
 */
export function clearAllJobs() {
  let cleanedCount = 0;

  for (const [jobId, job] of jobs.entries()) {
    if (job.cleanup) {
      try { job.cleanup(); } catch (e) { /* ignore */ }
    }
    jobs.delete(jobId);
    cleanedCount++;
  }

  jobQueue.length = 0;

  try {
    if (fs.existsSync(tempDir)) {
      const entries = fs.readdirSync(tempDir);
      for (const entry of entries) {
        if (entry.startsWith('job-')) {
          const dirPath = path.join(tempDir, entry);
          try {
            fs.rmSync(dirPath, { recursive: true, force: true });
            cleanedCount++;
          } catch (e) {
            /* ignore */
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[JobManager] Warning during clearAllJobs: ${err.message}`);
  }

  return cleanedCount;
}

/**
 * Parses progress output line from yt-dlp or ffmpeg
 * @param {string} line - Raw stdout or stderr line
 * @param {number} clipLengthSeconds - Total duration of clip in seconds
 * @returns {Object|null} Parsed progress metrics
 */
export function parseProgressLine(line, clipLengthSeconds = 0) {
  if (typeof line !== 'string') return null;
  const text = line.trim();

  // 1. yt-dlp progress format
  // Example: [download]  45.2% of  10.50MiB at   2.10MiB/s ETA 00:08
  if (text.includes('[download]')) {
    const percentMatch = text.match(/([0-9.]+)%/);
    const speedMatch = text.match(/at\s+([0-9.]+\s*[a-zA-Z/]+)/i);
    const etaMatch = text.match(/ETA\s+([0-9:]+)/i);

    if (percentMatch) {
      const rawPercent = parseFloat(percentMatch[1]);
      if (!isNaN(rawPercent)) {
        const speed = speedMatch ? speedMatch[1].trim() : null;
        let eta = etaMatch ? etaMatch[1].trim() : null;
        if (eta && !eta.includes('s') && !eta.includes(':')) {
          eta = `${eta}s`;
        }
        return {
          source: 'ytdlp',
          percent: Math.min(100, Math.max(0, rawPercent)),
          speed,
          eta
        };
      }
    }
  }

  // 2. ffmpeg progress format
  // Example: frame= 120 fps=60 size= 1024kB time=00:00:08.50 bitrate= 987.5kbits/s speed=3.2x
  const timeMatch = text.match(/time=\s*([0-9]{2}):([0-9]{2}):([0-9]{2}(?:\.[0-9]+)?)/);
  if (timeMatch) {
    const hours = parseInt(timeMatch[1], 10);
    const mins = parseInt(timeMatch[2], 10);
    const secs = parseFloat(timeMatch[3]);
    const elapsedSeconds = (hours * 3600) + (mins * 60) + secs;

    const speedMatch = text.match(/speed=\s*([0-9.]+\s*x)/i);
    const speed = speedMatch ? speedMatch[1].trim() : null;

    let percent = null;
    let eta = null;

    if (clipLengthSeconds > 0) {
      percent = Math.min(100, Math.max(0, (elapsedSeconds / clipLengthSeconds) * 100));
      if (speed) {
        const multiplier = parseFloat(speed);
        if (multiplier > 0) {
          const remainingSec = Math.max(0, Math.ceil((clipLengthSeconds - elapsedSeconds) / multiplier));
          const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
          const ss = String(remainingSec % 60).padStart(2, '0');
          eta = remainingSec >= 60 ? `${mm}:${ss}` : `${remainingSec}s`;
        }
      }
    }

    return {
      source: 'ffmpeg',
      timeSeconds: elapsedSeconds,
      percent: percent !== null ? Math.round(percent) : 0,
      speed,
      eta
    };
  }

  return null;
}

/**
 * Calculates overall weighted progress for the download stage (5% -> 90%)
 */
export function calculateDownloadProgress(downloadPercent) {
  const p = Math.min(100, Math.max(0, Number(downloadPercent) || 0));
  return Math.round(5 + (p * 0.85));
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
    const ts = Date.now();
    job.lastProgressAt = ts;
    job.lastAccessedAt = ts;
  };

  const clipDuration = Math.max(1, end - start);
  const isLongClip = clipDuration >= 300;
  const stagePrefix = isLongClip ? 'Processing long clip… ' : '';

  try {
    // Stage 1: Disk Space Check
    await checkDiskSpace(jobDir);
    job.status = 'fetching';
    job.stage = `${stagePrefix}Checking video...`;
    job.progress = Math.max(job.progress, 3);
    touchProgress();

    if (job.cancelled) return;

    // Stage 2: Metadata Pre-Check (60s timeout for long videos/livestreams)
    const meta = await fetchVideoMetadata({
      videoId,
      jobId,
      req: abortEmitter,
      timeoutMs: 60000
    });

    job.progress = Math.max(job.progress, 5);
    touchProgress();

    if (!meta.isCurrentlyLive && meta.duration !== null && meta.duration > 0 && end > meta.duration) {
      throw new AppError(
        ErrorCodes.INVALID_TIMESTAMP,
        400,
        `Requested end timestamp (${end}s) exceeds video duration (${meta.duration}s).`
      );
    }

    if (job.cancelled) return;

    // Stage 3: Section Download via yt-dlp (5% -> 90%)
    job.status = 'fetching';
    job.stage = `${stagePrefix}Downloading video segment...`;
    job.progress = Math.max(job.progress, 5);
    touchProgress();

    const handleProgressChunk = (chunk) => {
      touchProgress();
      if (!chunk) return;
      const lines = chunk.split(/[\r\n]+/);
      for (const line of lines) {
        const parsed = parseProgressLine(line, clipDuration);
        if (parsed && typeof parsed.percent === 'number') {
          const weighted = calculateDownloadProgress(parsed.percent);
          job.progress = Math.min(90, Math.max(job.progress, weighted));
          if (parsed.speed) job.speed = parsed.speed;
          if (parsed.eta) job.eta = parsed.eta;

          if (parsed.speed && parsed.eta) {
            job.stage = `${stagePrefix}Downloading… ${parsed.speed} · ~${parsed.eta} left`;
          } else if (parsed.speed) {
            job.stage = `${stagePrefix}Downloading… ${parsed.speed}`;
          } else if (parsed.eta) {
            job.stage = `${stagePrefix}Downloading… ~${parsed.eta} left`;
          } else {
            job.stage = `${stagePrefix}Downloading video segment (${Math.round(parsed.percent)}%)`;
          }
        }
      }
    };

    const isLiveStream = Boolean(meta.isCurrentlyLive || meta.liveStatus === 'post_live');

    await downloadSourceVideo({
      videoId,
      sourcePath,
      start,
      end,
      isLive: isLiveStream,
      jobId,
      req: abortEmitter,
      onActivity: touchProgress,
      onProgress: handleProgressChunk
    });

    if (job.cancelled) return;

    // Stage 4: Stream Inspection & Cutting (90% -> 98%)
    job.status = 'cutting';
    job.stage = `${stagePrefix}Finishing clip...`;
    job.progress = Math.max(job.progress, 92);
    touchProgress();

    const inspection = inspectMediaStreams(sourcePath);
    let strategyUsed = 'ytdlp-direct';

    if (inspection.size > 0 && inspection.hasAudio && inspection.hasVideo) {
      console.log(`[JOB:${jobId}] [Pipeline] Section output valid (size=${Math.round(inspection.size / 1024)}KB). Skipping extra transcode.`);
      try {
        fs.renameSync(sourcePath, outputPath);
      } catch (renameErr) {
        fs.copyFileSync(sourcePath, outputPath);
        safeUnlink(sourcePath);
      }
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

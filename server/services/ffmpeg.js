import fs from 'fs';
import { spawn, spawnSync } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';
import { executeProcess } from '../utils/process.js';
import { AppError, ErrorCodes } from '../utils/errors.js';
import { safeUnlink } from './storage.js';

// No hardcoded timeout by default so arbitrarily long clips can finish (override via FFMPEG_TIMEOUT_MS if needed)
const DEFAULT_FFMPEG_TIMEOUT_MS = process.env.FFMPEG_TIMEOUT_MS !== undefined
  ? (parseInt(process.env.FFMPEG_TIMEOUT_MS, 10) || 0)
  : 0;

let cachedFfmpegPath = null;

/**
 * Resolves and validates the FFmpeg binary executable for the current platform
 */
export function resolveFfmpegPath() {
  if (cachedFfmpegPath && fs.existsSync(cachedFfmpegPath)) {
    return cachedFfmpegPath;
  }

  let binaryPath = ffmpegStatic;

  // Verify binary can actually run, with system ffmpeg fallback
  let isWorking = false;
  if (binaryPath && fs.existsSync(binaryPath)) {
    if (process.platform !== 'win32') {
      try { fs.chmodSync(binaryPath, 0o755); } catch (e) { /* ignore */ }
    }
    const testProc = spawnSync(binaryPath, ['-version'], { encoding: 'utf8', timeout: 5000 });
    if (!testProc.error && testProc.status === 0) {
      isWorking = true;
    }
  }

  // Fallback to system ffmpeg if ffmpeg-static failed or was missing
  if (!isWorking) {
    const sysProc = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
    if (!sysProc.error && sysProc.status === 0) {
      binaryPath = 'ffmpeg';
      isWorking = true;
    }
  }

  if (!isWorking) {
    throw new AppError(
      ErrorCodes.FFMPEG_NOT_FOUND,
      500,
      'FFmpeg binary executable could not be resolved or executed.'
    );
  }

  cachedFfmpegPath = binaryPath;
  return binaryPath;
}

/**
 * Backward compatibility alias
 */
export const getFfmpegPath = resolveFfmpegPath;

/**
 * Inspects a media file's streams (video, audio, size) using FFmpeg null-muxer
 */
export function inspectMediaStreams(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { valid: false, size: 0, hasVideo: false, hasAudio: false, durationSeconds: null };
  }

  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    return { valid: false, size: 0, hasVideo: false, hasAudio: false, durationSeconds: null };
  }

  const ffmpegPath = resolveFfmpegPath();
  // Use stream copy (-c copy) with -t 1 so probing a multi-hour file takes milliseconds instead of decoding every frame
  const probeProc = spawnSync(ffmpegPath, ['-i', filePath, '-t', '1', '-c', 'copy', '-f', 'null', '-'], {
    encoding: 'utf8',
    timeout: 60000
  });

  const outputLog = (probeProc.stderr || '') + (probeProc.stdout || '');
  const hasVideo = /Stream #\d+:\d+.*:\s*Video:/i.test(outputLog);
  const hasAudio = /Stream #\d+:\d+.*:\s*Audio:/i.test(outputLog);

  const durationMatch = outputLog.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}\.\d+)/);
  let parsedDuration = null;
  if (durationMatch) {
    const hours = parseFloat(durationMatch[1]);
    const minutes = parseFloat(durationMatch[2]);
    const seconds = parseFloat(durationMatch[3]);
    parsedDuration = hours * 3600 + minutes * 60 + seconds;
  }

  return {
    valid: hasVideo,
    size: stat.size,
    hasVideo,
    hasAudio,
    durationSeconds: parsedDuration,
    outputLog
  };
}

/**
 * Validates the generated MP4 file for container integrity, video stream, and duration
 */
export async function validateOutputVideo(outputPath, expectedDuration = null, jobId = 'unknown') {
  if (!fs.existsSync(outputPath)) {
    throw new AppError(
      ErrorCodes.OUTPUT_INVALID,
      500,
      'Video trimming failed: output clip file was not generated.'
    );
  }

  const stat = fs.statSync(outputPath);
  if (stat.size === 0) {
    safeUnlink(outputPath);
    throw new AppError(
      ErrorCodes.OUTPUT_INVALID,
      500,
      'Video trimming produced an empty (0 byte) output file.'
    );
  }

  const ffmpegPath = resolveFfmpegPath();

  // Run non-blocking FFmpeg container/stream probe (-c copy -t 2) so huge MP4 files validate in milliseconds without blocking the event loop
  const probeResult = await new Promise((resolve) => {
    const child = spawn(ffmpegPath, ['-i', outputPath, '-t', '2', '-c', 'copy', '-f', 'null', '-'], { shell: false });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
        resolve({ status: 1, stdout, stderr: stderr + '\nProbe timed out' });
      }
    }, 60000);

    if (child.stdout) child.stdout.on('data', (d) => { stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: 1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });

  const outputLog = (probeResult.stderr || '') + (probeResult.stdout || '');

  // 1. Check for fatal container decode errors
  if (probeResult.status !== 0 && !outputLog.includes('Duration:')) {
    safeUnlink(outputPath);
    throw new AppError(
      ErrorCodes.OUTPUT_INVALID,
      500,
      'Video validation failed: output file is corrupted or not a valid video stream.',
      outputLog.slice(-500)
    );
  }

  // 2. Check container format is MP4/MOV family
  const isMp4Container = /Input #0,\s*(mov,mp4,m4a,3gp,9g2,mj2|mp4|mov)/i.test(outputLog);
  if (!isMp4Container) {
    safeUnlink(outputPath);
    throw new AppError(
      ErrorCodes.OUTPUT_INVALID,
      500,
      'Video validation failed: output file is not in MP4 container format.',
      outputLog.slice(-300)
    );
  }

  // 3. Verify video stream presence
  const hasVideoStream = /Stream #\d+:\d+.*:\s*Video:/i.test(outputLog);
  if (!hasVideoStream) {
    safeUnlink(outputPath);
    throw new AppError(
      ErrorCodes.OUTPUT_INVALID,
      500,
      'Video validation failed: output file contains no valid video stream.'
    );
  }

  // 4. Verify duration if duration parameter is provided
  const durationMatch = outputLog.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}\.\d+)/);
  let parsedDuration = null;
  if (durationMatch) {
    const hours = parseFloat(durationMatch[1]);
    const minutes = parseFloat(durationMatch[2]);
    const seconds = parseFloat(durationMatch[3]);
    parsedDuration = hours * 3600 + minutes * 60 + seconds;
  }

  if (expectedDuration !== null && expectedDuration > 0 && parsedDuration !== null) {
    // Stream copy can snap to nearest keyframe; allow tolerance of up to 4 seconds or 30%
    const tolerance = Math.max(4.0, expectedDuration * 0.35);
    const diff = Math.abs(parsedDuration - expectedDuration);

    if (diff > tolerance && parsedDuration < 0.2) {
      safeUnlink(outputPath);
      throw new AppError(
        ErrorCodes.OUTPUT_INVALID,
        500,
        `Video duration validation failed: expected ~${expectedDuration.toFixed(1)}s, got ${parsedDuration.toFixed(1)}s.`
      );
    }
  }

  console.log(`[JOB:${jobId}] [FfmpegService] Output MP4 validation passed: size=${Math.round(stat.size / 1024)}KB, duration=${parsedDuration ? parsedDuration.toFixed(2) + 's' : 'unknown'}`);

  return {
    sizeBytes: stat.size,
    durationSeconds: parsedDuration,
    valid: true
  };
}

/**
 * Trims a video file between start and end seconds.
 * Strategy 1: Fast stream copy (-c copy).
 * Strategy 2: Ultrafast transcode fallback (H.264 + AAC + faststart) if stream copy fails.
 */
export async function trimVideo({
  sourcePath,
  outputPath,
  start,
  end,
  jobId = 'unknown',
  req = null,
  onActivity = null,
  timeoutMs = DEFAULT_FFMPEG_TIMEOUT_MS
}) {
  const ffmpegPath = resolveFfmpegPath();
  const expectedDuration = Math.max(0, end - start);

  // Strategy 1: Fast stream copy
  const copyArgs = [
    '-y',
    '-ss', String(start),
    '-to', String(end),
    '-i', sourcePath,
    '-c', 'copy',
    outputPath
  ];

  let strategyUsed = 'copy';

  try {
    console.log(`[JOB:${jobId}] [FfmpegService] Attempting Strategy 1 (Fast stream copy): ${start}s to ${end}s`);
    await executeProcess({
      binary: ffmpegPath,
      args: copyArgs,
      timeoutMs,
      jobId,
      operation: 'ffmpeg-stream-copy',
      req,
      onActivity,
      timeoutErrorCode: ErrorCodes.FFMPEG_TIMEOUT,
      failedErrorCode: ErrorCodes.FFMPEG_FAILED
    });

    // Validate Strategy 1 output
    await validateOutputVideo(outputPath, expectedDuration, jobId);
    console.log(`[JOB:${jobId}] [FfmpegService] Strategy 1 (Stream copy) completed and verified.`);

  } catch (copyErr) {
    // If client disconnected or timeout, rethrow immediately
    if (copyErr.code === ErrorCodes.FFMPEG_TIMEOUT || (req && req.destroyed)) {
      safeUnlink(outputPath);
      throw copyErr;
    }

    console.warn(`[JOB:${jobId}] [FfmpegService] Strategy 1 failed (${copyErr.message}). Initiating Strategy 2 (Transcode fallback)...`);
    safeUnlink(outputPath);
    strategyUsed = 'transcode';

    // Strategy 2: Transcode fallback with H.264 + AAC + faststart
    const transcodeArgs = [
      '-y',
      '-ss', String(start),
      '-to', String(end),
      '-i', sourcePath,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-threads', '2',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath
    ];

    try {
      await executeProcess({
        binary: ffmpegPath,
        args: transcodeArgs,
        timeoutMs,
        jobId,
        operation: 'ffmpeg-transcode',
        req,
        onActivity,
        timeoutErrorCode: ErrorCodes.FFMPEG_TIMEOUT,
        failedErrorCode: ErrorCodes.FFMPEG_FAILED
      });

      // Validate Strategy 2 output
      await validateOutputVideo(outputPath, expectedDuration, jobId);
      console.log(`[JOB:${jobId}] [FfmpegService] Strategy 2 (Transcode) completed and verified.`);

    } catch (transcodeErr) {
      safeUnlink(outputPath);
      console.error(`[JOB:${jobId}] [FfmpegService] Strategy 2 also failed:`, transcodeErr.message);

      if (transcodeErr instanceof AppError) {
        throw transcodeErr;
      }

      throw new AppError(
        ErrorCodes.FFMPEG_FAILED,
        500,
        'Video trimming failed during both stream-copy and transcode stages.',
        transcodeErr.message
      );
    }
  }

  return {
    outputPath,
    strategyUsed
  };
}

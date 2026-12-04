import fs from 'fs';
import { downloadSourceVideo, fetchVideoMetadata } from './ytdlp.js';
import { trimVideo, validateOutputVideo, inspectMediaStreams } from './ffmpeg.js';
import { getJobPaths, cleanupJobDirectory, checkDiskSpace, safeUnlink } from './storage.js';
import { AppError, ErrorCodes } from '../utils/errors.js';
import { validateVideoId } from '../utils/helpers.js';

/**
 * Validates all input parameters for video clipping
 */
export function validateClipInput({ videoId, start, end, videoDuration = null }) {
  // 1. Video ID validation
  if (!videoId || !validateVideoId(videoId)) {
    throw new AppError(
      ErrorCodes.INVALID_VIDEO,
      400,
      'Invalid YouTube video ID format. Must be an 11-character alphanumeric string.'
    );
  }

  // 2. Start timestamp validation
  const numStart = Number(start);
  if (isNaN(numStart) || !isFinite(numStart) || numStart < 0) {
    throw new AppError(
      ErrorCodes.INVALID_TIMESTAMP,
      400,
      'Invalid start timestamp: must be a positive number greater than or equal to 0.'
    );
  }

  // 3. End timestamp validation
  const numEnd = Number(end);
  if (isNaN(numEnd) || !isFinite(numEnd) || numEnd <= numStart) {
    throw new AppError(
      ErrorCodes.INVALID_TIMESTAMP,
      400,
      'Invalid end timestamp: must be greater than start timestamp.'
    );
  }

  // 4. Total video duration boundary validation (if known) — no maximum clip length limit
  if (videoDuration !== null && videoDuration > 0) {
    if (numStart >= videoDuration) {
      throw new AppError(
        ErrorCodes.INVALID_TIMESTAMP,
        400,
        `Start timestamp (${numStart}s) exceeds total video duration (${videoDuration}s).`
      );
    }
    if (numEnd > videoDuration) {
      throw new AppError(
        ErrorCodes.INVALID_TIMESTAMP,
        400,
        `Requested end timestamp (${numEnd}s) exceeds video duration (${videoDuration}s).`
      );
    }
  }

  return {
    videoId,
    start: numStart,
    end: numEnd
  };
}

/**
 * Executes the complete, hardened YouTube -> yt-dlp -> FFmpeg pipeline
 */
export async function clipYoutubeVideo(videoIdOrOptions, maybeStart, maybeEnd, maybeTitle, maybeReq) {
  // Support both object and positional parameter signatures
  let videoId, start, end, title, req, videoDuration;

  if (typeof videoIdOrOptions === 'object' && videoIdOrOptions !== null) {
    ({ videoId, start, end, title = 'clip', req = null, videoDuration = null } = videoIdOrOptions);
  } else {
    videoId = videoIdOrOptions;
    start = maybeStart;
    end = maybeEnd;
    title = maybeTitle || 'clip';
    req = maybeReq || null;
  }

  // 1. Strict Numeric & Format Input Validation
  const validated = validateClipInput({ videoId, start, end, videoDuration });
  const clipStart = validated.start;
  const clipEnd = validated.end;

  // 2. Generate unique Job ID and isolate working directory
  const jobId = `clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const { jobDir, sourcePath, outputPath } = getJobPaths(jobId, title);

  const startTime = Date.now();
  console.log(`[JOB:${jobId}] [Pipeline START] videoId=${videoId}, range=${clipStart}s-${clipEnd}s, dir=${jobDir}`);

  try {
    // 3. Disk Space Protection Check
    await checkDiskSpace(jobDir);

    // 4. Pre-check with yt-dlp -J (60s timeout): reject end > duration before downloading (skip for active livestreams)
    console.log(`[JOB:${jobId}] [Pipeline STAGE 0] Running metadata pre-check...`);
    const metadata = await fetchVideoMetadata({ videoId, jobId, req, timeoutMs: 60000 });
    if (!metadata.isCurrentlyLive && metadata.duration !== null && metadata.duration > 0) {
      if (clipEnd > metadata.duration) {
        throw new AppError(
          ErrorCodes.INVALID_TIMESTAMP,
          400,
          `Requested end timestamp (${clipEnd}s) exceeds video duration (${metadata.duration}s).`
        );
      }
    }

    const isLiveStream = Boolean(metadata.isCurrentlyLive || metadata.liveStatus === 'post_live');

    // 5. Download section via yt-dlp
    console.log(`[JOB:${jobId}] [Pipeline STAGE 1] Downloading section (${clipStart}s-${clipEnd}s, isLive=${isLiveStream}) with yt-dlp...`);
    await downloadSourceVideo({
      videoId,
      sourcePath,
      start: clipStart,
      end: clipEnd,
      isLive: isLiveStream,
      jobId,
      req
    });

    const sourceStat = fs.statSync(sourcePath);
    console.log(`[JOB:${jobId}] [Pipeline STAGE 1 COMPLETE] Downloaded section size: ${Math.round(sourceStat.size / 1024)}KB`);

    // 6. Inspect media streams: skip extra transcode unless 0-bytes or lacks audio
    const inspection = inspectMediaStreams(sourcePath);
    let strategyUsed = 'ytdlp-direct';

    if (inspection.size > 0 && inspection.hasAudio && inspection.hasVideo) {
      console.log(`[JOB:${jobId}] [Pipeline STAGE 2] Section output valid (size=${Math.round(inspection.size / 1024)}KB, video=true, audio=true). Skipping extra transcode.`);
      try {
        fs.renameSync(sourcePath, outputPath);
      } catch (renameErr) {
        fs.copyFileSync(sourcePath, outputPath);
        safeUnlink(sourcePath);
      }
    } else {
      console.warn(`[JOB:${jobId}] [Pipeline STAGE 2] Section output requires FFmpeg (size=${inspection.size}, audio=${inspection.hasAudio}). Falling back to FFmpeg transcode...`);
      const trimResult = await trimVideo({
        sourcePath,
        outputPath,
        start: clipStart,
        end: clipEnd,
        jobId,
        req
      });
      strategyUsed = trimResult.strategyUsed;
      safeUnlink(sourcePath);
    }

    // 7. Validate output file
    const outputStat = fs.statSync(outputPath);
    await validateOutputVideo(outputPath, clipEnd - clipStart, jobId);
    const durationMs = Date.now() - startTime;
    console.log(`[JOB:${jobId}] [Pipeline SUCCESS] Completed in ${durationMs}ms. Output: ${Math.round(outputStat.size / 1024)}KB via ${strategyUsed}`);

    return {
      jobId,
      jobDir,
      outputPath,
      sourceSize: sourceStat.size,
      clipSize: outputStat.size,
      strategyUsed,
      durationMs,
      cleanup: () => cleanupJobDirectory(jobId)
    };

  } catch (err) {
    const durationMs = Date.now() - startTime;
    console.error(`[JOB:${jobId}] [Pipeline FAILED] Failed after ${durationMs}ms:`, err.message);

    // Guaranteed cleanup on failure
    cleanupJobDirectory(jobId);

    if (err instanceof AppError) {
      throw err;
    }

    throw new AppError(
      ErrorCodes.YTDLP_FAILED,
      500,
      `Video processing failed: ${err.message}`,
      err.stack
    );
  }
}

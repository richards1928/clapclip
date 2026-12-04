import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { downloadFile, validateVideoId } from '../utils/helpers.js';
import { executeProcess } from '../utils/process.js';
import { AppError, ErrorCodes, classifyYtdlpError } from '../utils/errors.js';
import { getFfmpegPath } from './ffmpeg.js';
import { getDataDir } from './storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const binDir = path.resolve(__dirname, '../../bin');

// No hardcoded timeout by default so arbitrarily long clips can complete (override via YTDLP_TIMEOUT_MS if needed)
const DEFAULT_YTDLP_TIMEOUT_MS = process.env.YTDLP_TIMEOUT_MS !== undefined
  ? (parseInt(process.env.YTDLP_TIMEOUT_MS, 10) || 0)
  : 0;

export const FORMAT_CHAIN = 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b';

/**
 * Resolves the platform-specific yt-dlp binary path and validates execution
 */
export async function resolveYtdlpBinary() {
  if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
    return process.env.YTDLP_PATH;
  }

  let binName = 'yt-dlp';
  let downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

  if (process.platform === 'win32') {
    binName = 'yt-dlp.exe';
    downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
  } else if (process.platform === 'darwin') {
    binName = 'yt-dlp_macos';
    downloadUrl = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
  }

  const binPath = path.join(binDir, binName);

  if (!fs.existsSync(binPath)) {
    console.log(`[YtdlpService] Binary ${binName} not found at ${binPath}. Downloading for platform ${process.platform}...`);
    try {
      await downloadFile(downloadUrl, binPath);
    } catch (err) {
      throw new AppError(
        ErrorCodes.YTDLP_NOT_FOUND,
        500,
        `yt-dlp binary could not be found or downloaded for ${process.platform}: ${err.message}`
      );
    }
  }

  // Ensure executable permissions on POSIX systems and clear macOS quarantine flag if present
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(binPath, 0o755);
    } catch (err) {
      console.warn(`[YtdlpService] Warning: chmod 0755 failed on ${binPath}: ${err.message}`);
    }
    if (process.platform === 'darwin') {
      try {
        spawnSync('xattr', ['-d', 'com.apple.quarantine', binPath], { encoding: 'utf8', timeout: 3000 });
      } catch (e) { /* ignore if xattr unavailable or attribute not set */ }
    }
  }

  // Verify binary can actually run (15s timeout to accommodate macOS PyInstaller first-launch unpack)
  const testProc = spawnSync(binPath, ['--version'], { encoding: 'utf8', timeout: 15000 });
  if (testProc.error || testProc.status !== 0) {
    // Fallback to system yt-dlp in PATH (e.g. Homebrew `brew install yt-dlp` on macOS)
    const sysProc = spawnSync('yt-dlp', ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (!sysProc.error && sysProc.status === 0) {
      return 'yt-dlp';
    }
    const errorDetails = testProc.error ? testProc.error.message : (testProc.stderr || 'Non-zero exit');
    throw new AppError(
      ErrorCodes.YTDLP_NOT_FOUND,
      500,
      `yt-dlp binary at ${binPath} is not executable: ${errorDetails}`
    );
  }

  return binPath;
}

/**
 * Backward compatibility alias
 */
export const ensureYtdlpBinary = resolveYtdlpBinary;

/**
 * Decodes base64-encoded Netscape cookies from YTDLP_COOKIES_B64 into DATA_DIR/cookies.txt
 * with mode 0o600 on server startup, and sets COOKIES_FILE. Never logs contents.
 */
export function initCookiesFromEnv() {
  const b64 = process.env.YTDLP_COOKIES_B64;
  if (!b64 || typeof b64 !== 'string') return;

  try {
    const dataDir = getDataDir();
    const cookiePath = path.join(dataDir, 'cookies.txt');
    const content = Buffer.from(b64.trim(), 'base64').toString('utf8');
    fs.writeFileSync(cookiePath, content, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(cookiePath, 0o600);
    } catch (e) {
      /* ignore on Windows where chmod 600 is unsupported */
    }
    process.env.COOKIES_FILE = cookiePath;
    console.log('[YtdlpService] Initialized cookies from YTDLP_COOKIES_B64.');
  } catch (err) {
    console.warn(`[YtdlpService] Warning: Failed to decode YTDLP_COOKIES_B64: ${err.message}`);
  }
}

/**
 * Resolves path to cookies file with strict verification
 */
export function getYtdlpCookiesPath() {
  const envPath = process.env.COOKIES_FILE || process.env.YTDLP_COOKIES;

  if (envPath) {
    if (fs.existsSync(envPath)) {
      return envPath;
    }
    console.warn(`[YtdlpService] Warning: Configured COOKIES_FILE/YTDLP_COOKIES file does not exist: ${envPath}`);
    return null;
  }

  // Check DATA_DIR/cookies.txt
  const dataCookiePath = path.join(getDataDir(), 'cookies.txt');
  if (fs.existsSync(dataCookiePath)) {
    return dataCookiePath;
  }

  // Fallback to local cookies.txt in root only if physically present
  const rootCookiePath = path.resolve(__dirname, '../../cookies.txt');
  if (fs.existsSync(rootCookiePath)) {
    return rootCookiePath;
  }

  return null;
}

/**
 * Pre-checks video metadata via yt-dlp -J with a 60-second timeout.
 * Returns { videoId, title, duration, isLive, isCurrentlyLive, wasLive, liveStatus, raw }.
 */
export async function fetchVideoMetadata({ videoId, jobId = 'precheck', req = null, timeoutMs = 60000 }) {
  if (!videoId || !validateVideoId(videoId)) {
    throw new AppError(
      ErrorCodes.INVALID_VIDEO,
      400,
      'Invalid YouTube video ID format. Must be an 11-character alphanumeric string.'
    );
  }

  const ytdlpPath = await resolveYtdlpBinary();
  const args = [
    '--no-playlist',
    '--skip-download',
    '-J',
    `https://www.youtube.com/watch?v=${videoId}`
  ];

  try {
    console.log(`[JOB:${jobId}] [YtdlpService] Fetching metadata (pre-check, timeout ${timeoutMs}ms) for videoId=${videoId}...`);
    const result = await executeProcess({
      binary: ytdlpPath,
      args,
      timeoutMs,
      jobId,
      operation: 'yt-dlp-precheck',
      req,
      timeoutErrorCode: ErrorCodes.YTDLP_TIMEOUT,
      failedErrorCode: ErrorCodes.YTDLP_FAILED
    });

    const info = JSON.parse(result.stdout);
    const duration = typeof info.duration === 'number' ? info.duration : null;
    const title = info.title || 'YouTube Video';
    const isCurrentlyLive = Boolean(info.is_live);
    const wasLive = Boolean(info.was_live);
    const liveStatus = info.live_status || null;
    const isLive = isCurrentlyLive || wasLive;

    console.log(`[JOB:${jobId}] [YtdlpService] Pre-check succeeded: title="${title}", duration=${duration}s, isLive=${isLive} (is_live=${isCurrentlyLive}, was_live=${wasLive}, live_status=${liveStatus})`);

    return {
      videoId,
      title,
      duration,
      isLive,
      isCurrentlyLive,
      wasLive,
      liveStatus,
      raw: info
    };
  } catch (err) {
    console.error(`[JOB:${jobId}] [YtdlpService ERROR] Pre-check failed. Full stderr:\n${err.internalDetails || err.message}`);
    const classified = (err instanceof AppError && err.code !== ErrorCodes.YTDLP_FAILED)
      ? err
      : classifyYtdlpError(err.internalDetails || err.message);
    throw classified;
  }
}

/**
 * Downloads video segment via yt-dlp using:
 * - Robust format fallback chain
 * - Direct section download (--download-sections "*START-END" --force-keyframes-at-cuts)
 * - 3-stage retry policy:
 *   1) yt-dlp defaults
 *   2) Alternative player clients (--extractor-args "youtube:player_client=...") with 2s backoff
 *   3) Cookies if COOKIES_FILE set with 5s backoff
 * - Bounded retries: --retries 5 --fragment-retries 5 --no-playlist
 */
export async function downloadSourceVideo({
  videoId,
  sourcePath,
  start = null,
  end = null,
  isLive = false,
  jobId = 'unknown',
  req = null,
  onActivity = null,
  onProgress = null,
  timeoutMs = DEFAULT_YTDLP_TIMEOUT_MS
}) {
  if (!videoId || !validateVideoId(videoId)) {
    throw new AppError(
      ErrorCodes.INVALID_VIDEO,
      400,
      'Invalid YouTube video ID format. Must be an 11-character alphanumeric string.'
    );
  }

  const ytdlpPath = await resolveYtdlpBinary();
  const ffmpegBinary = getFfmpegPath();
  const cookiePath = getYtdlpCookiesPath();

  // 1. Build base arguments array (Strictly array arguments, no shell strings)
  const baseArgs = [
    '--newline',
    '--ffmpeg-location', ffmpegBinary,
    '--js-runtimes', 'node',
    '-f', FORMAT_CHAIN,
    '--merge-output-format', 'mp4',
    '--retries', '5',
    '--fragment-retries', '5',
    '--no-playlist'
  ];

  // For active/post-live livestreams (youtube.com/live/...), add --live-from-start so
  // --download-sections can download past segments from the DVR buffer instead of the live edge.
  if (isLive) {
    baseArgs.push('--live-from-start');
  }

  // 2. Add section download if start and end are provided
  if (start !== null && end !== null && !isNaN(Number(start)) && !isNaN(Number(end))) {
    const clipDuration = Number(end) - Number(start);
    baseArgs.push('--download-sections', `*${start}-${end}`);
    // --force-keyframes-at-cuts forces a full CPU re-encode, which is very slow on long clips or livestreams.
    // Use it for short non-live clips (<= 3 min) for frame accuracy; stream-copy long clips for speed.
    if (!isLive && clipDuration <= 180) {
      baseArgs.push('--force-keyframes-at-cuts');
    }
  }

  baseArgs.push(
    `https://www.youtube.com/watch?v=${videoId}`,
    '-o', sourcePath
  );

  const playerClientArg = process.env.YTDLP_PLAYER_CLIENTS || 'default,web_safari';
  let lastError = null;

  // 3. Max 3 Attempts with exponential backoff & client/cookie fallbacks
  for (let attempt = 1; attempt <= 3; attempt++) {
    const currentArgs = [...baseArgs];

    if (attempt === 1) {
      // Attempt 1: yt-dlp defaults (no player_client override, no cookies)
      console.log(`[JOB:${jobId}] [YtdlpService] Initiating download (Attempt 1/3 - Default player client)...`);
    } else if (attempt === 2) {
      // Attempt 2: Alternative player client with 2-second backoff
      console.log(`[JOB:${jobId}] [YtdlpService] Waiting 2s before Attempt 2 (Player client: ${playerClientArg})...`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      currentArgs.unshift('--extractor-args', `youtube:player_client=${playerClientArg}`);
      console.log(`[JOB:${jobId}] [YtdlpService] Initiating download (Attempt 2/3 - ${playerClientArg})...`);
    } else if (attempt === 3) {
      // Attempt 3: Alternative player client + cookies if COOKIES_FILE set, with 5-second backoff
      console.log(`[JOB:${jobId}] [YtdlpService] Waiting 5s before Attempt 3...`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
      currentArgs.unshift('--extractor-args', `youtube:player_client=${playerClientArg}`);
      const cookiesConfigured = Boolean(process.env.COOKIES_FILE || process.env.YTDLP_COOKIES);
      if (cookiesConfigured && cookiePath) {
        console.log(`[JOB:${jobId}] [YtdlpService] Attempt 3 using configured cookies: ${cookiePath}`);
        currentArgs.unshift('--cookies', cookiePath);
      } else {
        console.log(`[JOB:${jobId}] [YtdlpService] Attempt 3 running without cookies (COOKIES_FILE not set).`);
      }
    }

    try {
      await executeProcess({
        binary: ytdlpPath,
        args: currentArgs,
        timeoutMs,
        jobId,
        operation: `yt-dlp-attempt-${attempt}`,
        req,
        onActivity,
        onProgress,
        timeoutErrorCode: ErrorCodes.YTDLP_TIMEOUT,
        failedErrorCode: ErrorCodes.YTDLP_FAILED
      });

      if (!fs.existsSync(sourcePath)) {
        throw new AppError(
          ErrorCodes.YTDLP_FAILED,
          500,
          'yt-dlp completed successfully but source video file was not generated.'
        );
      }

      const stat = fs.statSync(sourcePath);
      if (stat.size === 0) {
        throw new AppError(
          ErrorCodes.YTDLP_FAILED,
          500,
          'yt-dlp generated an empty (0 byte) source video file.'
        );
      }

      console.log(`[JOB:${jobId}] [YtdlpService] Video section downloaded successfully on attempt ${attempt}: ${Math.round(stat.size / 1024)}KB`);
      return sourcePath;

    } catch (err) {
      // Log the full stderr on the server for every failure
      const rawStderr = err.internalDetails || err.message || '';
      console.error(`[JOB:${jobId}] [YtdlpService ERROR] Attempt ${attempt} failed. Full stderr:\n${rawStderr}`);

      lastError = err;

      // Abort immediately on timeout or client connection abort
      if (err.code === ErrorCodes.YTDLP_TIMEOUT || (req && req.destroyed)) {
        throw err;
      }

      // If user input error, don't retry
      if (err.code === ErrorCodes.INVALID_VIDEO || err.code === ErrorCodes.INVALID_TIMESTAMP) {
        throw err;
      }

      const classified = (err instanceof AppError && err.code !== ErrorCodes.YTDLP_FAILED && err.code !== ErrorCodes.YTDLP_UNKNOWN)
        ? err
        : classifyYtdlpError(rawStderr);

      // If this was the last attempt, throw the classified error
      if (attempt === 3) {
        throw classified;
      }
    }
  }

  // Fallback throw if loop exited without returning
  throw classifyYtdlpError(lastError ? (lastError.internalDetails || lastError.message) : 'Unknown extraction failure');
}

/**
 * Structured Error System for ClapClip Video Processing Engine
 */

export const ErrorCodes = {
  YOUTUBE_UNAVAILABLE: 'YOUTUBE_UNAVAILABLE',
  YOUTUBE_PRIVATE: 'YOUTUBE_PRIVATE',
  YOUTUBE_LOGIN_REQUIRED: 'YOUTUBE_LOGIN_REQUIRED',
  YOUTUBE_BOT_CHECK: 'YOUTUBE_BOT_CHECK',
  YOUTUBE_RATE_LIMITED: 'YOUTUBE_RATE_LIMITED',
  YOUTUBE_REMOVED: 'YOUTUBE_REMOVED',
  YOUTUBE_MEMBERS_ONLY: 'YOUTUBE_MEMBERS_ONLY',
  YOUTUBE_AGE_RESTRICTED: 'YOUTUBE_AGE_RESTRICTED',
  YOUTUBE_REGION_BLOCKED: 'YOUTUBE_REGION_BLOCKED',
  YOUTUBE_LIVE_NOT_FINISHED: 'YOUTUBE_LIVE_NOT_FINISHED',
  FORMAT_UNAVAILABLE: 'FORMAT_UNAVAILABLE',
  YTDLP_UNKNOWN: 'YTDLP_UNKNOWN',
  YTDLP_NOT_FOUND: 'YTDLP_NOT_FOUND',
  YTDLP_TIMEOUT: 'YTDLP_TIMEOUT',
  YTDLP_FAILED: 'YTDLP_FAILED',
  NETWORK_ERROR: 'NETWORK_ERROR',
  FFMPEG_NOT_FOUND: 'FFMPEG_NOT_FOUND',
  FFMPEG_TIMEOUT: 'FFMPEG_TIMEOUT',
  FFMPEG_FAILED: 'FFMPEG_FAILED',
  INVALID_VIDEO: 'INVALID_VIDEO',
  INVALID_TIMESTAMP: 'INVALID_TIMESTAMP',
  DISK_SPACE_INSUFFICIENT: 'DISK_SPACE_INSUFFICIENT',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  CLOUD_YOUTUBE_BOT_DETECTION: 'CLOUD_YOUTUBE_BOT_DETECTION'
};

/**
 * Extracts and sanitizes the last N lines of stderr, redacting credentials and tokens.
 */
export function extractSanitizedStderrLines(stderr = '', maxLines = 8) {
  if (!stderr) return '';
  const lines = String(stderr).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const tail = lines.slice(-maxLines);
  return tail.map(line => {
    return line
      .replace(/--cookies\s+[^\s]+/gi, '--cookies [REDACTED]')
      .replace(/([?&](?:access_token|token|session|auth|key|secret)=)[^\s&]+/gi, '$1[REDACTED]')
      .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi, '[EMAIL]')
      .replace(/[a-zA-Z0-9_\-\.\/\\]*cookies[a-zA-Z0-9_\-\.\/\\]*/gi, '[COOKIE_FILE]');
  }).join('\n');
}

export class AppError extends Error {
  constructor(code, statusCode, userMessage, internalDetails = null, retryable = false, details = null) {
    super(userMessage);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.userMessage = userMessage;
    this.internalDetails = internalDetails;
    this.retryable = retryable;
    this.details = details || (typeof internalDetails === 'string' ? extractSanitizedStderrLines(internalDetails) : null);
  }

  toJSON() {
    return {
      error: this.code,
      message: this.userMessage,
      details: this.details || null
    };
  }
}

/**
 * Classifies yt-dlp stderr output and exit code into structured AppError.
 * Honest error classification: only says "unavailable" if stderr literally says it.
 */
export function classifyYtdlpError(stderr = '', exitCode = 1) {
  const text = (stderr || '').toLowerCase();
  const sanitizedDetails = extractSanitizedStderrLines(stderr, 8);

  // 1. YouTube Bot Check / Cloud IP blocking
  if (text.includes("sign in to confirm you're not a bot") || text.includes('bot detection') || text.includes('confirm you’re not a bot')) {
    return new AppError(
      ErrorCodes.YOUTUBE_BOT_CHECK,
      403,
      'YouTube requested bot verification (cookies required). Extraction blocked.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 2. Video Removed / Account Terminated
  if (
    text.includes('video has been removed') ||
    text.includes('this video has been removed') ||
    text.includes('removed by the uploader') ||
    text.includes('removed by the user') ||
    text.includes('account associated with this video has been terminated')
  ) {
    return new AppError(
      ErrorCodes.YOUTUBE_REMOVED,
      404,
      'This YouTube video has been removed.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 3. Members-only Content
  if (
    text.includes('members-only') ||
    text.includes('join this channel to get access to members-only content') ||
    text.includes("this video is available to this channel's members")
  ) {
    return new AppError(
      ErrorCodes.YOUTUBE_MEMBERS_ONLY,
      403,
      'This video is restricted to channel members.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 4. Age-restricted Content
  if (
    text.includes('sign in to confirm your age') ||
    text.includes('age-restricted') ||
    text.includes('age confirmation') ||
    text.includes('inappropriate for some users')
  ) {
    return new AppError(
      ErrorCodes.YOUTUBE_AGE_RESTRICTED,
      403,
      'This video is age-restricted and requires sign-in cookies.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 5. Region-blocked / Geo-restricted
  if (
    text.includes('not available in your country') ||
    text.includes('blocked in your country') ||
    text.includes('has not made this video available in your country') ||
    text.includes('geoblocked') ||
    text.includes('geo-restricted')
  ) {
    return new AppError(
      ErrorCodes.YOUTUBE_REGION_BLOCKED,
      403,
      'This video is region-blocked in the server location.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 6. Live Stream or Premiere Not Finished
  if (
    text.includes('this live event will begin in') ||
    text.includes('live stream recording is not available') ||
    text.includes('premiere will begin in') ||
    text.includes('live stream has not finished') ||
    text.includes('is still streaming') ||
    text.includes('live event has not started') ||
    text.includes('is a live stream')
  ) {
    return new AppError(
      ErrorCodes.YOUTUBE_LIVE_NOT_FINISHED,
      400,
      'This live stream or premiere has not finished broadcasting.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 7. Format Unavailable
  if (
    text.includes('requested format is not available') ||
    text.includes('no video formats found') ||
    text.includes('format not available') ||
    text.includes('requested format not available')
  ) {
    return new AppError(
      ErrorCodes.FORMAT_UNAVAILABLE,
      400,
      'The requested video/audio format is not available for this video.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 8. Private Video
  if (text.includes('private video') || text.includes('this video is private')) {
    return new AppError(
      ErrorCodes.YOUTUBE_PRIVATE,
      403,
      'This YouTube video is private.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 9. Login / Account Required
  if (text.includes('sign in if you have been granted access') || text.includes('sign in') || text.includes('login required')) {
    return new AppError(
      ErrorCodes.YOUTUBE_LOGIN_REQUIRED,
      403,
      'This YouTube video requires account authentication.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 10. Rate Limited / 429
  if (text.includes('429') || text.includes('too many requests') || text.includes('rate-limit') || text.includes('rate limited')) {
    return new AppError(
      ErrorCodes.YOUTUBE_RATE_LIMITED,
      429,
      'YouTube rate limit encountered. Please try again later.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 11. Network / Connection Errors (Retryable)
  if (
    text.includes('unable to download webpage') ||
    text.includes('connection reset') ||
    text.includes('timed out') ||
    text.includes('etimedout') ||
    text.includes('econnreset') ||
    text.includes('network is unreachable') ||
    text.includes('getaddrinfo enotfound') ||
    text.includes('temporary failure in name resolution')
  ) {
    return new AppError(
      ErrorCodes.NETWORK_ERROR,
      503,
      'A temporary network connection error occurred while contacting YouTube.',
      stderr,
      true,
      sanitizedDetails
    );
  }

  // 12. Video Unavailable (STRICT: only if stderr literally says 'video unavailable')
  if (text.includes('video unavailable') || text.includes('this video is unavailable')) {
    return new AppError(
      ErrorCodes.YOUTUBE_UNAVAILABLE,
      404,
      'The requested YouTube video is unavailable.',
      stderr,
      false,
      sanitizedDetails
    );
  }

  // 13. Default / Unknown yt-dlp failure
  return new AppError(
    ErrorCodes.YTDLP_UNKNOWN,
    500,
    'Video extraction failed. Please check the video URL and try again.',
    stderr,
    false,
    sanitizedDetails
  );
}

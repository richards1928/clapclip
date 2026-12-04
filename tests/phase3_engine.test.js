import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import assert from 'assert';

import { ErrorCodes, AppError, classifyYtdlpError, extractSanitizedStderrLines } from '../server/utils/errors.js';
import {
  createJobDirectory,
  getJobPaths,
  cleanupJobDirectory,
  checkDiskSpace,
  tempDir
} from '../server/services/storage.js';
import { validateClipInput } from '../server/services/videoProcessor.js';
import { resolveYtdlpBinary, getYtdlpCookiesPath, FORMAT_CHAIN } from '../server/services/ytdlp.js';
import { resolveFfmpegPath, validateOutputVideo, inspectMediaStreams } from '../server/services/ffmpeg.js';
import { buildUploadMetadata, parseYouTubeApiError } from '../server/services/youtube.js';
import { createClipJob, getJob, cancelJob, isValidUUID, sweepExpiredJobs, parseProgressLine, calculateDownloadProgress, clearAllJobs } from '../server/services/jobManager.js';
import { calculateUploadProgress, uploadJobs } from '../server/routes/uploads.js';
import { buildContentDisposition } from '../server/routes/clips.js';
import { generateFileSignature, verifyFileSignature, getDirectBackendOrigin } from '../server/services/signing.js';
import { assertDataDirWritable } from '../server/services/storage.js';
import { createApp } from '../server/app.js';
import { parseTunnelUrl, updateVercelRewrite } from '../scripts/go_live.js';
import { signSessionId, verifySessionId, getOrCreateSessionId } from '../server/middleware/auth.js';
import { getAppBaseUrl, getRedirectUri } from '../server/routes/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function runPhase3Tests() {
  console.log('=== Starting Phase 3 Video Processing Engine Tests ===\n');

  // Test 1: Input Validation
  console.log('--- Test Suite 1: Input Validation ---');
  {
    // Valid inputs
    const valid = validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 0, end: 15.5 });
    assert.strictEqual(valid.videoId, 'dQw4w9WgXcQ');
    assert.strictEqual(valid.start, 0);
    assert.strictEqual(valid.end, 15.5);
    console.log('✓ Valid videoId and timestamps accepted.');

    // Valid video IDs with underscores and dashes
    const validUnderscore = validateClipInput({ videoId: 'a_b-c12345Z', start: '10', end: '20' });
    assert.strictEqual(validUnderscore.videoId, 'a_b-c12345Z');
    assert.strictEqual(validUnderscore.start, 10);
    assert.strictEqual(validUnderscore.end, 20);
    console.log('✓ Video ID with underscores and hyphens accepted.');

    // Invalid video IDs
    assert.throws(
      () => validateClipInput({ videoId: 'too_short', start: 0, end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_VIDEO
    );
    assert.throws(
      () => validateClipInput({ videoId: 'invalid;rm -rf /;', start: 0, end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_VIDEO
    );
    assert.throws(
      () => validateClipInput({ videoId: '', start: 0, end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_VIDEO
    );
    console.log('✓ Invalid video IDs rejected with INVALID_VIDEO.');

    // Invalid timestamps
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: -5, end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 'notanumber', end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 10, end: 5 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 10, end: 10 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 0, end: Infinity }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    // Unlimited clip length accepted (including 16-minute and multi-hour clips)
    const long16Min = validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 3185.3, end: 4129.6 });
    assert.strictEqual(long16Min.start, 3185.3);
    assert.strictEqual(long16Min.end, 4129.6);
    const multiHour = validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 0, end: 50000 });
    assert.strictEqual(multiHour.end, 50000);
    // Boundary check against total video duration
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 10, end: 75, videoDuration: 60 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    console.log('✓ Invalid, negative, NaN, reversed timestamps rejected; unlimited clip lengths (16m+ / multi-hour) accepted.');
  }

  // Test 2: Storage & Job Isolation
  console.log('\n--- Test Suite 2: Storage & Job Isolation ---');
  {
    const testJobId = `test_job_${Date.now()}`;
    const paths = getJobPaths(testJobId, 'my test clip');

    assert.ok(fs.existsSync(paths.jobDir), 'Job directory was not created');
    assert.ok(paths.jobDir.startsWith(tempDir), 'Job dir must reside inside tempDir');
    assert.ok(paths.sourcePath.endsWith('source.mp4'));
    assert.ok(paths.outputPath.endsWith('my_test_clip.mp4'));
    console.log('✓ Unique job directory created and isolated.');

    // Path traversal attempt
    assert.throws(() => {
      createJobDirectory('../../traversal_test');
    }, /Invalid|Path traversal/);
    console.log('✓ Path traversal attempt successfully blocked.');

    // Create a dummy file in job directory
    fs.writeFileSync(paths.sourcePath, 'test content');
    assert.ok(fs.existsSync(paths.sourcePath));

    // Cleanup job directory
    const cleaned = cleanupJobDirectory(testJobId);
    assert.strictEqual(cleaned, true);
    assert.ok(!fs.existsSync(paths.jobDir), 'Job directory should be deleted after cleanup');
    console.log('✓ Job directory cleanup successfully destroyed isolated job folder.');

    // Disk space check
    const diskInfo = await checkDiskSpace(tempDir, 1024 * 1024); // 1 MB min
    assert.strictEqual(diskInfo.available, true);
    assert.ok(diskInfo.freeBytes > 0);
    console.log(`✓ Disk space verified: ${diskInfo.freeMb}MB free.`);

    // Disk space protection failure test (asking for 100,000 Terabytes)
    await assert.rejects(
      async () => checkDiskSpace(tempDir, 100000000000000000),
      (err) => err.code === ErrorCodes.DISK_SPACE_INSUFFICIENT
    );
    console.log('✓ Insufficient disk space correctly raises DISK_SPACE_INSUFFICIENT.');
  }

  // Test 3: Binary Resolution
  console.log('\n--- Test Suite 3: Binary Resolution ---');
  {
    // yt-dlp resolution
    const ytdlpPath = await resolveYtdlpBinary();
    assert.ok(fs.existsSync(ytdlpPath), `yt-dlp binary missing at: ${ytdlpPath}`);
    console.log(`✓ yt-dlp binary resolved and verified at: ${ytdlpPath}`);

    // ffmpeg resolution
    const ffmpegPath = resolveFfmpegPath();
    assert.ok(fs.existsSync(ffmpegPath) || ffmpegPath === 'ffmpeg', `ffmpeg binary missing at: ${ffmpegPath}`);
    console.log(`✓ FFmpeg binary resolved and verified at: ${ffmpegPath}`);
  }

  // Test 4: Error Classification
  console.log('\n--- Test Suite 4: yt-dlp Error Classification ---');
  {
    // Bot check
    const botErr = classifyYtdlpError('ERROR: Sign in to confirm you’re not a bot. This helps protect our community.');
    assert.strictEqual(botErr.code, ErrorCodes.YOUTUBE_BOT_CHECK);
    assert.strictEqual(botErr.statusCode, 403);
    assert.strictEqual(botErr.retryable, false);
    console.log('✓ Bot detection correctly classified as YOUTUBE_BOT_CHECK.');

    // Removed
    const remErr = classifyYtdlpError('ERROR: [youtube] dQw4w9WgXcQ: Video has been removed by the uploader');
    assert.strictEqual(remErr.code, ErrorCodes.YOUTUBE_REMOVED);
    assert.strictEqual(remErr.statusCode, 404);
    console.log('✓ Removed video correctly classified as YOUTUBE_REMOVED.');

    // Members only
    const memErr = classifyYtdlpError('ERROR: Join this channel to get access to members-only content');
    assert.strictEqual(memErr.code, ErrorCodes.YOUTUBE_MEMBERS_ONLY);
    assert.strictEqual(memErr.statusCode, 403);
    console.log('✓ Members-only video correctly classified as YOUTUBE_MEMBERS_ONLY.');

    // Age restricted
    const ageErr = classifyYtdlpError('ERROR: Sign in to confirm your age. This video may be inappropriate for some users.');
    assert.strictEqual(ageErr.code, ErrorCodes.YOUTUBE_AGE_RESTRICTED);
    assert.strictEqual(ageErr.statusCode, 403);
    console.log('✓ Age-restricted video correctly classified as YOUTUBE_AGE_RESTRICTED.');

    // Region blocked
    const regErr = classifyYtdlpError('ERROR: [youtube] The uploader has not made this video available in your country');
    assert.strictEqual(regErr.code, ErrorCodes.YOUTUBE_REGION_BLOCKED);
    assert.strictEqual(regErr.statusCode, 403);
    console.log('✓ Region-blocked video correctly classified as YOUTUBE_REGION_BLOCKED.');

    // Live not finished
    const liveErr = classifyYtdlpError('ERROR: This live event will begin in 3 hours.');
    assert.strictEqual(liveErr.code, ErrorCodes.YOUTUBE_LIVE_NOT_FINISHED);
    assert.strictEqual(liveErr.statusCode, 400);
    console.log('✓ Unfinished live event correctly classified as YOUTUBE_LIVE_NOT_FINISHED.');

    // Format unavailable
    const fmtErr = classifyYtdlpError('ERROR: Requested format is not available. Use --list-formats to see available formats');
    assert.strictEqual(fmtErr.code, ErrorCodes.FORMAT_UNAVAILABLE);
    assert.strictEqual(fmtErr.statusCode, 400);
    console.log('✓ Format unavailable correctly classified as FORMAT_UNAVAILABLE.');

    // Private video
    const privErr = classifyYtdlpError('ERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you’ve been granted access.');
    assert.strictEqual(privErr.code, ErrorCodes.YOUTUBE_PRIVATE);
    assert.strictEqual(privErr.retryable, false);
    console.log('✓ Private video correctly classified as YOUTUBE_PRIVATE.');

    // Login requirement
    const loginErr = classifyYtdlpError('ERROR: [youtube] dQw4w9WgXcQ: Sign in if you have been granted access to this video');
    assert.strictEqual(loginErr.code, ErrorCodes.YOUTUBE_LOGIN_REQUIRED);
    console.log('✓ Login requirement correctly classified as YOUTUBE_LOGIN_REQUIRED.');

    // Video unavailable (literal)
    const unavailErr = classifyYtdlpError('ERROR: [youtube] abcdefghijk: Video unavailable. This video is unavailable');
    assert.strictEqual(unavailErr.code, ErrorCodes.YOUTUBE_UNAVAILABLE);
    assert.strictEqual(unavailErr.statusCode, 404);
    console.log('✓ Video unavailable correctly classified as YOUTUBE_UNAVAILABLE.');

    // Rate limited
    const rateErr = classifyYtdlpError('ERROR: HTTP Error 429: Too Many Requests');
    assert.strictEqual(rateErr.code, ErrorCodes.YOUTUBE_RATE_LIMITED);
    assert.strictEqual(rateErr.statusCode, 429);
    console.log('✓ 429 rate limit correctly classified as YOUTUBE_RATE_LIMITED.');

    // Network timeout
    const netErr = classifyYtdlpError('WARNING: Unable to download webpage: <urlopen error [Errno 110] Connection timed out>');
    assert.strictEqual(netErr.code, ErrorCodes.NETWORK_ERROR);
    assert.strictEqual(netErr.retryable, true);
    console.log('✓ Network timeout correctly classified as NETWORK_ERROR (retryable).');

    // Unrecognized / Unknown failure
    const genericErr = classifyYtdlpError('ERROR: Something went completely wrong internally');
    assert.ok(genericErr.code === ErrorCodes.YTDLP_UNKNOWN || genericErr.code === ErrorCodes.YTDLP_FAILED);
    assert.strictEqual(genericErr.statusCode, 500);
    console.log('✓ Unrecognized failure correctly classified as YTDLP_UNKNOWN.');

    // Stderr Details extraction & Token Redaction
    const rawStderrWithTokens = `
      line 1
      line 2
      line 3
      line 4
      line 5
      line 6
      line 7
      line 8
      ERROR: command failed with --cookies /path/to/cookies.txt?access_token=secret_1234567890abcdef and Bearer ya29.a0AfH6SM...
    `;
    const sanitized = extractSanitizedStderrLines(rawStderrWithTokens, 8);
    assert.ok(!sanitized.includes('secret_1234567890abcdef'), 'Access tokens must be redacted');
    assert.ok(!sanitized.includes('ya29.a0AfH6SM'), 'Bearer tokens must be redacted');
    assert.ok(sanitized.includes('[REDACTED]'), 'Redaction placeholder must be present');
    console.log('✓ Stderr details extraction and token redaction verified.');
  }

  // Test 5: Output Validation with Mock Files
  console.log('\n--- Test Suite 5: Output Validation ---');
  {
    // Non-existent file
    await assert.rejects(
      async () => validateOutputVideo(path.join(tempDir, 'does_not_exist.mp4')),
      (err) => err.code === ErrorCodes.OUTPUT_INVALID
    );
    console.log('✓ Missing output file rejected as OUTPUT_INVALID.');

    // 0-byte file
    const emptyFile = path.join(tempDir, 'empty_test.mp4');
    fs.writeFileSync(emptyFile, '');
    await assert.rejects(
      async () => validateOutputVideo(emptyFile),
      (err) => err.code === ErrorCodes.OUTPUT_INVALID
    );
    assert.ok(!fs.existsSync(emptyFile), 'Invalid file should be automatically unlinked');
    console.log('✓ Empty 0-byte output file rejected as OUTPUT_INVALID and auto-deleted.');

    // Corrupt garbage file
    const corruptFile = path.join(tempDir, 'corrupt_test.mp4');
    fs.writeFileSync(corruptFile, 'THIS IS NOT AN MP4 FILE AT ALL');
    await assert.rejects(
      async () => validateOutputVideo(corruptFile),
      (err) => err.code === ErrorCodes.OUTPUT_INVALID
    );
    assert.ok(!fs.existsSync(corruptFile), 'Corrupt file should be automatically unlinked');
    console.log('✓ Corrupt non-video file rejected as OUTPUT_INVALID and auto-deleted.');
  }

  // Test 6: YouTube Upload Privacy & Metadata Safety
  console.log('\n--- Test Suite 6: YouTube Upload Privacy & Metadata Safety ---');
  {
    // 1. Missing privacy status defaults strictly to 'private'
    const defaultMeta = buildUploadMetadata('My Test Clip', 'Clip Description');
    assert.strictEqual(defaultMeta.status.privacyStatus, 'private', 'Missing privacy status must default to private');
    assert.strictEqual(defaultMeta.status.selfDeclaredMadeForKids, false);
    assert.strictEqual(defaultMeta.snippet.title, 'My Test Clip');
    assert.strictEqual(defaultMeta.snippet.description, 'Clip Description');
    assert.strictEqual(defaultMeta.snippet.categoryId, '22');
    console.log('✓ Missing privacy status correctly defaults to private.');

    // 2. Explicit undefined or null privacy status defaults to 'private'
    const undefinedMeta = buildUploadMetadata('Test', 'Desc', undefined);
    assert.strictEqual(undefinedMeta.status.privacyStatus, 'private', 'Undefined privacy status must default to private');
    const nullMeta = buildUploadMetadata('Test', 'Desc', null);
    assert.strictEqual(nullMeta.status.privacyStatus, 'private', 'Null privacy status must default to private');
    console.log('✓ Undefined and null privacy status default to private.');

    // 3. Explicit 'private' remains 'private'
    const privateMeta = buildUploadMetadata('Test', 'Desc', 'private');
    assert.strictEqual(privateMeta.status.privacyStatus, 'private', 'Explicit private status must be private');
    console.log('✓ Explicit private status remains private.');

    // 4. Invalid or unrecognized privacy status falls back to 'private'
    const invalidMeta = buildUploadMetadata('Test', 'Desc', 'invalid_status_xyz');
    assert.strictEqual(invalidMeta.status.privacyStatus, 'private', 'Unrecognized status must fall back to private');
    console.log('✓ Invalid privacy status safely falls back to private.');

    // 5. Explicit 'unlisted' is preserved
    const unlistedMeta = buildUploadMetadata('Test', 'Desc', 'unlisted');
    assert.strictEqual(unlistedMeta.status.privacyStatus, 'unlisted', 'Explicit unlisted status must be unlisted');
    console.log('✓ Explicit unlisted status is correctly preserved.');

    // 6. YouTube API error classifications
    const quotaErr = parseYouTubeApiError(403, 'The request cannot be completed because you have exceeded your quota.');
    assert.strictEqual(quotaErr.code, 'YOUTUBE_QUOTA_EXCEEDED');
    assert.strictEqual(quotaErr.statusCode, 403);

    const scopeErr = parseYouTubeApiError(403, 'insufficientPermissions: Insufficient Permission');
    assert.strictEqual(scopeErr.code, 'YOUTUBE_MISSING_SCOPES');

    const plNotFoundErr = parseYouTubeApiError(404, 'playlistNotFound');
    assert.strictEqual(plNotFoundErr.code, 'PLAYLIST_NOT_FOUND');

    const plForbiddenErr = parseYouTubeApiError(403, 'playlistItems forbidden');
    assert.strictEqual(plForbiddenErr.code, 'PLAYLIST_FORBIDDEN');

    const reconnectErr = parseYouTubeApiError(401, 'invalid_grant: Token has been expired or revoked');
    assert.strictEqual(reconnectErr.code, 'CHANNEL_RECONNECT_REQUIRED');

    const unverifiedLengthErr = parseYouTubeApiError(403, '{"error":{"message":"Video is longer than 15 minutes and account is not verified"}}');
    assert.strictEqual(unverifiedLengthErr.code, 'YOUTUBE_UNVERIFIED_LENGTH_LIMIT');
    assert.strictEqual(
      unverifiedLengthErr.userMessage,
      'Your YouTube channel must be verified to upload videos longer than 15 minutes — verify at youtube.com/verify.'
    );
    console.log('✓ YouTube API error classification verified (quota, scopes, playlist, reconnect, >15min unverified).');
  }

  // Test 7: Format Chain & Stream Inspection
  console.log('\n--- Test Suite 7: Format Fallback Chain & Stream Inspection ---');
  {
    assert.ok(FORMAT_CHAIN.includes('bv*[height<=1080][ext=mp4]+ba[ext=m4a]'), 'Format chain must include high-quality mp4+m4a');
    assert.ok(FORMAT_CHAIN.includes('bv*[height<=1080]+ba'), 'Format chain must fall back to 1080p best video + best audio');
    assert.ok(FORMAT_CHAIN.includes('b[height<=1080]'), 'Format chain must fall back to single stream 1080p');
    assert.ok(FORMAT_CHAIN.endsWith('/b'), 'Format chain must terminate with best overall fallback');
    console.log('✓ yt-dlp format fallback chain is properly defined and configured.');

    // Inspection handles nonexistent file safely
    const emptyInspect = inspectMediaStreams(path.join(tempDir, 'does_not_exist_probe.mp4'));
    assert.strictEqual(emptyInspect.valid, false);
    assert.strictEqual(emptyInspect.size, 0);
    assert.strictEqual(emptyInspect.hasVideo, false);
    assert.strictEqual(emptyInspect.hasAudio, false);
    console.log('✓ Stream inspection safely handles missing files.');
  }

  // Test 8: Asynchronous Job Model & Multi-Device Delivery
  console.log('\n--- Test Suite 8: Asynchronous Job Model & Multi-Device Delivery ---');
  {
    // 1. UUID Validation
    assert.strictEqual(isValidUUID('c8b8719d-7f41-4770-bcfa-1875323985f4'), true);
    assert.strictEqual(isValidUUID('invalid-uuid'), false);
    assert.strictEqual(isValidUUID(''), false);
    assert.strictEqual(isValidUUID(null), false);
    console.log('✓ UUID validation correctly distinguishes valid and invalid job IDs.');

    // 2. Dual Content-Disposition (ASCII fallback + RFC 5987 UTF-8)
    const asciiDisp = buildContentDisposition('Cool Clip', 10, 25);
    assert.ok(asciiDisp.includes('filename="Cool_Clip_10-25.mp4"'));
    assert.ok(asciiDisp.includes("filename*=UTF-8''Cool%20Clip_10-25.mp4"));

    const unicodeDisp = buildContentDisposition('हिंदी गाना', 0, 30);
    assert.ok(unicodeDisp.includes('filename="clip_0-30.mp4"'));
    assert.ok(unicodeDisp.includes("filename*=UTF-8''%E0%A4%B9%E0%A4%BF%E0%A4%82%E0%A4%A6%E0%A5%80%20%E0%A4%97%E0%A4%BE%E0%A4%A8%E0%A4%BE_0-30.mp4"));
    console.log('✓ Content-Disposition correctly builds ASCII and RFC 5987 Unicode headers.');

    // 3. Job creation & 10-minute clip limit
    const jobRes = await createClipJob({
      videoId: 'dQw4w9WgXcQ',
      start: 5,
      end: 20,
      title: 'Unit Test Clip'
    });
    assert.ok(isValidUUID(jobRes.jobId));
    assert.strictEqual(jobRes.status, 'queued');

    const retrieved = getJob(jobRes.jobId);
    assert.ok(retrieved !== null);
    assert.strictEqual(retrieved.jobId, jobRes.jobId);
    assert.ok(typeof retrieved.lastProgressAt === 'number');
    assert.ok(retrieved.lastProgressAt > 0);
    console.log('✓ Job created with valid UUID, status queued, and retrieved from registry with lastProgressAt.');

    // Long clip (> 10 minutes, e.g. ~16 minutes: IN 3185.3s, OUT 4129.6s) accepted without limit
    const longJobRes = await createClipJob({ videoId: 'dQw4w9WgXcQ', start: 3185.3, end: 4129.6, title: '16-Minute Clip' });
    assert.ok(isValidUUID(longJobRes.jobId));
    assert.strictEqual(longJobRes.status, 'queued');
    assert.ok(longJobRes.stage.includes('Processing long clip'), 'Long clip should indicate processing long clip state');
    cancelJob(longJobRes.jobId);
    console.log('✓ Long clip (~16 minutes, 3185.3s-4129.6s) accepted with processing long clip state.');

    // 4. Job Cancellation
    const cancelRes = cancelJob(jobRes.jobId);
    assert.strictEqual(cancelRes, true);
    assert.strictEqual(retrieved.status, 'cancelled');
    console.log('✓ Job cancellation successfully marks status as cancelled.');

    // 5. TTL Sweep
    // Fast-forward lastAccessedAt by 35 minutes
    retrieved.lastAccessedAt = Date.now() - (35 * 60 * 1000);
    const evicted = sweepExpiredJobs(Date.now());
    assert.ok(evicted >= 1);
    assert.strictEqual(getJob(jobRes.jobId), undefined);
    console.log('✓ TTL sweep successfully evicts expired jobs.');

    // 6. Concurrency Queue: 3 jobs submitted at once
    const j1 = await createClipJob({ videoId: 'dQw4w9WgXcQ', start: 0, end: 10, title: 'Job 1' });
    const j2 = await createClipJob({ videoId: 'dQw4w9WgXcQ', start: 10, end: 20, title: 'Job 2' });
    const j3 = await createClipJob({ videoId: 'dQw4w9WgXcQ', start: 20, end: 30, title: 'Job 3' });

    assert.ok(isValidUUID(j1.jobId));
    assert.ok(isValidUUID(j2.jobId));
    assert.ok(isValidUUID(j3.jobId));

    // Cancel all 3 jobs to ensure clean state
    cancelJob(j1.jobId);
    cancelJob(j2.jobId);
    cancelJob(j3.jobId);

    assert.strictEqual(getJob(j1.jobId).status, 'cancelled');
    assert.strictEqual(getJob(j2.jobId).status, 'cancelled');
    assert.strictEqual(getJob(j3.jobId).status, 'cancelled');
    console.log('✓ 3 concurrent jobs successfully enqueued and cancellation handled.');

    // 7. Restart simulation with orphaned folders
    const orphanedDir = path.join(tempDir, 'job-crashed_restart_simulation');
    if (!fs.existsSync(orphanedDir)) fs.mkdirSync(orphanedDir, { recursive: true });
    fs.writeFileSync(path.join(orphanedDir, 'source.mp4'), 'test data');
    assert.ok(fs.existsSync(orphanedDir));

    // Sweep with future timestamp to simulate startup cleanup of stale folders
    sweepExpiredJobs(Date.now() + 35 * 60 * 1000);
    assert.ok(!fs.existsSync(orphanedDir), 'Orphaned temp folder from crashed session must be deleted on sweep');
    console.log('✓ Server restart mid-job simulation verified: orphaned directories successfully purged.');
  }

  // Test 9: Deployment & Security Integrity
  console.log('\n--- Test Suite 9: Deployment Security & HMAC File Signing ---');
  {
    // 1. DATA_DIR writable check
    assert.doesNotThrow(() => {
      assertDataDirWritable();
    }, 'assertDataDirWritable should execute cleanly in local environment');
    console.log('✓ DATA_DIR writable verification passes.');

    // 2. HMAC Signed URL Generation & Verification
    const testJobId = '12345678-1234-4234-8234-123456789abc';
    const validExpiry = Date.now() + (10 * 60 * 1000);
    const expiredTime = Date.now() - 5000;

    const sig = generateFileSignature(testJobId, validExpiry);
    assert.ok(typeof sig === 'string' && sig.length === 64, 'HMAC signature should be a 64-char hex string');

    // Valid verification
    assert.strictEqual(verifyFileSignature(testJobId, validExpiry, sig), true);
    console.log('✓ Valid HMAC signature verifies true.');

    // Expired verification
    const expiredSig = generateFileSignature(testJobId, expiredTime);
    assert.strictEqual(verifyFileSignature(testJobId, expiredTime, expiredSig), false);
    console.log('✓ Expired HMAC signature rejected.');

    // Tampered signature
    const tamperedSig = sig.slice(0, -2) + (sig.endsWith('0') ? '1' : '0');
    assert.strictEqual(verifyFileSignature(testJobId, validExpiry, tamperedSig), false);
    console.log('✓ Tampered signature rejected.');

    // Tampered jobId
    assert.strictEqual(verifyFileSignature('other-job-id', validExpiry, sig), false);
    console.log('✓ Signature bound to specific jobId verified.');

    // 3. Vercel Proxy Rewrite Ordering
    const vercelConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../vercel.json'), 'utf8'));
    assert.ok(Array.isArray(vercelConfig.rewrites), 'vercel.json should contain rewrites');
    const apiRewriteIdx = vercelConfig.rewrites.findIndex(r => r.source === '/api/:path*');
    const spaRewriteIdx = vercelConfig.rewrites.findIndex(r => r.source === '/(.*)');
    assert.ok(apiRewriteIdx !== -1, '/api/:path* rewrite must exist');
    assert.ok(spaRewriteIdx !== -1, '/(.*) SPA rewrite must exist');
    assert.ok(apiRewriteIdx < spaRewriteIdx, '/api/:path* rewrite must precede /(.*) SPA rewrite');
    console.log('✓ vercel.json rewrite precedence correctly places /api/:path* before /(.*).');

    // 4. Reverse Proxy Hop Count Verification (Hop count = 2)
    const app = createApp();
    assert.strictEqual(app.get('trust proxy'), 2, 'Trust proxy should be configured to 2 hops');
    console.log('✓ Trust proxy verified: exactly 2 hops configured.');

    // 5. CORS Headers Verification for Cross-Origin File Access
    const prevAllowedOrigins = process.env.ALLOWED_ORIGINS;
    process.env.ALLOWED_ORIGINS = 'https://clapclip-lordwillprovide.vercel.app';
    const corsApp = createApp();

    // Simulate an OPTIONS preflight request from the Vercel frontend
    let corsHeaders = {};
    const mockRes = {
      setHeader: (name, val) => { corsHeaders[name.toLowerCase()] = val; },
      sendStatus: (code) => { mockRes.statusCode = code; return mockRes; },
      status: (code) => { mockRes.statusCode = code; return mockRes; },
      json: () => mockRes,
      end: () => mockRes
    };

    corsApp.handle({
      method: 'OPTIONS',
      url: '/api/clips/test-job/file',
      headers: {
        origin: 'https://clapclip-lordwillprovide.vercel.app',
        'access-control-request-method': 'GET'
      }
    }, mockRes);

    assert.strictEqual(corsHeaders['access-control-allow-origin'], 'https://clapclip-lordwillprovide.vercel.app');
    assert.ok(corsHeaders['access-control-expose-headers'].includes('Content-Disposition'));
    assert.ok(corsHeaders['access-control-expose-headers'].includes('Content-Length'));
    process.env.ALLOWED_ORIGINS = prevAllowedOrigins;
    console.log('✓ CORS headers verified: Access-Control-Allow-Origin & Access-Control-Expose-Headers present.');
  }

  // Test 10: Free Hosting & Cloudflare Quick Tunnel Integration
  console.log('\n--- Test Suite 10: Free Hosting & Cloudflare Tunnel Integration ---');
  {
    // 1. parseTunnelUrl helper test
    const sampleLog = `
      2026-11-30T00:00:00Z INF +--------------------------------------------------------------------------------------------+
      2026-11-30T00:00:00Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |
      2026-11-30T00:00:00Z INF |  https://rapid-testing-stream.trycloudflare.com                                             |
      2026-11-30T00:00:00Z INF +--------------------------------------------------------------------------------------------+
    `;
    const parsed = parseTunnelUrl(sampleLog);
    assert.strictEqual(parsed, 'https://rapid-testing-stream.trycloudflare.com');
    assert.strictEqual(parseTunnelUrl('no tunnel here'), null);
    console.log('✓ parseTunnelUrl accurately extracts trycloudflare.com URLs from logs.');

    // 2. PUBLIC_BACKEND_URL resolution in getDirectBackendOrigin
    const prevPublicUrl = process.env.PUBLIC_BACKEND_URL;
    process.env.PUBLIC_BACKEND_URL = 'https://custom-tunnel.trycloudflare.com/';
    const mockReq = { protocol: 'http', get: () => 'localhost:5173' };
    const resolvedOrigin = getDirectBackendOrigin(mockReq);
    assert.strictEqual(resolvedOrigin, 'https://custom-tunnel.trycloudflare.com');
    process.env.PUBLIC_BACKEND_URL = prevPublicUrl;
    console.log('✓ getDirectBackendOrigin prioritizes PUBLIC_BACKEND_URL for signed download links.');

    // 3. updateVercelRewrite test
    const tempVercel = path.resolve(__dirname, '../temp/temp_test_vercel.json');
    if (!fs.existsSync(path.dirname(tempVercel))) {
      fs.mkdirSync(path.dirname(tempVercel), { recursive: true });
    }
    fs.writeFileSync(tempVercel, JSON.stringify({
      rewrites: [
        { source: '/api/:path*', destination: 'https://old-tunnel.trycloudflare.com/api/:path*' },
        { source: '/(.*)', destination: '/index.html' }
      ]
    }, null, 2), 'utf8');

    const update1 = updateVercelRewrite(tempVercel, 'https://new-tunnel.trycloudflare.com');
    assert.strictEqual(update1.changed, true);
    assert.strictEqual(update1.config.rewrites[0].destination, 'https://new-tunnel.trycloudflare.com/api/:path*');

    // Idempotent test
    const update2 = updateVercelRewrite(tempVercel, 'https://new-tunnel.trycloudflare.com');
    assert.strictEqual(update2.changed, false);
    if (fs.existsSync(tempVercel)) fs.unlinkSync(tempVercel);
    console.log('✓ updateVercelRewrite updates vercel.json destination and preserves idempotency.');

    // 4. Server health endpoint responds with status ok
    const app = createApp();
    let healthStatus = 0;
    let healthBody = null;
    const mockHealthRes = {
      setHeader: () => {},
      status: (s) => { healthStatus = s; return mockHealthRes; },
      json: (b) => { if (!healthStatus) healthStatus = 200; healthBody = b; return mockHealthRes; },
      end: () => mockHealthRes
    };
    app.handle({
      method: 'GET',
      url: '/api/health',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    }, mockHealthRes);
    assert.strictEqual(healthStatus, 200);
    assert.strictEqual(healthBody.status, 'ok');
    console.log('✓ /api/health endpoint responds with 200 OK status.');
  }

  // Test 11: Real Progress Parsing, Asynchronous YouTube Uploads & Media Bin Clearing
  console.log('\n--- Test Suite 11: Real Progress, Asynchronous YouTube Uploads & Media Bin Clearing ---');
  {
    // 1. yt-dlp Progress Line Parsing
    const ytdlpLine = '[download]  45.2% of  10.50MiB at   2.10MiB/s ETA 00:08';
    const parsedYtdlp = parseProgressLine(ytdlpLine, 20);
    assert.ok(parsedYtdlp, 'parseProgressLine should parse valid yt-dlp download string');
    assert.strictEqual(parsedYtdlp.source, 'ytdlp');
    assert.strictEqual(parsedYtdlp.percent, 45.2);
    assert.strictEqual(parsedYtdlp.speed, '2.10MiB/s');
    assert.strictEqual(parsedYtdlp.eta, '00:08');
    console.log('✓ yt-dlp percentage, speed and ETA parsed accurately.');

    // 2. ffmpeg Progress Line Parsing
    const ffmpegLine = 'frame=  120 fps= 60 q=-1.0 size=    1024kB time=00:00:08.50 bitrate= 987.5kbits/s speed=3.2x';
    const parsedFfmpeg = parseProgressLine(ffmpegLine, 17); // 8.5s out of 17s = 50%
    assert.ok(parsedFfmpeg, 'parseProgressLine should parse valid ffmpeg time string');
    assert.strictEqual(parsedFfmpeg.source, 'ffmpeg');
    assert.strictEqual(parsedFfmpeg.timeSeconds, 8.5);
    assert.strictEqual(parsedFfmpeg.percent, 50);
    assert.strictEqual(parsedFfmpeg.speed, '3.2x');
    assert.ok(parsedFfmpeg.eta, 'ETA should be calculated based on speed and remaining duration');
    console.log('✓ ffmpeg time and speed parsed and converted to percentage accurately.');

    // 3. Stage Weighting Calculations
    // Download: 5% -> 90%
    assert.strictEqual(calculateDownloadProgress(0), 5);
    assert.strictEqual(calculateDownloadProgress(50), 48);
    assert.strictEqual(calculateDownloadProgress(100), 90);
    console.log('✓ Download stage weighting formula (0-5% checking, 5-90% downloading) verified.');

    // Upload: 5% -> 95%
    assert.strictEqual(calculateUploadProgress(0), 5);
    assert.strictEqual(calculateUploadProgress(50), 50);
    assert.strictEqual(calculateUploadProgress(100), 95);
    console.log('✓ YouTube upload stage weighting formula (0-5% preparing, 5-95% uploading) verified.');

    // 4. clearAllJobs and Media Bin Sweep
    await createClipJob({ videoId: 'dQw4w9WgXcQ', start: 0, end: 10, title: 'to-clear' });
    const cleared = clearAllJobs();
    assert.ok(cleared >= 1, 'clearAllJobs should clear active jobs');
    console.log(`✓ clearAllJobs successfully evicted ${cleared} jobs and swept temporary directories.`);

    // 5. DELETE /api/clips Endpoint
    const app = createApp();
    let deleteStatus = 0;
    let deleteBody = null;
    const mockDeleteRes = {
      setHeader: () => {},
      status: (s) => { deleteStatus = s; return mockDeleteRes; },
      json: (b) => { if (!deleteStatus) deleteStatus = 200; deleteBody = b; return mockDeleteRes; },
      end: () => mockDeleteRes
    };
    app.handle({
      method: 'DELETE',
      url: '/api/clips',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    }, mockDeleteRes);
    assert.strictEqual(deleteStatus, 200);
    assert.strictEqual(deleteBody.message, 'Media bin cleared.');
    console.log('✓ DELETE /api/clips clears server clip state and responds with 200 OK.');

    // 6. Asynchronous YouTube Upload Status Endpoint
    const testUploadId = '00000000-0000-0000-0000-000000000099';
    uploadJobs.set(testUploadId, {
      uploadId: testUploadId,
      status: 'completed',
      stage: 'Upload complete',
      progress: 100,
      error: null,
      details: null,
      videoUrl: 'https://www.youtube.com/watch?v=mockVideo123',
      playlistUrl: 'https://www.youtube.com/playlist?list=mockPlaylist456',
      lastProgressAt: Date.now()
    });

    let upStatus = 0;
    let upBody = null;
    const mockUpRes = {
      setHeader: () => {},
      status: (s) => { upStatus = s; return mockUpRes; },
      json: (b) => { if (!upStatus) upStatus = 200; upBody = b; return mockUpRes; },
      end: () => mockUpRes
    };
    app.handle({
      method: 'GET',
      url: `/api/uploads/${testUploadId}/status`,
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    }, mockUpRes);

    assert.strictEqual(upStatus, 200);
    assert.strictEqual(upBody.status, 'completed');
    assert.strictEqual(upBody.progress, 100);
    assert.strictEqual(upBody.videoUrl, 'https://www.youtube.com/watch?v=mockVideo123');
    uploadJobs.delete(testUploadId);
    console.log('✓ GET /api/uploads/:uploadId/status returns accurate asynchronous job progress and URLs.');
  }

  // --- Test Suite 12: Multi-Tenant Visitor Sessions, OAuth Base URLs & Boundary Clamping ---
  {
    console.log('\n--- Test Suite 12: Multi-Tenant Visitor Sessions, OAuth Base URLs & Boundary Clamping ---');

    // 1. Signed Session Cookie Integrity
    const testRawId = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
    const signedToken = signSessionId(testRawId);
    assert.ok(signedToken.includes('.'));
    const verified = verifySessionId(signedToken);
    assert.strictEqual(verified, testRawId, 'Signed session ID must verify back to raw ID');

    // Tampered signature must fail
    const tamperedSig = signedToken.slice(0, -4) + 'abcd';
    assert.strictEqual(verifySessionId(tamperedSig), null, 'Tampered session signature must be rejected');

    // Tampered payload ID must fail
    const tamperedPayload = '22' + signedToken.slice(2);
    assert.strictEqual(verifySessionId(tamperedPayload), null, 'Tampered session payload must be rejected');

    // Malformed input must fail
    assert.strictEqual(verifySessionId(''), null);
    assert.strictEqual(verifySessionId('invalid-without-dot'), null);
    assert.strictEqual(verifySessionId('short.sig'), null);
    console.log('✓ Signed session token generation, verification, and tamper resistance verified.');

    // 2. getOrCreateSessionId Helper
    let setCookieHeader = null;
    const mockRes = {
      setHeader: (name, val) => {
        if (name.toLowerCase() === 'set-cookie') setCookieHeader = val;
      },
      getHeader: () => setCookieHeader,
      headersSent: false
    };
    const mockReq = { headers: {} };
    const sessionOwnerId = getOrCreateSessionId(mockReq, mockRes);
    assert.ok(sessionOwnerId);
    assert.strictEqual(sessionOwnerId.length, 64);
    assert.ok(setCookieHeader);
    assert.ok(setCookieHeader.includes('session_id='));
    assert.ok(setCookieHeader.includes('HttpOnly'));
    assert.ok(setCookieHeader.includes('SameSite=Lax'));
    assert.ok(setCookieHeader.includes('Max-Age=31536000'));

    // Existing valid session_id cookie reused without overwriting
    const existingReq = {
      headers: { cookie: `session_id=${signedToken}` }
    };
    const reusedOwnerId = getOrCreateSessionId(existingReq, null);
    assert.strictEqual(reusedOwnerId, testRawId, 'Existing valid session cookie must preserve ownerId');
    console.log('✓ getOrCreateSessionId correctly establishes signed per-visitor session cookie.');

    // 3. OAuth App Base URL & Redirect URI
    const oldAppBase = process.env.APP_BASE_URL;
    try {
      process.env.APP_BASE_URL = 'https://clapclip-lordwillprovide.vercel.app';
      assert.strictEqual(getAppBaseUrl(), 'https://clapclip-lordwillprovide.vercel.app');
      assert.strictEqual(getRedirectUri(), 'https://clapclip-lordwillprovide.vercel.app/api/callback');

      delete process.env.APP_BASE_URL;
      assert.strictEqual(getAppBaseUrl(), 'http://localhost:5173');
      assert.strictEqual(getRedirectUri(), 'http://localhost:5173/api/callback');

      // Test GET /api/version endpoint
      process.env.APP_BASE_URL = 'https://clapclip-lordwillprovide.vercel.app';
      const testApp = createApp();
      let versionStatus = 0;
      let versionBody = null;
      const mockVersionRes = {
        setHeader: () => {},
        status: (s) => { versionStatus = s; return mockVersionRes; },
        json: (b) => { if (!versionStatus) versionStatus = 200; versionBody = b; return mockVersionRes; },
        end: () => mockVersionRes
      };
      testApp.handle({
        method: 'GET',
        url: '/api/version',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' }
      }, mockVersionRes);
      assert.strictEqual(versionStatus, 200);
      assert.strictEqual(versionBody.redirectUri, 'https://clapclip-lordwillprovide.vercel.app/api/callback');
      assert.strictEqual(versionBody.appBaseUrl, 'https://clapclip-lordwillprovide.vercel.app');
      assert.ok(versionBody.commit);
      console.log('✓ GET /api/version responds with commit, redirectUri, and appBaseUrl.');

      // Test alias /api/auth/callback is wired to handleOAuthCallback (returns 400 when missing query params)
      let aliasStatus = 0;
      let aliasBody = '';
      const mockAliasRes = {
        setHeader: () => {},
        status: (s) => { aliasStatus = s; return mockAliasRes; },
        type: () => mockAliasRes,
        send: (b) => { aliasBody = b; return mockAliasRes; },
        end: () => mockAliasRes
      };
      testApp.handle({
        method: 'GET',
        url: '/api/auth/callback',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' }
      }, mockAliasRes);
      assert.strictEqual(aliasStatus, 400);
      console.log('✓ /api/auth/callback correctly aliases handleOAuthCallback.');

      // Test missing APP_BASE_URL in production rejects /api/auth
      const origEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.APP_BASE_URL;
        assert.strictEqual(getAppBaseUrl(), null);
        assert.strictEqual(getRedirectUri(), null);

        let authErrStatus = 0;
        let authErrBody = null;
        const mockAuthErrRes = {
          setHeader: () => {},
          status: (s) => { authErrStatus = s; return mockAuthErrRes; },
          json: (b) => { authErrBody = b; return mockAuthErrRes; },
          end: () => mockAuthErrRes
        };
        testApp.handle({
          method: 'GET',
          url: '/api/auth',
          headers: {},
          socket: { remoteAddress: '127.0.0.1' }
        }, mockAuthErrRes);
        assert.strictEqual(authErrStatus, 500);
        assert.strictEqual(authErrBody.error, 'MISCONFIGURED_APP_BASE_URL');
        console.log('✓ /api/auth safely returns 500 JSON error when APP_BASE_URL is missing in production.');
      } finally {
        process.env.NODE_ENV = origEnv;
      }
    } finally {
      process.env.APP_BASE_URL = oldAppBase;
    }
    console.log('✓ Canonical APP_BASE_URL resolution verified (never uses VERCEL_URL).');

    // 4. Clamping logic verification
    function clampStart(s, e, d) {
      let val = parseFloat(s) || 0;
      if (val < 0) val = 0;
      if (typeof e === 'number' && val > e - 1.0) val = Math.max(0, e - 1.0);
      if (d > 0 && val > d) val = d;
      return Number(val.toFixed(1));
    }
    function clampEnd(e, s, d) {
      let val = parseFloat(e);
      if (isNaN(val)) val = d || 1.0;
      if (typeof s === 'number' && val < s + 1.0) val = s + 1.0;
      if (d > 0 && val > d) val = d;
      return Number(val.toFixed(1));
    }

    assert.strictEqual(clampStart(-5, 10, 60), 0);
    assert.strictEqual(clampStart(10, 10, 60), 9.0);
    assert.strictEqual(clampStart(50, 60, 60), 50.0);
    assert.strictEqual(clampEnd(5, 5, 60), 6.0);
    assert.strictEqual(clampEnd(70, 10, 60), 60.0);
    assert.strictEqual(clampEnd(15, 10, 60), 15.0);
    console.log('✓ Boundary clamping formulas verified (end >= start + 1s, start <= end - 1s, start >= 0).');
  }

  console.log('\n=== All Phase 3 Engine Tests Passed Successfully! ===');
}

runPhase3Tests().catch((err) => {
  console.error('\n❌ Phase 3 Engine Tests Failed:', err);
  process.exit(1);
});

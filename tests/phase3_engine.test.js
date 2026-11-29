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
import { createClipJob, getJob, cancelJob, isValidUUID, sweepExpiredJobs } from '../server/services/jobManager.js';
import { buildContentDisposition } from '../server/routes/clips.js';
import { generateFileSignature, verifyFileSignature } from '../server/services/signing.js';
import { assertDataDirWritable } from '../server/services/storage.js';
import { createApp } from '../server/app.js';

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
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 0, end: 50000 }), // Exceeds 3600s
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    // Boundary check against total video duration
    assert.throws(
      () => validateClipInput({ videoId: 'dQw4w9WgXcQ', start: 10, end: 75, videoDuration: 60 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP
    );
    console.log('✓ Invalid, negative, NaN, reversed timestamps and durations exceeding limit rejected with INVALID_TIMESTAMP.');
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
    console.log('✓ YouTube API error classification verified (quota, scopes, playlist, reconnect).');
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

    // Max clip length rejection (> 600s)
    await assert.rejects(
      async () => createClipJob({ videoId: 'dQw4w9WgXcQ', start: 0, end: 605 }),
      (err) => err.code === ErrorCodes.INVALID_TIMESTAMP && err.message.includes('10 minutes')
    );
    console.log('✓ Clip duration exceeding 10 minutes (600s) correctly rejected.');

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
    process.env.ALLOWED_ORIGINS = 'https://clapclip.vercel.app';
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
        origin: 'https://clapclip.vercel.app',
        'access-control-request-method': 'GET'
      }
    }, mockRes);

    assert.strictEqual(corsHeaders['access-control-allow-origin'], 'https://clapclip.vercel.app');
    assert.ok(corsHeaders['access-control-expose-headers'].includes('Content-Disposition'));
    assert.ok(corsHeaders['access-control-expose-headers'].includes('Content-Length'));
    process.env.ALLOWED_ORIGINS = prevAllowedOrigins;
    console.log('✓ CORS headers verified: Access-Control-Allow-Origin & Access-Control-Expose-Headers present.');
  }

  console.log('\n=== All Phase 3 Engine Tests Passed Successfully! ===');
}

runPhase3Tests().catch((err) => {
  console.error('\n❌ Phase 3 Engine Tests Failed:', err);
  process.exit(1);
});

# Phase 3 — yt-dlp & Video Processing Pipeline Audit Report

This document audits the current state of the video processing subsystem (`ytdlp.js`, `ffmpeg.js`, `videoProcessor.js`, and `storage.js`) prior to the Phase 3 hardening implementations.

---

## 1. yt-dlp Service Audit

### 1.1 Binary Resolution
- **Current Behavior**:
  - Windows (`process.platform === 'win32'`): Resolves `bin/yt-dlp.exe`.
  - macOS (`darwin`): Resolves `bin/yt-dlp_macos`.
  - Linux: Resolves `bin/yt-dlp`.
  - If binary is absent on disk, triggers an automatic GitHub download via `downloadFile()`.
- **Gaps / Deficiencies**:
  - No explicit execution validation (does not run `--version` check to confirm the binary is functional before attempting downloads).
  - No verification of `chmod +x` on Linux if binary was pre-mounted rather than downloaded.
  - No check for platform mismatch (e.g. running Windows binary on Linux or vice versa).

### 1.2 Command Construction & Process Spawning
- **Current Arguments**:
  - `--ffmpeg-location`: Passes static path from `ffmpeg-static`.
  - `--js-runtimes node`: Enables Node.js runtime for solving modern YouTube JS challenges.
  - `-f bv*+ba/b`: Downloads best video + best audio and falls back to best single format.
  - `--merge-output-format mp4`: Containerizes the merged streams into MP4 format.
  - `-o <sourcePath>`: Directs output to temporary source path.
  - `--cookies <path>`: Conditionally appended if a cookies file exists.
- **Safety**:
  - Safe process spawning (`loggedSpawn(ytdlpPath, ytdlpArgs)`) uses argument arrays without invoking the system shell (`cmd.exe` or `sh`), avoiding shell injection vulnerabilities.
- **Gaps / Deficiencies**:
  - Fixed timeout is not enforced. If YouTube stalls or requests hang, the process can run indefinitely.
  - No retry logic for transient network failures.
  - No disk space check prior to starting large video downloads.

### 1.3 Cookies Configuration
- **Current Behavior**:
  - Checks `process.env.YTDLP_COOKIES`.
  - If absent, checks root directory for `cookies.txt`.
- **Gaps / Deficiencies**:
  - Missing validation to verify that the cookies file path points to a readable, valid Netscape-format file.
  - Does not distinguish between unauthenticated video downloads (which succeed on localhost) and restricted videos requiring session cookies.

### 1.4 Output & Error Handling
- **Current Behavior**:
  - Collects `stdout` and `stderr` buffers.
  - Rejects if exit code is non-zero with `yt-dlp failed: ${stderrLog}`.
- **Gaps / Deficiencies**:
  - Errors are returned as unclassified raw strings without machine-readable error codes.
  - Common YouTube error patterns (bot detection, private videos, unavailable content, rate limits) are not parsed or mapped into structured errors.

---

## 2. FFmpeg Service Audit

### 2.1 Binary Resolution
- **Current Behavior**:
  - Resolves via `import ffmpegPath from 'ffmpeg-static'`.
- **Gaps / Deficiencies**:
  - Does not execute a sanity check (`ffmpeg -version`) on server initialization.
  - Paths containing spaces (e.g. `C:\mama 1st project\...`) work with direct `spawn()`, but must be safeguarded if passed as `--ffmpeg-location` to external tools.

### 2.2 Trimming & Fallback Strategy
- **Current Behavior**:
  - Strategy 1: Fast stream copy (`-c copy`).
  - Strategy 2: Ultrafast transcode fallback (`-c:v libx264 -preset ultrafast -threads 1 -pix_fmt yuv420p -c:a aac -movflags +faststart`).
- **Gaps / Deficiencies**:
  - No timeout management for FFmpeg processes.
  - No output verification: does not inspect the output file with FFprobe/FFmpeg to ensure the output contains valid video/audio streams and a non-zero duration.

---

## 3. Temporary File & Job Isolation Audit

- **Current Behavior**:
  - Generates filenames in `temp/` with prefix and timestamp (`source_<title>_<timestamp>.mp4`, `clip_<title>_<timestamp>.mp4`).
- **Gaps / Deficiencies**:
  - All jobs write into a single shared `temp/` folder.
  - Concurrent jobs could experience filename collisions or cross-job interference.
  - Needs isolated subdirectories per job (`temp/job-<uuid>/`).

---

## 4. Phase 3 Target Improvements

1. **Structured Error Classifier**: Map yt-dlp and FFmpeg failures to standard codes:
   - `YOUTUBE_UNAVAILABLE`, `YOUTUBE_PRIVATE`, `YOUTUBE_LOGIN_REQUIRED`, `YOUTUBE_BOT_CHECK`, `YOUTUBE_RATE_LIMITED`
   - `YTDLP_NOT_FOUND`, `YTDLP_TIMEOUT`, `YTDLP_FAILED`, `NETWORK_ERROR`
   - `FFMPEG_NOT_FOUND`, `FFMPEG_TIMEOUT`, `FFMPEG_FAILED`
   - `INVALID_VIDEO`, `INVALID_TIMESTAMP`, `DISK_SPACE_INSUFFICIENT`, `OUTPUT_INVALID`
2. **Timeout Enforcement**:
   - `YTDLP_TIMEOUT_MS` (default: 180,000 ms / 3 mins).
   - `FFMPEG_TIMEOUT_MS` (default: 120,000 ms / 2 mins).
3. **Isolated Working Directory**: Create `temp/job-<jobId>/` per operation with guaranteed recursive cleanup.
4. **Output Integrity Verification**: Inspect trimmed MP4 files using FFmpeg/probe to verify size, container validity, video/audio stream existence, and reasonable duration.
5. **Disk Space Protection**: Validate available storage or enforce maximum file thresholds.
6. **Robust Input Validation**: Strict validation for 11-char video ID, `start >= 0`, `end > start`, finite numbers.
7. **Bounded Retry Policy**: Safe retry only for transient network disconnects; immediate failure for permanent errors (bot check, private video).

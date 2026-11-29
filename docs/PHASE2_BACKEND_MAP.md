# Phase 2 — Backend Architecture Mapping Document

This document maps all existing middleware, routes, services, utilities, and external dependencies currently embedded inside `vite.config.js` prior to decoupling into the standalone server architecture.

---

## 1. Middleware Inventory

| Middleware | Current Implementation | Purpose | Dependencies |
| :--- | :--- | :--- | :--- |
| **`security-headers`** | Lines 733–756 | Sets `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP, and HSTS (in production / HTTPS). | None |
| **`session-cookie`** | Lines 759–769 | Generates and sets `session_token` cookie when `/` or `/index.html` is visited. | `SESSION_TOKEN` (crypto), `parseCookies` |
| **`rate-limiter`** | Lines 772–777, 239–274 | In-memory sliding window rate limiter (100 requests per 15 minutes per IP). Emits headers `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. | `logAuditEvent` |
| **`auth-guard`** | Lines 780–794, 219–236 | Intercepts private routes (`/api/channels`, `/api/playlists`, `/api/uploads`, `/api/upload-youtube`, `/api/download`). Validates session cookie or `Authorization: Bearer <API_SECRET>`. | `SESSION_TOKEN`, `API_SECRET` |
| **`ssrf-filter`** | Lines 110–128, 131–155 | Checks protocol (HTTPS-only), domain allowlist (`github.com`, `githubusercontent.com`, `amazonaws.com`), and resolves DNS to block private IP ranges (127/8, 10/8, 172.16-31/12, 192.168/16, 169.254/16). | `dns.lookup` |

---

## 2. API Endpoints Inventory

### 1. `GET /api/health`
- **Auth**: Public
- **Input**: None
- **Output**: JSON `{ status: 'ok', uptime: <seconds> }`
- **Purpose**: Healthcheck probe for Docker container and orchestrator.

### 2. `GET /api/config`
- **Auth**: Public
- **Input**: None
- **Output**: JSON `{ hasEnvCredentials: <boolean> }`
- **Purpose**: Informs frontend whether `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set server-side.

### 3. `GET /api/auth`
- **Auth**: Public
- **Input**: Query parameters `?clientId=...&clientSecret=...` (optional fallback)
- **Output**: 302 HTTP Redirect to `https://accounts.google.com/o/oauth2/v2/auth`
- **Scopes**: `youtube.upload`, `youtube.readonly`, `youtube`
- **State**: Base64 JSON containing clientId and clientSecret for stateless callback handling.

### 4. `GET /api/callback`
- **Auth**: Public (Google OAuth redirect)
- **Input**: Query parameters `?code=...&state=...`
- **Output**: HTML page with `window.opener.postMessage({ type: 'YOUTUBE_AUTH_SUCCESS', data: ... })`
- **Operations**:
  1. Decodes state or falls back to server env credentials.
  2. Exchanges authorization code at `https://oauth2.googleapis.com/token`.
  3. Queries Google API for channel metadata (`snippet.title`, `snippet.thumbnails`, `id`).
  4. Stores channel in SQLite via `db.saveChannel()` (tokens encrypted via AES-256-GCM).
  5. Logs audit event: `login_success`, `channel_connected`.

### 5. `GET /api/channels`
- **Auth**: Protected (`requireAuth`)
- **Input**: None
- **Output**: JSON array of channels `[{ channelId, channelName, channelAvatar, expiresAt, status }]`
- **Operations**: Queries `db.getChannels()`.

### 6. `POST /api/channels/delete`
- **Auth**: Protected (`requireAuth`)
- **Input**: JSON body `{ channelId: string }`
- **Output**: JSON `{ success: true }`
- **Operations**: Calls `db.deleteChannel(channelId)` (cascades to playlists and uploads).

### 7. `POST /api/playlists`
- **Auth**: Protected (`requireAuth`)
- **Input**: JSON body `{ channelId: string }`
- **Output**: JSON `{ playlists: [{ id, title }] }`
- **Operations**: Reads `db.getCachedPlaylists(channelId)`. If empty, executes `syncChannelPlaylists(channelId)`.

### 8. `POST /api/playlists/sync`
- **Auth**: Protected (`requireAuth`)
- **Input**: JSON body `{ channelId: string }`
- **Output**: JSON `{ playlists: [{ id, title }] }`
- **Operations**: Forces fresh fetch from YouTube Data API v3 (`/youtube/v3/playlists?part=snippet&mine=true`) using valid access token, updates SQLite via `db.savePlaylists()`.

### 9. `GET /api/uploads`
- **Auth**: Protected (`requireAuth`)
- **Input**: None
- **Output**: JSON array of upload records joined with channel and playlist names.
- **Operations**: Calls `db.getUploadLogs()`.

### 10. `POST /api/upload-youtube`
- **Auth**: Protected (`requireAuth`)
- **Input**: JSON body `{ v, start, end, title, description, playlistId, channelId }`
- **Output**: JSON `{ success: true, videoId: string, youtubeUrl: string }`
- **Operations**:
  1. Validates inputs and `validateVideoId(v)`.
  2. Enqueues job in `uploadQueue` (concurrency limit 2, queue limit 10).
  3. Inserts pending record into SQLite `uploads` table via `db.createUploadLog()`.
  4. Updates status to `uploading`.
  5. Obtains valid access token via `getValidAccessTokenForChannel(channelId)` (refreshes if needed).
  6. Downloads and trims segment using `clipYoutubeVideo()`.
  7. Constructs `multipart/related` stream and posts to `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status`.
  8. If `playlistId` is provided, calls `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet` to assign video to playlist.
  9. Updates SQLite `uploads` record to `completed` with `youtubeVideoId`.
  10. Cleans up temporary `.mp4` file.

### 11. `GET /api/download`
- **Auth**: Protected (`requireAuth`)
- **Input**: Query parameters `?v=...&start=...&end=...&title=...`
- **Output**: Streamed MP4 attachment (`Content-Disposition: attachment; filename="..."`)
- **Operations**:
  1. Validates `videoId` and `start < end`.
  2. Invokes `clipYoutubeVideo()`.
  3. Creates read stream on generated `.mp4` in `temp/`.
  4. Pipes stream to client response.
  5. Unlinks temporary file on stream `finish` or `close`.

---

## 3. Core Services to Extract

1. **`YtdlpService` (`server/services/ytdlp.js`)**:
   - Manages executable location (OS-dependent Windows `.exe` vs Linux/Mac binary).
   - Manages auto-download of yt-dlp binary if missing.
   - Spawns yt-dlp with arguments (`--ffmpeg-location`, `--js-runtimes node`, `-f bv*+ba/b`, `--cookies`).
   - Handles child process cancellation on client disconnect.
2. **`FfmpegService` (`server/services/ffmpeg.js`)**:
   - Manages static FFmpeg path resolution from `ffmpeg-static`.
   - Executes Strategy 1: fast stream copy (`-c copy`).
   - Executes Strategy 2 fallback: transcode (`-c:v libx264 -preset ultrafast -threads 1 -pix_fmt yuv420p -c:a aac -movflags +faststart`).
3. **`VideoProcessorService` (`server/services/videoProcessor.js`)**:
   - Coordinates yt-dlp source download and FFmpeg trimming into `temp/`.
   - Cleans up source file and returns clip file stats.
4. **`YoutubeService` (`server/services/youtube.js`)**:
   - Handles token refresh (`getValidAccessTokenForChannel`).
   - Playlist fetching and syncing (`syncChannelPlaylists`).
   - Multipart YouTube video upload (`uploadClipToYouTube`).
   - Playlist item assignment (`assignVideoToPlaylist`).
5. **`QueueService` (`server/services/queue.js`)**:
   - Maintains current in-memory concurrency queue (max 2 concurrent, limit 10).
6. **`StorageService` (`server/services/storage.js`)**:
   - Generates safe unique temp filenames.
   - Cleans up temporary files safely.

---

## 4. Target Decoupled Architecture

```text
server/
├── index.js                    # Entrypoint: starts HTTP server, initializes DB, handles shutdown
├── app.js                      # Express application: mounts middleware, routes, static frontend
├── middleware/
│   ├── security.js             # Security headers, CSP, SSRF validation
│   ├── auth.js                 # Session token cookie, API_SECRET bearer guard
│   └── rateLimit.js            # In-memory sliding window rate limiter
├── routes/
│   ├── index.js                # Aggregates and prefixes /api routes
│   ├── health.js               # GET /api/health
│   ├── config.js               # GET /api/config
│   ├── auth.js                 # GET /api/auth, GET /api/callback
│   ├── channels.js             # GET /api/channels, POST /api/channels/delete
│   ├── playlists.js            # POST /api/playlists, POST /api/playlists/sync
│   ├── uploads.js              # GET /api/uploads, POST /api/upload-youtube
│   └── download.js             # GET /api/download
├── services/
│   ├── ytdlp.js                # Binary discovery and yt-dlp process execution
│   ├── ffmpeg.js               # Static FFmpeg trimming and transcoding
│   ├── videoProcessor.js       # Coordinates yt-dlp + FFmpeg clipping pipeline
│   ├── youtube.js              # Token refresh, channel sync, upload, playlist assignment
│   ├── queue.js                # In-memory concurrency queue
│   └── storage.js              # Temporary file path resolution and unlinking
└── utils/
    ├── helpers.js              # validateVideoId, parseCookies, downloadFile
    └── logger.js               # Structured logging wrappers
```

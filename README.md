# 🎬 ClapClip

### Self-Hosted YouTube Video Clipper with Direct Playlist Upload

[![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)
[![SQLite](https://img.shields.io/badge/SQLite-07405E?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![YouTube API](https://img.shields.io/badge/YouTube_API-FF0000?style=flat-square&logo=youtube&logoColor=white)](https://developers.google.com/youtube/v3)

---

ClapClip is a self-hosted web application that allows users to connect their YouTube channel, trim specific portions of YouTube videos using start and end timestamps, upload the generated clip directly to YouTube, and automatically add it to a selected playlist.

---

## 🚀 Key Features

* **Google OAuth 2.0 Authentication**: Secure authentication and channel management with access and refresh token rotation.
* **Multiple YouTube Channel Support**: Connect and manage multiple YouTube channels from a single dashboard.
* **Playlist Synchronization**: Dynamically fetch and sync playlists from your YouTube channel for automatic targeting.
* **Timestamp-based Video Clipping**: Trim specific portions of any YouTube video by providing start and end timestamps.
* **FFmpeg Video Processing**: Server-side video trimming, stream merging, and container wrapping for high-quality `.mp4` outputs.
* **yt-dlp Integration**: High-performance extraction of stream segments without download overhead for full videos.
* **Direct Upload to YouTube**: Publish trimmed clips directly to YouTube with automated title, description, and privacy settings.
* **Automatic Playlist Assignment**: Automatically add clips to selected playlists immediately after a successful upload.
* **Upload History Dashboard**: Monitor status logs (`pending`, `uploading`, `completed`, `failed`) and upload tracking metrics.
* **SQLite Database**: Lightweight local data persistence for channels, playlists, and uploads history tracking.
* **Docker Support**: Containerized environment ensuring all system dependencies (FFmpeg, python3, yt-dlp) are bundled seamlessly.
* **Railway Deployment Ready**: Production-ready configurations for deployment in cloud environments like Railway.

---

## 🛠️ Tech Stack

### Frontend
* **HTML5**: Structured document layouts.
* **CSS3**: Premium custom styling featuring a glassmorphic dark-theme design, Outfit & Plus Jakarta Sans typography, and responsive grid structures.
* **Vanilla JavaScript**: ES Modules managing state bindings, API requests, and event configurations.

### Backend
* **Node.js**: Server environment executing backend routing.
* **Vite Middleware**: Dev server framework integration (`configureServer` lifecycle) for unified routing.
* **SQLite**: Lightweight database persistence via `sqlite3`.

### Libraries & Utilities
* **yt-dlp**: Segment-based stream extraction wrapper.
* **FFmpeg**: Merging video/audio streams and final container wrapping (via `ffmpeg-static`).
* **sqlite3**: DB driver interfacing and query handling.
* **Google APIs**: YouTube Data API v3 and OAuth 2.0 integration libraries.

### Deployment
* **Docker / docker-compose**: Multi-stage runner environment.
* **Railway**: Web app and SQLite deployment optimization.

---

## 🏛️ System Architecture

```text
                                  +-----------------------+
                                  |   ClapClip Frontend   |
                                  | (HTML5 / Vanilla CSS) |
                                  +-----------+-----------+
                                              |
                                     HTTP API | (/api/*)
                                              v
+---------------------------------------------+---------------------------------------------+
|                                  Vite Dev Server (Node.js)                                 |
|                                                                                           |
|  +--------------------+    +--------------------+    +--------------------+               |
|  |   OAuth Handler    |    |  Database Methods  |    |  Video Processor   |               |
|  |  (Token exchange / |    |   (src/db.js /     |    | (yt-dlp & ffmpeg)  |               |
|  |    refreshes)      |    |    clipper.db)     |    |                    |               |
|  +---------+----------+    +---------+----------+    +---------+----------+               |
+------------|-------------------------|-------------------------|--------------------------+
             |                         |                         |
             | HTTP (OAuth / API)      | SQL Queries             | Process Spawn / Streams
             v                         v                         v
   +---------+---------+     +---------+---------+     +---------+---------+
   |   Google APIs     |     |   clipper.db      |     |  Local Filesystem |
   |  (YouTube v3)     |     | (SQLite Database) |     |     (./temp/)     |
   +-------------------+     +-------------------+     +-------------------+
```

---

## 📸 Screenshots

> [!NOTE]
> Below are UI placeholders representing the modern glassmorphic interface layout.

* **Dashboard Overview**: `[Screenshot Placeholder: Dashboard Screenshot]`
* **YouTube Upload Flow**: `[Screenshot Placeholder: Clip Upload Form]`
* **YouTube Channel Connections**: `[Screenshot Placeholder: Connected Channels]`
* **Upload Audit Logs**: `[Screenshot Placeholder: Upload History]`

---

## 📦 Installation & Setup Guide

### 1. Prerequisites
- **Node.js**: v20.0.0 or later (`node -v`)
- **FFmpeg**: Bundled automatically via `ffmpeg-static` (or use system FFmpeg if globally in PATH).
- **yt-dlp**: Downloaded automatically into `./bin/` on initial run or platform bootstrap.

### 2. Environment Variables Configuration
Copy the template to your local `.env`:
```bash
# Windows
copy .env.example .env

# macOS / Linux
cp .env.example .env
```

Configure your `.env` keys:
| Variable | Description | Required? |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Google Cloud OAuth 2.0 Web Client ID. | **Required** for YouTube Upload & Playlists |
| `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth 2.0 Web Client Secret. | **Required** for YouTube Upload & Playlists |
| `ENCRYPTION_KEY` | 32+ character key used to encrypt OAuth refresh tokens at rest in SQLite. | **Required** |
| `API_SECRET` | Secret key used for signing per-visitor session cookies and Bearer authorization. | **Recommended** |
| `APP_BASE_URL` | Canonical app domain URL (e.g. `https://clapclip-lordwillprovide.vercel.app`). Used for Google OAuth redirect URIs. | **Required** in production |
| `HOST` | Network interface binding. Set to `0.0.0.0` to allow phones on the same Wi-Fi. | Optional (Default: `0.0.0.0`) |
| `PORT` | Web server listening port. | Optional (Default: `5173`) |
| `COOKIES_FILE` | Path to a Netscape `cookies.txt` file (for age-restricted or private clips). | Optional |
| `YTDLP_PLAYER_CLIENTS` | Extractor client chain passed on retry attempt 2 (e.g. `default,web_safari`). | Optional (Default: `default,web_safari`) |
| `YTDLP_PATH` | Explicit path to a custom `yt-dlp` executable if not using `./bin/`. | Optional |
| `DATABASE_PATH` | Path to SQLite database file. | Optional (Default: `./clipper.db`) |
| `ADMIN_CLAIM_TOKEN` | Secret token to claim orphaned channels created prior to multi-tenant isolation. | Optional |

> [!TIP]
> Generate a secure `ENCRYPTION_KEY` via terminal:
> ```bash
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```

### 3. Install Dependencies
```bash
npm install
```

### 4. Updating yt-dlp
YouTube frequently updates its web player. To ensure reliable extraction, keep `yt-dlp` updated:
```bash
npm run update:ytdlp
```
*Note: On server boot, ClapClip automatically checks the current `yt-dlp` version and logs it to stdout.*

### 5. Running the Application
- **Development Mode**:
  ```bash
  npm run dev
  ```
- **Production Mode (with automatic LAN IP detection for mobile)**:
  ```bash
  npm start
  ```
  On launch, ClapClip binds to `0.0.0.0:5173` and prints your local Wi-Fi / Ethernet IPv4 address (e.g. `http://192.168.1.6:5173/`). You can open this address from your iPhone or Android phone on the same network.

### 6. Testing & Build
```bash
# Run all unit, database, and processing engine tests
npm test

# Compile client assets for production
npm run build
```

---

## ⚠️ Known Limitations & Operational Considerations

> [!WARNING]
> **Back up ENCRYPTION_KEY**: If it is lost or changed, all connected channels must be reconnected, as stored OAuth tokens cannot be decrypted without the original key.

1. **Video Accessibility Restrictions**:
   - **Private videos**: Only work if the cookies' Google account has been given access to that video; otherwise they can't be downloaded.
   - **Region-locked videos**: Blocked by the server's country; cookies don't help (it would need a server in an allowed region).
   - **Age-restricted videos**: Need a `COOKIES_FILE` from a signed-in, age-verified account.
   - **Removed / members-only (without membership)**: Can't be downloaded.

2. **YouTube Data API v3 Quotas**:
   - Standard Google Cloud projects receive a default allocation of **10,000 quota units per day**.
   - A video upload (`videos.insert`) consumes **1,600 units**.
   - Adding a clip to a playlist (`playlistItems.insert`) consumes **50 units**.
   - Listing playlists / channels consumes **1 to 5 units**.
   - If your quota is exhausted, ClapClip detects HTTP 403 `quotaExceeded` and provides a clear alert. Quotas reset daily at midnight Pacific Time (PST).

3. **Clip Duration & Concurrency Limits**:
   - **No clip length limit**: Any valid IN/OUT range is supported for both downloads and YouTube uploads. (Note: YouTube requires channel verification at `youtube.com/verify` to upload videos longer than 15 minutes.)
   - The in-memory job manager processes up to **2 concurrent downloads/trims** simultaneously; any additional requests are cleanly queued (`status: queued`).
   - Completed clip files are retained for **30 minutes** before being swept automatically from `./temp/`.

4. **Mobile Download Behavior**:
   - **iOS / iPadOS (Safari)**: Uses the native Web Share API (`navigator.share`) allowing direct "Save to Photos" / "Save Video" with a single tap.
   - **Android / Desktop**: Delivers direct streaming attachment download with dual RFC 5987 Unicode filename headers and HTTP 206 Range support.

---

## 📂 Project Structure

```text
.
├── bin/                       # Automatically downloaded platform-specific yt-dlp binaries
├── dist/                      # Production bundles compiled from source assets
├── node_modules/              # Node dependencies packages
├── scratch/                   # Developer script testing folder
├── src/                       # Main source code directory
│   ├── db.js                  # Database connection, helper queries, and schema initializer
│   ├── main.js                # Frontend controllers, event handlers, and API bindings
│   └── style.css              # Main dark-mode glassmorphic stylesheets
├── temp/                      # Working folder for downloaded video clips (auto-cleaned)
├── tests/                     # Integration and unit test cases
├── .dockerignore              # Specifies files to ignore during Docker builds
├── .env                       # Environment configuration secrets (GOOGLE_CLIENT_ID/SECRET)
├── .gitignore                 # Files excluded from git version control
├── clipper.db                 # Local SQLite database instance (auto-created on start)
├── docker-compose.yml         # Docker orchestration definition
├── Dockerfile                 # Container image build configuration
├── index.html                 # Main interface template file
├── package.json               # Manifest dependencies configuration
├── PROJECT_STATUS.md          # Current system status audit document
├── README.md                  # This file
└── vite.config.js             # Vite development server, endpoints, and video processing routines
```

---

## 🔄 How It Works

### 1. Channel OAuth Connection Flow
1. **Initiation**: The client clicks "Connect Channel". The frontend queries `GET /api/config` to check if a `.env` file contains credentials.
2. **Consent Redirection**: The server routes `GET /api/auth`, bundles credentials (or environment fallbacks) and scopes (`youtube.upload`, `youtube.readonly`, and `youtube`), and redirects to Google Accounts.
3. **Callback & Exchange**: The user signs in and is redirected back to `GET /api/callback`. The server exchanges the authorization code for access & refresh tokens, queries Google for YouTube channel details, and stores credentials in the local `channels` table in `clipper.db`.
4. **Integration**: A script closes the popup, sends channel info to the parent window, and displays the channel as connected.

### 2. Clipping & Download Flow
1. The user inputs a YouTube video link, start/end timestamps, and clicks "Download Clip".
2. The browser requests `GET /api/download` with video params.
3. The server ensures the OS-specific `yt-dlp` binary is downloaded/present inside the `./bin/` directory.
4. The server runs `yt-dlp` in a child process with arguments:
   `--download-sections "*start_seconds-end_seconds"`
5. `yt-dlp` downloads the section, calls `ffmpeg` to merge streams into a clean `.mp4` file in `./temp/`, and the server pipes the stream download back to the client as an attachment.
6. The temp file is automatically deleted from the server once stream delivery completes.

### 3. YouTube Upload & Playlist Assignment Flow
1. The user selects a connected channel, start/end timestamps, fills metadata fields (title, description, playlist), and clicks "Upload to YouTube".
2. The browser initiates a request to `POST /api/upload-youtube`.
3. The server logs the transaction in the `uploads` table (status: `pending`), checks if the channel token has expired, and automatically requests a fresh token using `refresh_token` if necessary.
4. The video is trimmed locally to a `.mp4` file in the `./temp/` directory.
5. The server creates a multipart payload consisting of metadata (JSON) and media content (binary file data) separated by boundaries, and posts it to:
   `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status`
6. Once uploaded, Google returns the new Video ID.
7. **Playlist insertion**: If a playlist ID is selected, the server performs a `POST` request to `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet` using the `youtube` management scope.
8. The database record is marked as `completed` with the returned YouTube Video ID, and the temporary file is deleted.

---

## 🔗 Upload Workflow

```text
Connect Channel ➔ Sync Playlists ➔ Paste YouTube URL ➔ Select Start & End Time ➔ Generate Trimmed Clip ➔ Upload to YouTube ➔ Automatically Add to Playlist ➔ View Upload History
```

### Sequence Flow Detail

```mermaid
sequenceDiagram
    participant UI as Client UI
    participant Backend as Express/Vite Dev Server
    participant DB as SQLite Database
    participant YT as YouTube API
    
    UI->>Backend: POST /api/upload-youtube
    Note over Backend: Create database record (Status: pending)
    Backend->>DB: INSERT INTO uploads
    Backend->>DB: Get Channel credentials (Tokens)
    DB-->>Backend: Credentials Row
    Note over Backend: Validate / Refresh access token
    Backend->>Backend: Trim video using yt-dlp & ffmpeg
    Note over Backend: Write multipart/related data stream
    Backend->>YT: POST /upload/youtube/v3/videos
    YT-->>Backend: Video ID (e.g., TyNJbGOf1ZI)
    Note over Backend: Execute Playlist Assignment Workflow
    Backend->>DB: Update uploads (Status: completed, VideoId)
    Backend->>UI: Respond Success (200 OK)
```

---

## 🗺️ Roadmap

### Completed Features
- [x] **OAuth Authentication**: Google OAuth 2.0 flow integrated.
- [x] **Playlist Sync**: Automatic channel playlists fetching and local database caching.
- [x] **Upload History**: Persistence tracking of operations inside `clipper.db`.
- [x] **Direct Upload**: Streamlined clip uploads to authorized channels.
- [x] **Video Trimming**: High-performance trimming with `yt-dlp` and `ffmpeg`.

### Future Milestones
- [ ] **Retry Failed Uploads**: Automatic queue re-processing.
- [ ] **Scheduled Uploads**: Cron-style triggers for automated clipping releases.
- [ ] **Bulk Queue**: Batch paste multiple URLs and timestamps to process simultaneously.
- [ ] **Search Upload History**: Advanced filtering and search functionality on historical logs.
- [ ] **Advanced Analytics**: Metrics graphs on clip performance and uploads tracking.

---

## 🤝 Contributing

Contributions make the open-source community a fantastic place to learn, inspire, and create.
1. Fork the Project.
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`).
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`).
4. Push to the Branch (`git push origin feature/AmazingFeature`).
5. Open a Pull Request.

---

## 📄 License

Distributed under the **MIT License**. See `LICENSE` for more information.

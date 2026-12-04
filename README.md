# 🎬 ClapClip

### Self-Hosted YouTube Video Clipper with Direct Playlist Upload

[![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![Vercel](https://img.shields.io/badge/Vercel-000000?style=flat-square&logo=vercel&logoColor=white)](https://vercel.com/)
[![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)
[![SQLite](https://img.shields.io/badge/SQLite-07405E?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![YouTube API](https://img.shields.io/badge/YouTube_API-FF0000?style=flat-square&logo=youtube&logoColor=white)](https://developers.google.com/youtube/v3)

---

ClapClip is a modern, mobile-friendly YouTube video clipper and publishing studio that runs on **Windows, macOS, and Linux**. Paste any YouTube link (including Shorts and livestreams), trim exact IN/OUT boundaries with precision playback, download MP4 clips of any length, or upload directly to your connected YouTube channel and playlists.

---

## 🚀 Key Features

* **No Clip Length Limit**: Trim and export clips of any length (16 minutes, 1 hour, or longer). Finished MP4 files are streamed directly from disk with HTTP `206` Range support instead of buffering in memory, with no hardcoded yt-dlp/FFmpeg timeouts.
* **Interactive Studio Editor**:
  * Dual **IN / OUT boundary slider** with live timecodes and duration readout.
  * Configurable **Step Sizes** (`0.5s`, `1s`, `2s`, `5s`, `10s`, `15s`, `30s`, `60s`, or custom step) and **Sync IN / Sync OUT** nudging.
  * **Play Cut** preview playback and **Seamless Loop** toggle.
  * **Cut & Export MP4** with live percentage, speed, and ETA progress plus cancel & resume support.
* **Built-In Demo / How To Use Video**: Glowing **`▶ DEMO`** pill in the header and **`▶ HOW TO USE`** primary call-to-action in the empty state open a dark-glass video modal (`/demo.mp4`) with keyboard (`Esc`), X button, and backdrop close support, plus full `prefers-reduced-motion` accessibility.
* **Media Bin / Studio Bin & Library**: Save, search, edit, share, download, or clear clips across sessions.
* **YouTube Channels & Playlists**:
  * **Google OAuth 2.0** with Brand Account selection (`prompt=consent select_account`) and per-visitor session isolation.
  * **Auto-Sync All Playlists** (paginated up to 500 playlists, including public, unlisted, and private), one-tap refresh, and inline **+ New Playlist** creation.
  * **Privacy Selector** (`Public` / `Unlisted` / `Private`, default `Unlisted`, remembered locally), **Upload Success Card**, and automatic reconnect prompts if tokens expire.
  * **Upload History Dashboard**: Track upload logs (`pending`, `uploading`, `completed`, `failed`) with direct YouTube links.
* **Livestream Segment Support**: Extracts past segments from `youtube.com/live/...` URLs using `--download-sections` (and `--live-from-start` for active/DVR livestreams).
* **Light & Dark Theme + Mobile-First Layout**: Full light and dark glassmorphic themes, responsive mobile bottom navigation, 44px+ touch targets, and iOS Safari "Save to Photos" via Web Share API.
* **Flexible Deployment**: Deploy the frontend on **Vercel** with a local PC + Cloudflare Quick Tunnel (`npm run go-live`), or run 24/7 with **Docker** / **Railway**.

---

## 🛠️ Tech Stack

### Frontend
* **HTML5 & CSS3**: Responsive light/dark glassmorphic design system (`Inter` & `JetBrains Mono` typography).
* **Vanilla JavaScript (ES Modules)**: State management, YouTube Iframe Player API controller, job polling, and modal workflows.

### Backend
* **Node.js & Express 5**: Modular API server (`server/app.js`, `server/routes/*`, `server/services/*`) also mounted inside Vite dev middleware (`vite.config.js`).
* **SQLite (`sqlite3`)**: Persistent per-visitor storage for encrypted channel tokens, cached playlists, and upload logs.
* **yt-dlp & FFmpeg (`ffmpeg-static`)**: Section-based stream extraction, stream-copy trimming, and resumable chunked YouTube uploads.

### Deployment
* **Vercel**: Static frontend hosting + `/api/:path*` proxy rewrite + edge security headers.
* **Cloudflare Quick Tunnel (`npm run go-live`)**: Zero-cost backend hosting from your Windows PC.
* **Docker / Railway**: Self-contained Linux container with `ffmpeg`, `python3`, and `yt-dlp` pre-installed.

---

## 🏛️ System Architecture

```text
Browser (Desktop / Mobile Safari & Android)
   │
   ├──► Static Frontend (Vercel dist/ or local Vite/Express)
   │       ├── UI, Studio Editor, Demo Modal (/demo.mp4)
   │       └── /api/* requests (same-origin proxy via vercel.json)
   ▼
Express API Backend (Local PC + Cloudflare Tunnel, or Docker / Railway)
   ├── Middleware: Security Headers, Signed Session Cookies, Rate Limiter
   ├── Video Pipeline: yt-dlp (--download-sections) ➔ FFmpeg ➔ Streamed MP4
   ├── YouTube Service: OAuth 2.0 + Resumable 5MB Chunked Uploads + Playlists
   └── SQLite DB (DATA_DIR/clipper.db, AES-256-GCM encrypted tokens)
```

---

## 📸 Screenshots & UI Overview

* **Studio Workspace (Desktop & Mobile)**: Master cinema player stage with dual IN/OUT boundary sliders, step size bar (`0.5s`–`60s` + custom), Sync IN/OUT buttons, Play Cut preview, Seamless Loop toggle, and Cut & Export MP4.
* **Empty State & Demo Modal**: "No Video Loaded" stage featuring **Paste a link**, **Open a saved clip**, and the animated **`▶ HOW TO USE`** button alongside the top-right glowing **`▶ DEMO`** pill—both launching the centered dark-glass tutorial modal.
* **Media Bin & Library**: Searchable saved clips panel (side inspector on desktop, slide-over drawer + bottom nav tab on mobile) with one-tap download, share, edit, delete, and Clear All confirmation.
* **Channels & Upload History**: Multi-channel connection dashboard with Brand Account support, paginated playlist sync, visibility selector, reconnect alerts, upload history table, and the Upload Success Card.

---

## 💻 Running Locally on Windows (PowerShell)

### 1. Prerequisites
* **Node.js**: v20.0.0 or later (`node -v`).
* **FFmpeg**: Bundled via `ffmpeg-static`, or install system FFmpeg via Winget:
  ```powershell
  winget install Gyan.FFmpeg
  ```
* **PowerShell Script Policy**: If PowerShell blocks `npm` with *"running scripts is disabled on this system"*, run once:
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  ```
* **yt-dlp**: Automatically downloaded into `./bin/` on first run (update anytime with `npm run update:ytdlp`).

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your values:
```powershell
cd "C:\mama 1st project"
copy .env.example .env
```

| Variable | Description | Required? |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Google Cloud OAuth 2.0 Web Client ID. | **Required** for YouTube Upload & Playlists |
| `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth 2.0 Web Client Secret. | **Required** for YouTube Upload & Playlists |
| `ENCRYPTION_KEY` | 32+ char random secret for AES-256-GCM token encryption in SQLite. | **Required** |
| `SIGNING_SECRET` | 32+ char random secret for HMAC-signed direct MP4 download URLs. | **Recommended** |
| `API_SECRET` | Secret for signing visitor session cookies and Bearer API auth. | **Recommended** |
| `APP_BASE_URL` | Canonical public URL (e.g. `https://clapclip-lordwillprovide.vercel.app`) for OAuth `/api/callback`. | **Required** in production |
| `FRONTEND_URL` | Frontend origin URL for OAuth redirect. | **Required** in production |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins (must include your Vercel domain). | **Required** in production |
| `DATA_DIR` | Persistent directory for SQLite DB & temp job folders (default `./data`). | Optional |
| `PUBLIC_BACKEND_URL` | Public backend origin for direct signed downloads (auto-set by `go-live`). | Optional |
| `COOKIES_FILE` / `YTDLP_COOKIES_B64` | Optional Netscape `cookies.txt` path or base64 content for age-restricted/bot-checked videos. | Optional |
| `PORT` / `HOST` | Server port (default `5173`) and bind host (default `0.0.0.0`). | Optional |

> [!TIP]
> Generate a secure 32-byte hex secret for `ENCRYPTION_KEY`, `SIGNING_SECRET`, or `API_SECRET`:
> ```powershell
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```

### 3. Install & Start
```powershell
cd "C:\mama 1st project"
npm install
npm run dev
```
Open the `http://localhost:5173` URL printed by Vite in your browser (or use `npm start` for production mode with automatic LAN IP output for phone access over Wi-Fi).

### 4. Tests & Production Build
```powershell
# Run SQLite and video engine test suites
npm test

# Build production frontend bundle (copies public/demo.mp4 -> dist/demo.mp4)
npm run build
```

---

## 🍎 Running Locally on macOS

This step-by-step guide works on both **Apple Silicon (M1/M2/M3/M4)** and **Intel** Macs. Open the **Terminal** app by pressing **`Cmd + Space`**, typing **`Terminal`**, and pressing **Enter**.

### 1. Install Homebrew (Mac package manager)
First check if Homebrew is already installed:
```bash
brew -v
```
If you see *"command not found: brew"*, install Homebrew by pasting this command and pressing **Enter** (enter your Mac login password when asked — nothing shows as you type):
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```
> [!IMPORTANT]
> **Apple Silicon Macs (M1/M2/M3/M4)**: At the end of installation, Homebrew prints two **"Next steps"** commands (`echo ... >> ~/.zprofile` and `eval "$(/opt/homebrew/bin/brew shellenv)"`). Copy and run both of those commands so `brew` works in Terminal.

### 2. Install Node.js 20+, FFmpeg, and Git
```bash
brew install node ffmpeg git
```
Verify that Node and FFmpeg are ready:
```bash
node -v
ffmpeg -version
```

### 3. Download the ClapClip Code
```bash
git clone https://github.com/richards1928/clapclip.git clapclip
cd clapclip
```

### 4. Create & Fill In Your `.env` File
Copy the template and open it in TextEdit:
```bash
cp .env.example .env
open -e .env
```
Fill in the required local values and save (`Cmd + S`):
* **`ENCRYPTION_KEY`** *(Required)*: Any random 32+ character key used to encrypt your saved YouTube tokens in SQLite. Generate one in Terminal with:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
* **`GOOGLE_CLIENT_ID`** *(Required for YouTube upload & playlists)*: Your Google Cloud OAuth 2.0 Web Client ID.
* **`GOOGLE_CLIENT_SECRET`** *(Required for YouTube upload & playlists)*: Your Google Cloud OAuth 2.0 Web Client Secret.
* **`SIGNING_SECRET`** *(Recommended)*: Random 32+ character key for signed MP4 download links (generate with the same command above).
* **`API_SECRET`** *(Recommended)*: Random 32+ character key for signing browser session cookies.
* *(For local use on your Mac, `APP_BASE_URL` automatically defaults to `http://localhost:5173` — you don't need to set it unless deploying online.)*

### 5. Install Dependencies
```bash
npm install
```
*(ClapClip automatically downloads the macOS `yt-dlp_macos` binary into `bin/` and marks it executable on first run.)*

### 6. Start ClapClip
```bash
npm run dev
```
This single command starts **both** the frontend and the `/api` backend together through Vite's server. Open the URL printed in Terminal (usually **`http://localhost:5173`**, or `http://localhost:5174` if 5173 is busy) in Safari or Chrome.

* **Optional — Production mode (or Wi-Fi phone access)**: Run `npm run build` followed by `npm start`. It serves the built app and prints your Mac's local Wi-Fi URL so you can open ClapClip on an iPhone/iPad on the same network.
* **Optional — Expose publicly with Cloudflare Tunnel**: If `cloudflared` is installed (`brew install cloudflared`), `npm run go-live` starts the production backend behind a Cloudflare Quick Tunnel and updates `vercel.json`.

### 7. Stop ClapClip
Click back in the Terminal window and press **`Ctrl + C`**.

### 🛠️ macOS Troubleshooting & Updating
* **"yt-dlp cannot be opened because the developer cannot be verified"**: Clear Apple's quarantine flag and make the binary executable:
  ```bash
  xattr -d com.apple.quarantine bin/yt-dlp* && chmod +x bin/yt-dlp*
  ```
* **"command not found: brew" on Apple Silicon**: Run the two **"Next steps"** commands that Homebrew printed at the end of Step 1, or run:
  ```bash
  echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile && eval "$(/opt/homebrew/bin/brew shellenv)"
  ```
* **"Port already in use"**: Either open the next port Vite prints (for example `http://localhost:5174`) or close the other Terminal window running ClapClip.
* **"EACCES / permission denied" during `npm install`**: Do **not** use `sudo`. Fix Node permissions cleanly by reinstalling Node via Homebrew:
  ```bash
  brew reinstall node
  ```
* **`sqlite3` build errors during `npm install`**: Install Apple's Command Line Tools, then run `npm install` again:
  ```bash
  xcode-select --install
  npm install
  ```
* **Updating ClapClip to the latest version later**: Inside the `clapclip` folder, run:
  ```bash
  git pull
  npm install
  npm run dev
  ```

---

## 🌐 Deployment

See [DEPLOY.md](DEPLOY.md) for the complete step-by-step deployment walkthrough.

### 1. Vercel (Frontend + API Proxy)
* **Build Settings**: Framework Preset `Vite`, Build Command `npm run build`, Output Directory `dist`.
* **Environment Variables**: Leave `VITE_API_BASE_URL` unset/empty when using the `/api/:path*` proxy rewrite in `vercel.json`. On your backend host, set `APP_BASE_URL`, `FRONTEND_URL`, and `ALLOWED_ORIGINS` to your Vercel URL, plus `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ENCRYPTION_KEY`, `SIGNING_SECRET`, and `API_SECRET`.
* **Long Clips & `maxDuration` Note**: ClapClip's `vercel.json` serves the static `dist/` frontend (including `/demo.mp4`) and proxies `/api/:path*` to the standalone Express backend (downloading large MP4 files directly from the backend via signed URLs). If you ever deploy `/api` routes as **Vercel Serverless Functions**, set `"functions": { "api/**": { "maxDuration": 300 } }` (Pro; `60` on Hobby) in `vercel.json`. Even with max `maxDuration`, Vercel's serverless execution time and response payload size limits can still cut off very long clips—use the **local PC + Cloudflare Tunnel**, **Docker**, or **Railway** backend for unlimited-length clips.

### 2. Free Hosting: Windows PC + Cloudflare Tunnel
Run the frontend on Vercel and the backend on your Windows PC with one command:
```powershell
npm run go-live
```
This starts `cloudflared`, updates the `/api/:path*` rewrite in `vercel.json`, commits/pushes to trigger Vercel redeploy, and starts the production backend with `PUBLIC_BACKEND_URL`.

### 3. Docker & Railway (24/7 Cloud Backend)
* **Docker**:
  ```bash
  docker compose up --build -d
  ```
  The `Dockerfile` uses `node:20-slim`, installs `ffmpeg` and `python3`, downloads the latest Linux `yt-dlp` binary, and runs as the non-root `node` user.
* **Railway**:
  1. Connect the repo and mount a persistent volume at `/app/data`.
  2. Set `DATA_DIR=/app/data`, `NODE_ENV=production`, and your OAuth/encryption env vars (set `RAILWAY_RUN_UID=0` if the mounted volume is owned by root).
  3. Point the `/api/:path*` rewrite destination in `vercel.json` to your Railway domain.

---

## 🛡️ Security

ClapClip includes layered security controls across backend and frontend:
* **Encrypted Credentials at Rest**: OAuth access tokens, refresh tokens, and client secrets are encrypted in SQLite using **AES-256-GCM** (`ENCRYPTION_KEY`) and are never logged or returned to the frontend.
* **Per-Visitor Isolation & CSRF Protection**: Each visitor receives a signed `HttpOnly; SameSite=Lax` (`Secure` in production) session cookie (`owner_id`) isolating their channels, playlists, and upload logs. Google OAuth uses an HMAC-signed, single-use server-side `state` nonce (never embedding `clientSecret` in URLs).
* **Command Injection Prevention**: Every `yt-dlp`, `ffmpeg`, and process termination call uses `spawn`/`spawnSync`/`execFile` with strict argument arrays and `shell: false`. Start/end times are validated as finite non-negative numbers with `end > start`.
* **Strict URL & Path Validation**: The server only accepts strict 11-character YouTube video IDs (`/^[a-zA-Z0-9_-]{11}$/`) and builds YouTube URLs server-side (blocking `file://`, SSRF, and non-YouTube domains). The frontend enforces a strict `youtube.com` / `youtu.be` hostname allowlist. Temp job folders use random UUIDs with path-traversal containment checks and sanitized filenames.
* **Automatic Temp Cleanup**: Temporary files are cleaned up on completion, error, cancellation, client disconnect, TTL sweep, and server restart.
* **XSS Protection**: All user- and YouTube-supplied strings (titles, tags, channel names, playlist titles, upload logs, toast messages) are rendered via `textContent` or HTML-escaped, with strict `https://` URL checks.
* **Rate Limiting & Security Headers**: Sliding-window per-IP rate limiting (with stricter caps on download/upload creation endpoints), constant-time `API_SECRET` Bearer verification, clean error responses with no stack traces, and `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, CSP, and HSTS headers across Express and Vercel.

---

## ⚠️ YouTube & Operational Notes

> [!WARNING]
> **Back up `ENCRYPTION_KEY`**: If lost or changed, stored OAuth tokens cannot be decrypted and channels will need to be reconnected.

1. **YouTube 15-Minute Verification Limit**: Clips longer than 15 minutes can be downloaded and uploaded with no ClapClip cap, but YouTube requires channel verification to publish videos over 15 minutes. If an unverified channel attempts an upload over 15 minutes, ClapClip displays: *"Your YouTube channel must be verified to upload videos longer than 15 minutes — verify at youtube.com/verify."*
2. **Video Accessibility**: Private, age-restricted, or bot-checked videos require a valid `COOKIES_FILE` / `YTDLP_COOKIES_B64`; region-locked videos depend on server location.
3. **YouTube Data API v3 Quotas**: Default Google Cloud projects get **10,000 units/day** (`videos.insert` = 1,600 units, `playlistItems.insert` = 50 units). Quotas reset daily at midnight Pacific Time.
4. **Concurrency & Retention**: Up to **2 concurrent clip jobs** run at once (extras queue cleanly), and finished clips are retained for **30 minutes** before automatic cleanup.

---

## 📂 Project Structure

```text
.
├── public/
│   └── demo.mp4               # Built-in "How to use ClapClip" demo video
├── server/
│   ├── app.js                 # Express app, CORS, middleware & error handling
│   ├── index.js               # Production HTTP server entry (timeouts disabled)
│   ├── middleware/
│   │   ├── auth.js            # Signed visitor sessions & Bearer API_SECRET guard
│   │   ├── rateLimit.js       # Per-IP sliding-window & heavy-job rate limiter
│   │   └── security.js        # CSP, HSTS, X-Frame-Options, Referrer-Policy
│   ├── routes/
│   │   ├── auth.js            # Google OAuth 2.0 + signed CSRF state callback
│   │   ├── channels.js        # Per-visitor channel list & disconnect routes
│   │   ├── clips.js           # Async clip jobs, signed file-links & Range streaming
│   │   ├── config.js          # OAuth environment availability check
│   │   ├── download.js        # Direct streaming clip download route
│   │   ├── health.js          # Health check endpoint (GET /api/health)
│   │   ├── index.js           # Central /api router
│   │   ├── playlists.js       # Paginated playlist sync & creation endpoints
│   │   └── uploads.js         # Async YouTube resumable upload jobs & history
│   ├── services/
│   │   ├── ffmpeg.js          # FFmpeg resolution, stream probing & trimming
│   │   ├── jobManager.js      # Job queue, progress parser, TTL & orphan sweeps
│   │   ├── queue.js           # Upload concurrency queue
│   │   ├── signing.js         # HMAC signed direct download URL generator
│   │   ├── storage.js         # DATA_DIR checks, isolated job dirs & disk guard
│   │   ├── videoProcessor.js  # End-to-end yt-dlp + FFmpeg clipping pipeline
│   │   ├── youtube.js         # Resumable chunked uploads, playlists & error parser
│   │   └── ytdlp.js           # yt-dlp binary manager, retries & livestream support
│   └── utils/
│       ├── errors.js          # Structured AppError & yt-dlp stderr classifier
│       ├── helpers.js         # Video ID validation, cookie parser & SSRF guard
│       ├── logger.js          # Request & audit logging helpers
│       └── process.js         # Safe spawn/execFile runner with tree kill
├── scripts/
│   ├── go_live.js             # Windows Cloudflare Tunnel + Vercel auto-redeploy
│   └── update_ytdlp.js        # Updates local yt-dlp binary
├── src/
│   ├── auditLogger.js         # Audit event logger
│   ├── backup.js              # SQLite backup utility
│   ├── config.js              # Startup environment validation
│   ├── db.js                  # SQLite schema, migrations & AES-256-GCM encryption
│   ├── main.js                # Frontend studio UI, demo modal, polling & uploads
│   ├── player.js              # YouTube Iframe Player wrapper & URL validator
│   ├── storage.js             # Local media bin storage helpers
│   └── style.css              # Light & dark glassmorphic studio stylesheet
├── tests/
│   ├── phase3_engine.test.js  # Engine, security, OAuth & long-clip unit tests
│   ├── phase3_realworld_tests.js # Optional live YouTube integration tests
│   └── youtube.test.js        # SQLite multi-tenant & foreign-key test suite
├── .dockerignore
├── .env.example
├── .gitignore
├── DEPLOY.md                  # Full deployment guide (Vercel + Tunnel / Docker / Railway)
├── docker-compose.yml
├── Dockerfile
├── index.html                 # Studio application HTML shell
├── package.json
├── README.md
├── vercel.json                # Vercel build, security headers & /api proxy rewrites
└── vite.config.js             # Vite dev server mounting Express API middleware
```

---

## 🗺️ Roadmap

### Completed Features
- [x] **OAuth Authentication & Multi-Tenant Isolation**: Google OAuth 2.0 with Brand Account selection, CSRF state protection, and per-visitor SQLite isolation.
- [x] **Precision Preview Player & Trimming**: Dual IN/OUT boundary sliders, step sizes (`0.5s`–`60s` + custom), Sync IN/OUT, Play Cut preview, and Seamless Loop.
- [x] **Unlimited Clip Length & Streaming**: Removed duration limits; streams long clips with HTTP 206 Range support and livestream `--live-from-start` support.
- [x] **Direct YouTube Upload & Playlist Management**: Resumable 5MB chunked uploads, paginated playlist sync, inline playlist creation, visibility selector, and Upload Success Card.
- [x] **Built-In Demo / How To Use Modal**: Glowing `DEMO` pill and `HOW TO USE` CTA playing `/demo.mp4`.
- [x] **Light/Dark Theme & Mobile-First UX**: Responsive studio layout, Media Bin drawer, and iOS/Android download support.
- [x] **Deployment Ready**: Vercel proxy + Cloudflare Tunnel (`go-live`), Docker, and Railway support.

### Future Milestones
- [ ] **Retry Failed Uploads**: Automatic queue re-processing.
- [ ] **Scheduled Uploads**: Cron-style triggers for automated clipping releases.
- [ ] **Bulk Queue**: Batch paste multiple URLs and timestamps to process simultaneously.
- [ ] **Search Upload History**: Advanced filtering and search functionality on historical logs.
- [ ] **Advanced Analytics**: Metrics graphs on clip performance and uploads tracking.

---

## 🤝 Contributing

Contributions are welcome:
1. Fork the Project.
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`).
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`).
4. Push to the Branch (`git push origin feature/AmazingFeature`).
5. Open a Pull Request.

---

## 📄 License

Distributed under the **MIT License**. See `LICENSE` for more information.

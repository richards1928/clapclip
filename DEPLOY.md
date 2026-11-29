# 🚀 ClapClip Deployment Guide (Vercel Frontend + Railway Backend)

This guide covers the production deployment architecture for **ClapClip**:
- **Frontend**: Hosted on [Vercel](https://vercel.com/) (Fast global edge CDN, client-side SPA routing and same-origin API proxy via `vercel.json`).
- **Backend**: Hosted on [Railway](https://railway.app/) (Docker container on `node:20-slim` with system FFmpeg, Python 3, Linux `yt-dlp`, and persistent volume storage at `/app/data`). Can also run on Render, Fly.io, or any Linux VPS.

---

## 🏛️ Deployment Architecture: Same-Origin API via Vercel Proxy

To eliminate third-party cookie blocking on iOS/Safari (WebKit ITP), ClapClip uses a **same-origin proxy pattern**:

```text
Browser (Client / iPhone Safari)
   │
   ├──────► [Vercel] https://clapclip.vercel.app (Static Assets, UI)
   │           │
   │           │──► /api/* (Proxied transparently by Vercel edge to Railway)
   │           │    - Same-origin cookies: SameSite=Lax; Secure
   │           │    - Multi-hop trust proxy (app.set('trust proxy', true))
   │           ▼
   ├──────► [Railway] https://clapclip-backend.up.railway.app
   │           │
   │           ├── Docker (node:20-slim, ffmpeg, python3, yt-dlp)
   │           ├── Persistent Volume (/app/data)
   │           │     ├── clipper.db (SQLite)
   │           │     ├── cookies.txt (decoded from YTDLP_COOKIES_B64)
   │           │     └── temp/ (isolated clip processing jobs)
   │           │
   │           ▼
   │     Direct Binary Download (Bypasses Vercel Proxy)
   │     GET /api/clips/:jobId/file?expires=...&sig=... (HMAC-SHA256 signed with SIGNING_SECRET)
   │
   ▼
[Google OAuth & YouTube Data API v3]
   - Callback handled at https://clapclip.vercel.app/api/auth/callback
```

### Key Technical Highlights:
1. **No Third-Party Cookies**: Vercel proxies `/api/*` to Railway, making all API calls first-party to the browser. Cookies are issued as `SameSite=Lax; Secure`.
2. **Direct Large MP4 Downloads**: Vercel edge proxies have serverless payload limits (~50MB) and strict timeouts. When a clip is ready, the frontend requests `GET /api/clips/:jobId/file-link`, which returns a short-lived (10-minute) HMAC-signed direct download link to Railway. The browser and the iPhone "Save to Photos" flow (`fetch(signedUrl) → blob → navigator.share`) stream directly from Railway with zero proxy payload constraints.
3. **Reverse Proxy Security (Hop Count = 2)**: Express runs `app.set('trust proxy', 2)` to trust exactly 2 hops (Hop 1: Vercel Edge Proxy, Hop 2: Railway Ingress Proxy). This accurately derives client IP and HTTPS protocol while preventing clients from spoofing their IP via forged `X-Forwarded-For` headers.
4. **Cross-Origin iOS Share Support**: Direct clip downloads from Railway include CORS headers (`Access-Control-Allow-Origin: <ALLOWED_ORIGINS>` and `Access-Control-Expose-Headers: Content-Disposition, Content-Length, Content-Range, Accept-Ranges`) so the browser and iOS Web Share API (`fetch(signedUrl) → blob → navigator.share`) can read the video stream cross-origin without restriction.

---

## Part 1: Railway Backend Deployment

### Step 1: Create Railway Project
1. Log in to [Railway.app](https://railway.app/).
2. Click **New Project** → **Deploy from GitHub repo**.
3. Select your `ClapClip` repository.
4. Railway will automatically detect the production `Dockerfile` in the root of the repository.

### Step 2: Attach Persistent Storage Volume & Permissions
ClapClip stores its SQLite database, temporary rendering jobs, and authentication cookies inside `DATA_DIR` (`/app/data`).

1. In your Railway service view, click **+ Add Volume** (or go to Service Settings → Volumes).
2. Set the **Mount Path** to:
   ```text
   /app/data
   ```
3. Save the volume configuration.

> [!IMPORTANT]
> **Railway Volume Permissions (`RAILWAY_RUN_UID=0`):**
> Railway volumes mount as root (`uid=0`), while the container runs as the unprivileged `node` user (`uid=1000`).
> On startup, ClapClip runs `assertDataDirWritable()`. If `DATA_DIR` is not writable, the server logs:
> ```text
> FATAL: DATA_DIR not writable — set RAILWAY_RUN_UID=0 or fix volume permissions
> ```
> If you see this log in Railway, go to your **Variables** tab and add:
> ```text
> RAILWAY_RUN_UID=0
> ```
> This allows Railway to run the container process with write access to the mounted volume.

### Step 3: Configure Backend Environment Variables
In your Railway Service → **Variables** tab, set the following environment variables:

| Variable | Value | Description |
|---|---|---|
| `NODE_ENV` | `production` | Enables production optimizations and secure cookie flags. |
| `PORT` | `5173` | Internal listening port. Railway routes public traffic to this port. |
| `HOST` | `0.0.0.0` | Binds server to all interfaces. |
| `DATA_DIR` | `/app/data` | Path to persistent volume mount for SQLite and temp cuts. |
| `RAILWAY_RUN_UID` | `0` | *(Recommended on Railway)* Solves volume root ownership permissions. |
| `ENCRYPTION_KEY` | *(32+ char hex key)* | Secret key for encrypting OAuth tokens in SQLite. |
| `SIGNING_SECRET` | *(32+ char hex key)* | Secret key for HMAC-signing direct clip download links. |
| `GOOGLE_CLIENT_ID` | `xxx.apps.googleusercontent.com` | Google Cloud OAuth Client ID. |
| `GOOGLE_CLIENT_SECRET` | `GOCSPX-xxx` | Google Cloud OAuth Client Secret. |
| `GOOGLE_REDIRECT_URI` | `https://<YOUR-VERCEL-DOMAIN>/api/auth/callback` | Callback URL through the Vercel proxy (or Railway domain if direct). |
| `FRONTEND_URL` | `https://<YOUR-VERCEL-DOMAIN>` | Your Vercel frontend URL (e.g. `https://clapclip.vercel.app`). |
| `ALLOWED_ORIGINS` | `https://<YOUR-VERCEL-DOMAIN>` | **Required for iOS Share**: Comma-separated allowed origins for CORS. Must include your Vercel URL so the iOS `fetch → blob → share` direct download works cross-origin. |
| `YTDLP_COOKIES_B64` | *(Optional base64 cookies)* | Base64-encoded `cookies.txt` for age-gated/private clips. |
| `API_SECRET` | *(Optional secret)* | Optional bearer token for automated headless API calls. |

> [!TIP]
> Generate secure 32-byte hex keys for `ENCRYPTION_KEY` and `SIGNING_SECRET`:
> ```bash
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```

> [!NOTE]
> If you have a Netscape `cookies.txt` file, convert it to base64:
> - **macOS / Linux**: `base64 -w 0 cookies.txt`
> - **Windows (PowerShell)**: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cookies.txt"))`
> Paste the resulting string into `YTDLP_COOKIES_B64`. The backend will automatically write it to `/app/data/cookies.txt` with mode `600` on startup and will never log its contents.

### Step 4: Generate Public Domain
1. In Railway Service → **Settings** → **Networking**.
2. Click **Generate Domain** (e.g., `clapclip-backend.up.railway.app`).
3. Note this domain: you will insert this into `vercel.json`!

### Step 5: Verify Backend Health
Open `https://<YOUR-RAILWAY-DOMAIN>/api/health` in your browser. It should return:
```json
{"status":"ok","uptime":12.34}
```

---

## Part 2: Vercel Frontend Deployment

### Step 1: Configure `vercel.json` Proxy Rewrite
In your local repository, open [vercel.json](file:///c:/mama%201st%20project/vercel.json):
```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://<RAILWAY_DOMAIN>/api/:path*"
    },
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```
> [!IMPORTANT]
> **Single Value to Edit**: Replace `<RAILWAY_DOMAIN>` with your generated Railway domain (e.g., `clapclip-backend.up.railway.app`).
> The rewrite rule is placed **before** the SPA fallback `/(.*)` so that all `/api/*` calls are proxied directly to Railway while all frontend routes load the Vite application.

### Step 2: Import Repository into Vercel
1. Log in to [Vercel](https://vercel.com/).
2. Click **Add New...** → **Project**.
3. Import your `ClapClip` GitHub repository.

### Step 3: Configure Build Settings
Vercel will detect `vercel.json` and Vite automatically:
- **Framework Preset**: `Vite`
- **Root Directory**: `./`
- **Build Command**: `npm run build`
- **Output Directory**: `dist`

### Step 4: Configure Frontend Environment Variables
In the Vercel project setup (or Project Settings → **Environment Variables**):
- When using the same-origin proxy in `vercel.json`, leave `VITE_API_BASE_URL` **empty or unset**.
- The frontend will automatically use relative `/api` paths, ensuring all cookies and API calls share the Vercel origin.

### Step 5: Deploy & Obtain Domain
1. Click **Deploy**.
2. Once the deployment finishes, copy your assigned Vercel URL (e.g. `https://clapclip.vercel.app`).
3. In your Railway Service Variables, set `FRONTEND_URL` and `ALLOWED_ORIGINS` to this exact domain.

---

## Part 3: Google Cloud Console Configuration

To enable YouTube OAuth authorization and playlist synchronization:

1. Open the [Google Cloud Console Credentials Page](https://console.cloud.google.com/apis/credentials).
2. Select your project and open your **OAuth 2.0 Client ID** credential (Web application type).
3. Under **Authorized JavaScript origins**, add:
   - `https://<YOUR-VERCEL-DOMAIN>` (e.g. `https://clapclip.vercel.app`)
   - `http://localhost:5173` *(for local development)*
4. Under **Authorized redirect URIs**, add:
   - `https://<YOUR-VERCEL-DOMAIN>/api/auth/callback` *(recommended with Vercel proxy)*
   - `https://<YOUR-RAILWAY-DOMAIN>/api/callback` *(direct backend fallback)*
   - `http://localhost:5173/api/callback` *(for local development)*
5. Ensure the **YouTube Data API v3** is enabled under **APIs & Services → Enabled APIs & services**.
6. Ensure your OAuth Consent Screen has the necessary scopes:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/youtube`
7. Click **Save**.

---

## 📋 Production Environment Variables Reference

### Railway (Backend)
```env
NODE_ENV=production
PORT=5173
HOST=0.0.0.0
DATA_DIR=/app/data
RAILWAY_RUN_UID=0
ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
SIGNING_SECRET=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210
GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret
GOOGLE_REDIRECT_URI=https://clapclip.vercel.app/api/auth/callback
FRONTEND_URL=https://clapclip.vercel.app
ALLOWED_ORIGINS=https://clapclip.vercel.app
YTDLP_COOKIES_B64=
API_SECRET=
```

### Vercel (Frontend)
```env
# Optional: leave empty when using vercel.json proxy rewrite
VITE_API_BASE_URL=
```

---

## 🛠️ Verification & Troubleshooting Checklist

1. **Volume Not Writable / Crash on Boot**:
   If the container exits immediately with `FATAL: DATA_DIR not writable — set RAILWAY_RUN_UID=0 or fix volume permissions`, set `RAILWAY_RUN_UID=0` in Railway environment variables.
2. **Safari / iOS Cookie Blocking**:
   With the Vercel proxy in `vercel.json`, all `/api` calls are first-party and use `SameSite=Lax; Secure` cookies. If you connect directly without the proxy, cookies require `SameSite=None; Secure`.
3. **Large Clip Download Fails via Vercel**:
   Large video downloads do not go through Vercel's proxy. Verify that `SIGNING_SECRET` is set in Railway so `GET /api/clips/:jobId/file-link` returns valid signed links pointing directly to Railway.
4. **OAuth Redirect Mismatch**:
   If Google displays `redirect_uri_mismatch`, ensure `GOOGLE_REDIRECT_URI` matches the exact URI registered in Google Cloud Console.
5. **Data Persistence Across Deploys**:
   Ensure the Railway Volume is mounted to `/app/data` so that `clipper.db`, logs, and temporary clip states persist safely across restarts.
6. **iOS 'Save to Photos' Fails with CORS error**:
   The iOS Web Share flow fetches the clip directly from Railway using a signed URL (`fetch(signedUrl) → blob → navigator.share`). Ensure `ALLOWED_ORIGINS` in Railway includes the exact Vercel frontend URL (e.g. `https://clapclip.vercel.app`), so that Railway sends `Access-Control-Allow-Origin` and `Access-Control-Expose-Headers: Content-Disposition, Content-Length, Content-Range, Accept-Ranges`.

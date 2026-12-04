# 🚀 ClapClip Deployment Guide

This guide covers the deployment options for **ClapClip**:
1. **⭐ Recommended: Free Hosting (PC + Cloudflare Tunnel + Vercel)** — 100% free hosting using your own PC for backend video processing and Vercel for the global edge frontend.
2. **Alternative: Cloud Container (Railway / Docker / VPS)** — Cloud container hosting on Railway or Render.

---

## 🌟 Method 1: Free Hosting (PC + Cloudflare Tunnel)

Run your backend on your local Windows PC (zero hosting costs, utilizing your local hardware, FFmpeg, and yt-dlp) and host your frontend on [Vercel](https://vercel.com/) (free Hobby tier). A **Cloudflare Quick Tunnel** securely exposes your local server without opening router ports or paying for static IPs.

```text
Browser (Client / iPhone Safari)
   │
   ├──────► [Vercel] https://clapclip-lordwillprovide.vercel.app (Static Assets, UI)
   │           │
   │           │──► /api/* (Proxied via vercel.json rewrite)
   │           ▼
   ├──────► [Cloudflare Quick Tunnel] https://*.trycloudflare.com
   │           │
   │           ▼ (Encrypted Tunnel)
   └──────► [Your Local PC] http://localhost:5173
               ├── Express API Server (Node.js)
               ├── yt-dlp + FFmpeg (Local high-speed transcoding)
               └── SQLite Database (Local persistent storage)
```

### 1. Prerequisites (Install Cloudflared)
Cloudflare Quick Tunnels require the lightweight `cloudflared` CLI.

On Windows, open PowerShell and run:
```powershell
winget install --id Cloudflare.cloudflared
```
*After the installation completes, close and reopen your terminal.*

---

### 2. One-Time Vercel Setup
1. Push your ClapClip repository to GitHub.
2. Log in to [Vercel](https://vercel.com/) and click **Add New...** → **Project**.
3. Import your `ClapClip` repository:
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
4. Leave `VITE_API_BASE_URL` **empty or unset** (Vercel's rewrite in `vercel.json` proxies all `/api/*` calls).
5. Click **Deploy** and verify your live Vercel URL (`https://clapclip-lordwillprovide.vercel.app`).

---

### 3. One-Time Google Cloud Console Setup
Configure YouTube OAuth credentials in the [Google Cloud Console](https://console.cloud.google.com/apis/credentials):
1. Select your project and open your **OAuth 2.0 Client ID** (Web application).
2. Under **Authorized JavaScript origins**, add:
   - `https://clapclip-lordwillprovide.vercel.app`
   - `http://localhost:5173` *(for local dev)*
3. Under **Authorized redirect URIs**, add:
   - `https://clapclip-lordwillprovide.vercel.app/api/callback`
   - `http://localhost:5173/api/callback` *(for local dev)*
4. Ensure the **YouTube Data API v3** is enabled under APIs & Services.

> [!NOTE]
> The single source of truth for the OAuth redirect URI is `APP_BASE_URL` (`${APP_BASE_URL}/api/callback`). Because OAuth flows through Vercel's same-origin `/api` proxy, your redirect URI is permanent and never changes, even when your Cloudflare quick tunnel generates a new URL. (Deprecated `GOOGLE_REDIRECT_URI` is ignored and should be deleted).

---

### 4. Configure Your Local `.env` File
Create or update `.env` in your project root:
```env
PORT=5173
HOST=0.0.0.0
NODE_ENV=production
ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
SIGNING_SECRET=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210
GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret
APP_BASE_URL=https://clapclip-lordwillprovide.vercel.app
FRONTEND_URL=https://clapclip-lordwillprovide.vercel.app
ALLOWED_ORIGINS=https://clapclip-lordwillprovide.vercel.app
```

---

### 5. Daily Routine: Run `npm run go-live`
Whenever you want ClapClip to be live for yourself or others, run one single command:
```powershell
npm run go-live
```

**What the automated script does:**
1. Starts `cloudflared tunnel --url http://localhost:5173` and captures the generated `https://*.trycloudflare.com` URL.
2. Updates the destination in `vercel.json` with the new tunnel URL.
3. Automatically runs `git commit -m "chore: update tunnel URL"` and `git push` so Vercel redeploys automatically.
4. Boots the production backend with `PUBLIC_BACKEND_URL` pointing to the tunnel.
5. Prints clear status links and instructions:
   ```text
   ======================================================================
   🎉 CLAPCLIP STUDIO IS GOING LIVE!
   ======================================================================
   📡 Cloudflare Tunnel URL: https://rapid-words-example.trycloudflare.com
   🌐 Vercel Frontend URL:   https://clapclip-lordwillprovide.vercel.app
   ⚡ Deployment Status:     Live in about 1 minute after the Vercel deploy finishes.
   💻 Host PC Power Note:    Keep this PC awake while running (prevent Windows sleep).
   🛑 Stop Service:          Press Ctrl+C to stop both the tunnel and server cleanly.
   ======================================================================
   ```
6. **Graceful Shutdown**: When you are finished, press `Ctrl+C` to stop both the tunnel and the backend server cleanly.

> [!IMPORTANT]
> **Keep Your PC Awake**:
> While the server is live, your Windows PC must not enter Sleep mode:
> - Open Windows **Settings** → **System** → **Power & battery** → **Screen and sleep**.
> - Set **When plugged in, put my device to sleep after** to **Never**.
> - Or run PowerShell: `powercfg /change standby-timeout-ac 0`

---

## 🏛️ Method 2: Alternative Cloud Container (Railway / Docker)

If you prefer 24/7 cloud hosting without running your PC:

### Step 1: Attach Persistent Storage Volume & Permissions
ClapClip stores its SQLite database and temporary rendering jobs inside `DATA_DIR` (`/app/data`).

1. In Railway service view, click **+ Add Volume** (or go to Service Settings → Volumes).
2. Set Mount Path to `/app/data`.
3. If Railway volume mounts as root, set the environment variable:
   ```text
   RAILWAY_RUN_UID=0
   ```

### Step 2: Configure Environment Variables
| Variable | Value | Description |
|---|---|---|
| `NODE_ENV` | `production` | Production mode. |
| `PORT` | `5173` | Internal listening port. |
| `DATA_DIR` | `/app/data` | Persistent volume mount. |
| `RAILWAY_RUN_UID` | `0` | Volume root ownership bypass. |
| `ENCRYPTION_KEY` | *(32+ char hex key)* | Secret key for token encryption. |
| `SIGNING_SECRET` | *(32+ char hex key)* | Secret key for HMAC download links. |
| `GOOGLE_CLIENT_ID` | `xxx.apps.googleusercontent.com` | Google Cloud OAuth Client ID. |
| `GOOGLE_CLIENT_SECRET` | `GOCSPX-xxx` | Google Cloud OAuth Client Secret. |
| `APP_BASE_URL` | `https://clapclip-lordwillprovide.vercel.app` | Base URL of frontend used to derive `${APP_BASE_URL}/api/callback`. |
| `FRONTEND_URL` | `https://clapclip-lordwillprovide.vercel.app` | Your Vercel frontend URL. |
| `ALLOWED_ORIGINS` | `https://clapclip-lordwillprovide.vercel.app` | CORS allowed origin. |

---

## 🛠️ Verification & Troubleshooting Checklist

1. **"Server is offline, please try again later" Banner**:
   If the frontend shows the red server offline banner, it means `/api/health` failed to respond:
   - If using Method 1 (PC + Tunnel): Verify that `npm run go-live` is currently running in your terminal.
   - Wait ~60 seconds after running `go-live` for Vercel to finish redeploying the updated `vercel.json`.
   - Click the **Retry** button on the banner once the deploy finishes.
2. **Tunnel URLs and Polling**:
   Cloudflare Quick Tunnels use standard HTTP long-polling every 1.5 seconds. No Server-Sent Events (SSE) or WebSockets are required.
3. **Large Clip Download Fails / CORS on iOS**:
   The iOS "Save to Photos" flow downloads the clip file directly from the tunnel/backend (`fetch(signedUrl) → blob → navigator.share`). Verify `ALLOWED_ORIGINS` includes your exact Vercel frontend URL so cross-origin response headers (`Content-Disposition, Content-Length`) are accessible.
4. **OAuth Error: `redirect_uri_mismatch`**:
   Ensure `https://clapclip-lordwillprovide.vercel.app/api/callback` is registered under **Authorized redirect URIs** in Google Cloud Console. Note: ClapClip also supports `/api/auth/callback` as an alias for backward compatibility.
5. **Very Long Clips & Vercel Limits**:
   ClapClip has **no clip duration limit** and streams finished MP4 files directly from the backend via signed URLs (`/api/clips/:jobId/file`), bypassing Vercel completely. Note that `vercel.json` uses `/api/:path*` rewrites to your standalone backend rather than Vercel Serverless Functions — if you ever convert routes into Vercel Serverless Functions, Vercel's function execution time (`maxDuration`, 60s Hobby / 300s Pro) and response payload size limits can still cut off very long clips. Both the **Docker/Railway** deployment and the **PC + Cloudflare Tunnel** deployment have no such limit.

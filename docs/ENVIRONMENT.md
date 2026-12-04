# ClapClip Environment Configuration Guide

This document describes how to configure environment variables safely for the **ClapClip (YouTube Clipper)** application in development, testing, and production environments.

---

## 1. Quick Start

1. Copy `.env.example` to create your local `.env`:
   ```bash
   # Windows PowerShell
   Copy-Item .env.example .env

   # Bash / macOS / Linux
   cp .env.example .env
   ```
2. Populate the required credentials in `.env`.
3. Start the application:
   ```bash
   npm run dev
   ```

---

## 2. Environment Variables Reference

| Variable | Requirement | Type | Description |
| :--- | :---: | :---: | :--- |
| `ENCRYPTION_KEY` | **MANDATORY** (All modes) | String (32+ chars) | Hex-encoded key for AES-256-GCM token encryption in SQLite (`clipper.db`). |
| `GOOGLE_CLIENT_ID` | **REQUIRED** in Prod<br>Optional in Dev | String | Google OAuth 2.0 Web Application Client ID from Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | **REQUIRED** in Prod<br>Optional in Dev | String | Google OAuth 2.0 Web Application Client Secret. |
| `API_SECRET` | Optional | String | Bearer authorization token secret for automated script access (`Authorization: Bearer <token>`). |
| `DATABASE_PATH` | Optional | File path | Path to SQLite database file. Defaults to `./clipper.db`. Test suite automatically routes to `temp/test_clipper.db`. |
| `YTDLP_COOKIES` | Optional | File path | Path to Netscape-formatted `cookies.txt` for authenticated yt-dlp downloading. |
| `YTDLP_COOKIES_CONTENT` | Optional | Text | Inlined string contents of Netscape cookies file for Docker / cloud deployments. |
| `PORT` | Optional | Integer | HTTP listening port for server (default: `5173`). |
| `NODE_ENV` | Optional | String | Runtime mode: `development`, `test`, or `production` (default: `development`). |

---

## 3. How to Generate Required Secrets

### Generating `ENCRYPTION_KEY` (AES-256)
Run in terminal:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Copy the 64-character hex string and paste into `ENCRYPTION_KEY=...` in your `.env`.

---

## 4. Google Cloud Console Setup

1. Open [Google Cloud Console Credentials](https://console.cloud.google.com/apis/credentials).
2. Create **OAuth 2.0 Client IDs** with Application type **Web application**.
3. Configure **Authorized redirect URIs**:
   - Local development: `http://localhost:5173/api/callback`
   - Production: `https://clapclip-lordwillprovide.vercel.app/api/callback`
4. Enable the **YouTube Data API v3** under Enabled APIs & Services.
5. In OAuth Consent Screen, verify the required scopes are configured:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/youtube`
6. Copy the Client ID and Client Secret into `.env`.

---

## 5. Security Invariants & Rules

1. **Never commit `.env` or `cookies.txt`**: Both patterns are strictly excluded in `.gitignore`.
2. **Never expose secrets in frontend client code**: All OAuth token exchanges, refresh cycles, and SQLite queries execute strictly server-side.
3. **Automated validation on startup**: The application validates `ENCRYPTION_KEY` and production requirements via `src/config.js` upon server initialization.
4. **Test database isolation**: `npm test` automatically routes to `temp/test_clipper.db` via `DATABASE_PATH` and cleans up immediately upon test completion.

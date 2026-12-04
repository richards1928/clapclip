import fs from 'fs';
import * as db from '../../src/db.js';
import { logAuditEvent } from '../utils/logger.js';
import { AppError } from '../utils/errors.js';

/**
 * Parses YouTube Data API errors into structured, user-friendly AppError instances
 */
export function parseYouTubeApiError(status, errText) {
  const lower = (errText || '').toLowerCase();

  if (
    lower.includes('longer than 15 minutes') ||
    lower.includes('15 minutes') ||
    lower.includes('videotoolong') ||
    lower.includes('videolength') ||
    lower.includes('too long') ||
    lower.includes('rejectionreason": "length"') ||
    lower.includes('rejectionreason":"length"') ||
    (lower.includes('length') && (lower.includes('verify') || lower.includes('verified') || lower.includes('rejected') || lower.includes('limit'))) ||
    lower.includes('youtube.com/verify')
  ) {
    return new AppError(
      'YOUTUBE_UNVERIFIED_LENGTH_LIMIT',
      403,
      'Your YouTube channel must be verified to upload videos longer than 15 minutes — verify at youtube.com/verify.',
      errText
    );
  }

  if (lower.includes('quotaexceeded') || lower.includes('quota') || status === 429) {
    return new AppError(
      'YOUTUBE_QUOTA_EXCEEDED',
      403,
      'YouTube API daily upload quota exceeded. YouTube restricts uploads per day on developer API keys. Please try again tomorrow.',
      errText
    );
  }

  if (lower.includes('insufficientpermissions') || lower.includes('insufficientscope') || lower.includes('access_denied')) {
    return new AppError(
      'YOUTUBE_MISSING_SCOPES',
      403,
      'Channel authorization is missing required YouTube upload permissions. Please reconnect your channel.',
      errText
    );
  }

  if (lower.includes('playlistnotfound')) {
    return new AppError(
      'PLAYLIST_NOT_FOUND',
      404,
      'The selected playlist was not found on your YouTube channel.',
      errText
    );
  }

  if (lower.includes('playlistitems') && (status === 403 || lower.includes('forbidden'))) {
    return new AppError(
      'PLAYLIST_FORBIDDEN',
      403,
      'You do not have permission to add videos to this playlist.',
      errText
    );
  }

  if (status === 401 || lower.includes('invalid_token') || lower.includes('token_expired') || lower.includes('invalid_grant')) {
    return new AppError(
      'CHANNEL_RECONNECT_REQUIRED',
      401,
      'YouTube channel authorization expired or was revoked. Please reconnect your YouTube channel.',
      errText
    );
  }

  // Extract clean plain-English error message from Google API response if available
  let friendlyMsg = 'YouTube encountered an unexpected error while processing your request. Please try again.';
  try {
    const parsed = JSON.parse(errText);
    if (parsed.error && parsed.error.message) {
      friendlyMsg = parsed.error.message;
    }
  } catch (e) {
    if (errText && errText.length < 120 && !errText.includes('{')) {
      friendlyMsg = errText;
    }
  }

  return new AppError(
    'YOUTUBE_API_ERROR',
    status >= 400 && status < 500 ? status : 500,
    friendlyMsg,
    errText
  );
}

/**
 * Validates or refreshes the Google OAuth2 access token for a channel.
 * Scoped by ownerId for tenant isolation.
 */
export async function getValidAccessTokenForChannel(channelId, ownerId) {
  const creds = await db.getChannelCredentials(channelId, ownerId);
  if (!creds) {
    throw new AppError(
      'CHANNEL_NOT_FOUND',
      404,
      `Channel credentials not found. Please reconnect your YouTube channel.`
    );
  }

  const { access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt, client_id: clientId, client_secret: clientSecret } = creds;

  // If token is still valid (not expiring in next 2 minutes), return it
  if (expiresAt && Date.now() < (expiresAt - 120000)) {
    return accessToken;
  }

  console.log(`[YouTubeService] Access token for channel ${channelId} (owner: ${ownerId}) expired or expiring soon, refreshing...`);

  try {
    const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
      })
    });

    if (!refreshRes.ok) {
      const errorText = await refreshRes.text();
      await db.setChannelStatus(channelId, ownerId, 'reconnect_required');
      throw parseYouTubeApiError(refreshRes.status, errorText);
    }

    const data = await refreshRes.json();
    const newAccessToken = data.access_token;
    const newExpiresAt = Date.now() + (data.expires_in * 1000);

    await db.updateChannelTokens(channelId, ownerId, newAccessToken, newExpiresAt);
    return newAccessToken;

  } catch (err) {
    if (err instanceof AppError) throw err;
    await db.setChannelStatus(channelId, ownerId, 'reconnect_required');
    throw new AppError(
      'CHANNEL_RECONNECT_REQUIRED',
      401,
      `Your YouTube channel authorization expired or was revoked. Please reconnect your YouTube channel.`,
      err.stack
    );
  }
}

/**
 * Synchronizes channel playlists with the YouTube Data API and caches in SQLite.
 * Handles pagination with nextPageToken to retrieve all playlists (maxResults=50).
 * Scoped by ownerId for caller's channel.
 */
export async function syncChannelPlaylists(channelId, ownerId) {
  const accessToken = await getValidAccessTokenForChannel(channelId, ownerId);

  const allPlaylists = [];
  let pageToken = '';
  let pagesFetched = 0;
  const maxPages = 10; // Up to 500 playlists supported

  do {
    const url = new URL('https://www.googleapis.com/youtube/v3/playlists');
    url.searchParams.set('part', 'snippet,status');
    url.searchParams.set('mine', 'true');
    url.searchParams.set('maxResults', '50');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const playlistsRes = await fetch(url.toString(), {
      headers: { 'Authorization': `Bearer ${accessToken}` }
    });

    if (!playlistsRes.ok) {
      const errText = await playlistsRes.text();
      throw parseYouTubeApiError(playlistsRes.status, errText);
    }

    const playlistData = await playlistsRes.json();
    const items = playlistData.items || [];
    for (const p of items) {
      allPlaylists.push({
        id: p.id,
        title: p.snippet?.title || 'Untitled Playlist',
        privacy: p.status?.privacyStatus || 'public'
      });
    }

    pageToken = playlistData.nextPageToken || '';
    pagesFetched++;
  } while (pageToken && pagesFetched < maxPages);

  await db.savePlaylists(channelId, ownerId, allPlaylists);
  return allPlaylists;
}

/**
 * Creates a new playlist on YouTube and caches it in SQLite.
 */
export async function createPlaylist(channelId, ownerId, title, privacyStatus = 'unlisted') {
  if (!title || !title.trim()) {
    throw new AppError('INVALID_PLAYLIST_TITLE', 400, 'Please enter a name for the new playlist.');
  }
  const cleanTitle = title.trim();
  const validPrivacy = ['public', 'unlisted', 'private'].includes(privacyStatus) ? privacyStatus : 'unlisted';
  const accessToken = await getValidAccessTokenForChannel(channelId, ownerId);

  const res = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      snippet: {
        title: cleanTitle,
        description: 'Created with ClapClip'
      },
      status: {
        privacyStatus: validPrivacy
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw parseYouTubeApiError(res.status, errText);
  }

  const data = await res.json();
  const newPlaylist = {
    id: data.id,
    title: data.snippet?.title || cleanTitle,
    privacy: data.status?.privacyStatus || validPrivacy
  };

  const existingPlaylists = await db.getCachedPlaylists(channelId, ownerId);
  await db.savePlaylists(channelId, ownerId, [newPlaylist, ...existingPlaylists]);

  logAuditEvent('playlist_created', { channelId, ownerId, playlistId: newPlaylist.id, title: cleanTitle });
  return newPlaylist;
}

/**
 * Constructs and validates YouTube video upload metadata.
 * Ensures privacyStatus defaults strictly to 'private' for upload safety.
 */
export function buildUploadMetadata(title, description, privacyStatus = 'private') {
  const allowedStatuses = ['private', 'unlisted', 'public'];
  const finalPrivacy = allowedStatuses.includes(privacyStatus) ? privacyStatus : 'private';

  return {
    snippet: {
      title: title || 'Clipped Video',
      description: description || 'Clipped using ClapClip App',
      categoryId: '22'
    },
    status: {
      privacyStatus: finalPrivacy,
      selfDeclaredMadeForKids: false
    }
  };
}

/**
 * Uploads an MP4 clip to YouTube using Google's official Resumable Upload protocol.
 * Privacy status strictly defaults to 'private'. Supports progress reporting.
 */
export async function uploadClipToYouTube(accessToken, outputPath, title, description, privacyStatus = 'private', onProgress = null) {
  if (!fs.existsSync(outputPath)) {
    throw new Error(`Upload file does not exist at path: ${outputPath}`);
  }

  const stat = fs.statSync(outputPath);
  const fileSize = stat.size;
  const metadata = buildUploadMetadata(title, description, privacyStatus);

  console.log(`[YouTubeService] Initializing resumable upload: file=${outputPath}, size=${Math.round(fileSize / 1024)}KB, privacy=${metadata.status.privacyStatus}`);

  // Step 1: Initialize Resumable Upload Session
  const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(fileSize)
    },
    body: JSON.stringify(metadata)
  });

  if (!initRes.ok) {
    const errText = await initRes.text();
    console.error(`[YouTubeService] Upload session init failed (${initRes.status}):`, errText);
    throw parseYouTubeApiError(initRes.status, errText);
  }

  const uploadLocationUrl = initRes.headers.get('location');
  if (!uploadLocationUrl) {
    throw new Error('YouTube did not return a valid resumable upload location header.');
  }

  console.log(`[YouTubeService] Resumable upload session created. Streaming 5MB chunks from disk...`);

  // Step 2: Stream from disk in 5MB chunks (20 * 256KB) so arbitrarily large videos use constant memory
  const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB chunk size (multiple of 256KB)
  let startByte = 0;
  let uploadResult = null;
  const fileHandle = await fs.promises.open(outputPath, 'r');

  try {
    const readBuf = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(1, fileSize)));

    while (startByte < fileSize) {
      const endByte = Math.min(startByte + CHUNK_SIZE - 1, fileSize - 1);
      const expectedBytes = (endByte - startByte) + 1;
      const { bytesRead } = await fileHandle.read(readBuf, 0, expectedBytes, startByte);
      if (bytesRead <= 0) {
        throw new Error(`Unexpected EOF while reading upload chunk at byte ${startByte}/${fileSize}.`);
      }
      const chunkBuffer = readBuf.subarray(0, bytesRead);
      const actualEndByte = startByte + bytesRead - 1;

      console.log(`[YouTubeService] Uploading bytes ${startByte}-${actualEndByte}/${fileSize} (${Math.round((actualEndByte + 1) / fileSize * 100)}%)...`);

      let chunkAttempt = 0;
      let chunkSuccess = false;

      while (chunkAttempt < 3 && !chunkSuccess) {
        chunkAttempt++;
        try {
          const chunkRes = await fetch(uploadLocationUrl, {
            method: 'PUT',
            headers: {
              'Content-Type': 'video/mp4',
              'Content-Length': String(bytesRead),
              'Content-Range': `bytes ${startByte}-${actualEndByte}/${fileSize}`
            },
            body: chunkBuffer
          });

          if (chunkRes.status === 308) {
            // Resume Incomplete - Chunk accepted successfully
            chunkSuccess = true;
            if (onProgress) {
              onProgress(Math.round(((actualEndByte + 1) / fileSize) * 100));
            }
            startByte = actualEndByte + 1;
          } else if (chunkRes.status === 200 || chunkRes.status === 201) {
            // Upload complete!
            chunkSuccess = true;
            uploadResult = await chunkRes.json();
            startByte = fileSize;
            if (onProgress) onProgress(100);
          } else {
            const errText = await chunkRes.text();
            console.error(`[YouTubeService] Chunk upload failed (HTTP ${chunkRes.status}):`, errText);
            throw parseYouTubeApiError(chunkRes.status, errText);
          }
        } catch (chunkErr) {
          if (chunkAttempt >= 3 || (chunkErr instanceof AppError && chunkErr.statusCode === 403)) {
            throw chunkErr;
          }
          console.warn(`[YouTubeService] Network hiccup on chunk ${startByte}-${actualEndByte}, retrying in 2s...`);
          await new Promise(r => setTimeout(r, 2000));
        }
      }
    }
  } finally {
    await fileHandle.close();
  }

  if (uploadResult?.status?.uploadStatus === 'rejected' && uploadResult?.status?.rejectionReason === 'length') {
    throw new AppError(
      'YOUTUBE_UNVERIFIED_LENGTH_LIMIT',
      403,
      'Your YouTube channel must be verified to upload videos longer than 15 minutes — verify at youtube.com/verify.',
      JSON.stringify(uploadResult.status)
    );
  }

  if (!uploadResult || !uploadResult.id) {
    throw new Error('Resumable upload completed but no video ID was returned.');
  }

  console.log(`[YouTubeService] Upload SUCCESS! YouTube Video ID: ${uploadResult.id}`);
  return uploadResult.id;
}

/**
 * Assigns an uploaded video to a specific playlist.
 */
export async function assignVideoToPlaylist(accessToken, videoId, playlistId) {
  if (!playlistId || playlistId === 'none') return true;

  console.log(`[YouTubeService] Assigning video ${videoId} to playlist ${playlistId}`);

  try {
    const playlistItemRes = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        snippet: {
          playlistId: playlistId,
          resourceId: {
            kind: 'youtube#video',
            videoId: videoId
          }
        }
      })
    });

    if (!playlistItemRes.ok) {
      const errText = await playlistItemRes.text();
      console.error(`[YouTubeService] Playlist assignment failed: ${errText}`);
      logAuditEvent('playlist_assignment', { status: 'failed', videoId, playlistId, error: errText });
      throw parseYouTubeApiError(playlistItemRes.status, errText);
    }

    console.log(`[YouTubeService] Added video to playlist successfully.`);
    logAuditEvent('playlist_assignment', { status: 'success', videoId, playlistId });
    return true;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('PLAYLIST_ASSIGNMENT_FAILED', 500, `Could not assign video to playlist: ${err.message}`);
  }
}

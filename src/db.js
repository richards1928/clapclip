import sqlite3 from 'sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

function getEncryptionKey() {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('FATAL: ENCRYPTION_KEY is missing from environment variables.');
  }
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptToken(text) {
  if (!text) return null;
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${encrypted}:${authTag}`;
}

export function decryptToken(encryptedText) {
  if (!encryptedText) return null;
  const parts = encryptedText.split(':');
  if (parts.length !== 3) {
    return encryptedText;
  }
  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[0], 'hex');
    const encrypted = parts[1];
    const authTag = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (e) {
    console.error('[ClapClip Security] Failed to decrypt token:', e);
    return encryptedText;
  }
}

function isEncrypted(token) {
  return token && token.split(':').length === 3;
}


const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the persistent data directory (DATA_DIR env, default ./data)
 */
export function getDataDir() {
  const dir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(__dirname, '../data');
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) { /* ignore */ }
  }
  return dir;
}

/**
 * Resolves the active database file path.
 * Supports DATABASE_PATH environment variable for testing isolation.
 * Defaults to DATA_DIR/clipper.db (or ./clipper.db fallback if present).
 */
export function getDatabasePath() {
  if (process.env.DATABASE_PATH) {
    return path.resolve(process.env.DATABASE_PATH);
  }
  // If legacy root clipper.db exists and data/clipper.db doesn't, migrate/fallback gracefully
  const dataDb = path.join(getDataDir(), 'clipper.db');
  const rootDb = path.resolve(__dirname, '../clipper.db');
  if (!fs.existsSync(dataDb) && fs.existsSync(rootDb)) {
    return rootDb;
  }
  return dataDb;
}

let db = null;

/**
 * Open SQLite database and enable foreign keys.
 */
export function openDb() {
  return new Promise((resolve, reject) => {
    if (db) return resolve(db);
    const activeDbPath = getDatabasePath();
    db = new sqlite3.Database(activeDbPath, (err) => {
      if (err) return reject(err);
      db.run("PRAGMA foreign_keys = ON;", (err) => {
        if (err) return reject(err);
        resolve(db);
      });
    });
  });
}

/**
 * Close the SQLite database connection and reset the internal handle.
 * Essential for test isolation and clean shutdowns.
 */
export function closeDb() {
  return new Promise((resolve, reject) => {
    if (!db) return resolve();
    db.close((err) => {
      db = null;
      if (err) return reject(err);
      resolve();
    });
  });
}

/**
 * Promise wrapper to execute SQL statement (INSERT, UPDATE, DELETE).
 */
export function runQuery(sql, params = []) {
  return new Promise(async (resolve, reject) => {
    try {
      const database = await openDb();
      database.run(sql, params, function (err) {
        if (err) {
          console.error('[ClapClip SQLite runQuery Failure]', { sql, params, error: err.stack || err.message });
          return reject(err);
        }
        resolve(this); // returns 'lastID' and 'changes' properties
      });
    } catch (e) {
      console.error('[ClapClip SQLite runQuery Exception]', { sql, params, error: e.stack || e.message });
      reject(e);
    }
  });
}

/**
 * Promise wrapper to retrieve all matching rows for SQL query.
 */
export function allQuery(sql, params = []) {
  return new Promise(async (resolve, reject) => {
    try {
      const database = await openDb();
      database.all(sql, params, (err, rows) => {
        if (err) {
          console.error('[ClapClip SQLite allQuery Failure]', { sql, params, error: err.stack || err.message });
          return reject(err);
        }
        resolve(rows);
      });
    } catch (e) {
      console.error('[ClapClip SQLite allQuery Exception]', { sql, params, error: e.stack || e.message });
      reject(e);
    }
  });
}

/**
 * Promise wrapper to retrieve single row for SQL query.
 */
export function getQuery(sql, params = []) {
  return new Promise(async (resolve, reject) => {
    try {
      const database = await openDb();
      database.get(sql, params, (err, row) => {
        if (err) {
          console.error('[ClapClip SQLite getQuery Failure]', { sql, params, error: err.stack || err.message });
          return reject(err);
        }
        resolve(row);
      });
    } catch (e) {
      console.error('[ClapClip SQLite getQuery Exception]', { sql, params, error: e.stack || e.message });
      reject(e);
    }
  });
}

/**
 * Creates channels, playlists, and uploads tables and runs migrations.
 */
export async function initDatabase() {
  // 1. Check if channels table exists and migrate to compound primary key (channel_id, owner_id) if needed
  try {
    const channelCols = await allQuery("PRAGMA table_info(channels)");
    const hasOwnerCol = channelCols.some(c => c.name === 'owner_id');
    const isCompoundPk = channelCols.filter(c => c.pk > 0).length >= 2;

    if (channelCols.length > 0 && (!hasOwnerCol || !isCompoundPk)) {
      console.log('[ClapClip SQLite Migration] Migrating channels table to include owner_id compound primary key...');
      await runQuery(`
        CREATE TABLE channels_v2 (
          channel_id TEXT,
          owner_id TEXT,
          channel_name TEXT,
          channel_avatar TEXT,
          client_id TEXT,
          client_secret TEXT,
          access_token TEXT,
          refresh_token TEXT,
          expires_at INTEGER,
          status TEXT DEFAULT 'connected',
          created_at INTEGER,
          PRIMARY KEY (channel_id, owner_id)
        )
      `);
      if (hasOwnerCol) {
        await runQuery(`
          INSERT OR IGNORE INTO channels_v2 (channel_id, owner_id, channel_name, channel_avatar, client_id, client_secret, access_token, refresh_token, expires_at, status, created_at)
          SELECT channel_id, owner_id, channel_name, channel_avatar, client_id, client_secret, access_token, refresh_token, expires_at, status, created_at FROM channels
        `);
      } else {
        await runQuery(`
          INSERT OR IGNORE INTO channels_v2 (channel_id, owner_id, channel_name, channel_avatar, client_id, client_secret, access_token, refresh_token, expires_at, status, created_at)
          SELECT channel_id, NULL, channel_name, channel_avatar, client_id, client_secret, access_token, refresh_token, expires_at, status, created_at FROM channels
        `);
      }
      await runQuery("DROP TABLE channels;");
      await runQuery("ALTER TABLE channels_v2 RENAME TO channels;");
    }
  } catch (err) {
    console.error('[ClapClip SQLite Migration Error] channels migration:', err);
  }

  // 2. Check if playlists table exists and migrate to compound primary key (playlist_id, owner_id) if needed
  try {
    const playlistCols = await allQuery("PRAGMA table_info(playlists)");
    const hasPlaylistOwner = playlistCols.some(c => c.name === 'owner_id');
    const isPlaylistCompoundPk = playlistCols.filter(c => c.pk > 0).length >= 2;

    if (playlistCols.length > 0 && (!hasPlaylistOwner || !isPlaylistCompoundPk)) {
      console.log('[ClapClip SQLite Migration] Migrating playlists table to include owner_id compound primary key...');
      await runQuery(`
        CREATE TABLE playlists_v2 (
          playlist_id TEXT,
          channel_id TEXT,
          owner_id TEXT,
          title TEXT,
          synced_at INTEGER,
          PRIMARY KEY (playlist_id, owner_id)
        )
      `);
      if (hasPlaylistOwner) {
        await runQuery(`
          INSERT OR IGNORE INTO playlists_v2 (playlist_id, channel_id, owner_id, title, synced_at)
          SELECT playlist_id, channel_id, owner_id, title, synced_at FROM playlists
        `);
      } else {
        await runQuery(`
          INSERT OR IGNORE INTO playlists_v2 (playlist_id, channel_id, owner_id, title, synced_at)
          SELECT playlist_id, channel_id, NULL, title, synced_at FROM playlists
        `);
      }
      await runQuery("DROP TABLE playlists;");
      await runQuery("ALTER TABLE playlists_v2 RENAME TO playlists;");
    }
  } catch (err) {
    console.error('[ClapClip SQLite Migration Error] playlists migration:', err);
  }

  // 3. Check if uploads table exists and add owner_id if missing
  try {
    const uploadCols = await allQuery("PRAGMA table_info(uploads)");
    if (uploadCols.length > 0 && !uploadCols.some(c => c.name === 'owner_id')) {
      console.log('[ClapClip SQLite Migration] Adding owner_id column to uploads table...');
      await runQuery("ALTER TABLE uploads ADD COLUMN owner_id TEXT;");
    }
  } catch (err) {
    console.error('[ClapClip SQLite Migration Error] uploads migration:', err);
  }

  // Standard table definitions for fresh databases
  await runQuery(`
    CREATE TABLE IF NOT EXISTS channels (
      channel_id TEXT,
      owner_id TEXT,
      channel_name TEXT,
      channel_avatar TEXT,
      client_id TEXT,
      client_secret TEXT,
      access_token TEXT,
      refresh_token TEXT,
      expires_at INTEGER,
      status TEXT DEFAULT 'connected',
      created_at INTEGER,
      PRIMARY KEY (channel_id, owner_id)
    )
  `);

  await runQuery(`
    CREATE TABLE IF NOT EXISTS playlists (
      playlist_id TEXT,
      channel_id TEXT,
      owner_id TEXT,
      title TEXT,
      synced_at INTEGER,
      PRIMARY KEY (playlist_id, owner_id)
    )
  `);

  await runQuery(`
    CREATE TABLE IF NOT EXISTS uploads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      video_id TEXT,
      title TEXT,
      start_time REAL,
      end_time REAL,
      playlist_id TEXT,
      channel_id TEXT,
      owner_id TEXT,
      status TEXT DEFAULT 'pending',
      error_message TEXT,
      youtube_video_id TEXT,
      created_at INTEGER
    )
  `);

  // Create indexes on owner_id for high-performance per-visitor filtering
  await runQuery("CREATE INDEX IF NOT EXISTS idx_channels_owner ON channels(owner_id);");
  await runQuery("CREATE INDEX IF NOT EXISTS idx_playlists_owner ON playlists(owner_id);");
  await runQuery("CREATE INDEX IF NOT EXISTS idx_uploads_owner ON uploads(owner_id);");
}

/**
 * Save a newly authorized channel credentials or update an existing record.
 * Scoped by ownerId to guarantee multi-tenant tenant isolation.
 */
export async function saveChannel(channel) {
  const { channelId, ownerId = null, channelName, channelAvatar, clientId, clientSecret, accessToken, refreshToken, expiresAt } = channel;
  const now = Date.now();
  
  const existing = ownerId 
    ? await getQuery("SELECT * FROM channels WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId])
    : await getQuery("SELECT * FROM channels WHERE channel_id = ? AND owner_id IS NULL", [channelId]);
  
  let finalRefreshToken = refreshToken;
  if (refreshToken && !isEncrypted(refreshToken)) {
    finalRefreshToken = encryptToken(refreshToken);
  } else if (!refreshToken && existing) {
    finalRefreshToken = existing.refresh_token;
  }

  if (existing) {
    await runQuery(`
      UPDATE channels 
      SET channel_name = ?, channel_avatar = ?, client_id = ?, client_secret = ?, access_token = ?, refresh_token = ?, expires_at = ?, status = 'connected'
      WHERE channel_id = ? AND ((owner_id = ?) OR (owner_id IS NULL AND ? IS NULL))
    `, [channelName, channelAvatar, clientId, clientSecret, accessToken, finalRefreshToken, expiresAt, channelId, ownerId, ownerId]);
  } else {
    await runQuery(`
      INSERT INTO channels (channel_id, owner_id, channel_name, channel_avatar, client_id, client_secret, access_token, refresh_token, expires_at, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?)
    `, [channelId, ownerId, channelName, channelAvatar, clientId, clientSecret, accessToken, finalRefreshToken, expiresAt, now]);
  }
}

/**
 * Retrieve public metadata of channels owned by the requesting visitor.
 * Rows with no owner_id are never returned to any visitor.
 */
export async function getChannels(ownerId) {
  if (!ownerId) return [];
  return allQuery(`
    SELECT channel_id as channelId, channel_name as channelName, channel_avatar as channelAvatar, expires_at as expiresAt, status 
    FROM channels
    WHERE owner_id = ?
    ORDER BY created_at DESC
  `, [ownerId]);
}

/**
 * Retrieve full credentials for a specific channel owned by the caller.
 */
export async function getChannelCredentials(channelId, ownerId) {
  if (!ownerId) return null;
  const creds = await getQuery("SELECT * FROM channels WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
  if (!creds) return null;
  if (creds && creds.refresh_token) {
    creds.refresh_token = decryptToken(creds.refresh_token);
  }
  return creds;
}

/**
 * Update active access tokens for a specific owner's channel.
 */
export async function updateChannelTokens(channelId, ownerId, accessToken, expiresAt) {
  if (!ownerId) return;
  await runQuery(`
    UPDATE channels 
    SET access_token = ?, expires_at = ?, status = 'connected'
    WHERE channel_id = ? AND owner_id = ?
  `, [accessToken, expiresAt, channelId, ownerId]);
}

/**
 * Set channel authorization status.
 */
export async function setChannelStatus(channelId, ownerId, status) {
  if (!ownerId) return;
  await runQuery(`
    UPDATE channels 
    SET status = ?
    WHERE channel_id = ? AND owner_id = ?
  `, [status, channelId, ownerId]);
}

/**
 * Dissociate and delete channel credentials owned by the requesting caller.
 */
export async function deleteChannel(channelId, ownerId) {
  if (!ownerId) return;
  await runQuery("DELETE FROM playlists WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
  await runQuery("DELETE FROM uploads WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
  await runQuery("DELETE FROM channels WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
}

/**
 * Retrieve cached playlists for a specific channel owned by caller.
 */
export async function getCachedPlaylists(channelId, ownerId) {
  if (!ownerId) return [];
  return allQuery("SELECT playlist_id as id, title FROM playlists WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
}

/**
 * Cache playlists locally in the database for caller's channel.
 */
export async function savePlaylists(channelId, ownerId, playlists) {
  if (!ownerId) return;
  await runQuery("DELETE FROM playlists WHERE channel_id = ? AND owner_id = ?", [channelId, ownerId]);
  
  const now = Date.now();
  for (const playlist of playlists) {
    await runQuery(`
      INSERT OR REPLACE INTO playlists (playlist_id, channel_id, owner_id, title, synced_at)
      VALUES (?, ?, ?, ?, ?)
    `, [playlist.id, channelId, ownerId, playlist.title, now]);
  }
}

/**
 * Create a new pending upload log metrics record bound to the visitor's ownerId.
 */
export async function createUploadLog(videoData) {
  const { videoId, title, startTime, endTime, playlistId, channelId, ownerId = null } = videoData;
  const now = Date.now();
  const result = await runQuery(`
    INSERT INTO uploads (video_id, title, start_time, end_time, playlist_id, channel_id, owner_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `, [videoId, title, startTime, endTime, playlistId, channelId, ownerId, now]);
  return result.lastID;
}

/**
 * Update upload log details and completion statuses.
 */
export async function updateUploadLog(id, status, details = {}) {
  const { errorMessage, youtubeVideoId } = details;
  if (status === 'completed') {
    await runQuery(`
      UPDATE uploads 
      SET status = ?, youtube_video_id = ?
      WHERE id = ?
    `, [status, youtubeVideoId, id]);
  } else if (status === 'failed') {
    await runQuery(`
      UPDATE uploads 
      SET status = ?, error_message = ?
      WHERE id = ?
    `, [status, errorMessage, id]);
  } else {
    await runQuery(`
      UPDATE uploads 
      SET status = ?
      WHERE id = ?
    `, [status, id]);
  }
}

/**
 * Retrieve full upload metrics log records scoped strictly to the requesting visitor.
 */
export async function getUploadLogs(ownerId) {
  if (!ownerId) return [];
  return allQuery(`
    SELECT u.id, u.video_id as videoId, u.title, u.start_time as startTime, u.end_time as endTime, 
           u.playlist_id as playlistId, u.channel_id as channelId, u.owner_id as ownerId, u.status, u.error_message as errorMessage, 
           u.youtube_video_id as youtubeVideoId, u.created_at as createdAt,
           c.channel_name as channelName, p.title as playlistTitle
    FROM uploads u
    LEFT JOIN channels c ON u.channel_id = c.channel_id AND u.owner_id = c.owner_id
    LEFT JOIN playlists p ON u.playlist_id = p.playlist_id AND u.owner_id = p.owner_id
    WHERE u.owner_id = ?
    ORDER BY u.created_at DESC
  `, [ownerId]);
}

/**
 * One-time admin claim tool to assign orphaned rows to a designated ownerId.
 */
export async function claimOrphanedRows(ownerId, token) {
  const adminToken = process.env.ADMIN_CLAIM_TOKEN;
  if (!adminToken || !token || token !== adminToken) {
    throw new Error('Unauthorized: Invalid or missing ADMIN_CLAIM_TOKEN');
  }
  if (!ownerId) {
    throw new Error('Missing target ownerId');
  }
  await runQuery("UPDATE channels SET owner_id = ? WHERE owner_id IS NULL OR owner_id = ''", [ownerId]);
  await runQuery("UPDATE playlists SET owner_id = ? WHERE owner_id IS NULL OR owner_id = ''", [ownerId]);
  await runQuery("UPDATE uploads SET owner_id = ? WHERE owner_id IS NULL OR owner_id = ''", [ownerId]);
  return { success: true };
}

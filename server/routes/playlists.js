import { Router } from 'express';
import * as db from '../../src/db.js';
import { requireAuth } from '../middleware/auth.js';
import { syncChannelPlaylists, createPlaylist } from '../services/youtube.js';

const router = Router();

// POST /api/playlists/create - Create a new playlist on YouTube for caller's channel
router.post('/create', requireAuth, async (req, res, next) => {
  try {
    const { channelId, title, privacyStatus } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }
    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Please enter a name for the new playlist.' });
    }

    const creds = await db.getChannelCredentials(channelId, req.ownerId);
    if (!creds) {
      return res.status(404).json({ error: 'Channel not found or does not belong to your session' });
    }

    const newPlaylist = await createPlaylist(channelId, req.ownerId, title, privacyStatus);
    res.json({ success: true, playlist: newPlaylist });
  } catch (err) {
    next(err);
  }
});

// POST /api/playlists/sync - Force sync channel playlists for caller's channel
router.post('/sync', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }

    const creds = await db.getChannelCredentials(channelId, req.ownerId);
    if (!creds) {
      return res.status(404).json({ error: 'Channel not found or does not belong to your session' });
    }

    const playlists = await syncChannelPlaylists(channelId, req.ownerId);
    res.json({ playlists });
  } catch (err) {
    next(err);
  }
});

// POST /api/playlists - Retrieve cached playlists or auto-sync if empty for caller's channel
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }

    const creds = await db.getChannelCredentials(channelId, req.ownerId);
    if (!creds) {
      return res.status(404).json({ error: 'Channel not found or does not belong to your session' });
    }

    let playlists = await db.getCachedPlaylists(channelId, req.ownerId);
    if (!playlists || playlists.length === 0) {
      playlists = await syncChannelPlaylists(channelId, req.ownerId);
    }
    res.json({ playlists });
  } catch (err) {
    next(err);
  }
});

export default router;

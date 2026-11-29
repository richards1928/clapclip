import { Router } from 'express';
import * as db from '../../src/db.js';
import { requireAuth } from '../middleware/auth.js';
import { syncChannelPlaylists } from '../services/youtube.js';

const router = Router();

// POST /api/playlists/sync - Force sync channel playlists
router.post('/sync', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }
    const playlists = await syncChannelPlaylists(channelId);
    res.json({ playlists });
  } catch (err) {
    next(err);
  }
});

// POST /api/playlists - Retrieve cached playlists or auto-sync if empty
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }

    let playlists = await db.getCachedPlaylists(channelId);
    if (!playlists || playlists.length === 0) {
      playlists = await syncChannelPlaylists(channelId);
    }
    res.json({ playlists });
  } catch (err) {
    next(err);
  }
});

export default router;

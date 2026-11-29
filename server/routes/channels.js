import { Router } from 'express';
import * as db from '../../src/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

// GET /api/channels - List authorized channels
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const channels = await db.getChannels();
    res.json(channels);
  } catch (err) {
    next(err);
  }
});

// POST /api/channels/delete - Disconnect and delete channel credentials
router.post('/delete', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }
    await db.deleteChannel(channelId);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

export default router;

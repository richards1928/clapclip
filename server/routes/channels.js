import { Router } from 'express';
import * as db from '../../src/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

// GET /api/channels - List authorized channels owned by requesting visitor
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const channels = await db.getChannels(req.ownerId);
    res.json(channels);
  } catch (err) {
    next(err);
  }
});

// POST /api/channels/delete - Disconnect and delete channel credentials owned by caller
router.post('/delete', requireAuth, async (req, res, next) => {
  try {
    const { channelId } = req.body;
    if (!channelId) {
      return res.status(400).json({ error: 'Missing channelId' });
    }

    const creds = await db.getChannelCredentials(channelId, req.ownerId);
    if (!creds) {
      return res.status(404).json({ error: 'Channel not found or does not belong to your session' });
    }

    await db.deleteChannel(channelId, req.ownerId);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/channels/claim - One-time migration endpoint to claim orphaned rows with ADMIN_CLAIM_TOKEN
router.post('/claim', requireAuth, async (req, res, next) => {
  try {
    const { claimToken } = req.body;
    await db.claimOrphanedRows(req.ownerId, claimToken);
    res.json({ success: true, message: 'Orphaned channels claimed successfully.' });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

export default router;

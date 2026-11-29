import { Router } from 'express';

const router = Router();

router.get('/', (req, res) => {
  const hasEnv = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  res.json({ hasEnvCredentials: hasEnv });
});

export default router;

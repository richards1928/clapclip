import { spawnSync } from 'child_process';
import { resolveYtdlpBinary } from '../server/services/ytdlp.js';

async function updateYtdlp() {
  try {
    const binPath = await resolveYtdlpBinary();
    console.log(`[update:ytdlp] Updating yt-dlp binary at: ${binPath}...`);
    const proc = spawnSync(binPath, ['-U'], { stdio: 'inherit' });
    if (proc.status === 0) {
      console.log('[update:ytdlp] yt-dlp updated successfully.');
    } else {
      console.warn(`[update:ytdlp] Warning: yt-dlp -U exited with code ${proc.status}.`);
    }
  } catch (err) {
    console.warn(`[update:ytdlp] Failed to update yt-dlp: ${err.message}`);
  }
}

updateYtdlp();

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = fs.existsSync(path.resolve(__dirname, '../index.html'))
  ? path.resolve(__dirname, '../index.html')
  : 'c:/mama 1st project/index.html';

const html = fs.readFileSync(htmlPath, 'utf8');

// Complete list of all 58 original DOM IDs from pre-redesign commit 5e9d88f
const ids = [
  'app',
  'logo-grad',
  'clipper-tab',
  'youtube-url-input',
  'load-video-btn',
  'url-error-msg',
  'player-loader',
  'player-placeholder',
  'yt-player-container',
  'video-info-bar',
  'current-video-title',
  'player-state-badge',
  'clipper-card',
  'clip-duration-display',
  'timeline-highlight-bar',
  'timeline-playhead-indicator',
  'start-range-input',
  'end-range-input',
  'video-start-time-label',
  'video-current-time-label',
  'video-end-time-label',
  'capture-start-btn',
  'start-time-seconds',
  'capture-end-btn',
  'end-time-seconds',
  'preview-clip-btn',
  'download-clip-btn',
  'loop-clip-toggle',
  'save-form-card',
  'save-clip-form',
  'clip-title-input',
  'clip-notes-input',
  'clip-tags-input',
  'upload-channel-select',
  'playlist-group',
  'upload-playlist-select',
  'save-clip-btn',
  'clear-all-library-btn',
  'library-search-input',
  'saved-clips-container',
  'library-empty-state',
  'dashboard-tab',
  'add-channel-btn',
  'channels-list-grid',
  'refresh-logs-btn',
  'upload-logs-tbody',
  'share-modal',
  'close-modal-btn',
  'share-app-link-input',
  'share-yt-link-input',
  'auth-modal',
  'close-auth-modal-btn',
  'oauth-modal-description',
  'oauth-status-banner',
  'oauth-credentials-inputs',
  'oauth-client-id',
  'oauth-client-secret',
  'trigger-oauth-btn'
];

const missing = ids.filter(id => !html.includes(`id="${id}"`) && !html.includes(`id='${id}'`));
console.log('Total checked:', ids.length);
console.log('Missing count:', missing.length);
if (missing.length > 0) {
  console.log('Missing IDs:', missing);
}

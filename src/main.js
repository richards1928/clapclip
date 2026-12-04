import { ClipPlayer, extractVideoId } from './player.js';
import { saveClip, getClips, deleteClip, searchClips, clearAllClips } from './storage.js';

// Base API URL configuration for split deployment (e.g. Vercel frontend -> Railway backend)
const API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export function apiUrl(endpoint) {
  if (!API_BASE_URL) return endpoint;
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${API_BASE_URL}${path}`;
}

// DOM Elements
const urlInput = document.getElementById('youtube-url-input');
const loadVideoBtn = document.getElementById('load-video-btn');
const urlErrorMsg = document.getElementById('url-error-msg');
const playerLoader = document.getElementById('player-loader');
const playerPlaceholder = document.getElementById('player-placeholder');
const videoInfoBar = document.getElementById('video-info-bar');
const currentVideoTitle = document.getElementById('current-video-title');
const playerStateBadge = document.getElementById('player-state-badge');

const clipperCard = document.getElementById('clipper-card');
const saveFormCard = document.getElementById('save-form-card');
const clipDurationDisplay = document.getElementById('clip-duration-display');

// Slider & Timeline Elements
const timelineHighlightBar = document.getElementById('timeline-highlight-bar');
const timelinePlayheadIndicator = document.getElementById('timeline-playhead-indicator');
const startRangeInput = document.getElementById('start-range-input');
const endRangeInput = document.getElementById('end-range-input');
const startTimeLabel = document.getElementById('video-start-time-label');
const currentTimeLabel = document.getElementById('video-current-time-label');
const endTimeLabel = document.getElementById('video-end-time-label');

// Precision inputs
const startTimeSeconds = document.getElementById('start-time-seconds');
const endTimeSeconds = document.getElementById('end-time-seconds');
const captureStartBtn = document.getElementById('capture-start-btn');
const captureEndBtn = document.getElementById('capture-end-btn');

// Playback elements
const previewClipBtn = document.getElementById('preview-clip-btn');
const downloadClipBtn = document.getElementById('download-clip-btn');
const loopClipToggle = document.getElementById('loop-clip-toggle');

// Save Form Elements
const saveClipForm = document.getElementById('save-clip-form');
const saveClipBtn = document.getElementById('save-clip-btn');
const clipTitleInput = document.getElementById('clip-title-input');
const clipNotesInput = document.getElementById('clip-notes-input');
const clipTagsInput = document.getElementById('clip-tags-input');

// YouTube Integration Elements
const uploadChannelSelect = document.getElementById('upload-channel-select');
const uploadPlaylistSelect = document.getElementById('upload-playlist-select');
const playlistGroup = document.getElementById('playlist-group');
const authModal = document.getElementById('auth-modal');
const closeAuthModalBtn = document.getElementById('close-auth-modal-btn');
const oauthClientId = document.getElementById('oauth-client-id');
const oauthClientSecret = document.getElementById('oauth-client-secret');
const triggerOauthBtn = document.getElementById('trigger-oauth-btn');

// Library Elements
const savedClipsContainer = document.getElementById('saved-clips-container');
const librarySearchInput = document.getElementById('library-search-input');
const clearAllLibraryBtn = document.getElementById('clear-all-library-btn');
const libraryEmptyState = document.getElementById('library-empty-state');

// Share Modal Elements
const shareModal = document.getElementById('share-modal');
const closeModalBtn = document.getElementById('close-modal-btn');
const shareAppLinkInput = document.getElementById('share-app-link-input');
const shareYtLinkInput = document.getElementById('share-yt-link-input');
const copyButtons = document.querySelectorAll('.btn-copy');

// Global Application State
let activePlayer = null;
let currentVideoDuration = 0;
let isSettingUpVideo = false;
let currentVideoDetails = null;
let editingClipId = null; // To support editing saved clips

/**
 * Escapes untrusted text before inserting into HTML templates (XSS protection)
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates that a URL uses https:// before placing in src/href attributes
 */
function safeHttpsUrl(url, fallback = '') {
  if (!url || typeof url !== 'string') return fallback;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch (e) { /* invalid URL */ }
  return fallback;
}

/**
 * Professional Studio Toast Notification System
 * Replaces intrusive window.alert with non-blocking studio alerts
 * @param {string} message - Notification text (rendered via textContent, never raw HTML)
 * @param {'info' | 'success' | 'error'} type - Status indicator type
 * @param {number} durationMs - Auto-dismiss timeout (default: 4000ms)
 * @param {string|null} details - Optional expandable technical details
 * @param {Object|null} extras - Optional { links: [{ text, href, color }], actionButton: { text, onClick } }
 */
function showToast(message, type = 'info', durationMs = 4000, details = null, extras = null) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  const typeClass = type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : 'toast-info';
  toast.className = `studio-toast ${typeClass}`;

  const indicator = document.createElement('div');
  indicator.className = 'toast-indicator';

  const content = document.createElement('div');
  content.className = 'toast-content';

  const textMsg = document.createElement('div');
  textMsg.className = 'toast-msg';
  textMsg.textContent = message;
  content.appendChild(textMsg);

  if (extras && Array.isArray(extras.links) && extras.links.length > 0) {
    const linksRow = document.createElement('div');
    linksRow.style.marginTop = '4px';
    extras.links.forEach((lnk, idx) => {
      const safeHref = safeHttpsUrl(lnk.href);
      if (!safeHref) return;
      if (idx > 0) {
        linksRow.appendChild(document.createTextNode(' \u2022 '));
      }
      const a = document.createElement('a');
      a.href = safeHref;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.color = lnk.color || 'var(--color-orange)';
      a.style.textDecoration = 'underline';
      a.style.fontWeight = '600';
      a.textContent = lnk.text;
      linksRow.appendChild(a);
    });
    if (linksRow.childNodes.length > 0) {
      content.appendChild(linksRow);
    }
  }

  if (extras && extras.actionButton && typeof extras.actionButton.onClick === 'function') {
    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'btn btn-xs btn-primary';
    actBtn.style.marginTop = '6px';
    actBtn.textContent = extras.actionButton.text || 'Action';
    actBtn.addEventListener('click', extras.actionButton.onClick);
    content.appendChild(actBtn);
  }

  let timeoutId = null;

  if (details) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'toast-details-toggle';
    toggleBtn.textContent = 'Show details';

    const detailsPre = document.createElement('pre');
    detailsPre.className = 'toast-details-pre hidden';
    detailsPre.textContent = typeof details === 'string' ? details : JSON.stringify(details, null, 2);

    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = detailsPre.classList.contains('hidden');
      if (isHidden) {
        detailsPre.classList.remove('hidden');
        toggleBtn.textContent = 'Hide details';
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
      } else {
        detailsPre.classList.add('hidden');
        toggleBtn.textContent = 'Show details';
        timeoutId = setTimeout(dismiss, 4000);
      }
    });

    content.appendChild(toggleBtn);
    content.appendChild(detailsPre);
  }

  const closeBtn = document.createElement('button');
  closeBtn.className = 'toast-close-btn';
  closeBtn.innerHTML = '&times;';
  closeBtn.title = 'Dismiss';
  closeBtn.addEventListener('click', () => dismiss());

  toast.appendChild(indicator);
  toast.appendChild(content);
  toast.appendChild(closeBtn);
  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add('visible');
  });

  timeoutId = setTimeout(dismiss, details ? Math.max(durationMs, 8000) : durationMs);

  function dismiss() {
    if (timeoutId) clearTimeout(timeoutId);
    toast.classList.remove('visible');
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 200);
  }
}

// Drawer Controller & Theme Engine
let drawerController = null;

function initTheme() {
  const savedTheme = localStorage.getItem('clapclip_theme');
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const activeTheme = savedTheme || (prefersDark ? 'dark' : 'light');
  applyTheme(activeTheme);

  document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
    btn.addEventListener('click', toggleTheme);
  });

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
      if (!localStorage.getItem('clapclip_theme')) {
        applyTheme(e.matches ? 'dark' : 'light');
      }
    });
  }
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.getElementById('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'dark' ? '#0D0F12' : '#FAFAF7');
  }

  document.querySelectorAll('.theme-icon-sun').forEach(el => {
    if (theme === 'dark') el.classList.remove('hidden');
    else el.classList.add('hidden');
  });
  document.querySelectorAll('.theme-icon-moon').forEach(el => {
    if (theme === 'dark') el.classList.add('hidden');
    else el.classList.remove('hidden');
  });
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem('clapclip_theme', next);
  applyTheme(next);
  showToast(`Switched to ${next === 'dark' ? 'Dark' : 'Light'} mode`, 'info', 1800);
}

function initDrawer() {
  const drawer = document.getElementById('inspector-pane');
  const backdrop = document.getElementById('drawer-backdrop');
  const openBtn = document.getElementById('drawer-toggle-btn');
  const closeBtn = document.getElementById('close-inspector-drawer-btn');
  const bottomNavLibraryBtn = document.getElementById('bottom-nav-media-bin-btn');

  function openDrawer(view = null) {
    if (view) {
      const tab = document.querySelector(`.insp-tab[data-insp-target="${view}"]`);
      if (tab) tab.click();
    }
    if (drawer) drawer.classList.add('drawer-open');
    if (backdrop) backdrop.classList.add('active');
  }

  function closeDrawer() {
    if (drawer) drawer.classList.remove('drawer-open');
    if (backdrop) backdrop.classList.remove('active');
  }

  if (openBtn) openBtn.addEventListener('click', () => openDrawer());
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
  if (backdrop) backdrop.addEventListener('click', closeDrawer);

  if (bottomNavLibraryBtn) {
    bottomNavLibraryBtn.addEventListener('click', () => {
      switchTab('clipper-tab');
      openDrawer('insp-mediabin-view');
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer && drawer.classList.contains('drawer-open')) {
      closeDrawer();
    }
  });

  return { openDrawer, closeDrawer };
}

// Accessible Confirmation Modal Helper
function showConfirmDialog(title, message, confirmText = 'Confirm', isDanger = true) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    if (!modal) {
      resolve(confirm(message));
      return;
    }
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const cancelBtn = document.getElementById('confirm-modal-cancel-btn');
    const actionBtn = document.getElementById('confirm-modal-action-btn');
    const closeBtn = document.getElementById('confirm-modal-close-btn');

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (actionBtn) {
      actionBtn.textContent = confirmText;
      actionBtn.className = isDanger ? 'btn btn-danger' : 'btn btn-primary';
    }

    modal.classList.remove('hidden');

    function cleanup(result) {
      modal.classList.add('hidden');
      if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
      if (closeBtn) closeBtn.removeEventListener('click', onCancel);
      if (actionBtn) actionBtn.removeEventListener('click', onConfirm);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(result);
    }

    function onCancel(e) { if (e && e.stopPropagation) e.stopPropagation(); cleanup(false); }
    function onConfirm(e) { if (e && e.stopPropagation) e.stopPropagation(); cleanup(true); }
    function onBackdrop(e) {
      if (e.target === modal) cleanup(false);
    }
    function onKey(e) {
      if (e.key === 'Escape') cleanup(false);
    }

    if (cancelBtn) cancelBtn.addEventListener('click', onCancel, { once: true });
    if (closeBtn) closeBtn.addEventListener('click', onCancel, { once: true });
    if (actionBtn) actionBtn.addEventListener('click', onConfirm, { once: true });
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey, { once: true });
  });
}

// ==========================================
// Server Connectivity & Health State Monitor
// ==========================================
let isServerOnline = true;
let healthCheckTimer = null;

export async function checkServerHealth() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(apiUrl('/api/health'), {
      signal: controller.signal,
      credentials: 'include'
    });
    clearTimeout(timer);
    if (res.ok) {
      setServerOnlineState(true);
      return true;
    }
  } catch (err) {
    // Unreachable / network failure
  }
  setServerOnlineState(false);
  return false;
}

export function setServerOnlineState(online) {
  isServerOnline = online;
  const banner = document.getElementById('server-offline-banner');
  const fullscreenOverlay = document.getElementById('server-offline-overlay');
  const statusPill = document.querySelector('.studio-status-pill');
  const statusDot = statusPill?.querySelector('.status-dot');
  const statusText = statusPill?.querySelector('.status-text');
  const railStatusDot = document.querySelector('.status-indicator-dot');

  const serverActionBtns = [
    document.getElementById('download-clip-btn'),
    document.getElementById('refresh-logs-btn'),
    document.getElementById('add-channel-btn'),
    document.getElementById('trigger-oauth-btn'),
    document.getElementById('refresh-playlists-btn')
  ].filter(Boolean);

  if (online) {
    if (banner) banner.classList.add('hidden');
    if (fullscreenOverlay) fullscreenOverlay.classList.add('hidden');
    if (statusPill) statusPill.classList.remove('offline');
    if (statusDot) statusDot.classList.remove('offline');
    if (statusText) statusText.textContent = 'Studio Engine Active';
    if (railStatusDot) {
      railStatusDot.classList.remove('offline');
      railStatusDot.title = 'Studio Engine Active';
    }

    serverActionBtns.forEach(btn => {
      btn.classList.remove('server-disabled');
      btn.disabled = false;
      btn.removeAttribute('title');
    });
  } else {
    if (banner) banner.classList.remove('hidden');
    if (fullscreenOverlay) fullscreenOverlay.classList.remove('hidden');
    if (statusPill) statusPill.classList.add('offline');
    if (statusDot) statusDot.classList.add('offline');
    if (statusText) statusText.textContent = 'Server Offline';
    if (railStatusDot) {
      railStatusDot.classList.add('offline');
      railStatusDot.title = 'Server is offline, please try again later';
    }

    serverActionBtns.forEach(btn => {
      if (!btn.classList.contains('loading')) {
        btn.classList.add('server-disabled');
        btn.disabled = true;
        btn.title = 'Server is offline, please try again later';
      }
    });
  }
}

function initServerHealthMonitor() {
  checkServerHealth();
  if (healthCheckTimer) clearInterval(healthCheckTimer);
  healthCheckTimer = setInterval(checkServerHealth, 10000);
}

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  drawerController = initDrawer();
  setupEventListeners();
  renderLibrary();
  processURLParameters();
  initYouTubeIntegration();
  initServerHealthMonitor();
  resumeActiveJobs();
  initVisibilityWatcher();
});

// Setup Listeners
function setupEventListeners() {
  loadVideoBtn.addEventListener('click', handleLoadVideo);
  urlInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleLoadVideo();
  });
  urlInput.addEventListener('input', () => {
    if (urlErrorMsg) urlErrorMsg.classList.add('hidden');
    urlInput.classList.remove('error-border');
  });

  // Range Slider Sync
  startRangeInput.addEventListener('input', handleStartSliderInput);
  endRangeInput.addEventListener('input', handleEndSliderInput);

  // Precision number inputs
  startTimeSeconds.addEventListener('change', handleStartTimeNumberChange);
  endTimeSeconds.addEventListener('change', handleEndTimeNumberChange);

  // Capture Button Listeners
  captureStartBtn.addEventListener('click', captureStartTime);
  captureEndBtn.addEventListener('click', captureEndTime);

  // Nudge Buttons (delegated)
  document.querySelectorAll('.btn-nudge').forEach(btn => {
    btn.addEventListener('click', handleNudgeTime);
  });

  // Step Size Selector initialization
  initStepSizeSelector();

  // Playback Control Listeners
  previewClipBtn.addEventListener('click', togglePreviewPlayback);
  downloadClipBtn.addEventListener('click', () => {
    if (!isServerOnline) {
      showToast('Server is offline, please try again later', 'error', 4000);
      setServerOnlineState(false);
      return;
    }
    if (!activePlayer) return;
    const videoId = activePlayer.currentVideoId;
    const start = parseFloat(startRangeInput.value);
    const end = parseFloat(endRangeInput.value);
    const title = clipTitleInput.value.trim() || 'clip';
    downloadClip(videoId, start, end, title, downloadClipBtn);
  });
  loopClipToggle.addEventListener('change', handleLoopToggleChange);

  // Retry Server Connectivity Listener
  const retryServerBtn = document.getElementById('retry-server-btn');
  if (retryServerBtn) {
    retryServerBtn.addEventListener('click', async () => {
      retryServerBtn.disabled = true;
      const span = retryServerBtn.querySelector('span');
      if (span) span.textContent = 'Checking...';
      const ok = await checkServerHealth();
      if (!ok) {
        showToast('Server is offline, please try again later', 'error', 3500);
      } else {
        showToast('Server is online and ready!', 'success', 2500);
      }
      retryServerBtn.disabled = false;
      if (span) span.textContent = 'Retry';
    });
  }

  // Save Form Listener
  saveClipForm.addEventListener('submit', handleSaveFormSubmit);

  // YouTube Event Listeners
  uploadChannelSelect.addEventListener('change', handleChannelSelectChange);
  closeAuthModalBtn.addEventListener('click', () => authModal.classList.add('hidden'));
  authModal.addEventListener('click', (e) => {
    if (e.target === authModal) authModal.classList.add('hidden');
  });
  triggerOauthBtn.addEventListener('click', handleTriggerOAuth);
  window.addEventListener('message', handleOAuthMessage);

  // Tab Navigation Listeners
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const targetTab = e.currentTarget.dataset.tab;
      switchTab(targetTab);
    });
  });

  const addChannelBtn = document.getElementById('add-channel-btn');
  if (addChannelBtn) {
    addChannelBtn.addEventListener('click', () => {
      authModal.classList.remove('hidden');
    });
  }

  const refreshLogsBtn = document.getElementById('refresh-logs-btn');
  if (refreshLogsBtn) {
    refreshLogsBtn.addEventListener('click', loadUploadLogs);
  }

  const refreshPlaylistsBtn = document.getElementById('refresh-playlists-btn');
  if (refreshPlaylistsBtn) {
    refreshPlaylistsBtn.addEventListener('click', async () => {
      const channelId = uploadChannelSelect.value;
      if (channelId && channelId !== 'none' && channelId !== 'connect') {
        await loadPlaylistsForChannel(channelId, true);
        showToast('Playlists refreshed from YouTube', 'success', 2500);
      } else {
        showToast('Please select a connected YouTube channel first.', 'info');
      }
    });
  }

  // Playlist selection change listener (+ New Playlist detection)
  uploadPlaylistSelect.addEventListener('change', () => {
    if (uploadPlaylistSelect.value === '__new__') {
      const channelId = uploadChannelSelect.value;
      if (!channelId || channelId === 'none' || channelId === 'connect') {
        showToast('Please select a connected YouTube channel first.', 'info');
        uploadPlaylistSelect.value = '';
        return;
      }
      const modal = document.getElementById('new-playlist-modal');
      const input = document.getElementById('new-playlist-title-input');
      if (modal && input) {
        input.value = '';
        modal.classList.remove('hidden');
        input.focus();
      }
    } else {
      previousPlaylistValue = uploadPlaylistSelect.value;
    }
  });

  // Reconnect Channel button listener
  const reconnectBtn = document.getElementById('reconnect-channel-btn');
  if (reconnectBtn) {
    reconnectBtn.addEventListener('click', handleTriggerOAuth);
  }

  // Upload Success Card Done button
  const uploadSuccessDoneBtn = document.getElementById('upload-success-done-btn');
  if (uploadSuccessDoneBtn) {
    uploadSuccessDoneBtn.addEventListener('click', () => {
      document.getElementById('upload-success-modal')?.classList.add('hidden');
    });
  }

  // Create New Playlist Modal Listeners
  const newPlaylistSubmitBtn = document.getElementById('new-playlist-submit-btn');
  if (newPlaylistSubmitBtn) {
    newPlaylistSubmitBtn.addEventListener('click', handleCreateNewPlaylist);
  }

  const newPlaylistCloseBtn = document.getElementById('new-playlist-close-btn');
  const newPlaylistCancelBtn = document.getElementById('new-playlist-cancel-btn');
  const closeNewPlaylistModal = () => {
    document.getElementById('new-playlist-modal')?.classList.add('hidden');
    if (uploadPlaylistSelect.value === '__new__') {
      uploadPlaylistSelect.value = previousPlaylistValue || '';
    }
  };
  if (newPlaylistCloseBtn) newPlaylistCloseBtn.addEventListener('click', closeNewPlaylistModal);
  if (newPlaylistCancelBtn) newPlaylistCancelBtn.addEventListener('click', closeNewPlaylistModal);

  // Full-Screen Offline Overlay Retry Button Listener
  const offlineRetryBtn = document.getElementById('offline-overlay-retry-btn');
  if (offlineRetryBtn) {
    offlineRetryBtn.addEventListener('click', async () => {
      offlineRetryBtn.disabled = true;
      const span = offlineRetryBtn.querySelector('span');
      if (span) span.textContent = 'Checking...';
      const isOnline = await checkServerHealth();
      if (isOnline) {
        showToast('Connected to ClapClip server!', 'success');
      } else {
        showToast('Server is still offline. Please try again shortly.', 'info');
      }
      offlineRetryBtn.disabled = false;
      if (span) span.textContent = 'Check Connection Again';
    });
  }

  // Privacy Selector initialization
  const privacySelect = document.getElementById('upload-privacy-select');
  if (privacySelect) {
    const savedPrivacy = localStorage.getItem('clapclip_upload_privacy') || 'unlisted';
    privacySelect.value = savedPrivacy;
    privacySelect.addEventListener('change', (e) => {
      localStorage.setItem('clapclip_upload_privacy', e.target.value);
    });
  }

  // Inspector Tabs Listeners
  document.querySelectorAll('.insp-tab').forEach(tab => {
    tab.addEventListener('click', (e) => {
      const targetId = e.currentTarget.dataset.inspTarget;
      document.querySelectorAll('.insp-tab').forEach(t => t.classList.remove('active'));
      e.currentTarget.classList.add('active');
      document.querySelectorAll('.inspector-view').forEach(v => {
        if (v.id === targetId) {
          v.classList.add('active-view');
        } else {
          v.classList.remove('active-view');
        }
      });
    });
  });

  // Rail Media Bin shortcut
  const railMediaBinBtn = document.getElementById('rail-media-bin-btn');
  if (railMediaBinBtn) {
    railMediaBinBtn.addEventListener('click', () => {
      switchTab('clipper-tab');
      const mediaBinTab = document.querySelector('.insp-tab[data-insp-target="insp-mediabin-view"]');
      if (mediaBinTab) mediaBinTab.click();
    });
  }

  // Settings Rail button
  const openSettingsBtn = document.getElementById('open-settings-btn');
  if (openSettingsBtn) {
    openSettingsBtn.addEventListener('click', () => {
      authModal.classList.remove('hidden');
    });
  }

  // Library Listeners
  librarySearchInput.addEventListener('input', () => {
    renderLibrary(librarySearchInput.value);
  });
  
  clearAllLibraryBtn.addEventListener('click', handleClearAllLibrary);

  // Share Modal Listeners
  closeModalBtn.addEventListener('click', hideShareModal);
  shareModal.addEventListener('click', (e) => {
    if (e.target === shareModal) hideShareModal();
  });

  copyButtons.forEach(btn => {
    btn.addEventListener('click', handleCopyLink);
  });

  // Mobile Bottom Nav Settings
  const bottomNavSettingsBtn = document.getElementById('bottom-nav-settings-btn');
  if (bottomNavSettingsBtn) {
    bottomNavSettingsBtn.addEventListener('click', () => {
      authModal.classList.remove('hidden');
    });
  }

  // Placeholder actions
  const placeholderPasteBtn = document.getElementById('placeholder-paste-btn');
  if (placeholderPasteBtn) {
    placeholderPasteBtn.addEventListener('click', () => {
      urlInput.focus();
    });
  }

  const placeholderOpenLibraryBtn = document.getElementById('placeholder-open-library-btn');
  if (placeholderOpenLibraryBtn) {
    placeholderOpenLibraryBtn.addEventListener('click', () => {
      const mediaBinTab = document.querySelector('.insp-tab[data-insp-target="insp-mediabin-view"]');
      if (mediaBinTab) mediaBinTab.click();
      if (drawerController && window.innerWidth < 1024) {
        drawerController.openDrawer('insp-mediabin-view');
      }
    });
  }

  // Demo Video Modal
  const headerDemoBtn = document.getElementById('header-demo-btn');
  const placeholderDemoBtn = document.getElementById('placeholder-demo-btn');
  const demoVideoModal = document.getElementById('demo-video-modal');
  const closeDemoModalBtn = document.getElementById('close-demo-modal-btn');
  const demoVideoPlayer = document.getElementById('demo-video-player');

  const openDemoModal = () => {
    if (!demoVideoModal) return;
    demoVideoModal.classList.remove('hidden');

    if (demoVideoPlayer) {
      demoVideoPlayer.currentTime = 0;
      const playPromise = demoVideoPlayer.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => { /* ignore autoplay policy block */ });
      }
    }
  };

  const closeDemoModal = () => {
    if (!demoVideoModal || demoVideoModal.classList.contains('hidden')) return;
    demoVideoModal.classList.add('hidden');
    if (demoVideoPlayer) {
      demoVideoPlayer.pause();
      demoVideoPlayer.currentTime = 0;
    }
  };

  if (headerDemoBtn) {
    headerDemoBtn.addEventListener('click', openDemoModal);
  }
  if (placeholderDemoBtn) {
    placeholderDemoBtn.addEventListener('click', openDemoModal);
  }
  if (closeDemoModalBtn) {
    closeDemoModalBtn.addEventListener('click', closeDemoModal);
  }
  if (demoVideoModal) {
    demoVideoModal.addEventListener('click', (e) => {
      if (e.target === demoVideoModal) {
        closeDemoModal();
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && demoVideoModal && !demoVideoModal.classList.contains('hidden')) {
      closeDemoModal();
    }
  });

  // Clipboard Paste Shortcut
  const pasteClipboardBtn = document.getElementById('paste-clipboard-btn');
  if (pasteClipboardBtn) {
    pasteClipboardBtn.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          urlInput.value = text.trim();
          handleLoadVideo();
        }
      } catch (err) {
        urlInput.focus();
      }
    });
  }

  // Keyboard Navigation for Trimming
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (!activePlayer || clipperCard.classList.contains('disabled')) return;

    if (e.key === '[' || e.key === 'bracketleft') {
      e.preventDefault();
      const newVal = parseFloat(startRangeInput.value) - currentNudgeStep;
      updateStartTime(newVal);
      showToast(`In Boundary: ${parseFloat(startRangeInput.value).toFixed(1)}s`, 'info', 1000);
    } else if (e.key === ']' || e.key === 'bracketright') {
      e.preventDefault();
      const newVal = parseFloat(startRangeInput.value) + currentNudgeStep;
      updateStartTime(newVal);
      showToast(`In Boundary: ${parseFloat(startRangeInput.value).toFixed(1)}s`, 'info', 1000);
    } else if (e.key === '{') {
      e.preventDefault();
      const newVal = parseFloat(endRangeInput.value) - currentNudgeStep;
      updateEndTime(newVal, { preview: true });
      showToast(`Out Boundary: ${parseFloat(endRangeInput.value).toFixed(1)}s`, 'info', 1000);
    } else if (e.key === '}') {
      e.preventDefault();
      const newVal = parseFloat(endRangeInput.value) + currentNudgeStep;
      updateEndTime(newVal, { preview: true });
      showToast(`Out Boundary: ${parseFloat(endRangeInput.value).toFixed(1)}s`, 'info', 1000);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const step = e.shiftKey ? 5.0 : 1.0;
      let newVal = parseFloat(startRangeInput.value) - step;
      updateStartTime(newVal);
      showToast(`In Boundary: ${parseFloat(startRangeInput.value).toFixed(1)}s`, 'info', 1200);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? 5.0 : 1.0;
      let newVal = parseFloat(startRangeInput.value) + step;
      updateStartTime(newVal);
      showToast(`In Boundary: ${parseFloat(startRangeInput.value).toFixed(1)}s`, 'info', 1200);
    } else if (e.key === ' ' && e.target === document.body) {
      e.preventDefault();
      togglePreviewPlayback();
    }
  });
}

// Check url query params e.g. ?v=xxxx&start=10&end=20
function processURLParameters() {
  const params = new URLSearchParams(window.location.search);

  // Handle OAuth callback redirection
  if (params.get('auth') === 'success') {
    const channelName = params.get('channelName') || 'YouTube Channel';
    const channelId = params.get('channelId') || '';

    if (window.opener) {
      try {
        window.opener.postMessage({
          type: 'YOUTUBE_AUTH_SUCCESS',
          data: { channelId, channelName, status: 'connected' }
        }, window.location.origin);
        window.close();
        return;
      } catch (e) { /* ignore */ }
    }

    showToast(`Successfully connected: ${channelName}! Syncing playlists...`, 'success', 3500);
    loadConnectedChannels().then(() => {
      if (channelId && uploadChannelSelect) {
        uploadChannelSelect.value = channelId;
        handleChannelSelectChange();
        // Automatically sync that channel's playlists from YouTube immediately
        loadPlaylistsForChannel(channelId, true).then(() => {
          showToast(`Playlists ready for ${channelName}!`, 'success', 2500);
        });
      }
    });

    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, document.title, cleanUrl);
  }

  const tabParam = params.get('tab');
  if (tabParam) {
    switchTab(tabParam);
  }
  const themeParam = params.get('theme');
  if (themeParam === 'dark' || themeParam === 'light') {
    applyTheme(themeParam);
  }
  const inspParam = params.get('insp');
  if (inspParam === 'mediabin') {
    const mediaBinTab = document.querySelector('.insp-tab[data-insp-target="insp-mediabin-view"]');
    if (mediaBinTab) mediaBinTab.click();
  }
  if (params.get('demo') === '1') {
    if (getClips().length === 0) {
      saveClip({
        id: 'demo-1',
        title: 'Studio Lighting Setup & Key Angles',
        videoId: 'jNQXAC9IVRw',
        videoTitle: 'Cinematic Creator Studio Tour',
        startTime: 14.2,
        endTime: 42.8,
        tags: ['Studio', 'Lighting', 'B-Roll']
      });
      saveClip({
        id: 'demo-2',
        title: 'Color Grading Node Tree Walkthrough',
        videoId: 'L_LUpnjgPso',
        videoTitle: 'DaVinci Resolve Color Masterclass',
        startTime: 120.0,
        endTime: 165.5,
        tags: ['Color', 'LUTs', 'Tutorial']
      });
      renderLibrary();
    }
  }
  const videoId = params.get('v') || params.get('video');
  const startParam = parseFloat(params.get('start') || params.get('s'));
  const endParam = parseFloat(params.get('end') || params.get('e'));
  const titleParam = params.get('title');

  if (videoId) {
    urlInput.value = `https://www.youtube.com/watch?v=${videoId}`;
    
    // Trigger video load and auto-fill ranges once loaded
    loadVideo(videoId, () => {
      if (!isNaN(startParam)) {
        updateStartTime(startParam);
      }
      if (!isNaN(endParam)) {
        updateEndTime(endParam);
      }
      
      // Auto-fill title if query parameter exists
      if (titleParam) {
        clipTitleInput.value = decodeURIComponent(titleParam);
      }
      
      // Start playing right away if start time is specified
      if (!isNaN(startParam) && activePlayer) {
        activePlayer.seekTo(startParam);
        activePlayer.play();
      }
    });
  }
}

// Handle Loading Video from Input
function handleLoadVideo() {
  const urlValue = urlInput.value ? urlInput.value.trim() : '';
  const videoId = extractVideoId(urlValue);

  if (!videoId) {
    if (urlErrorMsg) urlErrorMsg.classList.remove('hidden');
    urlInput.classList.add('error-border');
    return;
  }

  if (urlErrorMsg) urlErrorMsg.classList.add('hidden');
  urlInput.classList.remove('error-border');
  loadVideo(videoId);
}

// Load Video & Initialize Player
function loadVideo(videoId, callback = null) {
  isSettingUpVideo = true;
  playerPlaceholder.classList.add('hidden');
  playerLoader.classList.remove('hidden');
  videoInfoBar.classList.add('hidden');
  loadVideoBtn.classList.add('loading');
  loadVideoBtn.disabled = true;

  // Disable controls until loaded
  clipperCard.classList.add('disabled');
  clipperCard.setAttribute('title', 'Load a video to start trimming');
  saveFormCard.classList.add('disabled');
  editingClipId = null; // Clear edit session

  if (activePlayer) {
    activePlayer.destroy();
    // Create new iframe container since destroy removes it
    const iframeWrapper = document.querySelector('.player-aspect-ratio');
    if (iframeWrapper) {
      iframeWrapper.innerHTML = '';
      const newTarget = document.createElement('div');
      newTarget.id = 'yt-player-container';
      iframeWrapper.appendChild(newTarget);
    }
  }

  activePlayer = new ClipPlayer('yt-player-container', {
    onReady: (event) => {
      loadVideoBtn.classList.remove('loading');
      loadVideoBtn.disabled = false;
      playerLoader.classList.add('hidden');
      videoInfoBar.classList.remove('hidden');
      
      // Fetch duration and info
      currentVideoDuration = activePlayer.getDuration();
      currentVideoDetails = activePlayer.getVideoData();
      
      // Update UI title
      if (currentVideoDetails && currentVideoDetails.title) {
        currentVideoTitle.textContent = currentVideoDetails.title;
        clipTitleInput.value = `Clip from ${currentVideoDetails.title}`;
      } else {
        currentVideoTitle.textContent = 'Loaded YouTube Video';
        clipTitleInput.value = 'My Custom Clip';
      }

      // Initialize Slider Bounds
      initSliderControls(currentVideoDuration);
      
      // Enable Clipper & Forms
      clipperCard.classList.remove('disabled');
      clipperCard.removeAttribute('title');
      saveFormCard.classList.remove('disabled');
      
      isSettingUpVideo = false;

      if (callback) callback();
    },
    onStateChange: (state) => {
      updatePlayerStateBadge(state);
    },
    onTimeUpdate: (currentTime) => {
      updatePlayheadUI(currentTime);
    },
    onError: (err) => {
      loadVideoBtn.classList.remove('loading');
      loadVideoBtn.disabled = false;
      console.error('Player error occurred:', err);
      playerLoader.classList.add('hidden');
      playerPlaceholder.classList.remove('hidden');
      showToast('Failed to load video. Make sure playback inside embeds is allowed for this video.', 'error');
    }
  });

  activePlayer.init(videoId);
}

// Initial Setup of Sliders
function initSliderControls(duration) {
  startRangeInput.max = duration;
  startRangeInput.value = 0;
  
  endRangeInput.max = duration;
  endRangeInput.value = duration;

  startTimeSeconds.max = duration;
  startTimeSeconds.value = 0;
  
  endTimeSeconds.max = duration;
  endTimeSeconds.value = duration.toFixed(1);

  updateTimeLabel(startTimeLabel, 0);
  updateTimeLabel(endTimeLabel, duration);
  updateTimeLabel(currentTimeLabel, 0);

  // Sync Clipper internal settings
  activePlayer.setClipRange(0, duration);
  activePlayer.setLoop(loopClipToggle.checked);

  updateTimelineHighlight();
}

// Boundary Clamping Helpers
export function clampStartTime(newStart, end, videoDuration) {
  let s = parseFloat(newStart);
  if (isNaN(s) || s < 0) s = 0;
  if (typeof end === 'number' && !isNaN(end)) {
    const maxStart = end - 1.0;
    if (s > maxStart) {
      s = Math.max(0, maxStart);
    }
  }
  if (videoDuration > 0 && s > videoDuration) {
    s = videoDuration;
  }
  return Number(s.toFixed(1));
}

export function clampEndTime(newEnd, start, videoDuration) {
  let e = parseFloat(newEnd);
  if (isNaN(e)) e = (videoDuration > 0) ? videoDuration : 1.0;
  if (typeof start === 'number' && !isNaN(start)) {
    const minEnd = start + 1.0;
    if (e < minEnd) {
      e = minEnd;
    }
  }
  if (videoDuration > 0 && e > videoDuration) {
    e = videoDuration;
    if (typeof start === 'number' && e < start) {
      e = start;
    }
  }
  return Number(e.toFixed(1));
}

// User-Selectable Step Size State & Management
const STEP_STORAGE_KEY = 'clapclip_nudge_step';
export let currentNudgeStep = 5.0;

export function initStepSizeSelector() {
  const savedStep = localStorage.getItem(STEP_STORAGE_KEY);
  if (savedStep) {
    const parsed = parseFloat(savedStep);
    if (!isNaN(parsed) && parsed >= 0.1 && parsed <= 600) {
      currentNudgeStep = parsed;
    }
  }

  updateStepUI();
  updateNudgeButtonLabels();

  const chips = document.querySelectorAll('.step-chip');
  chips.forEach(chip => {
    chip.addEventListener('click', () => {
      const stepVal = chip.dataset.step;
      if (stepVal === 'custom') {
        const customWrapper = document.getElementById('custom-step-wrapper');
        const customInput = document.getElementById('custom-step-input');
        if (customWrapper) customWrapper.style.display = 'inline-flex';
        if (customInput) {
          customInput.value = currentNudgeStep;
          customInput.focus();
        }
        updateStepUI(true);
      } else {
        const val = parseFloat(stepVal);
        if (!isNaN(val) && val >= 0.1 && val <= 600) {
          setNudgeStep(val, false);
        }
      }
    });
  });

  const customInput = document.getElementById('custom-step-input');
  if (customInput) {
    customInput.addEventListener('input', () => {
      const val = parseFloat(customInput.value);
      if (!isNaN(val) && val >= 0.1 && val <= 600) {
        setNudgeStep(val, true);
      }
    });
    customInput.addEventListener('change', () => {
      let val = parseFloat(customInput.value);
      if (isNaN(val) || val < 0.1) val = 0.1;
      if (val > 600) val = 600;
      customInput.value = val;
      setNudgeStep(val, true);
    });
  }
}

export function setNudgeStep(val, isCustom = false) {
  currentNudgeStep = Math.round(val * 10) / 10;
  localStorage.setItem(STEP_STORAGE_KEY, currentNudgeStep.toString());
  updateStepUI(isCustom);
  updateNudgeButtonLabels();
}

function updateStepUI(isCustom = false) {
  const chips = document.querySelectorAll('.step-chip');
  const customWrapper = document.getElementById('custom-step-wrapper');
  const customInput = document.getElementById('custom-step-input');

  let matchedStandard = false;
  chips.forEach(chip => {
    const chipVal = parseFloat(chip.dataset.step);
    if (!isNaN(chipVal) && Math.abs(chipVal - currentNudgeStep) < 0.001 && !isCustom) {
      chip.classList.add('active');
      chip.setAttribute('aria-checked', 'true');
      matchedStandard = true;
    } else {
      chip.classList.remove('active');
      chip.setAttribute('aria-checked', 'false');
    }
  });

  const customChip = document.querySelector('.step-chip[data-step="custom"]');
  if (!matchedStandard || isCustom) {
    if (customChip) {
      customChip.classList.add('active');
      customChip.setAttribute('aria-checked', 'true');
    }
    if (customWrapper) customWrapper.style.display = 'inline-flex';
    if (customInput && document.activeElement !== customInput) {
      customInput.value = currentNudgeStep;
    }
  } else {
    if (customChip) {
      customChip.classList.remove('active');
      customChip.setAttribute('aria-checked', 'false');
    }
    if (customWrapper) customWrapper.style.display = 'none';
  }
}

function updateNudgeButtonLabels() {
  const stepStr = (currentNudgeStep % 1 === 0) ? currentNudgeStep.toString() : currentNudgeStep.toFixed(1);
  const nudgeButtons = document.querySelectorAll('.btn-nudge');
  nudgeButtons.forEach(btn => {
    const dir = parseFloat(btn.dataset.direction) || (parseFloat(btn.dataset.amount) < 0 ? -1 : 1);
    const target = btn.dataset.target; // 'start' or 'end'
    const sign = dir < 0 ? '−' : '+';
    btn.dataset.direction = dir.toString();
    btn.dataset.amount = (dir * currentNudgeStep).toString();
    btn.textContent = `${sign}${stepStr}s`;
    btn.setAttribute('aria-label', `Nudge ${target} ${dir < 0 ? 'back' : 'forward'} ${stepStr} seconds`);
  });
}

// Slider Input Event Handlers
function handleStartSliderInput() {
  const start = parseFloat(startRangeInput.value);
  updateStartTime(start);
}

function handleEndSliderInput() {
  const end = parseFloat(endRangeInput.value);
  updateEndTime(end, { preview: false });
}

// Numerical Inputs Change Handlers
function handleStartTimeNumberChange() {
  const start = parseFloat(startTimeSeconds.value);
  updateStartTime(start);
}

function handleEndTimeNumberChange() {
  const end = parseFloat(endTimeSeconds.value);
  updateEndTime(end, { preview: true });
}

// Update Functions to Sync State & Player
function updateStartTime(start, options = {}) {
  const currentEnd = parseFloat(endRangeInput.value);
  const clampedStart = clampStartTime(start, currentEnd, currentVideoDuration);

  startTimeSeconds.value = clampedStart.toFixed(1);
  startRangeInput.value = clampedStart;
  updateTimeLabel(startTimeLabel, clampedStart);
  
  if (activePlayer) {
    activePlayer.setClipRange(clampedStart, parseFloat(endRangeInput.value), { preventSeekToStart: options.preventSeek });
    if (options.preview) {
      activePlayer.seekTo(clampedStart);
      activePlayer.play();
    }
  }
  
  updateTimelineHighlight();
  updateClipDurationDisplay();
  return clampedStart;
}

function updateEndTime(end, options = {}) {
  const currentStart = parseFloat(startRangeInput.value);
  const clampedEnd = clampEndTime(end, currentStart, currentVideoDuration);

  endTimeSeconds.value = clampedEnd.toFixed(1);
  endRangeInput.value = clampedEnd;
  updateTimeLabel(endTimeLabel, clampedEnd);
  
  if (activePlayer) {
    activePlayer.setClipRange(currentStart, clampedEnd, { preventSeekToStart: true });
    if (options.preview) {
      // Seek to Math.max(start, newEnd - 2) and play, stopping at newEnd
      activePlayer.previewEndTime(clampedEnd, currentStart);
    }
  }
  
  updateTimelineHighlight();
  updateClipDurationDisplay();
  return clampedEnd;
}

// Update Visual Range Highlight on Track
function updateTimelineHighlight() {
  const start = parseFloat(startRangeInput.value);
  const end = parseFloat(endRangeInput.value);
  
  if (currentVideoDuration === 0) return;

  const leftPercent = (start / currentVideoDuration) * 100;
  const widthPercent = ((end - start) / currentVideoDuration) * 100;

  timelineHighlightBar.style.left = `${leftPercent}%`;
  timelineHighlightBar.style.width = `${widthPercent}%`;
}

// Update playhead location on the visual timeline
function updatePlayheadUI(currentTime) {
  updateTimeLabel(currentTimeLabel, currentTime);
  
  if (currentVideoDuration === 0) return;

  const percent = (currentTime / currentVideoDuration) * 100;
  timelinePlayheadIndicator.style.left = `${percent}%`;
}

// Helper: Format seconds to MM:SS or HH:MM:SS
function formatTime(seconds) {
  if (isNaN(seconds) || seconds === null) return '00:00';
  
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 10);

  const formattedM = m.toString().padStart(2, '0');
  const formattedS = s.toString().padStart(2, '0');

  if (h > 0) {
    const formattedH = h.toString().padStart(2, '0');
    return `${formattedH}:${formattedM}:${formattedS}.${ms}`;
  }
  
  return `${formattedM}:${formattedS}.${ms}`;
}

function updateTimeLabel(element, seconds) {
  element.textContent = formatTime(seconds);
}

function updateClipDurationDisplay() {
  const start = parseFloat(startRangeInput.value);
  const end = parseFloat(endRangeInput.value);
  const diff = Math.max(0, end - start);
  clipDurationDisplay.textContent = `Duration: ${diff.toFixed(1)}s`;
}

// Capture Playhead Current Time
function captureStartTime() {
  if (!activePlayer) return;
  const curTime = activePlayer.getCurrentTime();
  updateStartTime(curTime);
  showToast(`Sync IN set to ${formatTime(curTime)}`, 'info', 1200);
}

function captureEndTime() {
  if (!activePlayer) return;
  const curTime = activePlayer.getCurrentTime();
  // Seek to Math.max(start, newEnd - 2) and play, stopping at newEnd
  updateEndTime(curTime, { preview: true });
  showToast(`Sync OUT set to ${formatTime(curTime)}`, 'info', 1200);
}

// Handle nudge button presses
function handleNudgeTime(event) {
  const button = event.currentTarget;
  const target = button.dataset.target; // 'start' or 'end'
  const dir = parseFloat(button.dataset.direction) || (parseFloat(button.dataset.amount) < 0 ? -1 : 1);
  const delta = dir * currentNudgeStep;

  if (target === 'start') {
    const curVal = parseFloat(startRangeInput.value);
    const newVal = curVal + delta;
    updateStartTime(newVal);
  } else {
    const curVal = parseFloat(endRangeInput.value);
    const newVal = curVal + delta;
    updateEndTime(newVal, { preview: true });
  }
}

// Toggle Playback / Previewing state
function togglePreviewPlayback() {
  if (!activePlayer) return;

  const state = activePlayer.player.getPlayerState();
  if (state === 1) { // Playing
    activePlayer.pause();
  } else {
    // Seek to start parameter when clicking play/preview to start fresh
    const start = parseFloat(startRangeInput.value);
    activePlayer.seekTo(start);
    activePlayer.play();
  }
}

function handleLoopToggleChange() {
  if (activePlayer) {
    activePlayer.setLoop(loopClipToggle.checked);
  }
}

// Update Play State indicators
function updatePlayerStateBadge(state) {
  // YT.PlayerState definitions:
  // UNSTARTED = -1, ENDED = 0, PLAYING = 1, PAUSED = 2, BUFFERING = 3, CUED = 5
  if (state === 1) {
    playerStateBadge.textContent = 'Playing';
    playerStateBadge.classList.add('playing');
    previewClipBtn.querySelector('span').textContent = 'Pause Preview';
    // Swap icon to pause
    previewClipBtn.querySelector('svg').innerHTML = '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>';
  } else {
    playerStateBadge.textContent = state === 3 ? 'Buffering' : 'Paused';
    playerStateBadge.classList.remove('playing');
    previewClipBtn.querySelector('span').textContent = 'Play/Preview Clip';
    // Swap icon back to play
    previewClipBtn.querySelector('svg').innerHTML = '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
  }
}

// Save Clip Form Submission
async function handleSaveFormSubmit(event) {
  if (!activePlayer) return;

  const title = clipTitleInput.value.trim();
  const description = clipNotesInput.value.trim();
  const tagsStr = clipTagsInput.value.trim();
  const channelId = uploadChannelSelect.value;
  const playlistId = uploadPlaylistSelect.value;
  
  const clipData = {
    id: editingClipId || undefined,
    title: title || 'Untitled Clip',
    description: description,
    videoId: activePlayer.currentVideoId,
    videoTitle: (currentVideoDetails && currentVideoDetails.title) || 'YouTube Video',
    startTime: parseFloat(startRangeInput.value),
    endTime: parseFloat(endRangeInput.value),
    tags: tagsStr
  };

  // 1. Save metadata locally first
  saveClip(clipData);

  // 2. Reset local metadata form fields
  clipTitleInput.value = `Clip from ${clipData.videoTitle}`;
  clipNotesInput.value = '';
  clipTagsInput.value = '';
  editingClipId = null;
  renderLibrary();

  // 3. If publishing to YouTube is requested
  if (channelId && channelId !== 'none' && channelId !== 'connect') {
    const hasAck = localStorage.getItem('clapclip_copyright_ack') === 'true';
    const ackCheckbox = document.getElementById('copyright-ack-checkbox');
    const ackGroup = document.getElementById('copyright-ack-group');

    if (!hasAck && (!ackCheckbox || !ackCheckbox.checked)) {
      if (ackGroup) ackGroup.classList.remove('hidden');
      showToast('Please confirm: "I own this content or have permission to upload it."', 'error', 6000);
      return;
    }

    if (ackCheckbox && ackCheckbox.checked) {
      localStorage.setItem('clapclip_copyright_ack', 'true');
    }

    if (!isServerOnline) {
      showToast('Server is offline. Clip saved locally, but YouTube upload cannot proceed.', 'error', 4500);
      return;
    }

    await uploadToYouTubeChannel(clipData, channelId, playlistId);
  } else if (channelId === 'none') {
    // Automatically trigger local clip download when saving to library
    await downloadClip(clipData.videoId, clipData.startTime, clipData.endTime, clipData.title, saveClipBtn);
  }
}

// Render library list
function renderLibrary(query = '') {
  const clips = query ? searchClips(query) : getClips();

  // Show/Hide global clear button & state
  const allClips = getClips();
  if (allClips.length > 0) {
    clearAllLibraryBtn.classList.remove('hidden');
    clearAllLibraryBtn.disabled = false;
  } else {
    clearAllLibraryBtn.disabled = true;
    clearAllLibraryBtn.classList.add('hidden');
  }

  // Update counter pill
  const counterEl = document.getElementById('library-counter');
  if (counterEl) {
    counterEl.textContent = `${clips.length} Clip${clips.length === 1 ? '' : 's'}`;
  }
  const drawerCounter = document.getElementById('drawer-counter-badge');
  if (drawerCounter) {
    drawerCounter.textContent = clips.length;
  }
  const bottomNavCounter = document.getElementById('bottom-nav-counter-badge');
  if (bottomNavCounter) {
    bottomNavCounter.textContent = clips.length;
  }

  // Handle empty state
  if (clips.length === 0) {
    savedClipsContainer.innerHTML = '';
    savedClipsContainer.appendChild(libraryEmptyState);
    libraryEmptyState.classList.remove('hidden');
    return;
  }

  libraryEmptyState.classList.add('hidden');
  savedClipsContainer.innerHTML = '';

  clips.forEach(clip => {
    const card = document.createElement('div');
    card.className = 'saved-clip-card';
    card.dataset.id = clip.id;

    // Click handler to load the clip
    card.addEventListener('click', (e) => {
      // Don't trigger if user is clicking action buttons inside the card
      if (e.target.closest('.btn-action') || e.target.closest('svg') || e.target.closest('button')) {
        return;
      }
      loadSavedClip(clip);
    });

    const duration = clip.endTime - clip.startTime;
    const safeVideoId = /^[a-zA-Z0-9_-]{11}$/.test(clip.videoId || '') ? clip.videoId : '';
    const thumbnail = safeVideoId ? `https://img.youtube.com/vi/${safeVideoId}/mqdefault.jpg` : '';

    // Render escaped tag badges (XSS-safe)
    const tagsHtml = (clip.tags || []).map(tag => `<span class="clip-tag">#${escapeHtml(tag)}</span>`).join('');
    const safeTitle = escapeHtml(clip.title);
    const safeVideoTitle = escapeHtml(clip.videoTitle);

    card.innerHTML = `
      <div class="clip-thumbnail-wrapper">
        <img class="clip-thumbnail" src="${thumbnail}" alt="Thumbnail">
        <div class="clip-thumb-play-overlay">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="6 4 20 12 6 20 6 4"></polygon>
          </svg>
        </div>
        <span class="clip-duration-badge">${duration.toFixed(1)}s</span>
      </div>
      <div class="clip-card-details">
        <div class="clip-card-header">
          <div class="clip-card-title" title="${safeTitle}">${safeTitle}</div>
        </div>
        <div class="clip-card-meta" title="${safeVideoTitle}">${safeVideoTitle}</div>
        <div class="clip-tags-row">${tagsHtml}</div>
        <div class="clip-card-actions">
          <button class="btn btn-icon-only btn-action download-clip-btn" title="Download MP4">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
          </button>
          <button class="btn btn-icon-only btn-action share-clip-btn" title="Share Clip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="18" cy="5" r="3"></circle>
              <circle cx="6" cy="12" r="3"></circle>
              <circle cx="18" cy="19" r="3"></circle>
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
              <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
            </svg>
          </button>
          <button class="btn btn-icon-only btn-action edit-clip-btn" title="Edit Metadata">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
          <button class="btn btn-icon-only btn-action delete-clip-btn" title="Delete Clip">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
              <line x1="10" y1="11" x2="10" y2="17"></line>
              <line x1="14" y1="11" x2="14" y2="17"></line>
            </svg>
          </button>
        </div>
      </div>
    `;

    // Hook events inside the list items
    card.querySelector('.download-clip-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = card.querySelector('.download-clip-btn');
      downloadClip(clip.videoId, clip.startTime, clip.endTime, clip.title, btn);
    });
    card.querySelector('.share-clip-btn').addEventListener('click', () => showShareModal(clip));
    card.querySelector('.edit-clip-btn').addEventListener('click', () => startEditingClip(clip));
    card.querySelector('.delete-clip-btn').addEventListener('click', () => handleDeleteClip(clip.id));

    savedClipsContainer.appendChild(card);
  });
}

// Load a saved clip back into player and settings
function loadSavedClip(clip) {
  urlInput.value = `https://www.youtube.com/watch?v=${clip.videoId}`;
  
  // Check if it is the same video, if so just seek and set boundaries
  if (activePlayer && activePlayer.currentVideoId === clip.videoId) {
    updateStartTime(clip.startTime);
    updateEndTime(clip.endTime);
    activePlayer.seekTo(clip.startTime);
    activePlayer.play();
    
    // Fill out form in case they want to modify it
    clipTitleInput.value = clip.title;
    clipNotesInput.value = clip.description;
    clipTagsInput.value = clip.tags.join(', ');
    editingClipId = clip.id;
  } else {
    // Load new video first, then apply ranges
    loadVideo(clip.videoId, () => {
      updateStartTime(clip.startTime);
      updateEndTime(clip.endTime);
      activePlayer.seekTo(clip.startTime);
      activePlayer.play();
      
      clipTitleInput.value = clip.title;
      clipNotesInput.value = clip.description;
      clipTagsInput.value = clip.tags.join(', ');
      editingClipId = clip.id;
    });
  }
}

// Setup form for editing
function startEditingClip(clip) {
  loadSavedClip(clip);
  // Smooth scroll user to metadata form card
  saveFormCard.scrollIntoView({ behavior: 'smooth' });
}

// Delete Action
async function handleDeleteClip(id) {
  const confirmed = await showConfirmDialog('Delete Saved Clip', 'Are you sure you want to delete this clip from your media library?', 'Delete', true);
  if (confirmed) {
    deleteClip(id);
    if (editingClipId === id) {
      editingClipId = null;
      clipTitleInput.value = (currentVideoDetails && `Clip from ${currentVideoDetails.title}`) || '';
      clipNotesInput.value = '';
      clipTagsInput.value = '';
    }
    renderLibrary(librarySearchInput.value);
    showToast('Clip deleted from library', 'info', 2500);
  }
}

// Clear all clips
async function handleClearAllLibrary() {
  const allClips = getClips();
  if (allClips.length === 0) return;

  const confirmed = await showConfirmDialog(
    'Clear Entire Library',
    'Are you sure you want to delete ALL clips from your library? This cannot be undone.',
    'Clear All',
    true
  );
  if (confirmed) {
    clearAllClips();
    try {
      await fetch(apiUrl('/api/clips'), { method: 'DELETE', credentials: 'include' });
    } catch (e) {
      console.warn('Failed to clear server clip files:', e);
    }
    // Clean demo url params if any so refresh doesn't restore demo clips
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('demo')) {
        url.searchParams.delete('demo');
        window.history.replaceState({}, document.title, url.pathname + (url.search ? url.search : ''));
      }
    } catch (e) {}

    editingClipId = null;
    renderLibrary();
    showToast('Media bin cleared', 'info', 2500);
  }
}

// Display sharing URLs
function showShareModal(clip) {
  const origin = window.location.origin + window.location.pathname;
  const videoId = clip.videoId;
  const start = clip.startTime.toFixed(1);
  const end = clip.endTime.toFixed(1);
  const titleEnc = encodeURIComponent(clip.title);

  // App link
  const appLink = `${origin}?v=${videoId}&start=${start}&end=${end}&title=${titleEnc}`;
  shareAppLinkInput.value = appLink;

  // YT Direct link
  // Direct clip playback on YouTube embeds requires: loop=1, playlist=VIDEO_ID, start=START_SEC, end=END_SEC
  const ytLink = `https://www.youtube.com/embed/${videoId}?start=${Math.floor(clip.startTime)}&end=${Math.ceil(clip.endTime)}&autoplay=1&loop=1&playlist=${videoId}`;
  shareYtLinkInput.value = ytLink;

  shareModal.classList.remove('hidden');
}

function hideShareModal() {
  shareModal.classList.add('hidden');
  
  // Clear copy buttons styles
  copyButtons.forEach(btn => {
    btn.classList.remove('copied');
    btn.querySelector('span').textContent = 'Copy';
  });
}

// Copy sharing URLs to clipboard
async function handleCopyLink(event) {
  const btn = event.currentTarget;
  const targetId = btn.dataset.target;
  const inputEl = document.getElementById(targetId);

  if (!inputEl) return;

  try {
    await navigator.clipboard.writeText(inputEl.value);
    btn.classList.add('copied');
    btn.querySelector('span').textContent = 'Copied!';
    
    // Revert back after 2 seconds
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.querySelector('span').textContent = 'Copy';
    }, 2000);
  } catch (err) {
    console.error('Failed to copy to clipboard:', err);
    showToast('Failed to copy. Please copy the text manually from the input field.', 'error');
  }
}

// ==========================================
// YouTube API & OAuth Upload Feature
// ==========================================

let connectedChannels = [];

let isServerOAuthConfigured = false;

// Initialize and load saved OAuth secrets
async function initYouTubeIntegration() {
  const savedClientId = localStorage.getItem('clapclip_google_client_id');
  const savedClientSecret = localStorage.getItem('clapclip_google_client_secret');

  if (savedClientId) oauthClientId.value = savedClientId;
  if (savedClientSecret) oauthClientSecret.value = savedClientSecret;

  // Check server configuration
  try {
    const configRes = await fetch(apiUrl('/api/config'), { credentials: 'include' });
    if (configRes.ok) {
      const configData = await configRes.json();
      isServerOAuthConfigured = !!configData.hasEnvCredentials;
    }
  } catch (err) {
    console.error('Failed to load server configuration:', err);
  }

  // Toggle UI elements in modal based on configuration
  const banner = document.getElementById('oauth-status-banner');
  const inputs = document.getElementById('oauth-credentials-inputs');
  const desc = document.getElementById('oauth-modal-description');
  const redirectUriCode = document.getElementById('oauth-redirect-uri-code');

  // Dynamically populate authorized redirect URI code block from server or window origin
  if (redirectUriCode) {
    let resolvedRedirectUri = `${window.location.origin}/api/callback`;
    try {
      const versionRes = await fetch(apiUrl('/api/version'), { credentials: 'include' });
      if (versionRes.ok) {
        const versionData = await versionRes.json();
        if (versionData.redirectUri) {
          resolvedRedirectUri = versionData.redirectUri;
        }
      }
    } catch (e) {
      // Fallback gracefully to window.location.origin + '/api/callback'
    }
    redirectUriCode.textContent = resolvedRedirectUri;
  }

  if (isServerOAuthConfigured) {
    if (banner) banner.classList.remove('hidden');
    if (inputs) inputs.classList.add('hidden');
    if (desc) desc.classList.add('hidden');
  } else {
    if (banner) banner.classList.add('hidden');
    if (inputs) inputs.classList.remove('hidden');
    if (desc) desc.classList.remove('hidden');
  }

  // Load connected channels from DB
  loadConnectedChannels();
}

// Switch view tabs
function switchTab(tabId) {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    if (btn.dataset.tab === tabId) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  });

  document.querySelectorAll('.tab-pane').forEach(pane => {
    if (pane.id === tabId) {
      pane.classList.add('active-pane');
    } else {
      pane.classList.remove('active-pane');
    }
  });

  const viewLabel = document.getElementById('current-view-label');
  if (viewLabel) {
    viewLabel.textContent = tabId === 'dashboard-tab' ? 'YouTube Dashboard' : 'Studio Workspace';
  }

  if (drawerController) {
    drawerController.closeDrawer();
  }

  if (tabId === 'dashboard-tab') {
    loadConnectedChannels();
    loadUploadLogs();
  }
}

// Retrieve connected channels list from server
async function loadConnectedChannels() {
  try {
    const res = await fetch(apiUrl('/api/channels'), { credentials: 'include' });
    if (!res.ok) throw new Error('Failed to retrieve channels from server.');
    connectedChannels = await res.json();
    
    populateChannelsDropdown();
    renderChannelsDashboardGrid();
  } catch (err) {
    console.error('Error loading channels:', err);
  }
}

// Populate the channels dropdown select input
function populateChannelsDropdown() {
  uploadChannelSelect.innerHTML = `
    <option value="none">Local Library Only (No Upload)</option>
  `;

  connectedChannels.forEach(channel => {
    const opt = document.createElement('option');
    opt.value = channel.channelId;
    opt.textContent = channel.channelName;
    uploadChannelSelect.appendChild(opt);
  });

  const connectOpt = document.createElement('option');
  connectOpt.value = 'connect';
  connectOpt.textContent = '+ Connect New Channel...';
  uploadChannelSelect.appendChild(connectOpt);
}

// Render connected channels grid cards on dashboard tab
function renderChannelsDashboardGrid() {
  const grid = document.getElementById('channels-list-grid');
  if (!grid) return;

  if (connectedChannels.length === 0) {
    grid.innerHTML = `
      <div class="channels-empty-state">
        <p>No YouTube channels connected yet. Click "+ Connect Channel" above to authorize a channel.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = '';
  connectedChannels.forEach(channel => {
    const card = document.createElement('div');
    card.className = 'channel-dashboard-card';
    card.dataset.id = channel.channelId;

    const statusLabel = channel.status === 'connected' ? 'Connected' : (channel.status === 'expired' ? 'Expired' : 'Needs Reauthorization');
    const badgeClass = channel.status === 'connected' ? 'connected' : (channel.status === 'expired' ? 'expired' : 'needs_reauth');

    const safeAvatar = escapeHtml(safeHttpsUrl(channel.channelAvatar, 'https://via.placeholder.com/48'));
    const safeChannelName = escapeHtml(channel.channelName);

    card.innerHTML = `
      <div class="channel-card-info">
        <img class="channel-card-avatar" src="${safeAvatar}" alt="${safeChannelName}">
        <div class="channel-card-details">
          <span class="channel-card-name" title="${safeChannelName}">${safeChannelName}</span>
          <span class="health-badge ${badgeClass}">${statusLabel}</span>
        </div>
      </div>
      <div class="channel-card-actions">
        <button class="btn btn-secondary sync-playlists-btn">Sync Playlists</button>
        <button class="btn btn-text-danger disconnect-btn">Disconnect</button>
      </div>
    `;

    card.querySelector('.sync-playlists-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const originalText = btn.textContent;
      btn.textContent = 'Syncing...';
      btn.disabled = true;
      try {
        await syncPlaylists(channel.channelId);
        showToast(`Playlists synced successfully for ${channel.channelName}!`, 'success');
      } catch (err) {
        showToast(`Failed to sync playlists: ${err.message}`, 'error');
      } finally {
        btn.textContent = originalText;
        btn.disabled = false;
      }
    });

    card.querySelector('.disconnect-btn').addEventListener('click', async () => {
      const confirmed = await showConfirmDialog('Disconnect YouTube Channel', `Are you sure you want to disconnect channel "${channel.channelName}"?`, 'Disconnect', true);
      if (confirmed) {
        try {
          await disconnectChannel(channel.channelId);
          showToast(`Channel "${channel.channelName}" disconnected`, 'info');
        } catch (err) {
          showToast(`Failed to disconnect channel: ${err.message}`, 'error');
        }
      }
    });

    grid.appendChild(card);
  });
}

// Sync playlists list with server
async function syncPlaylists(channelId) {
  const res = await fetch(apiUrl('/api/playlists/sync'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId }),
    credentials: 'include'
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || 'Server failed to sync playlists.');
  }
  
  if (uploadChannelSelect.value === channelId) {
    await loadPlaylistsForChannel(channelId);
  }
}

// Delete channel from server
async function disconnectChannel(channelId) {
  const res = await fetch(apiUrl('/api/channels/delete'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId }),
    credentials: 'include'
  });
  if (!res.ok) {
    throw new Error('Failed to delete channel from server.');
  }
  
  if (uploadChannelSelect.value === channelId) {
    uploadChannelSelect.value = 'none';
    handleChannelSelectChange();
  }
  
  await loadConnectedChannels();
}

// Load and render upload logs history in dashboard
async function loadUploadLogs() {
  const tbody = document.getElementById('upload-logs-tbody');
  if (!tbody) return;

  try {
    const res = await fetch(apiUrl('/api/uploads'), { credentials: 'include' });
    if (!res.ok) throw new Error('Failed to retrieve logs.');
    const logs = await res.json();

    if (logs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="table-empty-state">No upload history found.</td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = '';
    logs.forEach(log => {
      const dateStr = new Date(log.createdAt).toLocaleString();
      const duration = (log.endTime - log.startTime).toFixed(1);
      
      let statusHtml = '';
      if (log.status === 'completed') {
        statusHtml = `<span class="status-badge completed">Completed</span>`;
      } else if (log.status === 'failed') {
        statusHtml = `<span class="status-badge failed error-cell" data-error="${escapeHtml(log.errorMessage || 'Unknown error')}">Failed</span>`;
      } else if (log.status === 'uploading') {
        statusHtml = `<span class="status-badge uploading">Uploading</span>`;
      } else {
        statusHtml = `<span class="status-badge pending">Pending</span>`;
      }

      const playlistTitleText = escapeHtml(log.playlistTitle || 'No Playlist');
      const safeYtId = /^[a-zA-Z0-9_-]{11}$/.test(log.youtubeVideoId || '') ? log.youtubeVideoId : '';
      
      const actionHtml = safeYtId
        ? `<a href="https://www.youtube.com/watch?v=${safeYtId}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-icon-only" title="Watch on YouTube" style="width:28px;height:28px;border-radius:6px;display:inline-flex;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
           </a>`
        : '-';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escapeHtml(dateStr)}</td>
        <td>
          <div style="font-weight:600;">${escapeHtml(log.title)}</div>
          <div style="font-size:0.75rem;color:var(--text-muted);">Video: ${escapeHtml(log.videoId)} (${escapeHtml(duration)}s)</div>
        </td>
        <td>${escapeHtml(log.channelName || 'Disconnected Channel')}</td>
        <td>${playlistTitleText}</td>
        <td>${statusHtml}</td>
        <td>${actionHtml}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Error loading uploads:', err);
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="table-empty-state" style="color:var(--danger);">Failed to load upload history logs.</td>
      </tr>
    `;
  }
}

// Format technical errors into short, friendly plain-English messages for users
export function formatUserErrorMessage(err) {
  if (!err) return 'An unexpected error occurred. Please try again.';
  const raw = (typeof err === 'string' ? err : (err.message || err.error || '')).toString();
  const lower = raw.toLowerCase();

  if (
    lower.includes('youtube.com/verify') ||
    lower.includes('15 minutes') ||
    lower.includes('youtube_unverified_length_limit') ||
    lower.includes('videotoolong')
  ) {
    return 'Your YouTube channel must be verified to upload videos longer than 15 minutes — verify at youtube.com/verify.';
  }
  if (
    lower.includes('function_invocation_timeout') ||
    lower.includes('504') ||
    lower.includes('gateway timeout') ||
    lower.includes('ytdlp_timeout') ||
    lower.includes('ffmpeg_timeout') ||
    lower.includes('timed out')
  ) {
    return 'The request timed out while processing a long clip. If you are using Vercel serverless functions, Vercel enforces execution time and response size limits — use the Docker/Railway or local tunnel backend for very long clips.';
  }
  if (lower.includes('channel_reconnect_required') || lower.includes('invalid_grant') || lower.includes('reconnect')) {
    return 'Your YouTube channel connection expired or was revoked. Please tap Reconnect below.';
  }
  if (lower.includes('quotaexceeded') || lower.includes('quota')) {
    return 'YouTube daily upload limit reached for today. Google resets this every 24 hours. Please try again tomorrow.';
  }
  if (lower.includes('sqlite') || lower.includes('constraint') || lower.includes('foreign key')) {
    return 'Database temporary issue. Please try again.';
  }
  if (lower.includes('econnrefused') || lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Could not connect to the ClapClip server. Please check your internet connection.';
  }
  if (lower.includes('insufficientpermissions') || lower.includes('insufficientscope')) {
    return 'ClapClip needs permission to upload to your channel. Please reconnect and check all permissions.';
  }
  if (lower.includes('playlistnotfound')) {
    return 'The selected playlist was not found on your channel. Please refresh your playlists.';
  }

  // Remove technical prefixes and strip raw JSON/code
  let clean = raw.replace(/^Error:\s*/i, '').replace(/^[A-Z_]+:\s*/, '');
  if (!clean.includes('{') && !clean.includes('at ') && clean.length < 150) {
    return clean;
  }

  return 'Operation failed. Please try again.';
}

// Show the upload success card modal
function showUploadSuccessCard(job, clipData) {
  const modal = document.getElementById('upload-success-modal');
  if (!modal) return;

  const titleEl = document.getElementById('upload-success-video-title');
  const playlistRow = document.getElementById('upload-success-playlist-row');
  const playlistNameEl = document.getElementById('upload-success-playlist-name');
  const privacyLabelEl = document.getElementById('upload-success-privacy-label');
  const openBtn = document.getElementById('upload-success-open-btn');

  if (titleEl) {
    titleEl.textContent = job.title || clipData?.title || 'YouTube Clip';
  }

  const plName = job.playlistName || (uploadPlaylistSelect.value && uploadPlaylistSelect.options[uploadPlaylistSelect.selectedIndex]?.text);
  if (playlistRow && plName && !plName.startsWith('No playlist') && !plName.startsWith('+ New')) {
    playlistRow.classList.remove('hidden');
    if (playlistNameEl) playlistNameEl.textContent = plName;
  } else if (playlistRow) {
    playlistRow.classList.add('hidden');
  }

  const privacyVal = document.getElementById('upload-privacy-select')?.value || localStorage.getItem('clapclip_upload_privacy') || 'unlisted';
  if (privacyLabelEl) {
    privacyLabelEl.textContent = privacyVal.charAt(0).toUpperCase() + privacyVal.slice(1);
  }

  if (openBtn && job.videoUrl) {
    openBtn.href = job.videoUrl;
  }

  modal.classList.remove('hidden');
}

let previousPlaylistValue = '';

// Handle changes on YouTube Channel Dropdown select
function handleChannelSelectChange() {
  const val = uploadChannelSelect.value;
  const labelSpan = saveClipBtn.querySelector('span');
  const ackGroup = document.getElementById('copyright-ack-group');
  const previewPill = document.getElementById('channel-connected-preview');
  const avatarImg = document.getElementById('connected-channel-avatar');
  const nameSpan = document.getElementById('connected-channel-name');
  const reconnectBanner = document.getElementById('channel-reconnect-banner');
  const privacyGroup = document.getElementById('privacy-group');

  if (val === 'connect') {
    authModal.classList.remove('hidden');
    uploadChannelSelect.value = 'none';
    playlistGroup.classList.add('hidden');
    if (privacyGroup) privacyGroup.classList.add('hidden');
    if (previewPill) previewPill.classList.add('hidden');
    if (reconnectBanner) reconnectBanner.classList.add('hidden');
    if (ackGroup) ackGroup.classList.add('hidden');
    if (labelSpan) labelSpan.textContent = 'Save Clip to Library';
    saveClipBtn.disabled = false;
    return;
  }

  if (val === 'none') {
    playlistGroup.classList.add('hidden');
    if (privacyGroup) privacyGroup.classList.add('hidden');
    if (previewPill) previewPill.classList.add('hidden');
    if (reconnectBanner) reconnectBanner.classList.add('hidden');
    if (ackGroup) ackGroup.classList.add('hidden');
    if (labelSpan) labelSpan.textContent = 'Save Clip to Library';
    saveClipBtn.disabled = false;
  } else {
    playlistGroup.classList.remove('hidden');
    if (privacyGroup) privacyGroup.classList.remove('hidden');
    if (ackGroup && localStorage.getItem('clapclip_copyright_ack') !== 'true') {
      ackGroup.classList.remove('hidden');
    }
    if (labelSpan) labelSpan.textContent = 'Save & Upload to YouTube';

    // Show connected channel preview (for Brand Account clarity)
    const selectedChannel = connectedChannels.find(c => c.channelId === val);
    if (selectedChannel) {
      if (previewPill) previewPill.classList.remove('hidden');
      if (nameSpan) nameSpan.textContent = selectedChannel.channelName;
      if (avatarImg) avatarImg.src = selectedChannel.channelAvatar || 'https://via.placeholder.com/38';

      // Check if channel status indicates reconnect is required
      if (selectedChannel.status === 'reconnect_required') {
        if (reconnectBanner) reconnectBanner.classList.remove('hidden');
        saveClipBtn.disabled = true;
        if (labelSpan) labelSpan.textContent = 'Reconnect Channel to Upload';
      } else {
        if (reconnectBanner) reconnectBanner.classList.add('hidden');
        saveClipBtn.disabled = false;
      }
    }

    loadPlaylistsForChannel(val);
  }
}

// Load Playlists from YouTube API cache/sync for chosen channel
async function loadPlaylistsForChannel(channelId, forceSync = false) {
  uploadPlaylistSelect.innerHTML = '<option value="">Loading playlists from YouTube...</option>';
  uploadPlaylistSelect.disabled = true;

  try {
    const url = forceSync ? '/api/playlists/sync' : '/api/playlists';
    const res = await fetch(apiUrl(url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId }),
      credentials: 'include'
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      if (errData.error === 'CHANNEL_RECONNECT_REQUIRED' || res.status === 401) {
        const reconnectBanner = document.getElementById('channel-reconnect-banner');
        if (reconnectBanner) reconnectBanner.classList.remove('hidden');
        saveClipBtn.disabled = true;
      }
      throw new Error(errData.message || errData.error || 'Server failed to retrieve playlists.');
    }

    const data = await res.json();
    uploadPlaylistSelect.innerHTML = '';

    // 1. "No playlist" option
    const noPlOpt = document.createElement('option');
    noPlOpt.value = '';
    noPlOpt.textContent = 'No playlist (Upload standalone video)';
    uploadPlaylistSelect.appendChild(noPlOpt);

    // 2. All playlists from channel (including private/unlisted)
    (data.playlists || []).forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      const privacyTag = p.privacy === 'private' ? ' [Private]' : (p.privacy === 'unlisted' ? ' [Unlisted]' : '');
      opt.textContent = `${p.title}${privacyTag}`;
      uploadPlaylistSelect.appendChild(opt);
    });

    // 3. "+ New Playlist" option
    const newPlOpt = document.createElement('option');
    newPlOpt.value = '__new__';
    newPlOpt.textContent = '+ New Playlist...';
    uploadPlaylistSelect.appendChild(newPlOpt);

    uploadPlaylistSelect.disabled = false;
    previousPlaylistValue = uploadPlaylistSelect.value;

  } catch (err) {
    console.error('Failed to load playlists:', err);
    uploadPlaylistSelect.innerHTML = `
      <option value="">No playlist (Upload standalone video)</option>
      <option value="__new__">+ New Playlist...</option>
    `;
    uploadPlaylistSelect.disabled = false;
    showToast(formatUserErrorMessage(err), 'error');
  }
}

// Handle creating a new playlist from the modal
async function handleCreateNewPlaylist() {
  const channelId = uploadChannelSelect.value;
  const input = document.getElementById('new-playlist-title-input');
  const submitBtn = document.getElementById('new-playlist-submit-btn');
  const modal = document.getElementById('new-playlist-modal');
  const title = input ? input.value.trim() : '';

  if (!title) {
    showToast('Please enter a name for the new playlist.', 'error');
    return;
  }

  const originalText = submitBtn.textContent;
  submitBtn.textContent = 'Creating...';
  submitBtn.disabled = true;

  try {
    const privacy = document.getElementById('upload-privacy-select')?.value || 'unlisted';
    const res = await fetch(apiUrl('/api/playlists/create'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId, title, privacyStatus: privacy }),
      credentials: 'include'
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || errData.error || 'Failed to create playlist.');
    }

    const data = await res.json();
    const createdPl = data.playlist;

    // Insert new playlist option before '__new__' option
    const newOpt = document.createElement('option');
    newOpt.value = createdPl.id;
    newOpt.textContent = `${createdPl.title}`;

    const newOptionEl = uploadPlaylistSelect.querySelector('option[value="__new__"]');
    if (newOptionEl) {
      uploadPlaylistSelect.insertBefore(newOpt, newOptionEl);
    } else {
      uploadPlaylistSelect.appendChild(newOpt);
    }

    uploadPlaylistSelect.value = createdPl.id;
    previousPlaylistValue = createdPl.id;

    if (modal) modal.classList.add('hidden');
    showToast(`Created playlist "${createdPl.title}"!`, 'success');

  } catch (err) {
    showToast(formatUserErrorMessage(err), 'error');
  } finally {
    submitBtn.textContent = originalText;
    submitBtn.disabled = false;
  }
}

// Trigger Google OAuth window redirect process
function handleTriggerOAuth() {
  let url = apiUrl('/api/auth');

  if (!isServerOAuthConfigured) {
    const clientId = oauthClientId.value.trim();
    const clientSecret = oauthClientSecret.value.trim();

    if (!clientId || !clientSecret) {
      showToast('Please enter both Client ID and Client Secret.', 'error');
      return;
    }

    localStorage.setItem('clapclip_google_client_id', clientId);
    localStorage.setItem('clapclip_google_client_secret', clientSecret);
    url += (url.includes('?') ? '&' : '?') + `clientId=${clientId}&clientSecret=${clientSecret}`;
  }

  const width = 600;
  const height = 650;
  const left = window.top.outerWidth / 2 + window.top.screenX - width / 2;
  const top = window.top.outerHeight / 2 + window.top.screenY - height / 2;

  window.open(url, 'Google OAuth Authorize', `width=${width},height=${height},left=${left},top=${top}`);
}

// Listen for popup auth messaging completion
function handleOAuthMessage(event) {
  const backendOrigin = API_BASE_URL ? new URL(API_BASE_URL, window.location.origin).origin : null;
  if (event.origin !== window.location.origin && event.origin !== backendOrigin) return;

  if (event.data && event.data.type === 'YOUTUBE_AUTH_SUCCESS') {
    const authData = event.data.data;
    showToast(`Successfully connected: ${authData.channelName}! Syncing playlists...`, 'success', 3500);
    authModal.classList.add('hidden');
    
    loadConnectedChannels().then(() => {
      uploadChannelSelect.value = authData.channelId;
      handleChannelSelectChange();
      // Automatically sync playlists
      loadPlaylistsForChannel(authData.channelId, true).then(() => {
        showToast(`Playlists ready for ${authData.channelName}!`, 'success', 2500);
      });
    });
  }
}

// ==============================================================================
// ASYNCHRONOUS JOB CONTROLLERS, WAKE LOCK, RESILIENCE & PROGRESS ENGINE
// ==============================================================================

// Active Job States
let activeClipJobId = null;
let clipPollInterval = null;
let clipPollTick = null;

let activeUploadJobId = null;
let uploadPollInterval = null;
let uploadPollTick = null;
let lastUploadClipData = null;
let lastUploadChannelId = null;
let lastUploadPlaylistId = null;

// Screen Wake Lock Handler
let wakeLockSentinel = null;
async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    }
  } catch (err) {
    // Wake Lock may not be supported or tab may be backgrounded
  }
}

function releaseWakeLock() {
  if (wakeLockSentinel) {
    try {
      wakeLockSentinel.release().catch(() => {});
    } catch (e) {}
    wakeLockSentinel = null;
  }
}

// Window BeforeUnload Warning strictly during active upload
function beforeUnloadHandler(e) {
  e.preventDefault();
  e.returnValue = 'YouTube upload in progress. Leaving now will cancel the upload.';
  return e.returnValue;
}

function setUploadWarning(active) {
  if (active) {
    window.addEventListener('beforeunload', beforeUnloadHandler);
  } else {
    window.removeEventListener('beforeunload', beforeUnloadHandler);
  }
}

// Disable Cut & Export and Upload buttons during active jobs
function setButtonsActiveJobState(isActive) {
  if (downloadClipBtn) {
    downloadClipBtn.disabled = isActive;
  }
  if (saveClipBtn) {
    saveClipBtn.disabled = isActive;
  }
}

// Cancel active clipping job
async function cancelActiveClipJob() {
  if (clipPollInterval) {
    clearInterval(clipPollInterval);
    clipPollInterval = null;
    clipPollTick = null;
  }
  if (activeClipJobId) {
    try {
      await fetch(apiUrl(`/api/clips/${activeClipJobId}`), { method: 'DELETE', credentials: 'include' });
    } catch (e) { /* ignore */ }
    activeClipJobId = null;
  }
  localStorage.removeItem('clapclip_active_clip_job');
  releaseWakeLock();
  setButtonsActiveJobState(false);
  const progressPanel = document.getElementById('clip-progress-panel');
  if (progressPanel) progressPanel.classList.add('hidden');
}

// Upload Clip to YouTube Channel & Playlist (Asynchronous Job Protocol)
async function uploadToYouTubeChannel(clipData, channelId, playlistId) {
  if (!isServerOnline) {
    showToast('Server is offline, please try again later', 'error', 4000);
    return;
  }

  lastUploadClipData = clipData;
  lastUploadChannelId = channelId;
  lastUploadPlaylistId = playlistId;

  const originalContent = saveClipBtn.innerHTML;
  saveClipBtn.classList.add('loading');
  setButtonsActiveJobState(true);

  const labelSpan = saveClipBtn.querySelector('span');
  if (labelSpan) labelSpan.textContent = 'Uploading to YouTube...';

  const progressPanel = document.getElementById('clip-progress-panel');
  const stageText = document.getElementById('clip-progress-stage-text');
  const percentEl = document.getElementById('clip-progress-percent');
  const barFill = document.getElementById('clip-progress-bar-fill');
  const cancelBtn = document.getElementById('clip-cancel-btn');
  const readyActions = document.getElementById('clip-ready-actions');
  const shareBtn = document.getElementById('clip-share-btn');
  const downloadAgainBtn = document.getElementById('clip-download-again-btn');
  const youtubeLink = document.getElementById('clip-youtube-link');
  const playlistLink = document.getElementById('clip-playlist-link');
  const retryBtn = document.getElementById('clip-retry-btn');
  const spinner = document.getElementById('clip-progress-spinner');

  if (progressPanel) {
    progressPanel.classList.remove('hidden');
    if (stageText) stageText.textContent = 'Preparing video...';
    if (percentEl) percentEl.textContent = '2%';
    if (barFill) barFill.style.width = '2%';
    if (cancelBtn) cancelBtn.classList.add('hidden');
    if (readyActions) readyActions.classList.add('hidden');
    if (shareBtn) shareBtn.classList.add('hidden');
    if (downloadAgainBtn) downloadAgainBtn.classList.add('hidden');
    if (youtubeLink) youtubeLink.classList.add('hidden');
    if (playlistLink) playlistLink.classList.add('hidden');
    if (retryBtn) retryBtn.classList.add('hidden');
    if (spinner) spinner.classList.remove('hidden');
  }

  acquireWakeLock();
  setUploadWarning(true);

  try {
    const privacyEl = document.getElementById('upload-privacy-select');
    const chosenPrivacy = privacyEl?.value || localStorage.getItem('clapclip_upload_privacy') || 'unlisted';

    const payload = {
      jobId: activeClipJobId || undefined,
      v: activePlayer ? activePlayer.currentVideoId : (clipData.videoId || undefined),
      start: clipData.startTime,
      end: clipData.endTime,
      title: clipData.title,
      description: clipData.description,
      playlistId: (playlistId && playlistId !== 'none') ? playlistId : undefined,
      channelId: channelId,
      privacyStatus: chosenPrivacy
    };

    const res = await fetch(apiUrl('/api/uploads'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'include'
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const uploadErr = new Error(errData.message || errData.error || 'Server failed to start upload.');
      uploadErr.code = errData.error;
      uploadErr.details = errData.details || null;
      throw uploadErr;
    }

    const data = await res.json();
    const uploadId = data.uploadId;
    activeUploadJobId = uploadId;
    localStorage.setItem('clapclip_active_upload_job', JSON.stringify({ uploadId, clipData, channelId, playlistId }));

    await pollUploadStatus(uploadId, clipData, channelId, playlistId);

  } catch (err) {
    console.error('YouTube upload initiation error:', err);
    setUploadWarning(false);
    releaseWakeLock();
    setButtonsActiveJobState(false);
    localStorage.removeItem('clapclip_active_upload_job');

    const friendlyError = formatUserErrorMessage(err);

    if (spinner) spinner.classList.add('hidden');
    if (stageText) stageText.textContent = friendlyError;
    if (readyActions) readyActions.classList.remove('hidden');
    if (retryBtn) {
      retryBtn.classList.remove('hidden');
      retryBtn.onclick = () => {
        retryBtn.classList.add('hidden');
        uploadToYouTubeChannel(clipData, channelId, playlistId);
      };
    }

    if (err.code === 'CHANNEL_RECONNECT_REQUIRED' || (err.message && (err.message.toLowerCase().includes('reconnect') || err.message.toLowerCase().includes('invalid_grant')))) {
      const banner = document.getElementById('channel-reconnect-banner');
      if (banner) banner.classList.remove('hidden');
      showToast(
        'Your YouTube connection expired.',
        'error',
        12000,
        err.details,
        {
          actionButton: {
            text: 'Reconnect Channel',
            onClick: () => document.getElementById('auth-modal')?.classList.remove('hidden')
          }
        }
      );
    } else {
      showToast(friendlyError, 'error', 8000, err.details);
    }
  } finally {
    saveClipBtn.classList.remove('loading');
    saveClipBtn.innerHTML = originalContent;
    uploadChannelSelect.value = 'none';
    playlistGroup.classList.add('hidden');
    const ackGroup = document.getElementById('copyright-ack-group');
    if (ackGroup) ackGroup.classList.add('hidden');
    if (labelSpan) labelSpan.textContent = 'Save Clip to Library';
  }
}

// Poll Asynchronous YouTube Upload Status
function pollUploadStatus(uploadId, clipData, channelId, playlistId) {
  return new Promise((resolve, reject) => {
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 10;

    const progressPanel = document.getElementById('clip-progress-panel');
    const stageText = document.getElementById('clip-progress-stage-text');
    const percentEl = document.getElementById('clip-progress-percent');
    const barFill = document.getElementById('clip-progress-bar-fill');
    const readyActions = document.getElementById('clip-ready-actions');
    const youtubeLink = document.getElementById('clip-youtube-link');
    const playlistLink = document.getElementById('clip-playlist-link');
    const retryBtn = document.getElementById('clip-retry-btn');
    const spinner = document.getElementById('clip-progress-spinner');

    uploadPollTick = async () => {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);
        let statusRes;

        try {
          statusRes = await fetch(apiUrl(`/api/uploads/${uploadId}/status`), {
            signal: controller.signal,
            credentials: 'include'
          });
        } catch (netErr) {
          consecutiveFailures++;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            clearInterval(uploadPollInterval);
            uploadPollInterval = null;
            uploadPollTick = null;
            return reject(new Error('Connection lost: 5 consecutive upload status requests failed.'));
          }
          return;
        } finally {
          clearTimeout(timeout);
        }

        if (!statusRes.ok) {
          consecutiveFailures++;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            clearInterval(uploadPollInterval);
            uploadPollInterval = null;
            uploadPollTick = null;
            const errData = await statusRes.json().catch(() => ({}));
            const err = new Error(errData.message || 'Upload status check failed.');
            err.details = errData.details;
            return reject(err);
          }
          return;
        }

        consecutiveFailures = 0;
        const job = await statusRes.json();

        // Update UI
        if (stageText) stageText.textContent = job.stage || 'Uploading to YouTube...';
        if (percentEl) percentEl.textContent = `${Math.round(job.progress || 0)}%`;
        if (barFill) barFill.style.width = `${Math.max(2, Math.min(100, job.progress || 2))}%`;

        if (job.status === 'completed') {
          clearInterval(uploadPollInterval);
          uploadPollInterval = null;
          uploadPollTick = null;
          activeUploadJobId = null;

          setUploadWarning(false);
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_upload_job');

          if (percentEl) percentEl.textContent = '100%';
          if (barFill) barFill.style.width = '100%';
          if (stageText) stageText.textContent = 'Upload complete!';
          if (spinner) spinner.classList.add('hidden');
          if (readyActions) readyActions.classList.remove('hidden');

          if (youtubeLink && job.videoUrl) {
            youtubeLink.href = job.videoUrl;
            youtubeLink.classList.remove('hidden');
          }
          if (playlistLink && job.playlistUrl) {
            playlistLink.href = job.playlistUrl;
            playlistLink.classList.remove('hidden');
          }

          loadUploadLogs();

          // Show dedicated foolproof upload success modal
          showUploadSuccessCard(job, clipData);

          const toastLinks = [];
          if (job.videoUrl) {
            toastLinks.push({ text: 'View on YouTube', href: job.videoUrl, color: 'var(--color-orange)' });
          }
          if (job.playlistUrl) {
            toastLinks.push({ text: 'Open playlist', href: job.playlistUrl, color: 'var(--color-blue)' });
          }
          showToast('Successfully uploaded to YouTube!', 'success', 10000, null, { links: toastLinks });
          resolve();

        } else if (job.status === 'failed') {
          clearInterval(uploadPollInterval);
          uploadPollInterval = null;
          uploadPollTick = null;
          activeUploadJobId = null;

          setUploadWarning(false);
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_upload_job');

          const friendlyError = formatUserErrorMessage(job.error);

          if (spinner) spinner.classList.add('hidden');
          if (stageText) stageText.textContent = friendlyError;
          if (readyActions) readyActions.classList.remove('hidden');
          if (retryBtn) {
            retryBtn.classList.remove('hidden');
            retryBtn.onclick = () => {
              retryBtn.classList.add('hidden');
              uploadToYouTubeChannel(clipData, channelId, playlistId);
            };
          }

          if (job.error && (job.error.toLowerCase().includes('reconnect') || job.error.toLowerCase().includes('invalid_grant'))) {
            const banner = document.getElementById('channel-reconnect-banner');
            if (banner) banner.classList.remove('hidden');
          }

          showToast(friendlyError, 'error', 8000);
          const err = new Error(friendlyError);
          err.details = job.details;
          reject(err);
        }
      } catch (err) {
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          clearInterval(uploadPollInterval);
          uploadPollInterval = null;
          uploadPollTick = null;
          reject(err);
        }
      }
    };

    uploadPollInterval = setInterval(uploadPollTick, 1000);
    uploadPollTick();
  });
}

// Poll Asynchronous Clipping Job Status
function pollClipStatus(jobId, start, end, title, button = null) {
  return new Promise((resolve, reject) => {
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 10;
    const isLongClip = (Number(end) - Number(start)) >= 300;

    const progressPanel = document.getElementById('clip-progress-panel');
    const stageText = document.getElementById('clip-progress-stage-text');
    const percentEl = document.getElementById('clip-progress-percent');
    const barFill = document.getElementById('clip-progress-bar-fill');
    const cancelBtn = document.getElementById('clip-cancel-btn');
    const readyActions = document.getElementById('clip-ready-actions');
    const shareBtn = document.getElementById('clip-share-btn');
    const downloadAgainBtn = document.getElementById('clip-download-again-btn');
    const spinner = document.getElementById('clip-progress-spinner');

    clipPollTick = async () => {
      try {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), 30000);
        let statusRes;

        try {
          statusRes = await fetch(apiUrl(`/api/clips/${jobId}/status`), { signal: controller.signal, credentials: 'include' });
        } catch (netErr) {
          consecutiveFailures++;
          console.warn(`[ClipPoll] Status network failure (${netErr.message}). Consecutive failures: ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}`);
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            clearInterval(clipPollInterval);
            clipPollInterval = null;
            clipPollTick = null;
            releaseWakeLock();
            setButtonsActiveJobState(false);
            localStorage.removeItem('clapclip_active_clip_job');
            return reject(new Error('Connection lost while checking clip status. Please verify the server is running and try again.'));
          }
          return;
        } finally {
          clearTimeout(fetchTimeout);
        }

        if (!statusRes.ok) {
          if (statusRes.status === 504 || statusRes.status === 408) {
            consecutiveFailures++;
            if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
              clearInterval(clipPollInterval);
              clipPollInterval = null;
              clipPollTick = null;
              releaseWakeLock();
              setButtonsActiveJobState(false);
              localStorage.removeItem('clapclip_active_clip_job');
              return reject(new Error('Gateway timeout (HTTP 504) while processing a long clip. Vercel serverless functions have strict execution time limits — use Docker/Railway or a local tunnel for long clips.'));
            }
            return;
          }
          consecutiveFailures++;
          console.warn(`[ClipPoll] Status HTTP ${statusRes.status}. Consecutive failures: ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}`);
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            clearInterval(clipPollInterval);
            clipPollInterval = null;
            clipPollTick = null;
            releaseWakeLock();
            setButtonsActiveJobState(false);
            localStorage.removeItem('clapclip_active_clip_job');
            const errData = await statusRes.json().catch(() => ({}));
            const err = new Error(errData.message || `Job status check failed (HTTP ${statusRes.status}).`);
            err.details = errData.details;
            return reject(err);
          }
          return;
        }

        // Successful status response - reset consecutive network/HTTP failures
        consecutiveFailures = 0;

        const job = await statusRes.json();

        // Update stage text, percentage number, and progress bar (no fixed time abort for long clips)
        if (stageText) {
          const baseStage = job.stage || (isLongClip ? 'Processing long clip…' : 'Processing clip...');
          if (isLongClip && job.status !== 'ready' && !baseStage.toLowerCase().includes('processing long clip')) {
            stageText.textContent = `Processing long clip… ${baseStage}`;
          } else {
            stageText.textContent = baseStage;
          }
        }
        if (percentEl) percentEl.textContent = `${Math.round(job.progress || 0)}%`;
        if (barFill) barFill.style.width = `${Math.max(5, Math.min(100, job.progress || 10))}%`;

        if (job.status === 'ready') {
          clearInterval(clipPollInterval);
          clipPollInterval = null;
          clipPollTick = null;
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_clip_job');

          if (percentEl) percentEl.textContent = '100%';
          if (barFill) barFill.style.width = '100%';
          if (stageText) stageText.textContent = 'Clip ready!';
          if (spinner) spinner.classList.add('hidden');
          if (cancelBtn) cancelBtn.classList.add('hidden');
          if (readyActions) readyActions.classList.remove('hidden');

          // Direct signed download URL
          let directDownloadUrl = apiUrl(`/api/clips/${jobId}/file`);
          try {
            const linkRes = await fetch(apiUrl(`/api/clips/${jobId}/file-link`), { credentials: 'include' });
            if (linkRes.ok) {
              const linkData = await linkRes.json();
              if (linkData.downloadUrl) {
                directDownloadUrl = linkData.downloadUrl;
              }
            }
          } catch (linkErr) {
            console.warn('Could not fetch signed file link, using fallback route:', linkErr);
          }

          const s = Math.floor(Number(start) || 0);
          const e = Math.ceil(Number(end) || 0);
          const downloadFilename = `${(title || 'clip').replace(/[^a-zA-Z0-9_\-\. ]/g, '_').replace(/\s+/g, '_')}_${s}-${e}.mp4`;

          // Function to trigger attachment download
          const triggerFileDownload = () => {
            const a = document.createElement('a');
            a.href = directDownloadUrl;
            a.download = downloadFilename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          };

          // Wire up "Download again" button
          if (downloadAgainBtn) {
            downloadAgainBtn.classList.remove('hidden');
            downloadAgainBtn.onclick = () => triggerFileDownload();
          }

          // Check if Web Share API with File support is available (e.g. iPhone / Safari)
          let canShareFile = false;
          try {
            if (navigator.canShare && typeof File !== 'undefined') {
              const probeFile = new File([''], 'test.mp4', { type: 'video/mp4' });
              canShareFile = Boolean(navigator.canShare({ files: [probeFile] }));
            }
          } catch (e) {
            canShareFile = false;
          }

          if (canShareFile && shareBtn) {
            shareBtn.classList.remove('hidden');
            shareBtn.onclick = async () => {
              try {
                shareBtn.disabled = true;
                const btnSpan = shareBtn.querySelector('span');
                if (btnSpan) btnSpan.textContent = 'Saving...';
                const fileRes = await fetch(directDownloadUrl);
                const blob = await fileRes.blob();
                const fileObj = new File([blob], downloadFilename, { type: 'video/mp4' });
                await navigator.share({
                  files: [fileObj],
                  title: title || 'Clip'
                });
                showToast('Saved clip successfully!', 'success');
              } catch (shareErr) {
                if (shareErr.name !== 'AbortError') {
                  console.warn('Web Share failed, downloading file instead:', shareErr);
                  triggerFileDownload();
                }
              } finally {
                shareBtn.disabled = false;
                const btnSpan = shareBtn.querySelector('span');
                if (btnSpan) btnSpan.textContent = 'Save to Photos';
              }
            };
          } else {
            // Desktop & Android: Trigger automatic download immediately
            triggerFileDownload();
          }

          showToast('Clip ready and downloading!', 'success');
          resolve();

        } else if (job.status === 'failed') {
          clearInterval(clipPollInterval);
          clipPollInterval = null;
          clipPollTick = null;
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_clip_job');
          if (progressPanel) progressPanel.classList.add('hidden');
          const err = new Error(job.error || 'Video clipping failed.');
          err.details = job.details;
          reject(err);

        } else if (job.status === 'cancelled') {
          clearInterval(clipPollInterval);
          clipPollInterval = null;
          clipPollTick = null;
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_clip_job');
          if (progressPanel) progressPanel.classList.add('hidden');
          resolve();
        }
      } catch (pollErr) {
        consecutiveFailures++;
        console.warn(`[ClipPoll] Unexpected polling exception (${pollErr.message}). Consecutive failures: ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}`);
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          clearInterval(clipPollInterval);
          clipPollInterval = null;
          clipPollTick = null;
          releaseWakeLock();
          setButtonsActiveJobState(false);
          localStorage.removeItem('clapclip_active_clip_job');
          reject(pollErr);
        }
      }
    };

    // Poll every 1s while active
    clipPollInterval = setInterval(clipPollTick, 1000);
    clipPollTick();
  });
}

// Handle triggering local clip download from Vite backend
async function downloadClip(videoId, start, end, title, button) {
  if (!videoId) return;

  if (!isServerOnline) {
    showToast('Server is offline, please try again later', 'error', 4000);
    setServerOnlineState(false);
    return;
  }

  const clipDurationSec = Math.max(0, Number(end) - Number(start));
  const isLongClip = clipDurationSec >= 300;

  const originalContent = button.innerHTML;
  button.classList.add('loading');
  setButtonsActiveJobState(true);

  const textSpan = button.querySelector('span');
  if (textSpan) {
    textSpan.textContent = isLongClip ? 'Processing long clip…' : 'Processing...';
  }

  const progressPanel = document.getElementById('clip-progress-panel');
  const stageText = document.getElementById('clip-progress-stage-text');
  const percentEl = document.getElementById('clip-progress-percent');
  const barFill = document.getElementById('clip-progress-bar-fill');
  const cancelBtn = document.getElementById('clip-cancel-btn');
  const readyActions = document.getElementById('clip-ready-actions');
  const shareBtn = document.getElementById('clip-share-btn');
  const downloadAgainBtn = document.getElementById('clip-download-again-btn');
  const youtubeLink = document.getElementById('clip-youtube-link');
  const playlistLink = document.getElementById('clip-playlist-link');
  const retryBtn = document.getElementById('clip-retry-btn');
  const spinner = document.getElementById('clip-progress-spinner');

  if (progressPanel) {
    progressPanel.classList.remove('hidden');
    if (stageText) stageText.textContent = isLongClip ? 'Processing long clip… This may take a few minutes.' : 'Initializing clipping job...';
    if (percentEl) percentEl.textContent = '2%';
    if (barFill) barFill.style.width = '2%';
    if (cancelBtn) cancelBtn.classList.remove('hidden');
    if (readyActions) readyActions.classList.add('hidden');
    if (shareBtn) shareBtn.classList.add('hidden');
    if (downloadAgainBtn) downloadAgainBtn.classList.add('hidden');
    if (youtubeLink) youtubeLink.classList.add('hidden');
    if (playlistLink) playlistLink.classList.add('hidden');
    if (retryBtn) retryBtn.classList.add('hidden');
    if (spinner) spinner.classList.remove('hidden');
  }

  acquireWakeLock();

  if (cancelBtn) {
    cancelBtn.onclick = async () => {
      await cancelActiveClipJob();
      button.classList.remove('loading');
      setButtonsActiveJobState(false);
      button.innerHTML = originalContent;
      showToast('Clipping job cancelled.', 'info');
    };
  }

  try {
    let jobId = null;
    try {
      const createRes = await fetch(apiUrl('/api/clips'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          v: videoId,
          start: start.toFixed(1),
          end: end.toFixed(1),
          title: title || 'clip'
        }),
        credentials: 'include'
      });

      if (createRes.ok) {
        const createData = await createRes.json();
        jobId = createData.jobId;
        activeClipJobId = jobId;
        localStorage.setItem('clapclip_active_clip_job', JSON.stringify({ jobId, videoId, start, end, title }));
      } else {
        if (createRes.status === 504 || createRes.status === 408) {
          const timeoutErr = new Error('The request timed out on the server or proxy (HTTP ' + createRes.status + '). Vercel serverless functions enforce execution time and response size limits — use Docker/Railway or a local tunnel for very long clips.');
          timeoutErr.isTimeout = true;
          throw timeoutErr;
        }
        const errData = await createRes.json().catch(() => ({}));
        if (createRes.status === 400) {
          const err = new Error(errData.message || errData.error || 'Invalid clip parameters.');
          err.details = errData.details || null;
          throw err;
        }
      }
    } catch (createErr) {
      if (createErr.isTimeout || createErr.details || (createErr.message && createErr.message.includes('exceeds'))) {
        throw createErr;
      }
      console.warn('POST /api/clips failed, attempting fallback to /api/download...', createErr);
    }

    // Fallback to legacy GET /api/download if /api/clips not available (no fixed fetch timeout)
    if (!jobId) {
      if (stageText) stageText.textContent = isLongClip ? 'Processing long clip… Please keep this tab open.' : 'Downloading directly...';
      const fallbackUrl = apiUrl(`/api/download?v=${videoId}&start=${start.toFixed(1)}&end=${end.toFixed(1)}&title=${encodeURIComponent(title)}`);
      const fallbackRes = await fetch(fallbackUrl, { credentials: 'include' });
      if (!fallbackRes.ok) {
        if (fallbackRes.status === 504 || fallbackRes.status === 408) {
          throw new Error('The download timed out on the server or proxy (HTTP ' + fallbackRes.status + '). Vercel serverless functions enforce execution time and response size limits — use Docker/Railway or a local tunnel for very long clips.');
        }
        const errorData = await fallbackRes.json().catch(() => ({}));
        const dlErr = new Error(errorData.message || errorData.error || 'Server failed to download clip.');
        dlErr.details = errorData.details || null;
        throw dlErr;
      }

      const blob = await fallbackRes.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `${title.replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(downloadUrl);

      if (progressPanel) progressPanel.classList.add('hidden');
      releaseWakeLock();
      setButtonsActiveJobState(false);
      return;
    }

    // Poll /api/clips/:jobId/status every 1s
    await pollClipStatus(jobId, start, end, title, button);

  } catch (err) {
    console.error('Download failed:', err);
    releaseWakeLock();
    setButtonsActiveJobState(false);
    localStorage.removeItem('clapclip_active_clip_job');
    if (progressPanel) progressPanel.classList.add('hidden');
    if (err.message && (err.message.includes('fetch') || err.message.includes('Failed to fetch') || err.message.includes('NetworkError'))) {
      setServerOnlineState(false);
    }
    showToast(`Download Error: ${err.message}`, 'error', 8000, err.details);
  } finally {
    button.classList.remove('loading');
    setButtonsActiveJobState(false);
    button.innerHTML = originalContent;
  }
}

// Resumes any active in-flight jobs across page refresh / app switches
function resumeActiveJobs() {
  try {
    const rawClip = localStorage.getItem('clapclip_active_clip_job');
    if (rawClip) {
      const info = JSON.parse(rawClip);
      if (info && info.jobId) {
        console.log(`[Resume] Resuming active clipping job: ${info.jobId}`);
        activeClipJobId = info.jobId;
        const progressPanel = document.getElementById('clip-progress-panel');
        if (progressPanel) progressPanel.classList.remove('hidden');
        acquireWakeLock();
        setButtonsActiveJobState(true);
        pollClipStatus(info.jobId, info.start, info.end, info.title).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('Error reading clip job from localStorage:', e);
  }

  try {
    const rawUp = localStorage.getItem('clapclip_active_upload_job');
    if (rawUp) {
      const info = JSON.parse(rawUp);
      if (info && info.uploadId) {
        console.log(`[Resume] Resuming active YouTube upload job: ${info.uploadId}`);
        activeUploadJobId = info.uploadId;
        const progressPanel = document.getElementById('clip-progress-panel');
        if (progressPanel) progressPanel.classList.remove('hidden');
        acquireWakeLock();
        setUploadWarning(true);
        setButtonsActiveJobState(true);
        pollUploadStatus(info.uploadId, info.clipData, info.channelId, info.playlistId).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('Error reading upload job from localStorage:', e);
  }
}

// Immediate status poll on visibilitychange -> visible
function initVisibilityWatcher() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (activeClipJobId && clipPollTick) {
        clipPollTick();
      }
      if (activeUploadJobId && uploadPollTick) {
        uploadPollTick();
      }
    }
  });
}

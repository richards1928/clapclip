let apiCallbacks = [];
let apiLoaded = false;

/**
 * Dynamically loads the YouTube Iframe Player API and resolves with the YT global object.
 */
export function loadYouTubeAPI() {
  return new Promise((resolve) => {
    if (window.YT && window.YT.Player) {
      resolve(window.YT);
      return;
    }
    
    apiCallbacks.push(resolve);
    
    if (apiLoaded) return;
    apiLoaded = true;

    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    const firstScriptTag = document.getElementsByTagName('script')[0];
    firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);

    tag.onerror = () => {
      apiLoaded = false;
      const error = new Error('Failed to load YouTube iframe API. Check your network or ad-blocker.');
      const cbs = [...apiCallbacks];
      apiCallbacks = [];
      cbs.forEach((cb) => {
        if (typeof cb === 'function') {
          // Resolve with null so caller can handle gracefully
          cb(null);
        }
      });
    };

    // Global callback required by YouTube script
    window.onYouTubeIframeAPIReady = () => {
      const cbs = [...apiCallbacks];
      apiCallbacks = [];
      cbs.forEach((cb) => cb(window.YT));
    };
  });
}

/**
 * Extract YouTube video ID from various URL formats
 * Supports standard, share links, embed URLs, and Shorts
 */
export function extractVideoId(url) {
  if (!url || typeof url !== 'string') return null;

  // Clean URL trim
  const trimmed = url.trim();

  // Fallback if user entered a bare 11-character YouTube video ID
  if (trimmed.length === 11 && /^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  // Strict hostname allowlist: only accept youtube.com / youtu.be URLs (blocks file://, internal IPs, other sites)
  let parsed;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(candidate);
  } catch (e) {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const allowedHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be'];
  if (!allowedHosts.includes(host)) {
    return null;
  }

  let videoId = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    videoId = parsed.pathname.split('/').filter(Boolean)[0] || null;
  } else {
    const vParam = parsed.searchParams.get('v');
    if (vParam) {
      videoId = vParam;
    } else {
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0].toLowerCase())) {
        videoId = segments[1];
      }
    }
  }

  return videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : null;
}

export class ClipPlayer {
  constructor(containerId, options = {}) {
    this.containerId = containerId;
    this.player = null;
    this.currentVideoId = null;
    this.startTime = 0;
    this.endTime = 0;
    this.isLooping = true;
    this.pollInterval = null;
    
    // Callbacks
    this.onReadyCb = options.onReady || (() => {});
    this.onStateChangeCb = options.onStateChange || (() => {});
    this.onTimeUpdateCb = options.onTimeUpdate || (() => {});
    this.onErrorCb = options.onError || (() => {});
  }

  async init(videoId) {
    this.currentVideoId = videoId;
    const YT = await loadYouTubeAPI();
    if (!YT || !YT.Player) {
      const err = new Error('YouTube Player API unavailable. Check internet connection or ad-blocker.');
      this.onErrorCb(err);
      return;
    }
    
    return new Promise((resolve) => {
      // If player already exists, load video instead of re-instantiating
      if (this.player) {
        this.player.loadVideoById({
          videoId: videoId,
          startSeconds: this.startTime
        });
        resolve(this.player);
        return;
      }

      this.player = new YT.Player(this.containerId, {
        height: '100%',
        width: '100%',
        videoId: videoId,
        playerVars: {
          autoplay: 0,
          controls: 1, // Keep native controls for better UX
          rel: 0,
          showinfo: 0,
          iv_load_policy: 3,
          modestbranding: 1
        },
        events: {
          onReady: (event) => {
            this.startPolling();
            this.onReadyCb(event);
            resolve(this.player);
          },
          onStateChange: (event) => {
            this.handleStateChange(event);
          },
          onError: (event) => {
            this.onErrorCb(event);
          }
        }
      });
    });
  }

  handleStateChange(event) {
    const state = event.data;
    
    // YT.PlayerState definitions:
    // UNSTARTED = -1, ENDED = 0, PLAYING = 1, PAUSED = 2, BUFFERING = 3, CUED = 5
    if (state === 1) { // PLAYING
      this.startPolling();
    } else {
      this.stopPolling();
    }
    
    this.onStateChangeCb(state);
  }

  startPolling() {
    this.stopPolling();
    this.pollInterval = setInterval(() => {
      if (!this.player || typeof this.player.getCurrentTime !== 'function') return;
      
      const currentTime = this.player.getCurrentTime();
      this.onTimeUpdateCb(currentTime);

      // Check boundaries
      if (this.endTime > 0 && currentTime >= this.endTime) {
        if (this.isLooping && !this.previewingEnd) {
          this.seekTo(this.startTime);
        } else {
          this.pause();
          if (this.previewingEnd) {
            this.previewingEnd = false;
            // Stop cleanly at newEnd without jumping to startTime
            this.seekTo(this.endTime);
          } else {
            this.seekTo(this.startTime);
          }
        }
      }
    }, 100);
  }

  stopPolling() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  setClipRange(start, end, options = {}) {
    this.startTime = Math.max(0, start);
    this.endTime = end;
    
    // If preventSeekToStart is enabled, never jump back to start frame
    if (options && options.preventSeekToStart) {
      return;
    }

    // If current player time is outside new boundaries, adjust it
    if (this.player && typeof this.player.getCurrentTime === 'function') {
      const cur = this.player.getCurrentTime();
      if (cur < this.startTime || (this.endTime > 0 && cur > this.endTime)) {
        this.seekTo(this.startTime);
      }
    }
  }

  /**
   * Dedicated preview for Sync Out adjustments:
   * Seeks to Math.max(start, newEnd - 2) and plays, stopping cleanly at newEnd.
   */
  previewEndTime(newEnd, startTime) {
    this.endTime = newEnd;
    this.previewingEnd = true;
    const seekTarget = Math.max(startTime, newEnd - 2);
    this.seekTo(seekTarget);
    this.play();
  }

  setLoop(enabled) {
    this.isLooping = enabled;
  }

  play() {
    if (this.player && typeof this.player.playVideo === 'function') {
      this.player.playVideo();
    }
  }

  pause() {
    if (this.player && typeof this.player.pauseVideo === 'function') {
      this.player.pauseVideo();
    }
  }

  seekTo(seconds) {
    if (this.player && typeof this.player.seekTo === 'function') {
      this.player.seekTo(seconds, true);
    }
  }

  getCurrentTime() {
    if (this.player && typeof this.player.getCurrentTime === 'function') {
      return this.player.getCurrentTime();
    }
    return 0;
  }

  getDuration() {
    if (this.player && typeof this.player.getDuration === 'function') {
      return this.player.getDuration();
    }
    return 0;
  }

  getVideoData() {
    if (this.player && typeof this.player.getVideoData === 'function') {
      return this.player.getVideoData();
    }
    return null;
  }

  destroy() {
    this.stopPolling();
    if (this.player && typeof this.player.destroy === 'function') {
      this.player.destroy();
      this.player = null;
    }
  }
}

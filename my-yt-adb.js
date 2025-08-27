// ==UserScript==
// @name         my yt adb 8 (supports return yt dislike)
// @namespace    http://tampermonkey.net/
// @version      2.3
// @description  Targeted sanitizing of YT player/next JSON; minimal DOM hiding
// @match        *://*.youtube.com/*
// @match        *://youtube.com/*
// @run-at       document-start
// @grant        unsafeWindow
// @noframes
// @downloadURL https://raw.githubusercontent.com/st4aab/youtube-adblock-with-RYD/main/my-yt-adb.js
// @updateURL   https://raw.githubusercontent.com/st4aab/youtube-adblock-with-RYD/main/my-yt-adb.js
// ==/UserScript==

(function () {
  'use strict';
  const uw = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (uw.__YT_ADBLOCK_PATCH__) return;
  uw.__YT_ADBLOCK_PATCH__ = true;

  const CONFIG = {
    SPEED_THROUGH: false, // safer default; set true later if you want(if black-box)
    MAX_SPEED: 16,
    SWEEP_MS: 2000,
    HIDE_ENFORCEMENT_OVERLAY: false, // start false to avoid black-box edge cases
  };

  const PLAYERISH = /\/youtubei\/v1\/(player|next)([/?#]|$)/i;
  const AD_KEYS = new Set([
    'adPlacements','adBreaks','playerAds','adSlots','adParams','adSafetyReason',
    'adSlotLoggingUrls','adVideoId','adTag','ad3_module','vastAds','preroll','midroll','postroll'
  ]);

  function isObj(v){ return v && typeof v === 'object'; }

  // Clean only clearly ad-related fields; do NOT remove unrelated config
  function cleansePlayerJson(root) {
    if (!isObj(root)) return root;

    // Most responses have a "playerResponse" or are the player response itself
    const targets = [];
    if (isObj(root.playerResponse)) targets.push(root.playerResponse);
    targets.push(root);

    for (const obj of targets) {
      // delete top-level ad arrays/objects if present
      for (const k of Object.keys(obj)) {
        if (!AD_KEYS.has(k)) continue;
        const v = obj[k];
        if (Array.isArray(v)) obj[k] = [];
        else if (isObj(v)) delete obj[k];
        else obj[k] = null;
      }
      // nested common spots
      if (isObj(obj.adPlacements)) obj.adPlacements = [];
      if (Array.isArray(obj.adPlacements)) obj.adPlacements = [];
      if (Array.isArray(obj.playerAds)) obj.playerAds = [];
      if (Array.isArray(obj.adBreaks)) obj.adBreaks = [];
    }
    return root;
  }

  // 1) Earliest globals (watch page embeds these before scripts run)
  try {
    for (const name of ['ytInitialPlayerResponse','ytInitialData']) {
      let _v;
      Object.defineProperty(uw, name, {
        configurable: true,
        get(){ return _v; },
        set(v){ _v = cleansePlayerJson(v); }
      });
    }
  } catch {}

  // 2) ytcfg.set sometimes carries ad config — scrub ad fields if present
  try {
  const wrapCfg = (cfg) => {
    if (!cfg || typeof cfg.set !== 'function') return cfg;
    const orig = cfg.set;
    cfg.set = function (o) {
      try { o = cleansePlayerJson(o); } catch {}
      return orig.call(this, o);
    };
    return cfg;
  };

  if (uw.ytcfg) {
    uw.ytcfg = wrapCfg(uw.ytcfg);
  } else {
    Object.defineProperty(uw, 'ytcfg', {
      configurable: true,
      get() { return undefined; },
      set(v) {
        try { v = wrapCfg(v); } catch {}
        Object.defineProperty(uw, 'ytcfg', { value: v, writable: true, configurable: true });
      }
    });
  }
} catch {}

  // 3) Targeted fetch patch (composable, plays nice with RYD)
(function hookFetchComposable() {
  // uses existing PLAYERISH and cleansePlayerJson in this file

  async function sanitizeResponse(resp) {
    try {
      const clone = resp.clone();
      const data = await clone.json();
      const clean = cleansePlayerJson(data);
      const headers = new Headers(resp.headers);
      if (!/application\/json/i.test(headers.get('content-type') || '')) {
        headers.set('content-type', 'application/json; charset=UTF-8');
      }
      const body = new Blob([JSON.stringify(clean)], { type: headers.get('content-type') });
      return new Response(body, { status: resp.status, statusText: resp.statusText, headers });
    } catch {
      return resp; // never break playback if parsing fails
    }
  }

  // Keep wrapping whatever currently is (or later becomes) window.fetch
  let current = uw.fetch;

  function wrapped(fn) {
    return function (...args) {
      const url = String(args[0]?.url || args[0] || '');
      const p = fn.apply(this, args);
      if (!PLAYERISH.test(url)) return p;
      return p.then((r) => sanitizeResponse(r));
    };
  }

  // Getter/setter so if RYD (or others) replaces fetch later, we still wrap it.
  Object.defineProperty(uw, 'fetch', {
    configurable: true,
    get() { return wrapped(current); },
    set(v) { current = v; },
  });
})();

  // 4) Targeted XHR patch for /youtubei/v1/{player,next}
  try {
    const _open = uw.XMLHttpRequest.prototype.open;
    const _send = uw.XMLHttpRequest.prototype.send;
    uw.XMLHttpRequest.prototype.open = function (m, url, ...rest) {
      this.__isPlayerish = PLAYERISH.test(String(url || ''));
      return _open.call(this, m, url, ...rest);
    };
    uw.XMLHttpRequest.prototype.send = function (...a) {
      if (this.__isPlayerish) {
        this.addEventListener('readystatechange', () => {
          if (this.readyState !== 4) return;
          try {
            const txt = String(this.responseText || '');
            const data = uw.JSON.parse(txt);
            const clean = uw.JSON.stringify(cleansePlayerJson(data));
            try { Object.defineProperty(this,'responseText',{value:clean}); } catch {}
            try { Object.defineProperty(this,'response',{value:clean}); } catch {}
          } catch {}
        });
      }
      return _send.apply(this, a);
    };
  } catch {}

  // 5) Minimal CSS hiding (no enforcement overlay by default)
  const style = document.createElement('style');
  style.textContent = `
/* ad UI */
.ytp-ad-module,.ytp-ad-overlay-container,.video-ads,.ytp-ad-image-overlay,#player-ads,
ytd-ad-slot-renderer,ytd-companion-slot-renderer,ytd-display-ad-renderer,
ytd-promoted-sparkles-web-renderer,.ytd-in-feed-ad-layout-renderer,
.ad-container,.ad-div,.advertisement,#ad_creative_,
[data-ad="true"],[data-ad*="true"]{display:none !important;visibility:hidden !important;}
${CONFIG.HIDE_ENFORCEMENT_OVERLAY ? `
ytd-enforcement-message-view-model,ytd-enforcement-message-renderer,tp-yt-iron-overlay-backdrop{
  display:none !important;visibility:hidden !important;
}` : ''}
`;
  document.documentElement.appendChild(style);

  // 6) Skip button + (optional) speed-through
  function sweep() {
    const movie = document.getElementById('movie_player');
    const video = document.querySelector('video');
    if (!movie) return;

    const skip = document.querySelector('.ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-skip-ad-button');
    if (skip && skip.offsetParent !== null) skip.click();

    if (!video) return;
    const ad = movie.classList.contains('ad-showing');
    if (ad && CONFIG.SPEED_THROUGH) {
      if (video.playbackRate < 2) video.playbackRate = CONFIG.MAX_SPEED;
      if (video.currentTime === 0) video.play().catch(() => { try { movie.click(); } catch {} });
    } else if (video.playbackRate > 2) {
      video.playbackRate = 1;
    }
  }

  // watch the player's class for ad state + SPA events
  (function watch() {
    const attach = () => {
      const p = document.getElementById('movie_player');
      if (!p) return false;
      new MutationObserver(sweep).observe(p, { attributes: true, attributeFilter: ['class'] });
      return true;
    };
    if (!attach()) {
      let tries = 0; const t = setInterval(() => { if (attach() || ++tries > 20) clearInterval(t); }, 500);
    }
    uw.addEventListener('yt-navigate-finish', sweep);
    uw.addEventListener('yt-page-data-updated', sweep);
    setInterval(sweep, CONFIG.SWEEP_MS);
  })();
})();

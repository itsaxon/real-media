/*
 * GENERATE — controller for the local image generator.
 *
 * The browser never sees an API key: every request goes through the local proxy,
 * and provider objects only ever expose `keyPresent` (a boolean) plus an env var name.
 * Images and parameters stay in this browser; history is kept in IndexedDB, capped at 20.
 *
 * HTTP, DOM ids and i18n keys follow the frozen GENERATE contract. Missing nodes are
 * tolerated while index.html is being rebuilt by another worker.
 */
(() => {
  'use strict';

  const I18N = window.REAL_MEDIA_I18N || { tx: (key) => key, lang: 'en' };
  const tx = (key, vars) => I18N.tx(key, vars);
  const REDUCE = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
  const JOB_KEY = 'realmedia.gen.job';
  const PREF_KEY = 'realmedia.gen.prefs';
  const DB_NAME = 'realmedia-generate';
  const DB_STORE = 'history';
  const HISTORY_MAX = 20;
  const POLL_MS = 900;
  const COUNT_MAX = 4;
  // Mirrors server LIMITS.maxConcurrentJobs; the status bar shows n/6.
  const MAX_ACTIVE_JOBS = 6;
  const MIN_SHEET_CELLS = 21;
  const MAX_PROMPT = 8000;
  const MAX_REF_IMAGES = 4;
  const MAX_REF_BYTES = 8 * 1024 * 1024;
  const MAX_REF_EDGE = 2048;
  // Contact-sheet cells can reach ~220 CSS px and are viewed at dpr 2, so a
  // 360px thumb was being upscaled. 1280px covers the cell at any dpr.
  const THUMB_MAX_EDGE = 1280;
  const THUMB_QUALITY = 0.88;
  // Gallery sync thumbs: the site's derived files use 960 / 480 long edges at q82.
  const SYNC_THUMB_MD = 960;
  const SYNC_THUMB_SM = 480;
  const SYNC_THUMB_QUALITY = 0.82;
  const PROMPT_HEIGHT_KEY = 'realmedia.gen.promptHeight';
  const PROTOCOLS = ['ark-images', 'openai-images'];
  // Custom providers must supply exact sizes to the server. When the compact
  // "model-id, model-id" form is used, these common 1K cells keep it usable;
  // the model list also accepts the full JSON form when a provider differs.
  const CUSTOM_FALLBACK_SIZES = [
    { ratio: '1:1', tier: '1K', width: 1024, height: 1024 },
    { ratio: '4:3', tier: '1K', width: 1152, height: 864 },
    { ratio: '3:4', tier: '1K', width: 864, height: 1152 },
    { ratio: '16:9', tier: '1K', width: 1360, height: 765 },
    { ratio: '9:16', tier: '1K', width: 765, height: 1360 },
  ];
  const ERR_KEY = {
    KEY_MISSING: 'errKeyMissing',
    AUTH_FAILED: 'errAuth',
    QUOTA_EXCEEDED: 'errQuota',
    CONTENT_BLOCKED: 'errBlocked',
    TIMEOUT: 'errTimeout',
    RATE_LIMITED: 'errRate',
    SPEND_LIMIT: 'errSpend',
    PROVIDER_ERROR: 'errProvider',
    BAD_REQUEST: 'errBadRequest',
  };

  const EL_IDS = {
    newSession: 'gen-new',
    settingsOpen: 'gen-settings-open',
    keystate: 'gen-keystate',
    sheet: 'gen-sheet',
    refs: 'gen-refs',
    status: 'gen-status',
    model: 'gen-model',
    modelChip: 'gen-model-chip',
    modelMenu: 'gen-model-menu',
    modelName: 'gen-model-current',
    prompt: 'gen-prompt',
    promptCount: 'gen-prompt-count',
    promptPaste: 'gen-prompt-paste',
    promptClear: 'gen-prompt-clear',
    promptFromWork: 'gen-prompt-from-work',
    refDock: 'gen-ref-dock',
    refList: 'gen-ref-list',
    refClear: 'gen-ref-clear',
    refInput: 'gen-ref-input',
    grip: 'gen-grip',
    negativeWrap: 'gen-negative-wrap',
    negative: 'gen-negative',
    ratio: 'gen-ratio',
    tier: 'gen-tier',
    quality: 'gen-quality',
    sizeReadout: 'gen-size-readout',
    count: 'gen-count',
    countMinus: 'gen-count-minus',
    countPlus: 'gen-count-plus',
    costUnit: 'gen-cost-unit',
    costTotal: 'gen-cost-total',
    submit: 'gen-submit',
    cancel: 'gen-cancel',
    composer: 'gen-composer',
    advancedToggle: 'gen-advanced-toggle',
    jobs: 'gen-jobs',
    progress: 'gen-progress',
    elapsed: 'gen-elapsed',
    error: 'gen-error',
    errorMsg: 'gen-error-msg',
    retry: 'gen-retry',
    lightbox: 'gen-lightbox',
    lbImage: 'gen-lb-image',
    lbMeta: 'gen-lb-meta',
    metaModel: 'gen-meta-model',
    metaSize: 'gen-meta-size',
    metaTime: 'gen-meta-time',
    metaCost: 'gen-meta-cost',
    lbDownload: 'gen-lb-download',
    lbCopy: 'gen-lb-copy',
    lbFill: 'gen-lb-fill',
    lbUseRef: 'gen-lb-use-ref',
    lbAgain: 'gen-lb-again',
    lbPrev: 'gen-lb-prev',
    lbNext: 'gen-lb-next',
    lbDelete: 'gen-lb-delete',
    lbSync: 'gen-lb-sync',
    lbClose: 'gen-lb-close',
    drawer: 'gen-drawer',
    drawerClose: 'gen-drawer-close',
    drawerKey: 'gen-drawer-key',
    spendLimit: 'gen-spend-limit',
    spendUsed: 'gen-spend-used',
    confirm: 'gen-confirm',
    confirmCancel: 'gen-confirm-cancel',
    confirmDelete: 'gen-confirm-delete',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  // Sync-to-gallery icon: two circular arrows chasing head-to-tail. One glyph
  // for both the grid key and the lightbox action. The presentation attributes
  // size the lightbox copy (13px, stroke 1.6); the grid key's own CSS keeps its
  // 11px rendering. Same viewBox / round caps language as the site's other icons.
  const SYNC_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"/></svg>';

  let dbPromise = null;

  function openDB() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('no-indexeddb'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          const store = db.createObjectStore(DB_STORE, { keyPath: 'id', autoIncrement: true });
          store.createIndex('ts', 'ts');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexeddb'));
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  }

  function requestResult(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function historyRows() {
    try {
      const db = await openDB();
      const rows = await requestResult(db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll());
      return (rows || []).sort((a, b) => (b.ts || 0) - (a.ts || 0));
    } catch (_) {
      return [];
    }
  }

  async function historyAddMany(records) {
    const list = (Array.isArray(records) ? records : [records]).filter(Boolean);
    if (!list.length) return historyRows();
    try {
      const db = await openDB();
      const tx = db.transaction(DB_STORE, 'readwrite');
      const store = tx.objectStore(DB_STORE);
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('indexeddb'));
        tx.onabort = () => reject(tx.error || new Error('indexeddb'));
      });
      const adds = list.map((record) => store.add(record));
      const rowsRequest = store.getAll();
      await Promise.all(adds.map((request) => requestResult(request)));
      const rows = (await requestResult(rowsRequest))
        .sort((a, b) => (b.ts || 0) - (a.ts || 0));
      rows.slice(HISTORY_MAX).forEach((row) => store.delete(row.id));
      await done;
      return rows.slice(0, HISTORY_MAX);
    } catch (_) {
      return null;
    }
  }

  async function historyClearAll() {
    try {
      const db = await openDB();
      await requestResult(db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).clear());
      return true;
    } catch (_) {
      return false;
    }
  }

  async function historyDeleteMany(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => id != null);
    if (!list.length) return historyRows();
    try {
      const db = await openDB();
      const transaction = db.transaction(DB_STORE, 'readwrite');
      const store = transaction.objectStore(DB_STORE);
      const done = new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error('indexeddb'));
        transaction.onabort = () => reject(transaction.error || new Error('indexeddb'));
      });
      list.forEach((id) => store.delete(id));
      await done;
      return historyRows();
    } catch (_) {
      return null;
    }
  }

  function readPrefs() {
    try {
      const value = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (_) {
      return {};
    }
  }

  function safeSession(key, value) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch (_) { /* private mode */ }
  }

  function readSession(key) {
    try { return sessionStorage.getItem(key); } catch (_) { return null; }
  }

  function errKey(code) {
    return ERR_KEY[code] || 'errProvider';
  }

  function errText(err) {
    const code = typeof err === 'string' ? err : err && err.code;
    return tx(errKey(code));
  }

  function safeErrorDetail(value) {
    let text = String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]{6,}/gi, 'Bearer [redacted]');
    text = text.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-[redacted]');
    text = text.replace(/\b(api[_-]?key|access[_-]?key|secret|token)\s*[:=]\s*["']?[^"'\s,;]{6,}/gi, '$1=[redacted]');
    if (text.length > 400) text = `${text.slice(0, 400)}…`;
    return text;
  }

  function money(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    const rounded = Math.round(num * 1000) / 1000;
    return `¥${rounded.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
  }

  function duration(ms) {
    const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  // The clock is text first: at contact-sheet scale a 5x7 dot numeral is texture,
  // not information. The four 3px LEDs next to it tick once per second as
  // decoration; the mono text carries the whole meaning by itself.
  const ELAPSED_PIPS = 4;
  const MOTION_QUERY = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const reducedMotion = () => REDUCE || !!(MOTION_QUERY && MOTION_QUERY.matches);

  function paintElapsed(node, ms) {
    if (!node) return;
    const label = duration(ms);
    const text = $('.gen-cell__elapsed-text', node);
    const target = text || node;
    if (target.textContent !== label) target.textContent = label;
    if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
    const pips = $('.gen-cell__pips', node);
    if (!pips) return;
    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const step = reducedMotion() ? -1 : seconds % ELAPSED_PIPS;
    const value = String(step);
    if (pips.dataset.step !== value) pips.dataset.step = value;
  }

  function cellNo(number) {
    return `G-${String(Math.max(1, Number(number) || 1)).padStart(3, '0')}`;
  }

  function normalizeSize(size) {
    if (!size) return null;
    const width = Number(size.width);
    const height = Number(size.height);
    if (!(width > 0 && height > 0) || !size.ratio || !size.tier) return null;
    const normalized = {
      ratio: String(size.ratio),
      tier: String(size.tier),
      width,
      height,
    };
    if (Object.prototype.hasOwnProperty.call(size, 'unitPriceCny')) {
      normalized.unitPriceCny = size.unitPriceCny == null || !Number.isFinite(Number(size.unitPriceCny))
        ? null
        : Number(size.unitPriceCny);
    }
    return normalized;
  }

  function normalizeModel(model) {
    if (!model || !model.id) return null;
    const id = String(model.id).trim();
    if (!id || id.length > 120 || /[\s]/.test(id)) return null;
    return {
      id,
      label: String(model.label || id),
      async: !!model.async,
      supportsNegative: !!model.supportsNegative,
      qualities: Array.isArray(model.qualities) ? model.qualities.map(String).filter(Boolean) : [],
      defaultQuality: model.defaultQuality ? String(model.defaultQuality) : null,
      sizes: (Array.isArray(model.sizes) ? model.sizes : []).map(normalizeSize).filter(Boolean),
      unitPriceCny: model.unitPriceCny == null || !Number.isFinite(Number(model.unitPriceCny))
        ? null
        : Number(model.unitPriceCny),
    };
  }

  function normalizeProvider(provider) {
    if (!provider || !provider.id) return null;
    return {
      id: String(provider.id),
      label: String(provider.label || provider.id),
      billing: provider.billing === 'custom' ? provider.billing : 'metered',
      envVar: String(provider.envVar || ''),
      keyPresent: !!provider.keyPresent,
      protocol: PROTOCOLS.includes(provider.protocol) ? provider.protocol : (provider.protocol || 'openai-images'),
      baseUrl: String(provider.baseUrl || ''),
      editable: provider.editable !== false,
      models: (Array.isArray(provider.models) ? provider.models : []).map(normalizeModel).filter(Boolean),
    };
  }

  function normalizeSpend(spend) {
    const cny = Number(spend && spend.cny);
    const limitCny = Number(spend && spend.limitCny);
    return {
      cny: Number.isFinite(cny) ? cny : 0,
      limitCny: Number.isFinite(limitCny) ? limitCny : 0,
    };
  }

  async function api(path, options = {}) {
    const { method = 'GET', body, signal } = options;
    const init = { method, headers: { Accept: 'application/json' }, signal };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw { code: 'PROVIDER_ERROR', message: '' };
    }
    let data = null;
    try {
      const type = res.headers.get('content-type') || '';
      data = type.includes('json') ? await res.json() : await res.text();
    } catch (_) {
      data = null;
    }
    const error = data && typeof data === 'object' ? data.error : null;
    if (!res.ok) {
      throw {
        code: (error && error.code) || 'PROVIDER_ERROR',
        message: (error && error.message) || '',
        status: res.status,
      };
    }
    if (data == null) throw { code: 'PROVIDER_ERROR', message: '' };
    return data;
  }

  async function makeThumb(url) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || !blob.size) return null;
      if (!('createImageBitmap' in window)) return blob;
      const bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        if (bitmap.close) bitmap.close();
        return blob;
      }
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      if (bitmap.close) bitmap.close();
      return await new Promise((resolve) => {
        canvas.toBlob((thumb) => resolve(thumb || blob), 'image/webp', THUMB_QUALITY);
      });
    } catch (_) {
      return null;
    }
  }

  function blobDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('read-failed'));
      reader.readAsDataURL(blob);
    });
  }

  /** Draw one canvas, encode WebP, then release the canvas immediately. */
  function webpThumbDataUrl(bitmap, maxEdge) {
    return new Promise((resolve, reject) => {
      const longEdge = Math.max(bitmap.width, bitmap.height);
      if (!longEdge) {
        reject(new Error('empty-bitmap'));
        return;
      }
      const scale = maxEdge / longEdge;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        reject(new Error('no-canvas'));
        return;
      }
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      canvas.toBlob((blob) => {
        canvas.width = 0;
        canvas.height = 0;
        if (!blob) {
          reject(new Error('encode-failed'));
          return;
        }
        blobDataUrl(blob).then(resolve, reject);
      }, 'image/webp', SYNC_THUMB_QUALITY);
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
      area.remove();
      return ok;
    }
  }

  function toast(message, isError) {
    if (window.RealMedia && typeof window.RealMedia.toast === 'function') {
      window.RealMedia.toast(message, isError);
    }
  }

  // The PROMPT grid is built once during page start, so a newly synced work is
  // not in the DOM yet. Never reload under the user: wait until PROMPT opens.
  let galleryNeedsRefresh = false;

  // works.js is served with max-age=3600. Warm it with a cache-bypassing fetch
  // before reloading, otherwise the new work is missing from the fresh page.
  async function reloadAfterGallerySync() {
    try {
      await fetch('works.js', { cache: 'reload' });
    } catch (_) { /* reload anyway; the next navigation can retry */ }
    location.reload();
  }

  function createController(root) {
    const els = {};
    const listeners = new AbortController();
    const thumbUrls = new Map();
    const prefs = readPrefs();
    let dbClosed = false;
    let mounted = true;
    let failureSeq = 0;
    let jobSeq = 0;
    let refSeq = 0;
    let gripDrag = null;
    let promptWarnAt = 0;
    const deletedKeys = new Set();
    const thumbUpgrades = new Set();

    const state = {
      providers: [],
      spend: { cny: 0, limitCny: 0 },
      providerId: prefs.providerId || null,
      modelId: prefs.modelId || null,
      ratio: prefs.ratio || null,
      tier: prefs.tier || null,
      quality: prefs.quality || null,
      width: null,
      height: null,
      count: clamp(Math.round(Number(prefs.count)) || 1, 1, COUNT_MAX),
      promptHeight: 0,
      promptDefaultHeight: 0,
      advancedOpen: false,
      jobs: [],
      refImages: [],
      launching: 0,
      cancelEpoch: 0,
      results: [],
      failures: [],
      tickTimer: 0,
      drawerOpen: false,
      drawerReturn: null,
      history: [],
      // Gallery sync state keyed by `${jobId}:${imageIndex}`.
      synced: Object.create(null),
      syncing: new Set(),
      stale: new Set(),
      lastError: null,
      lastErrorDetail: null,
      prefill: null,
      lightboxOpen: false,
      lightboxItems: [],
      lightboxIndex: -1,
      lightboxReturn: null,
      confirmOpen: false,
      confirmItem: null,
      confirmReturn: null,
      confirmViewInert: false,
    };

    function on(target, type, handler, options) {
      if (!target) return;
      const opts = options === true || options === false
        ? { capture: options, signal: listeners.signal }
        : Object.assign({ signal: listeners.signal }, options || {});
      target.addEventListener(type, handler, opts);
    }

    function setText(el, text) {
      if (el && el.textContent !== text) el.textContent = text;
    }

    function cacheElements() {
      Object.entries(EL_IDS).forEach(([key, id]) => {
        els[key] = document.getElementById(id);
      });
      // updateLightboxSync owns this button's icon + label (and aria-label);
      // keep the i18n innerHTML pass from replacing them on a language switch.
      if (els.lbSync) els.lbSync.removeAttribute('data-i18n');
      els.genView = document.querySelector('[data-view="generate"]');
      els.historyClear = document.getElementById('gen-history-clear');
      const advancedId = els.advancedToggle && els.advancedToggle.getAttribute('aria-controls');
      els.advancedPanel = (advancedId ? document.getElementById(advancedId) : null)
        || document.getElementById('gen-advanced')
        || document.querySelector('[data-gen-advanced]')
        || (els.advancedToggle && $('.gen-advanced__panel, .gen-chip__menu', els.advancedToggle))
        || document.querySelector('.gen-advanced-panel, .gen-advanced-layer, .gen-composer__advanced')
        || (els.negativeWrap
          ? els.negativeWrap.closest('.gen-advanced__panel, .gen-advanced-layer, .gen-advanced-panel')
          : null);
    }

    function currentProvider() {
      return state.providers.find((provider) => provider.id === state.providerId) || null;
    }

    function currentModel() {
      const provider = currentProvider();
      return provider ? provider.models.find((model) => model.id === state.modelId) || null : null;
    }

    function activeCount() {
      return state.jobs.length + state.launching;
    }

    function atCapacity() {
      return activeCount() >= MAX_ACTIVE_JOBS;
    }

    function unitPriceForSelection(model, width, height) {
      if (!model) return null;
      const size = model.sizes.find((item) => (
        item.width === Number(width) && item.height === Number(height)
      ));
      const raw = size && Object.prototype.hasOwnProperty.call(size, 'unitPriceCny')
        ? size.unitPriceCny
        : model.unitPriceCny;
      if (raw == null || !Number.isFinite(Number(raw))) return null;
      return Number(raw);
    }

    function savePrefs() {
      try {
        const data = {
          providerId: state.providerId,
          modelId: state.modelId,
          ratio: state.ratio,
          tier: state.tier,
          quality: state.quality || prefs.quality || null,
          count: state.count,
        };
        Object.assign(prefs, data);
        localStorage.setItem(PREF_KEY, JSON.stringify(data));
      } catch (_) { /* private mode */ }
    }

    function renderProgress(value, element) {
      const progress = clamp(Number(value) || 0, 0, 1);
      const target = element || els.progress;
      if (!target) return;
      if (target.tagName === 'PROGRESS') {
        target.max = 1;
        target.value = progress;
      }
      target.style.setProperty('--p', String(progress));
      target.dataset.progress = String(Math.round(progress * 100));
      target.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    }

    function updateSubmit() {
      if (!els.submit) return;
      const model = currentModel();
      els.submit.disabled = !currentProvider()
        || !model
        || !state.width
        || !state.height;
      els.submit.setAttribute('aria-busy', String(activeCount() > 0));
      els.submit.dataset.atCapacity = String(atCapacity());
      renderStatus();
    }

    function updatePromptCount() {
      const length = (els.prompt && els.prompt.value || '').length;
      const over = length > MAX_PROMPT;
      setText(els.promptCount, `${length} / ${MAX_PROMPT}`);
      if (els.promptCount) els.promptCount.dataset.state = over ? 'over' : '';
      if (els.prompt) els.prompt.setAttribute('aria-invalid', String(over));
      if (over) warnPromptLimit();
    }

    function promptTooLong(value) {
      return String(value != null ? value : (els.prompt ? els.prompt.value : '')).length > MAX_PROMPT;
    }

    function warnPromptLimit() {
      const now = Date.now();
      if (now - promptWarnAt < 1200) return;
      promptWarnAt = now;
      toast(`${tx('genPrompt')} > ${MAX_PROMPT}`, true);
      if (els.prompt) {
        els.prompt.setAttribute('aria-invalid', 'true');
        els.prompt.focus({ preventScroll: true });
      }
    }

    // Height of everything the composer holds besides the textarea itself:
    // grip, prompt row padding/border, meta row, chips, composer padding.
    // Measured instead of hard-coded because the chip row wraps on narrow
    // windows and labels change width with the language.
    function promptChromeHeight() {
      if (!els.composer || !els.prompt) return 0;
      const composer = els.composer.getBoundingClientRect().height;
      const prompt = els.prompt.getBoundingClientRect().height;
      return Math.max(0, Math.round(composer - prompt));
    }

    function promptStatusHeight() {
      const bar = els.status && els.status.closest ? els.status.closest('.gen-statusbar') : null;
      return bar ? Math.round(bar.getBoundingClientRect().height) : 0;
    }

    function promptBounds() {
      const defaultH = Math.max(36, Math.round(state.promptDefaultHeight || 44));
      let cssMin = NaN;
      if (els.composer) {
        cssMin = parseFloat(window.getComputedStyle(els.composer).getPropertyValue('--gen-prompt-min'));
      }
      const min = Math.max(36, Number.isFinite(cssMin) ? cssMin : Math.min(defaultH, 72));
      const viewport = window.innerHeight || document.documentElement.clientHeight || 800;
      // The composer is in an `auto` grid row, so nothing stops it from
      // growing past the 100dvh view under `.gen-view{overflow:hidden}`.
      // Cap the prompt by the space that is actually left once the status
      // row, the composer chrome and a sliver of the contact sheet are paid
      // for; the 50vh/520px design cap still wins on normal screens.
      const sheetMin = clamp(Math.round(viewport * 0.15), 32, 96);
      const room = Math.floor(viewport - promptStatusHeight() - promptChromeHeight() - sheetMin);
      const max = Math.max(min, Math.min(Math.floor(viewport * 0.5), 520, room));
      return { min, max, defaultH: clamp(defaultH, min, max) };
    }

    function promptContentHeight() {
      if (!els.prompt) return 0;
      const style = window.getComputedStyle(els.prompt);
      const border = (parseFloat(style.borderTopWidth) || 0)
        + (parseFloat(style.borderBottomWidth) || 0);
      return Math.ceil(els.prompt.scrollHeight + border);
    }

    function syncGripAria() {
      if (!els.grip) return;
      const { min, max } = promptBounds();
      const value = clamp(Math.round(state.promptHeight || min), min, max);
      els.grip.setAttribute('aria-label', tx('genGripAria'));
      els.grip.setAttribute('aria-orientation', 'horizontal');
      els.grip.setAttribute('aria-valuemin', String(min));
      els.grip.setAttribute('aria-valuemax', String(max));
      els.grip.setAttribute('aria-valuenow', String(value));
      els.grip.setAttribute('aria-valuetext', `${value}px`);
    }

    function applyPromptHeight(height, grow) {
      if (!els.prompt) return;
      const { min, max } = promptBounds();
      let target = clamp(Math.round(Number(height) || state.promptHeight || min), min, max);
      els.prompt.style.maxHeight = `${max}px`;
      els.prompt.style.height = `${target}px`;
      if (grow) {
        const content = promptContentHeight();
        if (content > target) target = clamp(content, min, max);
        els.prompt.style.height = `${target}px`;
      }
      // Always leave the textarea scrollable. Toggling this to `hidden` used
      // to freeze overflowing text: the old check compared scrollHeight with
      // clientHeight in the same task as the height write, but Chrome only
      // updates clientHeight on the next layout pass, so the decision could
      // come out wrong. `auto` draws a scrollbar only when content overflows.
      els.prompt.style.overflowY = 'auto';
      els.prompt.style.overscrollBehavior = 'contain';
      state.promptHeight = target;
      syncGripAria();
    }

    // Typing at the end makes the browser scroll to the caret before the
    // input event runs, i.e. against the previous box height; after a growth
    // the last line can still sit outside the visible box until the next
    // keystroke. Re-assert the bottom on the next frame in that case.
    function revealPromptCaret() {
      const el = els.prompt;
      if (!el || document.activeElement !== el) return;
      if (el.selectionStart !== el.value.length || el.selectionEnd !== el.value.length) return;
      const settle = () => {
        const node = els.prompt;
        if (!node || document.activeElement !== node) return;
        if (node.scrollHeight > node.clientHeight + 1) node.scrollTop = node.scrollHeight;
      };
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(settle);
      else settle();
    }

    function syncPromptHeight(grow) {
      applyPromptHeight(state.promptHeight || state.promptDefaultHeight, grow !== false);
    }

    function savePromptHeight() {
      try {
        localStorage.setItem(PROMPT_HEIGHT_KEY, String(Math.round(state.promptHeight)));
      } catch (_) { /* private mode */ }
    }

    function currentPromptHeight() {
      if (!els.prompt) return state.promptHeight || 0;
      return Math.round(parseFloat(els.prompt.style.height)
        || els.prompt.offsetHeight
        || state.promptHeight
        || 0);
    }

    function initPromptHeight() {
      if (!els.prompt) return;
      if (els.prompt.maxLength !== MAX_PROMPT) els.prompt.maxLength = MAX_PROMPT;
      const computed = Math.round(parseFloat(window.getComputedStyle(els.prompt).height)
        || els.prompt.offsetHeight
        || 44);
      state.promptDefaultHeight = Math.max(36, computed);
      let stored = 0;
      try { stored = Number(localStorage.getItem(PROMPT_HEIGHT_KEY)); } catch (_) { stored = 0; }
      const { min, max, defaultH } = promptBounds();
      const initial = Number.isFinite(stored) && stored > 0
        ? clamp(stored, min, max)
        : defaultH;
      applyPromptHeight(initial, true);
      if (els.grip) {
        if (!els.grip.hasAttribute('role')) els.grip.setAttribute('role', 'separator');
        if (!els.grip.hasAttribute('tabindex')) els.grip.setAttribute('tabindex', '0');
        els.grip.style.touchAction = 'none';
        syncGripAria();
      }
    }

    function inputLengthAfter(data, event) {
      if (!els.prompt) return 0;
      const value = els.prompt.value || '';
      const start = event && Number.isInteger(event.target.selectionStart)
        ? event.target.selectionStart : value.length;
      const end = event && Number.isInteger(event.target.selectionEnd)
        ? event.target.selectionEnd : start;
      return value.length - Math.max(0, end - start) + String(data || '').length;
    }

    function onPromptBeforeInput(event) {
      const type = String(event.inputType || '');
      if (!type.startsWith('insert')) return;
      const data = event.data != null
        ? String(event.data)
        : (event.dataTransfer ? event.dataTransfer.getData('text') : '');
      if (data && inputLengthAfter(data, event) > MAX_PROMPT) {
        event.preventDefault();
        warnPromptLimit();
      }
    }

    function onPromptPaste(event) {
      const items = event.clipboardData && event.clipboardData.items
        ? Array.from(event.clipboardData.items)
        : [];
      const imageFiles = items
        .filter((item) => item && item.kind === 'file' && String(item.type || '').startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter(Boolean);
      if (imageFiles.length) {
        event.preventDefault();
        void addReferenceFiles(imageFiles);
        return;
      }
      const data = event.clipboardData ? event.clipboardData.getData('text') : '';
      if (data && inputLengthAfter(data, event) > MAX_PROMPT) {
        event.preventDefault();
        warnPromptLimit();
      }
    }

    function readBlobAsDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('read failed'));
        reader.readAsDataURL(blob);
      });
    }

    async function encodeReferenceBlob(blob) {
      if (!blob || !blob.size) return null;
      const mime = String(blob.type || '').toLowerCase();
      const nativeOk = (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp')
        && blob.size <= MAX_REF_BYTES;
      if (nativeOk) {
        const dataUrl = await readBlobAsDataUrl(blob);
        if (dataUrl.startsWith('data:image/')) return dataUrl;
      }
      if (!('createImageBitmap' in window)) {
        const dataUrl = await readBlobAsDataUrl(blob);
        return dataUrl.startsWith('data:image/') ? dataUrl : null;
      }
      const bitmap = await createImageBitmap(blob);
      try {
        const scale = Math.min(1, MAX_REF_EDGE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', 0.92);
      } finally {
        if (bitmap.close) bitmap.close();
      }
    }

    function makeRefIcon() {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'gen-refslot__ico');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', '3.5');
      rect.setAttribute('y', '4.5');
      rect.setAttribute('width', '17');
      rect.setAttribute('height', '15');
      rect.setAttribute('rx', '1.5');
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('cx', '9');
      dot.setAttribute('cy', '9.5');
      dot.setAttribute('r', '1.35');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M4.5 16.5l4.5-4.5 3.4 3.4 2.6-2.6 4.5 4.2');
      svg.append(rect, dot, path);
      return svg;
    }

    function renderRefStrip() {
      const items = state.refImages;
      if (els.refClear) els.refClear.hidden = !items.length;
      if (!els.refList) return;
      els.refList.dataset.refCount = String(items.length);
      els.refList.textContent = '';
      if (!items.length) {
        const slot = document.createElement('button');
        slot.type = 'button';
        slot.className = 'gen-refslot';
        slot.dataset.refAddMore = '1';
        slot.setAttribute('aria-label', tx('genRefAdd'));
        const lbl = document.createElement('span');
        lbl.className = 'gen-refslot__lbl mono';
        lbl.dataset.i18n = 'genRefImage';
        lbl.textContent = tx('genRefImage');
        slot.append(makeRefIcon(), lbl);
        els.refList.appendChild(slot);
        return;
      }
      items.forEach((item, index) => {
        const box = document.createElement('div');
        box.className = 'gen-refthumb';
        const img = document.createElement('img');
        img.src = item.dataUrl;
        img.alt = item.name || `${tx('genRefImage')} ${index + 1}`;
        img.draggable = false;
        const tag = document.createElement('span');
        tag.className = 'gen-refthumb__tag mono';
        tag.textContent = `R${index + 1}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'gen-refthumb__rm';
        rm.dataset.refRemove = String(item.id);
        rm.setAttribute('aria-label', tx('genRefRemove'));
        rm.textContent = '×';
        box.append(img, tag, rm);
        els.refList.appendChild(box);
      });
      if (items.length < MAX_REF_IMAGES) {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'gen-refslot gen-refslot--more';
        addBtn.dataset.refAddMore = '1';
        addBtn.setAttribute('aria-label', tx('genRefAdd'));
        const plus = document.createElement('span');
        plus.className = 'gen-refslot__plus mono';
        plus.textContent = '+';
        const count = document.createElement('span');
        count.className = 'gen-refslot__lbl mono';
        count.textContent = `${items.length}/${MAX_REF_IMAGES}`;
        addBtn.append(plus, count);
        els.refList.appendChild(addBtn);
      }
    }

    async function addReferenceFiles(fileList) {
      const files = Array.from(fileList || []).filter((file) => file && String(file.type || '').startsWith('image/'));
      if (!files.length) return;
      let hitLimit = false;
      for (const file of files) {
        if (state.refImages.length >= MAX_REF_IMAGES) {
          hitLimit = true;
          break;
        }
        try {
          const dataUrl = await encodeReferenceBlob(file);
          if (!mounted || !dataUrl) continue;
          state.refImages.push({
            id: ++refSeq,
            dataUrl,
            name: String(file.name || ''),
          });
        } catch (_) {
          toast(errText('BAD_REQUEST'), true);
        }
      }
      if (!mounted) return;
      if (hitLimit) toast(tx('genRefMax'), true);
      renderRefStrip();
      syncPromptHeight(false);
    }

    async function useItemAsReference(item) {
      if (!item) return;
      if (state.refImages.length >= MAX_REF_IMAGES) {
        toast(tx('genRefMax'), true);
        return;
      }
      const src = String(item.url || item.thumbSrc || '');
      if (!src) return;
      try {
        let res = await fetch(src, { cache: 'no-store' });
        if (!res.ok && item.thumbSrc && src !== item.thumbSrc) {
          res = await fetch(item.thumbSrc, { cache: 'no-store' });
        }
        if (!res.ok) throw new Error('fetch failed');
        const blob = await res.blob();
        const dataUrl = await encodeReferenceBlob(blob);
        if (!mounted || !dataUrl) throw new Error('encode failed');
        state.refImages.push({
          id: ++refSeq,
          dataUrl,
          name: String(item.modelLabel || 'ref'),
        });
        renderRefStrip();
        syncPromptHeight(false);
        closeLightbox();
      } catch (_) {
        toast(errText('PROVIDER_ERROR'), true);
      }
    }

    function onPromptInput() {
      updatePromptCount();
      syncPromptHeight(true);
      revealPromptCaret();
    }

    function startGripDrag(event) {
      if (!els.grip || !els.prompt) return;
      if (event.button != null && event.button !== 0) return;
      event.preventDefault();
      gripDrag = {
        id: event.pointerId,
        startY: event.clientY,
        startH: currentPromptHeight(),
        cursor: document.documentElement.style.cursor,
        select: document.body.style.userSelect,
      };
      try { els.grip.setPointerCapture(event.pointerId); } catch (_) { /* ignore */ }
      els.grip.dataset.dragging = 'true';
      if (els.composer) {
        els.composer.dataset.resizing = 'true';
        els.composer.classList.add('is-resizing');
      }
      document.documentElement.style.cursor = 'ns-resize';
      document.body.style.userSelect = 'none';
    }

    function moveGripDrag(event) {
      if (!gripDrag || !els.grip) return;
      if (event.pointerId != null && event.pointerId !== gripDrag.id) return;
      event.preventDefault();
      applyPromptHeight(gripDrag.startH + (gripDrag.startY - event.clientY), false);
    }

    function endGripDrag(event) {
      if (!gripDrag || !els.grip) return;
      if (event && event.pointerId != null && event.pointerId !== gripDrag.id) return;
      const drag = gripDrag;
      gripDrag = null;
      els.grip.dataset.dragging = 'false';
      if (els.composer) {
        delete els.composer.dataset.resizing;
        els.composer.classList.remove('is-resizing');
      }
      document.documentElement.style.cursor = drag.cursor;
      document.body.style.userSelect = drag.select;
      try { els.grip.releasePointerCapture(drag.id); } catch (_) { /* ignore */ }
      savePromptHeight();
    }

    function resetPromptHeight() {
      const { defaultH } = promptBounds();
      applyPromptHeight(defaultH, true);
      savePromptHeight();
    }

    function onGripKeydown(event) {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const step = event.key === 'ArrowUp' ? 16 : -16;
      applyPromptHeight(currentPromptHeight() + step, false);
      savePromptHeight();
    }

    function updateCount() {
      state.count = clamp(Math.round(Number(state.count)) || 1, 1, COUNT_MAX);
      if (els.count && els.count.value !== String(state.count)) els.count.value = String(state.count);
      if (els.countMinus) els.countMinus.disabled = state.count <= 1;
      if (els.countPlus) els.countPlus.disabled = state.count >= COUNT_MAX;
      renderCost();
    }

    function syncNegative() {
      const model = currentModel();
      const supported = !!(model && model.supportsNegative);
      const advancedVisible = state.advancedOpen;
      const details = !!(els.advancedToggle && els.advancedToggle.tagName === 'DETAILS');
      if (els.negativeWrap) els.negativeWrap.hidden = !supported || (!details && !advancedVisible);
      if (els.negative) els.negative.disabled = !supported;
    }

    function syncAdvanced() {
      const model = currentModel();
      const available = !!(model && model.supportsNegative);
      if (!available) state.advancedOpen = false;
      const details = !!(els.advancedToggle && els.advancedToggle.tagName === 'DETAILS');
      if (els.advancedToggle) {
        els.advancedToggle.hidden = !available;
        els.advancedToggle.setAttribute('aria-expanded', String(state.advancedOpen));
        els.advancedToggle.dataset.open = String(state.advancedOpen);
        if (details && els.advancedToggle.open !== state.advancedOpen) {
          els.advancedToggle.open = state.advancedOpen;
        }
      }
      if (els.advancedPanel) {
        if (details && els.advancedToggle.contains(els.advancedPanel)) {
          els.advancedPanel.hidden = false;
        } else {
          els.advancedPanel.hidden = !state.advancedOpen;
        }
      }
    }

    function setAdvanced(open) {
      state.advancedOpen = !!open;
      syncAdvanced();
      syncNegative();
    }

    function closeChip(el) {
      if (!el) return;
      if (el === els.advancedToggle && el.tagName !== 'DETAILS') {
        setAdvanced(false);
        return;
      }
      if (el.tagName === 'DETAILS') {
        if (el.open) el.open = false;
        if (el === els.advancedToggle) setAdvanced(false);
      }
    }

    function closeOtherChips(except) {
      [els.modelChip, els.ratio, els.tier, els.quality, els.advancedToggle, els.refs].forEach((el) => {
        if (el && el !== except) closeChip(el);
      });
    }

    function closeAllChips() {
      closeOtherChips(null);
    }

    function bindChipDismiss(el) {
      if (!el) return;
      on(el, 'focusout', (event) => {
        const next = event.relatedTarget;
        if (next && el.contains(next)) return;
        setTimeout(() => {
          if (!mounted) return;
          if (el.contains(document.activeElement)) return;
          closeChip(el);
        }, 0);
      });
      if (el.tagName === 'DETAILS') {
        on(el, 'toggle', () => {
          if (el.open) closeOtherChips(el);
        });
      }
    }

    function renderCost() {
      const model = currentModel();
      const unit = unitPriceForSelection(model, state.width, state.height);
      if (unit == null || !Number.isFinite(Number(unit))) {
        setText(els.costUnit, '—');
        setText(els.costTotal, '—');
        return;
      }
      setText(els.costUnit, money(unit));
      setText(els.costTotal, money(Number(unit) * state.count));
    }

    function unique(values) {
      return Array.from(new Set(values.filter(Boolean)));
    }

    function fillChoices(container, attr, values) {
      if (!container) return;
      const dataKey = attr.slice(5);
      const menu = $('.gen-chip__menu', container) || container;
      const present = new Set($$(`[${attr}]`, menu).map((btn) => btn.getAttribute(attr)));
      values.forEach((value) => {
        if (present.has(value)) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute(attr, value);
        btn.dataset.genAuto = '1';
        btn.className = 'gen-pick__opt';
        btn.textContent = value;
        menu.appendChild(btn);
      });
      $$(`[${attr}]`, menu).forEach((btn) => {
        const value = btn.getAttribute(attr);
        const enabled = values.includes(value);
        btn.disabled = !enabled;
        btn.dataset.unsupported = String(!enabled);
        btn.setAttribute('aria-pressed', String(value === state[dataKey]));
      });
    }

    function renderQualityChoice(model) {
      if (!els.quality) return;
      const qualities = model && Array.isArray(model.qualities) ? model.qualities : [];
      if (!qualities.length) {
        els.quality.hidden = true;
        closeChip(els.quality);
        state.quality = null;
        return;
      }
      els.quality.hidden = false;
      if (!qualities.includes(state.quality)) {
        if (qualities.includes(prefs.quality)) state.quality = prefs.quality;
        else if (model.defaultQuality && qualities.includes(model.defaultQuality)) state.quality = model.defaultQuality;
        else state.quality = qualities[0];
      }
      const menu = $('.gen-chip__menu', els.quality) || els.quality;
      menu.textContent = '';
      qualities.forEach((value) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-quality', value);
        btn.className = 'gen-pick__opt';
        btn.setAttribute('aria-pressed', String(value === state.quality));
        btn.textContent = value.toUpperCase();
        menu.appendChild(btn);
      });
      const qualityValue = $('.gen-chip__v', els.quality);
      if (qualityValue) setText(qualityValue, String(state.quality || '—').toUpperCase());
    }

    function renderChoices() {
      const model = currentModel();
      const sizes = model ? model.sizes : [];
      const ratios = unique(sizes.map((size) => size.ratio));
      if (!ratios.includes(state.ratio)) {
        state.ratio = ratios.includes(prefs.ratio) ? prefs.ratio : (ratios[0] || state.ratio || '9:16');
      }
      const tiers = unique(sizes.filter((size) => size.ratio === state.ratio).map((size) => size.tier));
      if (!tiers.includes(state.tier)) {
        state.tier = tiers.includes(prefs.tier) ? prefs.tier : (tiers[0] || state.tier || '2K');
      }
      fillChoices(els.ratio, 'data-ratio', ratios);
      fillChoices(els.tier, 'data-tier', tiers);
      const ratioValue = $('.gen-chip__v', els.ratio);
      const tierValue = $('.gen-chip__v', els.tier);
      if (ratioValue) setText(ratioValue, state.ratio || '—');
      if (tierValue) setText(tierValue, state.tier || '—');
      renderQualityChoice(model);
      updateSize();
    }

    function updateSize() {
      const model = currentModel();
      const sizes = model ? model.sizes : [];
      const exact = sizes.find((size) => size.ratio === state.ratio && size.tier === state.tier);
      const fallback = sizes.find((size) => size.ratio === state.ratio);
      const size = exact || fallback || null;
      state.width = size ? size.width : null;
      state.height = size ? size.height : null;
      if (size && size.tier !== state.tier) state.tier = size.tier;
      setText(els.sizeReadout, size ? `${size.width} × ${size.height}` : '—');
      renderCost();
      updateSubmit();
    }

    function renderKeyState() {
      const provider = currentProvider();
      if (els.keystate) {
        const on = !!(provider && provider.keyPresent);
        const led = $('.gen-led', els.keystate);
        if (led) led.className = `gen-led gen-led--${on ? 'on' : 'off'}`;
        const label = Array.from(els.keystate.children).find((child) => child.tagName === 'SPAN') || null;
        if (label) {
          label.dataset.i18n = on ? 'genKeyOn' : 'genKeyOff';
          setText(label, tx(on ? 'genKeyOn' : 'genKeyOff'));
        } else {
          setText(els.keystate, provider ? tx(on ? 'genKeyOn' : 'genKeyOff') : '—');
        }
        els.keystate.dataset.state = provider ? (provider.keyPresent ? 'on' : 'off') : 'off';
      }
      if (els.drawerKey) {
        if (state.providers.length > 1) {
          els.drawerKey.classList.add('gen-drawer__key--list');
          els.drawerKey.textContent = '';
          state.providers.forEach((item) => {
            const on = !!item.keyPresent;
            const row = document.createElement('div');
            row.className = 'gen-drawer__keyrow';
            row.dataset.state = on ? 'on' : 'off';
            if (provider && item.id === provider.id) row.dataset.active = 'true';
            const led = document.createElement('i');
            led.className = `gen-led gen-led--${on ? 'on' : 'off'}`;
            led.setAttribute('aria-hidden', 'true');
            const env = document.createElement('span');
            env.className = 'gen-drawer__keyenv mono';
            env.textContent = item.envVar || item.label || item.id;
            const label = document.createElement('span');
            label.className = 'gen-drawer__keyst mono';
            if (provider && item.id === provider.id) label.dataset.genKeyLabel = '';
            label.dataset.i18n = on ? 'genKeyOn' : 'genKeyOff';
            label.textContent = tx(on ? 'genKeyOn' : 'genKeyOff');
            row.append(led, env, label);
            els.drawerKey.appendChild(row);
          });
        } else {
          els.drawerKey.classList.remove('gen-drawer__key--list');
          const led = $('.gen-led', els.drawerKey);
          if (led) led.className = `gen-led gen-led--${(provider && provider.keyPresent) ? 'on' : 'off'}`;
          const label = $('[data-gen-key-label]', els.drawerKey);
          if (label) {
            const on = !!(provider && provider.keyPresent);
            label.dataset.i18n = on ? 'genKeyOn' : 'genKeyOff';
            setText(label, tx(on ? 'genKeyOn' : 'genKeyOff'));
          }
        }
        els.drawerKey.dataset.state = (provider && provider.keyPresent) ? 'on' : 'off';
      }
    }

    function modelText(model) {
      if (!model) return '—';
      return String(model.label || model.id).toUpperCase();
    }

    function renderModelSelect() {
      const menu = els.modelMenu;
      if (!menu) return;
      const provider = currentProvider();
      menu.textContent = '';
      if (!state.providers.length || !provider) {
        state.modelId = null;
        setText(els.modelName, '—');
        return;
      }
      if (!provider.models.some((model) => model.id === state.modelId)) {
        state.modelId = provider.models[0] ? provider.models[0].id : null;
      }
      const multiProvider = state.providers.length > 1;
      state.providers.forEach((entry) => {
        if (!entry.models.length) return;
        if (multiProvider) {
          const heading = document.createElement('div');
          heading.className = 'gen-model__group mono';
          heading.dataset.key = entry.keyPresent ? 'on' : 'off';
          const dot = document.createElement('i');
          dot.className = `gen-led gen-led--${entry.keyPresent ? 'on' : 'off'}`;
          dot.setAttribute('aria-hidden', 'true');
          const name = document.createElement('span');
          name.textContent = entry.label || entry.id;
          heading.append(dot, name);
          menu.appendChild(heading);
        }
        entry.models.forEach((model) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'gen-pick__opt gen-model__opt';
          button.dataset.genProvider = entry.id;
          button.dataset.genModel = model.id;
          button.setAttribute('aria-pressed', String(entry.id === state.providerId && model.id === state.modelId));
          button.textContent = modelText(model);
          menu.appendChild(button);
        });
      });
      setText(els.modelName, modelText(currentModel()));
      if (els.modelChip) {
        els.modelChip.dataset.key = provider.keyPresent ? 'on' : 'off';
        const led = $('.gen-led', els.modelChip);
        if (led) led.className = `gen-led gen-led--${provider.keyPresent ? 'on' : 'off'}`;
      }
    }

    function syncModel() {
      renderKeyState();
      renderChoices();
      syncNegative();
      syncAdvanced();
      renderCost();
      updateCount();
      updateSubmit();
      renderStatus();
      if (state.providerId) savePrefs();
    }

    function applyProviders(data, keepSelection) {
      const list = data && Array.isArray(data.providers) ? data.providers : [];
      state.providers = list.map(normalizeProvider).filter(Boolean);
      if (data && data.spend) applySpend(data.spend);
      if (!keepSelection) {
        const preferred = state.providerId || prefs.providerId;
        let provider = state.providers.find((item) => item.id === preferred);
        if (!provider) provider = state.providers.find((item) => item.keyPresent);
        if (!provider) provider = state.providers[0] || null;
        state.providerId = provider ? provider.id : null;
        if (provider) {
          const wantedModel = state.modelId || prefs.modelId;
          state.modelId = provider.models.some((model) => model.id === wantedModel)
            ? wantedModel
            : (provider.models[0] ? provider.models[0].id : null);
        } else {
          state.modelId = null;
        }
      }
      renderModelSelect();
      renderDrawer();
      syncModel();
      applyPrefillModel();
    }

    async function loadProviders(options = {}) {
      try {
        const data = options.reload
          ? await api('/api/providers/reload', { method: 'POST' })
          : await api('/api/providers');
        if (!mounted) return;
        applyProviders(data, false);
      } catch (err) {
        if (!mounted) return;
        if (!options.quiet) state.lastError = (err && err.code) || 'PROVIDER_ERROR';
        if (state.providers.length) return;
        state.providerId = null;
        state.modelId = null;
        renderModelSelect();
        syncModel();
      }
    }

    function applySpend(spend) {
      state.spend = normalizeSpend(spend);
      if (els.spendUsed) {
        const used = money(state.spend.cny);
        setText(els.spendUsed, state.spend.limitCny > 0 ? `${used} / ${money(state.spend.limitCny)}` : used);
      }
      if (els.spendLimit && document.activeElement !== els.spendLimit) {
        els.spendLimit.value = String(state.spend.limitCny);
      }
      renderStatus();
    }

    async function loadSpend() {
      try {
        const spend = await api('/api/session/spend');
        if (mounted) applySpend(spend);
      } catch (_) { /* generator may still be starting */ }
    }

    function stopJob(job, abort = true) {
      if (!job) return;
      if (job.timer) clearTimeout(job.timer);
      job.timer = 0;
      if (abort && job.abort) {
        try { job.abort.abort(); } catch (_) { /* ignore */ }
        job.abort = null;
      }
    }

    function clearTimers() {
      clearInterval(state.tickTimer);
      state.tickTimer = 0;
      state.jobs.forEach((job) => stopJob(job, true));
      closeConfirm(false);
      if (gripDrag) endGripDrag();
    }

    function stripRefImages(payload) {
      if (!payload || typeof payload !== 'object') return payload;
      if (!Object.prototype.hasOwnProperty.call(payload, 'images')) return payload;
      const copy = Object.assign({}, payload);
      delete copy.images;
      return copy;
    }

    function persistJobs() {
      if (!state.jobs.length) {
        safeSession(JOB_KEY, null);
        return;
      }
      const jobs = state.jobs.slice(0, MAX_ACTIVE_JOBS).map((job) => ({
        jobId: job.id,
        payload: stripRefImages(job.payload),
        startedAt: job.startedAt,
        ratio: job.ratio,
        tier: job.tier,
      }));
      safeSession(JOB_KEY, JSON.stringify({ jobs }));
    }

    function jobElapsed(job) {
      if (!job) return 0;
      if (job.job && Number.isFinite(Number(job.job.elapsedMs))) return Number(job.job.elapsedMs);
      return Math.max(0, Date.now() - job.startedAt);
    }

    function jobState(job) {
      const raw = job && job.job && job.job.state;
      if (raw === 'running') return 'running';
      return 'armed';
    }

    function startTick() {
      clearInterval(state.tickTimer);
      state.tickTimer = setInterval(() => {
        if (!mounted) return;
        if (!state.jobs.length) {
          clearInterval(state.tickTimer);
          state.tickTimer = 0;
          return;
        }
        state.jobs.forEach((job) => {
          const cell = jobCell(job.id);
          if (!cell) return;
          const elapsed = $('.gen-cell__elapsed', cell);
          if (elapsed) paintElapsed(elapsed, jobElapsed(job));
          const progress = $('.gen-progress', cell);
          if (progress && Number.isFinite(Number(job.job && job.job.progress))) {
            renderProgress(Number(job.job.progress), progress);
          }
        });
        renderJobs();
      }, 500);
    }

    function jobCell(id) {
      return $$('[data-job-id]', els.sheet || root).find((cell) => cell.dataset.jobId === String(id)) || null;
    }

    function statusCounts() {
      const running = state.jobs.filter((job) => job.job && job.job.state === 'running').length
        + state.launching;
      const queued = state.jobs.filter((job) => !job.job || job.job.state === 'queued').length;
      return { running, queued };
    }

    function renderStatus() {
      if (!els.status) return;
      const counts = statusCounts();
      const provider = currentProvider();
      const keyOn = !!(provider && provider.keyPresent);
      const setSeg = (name, value) => setText(
        $(`[data-gen-status="${name}"]`, els.status),
        value,
      );
      setSeg('run', `${counts.running}/${MAX_ACTIVE_JOBS}`);
      setSeg('queue', String(counts.queued));
      setSeg('spend', money(state.spend.cny));
      setSeg('limit', money(state.spend.limitCny));
      const key = $('[data-gen-status="key"]', els.status);
      if (key) {
        key.classList.toggle('gen-led--on', keyOn);
        key.classList.toggle('gen-led--off', !keyOn);
      }
      els.status.dataset.key = keyOn ? 'on' : 'off';
      els.status.dataset.state = counts.running ? 'running' : (counts.queued ? 'queued' : 'idle');
    }

    function compareJobsNewestFirst(a, b) {
      const timeDiff = (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0);
      if (timeDiff !== 0) return timeDiff;
      return (Number(b.seq) || 0) - (Number(a.seq) || 0);
    }

    function renderJobs() {
      const box = els.jobs;
      if (!box) return;
      const list = $('.gen-jobs__list', box) || box;
      const scrollLeft = list.scrollLeft;
      list.textContent = '';
      box.hidden = !state.jobs.length;
      state.jobs.slice().sort(compareJobsNewestFirst).forEach((job) => {
        const row = document.createElement('div');
        row.className = 'gen-job';
        row.dataset.jobId = job.id;
        row.dataset.state = jobState(job);
        const prompt = document.createElement('span');
        prompt.className = 'gen-job__prompt';
        prompt.textContent = String(job.payload.prompt || '').slice(0, 48) || '—';
        const meta = document.createElement('span');
        meta.className = 'gen-job__meta mono';
        const pct = Math.round(clamp(Number(job.job && job.job.progress) || 0, 0, 1) * 100);
        meta.textContent = `${duration(jobElapsed(job))} · ${pct}%`;
        const status = document.createElement('span');
        status.className = 'gen-job__state mono';
        const queued = jobState(job) === 'armed';
        status.dataset.i18n = queued ? 'genStatusQueue' : 'genRunning';
        status.textContent = queued ? tx('genStatusQueue') : tx('genRunning');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'gen-cancel gen-job__cancel';
        cancel.dataset.jobCancel = job.id;
        cancel.setAttribute('aria-label', tx('genCancel'));
        cancel.textContent = '×';
        row.append(prompt, status, meta, cancel);
        list.appendChild(row);
      });
      list.scrollLeft = scrollLeft;
      renderStatus();
    }

    function sheetEntries() {
      const jobs = state.jobs
        .slice()
        .sort(compareJobsNewestFirst)
        .map((job) => ({
          kind: 'job',
          key: `job:${job.id}`,
          state: jobState(job),
          job,
        }));
      const done = doneItems().map((item) => ({
        kind: 'item',
        key: item.key,
        state: 'done',
        item,
      }));
      const errors = state.failures
        .slice()
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))
        .map((failure) => ({
          kind: 'error',
          key: `error:${failure.id}`,
          state: 'error',
          failure,
        }));
      // Failures are the loudest thing on the sheet: newest first, ahead of
      // live jobs and finished/history work. Cell numbers follow this order.
      return errors.concat(jobs, done);
    }

    function cellShell(number, cellState) {
      const cell = document.createElement('article');
      cell.className = 'gen-cell';
      cell.dataset.genCell = '';
      cell.dataset.state = cellState;
      cell.dataset.cellNo = cellNo(number);
      cell.dataset.cellIndex = String(Math.max(0, Number(number) - 1));
      const label = document.createElement('span');
      label.className = 'gen-cell__no mono';
      label.textContent = cellNo(number);
      const running = document.createElement('div');
      running.className = 'gen-cell__running';
      const elapsed = document.createElement('span');
      elapsed.className = 'gen-cell__elapsed mono';
      elapsed.setAttribute('role', 'timer');
      elapsed.setAttribute('aria-label', '0:00');
      const elapsedText = document.createElement('span');
      elapsedText.className = 'gen-cell__elapsed-text';
      elapsedText.textContent = '0:00';
      const pips = document.createElement('span');
      pips.className = 'gen-cell__pips';
      pips.dataset.step = '-1';
      pips.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < ELAPSED_PIPS; i += 1) pips.appendChild(document.createElement('i'));
      elapsed.append(elapsedText, pips);
      const progress = document.createElement('progress');
      progress.className = 'gen-progress';
      progress.max = 1;
      progress.value = 0;
      progress.setAttribute('aria-label', tx('genProgress'));
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'gen-cancel';
      cancel.dataset.i18n = 'genCancel';
      cancel.textContent = tx('genCancel');
      running.append(elapsed, progress, cancel);

      const error = document.createElement('div');
      error.className = 'gen-cell__error';
      const errorLed = document.createElement('i');
      errorLed.className = 'gen-error__led';
      errorLed.setAttribute('aria-hidden', 'true');
      const errorMsg = document.createElement('p');
      errorMsg.className = 'gen-error__msg';
      errorMsg.dataset.i18n = 'errProvider';
      errorMsg.textContent = tx('errProvider');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'gen-retry';
      retry.dataset.i18n = 'genRetry';
      retry.textContent = tx('genRetry');
      error.append(errorLed, errorMsg, retry);

      const done = document.createElement('div');
      done.className = 'gen-cell__done';
      const image = document.createElement('img');
      image.className = 'gen-cell__img';
      image.alt = '';
      image.draggable = false;
      image.loading = 'lazy';
      image.decoding = 'async';
      done.appendChild(image);

      // Delete and sync are lightbox actions now: a done cell is just its
      // image, with no extra hit targets or focus stops over the render.
      cell.append(label);
      if (cellState === 'running' || cellState === 'armed') cell.append(running);
      else if (cellState === 'error') cell.append(error);
      cell.append(done);
      return {
        cell,
        running,
        elapsed,
        progress,
        cancel,
        error,
        errorMsg,
        retry,
        done,
        image,
      };
    }

    function renderDoneCell(shell, item) {
      const cell = shell.cell;
      const image = shell.image;
      cell.dataset.cellKey = item.key;
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.setAttribute('aria-label', `${tx('genOutput')} ${cell.dataset.cellNo} · ${item.modelLabel || ''}`);
      const fullSrc = String(item.url || '');
      const thumbSrc = String(item.thumbSrc || '');
      image.onerror = null;
      image.src = fullSrc || thumbSrc;
      image.alt = String(item.prompt || '').slice(0, 160);
      image.addEventListener('error', () => {
        // A dead /api/jobs URL no longer means the sync cannot work: the server
        // keeps a persisted copy of every original, and the stored preview is
        // enough to build the two derived thumbnails. Only a server-side
        // not-found disables the sync key.
        if (!thumbSrc || image.getAttribute('src') === thumbSrc) return;
        image.src = thumbSrc;
      }, { once: true });
    }

    function renderJobCell(shell, job) {
      const cell = shell.cell;
      cell.dataset.jobId = job.id;
      const stateName = jobState(job);
      cell.dataset.state = stateName;
      cell.setAttribute(
        'aria-label',
        `${cell.dataset.cellNo} · ${stateName === 'running' ? tx('genRunning') : tx('genIdle')}`,
      );
      if (stateName === 'running') {
        renderProgress(Number(job.job && job.job.progress) || 0, shell.progress);
        paintElapsed(shell.elapsed, jobElapsed(job));
      }
      shell.cancel.dataset.jobCancel = job.id;
      shell.cancel.setAttribute('aria-label', tx('genCancel'));
    }

    function renderErrorCell(shell, failure) {
      const cell = shell.cell;
      cell.dataset.failureId = failure.id;
      cell.setAttribute('aria-label', `${cell.dataset.cellNo} · ${errText(failure.code)}`);
      const msg = shell.errorMsg;
      msg.dataset.i18n = errKey(failure.code);
      setText(msg, errText(failure.code));
      if (failure.detail) {
        const detail = document.createElement('small');
        detail.className = 'gen-error__detail gen-cell__error-detail mono';
        detail.textContent = failure.detail;
        detail.style.display = 'block';
        detail.style.marginTop = '4px';
        detail.style.fontSize = '9px';
        detail.style.wordBreak = 'break-word';
        msg.appendChild(detail);
      }
      const retry = shell.retry;
      retry.dataset.retryFailure = String(failure.id);
      retry.setAttribute('aria-label', tx('genRetry'));
    }

    function renderSheet() {
      const box = els.sheet;
      if (!box) return;
      const entries = sheetEntries();
      box.textContent = '';
      const built = [];
      entries.forEach((entry, index) => {
        const shell = cellShell(index + 1, entry.state);
        if (entry.kind === 'job') {
          renderJobCell(shell, entry.job);
        } else if (entry.kind === 'item') {
          renderDoneCell(shell, entry.item);
        } else {
          renderErrorCell(shell, entry.failure);
        }
        built.push({ shell, entry });
        box.appendChild(shell.cell);
      });
      for (let n = entries.length + 1; n <= MIN_SHEET_CELLS; n++) {
        const shell = cellShell(n, 'empty');
        built.push({ shell, entry: null });
        box.appendChild(shell.cell);
      }
      if (built.length) built[0].shell.cell.classList.add('gen-cell--live');

      let runningPrimary = false;
      let errorPrimary = false;
      built.forEach(({ shell, entry }) => {
        if (!runningPrimary && entry && entry.kind === 'job' && entry.state === 'running') {
          shell.elapsed.id = 'gen-elapsed';
          shell.progress.id = 'gen-progress';
          shell.cancel.id = 'gen-cancel';
          runningPrimary = true;
        }
        if (!errorPrimary && entry && entry.kind === 'error') {
          shell.error.id = 'gen-error';
          shell.errorMsg.id = 'gen-error-msg';
          shell.retry.id = 'gen-retry';
          errorPrimary = true;
        }
      });
      if (built.length && (!runningPrimary || !errorPrimary)) {
        if (!runningPrimary) {
          built[0].shell.elapsed.id = 'gen-elapsed';
          built[0].shell.progress.id = 'gen-progress';
          built[0].shell.cancel.id = 'gen-cancel';
        }
        if (!errorPrimary) {
          built[0].shell.error.id = 'gen-error';
          built[0].shell.errorMsg.id = 'gen-error-msg';
          built[0].shell.retry.id = 'gen-retry';
        }
      }
      els.progress = document.getElementById('gen-progress');
      els.elapsed = document.getElementById('gen-elapsed');
      els.cancel = document.getElementById('gen-cancel');
      els.error = document.getElementById('gen-error');
      els.errorMsg = document.getElementById('gen-error-msg');
      els.retry = document.getElementById('gen-retry');
      syncHistoryClear();
      renderStatus();
    }

    function jobImageUrl(jobId, image, index) {
      if (image && image.url) return String(image.url);
      return jobId ? `/api/jobs/${encodeURIComponent(jobId)}/images/${Number(index) || 0}` : '';
    }

    function thumbUrl(record) {
      if (!(record && record.thumb instanceof Blob)) return '';
      const cacheKey = String(record.id != null ? record.id : record.ts || 'x');
      if (!thumbUrls.has(cacheKey)) thumbUrls.set(cacheKey, URL.createObjectURL(record.thumb));
      return thumbUrls.get(cacheKey);
    }

    function recordKeyFor(record) {
      if (!record) return '';
      return record.jobId
        ? `job:${record.jobId}:${Number(record.imageIndex) || 0}`
        : `hist:${record.id}`;
    }

    function historyItem(record) {
      if (!record) return null;
      const imageIndex = Number(record.imageIndex) || 0;
      return {
        key: recordKeyFor(record),
        recordId: record.id,
        jobId: record.jobId ? String(record.jobId) : '',
        imageIndex,
        url: String(record.url || ''),
        thumbSrc: thumbUrl(record),
        mime: String(record.mime || ''),
        width: Number(record.width) || 0,
        height: Number(record.height) || 0,
        prompt: String(record.prompt || ''),
        negative: String(record.negative || ''),
        providerId: String(record.providerId || ''),
        providerLabel: String(record.providerLabel || ''),
        providerBilling: record.providerBilling || '',
        modelId: String(record.modelId || ''),
        modelLabel: String(record.modelLabel || record.modelId || ''),
        ratio: String(record.ratio || ''),
        tier: String(record.tier || ''),
        count: Number(record.count) || 1,
        costCny: record.costCny == null || !Number.isFinite(Number(record.costCny)) ? null : Number(record.costCny),
        elapsedMs: Number(record.elapsedMs) || 0,
        ts: Number(record.ts) || 0,
        payload: record.payload || null,
        source: 'history',
      };
    }

    function doneItems() {
      const map = new Map();
      state.results.forEach((item) => {
        if (item && item.key) map.set(item.key, item);
      });
      state.history.forEach((record) => {
        const item = historyItem(record);
        if (item && !map.has(item.key)) map.set(item.key, item);
      });
      return Array.from(map.values()).sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
    }

    function itemCostLabel(item) {
      return item && item.costCny != null ? money(item.costCny) : '—';
    }

    function lightboxCurrent() {
      return state.lightboxIndex >= 0 ? state.lightboxItems[state.lightboxIndex] || null : null;
    }

    function itemPrompt(item) {
      return String((item && item.prompt) || (item && item.payload && item.payload.prompt) || '');
    }

    function itemNegative(item) {
      return String((item && item.negative) || (item && item.payload && item.payload.negative) || '');
    }

    function syncKey(item) {
      if (!item || !item.jobId) return '';
      return `${item.jobId}:${Number(item.imageIndex) || 0}`;
    }

    function updateLightboxSync(item) {
      const button = els.lbSync;
      if (!button) return;
      const key = syncKey(item);
      button.hidden = !key;
      if (!key) {
        button.removeAttribute('data-sync-key');
        button.removeAttribute('data-work-id');
        button.classList.remove('is-synced', 'is-syncing', 'is-stale');
        button.disabled = true;
        return;
      }
      const workId = state.synced[key] || '';
      const stale = state.stale.has(key);
      const syncing = state.syncing.has(key);
      button.dataset.syncKey = key;
      button.classList.toggle('is-synced', !!workId);
      button.classList.toggle('is-syncing', syncing);
      button.classList.toggle('is-stale', stale && !workId);
      button.disabled = syncing || (stale && !workId);
      button.setAttribute('aria-busy', syncing ? 'true' : 'false');
      let label;
      if (workId) {
        button.dataset.workId = String(workId);
        label = tx('genSynced', { id: workId });
      } else {
        button.removeAttribute('data-work-id');
        label = stale ? tx('genSyncStale') : (syncing ? tx('genSyncing') : tx('genSync'));
      }
      // Icon + label span: the same sync glyph as the grid key. Built lazily so
      // an i18n innerHTML pass (which replaces children) heals on the next update.
      let labelEl = button.querySelector('[data-gen-sync-label]');
      if (!labelEl) {
        button.textContent = '';
        button.insertAdjacentHTML('afterbegin', SYNC_ICON);
        labelEl = document.createElement('span');
        labelEl.dataset.genSyncLabel = '1';
        labelEl.style.minWidth = '0';
        labelEl.style.overflow = 'hidden';
        labelEl.style.textOverflow = 'ellipsis';
        button.appendChild(labelEl);
      }
      labelEl.textContent = label;
      button.setAttribute('aria-label', label);
      button.title = stale ? label : `${label} · ${tx('genSyncHint')}`;
    }

    function refreshSyncButtons() {
      if (state.lightboxOpen) updateLightboxSync(lightboxCurrent());
    }

    function addGalleryWork(work) {
      if (!work) return;
      const list = (window.GALLERY && Array.isArray(window.GALLERY.works))
        ? window.GALLERY.works
        : (Array.isArray(window.GALLERY_WORKS) ? window.GALLERY_WORKS : null);
      if (!list) return;
      if (list.some((row) => row && String(row.id) === String(work.id))) return;
      list.push(work);
    }

    async function loadSyncedWorks() {
      try {
        const data = await api('/api/gallery/synced');
        if (!mounted) return;
        const works = data && data.works && typeof data.works === 'object' ? data.works : {};
        state.synced = Object.create(null);
        Object.entries(works).forEach(([key, id]) => {
          if (id != null) state.synced[key] = String(id);
        });
        refreshSyncButtons();
      } catch (_) { /* an older server without the route: leave buttons unsynced */ }
    }

    async function syncItem(item) {
      const key = syncKey(item);
      if (!key) return;
      if (state.stale.has(key)) {
        toast(tx('genSyncStale'), true);
        return;
      }
      const already = state.synced[key];
      if (already) {
        // Synced work: the button becomes a link to its gallery entry. The
        // PAGE grid was built before this work existed, so a pending refresh
        // must reload once; otherwise the hash routes to the existing cell.
        const hash = `#${encodeURIComponent(already)}`;
        if (galleryNeedsRefresh) {
          galleryNeedsRefresh = false;
          location.hash = hash;
          void reloadAfterGallerySync();
        } else {
          location.hash = hash;
        }
        return;
      }
      if (state.syncing.has(key)) return;
      const url = String(item.url || '');

      state.syncing.add(key);
      refreshSyncButtons();
      let blob = null;
      try {
        // Prefer the live original. If the /api/jobs URL died with an earlier
        // server run, the stored preview still has enough pixels for the two
        // derived thumbnails, and the server can rebuild the work from its own
        // persisted original. A failed local fetch must not mark the key stale.
        try {
          if (url) {
            const res = await fetch(url, { cache: 'no-store' });
            if (res.ok) blob = await res.blob();
          }
        } catch (_) { /* fall through to the stored preview */ }
        if ((!blob || !blob.size) && item.thumbSrc) {
          try {
            const res = await fetch(item.thumbSrc, { cache: 'no-store' });
            if (res.ok) blob = await res.blob();
          } catch (_) { /* no preview either */ }
        }
        if (!blob || !blob.size) throw { code: 'PROVIDER_ERROR' };
        if (!('createImageBitmap' in window)) throw { code: 'PROVIDER_ERROR' };
        const bitmap = await createImageBitmap(blob);
        // Drop the original blob before encoding; only the decoded bitmap and
        // one canvas at a time stay alive.
        blob = null;
        let md;
        let sm;
        try {
          md = await webpThumbDataUrl(bitmap, SYNC_THUMB_MD);
          sm = await webpThumbDataUrl(bitmap, SYNC_THUMB_SM);
        } finally {
          if (bitmap.close) bitmap.close();
        }
        const data = await api('/api/gallery/sync', {
          method: 'POST',
          body: {
            jobId: item.jobId,
            index: Number(item.imageIndex) || 0,
            thumbs: { md, sm },
          },
        });
        const work = data && data.work;
        if (!work || work.id == null) throw { code: 'SYNC_FAILED' };
        state.synced[key] = String(work.id);
        state.stale.delete(key);
        addGalleryWork(work);
        galleryNeedsRefresh = true;
        toast(tx('genSyncDone', { id: work.id }));
      } catch (err) {
        // Only the server saying "no original anywhere" disables the key; a
        // network/500 error stays retryable.
        const code = err && err.code;
        if (code === 'JOB_NOT_FOUND' || code === 'IMAGE_NOT_FOUND'
          || Number(err && err.status) === 404) {
          state.stale.add(key);
          toast(tx('genSyncStale'), true);
        } else {
          toast(tx('genSyncFail'), true);
        }
      } finally {
        blob = null;
        state.syncing.delete(key);
        refreshSyncButtons();
      }
    }

    function setLightbox(open) {
      state.lightboxOpen = !!open;
      if (!els.lightbox) return;
      els.lightbox.hidden = !open;
      els.lightbox.classList.toggle('is-open', !!open);
      els.lightbox.classList.toggle('is-active', !!open);
      els.lightbox.setAttribute('aria-hidden', String(!open));
      if (open) els.lightbox.removeAttribute('inert');
      else els.lightbox.setAttribute('inert', '');
    }

    function renderLightbox() {
      const item = lightboxCurrent();
      if (!item) {
        setLightbox(false);
        return;
      }
      if (els.lbImage) {
        const fullSrc = String(item.url || '');
        const thumbSrc = String(item.thumbSrc || '');
        // Full resolution first; the stored thumb is only a fallback for
        // history rows whose /api/jobs URL died with an earlier server run.
        els.lbImage.onerror = () => {
          if (!thumbSrc || els.lbImage.getAttribute('src') === thumbSrc) return;
          els.lbImage.src = thumbSrc;
        };
        els.lbImage.src = fullSrc || thumbSrc;
        els.lbImage.alt = String(itemPrompt(item) || tx('genImageAlt')).slice(0, 180);
      }
      setText(els.metaModel, String(item.modelLabel || item.modelId || '—').toUpperCase());
      setText(
        els.metaSize,
        item.width && item.height ? `${item.width} × ${item.height}` : '—',
      );
      setText(els.metaTime, duration(item.elapsedMs));
      setText(els.metaCost, itemCostLabel(item));
      if (els.lbDownload) {
        if (els.lbDownload.tagName === 'A') {
          const src = item.url || item.thumbSrc;
          if (src) {
            els.lbDownload.href = src;
            els.lbDownload.download = downloadName(item);
          } else {
            els.lbDownload.removeAttribute('href');
            els.lbDownload.removeAttribute('download');
          }
        }
        els.lbDownload.disabled = !(item.url || item.thumbSrc);
      }
      if (els.lbDelete) {
        els.lbDelete.disabled = !item;
      }
      if (els.lbUseRef) {
        els.lbUseRef.disabled = !(item && (item.url || item.thumbSrc));
      }
      updateLightboxSync(item);
      const many = state.lightboxItems.length > 1;
      if (els.lbPrev) els.lbPrev.disabled = !many;
      if (els.lbNext) els.lbNext.disabled = !many;
    }

    function openLightbox(item) {
      if (!item) return;
      const list = doneItems();
      let index = list.findIndex((row) => row.key === item.key);
      if (index < 0) {
        list.unshift(item);
        index = 0;
      }
      state.lightboxItems = list;
      state.lightboxIndex = index;
      state.lightboxReturn = document.activeElement;
      setLightbox(true);
      renderLightbox();
      if (els.lbClose) setTimeout(() => els.lbClose.focus({ preventScroll: true }), 0);
    }

    function closeLightbox() {
      if (!state.lightboxOpen) return;
      setLightbox(false);
      state.lightboxOpen = false;
      state.lightboxIndex = -1;
      const target = state.lightboxReturn;
      state.lightboxReturn = null;
      if (target && document.contains(target)) target.focus({ preventScroll: true });
    }

    function stepLightbox(delta) {
      if (!state.lightboxOpen || state.lightboxItems.length < 2) return;
      const total = state.lightboxItems.length;
      state.lightboxIndex = (state.lightboxIndex + delta + total) % total;
      renderLightbox();
    }

    function fillItem(item) {
      if (!item) return;
      prefill({
        prompt: itemPrompt(item),
        negative: itemNegative(item),
        model: item.modelId || item.modelLabel,
        aspect: item.ratio,
        width: item.width,
        height: item.height,
        quality: item.payload && item.payload.quality ? item.payload.quality : null,
        count: item.count,
      });
    }

    function payloadFromItem(item) {
      if (!item) return null;
      if (item.payload && item.payload.providerId && item.payload.modelId) {
        return Object.assign({}, item.payload);
      }
      return {
        providerId: item.providerId,
        modelId: item.modelId,
        prompt: item.prompt,
        width: item.width,
        height: item.height,
        count: item.count || 1,
        ...(item.negative ? { negative: item.negative } : {}),
      };
    }

    function finishJob(job, jobData) {
      stopJob(job, false);
      state.jobs = state.jobs.filter((item) => item !== job);
      persistJobs();
      const payload = job.payload || {};
      const provider = state.providers.find((item) => item.id === payload.providerId) || null;
      const model = provider
        ? provider.models.find((item) => item.id === payload.modelId) || null
        : null;
      const images = (Array.isArray(jobData.images) ? jobData.images : [])
        .filter((image) => image && typeof image === 'object');
      if (!images.length) {
        addFailure(job, { code: 'PROVIDER_ERROR' });
        return;
      }
      const elapsed = Number.isFinite(Number(jobData.elapsedMs))
        ? Number(jobData.elapsedMs)
        : jobElapsed(job);
      const unit = unitPriceForSelection(model, payload.width, payload.height);
      const totalCost = jobData.costCny != null && Number.isFinite(Number(jobData.costCny))
        ? Number(jobData.costCny)
        : null;
      const cost = totalCost != null ? totalCost / images.length : unit;
      const now = Date.now();
      const results = images.map((image, index) => ({
        key: `job:${job.id}:${index}`,
        jobId: job.id,
        imageIndex: index,
        url: jobImageUrl(job.id, image, index),
        thumbSrc: '',
        mime: image.mime || '',
        width: Number(image.width) || Number(payload.width) || 0,
        height: Number(image.height) || Number(payload.height) || 0,
        costCny: cost,
        elapsedMs: elapsed,
        ts: now - index,
        payload,
        providerId: provider ? provider.id : payload.providerId,
        providerLabel: provider ? provider.label : '',
        providerBilling: provider ? provider.billing : '',
        modelId: model ? model.id : payload.modelId,
        modelLabel: model ? model.label : (payload.modelId || ''),
        ratio: job.ratio || state.ratio || '',
        tier: job.tier || state.tier || '',
        count: Number(payload.count) || state.count,
        source: 'result',
      }));
      state.results.unshift(...results);
      state.lastError = null;
      state.lastErrorDetail = null;
      renderSheet();
      renderRefStrip();
      renderJobs();
      void loadSpend();
      void saveResults(results);
    }

    function clearFailures(options = {}) {
      const had = state.failures.length > 0;
      state.failures = [];
      state.lastError = null;
      state.lastErrorDetail = null;
      if (had && options.render !== false) renderSheet();
    }

    function addFailure(source, err) {
      const code = (err && err.code) || 'PROVIDER_ERROR';
      state.lastError = code;
      const message = err && err.message ? String(err.message) : '';
      state.lastErrorDetail = message ? safeErrorDetail(message) : null;
      state.failures.unshift({
        id: ++failureSeq,
        code,
        detail: state.lastErrorDetail,
        payload: (source && source.payload) || {},
        ratio: (source && source.ratio) || state.ratio || '',
        tier: (source && source.tier) || state.tier || '',
        startedAt: (source && source.startedAt) || Date.now(),
      });
      state.failures = state.failures.slice(0, HISTORY_MAX);
      toast(errText(code), true);
      renderSheet();
      renderRefStrip();
      renderJobs();
      void loadSpend();
    }

    function failJob(job, err) {
      stopJob(job, false);
      state.jobs = state.jobs.filter((item) => item !== job);
      persistJobs();
      addFailure(job, err);
    }

    function downloadName(item) {
      const mime = String(item && item.mime || '').toLowerCase();
      const ext = mime.includes('png') ? 'png'
        : mime.includes('webp') ? 'webp'
          : mime.includes('avif') ? 'avif'
            : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
      const clean = (value, fallback) => String(value || fallback)
        .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '-')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '')
        .slice(0, 80) || fallback;
      const provider = clean(
        (item && (item.providerId || (item.payload && item.payload.providerId))) || '',
        'provider',
      );
      const model = clean(
        (item && (item.modelId || (item.payload && item.payload.modelId))) || '',
        'model',
      );
      const index = String((Number(item && item.imageIndex) || 0) + 1).padStart(2, '0');
      return `real-media_${provider}_${model}_${index}.${ext}`;
    }

    async function saveResults(batch) {
      const results = (Array.isArray(batch) ? batch : [batch])
        .filter((result) => result && !deletedKeys.has(result.key));
      if (!results.length) return;
      const thumbs = await Promise.all(results.map((result) => (
        result.url ? makeThumb(result.url) : Promise.resolve(null)
      )));
      if (!mounted) return;
      const records = results.map((result, index) => ({
        ts: Number(result.ts) || (Date.now() - index),
        prompt: (result.payload && result.payload.prompt) || '',
        negative: (result.payload && result.payload.negative) || '',
        providerId: result.providerId || '',
        providerLabel: result.providerLabel || '',
        providerBilling: result.providerBilling || '',
        modelId: result.modelId || '',
        modelLabel: result.modelLabel || '',
        ratio: result.ratio || '',
        tier: result.tier || '',
        width: result.width || 0,
        height: result.height || 0,
        count: result.count || (result.payload && result.payload.count) || state.count,
        jobId: result.jobId || '',
        imageIndex: Number(result.imageIndex) || 0,
        url: result.url || '',
        mime: result.mime || '',
        costCny: result.costCny == null ? null : Number(result.costCny),
        elapsedMs: Number(result.elapsedMs) || 0,
        payload: stripRefImages(result.payload) || null,
        thumb: thumbs[index] || null,
      }));
      let rows = await historyAddMany(records);
      if (!mounted) return;
      if (rows) {
        const stale = rows.filter((row) => deletedKeys.has(recordKeyFor(row)));
        if (stale.length) {
          const pruned = await historyDeleteMany(stale.map((row) => row.id));
          rows = pruned || rows.filter((row) => !stale.includes(row));
        }
        state.history = rows;
        syncHistoryClear();
        renderSheet();
      }
    }

    async function pollJob(job) {
      if (!mounted || !job || !state.jobs.includes(job)) return;
      job.abort = new AbortController();
      try {
        const data = await api(`/api/jobs/${encodeURIComponent(job.id)}`, { signal: job.abort.signal });
        if (!mounted || !state.jobs.includes(job)) return;
        job.abort = null;
        job.failures = 0;
        const beforeState = jobState(job);
        job.job = data || {};
        const afterState = jobState(job);
        renderJobs();
        if (beforeState !== afterState) {
          renderSheet();
        } else {
          const cell = jobCell(job.id);
          if (cell) {
            const progress = $('.gen-progress', cell);
            if (progress && Number.isFinite(Number(job.job.progress))) {
              renderProgress(Number(job.job.progress), progress);
            }
            const elapsed = $('.gen-cell__elapsed', cell);
            if (elapsed) paintElapsed(elapsed, jobElapsed(job));
          }
        }
        if (job.job.state === 'succeeded') {
          finishJob(job, job.job);
          return;
        }
        if (job.job.state === 'failed') {
          failJob(job, job.job.error || { code: 'PROVIDER_ERROR' });
          return;
        }
        job.timer = setTimeout(() => pollJob(job), POLL_MS);
      } catch (err) {
        if (!mounted || !state.jobs.includes(job) || (err && err.name === 'AbortError')) return;
        job.abort = null;
        job.failures = (job.failures || 0) + 1;
        if (Number(err && err.status) === 404 || job.failures >= 3) {
          failJob(job, err);
          return;
        }
        job.timer = setTimeout(() => pollJob(job), POLL_MS + 600);
      }
    }

    function cleanPayload(payload) {
      if (!payload || typeof payload !== 'object') return null;
      const clean = {
        providerId: payload.providerId,
        modelId: payload.modelId,
        prompt: payload.prompt,
        width: payload.width,
        height: payload.height,
        count: payload.count,
      };
      if (payload.negative) clean.negative = payload.negative;
      if (payload.quality) clean.quality = String(payload.quality);
      if (Array.isArray(payload.images) && payload.images.length) {
        const refs = payload.images
          .filter((item) => typeof item === 'string' && item.startsWith('data:image/'))
          .slice(0, MAX_REF_IMAGES);
        if (refs.length) clean.images = refs;
      }
      return clean;
    }

    async function launch(payload, ratio, tier) {
      if (!mounted || !payload) return;
      if (payload.prompt && promptTooLong(payload.prompt)) {
        warnPromptLimit();
        return;
      }
      if (atCapacity()) {
        toast(errText('RATE_LIMITED'), true);
        return;
      }
      const requestPayload = cleanPayload(payload);
      if (!requestPayload) return;
      // A new generation starts on a clean sheet: previous failures and their
      // status-row residue go away before the request even leaves the page.
      clearFailures({ render: false });
      renderSheet();
      state.launching += 1;
      updateSubmit();
      renderStatus();
      state.lastError = null;
      state.lastErrorDetail = null;
      const cancelEpoch = state.cancelEpoch;
      const startedAt = Date.now();
      const seq = ++jobSeq;
      try {
        const data = await api('/api/generate', { method: 'POST', body: requestPayload });
        if (!data || !data.jobId) throw { code: 'PROVIDER_ERROR' };
        const job = {
          id: String(data.jobId),
          payload: requestPayload,
          ratio,
          tier,
          startedAt,
          seq,
          job: null,
          failures: 0,
          timer: 0,
          abort: null,
        };
        if (cancelEpoch !== state.cancelEpoch) {
          void api(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' }).catch(() => null);
          return;
        }
        state.jobs.unshift(job);
        state.jobs.sort(compareJobsNewestFirst);
        if (!mounted) {
          persistJobs();
          return;
        }
        renderSheet();
        renderJobs();
        startTick();
        job.timer = setTimeout(() => pollJob(job), 0);
        persistJobs();
      } catch (err) {
        if (!mounted || (err && err.name === 'AbortError')) return;
        addFailure({ payload: requestPayload, ratio, tier, startedAt: Date.now() }, err);
      } finally {
        state.launching = Math.max(0, state.launching - 1);
        if (mounted) {
          updateSubmit();
          renderStatus();
        }
      }
    }

    function buildPayload() {
      const provider = currentProvider();
      const model = currentModel();
      if (!provider || !model || !els.prompt) return null;
      const prompt = els.prompt.value.trim();
      if (!prompt || !state.width || !state.height) return null;
      if (els.count) {
        const typed = parseInt(els.count.value, 10);
        if (Number.isFinite(typed)) state.count = clamp(typed, 1, COUNT_MAX);
        updateCount();
      }
      const payload = {
        providerId: provider.id,
        modelId: model.id,
        prompt,
        width: state.width,
        height: state.height,
        count: state.count,
      };
      if (model.supportsNegative && els.negative && els.negative.value.trim()) {
        payload.negative = els.negative.value.trim();
      }
      if (Array.isArray(model.qualities) && model.qualities.length && state.quality) {
        payload.quality = state.quality;
      }
      if (state.refImages.length) {
        payload.images = state.refImages.map((item) => item.dataUrl);
      }
      return payload;
    }

    function submit() {
      if (!mounted) return;
      if (!els.prompt) return;
      if (!els.prompt.value.trim()) {
        els.prompt.focus();
        return;
      }
      if (promptTooLong()) {
        warnPromptLimit();
        return;
      }
      if (atCapacity()) {
        toast(errText('RATE_LIMITED'), true);
        return;
      }
      const payload = buildPayload();
      if (!payload) {
        addFailure({ payload: { prompt: els.prompt.value }, startedAt: Date.now() }, { code: 'BAD_REQUEST' });
        return;
      }
      void launch(payload, state.ratio, state.tier);
    }

    function againFromItem(item) {
      const payload = payloadFromItem(item);
      if (!payload) return;
      if (payload.prompt && promptTooLong(payload.prompt)) {
        closeLightbox();
        fillItem(item);
        warnPromptLimit();
        return;
      }
      if (atCapacity()) {
        toast(errText('RATE_LIMITED'), true);
        return;
      }
      closeLightbox();
      void launch(payload, item.ratio, item.tier);
    }

    async function cancelJobById(id) {
      const job = state.jobs.find((item) => item.id === id);
      if (!job) return;
      stopJob(job, true);
      state.jobs = state.jobs.filter((item) => item !== job);
      persistJobs();
      renderSheet();
      renderRefStrip();
      renderJobs();
      try {
        await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      } catch (_) { /* local stop still wins */ }
      void loadSpend();
      updateSubmit();
    }

    async function cancelAllJobs() {
      if (!state.jobs.length) return;
      state.cancelEpoch += 1;
      const jobs = state.jobs.slice();
      state.jobs = [];
      jobs.forEach((job) => stopJob(job, true));
      persistJobs();
      renderSheet();
      renderRefStrip();
      renderJobs();
      await Promise.all(jobs.map((job) => api(
        `/api/jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: 'POST' },
      ).catch(() => null)));
      void loadSpend();
      updateSubmit();
    }

    function resumeJob() {
      if (state.jobs.length) return false;
      const raw = readSession(JOB_KEY);
      if (!raw) return false;
      let saved = null;
      try { saved = JSON.parse(raw); } catch (_) { saved = null; }
      const savedJobs = saved && Array.isArray(saved.jobs)
        ? saved.jobs
        : (saved && saved.jobId ? [saved] : []);
      if (!savedJobs.length) {
        safeSession(JOB_KEY, null);
        return false;
      }
      const seen = new Set();
      savedJobs.slice(0, MAX_ACTIVE_JOBS).forEach((entry) => {
        if (!entry || !entry.jobId) return;
        const id = String(entry.jobId);
        if (seen.has(id)) return;
        seen.add(id);
        state.jobs.push({
          id,
          payload: entry.payload || {},
          ratio: entry.ratio || null,
          tier: entry.tier || null,
          startedAt: Number(entry.startedAt) || Date.now(),
          job: null,
          failures: 0,
          timer: 0,
          abort: null,
        });
      });
      if (!state.jobs.length) {
        safeSession(JOB_KEY, null);
        return false;
      }
      state.jobs.sort(compareJobsNewestFirst);
      persistJobs();
      renderSheet();
      renderRefStrip();
      renderJobs();
      startTick();
      state.jobs.forEach((job) => {
        job.timer = setTimeout(() => pollJob(job), 0);
      });
      return true;
    }

    function modelMatch(reference) {
      const raw = String(reference || '').trim();
      if (!raw) return null;
      const upper = raw.toUpperCase();
      for (const provider of state.providers) {
        for (const model of provider.models) {
          if (model.id === raw
            || raw === `${provider.id}:${model.id}`
            || raw.endsWith(`::${model.id}`)
            || raw.endsWith(`/${model.id}`)
            || model.label === raw
            || String(model.label || '').toUpperCase() === upper) {
            return { provider, model };
          }
        }
      }
      const tail = raw.split(/[:/]/).pop();
      if (tail && tail !== raw) {
        for (const provider of state.providers) {
          const model = provider.models.find((item) => item.id === tail);
          if (model) return { provider, model };
        }
      }
      for (const provider of state.providers) {
        const model = provider.models.find((item) => String(item.label || '').toUpperCase().startsWith(upper));
        if (model) return { provider, model };
      }
      return null;
    }

    function applyPrefillModel() {
      const detail = state.prefill;
      if (!detail || !state.providers.length) return;
      const match = modelMatch(detail.model || (detail.params && detail.params.Model));
      if (match) {
        state.providerId = match.provider.id;
        state.modelId = match.model.id;
        renderModelSelect();
        syncModel();
      }
      if (detail.negative && els.negative) els.negative.value = detail.negative;
      if (detail.aspect || detail.ratio) state.ratio = String(detail.aspect || detail.ratio);
      if (detail.quality) state.quality = String(detail.quality).toLowerCase();
      if (detail.width && detail.height) {
        const model = currentModel();
        const exact = model && model.sizes.find((size) => size.width === Number(detail.width)
          && size.height === Number(detail.height));
        if (exact) {
          state.ratio = exact.ratio;
          state.tier = exact.tier;
        }
      }
      if (detail.count != null) state.count = clamp(Math.round(Number(detail.count)) || 1, 1, COUNT_MAX);
      renderChoices();
      updateCount();
      updatePromptCount();
      renderCost();
      updateSubmit();
      savePrefs();
      state.prefill = null;
    }

    function prefill(detail) {
      if (!detail) return;
      state.prefill = detail;
      if (els.prompt && detail.prompt != null) {
        els.prompt.value = String(detail.prompt);
        updatePromptCount();
        syncPromptHeight(true);
      }
      if (els.negative && detail.negative != null) els.negative.value = String(detail.negative);
      if (detail.count != null) {
        state.count = clamp(Math.round(Number(detail.count)) || 1, 1, COUNT_MAX);
        updateCount();
      }
      applyPrefillModel();
      if (els.prompt) {
        els.prompt.focus({ preventScroll: true });
        const end = els.prompt.value.length;
        try { els.prompt.setSelectionRange(end, end); } catch (_) { /* type=search */ }
      }
    }

    function syncHistoryClear() {
      if (els.historyClear) els.historyClear.disabled = !state.history.length;
    }

    function historyMatchesItem(record, item) {
      if (!record || !item) return false;
      if (item.recordId != null && String(record.id) === String(item.recordId)) return true;
      if (item.jobId && String(record.jobId || '') === String(item.jobId)
        && Number(record.imageIndex || 0) === Number(item.imageIndex || 0)) return true;
      if (!item.jobId && item.url && record.url === item.url) return true;
      return false;
    }

    function revokeHistoryThumb(record) {
      if (!record) return;
      const key = String(record.id != null ? record.id : record.ts || 'x');
      const url = thumbUrls.get(key);
      if (url) {
        URL.revokeObjectURL(url);
        thumbUrls.delete(key);
      }
    }

    function refreshLightboxAfterDelete(previousKey, oldIndex) {
      if (!state.lightboxOpen) return;
      const list = doneItems();
      if (!list.length) {
        closeLightbox();
        return;
      }
      let index = list.findIndex((row) => row.key === previousKey);
      if (index < 0) index = clamp(oldIndex, 0, list.length - 1);
      state.lightboxItems = list;
      state.lightboxIndex = index;
      renderLightbox();
    }

    function openConfirm(item, trigger) {
      if (!item || !els.confirm) return;
      if (state.confirmOpen) closeConfirm(false);
      state.confirmOpen = true;
      state.confirmItem = item;
      state.confirmReturn = trigger || document.activeElement;
      if (els.genView) {
        state.confirmViewInert = els.genView.hasAttribute('inert');
        els.genView.setAttribute('inert', '');
      }
      els.confirm.hidden = false;
      els.confirm.removeAttribute('inert');
      els.confirm.classList.add('is-open');
      els.confirm.setAttribute('aria-hidden', 'false');
      if (els.confirmCancel) {
        setTimeout(() => {
          if (state.confirmOpen && els.confirmCancel) {
            els.confirmCancel.focus({ preventScroll: true });
          }
        }, 0);
      }
    }

    function closeConfirm(restoreFocus) {
      if (!state.confirmOpen) return;
      const target = state.confirmReturn;
      state.confirmOpen = false;
      state.confirmItem = null;
      state.confirmReturn = null;
      if (els.confirm) {
        els.confirm.hidden = true;
        els.confirm.classList.remove('is-open');
        els.confirm.setAttribute('aria-hidden', 'true');
        els.confirm.setAttribute('inert', '');
      }
      if (els.genView && !state.confirmViewInert) els.genView.removeAttribute('inert');
      state.confirmViewInert = false;
      if (restoreFocus && target && document.contains(target)) {
        const visible = !target.closest('[inert]') && (target.offsetParent !== null || target.getClientRects().length > 0);
        if (visible) {
          setTimeout(() => {
            if (document.contains(target)) target.focus({ preventScroll: true });
          }, 0);
        }
      }
    }

    function confirmFocusables() {
      if (!els.confirm) return [];
      return $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', els.confirm)
        .filter((el) => !el.disabled && el.getClientRects().length > 0);
    }

    function trapConfirmFocus(event) {
      const list = confirmFocusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const inside = els.confirm && els.confirm.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    }

    async function deleteItem(item) {
      if (!item) return;
      const previousKey = lightboxCurrent() ? lightboxCurrent().key : null;
      const oldIndex = state.lightboxIndex;
      const matches = state.history.filter((record) => historyMatchesItem(record, item));
      const ids = matches.map((record) => record.id).filter((id) => id != null);
      if (ids.length) {
        const rows = await historyDeleteMany(ids);
        if (!rows) {
          toast(errText('PROVIDER_ERROR'), true);
          return;
        }
        state.history = rows;
      } else {
        state.history = state.history.filter((record) => !historyMatchesItem(record, item));
      }
      matches.forEach(revokeHistoryThumb);
      deletedKeys.add(item.key);
      state.results = state.results.filter((row) => !(
        row.key === item.key
        || (item.jobId && String(row.jobId) === String(item.jobId)
          && Number(row.imageIndex) === Number(item.imageIndex))
      ));
      renderSheet();
      refreshLightboxAfterDelete(previousKey, oldIndex);
    }

    function requestDelete(item, trigger) {
      if (!item) return;
      openConfirm(item, trigger);
    }

    function blobEdges(blob) {
      return new Promise((resolve) => {
        if (!(blob instanceof Blob) || !('createImageBitmap' in window)) {
          resolve(0);
          return;
        }
        createImageBitmap(blob).then((bitmap) => {
          const edge = Math.max(bitmap.width, bitmap.height);
          if (bitmap.close) bitmap.close();
          resolve(edge);
        }, () => resolve(0));
      });
    }

    function historyUpdateThumb(id, blob) {
      return openDB().then((db) => new Promise((resolve) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        const store = tx.objectStore(DB_STORE);
        let updated = null;
        const request = store.get(id);
        request.onsuccess = () => {
          const record = request.result;
          if (!record) return;
          record.thumb = blob;
          updated = record;
          store.put(record);
        };
        tx.oncomplete = () => resolve(updated);
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      })).catch(() => null);
    }

    // Old history rows carry 360px thumbs. Once their job URL is gone they can
    // never be sharper, so only rows whose URL is still served get re-thumbed.
    // Runs sequentially after the sheet's first paint and never blocks it.
    async function upgradeHistoryThumbs(rows) {
      let changed = false;
      for (const record of rows) {
        if (!mounted || dbClosed) return;
        if (!record || record.id == null) continue;
        if (thumbUpgrades.has(record.id)) continue;
        if (!(record.thumb instanceof Blob) || !record.url) continue;
        const before = await blobEdges(record.thumb);
        if (before >= 1024) {
          thumbUpgrades.add(record.id);
          continue;
        }
        thumbUpgrades.add(record.id);
        let thumb = null;
        try { thumb = await makeThumb(record.url); } catch (_) { thumb = null; }
        if (!mounted || !thumb) continue;
        const after = await blobEdges(thumb);
        if (!after || after <= before) continue;
        const saved = await historyUpdateThumb(record.id, thumb);
        if (!saved || !mounted) continue;
        const cacheKey = String(record.id != null ? record.id : record.ts || 'x');
        const previous = thumbUrls.get(cacheKey);
        thumbUrls.set(cacheKey, URL.createObjectURL(thumb));
        record.thumb = thumb;
        if (previous) setTimeout(() => URL.revokeObjectURL(previous), 2000);
        changed = true;
      }
      if (changed && mounted) renderSheet();
    }

    async function loadHistory() {
      const rows = await historyRows();
      const stale = rows.filter((record) => deletedKeys.has(recordKeyFor(record)));
      if (stale.length) await historyDeleteMany(stale.map((record) => record.id));
      state.history = rows.filter((record) => !deletedKeys.has(recordKeyFor(record)));
      if (mounted) renderSheet();
      if (mounted) void upgradeHistoryThumbs(state.history).catch(() => {});
    }

    async function clearHistory() {
      closeConfirm(false);
      const previousKey = lightboxCurrent() ? lightboxCurrent().key : null;
      const oldIndex = state.lightboxIndex;
      const ok = await historyClearAll();
      if (!mounted) return;
      if (!ok) {
        toast(errText('PROVIDER_ERROR'), true);
        return;
      }
      state.history = [];
      thumbUrls.forEach((url) => URL.revokeObjectURL(url));
      thumbUrls.clear();
      renderSheet();
      if (previousKey) refreshLightboxAfterDelete(previousKey, oldIndex);
    }

    function galleryWorks() {
      const direct = Array.isArray(window.GALLERY_WORKS) ? window.GALLERY_WORKS : null;
      const gallery = window.GALLERY && Array.isArray(window.GALLERY.works) ? window.GALLERY.works : null;
      return direct || gallery || [];
    }

    function workNumber(id) {
      return String(id == null ? '' : id).replace(/\D/g, '').padStart(3, '0');
    }

    function refWorks() {
      const wanted = ['001', '002', '004'];
      return wanted
        .map((number) => galleryWorks().find((work) => workNumber(work && work.id) === number))
        .filter((work) => work && String(work.prompt || '').trim());
    }

    function renderRefs() {
      const box = els.refs;
      if (!box) return;
      const works = refWorks();
      if (!box.querySelector('[data-gen-ref]')) {
        box.textContent = '';
        works.forEach((work) => {
          const number = workNumber(work.id);
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'gen-ref';
          item.dataset.genRef = number;
          item.dataset.workId = String(work.id);
          item.setAttribute('aria-label', `${tx('genFromWork')} ${number}`);
          item.title = String(work.title || number);
          const refNo = document.createElement('span');
          refNo.className = 'gen-ref__no mono';
          refNo.textContent = number;
          item.appendChild(refNo);
          const imageSrc = String(work.thumb || work.image || '');
          if (imageSrc) {
            const image = document.createElement('img');
            image.src = imageSrc;
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.draggable = false;
            image.addEventListener('error', () => image.remove(), { once: true });
            item.appendChild(image);
          }
          const title = document.createElement('span');
          title.className = 'gen-ref__title';
          title.textContent = String(work.title || number);
          item.appendChild(title);
          box.appendChild(item);
        });
      }
      $$('[data-gen-ref]', box).forEach((card) => {
        const number = workNumber(card.dataset.genRef || card.dataset.workId);
        const work = works.find((item) => workNumber(item.id) === number);
        if (!work) return;
        card.dataset.workId = String(work.id);
        const image = $('img', card);
        const src = String(work.thumb || work.image || '');
        if (image && src && image.getAttribute('src') !== src) image.src = src;
        const title = $('.gen-ref__title, .gen-template__title', card);
        if (title) title.textContent = String(work.title || number);
      });
    }

    function applyRefButton(button) {
      if (!button) return;
      const number = workNumber(button.dataset.genRef || button.dataset.workId);
      const work = galleryWorks().find((item) => workNumber(item && item.id) === number) || null;
      const params = work && work.params ? work.params : {};
      const prompt = (work && work.prompt) || String(button.dataset.prompt || '');
      if (!prompt) return;
      prefill({
        prompt: String(prompt),
        negative: String((work && work.negative) || params.Negative || params.negative || button.dataset.negative || ''),
        model: params.Model || params.model || button.dataset.model || '',
        width: Number(work && work.width) || Number(button.dataset.width) || null,
        height: Number(work && work.height) || Number(button.dataset.height) || null,
        count: 1,
      });
    }

    function newSession() {
      closeConfirm(false);
      if (els.prompt) els.prompt.value = '';
      if (els.negative) els.negative.value = '';
      state.prefill = null;
      state.lastError = null;
      state.lastErrorDetail = null;
      state.results = [];
      state.failures = [];
      state.refImages = [];
      renderRefStrip();
      closeLightbox();
      setAdvanced(false);
      renderSheet();
      updatePromptCount();
      syncPromptHeight(true);
      updateCount();
      savePrefs();
      if (els.prompt) els.prompt.focus({ preventScroll: true });
    }

    function renderDrawer() {
      renderKeyState();
    }

    function setDrawer(open) {
      state.drawerOpen = !!open;
      if (els.drawer) {
        els.drawer.hidden = false;
        if (open) els.drawer.removeAttribute('inert');
        else els.drawer.setAttribute('inert', '');
        els.drawer.setAttribute('aria-hidden', String(!open));
        els.drawer.classList.toggle('is-open', !!open);
      }
      if (els.settingsOpen) els.settingsOpen.setAttribute('aria-expanded', String(!!open));
      if (!open) {
        const back = state.drawerReturn;
        const target = back && document.contains(back) ? back : els.settingsOpen;
        if (target) target.focus({ preventScroll: true });
      }
    }

    function openDrawer() {
      state.drawerReturn = document.activeElement;
      setDrawer(true);
      renderDrawer();
      void loadProviders({ reload: true, quiet: true });
      if (els.drawerClose) {
        setTimeout(() => els.drawerClose && els.drawerClose.focus({ preventScroll: true }), 0);
      }
    }

    async function commitSpendLimit() {
      if (!els.spendLimit) return;
      if (els.spendLimit.value.trim() === '') {
        applySpend(state.spend);
        return;
      }
      const value = Number(els.spendLimit.value);
      if (!Number.isFinite(value) || value < 0) {
        applySpend(state.spend);
        return;
      }
      try {
        const spend = await api('/api/session/spend', { method: 'POST', body: { limitCny: value } });
        applySpend(spend);
      } catch (err) {
        toast(errText(err), true);
        applySpend(state.spend);
      }
    }

    async function copyPrompt() {
      const item = lightboxCurrent();
      const text = itemPrompt(item);
      if (!text) return;
      const ok = await copyText(text);
      if (ok) toast(tx('genCopyPrompt'), false);
      else toast(errText('PROVIDER_ERROR'), true);
    }

    function downloadResult(event) {
      const item = lightboxCurrent();
      const src = item && (item.url || item.thumbSrc);
      if (!src) return;
      if (els.lbDownload && els.lbDownload.tagName === 'A' && els.lbDownload.getAttribute('href')) return;
      if (event) event.preventDefault();
      const link = document.createElement('a');
      link.href = src;
      link.download = downloadName(item);
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
    }

    function insertAtCursor(textarea, text) {
      if (!textarea) return;
      const start = textarea.selectionStart == null ? textarea.value.length : textarea.selectionStart;
      const end = textarea.selectionEnd == null ? textarea.value.length : textarea.selectionEnd;
      textarea.value = `${textarea.value.slice(0, start)}${text}${textarea.value.slice(end)}`;
      const caret = start + text.length;
      textarea.setSelectionRange(caret, caret);
      textarea.focus();
    }

    async function pastePrompt() {
      try {
        const text = await navigator.clipboard.readText();
        if (text && els.prompt) {
          const start = els.prompt.selectionStart == null
            ? els.prompt.value.length : els.prompt.selectionStart;
          const end = els.prompt.selectionEnd == null
            ? els.prompt.value.length : els.prompt.selectionEnd;
          if (els.prompt.value.length - (end - start) + text.length > MAX_PROMPT) {
            warnPromptLimit();
            return;
          }
          insertAtCursor(els.prompt, text);
          updatePromptCount();
          syncPromptHeight(true);
          revealPromptCaret();
        }
      } catch (_) {
        if (els.prompt) els.prompt.focus();
      }
    }

    function bind() {
      on(els.settingsOpen, 'click', () => openDrawer());
      on(els.drawerClose, 'click', () => setDrawer(false));
      on(els.keystate, 'click', () => {
        const provider = currentProvider();
        if (!provider || !provider.keyPresent) openDrawer();
        else void loadProviders({ reload: true, quiet: true });
      });
      on(els.modelMenu, 'click', (event) => {
        const btn = event.target.closest && event.target.closest('[data-gen-model]');
        if (!btn) return;
        event.preventDefault();
        if (btn.dataset.genProvider) state.providerId = btn.dataset.genProvider;
        state.modelId = btn.dataset.genModel;
        renderModelSelect();
        syncModel();
        savePrefs();
        closeChip(els.modelChip);
      });
      on(els.prompt, 'input', onPromptInput);
      on(els.prompt, 'beforeinput', onPromptBeforeInput);
      on(els.prompt, 'paste', onPromptPaste);
      on(els.promptPaste, 'click', () => void pastePrompt());
      on(els.promptClear, 'click', () => {
        if (!els.prompt) return;
        els.prompt.value = '';
        updatePromptCount();
        syncPromptHeight(true);
        els.prompt.focus();
      });
      on(els.promptFromWork, 'click', () => {
        if (window.RealMedia && typeof window.RealMedia.go === 'function') window.RealMedia.go('prompt');
        else location.hash = '#prompt';
      });
      on(els.refInput, 'change', () => {
        if (els.refInput && els.refInput.files && els.refInput.files.length) {
          void addReferenceFiles(els.refInput.files);
        }
        if (els.refInput) els.refInput.value = '';
      });
      on(els.refClear, 'click', () => {
        if (!state.refImages.length) return;
        state.refImages = [];
        renderRefStrip();
        syncPromptHeight(false);
      });
      on(els.refList, 'click', (event) => {
        const rm = event.target.closest && event.target.closest('[data-ref-remove]');
        if (rm) {
          const id = Number(rm.dataset.refRemove);
          state.refImages = state.refImages.filter((item) => item.id !== id);
          renderRefStrip();
          syncPromptHeight(false);
          return;
        }
        const addMore = event.target.closest && event.target.closest('[data-ref-add-more]');
        if (addMore) {
          if (state.refImages.length >= MAX_REF_IMAGES) {
            toast(tx('genRefMax'), true);
            return;
          }
          if (els.refInput) els.refInput.click();
        }
      });
      on(els.composer, 'dragover', (event) => {
        const dt = event.dataTransfer;
        if (!dt || !Array.from(dt.types || []).includes('Files')) return;
        event.preventDefault();
        if (els.composer) els.composer.dataset.dragOver = 'true';
      });
      on(els.composer, 'dragleave', (event) => {
        if (!els.composer) return;
        if (event.relatedTarget && els.composer.contains(event.relatedTarget)) return;
        delete els.composer.dataset.dragOver;
      });
      on(els.composer, 'drop', (event) => {
        if (els.composer) delete els.composer.dataset.dragOver;
        const files = event.dataTransfer && event.dataTransfer.files;
        if (!files || !files.length) return;
        const images = Array.from(files).filter((file) => String(file.type || '').startsWith('image/'));
        if (!images.length) return;
        event.preventDefault();
        void addReferenceFiles(images);
      });
      on(els.grip, 'pointerdown', startGripDrag, { passive: false });
      on(els.grip, 'pointermove', moveGripDrag, { passive: false });
      on(window, 'pointerup', endGripDrag);
      on(window, 'pointercancel', endGripDrag);
      on(els.grip, 'dblclick', (event) => {
        event.preventDefault();
        resetPromptHeight();
      });
      on(els.grip, 'keydown', onGripKeydown);
      on(window, 'resize', () => {
        if (els.prompt) applyPromptHeight(state.promptHeight || state.promptDefaultHeight, false);
      });
      on(els.advancedToggle, 'click', (event) => {
        if (els.advancedToggle && els.advancedToggle.tagName === 'DETAILS') return;
        event.preventDefault();
        setAdvanced(!state.advancedOpen);
      });
      on(els.advancedToggle, 'toggle', () => {
        if (els.advancedToggle && els.advancedToggle.tagName === 'DETAILS') {
          setAdvanced(!!els.advancedToggle.open);
        }
      });
      [els.modelChip, els.ratio, els.tier, els.quality, els.advancedToggle, els.refs].forEach(bindChipDismiss);
      on(document, 'pointerdown', (event) => {
        const target = event.target;
        [els.modelChip, els.ratio, els.tier, els.quality, els.advancedToggle, els.refs].forEach((el) => {
          if (el && el.tagName === 'DETAILS' && el.open && !el.contains(target)) closeChip(el);
        });
        if (els.advancedToggle && els.advancedToggle.tagName !== 'DETAILS' && state.advancedOpen) {
          const inside = els.advancedToggle.contains(target)
            || (els.advancedPanel && els.advancedPanel.contains(target));
          if (!inside) setAdvanced(false);
        }
      }, true);
      on(els.newSession, 'click', (event) => {
        event.preventDefault();
        newSession();
      });
      on(els.refs, 'click', (event) => {
        const item = event.target.closest && event.target.closest('[data-gen-ref]');
        if (!item) return;
        applyRefButton(item);
        closeChip(els.refs);
      });
      on(els.ratio, 'click', (event) => {
        const btn = event.target.closest && event.target.closest('[data-ratio]');
        if (!btn || btn.disabled) return;
        state.ratio = btn.dataset.ratio;
        renderChoices();
        savePrefs();
        if (els.ratio && els.ratio.tagName === 'DETAILS') els.ratio.open = false;
      });
      on(els.tier, 'click', (event) => {
        const btn = event.target.closest && event.target.closest('[data-tier]');
        if (!btn || btn.disabled) return;
        state.tier = btn.dataset.tier;
        renderChoices();
        savePrefs();
        if (els.tier && els.tier.tagName === 'DETAILS') els.tier.open = false;
      });
      on(els.quality, 'click', (event) => {
        const btn = event.target.closest && event.target.closest('[data-quality]');
        if (!btn || btn.disabled) return;
        state.quality = btn.dataset.quality;
        renderChoices();
        savePrefs();
        if (els.quality && els.quality.tagName === 'DETAILS') els.quality.open = false;
      });
      on(els.count, 'change', () => {
        state.count = clamp(Math.round(Number(els.count.value)) || 1, 1, COUNT_MAX);
        updateCount();
        savePrefs();
      });
      on(els.countMinus, 'click', () => {
        state.count = clamp(state.count - 1, 1, COUNT_MAX);
        updateCount();
        savePrefs();
      });
      on(els.countPlus, 'click', () => {
        state.count = clamp(state.count + 1, 1, COUNT_MAX);
        updateCount();
        savePrefs();
      });
      on(els.composer, 'submit', (event) => {
        event.preventDefault();
        void submit();
      });
      on(els.submit, 'click', (event) => {
        event.preventDefault();
        void submit();
      });
      on(els.sheet, 'click', (event) => {
        const cancel = event.target.closest && event.target.closest('[data-job-cancel]');
        if (cancel) {
          event.preventDefault();
          void cancelJobById(cancel.dataset.jobCancel);
          return;
        }
        const retry = event.target.closest && event.target.closest('[data-retry-failure]');
        if (retry) {
          event.preventDefault();
          const failure = state.failures.find((row) => String(row.id) === retry.dataset.retryFailure);
          if (!failure) return;
          if (atCapacity()) {
            toast(errText('RATE_LIMITED'), true);
            return;
          }
          state.failures = state.failures.filter((row) => row !== failure);
          renderSheet();
          if (failure.payload && failure.payload.providerId && failure.payload.modelId
            && failure.payload.width && failure.payload.height) {
            void launch(failure.payload, failure.ratio, failure.tier);
          } else {
            submit();
          }
          return;
        }
        const cell = event.target.closest && event.target.closest('[data-gen-cell][data-cell-key]');
        if (!cell) return;
        const item = doneItems().find((row) => row.key === cell.dataset.cellKey);
        if (item) openLightbox(item);
      });
      on(els.sheet, 'keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const cell = event.target.closest && event.target.closest('[data-gen-cell][data-cell-key]');
        if (!cell) return;
        event.preventDefault();
        const item = doneItems().find((row) => row.key === cell.dataset.cellKey);
        if (item) openLightbox(item);
      });
      on(els.jobs, 'click', (event) => {
        const item = event.target.closest && event.target.closest('[data-job-cancel]');
        if (item) void cancelJobById(item.dataset.jobCancel);
      });
      on(els.historyClear, 'click', () => void clearHistory());
      on(els.lightbox, 'click', (event) => {
        if (event.target === els.lightbox) {
          closeLightbox();
          return;
        }
        if (event.target.closest && event.target.closest('[data-gen-lb-close]')) closeLightbox();
      });
      on(els.lbClose, 'click', () => closeLightbox());
      on(els.lbPrev, 'click', () => stepLightbox(-1));
      on(els.lbNext, 'click', () => stepLightbox(1));
      on(els.lbCopy, 'click', () => void copyPrompt());
      on(els.lbDownload, 'click', (event) => void downloadResult(event));
      on(els.lbFill, 'click', () => {
        const item = lightboxCurrent();
        if (!item) return;
        closeLightbox();
        fillItem(item);
      });
      on(els.lbUseRef, 'click', () => void useItemAsReference(lightboxCurrent()));
      on(els.lbAgain, 'click', () => againFromItem(lightboxCurrent()));
      on(els.lbSync, 'click', () => void syncItem(lightboxCurrent()));
      on(els.lbDelete, 'click', (event) => {
        event.preventDefault();
        requestDelete(lightboxCurrent(), els.lbDelete);
      });
      on(els.spendLimit, 'change', () => void commitSpendLimit());
      on(els.confirmCancel, 'click', () => closeConfirm(true));
      on(els.confirmDelete, 'click', () => {
        const item = state.confirmItem;
        closeConfirm(false);
        if (item) void deleteItem(item);
      });
      on(els.confirm, 'click', (event) => {
        if (event.target === els.confirm
          || (event.target.closest && event.target.closest('[data-gen-confirm-close]'))) {
          closeConfirm(true);
        }
      });
      on(els.drawer, 'click', (event) => {
        if (event.target === els.drawer || (event.target.closest && event.target.closest('[data-gen-drawer-close]'))) {
          setDrawer(false);
        }
      });
      on(document, 'keydown', (event) => {
        if (!mounted) return;
        if (state.confirmOpen) {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeConfirm(true);
          } else if (event.key === 'Tab') {
            trapConfirmFocus(event);
          }
          return;
        }
        if (state.lightboxOpen && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          event.stopPropagation();
          stepLightbox(event.key === 'ArrowLeft' ? -1 : 1);
          return;
        }
        if (event.key === 'Escape') {
          if (state.lightboxOpen) {
            event.preventDefault();
            event.stopPropagation();
            closeLightbox();
            return;
          }
          if (state.drawerOpen) {
            event.preventDefault();
            event.stopPropagation();
            setDrawer(false);
            return;
          }
          const openChip = [els.modelChip, els.ratio, els.tier, els.advancedToggle, els.refs]
            .find((el) => el && el.tagName === 'DETAILS' && el.open);
          if (openChip) {
            event.preventDefault();
            event.stopPropagation();
            closeAllChips();
            return;
          }
          if (state.advancedOpen) {
            event.preventDefault();
            event.stopPropagation();
            setAdvanced(false);
            return;
          }
          if (state.jobs.length) {
            event.preventDefault();
            event.stopPropagation();
            void cancelAllJobs();
          }
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter'
          && !state.drawerOpen && !state.lightboxOpen) {
          if (event.repeat) return;
          event.preventDefault();
          submit();
        }
      }, true);
      on(document, 'realmedia:lang', () => {
        if (!mounted) return;
        syncModel();
        syncGripAria();
        renderDrawer();
        renderRefs();
        renderRefStrip();
        renderSheet();
        renderJobs();
        applySpend(state.spend);
        if (state.lightboxOpen) renderLightbox();
      });
    }

    function init() {
      cacheElements();
      if (!root) root = document.querySelector('[data-view="generate"]');
      initPromptHeight();
      bind();
      renderRefs();
      renderSheet();
      updatePromptCount();
      updateCount();
      renderModelSelect();
      syncModel();
      setText(els.sizeReadout, '—');
      setAdvanced(false);
      renderJobs();
      applySpend(state.spend);
      renderDrawer();
      setLightbox(false);
      void loadProviders({ quiet: true });
      void loadSpend();
      void loadHistory();
      void loadSyncedWorks();
      resumeJob();
    }

    function destroy() {
      mounted = false;
      listenCleanup();
      clearTimers();
      persistJobs();
      if (els.drawer) {
        els.drawer.classList.remove('is-open');
        els.drawer.setAttribute('aria-hidden', 'true');
        els.drawer.setAttribute('inert', '');
      }
      setLightbox(false);
      thumbUrls.forEach((url) => URL.revokeObjectURL(url));
      thumbUrls.clear();
      if (dbPromise && !dbClosed) {
        dbClosed = true;
        const pending = dbPromise;
        dbPromise = null;
        pending.then((db) => {
          try { db.close(); } catch (_) { /* ignore */ }
        }).catch(() => {});
      }
      state.lastError = null;
      state.lastErrorDetail = null;
    }

    function listenCleanup() {
      listeners.abort();
    }

    return {
      init,
      prefill(detail) {
        prefill(detail);
      },
      applyProviders,
      destroy,
    };
  }

  let controller = null;
  let pendingPrefill = null;

  function mount(root) {
    if (controller) return controller;
    controller = createController(root || document);
    controller.init();
    if (pendingPrefill) {
      controller.prefill(pendingPrefill);
      pendingPrefill = null;
    }
    return controller;
  }

  function unmount() {
    if (!controller) return;
    controller.destroy();
    controller = null;
  }

  function prefill(detail) {
    if (!detail) return;
    pendingPrefill = detail;
    if (controller) {
      controller.prefill(detail);
      pendingPrefill = null;
    }
  }

  document.addEventListener('realmedia:prefill', (event) => {
    if (!event || !event.detail) return;
    const view = document.querySelector('[data-view="generate"]');
    if (view && view.hidden) {
      if (window.RealMedia && typeof window.RealMedia.go === 'function') window.RealMedia.go('generate');
      else location.hash = '#generate';
    }
    prefill(event.detail);
  });

  // One refresh is enough for every work synced in this page session. Reload
  // only when the gallery view is actually opening, never under the generator.
  document.addEventListener('realmedia:view', (event) => {
    if (!galleryNeedsRefresh || !event || event.detail !== 'prompt') return;
    galleryNeedsRefresh = false;
    void reloadAfterGallerySync();
  });

  window.RealMediaGenerate = {
    mount,
    unmount,
    prefill,
    get mounted() { return !!controller; },
  };
})();

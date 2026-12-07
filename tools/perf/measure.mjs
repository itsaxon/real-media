#!/usr/bin/env node
/**
 * Reproducible cold-load benchmark for REAL MEDIA.
 *
 *   node tools/perf/measure.mjs --out tmp/perf/baseline.json --label baseline
 *   node tools/perf/measure.mjs --out tmp/perf/after.json --label after
 *
 * Starts its own headless Chrome over CDP, clears the HTTP cache before every
 * scenario, and records the numbers the performance report compares:
 * requests, transfer/decoded bytes, DCL, load, LCP, first-screen image decode,
 * viewer open, Generate mount, and 3 s rAF frame cadence for the dot animations.
 *
 * It never talks to the generation API: the Generate view is only mounted.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = resolve(ROOT, arg('out', 'tmp/perf/result.json'));
const LABEL = arg('label', 'run');
const PORT = Number(arg('port', '4198'));
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${p.method})`));
        else p.resolve(msg.result || {});
        return;
      }
      for (const fn of this.listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }
  waitEvent(method, sessionId, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(`timeout ${method}`)); }, timeout);
      const off = this.on(method, (params, sid) => {
        if (sessionId && sid !== sessionId) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }
}

async function waitHttp(url, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch { /* not up yet */ }
    await sleep(150);
  }
  throw new Error(`Chrome did not start at ${url}`);
}

const chromePort = 9300 + Math.floor(Math.random() * 400);
const profile = resolve(ROOT, `tmp/perf/profile-${LABEL}-${Date.now()}`);
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${chromePort}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--metrics-recording-only', '--mute-audio', '--hide-scrollbars',
  '--force-device-scale-factor=1', '--window-size=1440,900',
  '--disable-features=Translate,OptimizationHints,MediaRouter',
], { stdio: 'ignore', windowsHide: true });

let cdp, sid, exiting = false;
const cleanup = () => {
  if (exiting) return;
  exiting = true;
  try { cdp?.ws.close(); } catch { /* ignore */ }
  try { chrome.kill(); } catch { /* ignore */ }
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ } }, 400);
};
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

try {
  const version = await waitHttp(`http://127.0.0.1:${chromePort}/json/version`);
  cdp = new CDP(new WebSocket(version.webSocketDebuggerUrl));
  await new Promise((res, rej) => {
    cdp.ws.addEventListener('open', res, { once: true });
    cdp.ws.addEventListener('error', rej, { once: true });
  });

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  const S = (method, params) => cdp.send(method, params, sid);

  await S('Page.enable');
  await S('Runtime.enable');
  await S('Network.enable');
  await S('Log.enable');
  await S('Performance.enable');
  await S('Page.bringToFront');
  await S('Emulation.setFocusEmulationEnabled', { enabled: true });
  await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await S('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__perfLcp = [];
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__perfLcp.push({ startTime: e.startTime, size: e.size, url: e.url || '', tag: e.element && e.element.tagName || '' });
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      } catch (_) {}`,
  });

  const consoleLog = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error' || p.type === 'warning') {
      consoleLog.push({ kind: p.type, text: (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ') });
    }
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry && (p.entry.level === 'error' || p.entry.level === 'warning')) {
      consoleLog.push({ kind: p.entry.level, text: p.entry.text, url: p.entry.url });
    }
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    consoleLog.push({ kind: 'exception', text: p.exceptionDetails?.text || '', url: p.exceptionDetails?.url });
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await S('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.text}: ${r.exceptionDetails.exception?.description || ''}`);
    return r.result?.value;
  };
  const poll = async (expression, timeout = 15000, every = 50) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      last = await evaluate(expression);
      if (last) return last;
      await sleep(every);
    }
    throw new Error(`poll timeout: ${expression.slice(0, 120)} (last=${JSON.stringify(last)})`);
  };
  const navigate = async (url, settle = 300) => {
    // always go through about:blank so a hash-only change cannot become a same-document navigation
    let loaded = cdp.waitEvent('Page.loadEventFired', sid, 25000).catch(() => null);
    await S('Page.navigate', { url: 'about:blank' });
    await loaded;
    await S('Network.clearBrowserCache');
    loaded = cdp.waitEvent('Page.loadEventFired', sid, 25000).catch(() => null);
    await S('Page.navigate', { url });
    await loaded;
    await poll(`document.readyState === 'complete' && document.body.classList.contains('is-ready')`, 30000);
    if (settle) await sleep(settle);
  };

  // Wait until resource-timing stops growing: a fixed sleep can snapshot a 23 MB baseline while
  // its hidden gallery is still fetching, which makes the byte totals meaningless.
  const awaitIdle = async (quiet = 700, max = 20000) => {
    const start = Date.now();
    let last = -1, lastChange = Date.now();
    while (Date.now() - start < max) {
      const n = await evaluate(`performance.getEntriesByType('resource').length`);
      if (n !== last) { last = n; lastChange = Date.now(); }
      if (Date.now() - lastChange >= quiet) return n;
      await sleep(100);
    }
    return last;
  };

  const snapshot = async (since = 0) => {
    const raw = await evaluate(`(() => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const res = performance.getEntriesByType('resource')
        .filter((e) => e.startTime >= ${since})
        .map((e) => ({
          url: e.name, initiator: e.initiatorType, start: e.startTime, duration: e.duration,
          transfer: e.transferSize, encoded: e.encodedBodySize, decoded: e.decodedBodySize,
          status: e.responseStatus || 0, protocol: e.nextHopProtocol || '',
        }));
      const lcp = (window.__perfLcp || []).slice();
      return {
        html: { transfer: nav.transferSize || 0, encoded: nav.encodedBodySize || 0, decoded: nav.decodedBodySize || 0 },
        dcl: nav.domContentLoadedEventEnd || 0, load: nav.loadEventEnd || 0,
        res, lcp,
      };
    })()`);
    const sum = (key) => raw.res.reduce((a, r) => a + (r[key] || 0), 0);
    const transfer = raw.html.transfer + sum('transfer');
    const encoded = raw.html.encoded + sum('encoded');
    const decoded = raw.html.decoded + sum('decoded');
    const lcp = raw.lcp.length ? raw.lcp.reduce((a, b) => (b.startTime > a.startTime ? b : a)) : null;
    return {
      requests: raw.res.length + 1,
      transferBytes: transfer,
      encodedBytes: encoded,
      decodedBytes: decoded,
      dcl: Math.round(raw.dcl),
      load: Math.round(raw.load),
      lcp: lcp ? { ms: Math.round(lcp.startTime), size: lcp.size, tag: lcp.tag, url: lcp.url } : null,
      top: raw.res
        .slice()
        .sort((a, b) => b.transfer - a.transfer)
        .slice(0, 20)
        .map((r) => ({ url: r.url.replace(BASE, ''), bytes: r.transfer, decoded: r.decoded, type: r.initiator, status: r.status })),
      resources: raw.res,
    };
  };

  const frameStats = async (expression) => {
    const stamps = await evaluate(expression, true);
    const gaps = [];
    for (let i = 1; i < stamps.length; i++) gaps.push(stamps[i] - stamps[i - 1]);
    const total = stamps.length > 1 ? stamps[stamps.length - 1] - stamps[0] : 0;
    const sorted = gaps.slice().sort((a, b) => a - b);
    return {
      frames: gaps.length,
      seconds: +(total / 1000).toFixed(2),
      avgFrameMs: gaps.length ? +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(2) : null,
      p95FrameMs: sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2) : null,
      maxFrameMs: sorted.length ? +sorted[sorted.length - 1].toFixed(2) : null,
      dropped: gaps.filter((g) => g > 25).length,
    };
  };

  const result = {
    label: LABEL,
    base: BASE,
    viewport: { width: 1440, height: 900, dpr: 1 },
    measuredAt: new Date().toISOString(),
    scenarios: {},
    console: [],
  };

  // 1. home
  await navigate(`${BASE}/`, 0);
  await awaitIdle();
  result.scenarios.home = await snapshot(0);

  const markRect = await evaluate(`(() => { const r = document.querySelector('#home-mark').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  // fire-and-forget: awaiting each dispatch would make the 3 s sampler wait on a busy renderer
  for (let i = 0; i <= 55; i++) {
    const x = markRect.x + markRect.w * (0.15 + 0.7 * (i / 55));
    const y = markRect.y + markRect.h * (0.35 + 0.25 * Math.sin(i / 6));
    S('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' }).catch(() => {});
    await sleep(55);
  }
  const homeFramesP = frameStats(`new Promise((resolve) => {
    const t = []; const t0 = performance.now();
    const loop = (now) => { t.push(now); if (now - t0 < 3000) requestAnimationFrame(loop); else resolve(t); };
    requestAnimationFrame(loop);
  })`);
  result.scenarios.homeFrames = await homeFramesP;

  // 2. gallery, cold full document
  await navigate(`${BASE}/#prompt`, 0);
  const vis = await evaluate(`(async () => {
    const imgs = [...document.querySelectorAll('#grid .cell img')].filter((im) => {
      const r = im.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
    });
    const started = performance.now();
    await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
    return {
      count: imgs.length,
      at: Math.round(performance.now()),
      decodeMs: Math.round(performance.now() - started),
      loaded: imgs.filter((im) => im.complete && im.naturalWidth > 0).length,
      widths: imgs.map((im) => im.naturalWidth),
      natural: imgs.map((im) => ({ w: im.naturalWidth, h: im.naturalHeight, src: new URL(im.currentSrc).pathname })),
    };
  })()`, true);
  await awaitIdle();
  result.scenarios.gallery = await snapshot(0);
  result.scenarios.gallery.visibleImages = vis;
  await sleep(400);

  // 3. open the first work, wait for the original file on #v-img
  const detailMark = await evaluate('performance.now()');
  const viewerShown = await evaluate(`(async () => {
    const t0 = performance.now();
    document.querySelector('#grid .cell .card__open').click();
    const end = t0 + 12000;
    while (performance.now() < end) {
      if (document.documentElement.classList.contains('is-locked')) return Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 20));
    }
    return -1;
  })()`, true);
  const detail = await evaluate(`(async () => {
    const t0 = ${detailMark};
    const im = document.querySelector('#v-img');
    const full = new URL(window.GALLERY_WORKS[0].image, location.href).pathname;
    const end = performance.now() + 12000;
    while (performance.now() < end) {
      let path = '';
      try { path = new URL(im.currentSrc).pathname; } catch (_) {}
      if (im.complete && im.naturalWidth > 0 && path === full) {
        return { at: Math.round(performance.now()), ms: Math.round(performance.now() - t0), width: im.naturalWidth, height: im.naturalHeight, src: path };
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    return { at: Math.round(performance.now()), ms: -1, width: im.naturalWidth, src: im.currentSrc };
  })()`, true);
  result.scenarios.detailOpen = { viewerShownMs: Math.round(viewerShown), ...detail, resources: await snapshot(detailMark) };
  await evaluate(`document.querySelector('#v-close').click()`);
  await sleep(700);

  // 4. gallery interaction: scroll while cards develop
  await evaluate(`window.scrollTo(0, 0)`);
  await sleep(400);
  result.scenarios.galleryFrames = await frameStats(`new Promise((resolve) => {
    const t = []; const t0 = performance.now();
    const sc = setInterval(() => window.scrollBy(0, 110), 90);
    const loop = (now) => { t.push(now); if (now - t0 < 3000) requestAnimationFrame(loop); else { clearInterval(sc); resolve(t); } };
    requestAnimationFrame(loop);
  })`);

  // 5. Generate from a cold home: hash change -> data-active-view="generate"
  await navigate(`${BASE}/`, 0);
  await awaitIdle();
  const genMark = await evaluate('performance.now()');
  const gen = await evaluate(`(async () => {
    const t0 = performance.now();
    document.querySelector('a[data-go="generate"]').click();
    let hashAt = -1, viewAt = -1;
    const end = t0 + 12000;
    while (performance.now() < end) {
      if (hashAt < 0 && location.hash === '#generate') hashAt = performance.now();
      if (document.documentElement.dataset.activeView === 'generate') { viewAt = performance.now(); break; }
      await new Promise((r) => setTimeout(r, 10));
    }
    return { hashMs: Math.round(hashAt - t0), viewMs: Math.round(viewAt - t0), mounted: document.documentElement.dataset.activeView };
  })()`, true);
  await sleep(600);
  await awaitIdle(500);
  result.scenarios.generate = { ...gen, ...(await snapshot(genMark)) };

  result.console = consoleLog.filter((c) => !/favicon|net::ERR_/i.test(c.text || ''));
  result.rawConsole = consoleLog;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(result, null, 2));

  const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
  const s = result.scenarios;
  console.log(`\n${LABEL} — ${BASE}`);
  console.log(`home      ${s.home.requests} req  transfer ${kb(s.home.transferBytes)}  decoded ${kb(s.home.decodedBytes)}  DCL ${s.home.dcl}ms  load ${s.home.load}ms  LCP ${s.home.lcp?.ms ?? '-'}ms`);
  console.log(`gallery   ${s.gallery.requests} req  transfer ${kb(s.gallery.transferBytes)}  decoded ${kb(s.gallery.decodedBytes)}  DCL ${s.gallery.dcl}ms  load ${s.gallery.load}ms  LCP ${s.gallery.lcp?.ms ?? '-'}ms  visible ${s.gallery.visibleImages.count} imgs decoded @${s.gallery.visibleImages.at}ms`);
  console.log(`detail    viewer ${s.detailOpen.viewerShownMs}ms  original ${s.detailOpen.ms}ms  ${s.detailOpen.width}x${s.detailOpen.height}`);
  console.log(`generate  hash ${s.generate.hashMs}ms  visible ${s.generate.viewMs}ms  (${s.generate.requests} req, ${kb(s.generate.transferBytes)})`);
  console.log(`frames    home ${s.homeFrames.avgFrameMs}ms avg, ${s.homeFrames.dropped} drops / ${s.homeFrames.frames}; gallery ${s.galleryFrames.avgFrameMs}ms avg, ${s.galleryFrames.dropped} drops / ${s.galleryFrames.frames}`);
  console.log(`console   ${result.console.length} error/warning`);
  console.log(`saved     ${OUT}\n`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  cleanup();
  await sleep(600);
}
#!/usr/bin/env node
/**
 * Headless functional regression for REAL MEDIA on the local server.
 *
 *   node tools/perf/regress.mjs --port 4198
 *
 * It never generates an image: the Generate view is mounted, its grip and its
 * delete confirmation are exercised against a synthetic IndexedDB history row.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(arg('port', '4198'));
const BASE = `http://127.0.0.1:${PORT}`;
// Expected gallery size is read from works.js, so syncing a new work never
// stales these expectations.
const worksText = readFileSync(resolve(ROOT, 'works.js'), 'utf8');
const WORK_COUNT = JSON.parse(worksText.slice(worksText.indexOf('['), worksText.lastIndexOf(']') + 1)).length;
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
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result || {});
        return;
      }
      for (const fn of this.listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }
}

const port = 9350 + Math.floor(Math.random() * 200);
const profile = resolve(ROOT, `tmp/perf/regress-profile-${Date.now()}`);
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--mute-audio', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1440,900',
], { stdio: 'ignore', windowsHide: true });

let cdp, sid;
const finish = () => { try { cdp?.ws.close(); } catch {} try { chrome.kill(); } catch {} };
process.on('exit', finish);

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};

try {
  let version;
  for (let i = 0; i < 80; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(200); }
  }
  if (!version) throw new Error('Chrome did not start');
  cdp = new CDP(new WebSocket(version.webSocketDebuggerUrl));
  await new Promise((res, rej) => { cdp.ws.addEventListener('open', res, { once: true }); cdp.ws.addEventListener('error', rej, { once: true }); });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  const S = (m, p) => cdp.send(m, p, sid);
  await S('Page.enable'); await S('Runtime.enable'); await S('Network.enable'); await S('Log.enable');
  await S('Page.bringToFront');
  await S('Emulation.setFocusEmulationEnabled', { enabled: true });
  await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const logs = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error' || p.type === 'warning') logs.push({ kind: p.type, text: (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ') });
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry && (p.entry.level === 'error' || p.entry.level === 'warning')) logs.push({ kind: p.entry.level, text: p.entry.text, url: p.entry.url });
  });
  cdp.on('Runtime.exceptionThrown', (p) => logs.push({ kind: 'exception', text: p.exceptionDetails?.text || '', url: p.exceptionDetails?.url }));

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
    throw new Error(`timeout: ${expression.slice(0, 100)} (last=${JSON.stringify(last)})`);
  };
  const navigate = async (url, settle = 500) => {
    // wait for the new document's load event: polling readyState right after Page.navigate can
    // still see the previous document, which is already ready
    const loaded = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', (p, s) => { if (s === sid) { off(); resolve(); } });
      setTimeout(() => { off(); resolve(); }, 20000);
    });
    await S('Page.navigate', { url });
    await loaded;
    await poll(`document.readyState === 'complete' && document.body.classList.contains('is-ready')`, 30000);
    if (settle) await sleep(settle);
  };

  // synthetic history row: the Generate UI's delete confirmation needs a finished render
  await navigate(`${BASE}/`);
  await evaluate(`new Promise((resolve, reject) => {
    const req = indexedDB.open('realmedia-generate', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('history')) {
        const store = db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
        store.createIndex('ts', 'ts');
      }
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('history', 'readwrite');
      tx.objectStore('history').add({
        url: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#333"/></svg>'),
        width: 64, height: 64, prompt: 'regression fixture', modelLabel: 'FIXTURE',
        providerLabel: 'FIXTURE', billing: '', ts: Date.now()
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
  })`, true);

  // gallery
  await navigate(`${BASE}/#prompt`);
  const gallery = await evaluate(`(() => {
    const cells = [...document.querySelectorAll('#grid .cell')];
    const ids = cells.map((c) => c.dataset.id);
    const domIds = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const dupeIds = domIds.filter((id, i) => domIds.indexOf(id) !== i);
    const dupeWorks = ids.filter((id, i) => ids.indexOf(id) !== i);
    return {
      cells: cells.length,
      active: cells.filter((c) => !c.classList.contains('is-gone')).length,
      thumbs: cells.filter((c) => /\\/thumbs\\//.test(c.querySelector('img')?.srcset || '')).length,
      full: cells.filter((c) => /\\/prompt\\/images\\//.test(c.querySelector('img')?.dataset.full || '')).length,
      dupeIds, dupeWorks,
      title: document.title,
    };
  })()`);
  check(`${WORK_COUNT} work cells`, gallery.cells === WORK_COUNT && gallery.active === WORK_COUNT, gallery);
  check('cards advertise derived thumbs', gallery.thumbs === WORK_COUNT, { withSrcset: gallery.thumbs });
  check('no duplicate DOM/work ids', gallery.dupeIds.length === 0 && gallery.dupeWorks.length === 0, { dom: gallery.dupeIds, works: gallery.dupeWorks });

  const i18nBad = await evaluate(`(() => {
    const has = (k) => window.REAL_MEDIA_I18N && window.REAL_MEDIA_I18N.has(k);
    const bad = [];
    document.querySelectorAll('[data-i18n]').forEach((el) => { if (!has(el.dataset.i18n)) bad.push(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-attr]').forEach((el) => {
      el.dataset.i18nAttr.split(',').forEach((pair) => { const k = pair.split(':')[1]; if (!has(k)) bad.push(k); });
    });
    return [...new Set(bad)];
  })()`);
  check('no dangling i18n keys in DOM', i18nBad.length === 0, i18nBad);

  // newest first: works.js appends new works, the page presents the list reversed
  const order = await evaluate(`(() => {
    const cells = [...document.querySelectorAll('#grid .cell')];
    const num = (c) => c.querySelector('.card__num')?.textContent || '';
    return {
      count: cells.length,
      first: cells[0]?.dataset.id, last: cells.at(-1)?.dataset.id,
      firstNo: num(cells[0]), lastNo: num(cells.at(-1)),
      dataCount: document.querySelector('[data-count]')?.textContent,
    };
  })()`);
  check('gallery runs newest first with id-based numbers', Number(order.first) === WORK_COUNT && order.last === '1'
    && order.firstNo === String(WORK_COUNT).padStart(3, '0') && order.lastNo === '001' && order.dataCount === String(WORK_COUNT), order);

  // detail: original file, work switch, shot switch
  await evaluate(`document.querySelector('#grid .cell .card__open').click()`);
  await poll(`document.documentElement.classList.contains('is-locked')`, 8000);
  const detail = await evaluate(`(async () => {
    const im = document.querySelector('#v-img');
    const first = window.GALLERY_WORKS[window.GALLERY_WORKS.length - 1];
    const full = new URL(first.image, location.href).href;
    const end = performance.now() + 8000;
    while (performance.now() < end) {
      if (im.complete && im.naturalWidth && im.currentSrc === full) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return { src: im.currentSrc, nw: im.naturalWidth, nh: im.naturalHeight, want: first.width, title: document.querySelector('#v-title').textContent, no: document.querySelector('#v-no').getAttribute('aria-label') };
  })()`, true);
  check('detail uses the original file', detail.nw === detail.want && /\/images\//.test(detail.src), detail);
  check('detail number follows the work id', detail.no === `No.${String(WORK_COUNT).padStart(3, '0')}`, detail.no);

  const titleBefore = await evaluate(`document.querySelector('#v-title').textContent`);
  await evaluate(`document.querySelector('#v-next').click()`);
  const nextWork = await evaluate(`(async () => {
    const im = document.querySelector('#v-img');
    const next = window.GALLERY_WORKS[window.GALLERY_WORKS.length - 2];
    const full = new URL(next.image, location.href).href;
    const end = performance.now() + 8000;
    while (performance.now() < end) {
      if (im.complete && im.currentSrc === full && im.naturalWidth === next.width) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return { src: im.currentSrc, nw: im.naturalWidth, want: next.width, title: document.querySelector('#v-title').textContent, no: document.querySelector('#v-no').getAttribute('aria-label') };
  })()`, true);
  check('next follows the display order', nextWork.title !== titleBefore && nextWork.nw === nextWork.want, nextWork);

  await evaluate(`document.querySelector('#v-close').click()`);
  await poll(`!document.documentElement.classList.contains('is-locked')`, 8000);

  // a work with more than one render: works 1 and 2 are the last two in display order
  await evaluate(`document.querySelector('#grid .cell[data-id="1"] .card__open').click()`);
  await poll(`document.documentElement.classList.contains('is-locked')`, 8000);
  await evaluate(`document.querySelector('#v-shot-next').click()`);
  const shot = await evaluate(`(async () => {
    const im = document.querySelector('#v-img');
    const full = new URL(window.GALLERY_WORKS[0].shots[1].image, location.href).href;
    const end = performance.now() + 8000;
    while (performance.now() < end) {
      if (im.complete && im.currentSrc === full && im.naturalWidth === window.GALLERY_WORKS[0].shots[1].width) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    return { src: im.currentSrc, nw: im.naturalWidth, want: window.GALLERY_WORKS[0].shots[1].width, count: document.querySelector('#v-shot-count-num').textContent };
  })()`, true);
  check('switch render loads its original', shot.nw === shot.want && shot.count.trim() === '2 / 2', shot);

  // wheel zoom: over the picture the wheel scales it about the cursor, a drag pans it,
  // and wheeling back out fits it again
  const zoomPoint = await evaluate(`(() => { const r = document.querySelector('#v-frame').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  const matrix = `(() => {
    const t = getComputedStyle(document.querySelector('#v-img')).transform;
    const m = t && t !== 'none' ? new DOMMatrixReadOnly(t) : new DOMMatrixReadOnly();
    return { scale: +m.a.toFixed(3), x: +m.e.toFixed(1), y: +m.f.toFixed(1), raw: t, cls: document.querySelector('#v-frame').className };
  })()`;
  await S('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: -240 });
  await sleep(150);
  const zoomedIn = await evaluate(matrix);
  check('wheel over the picture zooms it in', zoomedIn.scale > 1.2 && /is-zoomed/.test(zoomedIn.cls), zoomedIn);

  await S('Input.dispatchMouseEvent', { type: 'mousePressed', x: zoomPoint.x, y: zoomPoint.y, button: 'left', clickCount: 1 });
  await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: zoomPoint.x - 60, y: zoomPoint.y, button: 'left' });
  await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x: zoomPoint.x - 60, y: zoomPoint.y, button: 'left', clickCount: 1 });
  await sleep(120);
  const panned = await evaluate(matrix);
  check('dragging pans the zoomed picture', Math.abs(panned.x) > 8, panned);

  await S('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: 900 });
  await sleep(150);
  const zoomedOut = await evaluate(matrix);
  check('wheel back out fits the picture again', Math.abs(zoomedOut.scale - 1) < .01 && !/is-zoomed/.test(zoomedOut.cls) && !zoomedOut.x && !zoomedOut.y, zoomedOut);

  await evaluate(`document.querySelector('#v-close').click()`);
  await poll(`!document.documentElement.classList.contains('is-locked')`, 8000);

  // layouts still switch and keep every card
  await evaluate(`document.querySelector('[data-layout="rows"]').click()`);
  await sleep(400);
  const rows = await evaluate(`({ layout: document.querySelector('#grid').dataset.layout, cells: document.querySelectorAll('#grid .cell').length })`);
  await evaluate(`document.querySelector('[data-layout="masonry"]').click()`);
  await sleep(400);
  const masonry = await evaluate(`document.querySelector('#grid').dataset.layout`);
  check('layout switch keeps the grid', rows.layout === 'rows' && rows.cells === WORK_COUNT && masonry === 'masonry', { rows, masonry });

  // generate: mount, grip (pointer + keyboard), delete-confirm, back home
  await navigate(`${BASE}/`);
  await evaluate(`document.querySelector('a[data-go="generate"]').click()`);
  await poll(`document.documentElement.dataset.activeView === 'generate'`, 10000);
  await sleep(800);
  const genMounted = await evaluate(`({ view: document.documentElement.dataset.activeView, prompt: !!document.querySelector('#gen-prompt'), history: document.querySelectorAll('.gen-cell[data-cell-key]').length })`);
  check('Generate mounts without generating', genMounted.view === 'generate' && genMounted.prompt && genMounted.history >= 1, genMounted);

  const gripBox = await evaluate(`(() => { const r = document.querySelector('#gen-grip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: parseFloat(getComputedStyle(document.querySelector('#gen-prompt')).height) }; })()`);
  await S('Input.dispatchMouseEvent', { type: 'mousePressed', x: gripBox.x, y: gripBox.y, button: 'left', clickCount: 1 });
  await S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gripBox.x, y: gripBox.y - 46, button: 'left' });
  await S('Input.dispatchMouseEvent', { type: 'mouseReleased', x: gripBox.x, y: gripBox.y - 46, button: 'left', clickCount: 1 });
  await sleep(300);
  const drag = await evaluate(`({ h: parseFloat(getComputedStyle(document.querySelector('#gen-prompt')).height), aria: document.querySelector('#gen-grip').getAttribute('aria-valuenow') })`);
  check('grip drag resizes the prompt', Math.abs(drag.h - gripBox.h) > 8, { before: gripBox.h, after: drag.h, aria: drag.aria });

  // Finished cells are image-only: delete and sync live in the lightbox.
  const doneCell = await evaluate(`(() => {
    const cell = document.querySelector('.gen-cell[data-state="done"][data-cell-key]');
    if (!cell) return null;
    return {
      buttons: cell.querySelectorAll('button').length,
      del: cell.querySelectorAll('[data-gen-del]').length,
      sync: cell.querySelectorAll('[data-gen-sync]').length,
      tabIndex: cell.tabIndex,
      role: cell.getAttribute('role'),
    };
  })()`);
  check('done cell keeps only its image', doneCell && doneCell.buttons === 0 && doneCell.del === 0 && doneCell.sync === 0 && doneCell.tabIndex === 0 && doneCell.role === 'button', doneCell);

  await evaluate(`document.querySelector('.gen-cell[data-state="done"][data-cell-key] .gen-cell__img').click()`);
  const lightbox = await poll(`(() => {
    const box = document.querySelector('#gen-lightbox');
    const del = document.querySelector('#gen-lb-delete');
    const sync = document.querySelector('#gen-lb-sync');
    return box && !box.hidden && box.classList.contains('is-open') && del && sync
      ? { open: true, deleteHidden: del.hidden, syncPresent: !!sync, syncHidden: sync.hidden }
      : null;
  })()`, 4000);
  check('cell click opens the lightbox with its actions', lightbox && lightbox.open === true && lightbox.deleteHidden === false && lightbox.syncPresent === true, lightbox);

  const pressKey = async (key, code, vk) => {
    await S('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
    await S('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };
  await pressKey('Escape', 'Escape', 27);
  await sleep(200);
  check('Esc closes the lightbox', (await evaluate(`document.querySelector('#gen-lightbox').hidden`)) === true);

  const cellKeyboard = [];
  for (const [key, code, vk] of [['Enter', 'Enter', 13], [' ', 'Space', 32]]) {
    await evaluate(`document.querySelector('.gen-cell[data-state="done"][data-cell-key]').focus()`);
    await pressKey(key, code, vk);
    await poll(`!document.querySelector('#gen-lightbox').hidden`, 4000);
    const opened = await evaluate(`document.querySelector('#gen-lightbox').classList.contains('is-open')`);
    await pressKey('Escape', 'Escape', 27);
    await sleep(150);
    const closed = await evaluate(`document.querySelector('#gen-lightbox').hidden`);
    cellKeyboard.push({ key: key === ' ' ? 'Space' : key, opened, closed });
  }
  check('Enter/Space on a cell only opens the lightbox', cellKeyboard.every((r) => r.opened && r.closed), cellKeyboard);

  await evaluate(`document.querySelector('.gen-cell[data-state="done"][data-cell-key] .gen-cell__img').click()`);
  await poll(`!document.querySelector('#gen-lightbox').hidden`, 4000);
  await evaluate(`document.querySelector('#gen-lb-delete').click()`);
  const confirmOpen = await evaluate(`(() => { const el = document.querySelector('#gen-confirm'); return { open: !el.hidden && el.classList.contains('is-open'), text: document.querySelector('#gen-confirm-text').textContent }; })()`);
  check('delete asks for confirmation', confirmOpen.open === true, confirmOpen);
  await evaluate(`document.querySelector('#gen-confirm-cancel').click()`);
  await sleep(200);
  const confirmClosed = await evaluate(`document.querySelector('#gen-confirm').hidden`);
  check('delete can be cancelled', confirmClosed === true, { hidden: confirmClosed });

  await evaluate(`document.querySelector('#gen-lb-delete').click()`);
  await poll(`!document.querySelector('#gen-confirm').hidden`, 4000);
  await evaluate(`document.querySelector('#gen-confirm-delete').click()`);
  await sleep(500);
  const deleted = await evaluate(`document.querySelectorAll('.gen-cell[data-cell-key]').length`);
  check('delete confirmation removes the fixture', deleted === 0, { remaining: deleted });

  await evaluate(`document.querySelector('.gen-view .gen-statusbar .back').click()`);
  await poll(`document.documentElement.dataset.activeView === 'home'`, 10000);
  check('Generate returns home', (await evaluate(`document.documentElement.dataset.activeView`)) === 'home');

  const serious = logs.filter((l) => !/favicon|net::ERR_ABORTED/i.test(l.text || ''));
  check('console has no error or warning', serious.length === 0, serious);

  const out = resolve(ROOT, 'tmp/perf/regress.json');
  writeFileSync(out, JSON.stringify({ base: BASE, results, logs }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed; ${out}`);
  if (failed.length) process.exitCode = 1;
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  finish();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
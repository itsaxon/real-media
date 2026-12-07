(() => {
  'use strict';

  const I18N = window.REAL_MEDIA_I18N || { tx: (key) => key, apply: () => {} };
  const tx = (key, vars) => I18N.tx(key, vars);
  const MAX = 8000;
  const API = '/api/prompts/local';
  const ORDER = ['场景', '人物', '妆容', '表情', '身材', '腹部', '皮肤', '姿态', '服装', '面料质感', '光线', '构图', '相机参数', '画面质感'];
  const ALIAS = { 环境: '场景' };
  const LABELS = Array.from(new Set([...ORDER, ...Object.keys(ALIAS)]))
    .sort((a, b) => b.length - a.length);
  const LABEL_RE = new RegExp(`(${LABELS.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[：:]`, 'g');
  const $ = (sel, root = document) => root.querySelector(sel);
  const link = $('#prompt-entry-link');
  const list = $('#prompt-entry-list');
  const unavailable = $('#prompt-entry-unavailable');
  const rows = new Map();
  let state = { enabled: false, prompts: {} };

  function normalizedText(value) {
    return String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/^\uFEFF/, '')
      .replace(/^\s{0,3}#{1,6}\s*/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/```[a-zA-Z0-9_-]*\n?/g, '')
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function formatPrompt(raw) {
    const text = normalizedText(raw);
    if (!text) return '';
    const matches = Array.from(text.matchAll(LABEL_RE));
    if (!matches.length) return text;
    const prefix = text.slice(0, matches[0].index).trim();
    const found = new Map();
    matches.forEach((match, index) => {
      const label = ALIAS[match[1]] || match[1];
      const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
      const content = text.slice(match.index + match[0].length, end).replace(/\s+/g, ' ').trim();
      if (!content) return;
      found.set(label, found.has(label) ? `${found.get(label)} ${content}` : content);
    });
    const body = ORDER.filter((label) => found.has(label))
      .map((label) => `${label}：${found.get(label)}`);
    if (prefix) body.unshift(prefix);
    return body.join('\n\n');
  }

  function stateKey() {
    return { enabled: state.enabled === true, prompts: { ...state.prompts } };
  }

  function announce() {
    window.REAL_MEDIA_LOCAL_PROMPTS = stateKey();
    document.dispatchEvent(new CustomEvent('realmedia:local-prompts', { detail: stateKey() }));
  }

  function setStatus(row, key, kind, detail) {
    if (!row || !row.status) return;
    row.statusKey = key || '';
    row.statusKind = kind || '';
    row.status.textContent = key ? tx(key) + (detail ? ` · ${detail}` : '') : '';
    row.status.dataset.state = kind || '';
  }

  function setCount(row) {
    if (row) row.count.textContent = `${row.text.value.length} / ${MAX}`;
  }

  function setValue(row, value, hasLocal) {
    const text = value == null ? '' : String(value);
    row.text.value = text;
    row.dirty = false;
    row.hasLocal = hasLocal === undefined ? !!text.trim() : !!hasLocal;
    if (row.note) row.note.hidden = row.hasLocal;
    setCount(row);
  }

  function buildRow(work) {
    const row = { id: String(work.id), work };
    const item = document.createElement('article');
    item.className = 'entry-item';
    item.dataset.id = row.id;
    const image = document.createElement('img');
    image.className = 'entry-thumb';
    image.src = work.thumb || work.image;
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;
    const body = document.createElement('div');
    body.className = 'entry-body';
    const top = document.createElement('div');
    top.className = 'entry-top';
    const no = document.createElement('span');
    no.className = 'entry-no mono';
    no.textContent = `#${work.no || row.id}`;
    const name = document.createElement('span');
    name.className = 'entry-name';
    name.textContent = work.title || row.id;
    const count = document.createElement('span');
    count.className = 'entry-count mono';
    const note = document.createElement('p');
    note.className = 'entry-status entry-note mono';
    note.style.margin = '0';
    note.dataset.i18n = 'promptEntryNoLocal';
    note.textContent = tx('promptEntryNoLocal');
    note.hidden = true;
    const text = document.createElement('textarea');
    text.className = 'entry-text';
    text.rows = 4;
    text.maxLength = MAX;
    text.placeholder = tx('promptEntryPlaceholder');
    text.setAttribute('aria-label', work.title || row.id);
    text.setAttribute('data-i18n-attr', 'placeholder:promptEntryPlaceholder');
    const acts = document.createElement('div');
    acts.className = 'entry-acts';
    const mkButton = (key, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `entry-act ${cls || ''}`.trim();
      b.dataset.i18n = key;
      b.textContent = tx(key);
      return b;
    };
    const format = mkButton('promptEntryFormat');
    const save = mkButton('promptEntrySave', 'entry-act--primary');
    const clear = mkButton('promptEntryClear', 'entry-act--danger');
    const status = document.createElement('p');
    status.className = 'entry-status mono';
    status.setAttribute('role', 'status');
    acts.append(format, save, clear);
    body.append(top, note, text, acts, status);
    top.append(no, name, count);
    item.append(image, body);
    row.text = text;
    row.count = count;
    row.note = note;
    row.status = status;
    row.buttons = { format, save, clear };
    row.el = item;

    text.addEventListener('input', () => {
      row.dirty = true;
      setCount(row);
      const over = text.value.length > MAX;
      setStatus(row, over ? 'promptEntryTooLong' : '', over ? 'error' : '');
    });
    text.addEventListener('paste', (event) => {
      const data = event.clipboardData ? event.clipboardData.getData('text') : '';
      if (!data) return;
      const start = text.selectionStart == null ? text.value.length : text.selectionStart;
      const end = text.selectionEnd == null ? text.value.length : text.selectionEnd;
      if (text.value.length - (end - start) + data.length > MAX) {
        event.preventDefault();
        setStatus(row, 'promptEntryTooLong', 'error');
      }
    });
    format.addEventListener('click', () => {
      text.value = formatPrompt(text.value);
      row.dirty = true;
      setCount(row);
      setStatus(row, 'promptEntryFormatted', 'ok');
      text.focus({ preventScroll: true });
    });
    save.addEventListener('click', () => void saveRow(row, text.value, 'promptEntrySaved'));
    clear.addEventListener('click', () => void saveRow(row, '', 'promptEntryCleared'));
    return row;
  }

  async function saveRow(row, value, successKey) {
    if (!row || row.saving) return;
    row.saving = true;
    Object.values(row.buttons).forEach((button) => { button.disabled = true; });
    setStatus(row, '', '');
    try {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, text: value }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 403) applyState({ ...state, enabled: false });
        throw new Error((data && data.error && data.error.message) || tx('promptEntrySaveFailed'));
      }
      const empty = !String(value || '').trim();
      if (empty) delete state.prompts[row.id];
      else state.prompts[row.id] = value;
      setValue(row, empty ? '' : value, !empty);
      setStatus(row, successKey, 'ok');
      announce();
    } catch (err) {
      setStatus(row, 'promptEntrySaveFailed', 'error', err && err.message ? String(err.message) : '');
    } finally {
      row.saving = false;
      Object.values(row.buttons).forEach((button) => { button.disabled = false; });
    }
  }

  function renderRows() {
    if (!list || rows.size) return;
    const works = (window.GALLERY && Array.isArray(window.GALLERY.works)) ? window.GALLERY.works : [];
    works.forEach((work) => {
      const row = buildRow(work);
      rows.set(row.id, row);
      list.appendChild(row.el);
    });
  }

  function applyState(next) {
    const incoming = next && typeof next === 'object' ? next : {};
    const source = incoming.prompts && typeof incoming.prompts === 'object' ? incoming.prompts : {};
    const prompts = {};
    Object.keys(source).forEach((id) => {
      const text = source[id];
      if (typeof text === 'string' && text.trim()) prompts[id] = text;
    });
    state = { enabled: incoming.enabled === true, prompts };
    if (link) link.hidden = !state.enabled;
    if (unavailable) unavailable.hidden = state.enabled;
    if (list) list.hidden = !state.enabled;
    if (state.enabled) {
      renderRows();
      rows.forEach((row, id) => {
        if (row.dirty) return;
        const hasLocal = Object.prototype.hasOwnProperty.call(state.prompts, id);
        setValue(row, hasLocal ? state.prompts[id] : '', hasLocal);
      });
    }
    announce();
  }

  async function load() {
    try {
      const response = await fetch(API, { headers: { Accept: 'application/json' } });
      const data = await response.json();
      applyState(data);
    } catch (_) {
      applyState({ enabled: false, prompts: {} });
    }
  }

  document.addEventListener('realmedia:lang', () => {
    rows.forEach((row) => {
      if (row.statusKey) setStatus(row, row.statusKey, row.statusKind, '');
      setCount(row);
    });
    if (window.REAL_MEDIA_I18N && typeof window.REAL_MEDIA_I18N.apply === 'function') {
      window.REAL_MEDIA_I18N.apply();
    }
  });

  window.REAL_MEDIA_PROMPT_FORMAT = formatPrompt;
  // One fetch on first paint (it decides whether the local entry link is shown) and one on entering
  // the entry view. Every view change used to re-download the same 100 kB JSON.
  document.addEventListener('realmedia:view', (event) => { if (event.detail === 'prompt-entry') void load(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load, { once: true });
  else void load();
})();
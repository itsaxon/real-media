import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROJECT_ROOT } from './config.mjs';
import { ApiError } from './util.mjs';

/**
 * Temporary local prompt entry. This file is intentionally outside git:
 * server/local/prompts.local.json, created with enabled:true and no prompts.
 * Set enabled:false to close the entry and the write endpoint; saved prompts
 * stay in the file.
 *
 * The text is never logged. GET /api/prompts/local returns it so the browser
 * can show the local override; there is no cloud storage.
 */
const LOCAL_DIR = join(PROJECT_ROOT, 'server', 'local');
const LOCAL_FILE = join(LOCAL_DIR, 'prompts.local.json');
const ID_RE = /^[1-9]\d{0,2}$/;
const MAX_TEXT = 8000;

function defaults() {
  return { enabled: false, prompts: {} };
}

function readState() {
  try {
    const parsed = JSON.parse(readFileSync(LOCAL_FILE, 'utf8'));
    const prompts = {};
    const source = parsed && parsed.prompts && typeof parsed.prompts === 'object'
      ? parsed.prompts
      : {};
    Object.keys(source).forEach((id) => {
      const text = source[id];
      if (!ID_RE.test(id) || typeof text !== 'string' || !text.trim()) return;
      prompts[id] = text;
    });
    return { enabled: parsed && parsed.enabled === true, prompts };
  } catch (_) {
    return defaults();
  }
}

export function getLocalPrompts() {
  return readState();
}

export function saveLocalPrompt(id, text) {
  const key = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
  if (!ID_RE.test(key)) {
    throw new ApiError('BAD_REQUEST', 'id 必须是 1–999 的数字', 400);
  }
  if (typeof text !== 'string') {
    throw new ApiError('BAD_REQUEST', 'text 必须是字符串', 400);
  }
  const empty = !text.trim();
  if (text.length > MAX_TEXT) {
    throw new ApiError('BAD_REQUEST', `text 不能超过 ${MAX_TEXT} 个字符`, 400);
  }
  const state = readState();
  if (!state.enabled) {
    throw new ApiError('FORBIDDEN', '提示词录入已关闭', 403);
  }
  if (empty) delete state.prompts[key];
  else state.prompts[key] = text;
  const payload = { enabled: state.enabled, prompts: state.prompts };
  const tmp = `${LOCAL_FILE}.tmp-${process.pid}`;
  try {
    mkdirSync(dirname(LOCAL_FILE), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, LOCAL_FILE);
  } catch (_) {
    throw new ApiError('BAD_REQUEST', '无法写入本地提示词文件（请检查目录权限）', 500);
  }
  return { ok: true };
}
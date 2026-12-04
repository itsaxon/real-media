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
const IDS = ['1', '2', '3', '4', '5'];
const MAX_TEXT = 8000;

function emptyPrompts() {
  const prompts = {};
  IDS.forEach((id) => { prompts[id] = ''; });
  return prompts;
}

function defaults() {
  return { enabled: false, prompts: emptyPrompts() };
}

function readState() {
  try {
    const parsed = JSON.parse(readFileSync(LOCAL_FILE, 'utf8'));
    const prompts = emptyPrompts();
    const source = parsed && parsed.prompts && typeof parsed.prompts === 'object'
      ? parsed.prompts
      : {};
    IDS.forEach((id) => {
      prompts[id] = typeof source[id] === 'string' ? source[id] : '';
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
  const key = String(id);
  if (!IDS.includes(key)) {
    throw new ApiError('BAD_REQUEST', 'id 必须是 1–5', 400);
  }
  if (typeof text !== 'string') {
    throw new ApiError('BAD_REQUEST', 'text 必须是字符串', 400);
  }
  if (text.length > MAX_TEXT) {
    throw new ApiError('BAD_REQUEST', `text 不能超过 ${MAX_TEXT} 个字符`, 400);
  }
  const state = readState();
  if (!state.enabled) {
    throw new ApiError('FORBIDDEN', '提示词录入已关闭', 403);
  }
  state.prompts[key] = text;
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
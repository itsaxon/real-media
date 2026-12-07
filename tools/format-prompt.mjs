#!/usr/bin/env node
/**
 * Re-format one work's prompt in works.js with the same pure function the
 * gallery sync uses (server/gallery.mjs formatPromptForStorage, a mirror of
 * prompt-entry.js formatPrompt). For fixing historical entries.
 *
 *   node tools/format-prompt.mjs --id 26 --dry-run   # print a diff summary only
 *   node tools/format-prompt.mjs --id 26             # rewrite that one prompt
 *
 * Only the JSON string of that single prompt is replaced; every other byte of
 * works.js stays untouched. Before writing, the tool verifies the body content
 * is preserved: same per-label content and same non-whitespace character
 * multiset (label order / alias / blank-line changes are the point).
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatPromptForStorage } from '../server/gallery.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKS_PATH = join(ROOT, 'works.js');

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
};
const dryRun = args.includes('--dry-run');
const id = arg('id');
if (!id) {
  console.error('usage: node tools/format-prompt.mjs --id <workId> [--dry-run]');
  process.exit(2);
}

// Analysis helpers use the same label set as the formatter (prompt-entry.js).
const ORDER = ['场景', '人物', '妆容', '表情', '身材', '腹部', '皮肤', '姿态', '服装', '面料质感', '光线', '构图', '相机参数', '画面质感'];
const ALIAS = { 环境: '场景' };
const LABELS = Array.from(new Set([...ORDER, ...Object.keys(ALIAS)]))
  .sort((a, b) => b.length - a.length);
const LABEL_RE = new RegExp(`(${LABELS.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[：:]`, 'g');

const sha = (s) => createHash('sha256').update(s).digest('hex');
const nonspace = (s) => String(s).replace(/\s+/g, '');
const sortedNonspace = (s) => [...nonspace(s)].sort().join('');
const paragraphs = (s) => String(s).split(/\n{2,}/).filter((p) => p.trim());
const labelSeq = (s) => Array.from(String(s).matchAll(LABEL_RE)).map((m) => m[1]);

function contentByLabel(s) {
  const text = String(s);
  const matches = Array.from(text.matchAll(LABEL_RE));
  const map = {};
  matches.forEach((match, index) => {
    const label = ALIAS[match[1]] || match[1];
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const content = text.slice(match.index + match[0].length, end).replace(/\s+/g, ' ').trim();
    if (!content) return;
    map[label] = map[label] ? `${map[label]} ${content}` : content;
  });
  return map;
}

const text = readFileSync(WORKS_PATH, 'utf8');
const start = text.indexOf('[');
const end = text.lastIndexOf(']');
if (start < 0 || end <= start) {
  console.error('works.js: cannot find the works array');
  process.exit(1);
}
let works;
try {
  works = JSON.parse(text.slice(start, end + 1));
} catch (_) {
  console.error('works.js: not a valid JSON array');
  process.exit(1);
}
const work = works.find((w) => String(w && w.id != null ? w.id : '') === String(id));
if (!work) {
  console.error(`work ${id} not found in works.js`);
  process.exit(1);
}

const before = String(work.prompt ?? '');
const after = formatPromptForStorage(before);

const summary = {
  id: String(id),
  chars: { before: before.length, after: after.length },
  nonspaceChars: { before: nonspace(before).length, after: nonspace(after).length },
  paragraphs: { before: paragraphs(before).length, after: paragraphs(after).length },
  labelSeq: { before: labelSeq(before), after: labelSeq(after) },
  sha256: {
    raw: { before: sha(before), after: sha(after) },
    nonspace: { before: sha(nonspace(before)), after: sha(nonspace(after)) },
    sortedNonspace: { before: sha(sortedNonspace(before)), after: sha(sortedNonspace(after)) },
  },
};
const sameMultiset = sortedNonspace(before) === sortedNonspace(after);
const beforeMap = contentByLabel(before);
const afterMap = contentByLabel(after);
// Key order differs by design (that is the re-ordering); compare per key.
const beforeKeys = Object.keys(beforeMap).sort();
const afterKeys = Object.keys(afterMap).sort();
const sameContent = beforeKeys.length === afterKeys.length
  && beforeKeys.every((k, i) => k === afterKeys[i] && beforeMap[k] === afterMap[k]);
summary.preserved = { sortedNonspaceMultiset: sameMultiset, perLabelContent: sameContent };

console.log(JSON.stringify(summary, null, 2));

if (before === after) {
  console.log('prompt already formatted; nothing to do');
  process.exit(0);
}
if (!sameMultiset || !sameContent) {
  console.error('ABORT: formatting would change the body content; nothing written');
  process.exit(1);
}
if (dryRun) {
  console.log('dry-run: works.js not modified');
  process.exit(0);
}

// Surgical replacement: swap exactly the one encoded prompt string so every
// other byte of works.js (all other works included) is preserved verbatim.
const oldJson = JSON.stringify(before);
const newJson = JSON.stringify(after);
const at = text.indexOf(oldJson);
if (at < 0 || text.indexOf(oldJson, at + 1) >= 0) {
  console.error('ABORT: prompt string not found uniquely in works.js; nothing written');
  process.exit(1);
}
const next = text.slice(0, at) + newJson + text.slice(at + oldJson.length);
const tmp = join(dirname(WORKS_PATH), `.works.js.fmt-${process.pid}-${randomBytes(4).toString('hex')}`);
try {
  writeFileSync(tmp, next, { flag: 'wx' });
  renameSync(tmp, WORKS_PATH);
} catch (err) {
  try { unlinkSync(tmp); } catch (_) { /* already gone */ }
  throw err;
}
console.log(`works.js updated: work ${id} prompt formatted in place (${before.length} → ${after.length} chars)`);
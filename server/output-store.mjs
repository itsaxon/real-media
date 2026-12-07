/**
 * Disk persistence for generated originals.
 *
 * A job's images live in process memory only, so a server restart used to lose
 * every original (and gallery sync then failed with "原图已过期"). As soon as a
 * job succeeds, jobs.mjs calls persistJobImages() without awaiting it: the
 * bytes are copied verbatim to
 *
 *   <REALMEDIA_OUTPUT_DIR or .cache/generated>/<YYYY-MM-DD>/<jobId>-<index>.<ext>
 *   …/<jobId>-<index>.json
 *
 * The sidecar JSON carries the prompt, dimensions, model and provider so
 * POST /api/gallery/sync can rebuild the same work from disk after a restart.
 * Writes are one-shot (skip when the pair already exists) and atomic
 * (tmp file + rename). Failures only ever produce a warning in jobs.mjs.
 */
import {
  existsSync, mkdirSync, readdirSync, readFileSync,
} from 'node:fs';
import { promises as fsp } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { PROJECT_ROOT } from './config.mjs';
import { sniffImageMime } from './util.mjs';

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Default: <project>/.cache/generated (gitignored). REALMEDIA_OUTPUT_DIR wins. */
export function outputRoot() {
  const override = String(process.env.REALMEDIA_OUTPUT_DIR || '').trim();
  return override ? resolve(override) : join(PROJECT_ROOT, '.cache', 'generated');
}

export function outputDateDir(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function imageExtension(mime, buffer) {
  return EXT_BY_MIME[mime] || EXT_BY_MIME[sniffImageMime(buffer)] || 'bin';
}

async function writeAtomic(target, data) {
  const dir = dirname(target);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = join(
    dir,
    `.${basename(target)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`,
  );
  try {
    await fsp.writeFile(tmp, data, { flag: 'wx' });
    await fsp.rename(tmp, target);
  } catch (err) {
    try { await fsp.unlink(tmp); } catch (_) { /* already gone */ }
    throw err;
  }
}

function buildMeta(job, index, image, filename) {
  const params = job.params || {};
  return {
    jobId: String(job.id),
    index,
    prompt: typeof params.prompt === 'string' ? params.prompt : '',
    negative: typeof params.negative === 'string' ? params.negative : null,
    providerId: String(job.providerId || ''),
    modelId: String(job.modelId || ''),
    modelLabel: String(job.modelLabel || ''),
    width: Number(image.width) || Number(params.width) || 0,
    height: Number(image.height) || Number(params.height) || 0,
    ratio: String(job.ratio || ''),
    tier: String(job.tier || ''),
    mime: String(image.mime || ''),
    bytes: image.buffer.length,
    createdAt: Number(job.finishedAt) || Date.now(),
    filename,
  };
}

/**
 * Copies every image of a succeeded job to disk, one pair (original + JSON) per
 * index. Existing pairs are skipped, so a retry never overwrites the first
 * bytes. Resolves to the list of files actually written; rejects on the first
 * filesystem error (the caller logs one warning and keeps the job successful).
 */
export async function persistJobImages(job) {
  const images = Array.isArray(job && job.images) ? job.images : [];
  if (!job || !JOB_ID_RE.test(String(job.id || '')) || !images.length) return [];
  const dir = join(outputRoot(), outputDateDir());
  const written = [];
  for (const [index, image] of images.entries()) {
    if (!image || !Buffer.isBuffer(image.buffer) || !image.buffer.length) continue;
    const mime = image.mime || sniffImageMime(image.buffer) || '';
    const ext = imageExtension(mime, image.buffer);
    const filename = `${job.id}-${index}.${ext}`;
    const imagePath = join(dir, filename);
    const metaPath = join(dir, `${job.id}-${index}.json`);
    const hasImage = existsSync(imagePath);
    if (hasImage && existsSync(metaPath)) continue;
    if (!hasImage) {
      await writeAtomic(imagePath, image.buffer);
      written.push(imagePath);
    }
    const meta = buildMeta(job, index, { ...image, mime }, filename);
    await writeAtomic(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
    written.push(metaPath);
  }
  return written;
}

/**
 * Looks up a persisted image by job id + index. Newest date directory first;
 * the image name comes from the sidecar's `filename` (with a prefix scan as a
 * fallback). Returns { buffer, mime, meta, path } or null.
 */
export function findStoredImage(jobId, index) {
  const id = String(jobId || '');
  if (!JOB_ID_RE.test(id) || !Number.isInteger(index) || index < 0) return null;
  const root = outputRoot();
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return null;
  }
  const dates = entries
    .filter((entry) => entry.isDirectory() && DATE_DIR_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const prefix = `${id}-${index}.`;
  const metaName = `${id}-${index}.json`;
  for (const date of dates) {
    const dir = join(root, date);
    let files;
    try {
      files = readdirSync(dir);
    } catch (_) {
      continue;
    }
    if (!files.includes(metaName)) continue;
    let meta;
    try {
      meta = JSON.parse(readFileSync(join(dir, metaName), 'utf8'));
    } catch (_) {
      continue;
    }
    if (!meta || typeof meta !== 'object') continue;
    let imageName = typeof meta.filename === 'string' ? meta.filename : '';
    if (!imageName || !files.includes(imageName)) {
      imageName = files.find((name) => (
        name.startsWith(prefix) && name !== metaName && !name.startsWith('.')
      )) || '';
    }
    if (!imageName) continue;
    let buffer;
    try {
      buffer = readFileSync(join(dir, imageName));
    } catch (_) {
      continue;
    }
    if (!buffer.length) continue;
    const mime = (typeof meta.mime === 'string' && meta.mime)
      || sniffImageMime(buffer)
      || '';
    return {
      buffer,
      mime,
      meta,
      path: join(dir, imageName),
    };
  }
  return null;
}

/** Exposed for tests/tools; not used by the HTTP routes. */
export function ensureOutputDir() {
  mkdirSync(outputRoot(), { recursive: true });
  return outputRoot();
}
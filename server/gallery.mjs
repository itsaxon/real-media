/**
 * Local PROMPT-gallery writer for GENERATE results.
 *
 * The browser owns the two derived WebP thumbnails (long edge 960 and 480) and
 * posts them as data URLs. This module never decodes or re-encodes the original
 * image: the bytes held by the in-memory job are written verbatim. works.js is
 * parsed as the JSON array assigned to window.GALLERY_WORKS, one entry is
 * appended, and the file is replaced atomically.
 *
 * All syncs run through one in-process promise chain so concurrent requests
 * cannot read the same "highest id" or overwrite each other's works.js.
 */
import { randomBytes } from 'node:crypto';
import {
  copyFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { LIMITS, PROJECT_ROOT } from './config.mjs';
import { getJobSyncMeta } from './jobs.mjs';
import {
  ApiError, imageDimensions, parseDataUrl, sniffImageMime,
} from './util.mjs';

const WORKS_PATH = join(PROJECT_ROOT, 'works.js');
const WORKS_BACKUP_PATH = `${WORKS_PATH}.bak`;
const IMAGES_DIR = join(PROJECT_ROOT, 'media', 'prompt', 'images');
const THUMBS_DIR = join(PROJECT_ROOT, 'media', 'prompt', 'thumbs');
const THUMBS_SM_DIR = join(THUMBS_DIR, 'sm');

export const GALLERY_SYNC_BODY_BYTES = 8 * 1024 * 1024;

const THUMB_DATAURL_PREFIX = 'data:image/webp;base64,';
const THUMB_DATAURL_MAX = 6 * 1024 * 1024;
const THUMB_BYTES_MAX = 4 * 1024 * 1024;
const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

let syncChain = Promise.resolve();

/** Runs one sync at a time; a rejected sync does not break the chain. */
function serialized(task) {
  const run = syncChain.then(() => task(), () => task());
  syncChain = run.then(() => undefined, () => undefined);
  return run;
}

function badRequest(message) {
  return new ApiError('BAD_REQUEST', message, 400);
}

function syncFailed(message) {
  return new ApiError('SYNC_FAILED', message, 500);
}

function readWorksText() {
  try {
    return readFileSync(WORKS_PATH, 'utf8');
  } catch (_) {
    throw syncFailed('无法读取 works.js，请检查文件权限');
  }
}

function parseWorks(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) throw syncFailed('works.js 格式不正确，找不到作品数组');
  let works;
  try {
    works = JSON.parse(text.slice(start, end + 1));
  } catch (_) {
    throw syncFailed('works.js 不是合法的 JSON 数组');
  }
  if (!Array.isArray(works)) throw syncFailed('works.js 的作品列表不是数组');
  return works;
}

function writeFileAtomic(target, data) {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = join(
    dir,
    `.${basename(target)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`,
  );
  try {
    writeFileSync(tmp, data, { flag: 'wx' });
    renameSync(tmp, target);
  } catch (err) {
    try { unlinkSync(tmp); } catch (_) { /* already gone */ }
    throw err;
  }
}

function removeFiles(paths) {
  for (const path of paths) {
    try { unlinkSync(path); } catch (_) { /* already gone */ }
  }
}

function localDate() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function nextWorkId(works) {
  let max = 0;
  for (const work of works) {
    const raw = String(work && work.id != null ? work.id : '');
    if (!/^[0-9]+$/.test(raw)) continue;
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value > max) max = value;
  }
  return String(max + 1);
}

function validateThumb(value, label) {
  if (typeof value !== 'string' || !value.startsWith(THUMB_DATAURL_PREFIX)) {
    throw badRequest(`${label} 必须是 ${THUMB_DATAURL_PREFIX} 开头的 WebP dataURL`);
  }
  if (value.length > THUMB_DATAURL_MAX) {
    throw badRequest(`${label} 超过大小上限`);
  }
  const parsed = parseDataUrl(value);
  if (!parsed || parsed.mime !== 'image/webp') {
    throw badRequest(`${label} 不是合法的 WebP dataURL`);
  }
  if (!parsed.buffer.length) throw badRequest(`${label} 是空的`);
  if (parsed.buffer.length > THUMB_BYTES_MAX) {
    throw badRequest(`${label} 超过大小上限`);
  }
  // The prefix is only a claim: confirm the decoded bytes really are WebP.
  if (sniffImageMime(parsed.buffer) !== 'image/webp') {
    throw badRequest(`${label} 的内容不是 WebP`);
  }
  return parsed.buffer;
}

function validateRequest(body) {
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
  if (!JOB_ID_RE.test(jobId)) {
    throw badRequest('jobId 不合法');
  }
  const index = body.index;
  if (!Number.isInteger(index) || index < 0 || index >= LIMITS.maxImages) {
    throw badRequest(`index 必须是 0–${LIMITS.maxImages - 1} 的整数`);
  }
  const thumbs = body.thumbs;
  if (!thumbs || typeof thumbs !== 'object' || Array.isArray(thumbs)) {
    throw badRequest('thumbs 必须包含 md 与 sm 两个 dataURL');
  }
  return {
    jobId,
    index,
    thumbs: {
      md: validateThumb(thumbs.md, 'thumbs.md'),
      sm: validateThumb(thumbs.sm, 'thumbs.sm'),
    },
  };
}

function buildWork(workId, job, index, paths) {
  const image = job.image;
  const dimensions = imageDimensions(image.buffer);
  if (!dimensions || !dimensions.width || !dimensions.height) {
    throw syncFailed('无法从原图字节读取宽高');
  }
  const ext = EXT_BY_MIME[image.mime] || EXT_BY_MIME[sniffImageMime(image.buffer)];
  if (!ext) throw syncFailed('原图格式不受支持，只能保存 JPEG / PNG / WebP');
  const px = `${dimensions.width} × ${dimensions.height}`;
  const model = String(job.modelLabel || job.modelId || '').toUpperCase();
  const imagePath = `media/prompt/images/${basename(paths.image)}`;
  const thumbPath = `media/prompt/thumbs/${basename(paths.thumb)}`;
  return {
    id: workId,
    title: `Work ${workId}`,
    image: imagePath,
    thumb: thumbPath,
    width: dimensions.width,
    height: dimensions.height,
    // The prompt is copied exactly as the job received it; never trimmed.
    prompt: String(job.prompt ?? ''),
    tags: ['Portrait'],
    date: localDate(),
    params: { Model: model || 'UNKNOWN' },
    avif: false,
    shots: [{
      image: imagePath,
      thumb: thumbPath,
      width: dimensions.width,
      height: dimensions.height,
      px,
    }],
    px,
    // Not rendered by the gallery; used for idempotency and provenance.
    source: { jobId: job.jobId, index },
  };
}

function findExisting(works, jobId, index) {
  return works.find((work) => work
    && work.source
    && String(work.source.jobId) === jobId
    && Number(work.source.index) === index) || null;
}

/**
 * POST /api/gallery/sync
 * body: { jobId, index, thumbs: { md: dataURL, sm: dataURL } }
 */
export function syncGalleryWork(body) {
  const input = validateRequest(body);
  return serialized(async () => {
    const text = readWorksText();
    const works = parseWorks(text);

    // Idempotency is checked before touching the job: a synced work stays
    // addressable even after its in-memory original has expired.
    const existing = findExisting(works, input.jobId, input.index);
    if (existing) {
      return { work: existing, created: false, total: works.length };
    }

    const job = getJobSyncMeta(input.jobId, input.index);
    if (!job) {
      throw new ApiError('JOB_NOT_FOUND', '任务或图片不存在，可能已过期', 404);
    }
    if (job.state !== 'succeeded') {
      throw new ApiError('JOB_NOT_READY', '任务尚未完成，无法同步', 409);
    }

    const workId = nextWorkId(works);
    const stem = `gen-${workId}-${input.index}`;
    const imageExt = EXT_BY_MIME[job.image.mime]
      || EXT_BY_MIME[sniffImageMime(job.image.buffer)]
      || 'bin';
    const paths = {
      image: join(IMAGES_DIR, `${stem}.${imageExt}`),
      thumb: join(THUMBS_DIR, `${stem}.webp`),
      sm: join(THUMBS_SM_DIR, `${stem}.webp`),
    };
    const work = buildWork(workId, { ...job, jobId: input.jobId }, input.index, paths);

    const created = [];
    try {
      // Original bytes, untouched: no re-encode, no resize.
      writeFileAtomic(paths.image, job.image.buffer);
      created.push(paths.image);
      writeFileAtomic(paths.thumb, input.thumbs.md);
      created.push(paths.thumb);
      writeFileAtomic(paths.sm, input.thumbs.sm);
      created.push(paths.sm);

      try {
        copyFileSync(WORKS_PATH, WORKS_BACKUP_PATH);
      } catch (_) {
        throw syncFailed('无法备份 works.js，请检查文件权限');
      }

      works.push(work);
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      let next = `window.GALLERY_WORKS = ${JSON.stringify(works, null, 2)};\n`;
      if (eol === '\r\n') next = next.replace(/\n/g, '\r\n');
      writeFileAtomic(WORKS_PATH, next);
    } catch (err) {
      // A failed works.js write must not leave orphaned image files behind.
      removeFiles(created);
      if (err instanceof ApiError) throw err;
      throw syncFailed('同步作品失败，请检查磁盘权限');
    }

    return { work, created: true, total: works.length };
  });
}

/** GET /api/gallery/synced → { works: { "jobId:index": workId }, total } */
export function getSyncedWorks() {
  const works = parseWorks(readWorksText());
  const map = {};
  for (const work of works) {
    if (!work || !work.source || work.source.jobId == null) continue;
    const index = Number(work.source.index) || 0;
    map[`${work.source.jobId}:${index}`] = String(work.id);
  }
  return { works: map, total: works.length };
}
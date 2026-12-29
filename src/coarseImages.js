// P1 (0.16.0): attach coarse images at most once per job, even when av_analyze and av_status
// finish waiting on the same terminal state concurrently. The claim is synchronous and held in a
// WeakMap (not persisted in job.json); the owner saves all images before marking delivered.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { coarseImagesOf } from './present.js';
import { serviceOf } from './runtime.js';

const inFlight = new WeakMap();

/**
 * @param {any} ctx Host context (attachments service)
 * @param {any} job terminal job with timeline and dir
 * @returns {Promise<{images:any[], note:string}>}
 */
export async function attachCoarseImages(ctx, job) {
  const manifest = coarseImagesOf(job.timeline);
  if (!manifest.length) return { images: [], note: '' };
  for (;;) {
    if (job.coarseImagesDelivered) {
      return { images: [], note: '粗看图片已在此前结果中回传过；本次不重复附图，完整时间轴与图号映射仍返回。' };
    }
    const pending = inFlight.get(job);
    if (pending) { await pending; continue; }
    let release;
    const claim = new Promise((resolveClaim) => { release = resolveClaim; });
    inFlight.set(job, claim);
    try {
      const att = serviceOf(ctx, 'attachments');
      if (!att || typeof att.saveImage !== 'function') return { images: [], note: '宿主没有 attachments 服务，图片无法附图；已落盘到产物目录。' };
      const refs = [];
      for (const img of manifest) {
        const data = await readFile(join(job.dir, img.file));
        refs.push(await att.saveImage.call(att, {
          data, mediaType: 'image/png',
          name: `avu-${job.id}-image-${img.imageIndex}-${img.role === 'sheet' ? `sheet-${img.sheet}` : img.role}.png`,
        }));
      }
      // All images saved: only now mark delivered. A failed/partial save never marks delivered or returns refs.
      job.coarseImagesDelivered = true;
      return { images: refs, note: '' };
    } finally {
      if (inFlight.get(job) === claim) inFlight.delete(job);
      release();
    }
  }
}

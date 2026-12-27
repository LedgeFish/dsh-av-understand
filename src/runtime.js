// Inline vision bridge (S3.5): avu vendors the storyboard implementation in ./storyboard/.
// No runtime package lookup, no external storyboard plugin and no version gate.
import * as storyboard from './storyboard/index.js';
import * as frames from './storyboard/frames.js';
import * as sheet from './storyboard/sheet.js';

export function serviceOf(ctx, name) {
  if (!ctx) return null;
  try { if (typeof ctx.get === 'function') { const v = ctx.get(name); if (v) return v; } } catch { /* optional service */ }
  try { return ctx[name] ?? null; } catch { return null; }
}

/** Provenance only: upstream dsh-video-storyboard code version that was vendored. Not a gate. */
export const STORYBOARD_BUNDLED_VERSION = '0.9.0';

const bundledKit = Object.freeze({ storyboard, frames, sheet, version: STORYBOARD_BUNDLED_VERSION, missing: [] });

/** The vendored storyboard public namespace (no external lookup). */
export function loadStoryboard() { return storyboard; }

/** The vendored low-level helper modules for coarse/inspection rendering. */
export function loadStoryboardKit() { return bundledKit; }

/** Structural helper check only. The old external 0.9.0 version gate was removed in S3.5. */
export function assertStoryboardKit(kit = bundledKit) {
  const expected = [
    ['storyboard.scanShots', kit?.storyboard?.scanShots],
    ['storyboard.fitCanvas', kit?.storyboard?.fitCanvas],
    ['frames.extractFramesBatched', kit?.frames?.extractFramesBatched],
    ['frames.extractFrameWithFallback', kit?.frames?.extractFrameWithFallback],
    ['sheet.composePacked', kit?.sheet?.composePacked],
    ['sheet.encodePngBuffer', kit?.sheet?.encodePngBuffer],
  ];
  const missing = Array.isArray(kit?.missing) ? kit.missing.slice() : expected.filter(([, fn]) => typeof fn !== 'function').map(([name]) => name);
  if (!kit || missing.length) {
    throw new Error(`内置视觉层缺少 helper：${missing.join('、') || 'kit'}。不会回退到旧等间隔渲染。`);
  }
  return true;
}

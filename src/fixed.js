// Fixed leading frames: platform cover (frame 0, not a video frame) + the video's very first frame.
// Both are extracted/normalised to PNG so the vision call gets a format it can always read.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

const execFileAsync = promisify(execFile);

export async function probeImageSize(file, ffprobePath = 'ffprobe') {
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', file,
  ], { timeout: 15000, windowsHide: true });
  const m = String(stdout).trim().match(/^(\d+)x(\d+)/);
  if (!m) throw new Error(`无法读取图片尺寸：${file}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** Extract the first frame of a video (or re-encode a cover image) to a PNG with long side <= maxSide. */
export async function extractImage({ input, outPath, ffmpegPath = 'ffmpeg', ffprobePath = 'ffprobe', maxSide = 1280 } = {}) {
  await mkdir(dirname(outPath), { recursive: true });
  const scale = `scale=w='min(${maxSide},iw)':h='min(${maxSide},ih)':force_original_aspect_ratio=decrease`;
  try {
    await execFileAsync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-frames:v', '1', '-vf', scale, '-an', outPath,
    ], { timeout: 60000, windowsHide: true });
  } catch (e) {
    throw new Error(`固定帧提取失败：${String(e?.stderr || e?.message || e).trim().slice(0, 300)}`);
  }
  const st = await stat(outPath).catch(() => null);
  if (!st || !(st.size > 0)) throw new Error(`固定帧提取失败：没有产出图片 ${outPath}`);
  const { width, height } = await probeImageSize(outPath, ffprobePath);
  return { bytes: st.size, width, height };
}

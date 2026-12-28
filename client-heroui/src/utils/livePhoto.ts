import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import { MAX_LIVE_PHOTO_BYTES } from './imageInput';

const stillPattern = /\.(heic|heif|jpe?g|png)$/i;
const motionPattern = /\.(mov|mp4)$/i;

export function readLivePhoto(file: Blob, maxBytes?: number): Promise<{ video: Blob; cover: Blob }>;
export function readLivePhoto(file: Blob, maxBytes: number | undefined, coverOnly: boolean): Promise<{ video?: Blob; cover: Blob }>;
export async function readLivePhoto(file: Blob, maxBytes = MAX_LIVE_PHOTO_BYTES, coverOnly = false) {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  let hasMotion = false;
  let video: Blob | undefined;
  let cover: Blob | undefined;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory || /(?:^|\/)(?:__MACOSX\/|\._)/.test(entry.filename)) continue;
      const ext = entry.filename.split('.').pop()!.toLowerCase();
      const isMotion = motionPattern.test(entry.filename);
      if (!isMotion && !stillPattern.test(entry.filename)) continue;
      if (!entry.uncompressedSize || entry.uncompressedSize > maxBytes) throw new Error('Invalid component size');
      if (isMotion && !hasMotion) {
        hasMotion = true;
        if (!coverOnly) video = await entry.getData(new BlobWriter(ext === 'mov' ? 'video/quicktime' : 'video/mp4'));
      } else if (!isMotion && !cover) {
        cover = await entry.getData(new BlobWriter('image/' + (ext === 'jpg' ? 'jpeg' : ext)));
      }
      if (hasMotion && cover) return { video, cover };
    }
    throw new Error('Missing Live Photo component');
  } finally {
    await reader.close();
  }
}

export async function displayCover(cover: Blob) {
  if (!['image/heic', 'image/heif'].includes(cover.type)) return cover;
  const image = new Image();
  image.src = URL.createObjectURL(cover);
  try {
    await image.decode();
    return cover;
  } catch {
    const { heicTo } = await import('heic-to/csp');
    return heicTo({ blob: cover, type: 'image/jpeg', quality: 0.95 });
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

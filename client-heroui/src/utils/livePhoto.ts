import { BlobReader, BlobWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { LIVE_PHOTO_MIME, MAX_LIVE_PHOTO_BYTES } from './imageInput';

const stillPattern = /\.(heic|heif|jpe?g|png)$/i;
const motionPattern = /\.(mov|mp4)$/i;

export async function readLivePhoto(file: Blob, maxBytes = MAX_LIVE_PHOTO_BYTES) {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  let video: Blob | undefined;
  let cover: Blob | undefined;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory || /(?:^|\/)(?:__MACOSX\/|\._)/.test(entry.filename)) continue;
      const ext = entry.filename.split('.').pop()!.toLowerCase();
      const isMotion = motionPattern.test(entry.filename);
      if (!isMotion && !stillPattern.test(entry.filename)) continue;
      if (!entry.uncompressedSize || entry.uncompressedSize > maxBytes) throw new Error('Invalid component size');
      if (isMotion && !video) {
        video = await entry.getData(new BlobWriter(ext === 'mov' ? 'video/quicktime' : 'video/mp4'));
      } else if (!isMotion && !cover) {
        cover = await entry.getData(new BlobWriter('image/' + (ext === 'jpg' ? 'jpeg' : ext)));
      }
      if (video && cover) return { video, cover };
    }
    throw new Error('Missing Live Photo component');
  } finally {
    await reader.close();
  }
}

async function preparePhoto(original: File, cover: Blob) {
  const image = await displayCover(cover);
  const extension = image.type === 'image/jpeg' ? 'jpg' : image.type.split('/')[1];
  const still = new File([image], original.name.replace(/\.livp$/i, '.' + extension), { type: image.type });
  return { original, still };
}

export async function importLivePhoto(files: File[]) {
  if (files.length === 1 && /\.livp$/i.test(files[0].name)) {
    const file = files[0];
    const { cover } = await readLivePhoto(file);
    return preparePhoto(new File([file], file.name, { type: LIVE_PHOTO_MIME }), cover);
  }
  const still = files.find(file => stillPattern.test(file.name));
  const motion = files.find(file => motionPattern.test(file.name));
  const stem = (file: File) => file.name.replace(/\.[^.]+$/, '');
  if (files.length !== 2 || !still || !motion || stem(still).toLowerCase() !== stem(motion).toLowerCase()) {
    throw new Error('Expected matching photo and motion files');
  }
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 0 });
  await writer.add(still.name, new BlobReader(still));
  await writer.add(motion.name, new BlobReader(motion));
  const original = new File([await writer.close()], stem(still) + '.livp', { type: LIVE_PHOTO_MIME });
  const ext = still.name.split('.').pop()!.toLowerCase();
  return preparePhoto(original, still.slice(0, still.size, 'image/' + (ext === 'jpg' ? 'jpeg' : ext)));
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

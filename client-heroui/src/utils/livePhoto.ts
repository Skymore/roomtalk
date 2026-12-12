import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';

// A .livp export contains the still image and its original motion track.
export async function readLivePhoto(file: File, maxBytes: number) {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  let video: Blob | undefined;
  let cover: Blob | undefined;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory || /(?:^|\/)(?:__MACOSX\/|\._)/.test(entry.filename)) continue;
      const ext = /\.(mov|mp4)$/i.exec(entry.filename)?.[1].toLowerCase();
      if (!cover && /\.(heic|heif|jpe?g|png)$/i.test(entry.filename) && entry.uncompressedSize <= maxBytes) {
        cover = await entry.getData(new BlobWriter());
      }
      if (!ext || video) continue;
      if (!entry.uncompressedSize || entry.uncompressedSize > maxBytes) throw new Error('Invalid motion track size');
      const type = ext === 'mov' ? 'video/quicktime' : 'video/mp4';
      video = await entry.getData(new BlobWriter(type));
      if (cover) break;
    }
    if (!video) throw new Error('Missing Live Photo motion track');
    return { video, cover };
  } finally {
    await reader.close();
  }
}

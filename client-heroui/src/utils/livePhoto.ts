import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';

// A .livp export contains the still image and its original motion track.
export async function readLivePhotoVideo(file: File, maxBytes: number): Promise<File> {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory || /(?:^|\/)(?:__MACOSX\/|\._)/.test(entry.filename)) continue;
      const ext = /\.(mov|mp4)$/i.exec(entry.filename)?.[1].toLowerCase();
      if (!ext) continue;
      if (!entry.uncompressedSize || entry.uncompressedSize > maxBytes) throw new Error('Invalid motion track size');
      const type = ext === 'mov' ? 'video/quicktime' : 'video/mp4';
      const video = await entry.getData(new BlobWriter(type));
      return new File([video], file.name.replace(/\.livp$/i, '.' + ext), { type });
    }
    throw new Error('Missing Live Photo motion track');
  } finally {
    await reader.close();
  }
}

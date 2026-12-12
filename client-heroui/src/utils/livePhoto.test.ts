// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';
import { readLivePhotoVideo } from './livePhoto';

async function makeLivePhoto(names: string[]) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const name of names) await writer.add(name, new BlobReader(new Blob([name])));
  return new File([await writer.close()], 'IMG_1234.LIVP');
}

describe('Live Photo import', () => {
  it('extracts the motion track and ignores macOS resource forks', async () => {
    const file = await makeLivePhoto(['IMG.HEIC', '__MACOSX/._IMG.MOV', 'original/IMG.MOV']);
    const video = await readLivePhotoVideo(file, 1024);
    expect([video.type, video.name, await video.text()]).toEqual(['video/quicktime', 'IMG_1234.mov', 'original/IMG.MOV']);
  });

  it('rejects missing and oversized motion tracks', async () => {
    await expect(readLivePhotoVideo(await makeLivePhoto(['IMG.HEIC']), 1024)).rejects.toThrow('Missing');
    await expect(readLivePhotoVideo(await makeLivePhoto(['IMG.MOV']), 1)).rejects.toThrow('size');
  });
});

// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';
import { readLivePhoto } from './livePhoto';

async function makeLivePhoto(names: string[]) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const name of names) await writer.add(name, new BlobReader(new Blob([name])));
  return new File([await writer.close()], 'IMG_1234.LIVP');
}

describe('Live Photo playback', () => {
  it('extracts the motion track and ignores macOS resource forks', async () => {
    const file = await makeLivePhoto(['IMG.HEIC', '__MACOSX/._IMG.MOV', 'original/IMG.MOV']);
    const { video, cover } = await readLivePhoto(file, 1024);
    expect([video.type, await cover?.text(), await video.text()]).toEqual(['video/quicktime', 'IMG.HEIC', 'original/IMG.MOV']);
  });

  it.each([
    ['IMG.MOV', 'IMG.JPG'],
    ['IMG.JPG', 'IMG.MOV'],
  ])('only extracts the cover from a quoted Live Photo with %s first', async (first, second) => {
    const file = await makeLivePhoto([first, second]);
    const extracted = vi.spyOn(BlobWriter.prototype, 'getData');
    try {
      const parts = await readLivePhoto(file, 1024, true);
      expect(await parts.cover.text()).toBe('IMG.JPG');
      expect(parts.video).toBeUndefined();
      expect(extracted).toHaveBeenCalledOnce();
    } finally {
      extracted.mockRestore();
    }
  });

  it('rejects missing and oversized motion tracks', async () => {
    await expect(readLivePhoto(await makeLivePhoto(['IMG.HEIC']), 1024)).rejects.toThrow('Missing');
    await expect(readLivePhoto(await makeLivePhoto(['IMG.MOV']), 1)).rejects.toThrow('size');
  });
});

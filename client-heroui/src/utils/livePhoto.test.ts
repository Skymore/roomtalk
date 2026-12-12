// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';
import { importLivePhoto, readLivePhoto } from './livePhoto';

async function makeLivePhoto(names: string[]) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const name of names) await writer.add(name, new BlobReader(new Blob([name])));
  return new File([await writer.close()], 'IMG_1234.LIVP');
}

describe('Live Photo import', () => {
  it('extracts the motion track and ignores macOS resource forks', async () => {
    const file = await makeLivePhoto(['IMG.HEIC', '__MACOSX/._IMG.MOV', 'original/IMG.MOV']);
    const { video, cover } = await readLivePhoto(file, 1024);
    expect([video.type, await cover?.text(), await video.text()]).toEqual(['video/quicktime', 'IMG.HEIC', 'original/IMG.MOV']);
  });

  it('preserves the original archive and both components of a paired export', async () => {
    const original = await makeLivePhoto(['IMG.MOV', 'IMG.JPG']);
    const imported = await importLivePhoto([original]);
    expect(imported.original.type).toBe('image/x-livp');
    expect(await imported.original.arrayBuffer()).toEqual(await original.arrayBuffer());
    const still = new File(['original still'], 'IMG_1234.JPG');
    const motion = new File(['video with audio'], 'IMG_1234.MOV');
    const archive = await importLivePhoto([motion, still]);
    const parts = await readLivePhoto(archive.original);
    expect(archive.still.type).toBe('image/jpeg');
    expect(await archive.still.text()).toBe('original still');
    expect(await imported.still.text()).toBe('IMG.JPG');
    expect(await parts.cover.text()).toBe('original still');
    expect(await parts.video.text()).toBe('video with audio');
    await expect(importLivePhoto([still, new File(['other'], 'OTHER.MOV')])).rejects.toThrow('matching');
    await expect(importLivePhoto([still])).rejects.toThrow('matching');
  });

  it('rejects missing and oversized motion tracks', async () => {
    await expect(readLivePhoto(await makeLivePhoto(['IMG.HEIC']), 1024)).rejects.toThrow('Missing');
    await expect(readLivePhoto(await makeLivePhoto(['IMG.MOV']), 1)).rejects.toThrow('size');
  });
});

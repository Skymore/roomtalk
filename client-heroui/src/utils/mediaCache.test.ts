// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cacheMediaBlob,
  clearCachedMediaAsset,
  clearCachedMediaForRoom,
  clearCachedMediaForClient,
  getCachedMediaBlob,
  getCachedMediaObjectUrl,
  getCachedMediaObjectUrlFromCache,
  getCachedVideoPosterUrl,
  shouldCacheMediaBody,
  SMALL_VIDEO_CACHE_MAX_BYTES,
} from "./mediaCache";

const readBlobText = (blob: Blob) => (
  typeof blob.text === "function"
    ? blob.text()
    : new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error || new Error("Failed to read blob"));
      reader.onload = () => resolve(String(reader.result || ""));
      reader.readAsText(blob);
    })
);

describe("mediaCache", () => {
  const cachesByName = new Map<string, Map<string, Response>>();
  let fetchMock: ReturnType<typeof vi.fn>;
  let objectUrlIndex = 0;

  beforeEach(() => {
    cachesByName.clear();
    localStorage.setItem("clientId", "client-1");
    objectUrlIndex = 0;
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("caches", {
      delete: vi.fn(async (name: string) => cachesByName.delete(name)),
      open: vi.fn(async (name: string) => {
        if (!cachesByName.has(name)) {
          cachesByName.set(name, new Map());
        }
        const store = cachesByName.get(name)!;
        return {
          match: vi.fn(async (key: string | Request) => {
            const cacheKey = typeof key === "string" ? key : new URL(key.url).pathname;
            return store.get(cacheKey) || null;
          }),
          put: vi.fn(async (key: string, response: Response) => {
            store.set(key, response);
          }),
          keys: vi.fn(async () => [...store.keys()].map(key => new Request(`https://roomtalk.local${key}`))),
          delete: vi.fn(async (request: string | Request) => store.delete(typeof request === "string" ? request : new URL(request.url).pathname)),
        };
      }),
    });
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:cached-${objectUrlIndex++}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("caches image bodies and reuses the cached object URL", async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Blob(["image"], { type: "image/webp" }), {
      status: 200,
    }));

    await expect(getCachedMediaObjectUrl({
      assetId: "image-asset",
      url: "https://signed.example/image.webp",
      kind: "image",
      mimeType: "image/webp",
      byteSize: 5,
    })).resolves.toBe("blob:cached-0");

    await expect(getCachedMediaObjectUrl({
      assetId: "image-asset",
      url: "https://signed.example/image.webp",
      kind: "image",
      mimeType: "image/webp",
      byteSize: 5,
    })).resolves.toBe("blob:cached-0");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("discards a signed media response that finishes after an account switch", async () => {
    const input = { assetId: "old-owner", kind: "image" as const };
    let resolveDownload!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { resolveDownload = resolve; }));
    const download = getCachedMediaObjectUrl({ ...input, url: "https://signed.example/previous-owner" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    localStorage.setItem("clientId", "client-2");
    resolveDownload(new Response("previous owner"));
    await expect(download).resolves.toBeNull();
    await expect(getCachedMediaBlob(input.assetId)).resolves.toBeNull();
    await expect(getCachedMediaObjectUrlFromCache(input)).resolves.toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["asset", "room", "account"])("prevents a late download from restoring a cleared %s cache", async scope => {
    const input = { assetId: `cleared-${scope}`, roomId: "cleared-room", kind: "image" as const };
    let resolveDownload!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { resolveDownload = resolve; }));
    const download = getCachedMediaObjectUrl({ ...input, url: "https://signed.example/old" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    if (scope === "room") await clearCachedMediaForRoom(input.roomId);
    if (scope === "asset") await clearCachedMediaAsset(input.assetId);
    if (scope === "account") await clearCachedMediaForClient("client-1");
    resolveDownload(new Response("stale"));
    await expect(download).resolves.toBeNull();
    await expect(getCachedMediaObjectUrlFromCache(input)).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(new Response("fresh"));
    await expect(getCachedMediaObjectUrl({ ...input, url: "https://signed.example/new" })).resolves.toBe("blob:cached-0");
  });

  it.each(["asset", "room"])("does not restore a deleted %s when a sender write finishes", async scope => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const blob = new Blob(["upload"]);
    const arrayBuffer = vi.fn(async () => { await pending; return new ArrayBuffer(6); });
    Object.defineProperty(blob, "arrayBuffer", { value: arrayBuffer });
    const assetId = "late-" + scope;
    const write = cacheMediaBlob({ assetId, kind: "image", roomId: "removed", blob });
    await vi.waitFor(() => expect(arrayBuffer).toHaveBeenCalled());
    const cleared = scope === "asset" ? clearCachedMediaAsset(assetId) : clearCachedMediaForRoom("removed");
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    await Promise.all([write, cleared]);
    await expect(getCachedMediaBlob(assetId)).resolves.toBeNull();
  });

  it("does not recreate a cleared object URL when a cached read is pending", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const match = vi.fn(async () => { await pending; return new Response("old data"); });
    vi.spyOn(caches, "open").mockResolvedValue({ match, delete: async () => true } as unknown as Cache);
    const read = getCachedMediaObjectUrlFromCache({ assetId: "late-read", kind: "image" });
    await vi.waitFor(() => expect(match).toHaveBeenCalledOnce());
    await clearCachedMediaAsset("late-read");
    release();
    await expect(read).resolves.toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("returns cached media blobs for local download and share", async () => {
    fetchMock.mockResolvedValueOnce(new Response(new TextEncoder().encode("audio"), {
      status: 200,
      headers: { "Content-Type": "audio/webm" },
    }));

    await getCachedMediaObjectUrl({
      assetId: "audio-asset",
      url: "https://signed.example/audio.webm",
      kind: "audio",
      mimeType: "audio/webm",
      byteSize: 5,
    });

    const cachedBlob = await getCachedMediaBlob("audio-asset");

    expect(cachedBlob).not.toBeNull();
    expect(cachedBlob?.type).toBe("audio/webm");
    await expect(readBlobText(cachedBlob!)).resolves.toBe("audio");
  });

  it("returns cached media object URLs without fetching", async () => {
    const bodyCache = new Map<string, Response>();
    bodyCache.set(
      "/roomtalk-media-cache/body/cached-image-asset",
      new Response(new Blob(["image"], { type: "image/webp" }), { status: 200 }),
    );
    cachesByName.set("roomtalk-media-body-v2:client-1", bodyCache);

    await expect(getCachedMediaObjectUrlFromCache({
      assetId: "cached-image-asset",
      kind: "image",
      byteSize: 5,
    })).resolves.toBe("blob:cached-0");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps only one live object URL when two views read the same cached photo concurrently", async () => {
    const blob = new Blob(["photo"], { type: "image/jpeg" });
    vi.spyOn(caches, "open").mockResolvedValue({
      match: async () => new Response(blob),
    } as unknown as Cache);
    const read = () => getCachedMediaObjectUrlFromCache({ assetId: "two-views", kind: "image" });
    const [first, second] = await Promise.all([read(), read()]);
    expect(first).toBe("blob:cached-0");
    expect(first).toBe(second);
    expect(vi.mocked(URL.createObjectURL).mock.calls.length - vi.mocked(URL.revokeObjectURL).mock.calls.length).toBe(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(first);
  });

  it("waits for a concurrent sender cache write before reading the canonical message", async () => {
    const cacheWrite = cacheMediaBlob({
      assetId: "sending-image-asset",
      roomId: "agent-room",
      kind: "image",
      blob: new Blob(["image"], { type: "image/webp" }),
      mimeType: "image/webp",
    });

    await expect(getCachedMediaObjectUrlFromCache({
      assetId: "sending-image-asset",
      kind: "image",
      byteSize: 5,
      roomId: "agent-room",
    })).resolves.toBe("blob:cached-0");
    await cacheWrite;

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches audio bodies but skips oversized video bodies", async () => {
    expect(shouldCacheMediaBody("audio", 25 * 1024 * 1024)).toBe(true);
    expect(shouldCacheMediaBody("video", SMALL_VIDEO_CACHE_MAX_BYTES)).toBe(true);
    expect(shouldCacheMediaBody("video", SMALL_VIDEO_CACHE_MAX_BYTES + 1)).toBe(false);

    await expect(getCachedMediaObjectUrl({
      assetId: "large-video",
      url: "https://signed.example/video.mp4",
      kind: "video",
      mimeType: "video/mp4",
      byteSize: SMALL_VIDEO_CACHE_MAX_BYTES + 1,
    })).resolves.toBeNull();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns cached video posters without reading the video again", async () => {
    const posterCache = new Map<string, Response>();
    posterCache.set(
      "/roomtalk-media-cache/poster/video-asset.jpg",
      new Response(new Blob(["poster"], { type: "image/jpeg" }), { status: 200 }),
    );
    cachesByName.set("roomtalk-video-poster-v2:client-1", posterCache);

    await expect(getCachedVideoPosterUrl({
      assetId: "video-asset",
      videoUrl: "https://signed.example/video.mp4",
    })).resolves.toBe("blob:cached-0");

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

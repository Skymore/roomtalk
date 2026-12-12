import { GIFEncoder, applyPalette, quantize } from 'gifenc';

function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked') {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(failed, 10000);
    function cleanup() {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
    }
    function ready() {
      cleanup();
      resolve();
    }
    function failed() {
      cleanup();
      reject(new Error('Cannot decode motion track'));
    }
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
  });
}

export async function createMotionGif(file: File): Promise<File> {
  const live = /\.livp$/i.test(file.name);
  const { video: track, cover } = live
    ? await (await import('./livePhoto')).readLivePhoto(file, 50 * 1024 * 1024)
    : { video: file, cover: undefined };
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(track);
  try {
    const loaded = waitForVideo(video, 'loadeddata');
    video.src = url;
    await loaded;
    if (!(video.duration > 0 && video.duration <= 10)) throw new Error('Select a clip up to 10 seconds');
    const frames = Math.min(60, Math.ceil(video.duration * 12));
    // Limit the total pixel count to keep the GIF within the 10 MiB image limit.
    const scale = Math.min(1, 560 / Math.max(video.videoWidth, video.videoHeight),
      Math.sqrt(6500000 / ((frames + 1) * video.videoWidth * video.videoHeight)));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.round(video.videoWidth * scale);
    const height = canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const gif = GIFEncoder();
    const write = (source: HTMLVideoElement | HTMLImageElement, delay: number) => {
      const sourceWidth = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
      const sourceHeight = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
      const ratio = Math.max(width / sourceWidth, height / sourceHeight);
      const w = sourceWidth * ratio;
      const h = sourceHeight * ratio;
      ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
      const { data } = ctx.getImageData(0, 0, width, height);
      const palette = quantize(data, 256);
      gif.writeFrame(applyPalette(data, palette), width, height, { palette, delay });
    };
    const seek = async (time: number) => {
      if (video.currentTime === time) return;
      const ready = waitForVideo(video, 'seeked');
      video.currentTime = time;
      await ready;
    };
    if (live) {
      const still = new Image();
      if (cover) {
        still.src = URL.createObjectURL(cover);
        try {
          await still.decode();
        } catch {
          // Some browsers can decode the motion track but not its HEIC cover.
        } finally {
          URL.revokeObjectURL(still.src);
        }
      }
      if (still.naturalWidth) write(still, 100);
      else {
        await seek(video.duration / 2);
        write(video, 100);
      }
    }
    for (let i = 0; i < frames; i++) {
      await seek(i * video.duration / frames);
      write(video, video.duration * 1000 / frames);
    }
    gif.finish();
    return new File([gif.bytes()], file.name.replace(/\.[^.]+$/, live ? '.live.gif' : '.gif'), { type: 'image/gif' });
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

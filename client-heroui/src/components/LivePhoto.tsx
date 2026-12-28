import React from 'react';
import { cacheMediaBlob } from '../utils/mediaCache';
import { LIVE_PHOTO_MIME } from '../utils/imageInput';
import { useTranslation } from 'react-i18next';

interface Props {
  src: string;
  assetId?: string;
  roomId?: string;
  onOpen?: () => void;
  onLoad?: () => void;
  onError?: () => void;
  coverOnly?: boolean;
  className?: string;
}

export function LivePhoto({ src, assetId, roomId, onOpen, onLoad, onError, coverOnly = false, className }: Props) {
  const { t } = useTranslation();
  const [urls, setUrls] = React.useState<{ cover: string; video?: string }>();
  const [playing, setPlaying] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const video = React.useRef<HTMLVideoElement>(null);
  const timer = React.useRef<number>();
  const held = React.useRef(false);
  const errorHandler = React.useRef(onError);
  errorHandler.current = onError;

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const objectUrls: string[] = [];
    setUrls(undefined);
    setPlaying(false);
    setFailed(false);
    void (async () => {
      const { readLivePhoto, displayCover } = await import('../utils/livePhoto');
      const response = await fetch(src, { signal });
      if (!response.ok) throw new Error('Live Photo unavailable');
      const original = await response.blob();
      if (signal.aborted) return;
      const parts = await readLivePhoto(original, undefined, coverOnly);
      if (signal.aborted) return;
      if (assetId && !src.startsWith('blob:')) {
        void cacheMediaBlob({ assetId, roomId, kind: 'image', blob: original, mimeType: LIVE_PHOTO_MIME })
          .catch(error => console.warn('Live Photo cache write failed', error));
      }
      const still = await displayCover(parts.cover);
      if (signal.aborted) return;
      const cover = URL.createObjectURL(still);
      objectUrls.push(cover);
      const video = parts.video && URL.createObjectURL(parts.video);
      if (video) objectUrls.push(video);
      setUrls({ cover, video });
    })().catch(() => {
      if (signal.aborted) return;
      setFailed(true);
      errorHandler.current?.();
    });
    return () => {
      controller.abort();
      objectUrls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [src, assetId, roomId, coverOnly]);

  const stop = React.useCallback(() => {
    window.clearTimeout(timer.current);
    video.current?.pause();
    setPlaying(false);
  }, []);

  React.useEffect(() => {
    if (coverOnly) return;
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', stop);
    };
  }, [coverOnly, stop]);

  const play = async (allowMuted: boolean) => {
    const player = video.current;
    if (!player) return;
    player.muted = false;
    player.currentTime = 0;
    setFailed(false);
    setPlaying(true);
    try {
      await player.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      // WebKit may require a direct tap for audio after a long-press timer.
      if (allowMuted && error instanceof DOMException && error.name === 'NotAllowedError') {
        player.muted = true;
        try {
          await player.play();
          return;
        } catch (retryError) {
          if (retryError instanceof DOMException && retryError.name === 'AbortError') return;
        }
      }
      setPlaying(false);
      setFailed(true);
    }
  };

  const start = () => {
    held.current = false;
    timer.current = window.setTimeout(() => {
      held.current = true;
      void play(true);
    }, 250);
  };

  if (!urls) return <span className="text-xs">{t(failed ? 'livePhotoReadError' : 'loadingMedia')}</span>;
  const image = <img src={urls.cover} alt={t('livePhotoBadge')} draggable={false} className={className} onLoad={onLoad} onError={onError} />;
  if (coverOnly) return image;

  return (
    <button
      type="button"
      className="relative block max-h-full max-w-full select-none overflow-hidden rounded-xl"
      style={{ WebkitTouchCallout: 'none' }}
      aria-label={t(onOpen ? 'holdLivePhoto' : 'playLivePhoto')}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onBlur={stop}
      onKeyDown={event => {
        if (event.key === ' ' && !event.repeat) {
          event.preventDefault();
          start();
        }
      }}
      onKeyUp={event => { if (event.key === ' ') stop(); }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => {
        if (held.current && event.detail !== 0) return;
        if (onOpen) onOpen();
        else void play(false);
      }}
    >
      {image}
      <video
        ref={video}
        src={urls.video}
        preload="auto"
        playsInline
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        style={{ opacity: playing ? 1 : 0 }}
        onEnded={stop}
      />
      <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-semibold text-white">
        ◎ {t(failed ? 'videoPreviewUnsupported' : onOpen || playing ? 'livePhotoBadge' : 'playLivePhoto')}
      </span>
    </button>
  );
}

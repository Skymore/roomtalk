import React from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  src: string;
  onOpen: () => void;
  onLoad: () => void;
  onError: () => void;
}

export function LivePhotoButton({ src, onOpen, onLoad, onError }: Props) {
  const { t } = useTranslation();
  const cover = React.useRef<HTMLCanvasElement>(null);
  const pressedAt = React.useRef(0);
  const held = React.useRef(false);
  const [playing, setPlaying] = React.useState(false);

  const stop = () => {
    held.current = performance.now() - pressedAt.current >= 250;
    setPlaying(false);
  };

  return (
    <button
      type="button"
      aria-label={t('holdLivePhoto')}
      className="relative block max-w-full select-none overflow-hidden rounded-xl"
      style={{ WebkitTouchCallout: 'none' }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pressedAt.current = performance.now();
        held.current = false;
        setPlaying(true);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onBlur={() => setPlaying(false)}
      onContextMenu={event => event.preventDefault()}
      onClick={event => {
        if (!held.current || event.detail === 0) onOpen();
      }}
    >
      <img
        src={src}
        crossOrigin="anonymous"
        alt={t('sharedImage')}
        draggable={false}
        className="block max-h-[300px] max-w-full object-contain"
        onLoad={event => {
          // Canvas draws the default frame of an animated image, even mid-loop.
          const canvas = cover.current!;
          const image = event.currentTarget;
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          canvas.getContext('2d')?.drawImage(image, 0, 0);
          onLoad();
        }}
        onError={onError}
      />
      <canvas ref={cover} style={{ visibility: playing ? 'hidden' : 'visible' }} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
      <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-white">◎ {t('livePhotoBadge')}</span>
    </button>
  );
}

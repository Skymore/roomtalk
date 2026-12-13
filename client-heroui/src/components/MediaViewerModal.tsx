import { LivePhoto } from "./LivePhoto";
import { LIVE_PHOTO_MIME } from "../utils/imageInput";
import React from "react";
import { createPortal } from "react-dom";
import { Button } from "@heroui/react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useCachedMedia } from "../hooks/useCachedMedia";
import { getMediaDownloadUrl, getMediaThumbnailUrl, getRoomMediaHistory } from "../utils/socket";
import { queuePoster, queueThumbnail } from "../utils/mediaThumbnailQueue";
import { getCachedMediaBlob, getCachedVideoPosterUrl } from "../utils/mediaCache";
import { RoomMediaHistoryItem, RoomMediaHistoryKindFilter, RoomMediaHistoryPage } from "../utils/types";
import {
  HORIZONTAL_TRACK_MIN_TRANSITION_MS,
  getHorizontalBoundaryResistedOffset,
  getHorizontalPageTarget,
  getHorizontalSettleTransitionMs,
} from "../hooks/useSwipePager";

type ViewerMediaKind = "image" | "video";
type MediaStageVariant = "viewer" | "historyPreview";
type MediaHistoryFilter = "all" | RoomMediaHistoryKindFilter;

interface MediaViewerModalProps {
  isOpen: boolean;
  src: string | null;
  kind: ViewerMediaKind;
  title: string;
  alt: string;
  roomId: string;
  historyEnabled?: boolean;
  localItems?: ActiveMedia[];
  actionsEnabled?: boolean;
  dialogTestId?: string;
  assetId?: string;
  mimeType?: string;
  byteSize?: number;
  createdAt?: string;
  onClose: () => void;
}

interface ViewerButtonProps {
  label: string;
  icon: string;
  onPress: () => void;
  className?: string;
  isDisabled?: boolean;
}

type ActiveMedia = {
  filename?: string;
  thumbnailUrl?: string;
  assetId?: string;
  src: string;
  kind: ViewerMediaKind;
  mimeType?: string;
  byteSize?: number;
  createdAt?: string;
};

type ImagePan = {
  x: number;
  y: number;
};

interface MediaStageProps {
  roomId: string;
  media: ActiveMedia;
  mediaItems: ActiveMedia[];
  activeIndex: number;
  alt: string;
  variant: MediaStageVariant;
  visualRootRef?: React.RefObject<HTMLElement | null>;
  canGoPrevious: boolean;
  canGoNext: boolean;
  previousLabel: string;
  nextLabel: string;
  onPrevious: () => void;
  onNext: () => void;
  onDismiss: () => void;
  immersive: boolean;
  onToggleControls: () => void;
  imageZoom: number;
  imagePan: ImagePan;
  onImageTransformChange: (zoom: number, pan: ImagePan) => void;
  className?: string;
}

interface MediaStageItemProps {
  roomId: string;
  item: ActiveMedia;
  alt: string;
  isActive: boolean;
  imageZoom: number;
  imagePan: ImagePan;
  videoGestureHandlers?: {
    onPointerDown: React.PointerEventHandler<HTMLVideoElement>;
    onPointerMove: React.PointerEventHandler<HTMLVideoElement>;
    onPointerUp: React.PointerEventHandler<HTMLVideoElement>;
    onPointerCancel: React.PointerEventHandler<HTMLVideoElement>;
  };
}

interface MediaHistoryGridItemProps {
  item: RoomMediaHistoryItem;
  roomId: string;
  isActive: boolean;
  paused: boolean;
  sharedImageLabel: string;
  openMediaLabel: string;
  onSelect: (item: RoomMediaHistoryItem, thumbnailUrl: string | null) => void;
}

type HistoryLoad = "reset" | "more" | "newer";
type HistoryWindow = Pick<RoomMediaHistoryPage, "items" | "nextCursor" | "hasMore" | "newerCursor"> & {
  monthPrepends: Record<string, number>;
};
const EMPTY_HISTORY: HistoryWindow = { items: [], hasMore: false, monthPrepends: {} };
const HISTORY_PAGE_SIZE = 36;
const SWIPE_DOWN_THRESHOLD = 64;
const TAP_THRESHOLD = 8;
const MIN_IMAGE_ZOOM = 1;
const MAX_IMAGE_ZOOM = 6;
const DOUBLE_TAP_DELAY_MS = 280;
const DOUBLE_TAP_DISTANCE = 34;
const VERTICAL_VELOCITY_THRESHOLD = 0.55;
const VERTICAL_STAGE_SNAP_TRANSITION_MS = 220;
const WHEEL_ZOOM_STEP = 0.28;
const DEFAULT_ZOOMED_IMAGE_SCALE = 2;
const ZERO_IMAGE_PAN: ImagePan = { x: 0, y: 0 };
const MEDIA_HISTORY_FILTERS: MediaHistoryFilter[] = ["all", "image", "video"];
const MEDIA_CAROUSEL_RENDER_RADIUS = 1;
const MEDIA_HISTORY_PREFETCH_PX = 240;

const getMediaHistoryFilterLabelKey = (filter: MediaHistoryFilter) => (
  filter === "all"
    ? "mediaHistoryFilterAll"
    : filter === "image"
      ? "mediaHistoryFilterImages"
      : "mediaHistoryFilterVideos"
);

const mediaFileExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  [LIVE_PHOTO_MIME]: "livp",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

type NavigatorWithMediaShare = Navigator & {
  canShare?: (data: { files?: File[] }) => boolean;
  share?: (data: { title?: string; text?: string; url?: string; files?: File[] }) => unknown;
};

const ViewerButton: React.FC<ViewerButtonProps> = ({ label, icon, onPress, className = "", isDisabled = false }) => (
  <Button
    isIconOnly
    aria-label={label}
    title={label}
    isDisabled={isDisabled}
    className={`h-11 w-11 min-w-0 shrink-0 rounded-full bg-transparent text-white transition-colors hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    onPress={onPress}
  >
    <Icon icon={icon} className="h-5 w-5" />
  </Button>
);

const MediaStageItem: React.FC<MediaStageItemProps> = ({ roomId, item, alt, isActive, imageZoom, imagePan, videoGestureHandlers }) => {
  const { t } = useTranslation();
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const [videoSource, setVideoSource] = React.useState<string>();
  const [loadedUrl, setLoadedUrl] = React.useState<string>();
  const [retryUrl, setRetryUrl] = React.useState<string>();
  const [loadError, setLoadError] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const source = retryUrl || item.src;
  const { mediaUrl, posterUrl } = useCachedMedia({
    roomId,
    assetId: item.assetId,
    url: source,
    kind: item.kind,
    mimeType: item.mimeType,
    byteSize: item.byteSize,
    cacheBodyFetchKey: isActive && loadedUrl ? 1 : null,
  });
  // A late cache hit must not replace a playing video or decode the same photo twice.
  const displayUrl = loadedUrl || videoSource || retryUrl || mediaUrl || item.src;
  const handleLoad = () => {
    setLoadedUrl(displayUrl);
  };

  React.useEffect(() => {
    if (item.kind !== "video" || isActive) return;
    try {
      videoRef.current?.pause();
    } catch {
      // Some test and embedded browser environments expose video elements without media controls.
    }
  }, [isActive, item.kind]);

  React.useEffect(() => {
    // Match inline photos. A stalled image request need not emit an error.
    if (!isActive || item.kind !== "image" || item.mimeType === LIVE_PHOTO_MIME || loadedUrl || loadError) return;
    const timer = window.setTimeout(() => setLoadError(true), 15000);
    return () => window.clearTimeout(timer);
  }, [displayUrl, isActive, item.kind, item.mimeType, loadError, loadedUrl]);

  if (item.mimeType === LIVE_PHOTO_MIME) {
    return isActive ? <LivePhoto key={displayUrl} src={displayUrl} className="block max-h-[80dvh] max-w-full object-contain" /> : null;
  }

  const retry = async () => {
    setRetrying(true);
    try {
      if (item.assetId) {
        const { url } = await getMediaDownloadUrl({ roomId, assetId: item.assetId });
        setRetryUrl(url);
      }
      setLoadedUrl(undefined);
      setVideoSource(undefined);
      setLoadError(false);
    } catch {
      // Keep the retry action available while offline.
    } finally {
      setRetrying(false);
    }
  };

  if (item.kind === "image") {
    if (loadError) {
      return (
        <div className="text-center text-sm text-white/80">
          <p>{t("imageLoadFailed")}</p>
          <Button className="mt-3 rounded-full" isLoading={retrying} onPress={retry}>{t("retry")}</Button>
        </div>
      );
    }
    const isZoomed = isActive && imageZoom > MIN_IMAGE_ZOOM;
    return (
      <>
        <img
          src={displayUrl}
          {...{ fetchpriority: isActive ? "high" : "low" }}
          decoding="async"
          alt={alt}
          crossOrigin="anonymous"
          className={`max-h-full max-w-full select-none object-contain will-change-transform ${isZoomed ? "cursor-grab active:cursor-grabbing" : isActive ? "cursor-zoom-in" : ""}`}
          style={isActive ? {
            transform: `translate3d(${imagePan.x}px, ${imagePan.y}px, 0) scale(${imageZoom})`,
            transition: "transform 160ms ease-out",
          } : undefined}
          onLoad={handleLoad}
          onError={() => setLoadError(true)}
          draggable={false}
        />
        {!loadedUrl && isActive && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center" role="status" aria-label={t("loadingMedia")}>
            {item.thumbnailUrl && (
              <img src={item.thumbnailUrl} alt="" crossOrigin="anonymous" className="absolute h-full w-full object-contain opacity-70" />
            )}
            <span className="relative rounded-full bg-black/50 p-3">
              <Icon icon="lucide:loader-circle" className="h-5 w-5 animate-spin" />
            </span>
          </div>
        )}
      </>
    );
  }

  if (loadError) {
    return (
      <div className="flex max-w-md flex-col items-center gap-4 rounded-xl border border-white/10 bg-white/[0.06] px-6 py-8 text-center text-white shadow-2xl">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10 text-white">
          <Icon icon="lucide:video-off" className="h-7 w-7" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-semibold text-white">{t("videoPreviewUnsupported")}</p>
          <p className="text-xs text-white/60">{item.mimeType || t("videoMessage")}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button className="h-11 rounded-full" isLoading={retrying} onPress={retry}>{t("retry")}</Button>
          <a
            href={displayUrl}
            download={getMediaFileName(item)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-11 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            <Icon icon="lucide:download" className="h-4 w-4" />
            {t("downloadMedia")}
          </a>
        </div>
      </div>
    );
  }

  return (
    <video
      ref={videoRef}
      key={displayUrl}
      src={displayUrl}
      poster={posterUrl || item.thumbnailUrl || undefined}
      crossOrigin="anonymous"
      className="max-h-full w-full max-w-5xl bg-black object-contain sm:rounded-lg"
      controls={isActive}
      playsInline
      preload={isActive ? "metadata" : "none"}
      onLoadedMetadata={() => setVideoSource(displayUrl)}
      onLoadedData={handleLoad}
      onError={() => setLoadError(true)}
      {...(isActive ? videoGestureHandlers : undefined)}
    />
  );
};

const MediaHistoryGridItem = React.memo(function MediaHistoryGridItem({
  item,
  roomId,
  isActive,
  paused,
  sharedImageLabel,
  openMediaLabel,
  onSelect,
}: MediaHistoryGridItemProps) {
  const { t } = useTranslation();
  const cellRef = React.useRef<HTMLButtonElement>(null);
  const [nearby, setNearby] = React.useState(() => typeof IntersectionObserver === "undefined");
  const [thumbnailUrl, setThumbnailUrl] = React.useState<string | null>(null);
  const [thumbnailError, setThumbnailError] = React.useState(false);

  React.useEffect(() => {
    const cell = cellRef.current;
    if (!cell || thumbnailUrl || typeof IntersectionObserver === "undefined" || item.mimeType === LIVE_PHOTO_MIME) return;
    const observer = new IntersectionObserver(([entry]) => {
      setNearby(entry.isIntersecting);
      if (!entry.isIntersecting) setThumbnailError(false);
    }, { root: cell.closest("[data-media-grid]"), rootMargin: "120px 0px" });
    observer.observe(cell);
    return () => observer.disconnect();
  }, [item.mimeType, thumbnailUrl]);

  React.useEffect(() => {
    if (!nearby || paused || thumbnailUrl || thumbnailError || item.mimeType === LIVE_PHOTO_MIME) return;
    let cancelled = false;
    const enqueue = item.kind === "video" ? queuePoster : queueThumbnail;
    const remove = enqueue(async () => {
      try {
        const url = item.kind === "video"
          ? await getCachedVideoPosterUrl({ roomId, assetId: item.assetId, videoUrl: item.url })
          : (await getMediaThumbnailUrl({ roomId, assetId: item.assetId })).url;
        if (cancelled) return;
        if (url) setThumbnailUrl(url);
        else setThumbnailError(true);
      } catch {
        if (!cancelled) setThumbnailError(true);
      }
    });
    return () => {
      cancelled = true;
      remove();
    };
  }, [nearby, paused, thumbnailUrl, thumbnailError, item, roomId]);

  return (
    <button
      type="button"
      ref={cellRef}
      data-media-cell=""
      style={{ aspectRatio: "1 / 1" }}
      aria-current={isActive ? "true" : undefined}
      aria-label={openMediaLabel}
      className={`relative block w-full min-w-0 cursor-pointer overflow-hidden rounded-md first:col-start-[var(--start-4)] sm:first:col-start-[var(--start-6)] lg:first:col-start-[var(--start-8)] bg-white/[0.06] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${isActive ? "ring-2 ring-[#d97757] ring-offset-1 ring-offset-black" : ""}`}
      onClick={() => onSelect(item, thumbnailUrl)}
    >
      {item.mimeType === LIVE_PHOTO_MIME ? (
        <span className="text-xs text-white">◎ {t("livePhotoBadge")}</span>
      ) : thumbnailUrl ? (
        <img
          src={thumbnailUrl}
          alt={item.kind === "image" ? sharedImageLabel : ""}
          crossOrigin="anonymous"
          className="absolute inset-0 h-full w-full object-cover"
          decoding="async"
          onError={() => {
            setThumbnailUrl(null);
            setThumbnailError(true);
          }}
        />
      ) : nearby && item.kind === "image" && thumbnailError ? (
        <Icon icon="lucide:image-off" className="mx-auto h-6 w-6 text-white/45" />
      ) : null}
      {isActive && (
        <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-[#ae5335] text-white ring-1 ring-white">
          <Icon icon="lucide:check" className="h-3.5 w-3.5" />
        </span>
      )}
      {item.kind === "video" && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/20">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45 text-white">
            <Icon icon="lucide:play" className="ml-0.5 h-4 w-4" />
          </span>
        </span>
      )}
    </button>
  );
});

const getMediaKey = (media: ActiveMedia) => media.assetId || media.src;

const isSameMedia = (first: ActiveMedia, second: ActiveMedia) => {
  if (first.assetId && second.assetId) {
    return first.assetId === second.assetId;
  }
  return first.src === second.src;
};

const historyItemToActiveMedia = (item: RoomMediaHistoryItem): ActiveMedia => ({
  assetId: item.assetId,
  src: item.url,
  kind: item.kind,
  mimeType: item.mimeType,
  byteSize: item.byteSize,
  createdAt: item.createdAt,
});

const getMediaFileName = (media: ActiveMedia) => {
  const extension = media.mimeType
    ? mediaFileExtensions[media.mimeType] || media.mimeType.split("/")[1]?.split(";")[0]?.replace(/[^a-z0-9]/gi, "")
    : undefined;
  const fallbackExtension = media.kind === "video" ? "mp4" : "jpg";
  return `roomtalk-${media.kind}-${media.assetId || "media"}.${extension || fallbackExtension}`;
};

const triggerBrowserDownload = (url: string, fileName: string, openInNewTab = false) => {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener noreferrer";
  if (openInNewTab) {
    anchor.target = "_blank";
  }
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
};

const downloadMediaUrl = async (url: string, fileName: string) => {
  if (typeof document === "undefined") return;

  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    console.warn("Falling back to direct media download:", error);
    triggerBrowserDownload(url, fileName, true);
    return;
  }
  // A known HTTP failure cannot be fixed by opening the same rejected URL.
  if (!response.ok) throw new Error(`Failed to fetch media: ${response.status}`);
  downloadMediaBlob(await response.blob(), fileName);
};

const downloadMediaBlob = (blob: Blob, fileName: string) => {
  if (typeof document === "undefined") return;

  const objectUrl = URL.createObjectURL(blob);
  triggerBrowserDownload(objectUrl, fileName);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
};

const getMonthKey = (timestamp: string) => {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

const formatMonthLabel = (timestamp: string, language?: string) => {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(language || undefined, {
    year: "numeric",
    month: "long",
  }).format(date);
};

// Place a partial row at the start of a month so prepending never changes an existing column.
const monthGridStyle = (prepended = 0) => {
  const start = (columns: number) => 1 + (columns - prepended % columns) % columns;
  return { "--start-4": start(4), "--start-6": start(6), "--start-8": start(8) } as React.CSSProperties;
};

const groupHistoryByMonth = (items: RoomMediaHistoryItem[], language?: string) => {
  const groups: Array<{ key: string; label: string; items: RoomMediaHistoryItem[] }> = [];
  const byKey = new Map<string, { key: string; label: string; items: RoomMediaHistoryItem[] }>();

  for (const item of items) {
    const key = getMonthKey(item.createdAt);
    if (!key) continue;

    let group = byKey.get(key);
    if (!group) {
      group = { key, label: formatMonthLabel(item.createdAt, language), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
};

const MediaStage: React.FC<MediaStageProps> = ({
  roomId,
  media,
  mediaItems,
  activeIndex,
  alt,
  variant,
  visualRootRef,
  canGoPrevious,
  canGoNext,
  previousLabel,
  nextLabel,
  onPrevious,
  onNext,
  onDismiss,
  immersive,
  onToggleControls,
  imageZoom,
  imagePan,
  onImageTransformChange,
  className = "",
}) => {
  type GestureMode = "idle" | "tap" | "horizontal" | "vertical" | "pan" | "pinch" | "ignored";
  type GesturePoint = { x: number; y: number };
  type GestureMetrics = { imageWidth: number; imageHeight: number; width: number; height: number; left: number; top: number };
  type GestureState = {
    mode: GestureMode;
    pointerId: number | null;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTime: number;
    width: number;
    height: number;
    startZoom: number;
    startPan: ImagePan;
    currentZoom: number;
    currentPan: ImagePan;
    pinchDistance?: number;
    pinchCenter?: GesturePoint;
    metrics: GestureMetrics;
    tapAction: "toggle" | "dismiss" | "none";
  };
  type PendingDomTransforms = {
    image?: { zoom: number; pan: ImagePan; transition: boolean };
    stage?: { offset: number; height: number; transition: boolean; durationMs: number };
    track?: { translateX: number; transition: boolean; durationMs: number };
  };

  const stageRef = React.useRef<HTMLElement | null>(null);
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const pointerPositionsRef = React.useRef<Map<number, GesturePoint>>(new Map());
  const pointerSequenceRef = React.useRef(false);
  const mouseGestureActiveRef = React.useRef(false);
  const gestureRef = React.useRef<GestureState | null>(null);
  const imageTransformRef = React.useRef({ zoom: imageZoom, pan: imagePan });
  const lastTapRef = React.useRef<{ x: number; y: number; time: number } | null>(null);
  const pendingDomTransformsRef = React.useRef<PendingDomTransforms>({});
  const transformFrameRef = React.useRef<number | null>(null);
  const tapTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const capturedPointerIdsRef = React.useRef<Set<number>>(new Set());
  const [trackWidth, setTrackWidth] = React.useState(0);
  const [trackHeight, setTrackHeight] = React.useState(0);
  const isHistoryPreview = variant === "historyPreview";
  const trackItems = mediaItems.length > 0 ? mediaItems : [media];
  const safeActiveIndex = activeIndex >= 0 && activeIndex < trackItems.length ? activeIndex : 0;
  const firstSlide = Math.max(0, safeActiveIndex - MEDIA_CAROUSEL_RENDER_RADIUS);
  const activeStageMedia = trackItems[safeActiveIndex] || media;
  const activeStageMediaKey = getMediaKey(activeStageMedia);

  const now = () => (
    typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now()
  );

  const clearTapTimer = React.useCallback(() => {
    if (tapTimerRef.current) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
  }, []);

  const isInteractiveTarget = (target: EventTarget) => (
    target instanceof Element && Boolean(target.closest("button,a,input,textarea,select,[role='button']"))
  );

  const isVideoTarget = (target: EventTarget) => (
    target instanceof Element && Boolean(target.closest("video"))
  );

  const flushDomTransforms = React.useCallback(() => {
    transformFrameRef.current = null;
    const pending = pendingDomTransformsRef.current;
    pendingDomTransformsRef.current = {};

    if (pending.track) {
      const trackElement = trackRef.current;
      if (trackElement) {
        trackElement.style.transition = pending.track.transition
          ? `transform ${pending.track.durationMs}ms cubic-bezier(0.2, 0, 0, 1)`
          : "none";
        trackElement.style.transform = `translate3d(${pending.track.translateX}px, 0, 0)`;
      }
    }

    if (pending.stage) {
      const stageElement = stageRef.current;
      if (stageElement) {
        const normalizedOffset = Math.max(0, pending.stage.offset);
        const rawProgress = Math.min(1, normalizedOffset / Math.max(1, pending.stage.height * 0.55));
        const easedProgress = 1 - Math.pow(1 - rawProgress, 1.45);
        const scale = Math.max(0.78, 1 - easedProgress * 0.22);
        const backdropOpacity = Math.max(0.28, 1 - easedProgress * 0.72);
        const chromeOpacity = Math.max(0, 1 - rawProgress * 2.25);
        const transition = pending.stage.transition
          ? `transform ${pending.stage.durationMs}ms cubic-bezier(0.2, 0, 0, 1), opacity ${pending.stage.durationMs}ms cubic-bezier(0.2, 0, 0, 1)`
          : "none";
        const rootElement = visualRootRef?.current;
        stageElement.style.transition = pending.stage.transition
          ? transition
          : "none";
        stageElement.style.transform = normalizedOffset === 0
          ? "translate3d(0, 0, 0) scale(1)"
          : `translate3d(0, ${normalizedOffset}px, 0) scale(${scale})`;
        stageElement.style.opacity = "1";
        if (rootElement) {
          rootElement.style.transition = pending.stage.transition
            ? `background-color ${pending.stage.durationMs}ms cubic-bezier(0.2, 0, 0, 1)`
            : "none";
          rootElement.style.backgroundColor = `rgba(8, 8, 7, ${backdropOpacity})`;
          rootElement.style.setProperty("--media-viewer-chrome-opacity", String(chromeOpacity));
          rootElement.style.setProperty(
            "--media-viewer-chrome-transition",
            pending.stage.transition ? `opacity ${pending.stage.durationMs}ms cubic-bezier(0.2, 0, 0, 1)` : "none",
          );
        }
      }
    }

    if (pending.image) {
      const imageElement = stageRef.current?.querySelector('[data-active-media="true"] img') as HTMLImageElement | null;
      if (imageElement) {
        imageElement.style.transition = pending.image.transition ? "transform 180ms ease-out" : "none";
        imageElement.style.transform = `translate3d(${pending.image.pan.x}px, ${pending.image.pan.y}px, 0) scale(${pending.image.zoom})`;
      }
    }
  }, [visualRootRef]);

  const scheduleDomTransformFlush = React.useCallback(() => {
    if (transformFrameRef.current !== null) {
      return;
    }

    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      flushDomTransforms();
      return;
    }

    transformFrameRef.current = window.requestAnimationFrame(flushDomTransforms);
  }, [flushDomTransforms]);

  const getStageMetrics = React.useCallback((): GestureMetrics => {
    const stage = stageRef.current;
    // The track is translated by one width per page. Gesture coordinates belong to the viewport.
    const rect = stage?.getBoundingClientRect();
    const width = trackRef.current?.clientWidth
      || stage?.clientWidth
      || rect?.width
      || (typeof window !== "undefined" ? window.innerWidth : 1)
      || 1;
    const height = trackRef.current?.clientHeight
      || stage?.clientHeight
      || rect?.height
      || (typeof window !== "undefined" ? window.innerHeight : 1)
      || 1;
    const image = stage?.querySelector<HTMLImageElement>('[data-active-media="true"] img');
    return {
      imageWidth: image?.offsetWidth || width,
      imageHeight: image?.offsetHeight || height,
      width,
      height,
      left: rect && rect.width > 0 ? rect.left : 0,
      top: rect && rect.height > 0 ? rect.top : 0,
    };
  }, []);

  const getStagePoint = React.useCallback((clientX: number, clientY: number, metrics = getStageMetrics()): GesturePoint => {
    return {
      x: clientX - metrics.left - (metrics.width / 2),
      y: clientY - metrics.top - (metrics.height / 2),
    };
  }, [getStageMetrics]);

  const clampZoom = (zoom: number) => Math.max(MIN_IMAGE_ZOOM, Math.min(MAX_IMAGE_ZOOM, zoom));

  const clampImagePan = React.useCallback((pan: ImagePan, zoom: number, metrics = getStageMetrics()): ImagePan => {
    if (zoom <= MIN_IMAGE_ZOOM) {
      return ZERO_IMAGE_PAN;
    }

    const maxX = Math.max(0, (metrics.imageWidth * zoom - metrics.width) / 2);
    const maxY = Math.max(0, (metrics.imageHeight * zoom - metrics.height) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, pan.x)),
      y: Math.max(-maxY, Math.min(maxY, pan.y)),
    };
  }, [getStageMetrics]);

  const applyActiveImageTransform = React.useCallback((zoom: number, pan: ImagePan, transition = false) => {
    imageTransformRef.current = { zoom, pan };
    pendingDomTransformsRef.current.image = { zoom, pan, transition };
    scheduleDomTransformFlush();
  }, [scheduleDomTransformFlush]);

  const commitImageTransform = React.useCallback((nextZoom: number, nextPan: ImagePan, transition = true, metrics?: GestureMetrics) => {
    const clampedZoom = clampZoom(nextZoom);
    const normalizedZoom = clampedZoom <= MIN_IMAGE_ZOOM + 0.01 ? MIN_IMAGE_ZOOM : clampedZoom;
    const normalizedPan = normalizedZoom <= MIN_IMAGE_ZOOM ? ZERO_IMAGE_PAN : clampImagePan(nextPan, normalizedZoom, metrics);
    applyActiveImageTransform(normalizedZoom, normalizedPan, transition);
    onImageTransformChange(normalizedZoom, normalizedPan);
  }, [applyActiveImageTransform, clampImagePan, onImageTransformChange]);

  const getBoundaryResistedOffset = React.useCallback((offset: number, metrics = getStageMetrics()) => {
    return getHorizontalBoundaryResistedOffset(offset, metrics.width, canGoPrevious, canGoNext);
  }, [canGoNext, canGoPrevious, getStageMetrics]);

  const applyTrackOffset = React.useCallback((
    offset: number,
    transition = false,
    metrics = getStageMetrics(),
    durationMs = HORIZONTAL_TRACK_MIN_TRANSITION_MS,
  ) => {
    pendingDomTransformsRef.current.track = {
      translateX: (-safeActiveIndex * metrics.width) + offset,
      transition,
      durationMs,
    };
    scheduleDomTransformFlush();
  }, [getStageMetrics, safeActiveIndex, scheduleDomTransformFlush]);

  const applyVerticalOffset = React.useCallback((
    offset: number,
    transition = false,
    metrics = getStageMetrics(),
    durationMs = VERTICAL_STAGE_SNAP_TRANSITION_MS,
  ) => {
    pendingDomTransformsRef.current.stage = {
      offset,
      height: Math.max(1, metrics.height),
      transition,
      durationMs,
    };
    scheduleDomTransformFlush();
  }, [getStageMetrics, scheduleDomTransformFlush]);

  const resetVerticalVisuals = React.useCallback(() => {
    const rootElement = visualRootRef?.current;
    if (rootElement) {
      rootElement.style.transition = "none";
      rootElement.style.backgroundColor = "";
      rootElement.style.setProperty("--media-viewer-chrome-opacity", "1");
      rootElement.style.setProperty("--media-viewer-chrome-transition", "none");
    }
    const stageElement = stageRef.current;
    if (stageElement) {
      stageElement.style.transition = "none";
      stageElement.style.transform = "translate3d(0, 0, 0) scale(1)";
      stageElement.style.opacity = "1";
    }
  }, [visualRootRef]);

  const getDistance = React.useCallback((first: GesturePoint, second: GesturePoint) => (
    Math.hypot(second.x - first.x, second.y - first.y)
  ), []);

  const getCenter = React.useCallback((first: GesturePoint, second: GesturePoint): GesturePoint => ({
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
  }), []);

  const zoomAtPoint = React.useCallback((clientX: number, clientY: number, nextZoom: number) => {
    const currentTransform = imageTransformRef.current;
    const metrics = getStageMetrics();
    const targetZoom = clampZoom(nextZoom);
    if (targetZoom <= MIN_IMAGE_ZOOM) {
      commitImageTransform(MIN_IMAGE_ZOOM, ZERO_IMAGE_PAN, true, metrics);
      return;
    }

    const point = getStagePoint(clientX, clientY, metrics);
    const ratio = targetZoom / Math.max(MIN_IMAGE_ZOOM, currentTransform.zoom);
    const nextPan = clampImagePan({
      x: point.x - ((point.x - currentTransform.pan.x) * ratio),
      y: point.y - ((point.y - currentTransform.pan.y) * ratio),
    }, targetZoom, metrics);
    commitImageTransform(targetZoom, nextPan, true, metrics);
  }, [clampImagePan, commitImageTransform, getStageMetrics, getStagePoint]);

  const handleDoubleTap = React.useCallback((clientX: number, clientY: number) => {
    if (activeStageMedia.kind !== "image") {
      onDismiss();
      return;
    }

    const currentTransform = imageTransformRef.current;
    const targetZoom = currentTransform.zoom > MIN_IMAGE_ZOOM ? MIN_IMAGE_ZOOM : DEFAULT_ZOOMED_IMAGE_SCALE;
    zoomAtPoint(clientX, clientY, targetZoom);
  }, [activeStageMedia.kind, onDismiss, zoomAtPoint]);

  const scheduleTap = React.useCallback((clientX: number, clientY: number, action: GestureState["tapAction"]) => {
    if (action === "none") return;
    const currentTime = now();
    const lastTap = lastTapRef.current;
    const isImageDoubleTap = activeStageMedia.kind === "image"
      && lastTap
      && currentTime - lastTap.time <= DOUBLE_TAP_DELAY_MS
      && Math.hypot(clientX - lastTap.x, clientY - lastTap.y) <= DOUBLE_TAP_DISTANCE;

    if (isImageDoubleTap) {
      clearTapTimer();
      lastTapRef.current = null;
      handleDoubleTap(clientX, clientY);
      return;
    }

    clearTapTimer();
    lastTapRef.current = { x: clientX, y: clientY, time: currentTime };
    tapTimerRef.current = setTimeout(() => {
      lastTapRef.current = null;
      tapTimerRef.current = null;
      if (action === "toggle") onToggleControls();
      else onDismiss();
    }, activeStageMedia.kind === "image" ? DOUBLE_TAP_DELAY_MS : 0);
  }, [activeStageMedia.kind, clearTapTimer, handleDoubleTap, onDismiss, onToggleControls]);

  const beginSinglePointGesture = React.useCallback((clientX: number, clientY: number, pointerId: number | null, target: EventTarget) => {
    if (isInteractiveTarget(target)) {
      gestureRef.current = null;
      return false;
    }

    const currentTime = now();
    const lastTap = lastTapRef.current;
    if (
      activeStageMedia.kind === "image"
      && lastTap
      && currentTime - lastTap.time <= DOUBLE_TAP_DELAY_MS
      && Math.hypot(clientX - lastTap.x, clientY - lastTap.y) <= DOUBLE_TAP_DISTANCE
    ) {
      clearTapTimer();
    }

    const metrics = getStageMetrics();
    const currentTransform = imageTransformRef.current;
    gestureRef.current = {
      mode: "tap",
      pointerId,
      startX: clientX,
      startY: clientY,
      lastX: clientX,
      lastY: clientY,
      startTime: currentTime,
      width: metrics.width,
      height: metrics.height,
      startZoom: currentTransform.zoom,
      startPan: currentTransform.pan,
      currentZoom: currentTransform.zoom,
      currentPan: currentTransform.pan,
      metrics,
      tapAction: isVideoTarget(target) ? "none"
        : immersive || (target instanceof HTMLImageElement && activeStageMedia.kind === "image") ? "toggle" : "dismiss",
    };
    return true;
  }, [activeStageMedia.kind, clearTapTimer, getStageMetrics, immersive]);

  const beginPinchGesture = React.useCallback(() => {
    const points = Array.from(pointerPositionsRef.current.values()).slice(0, 2);
    if (points.length < 2 || activeStageMedia.kind !== "image") {
      gestureRef.current = null;
      return;
    }

    clearTapTimer();
    lastTapRef.current = null;
    const metrics = getStageMetrics();
    applyTrackOffset(0, true, metrics);
    applyVerticalOffset(0, true, metrics);
    const center = getCenter(points[0], points[1]);
    const currentTransform = imageTransformRef.current;
    gestureRef.current = {
      mode: "pinch",
      pointerId: null,
      startX: center.x,
      startY: center.y,
      lastX: center.x,
      lastY: center.y,
      startTime: now(),
      width: metrics.width,
      height: metrics.height,
      startZoom: currentTransform.zoom,
      startPan: currentTransform.pan,
      currentZoom: currentTransform.zoom,
      currentPan: currentTransform.pan,
      pinchDistance: Math.max(1, getDistance(points[0], points[1])),
      pinchCenter: getStagePoint(center.x, center.y, metrics),
      metrics,
      tapAction: "none",
    };
  }, [activeStageMedia.kind, applyTrackOffset, applyVerticalOffset, clearTapTimer, getCenter, getDistance, getStageMetrics, getStagePoint]);

  const updatePinchGesture = React.useCallback(() => {
    const state = gestureRef.current;
    if (!state || state.mode !== "pinch" || !state.pinchDistance || !state.pinchCenter) return;

    const points = Array.from(pointerPositionsRef.current.values()).slice(0, 2);
    if (points.length < 2) return;

    const center = getCenter(points[0], points[1]);
    const stageCenter = getStagePoint(center.x, center.y, state.metrics);
    const distance = Math.max(1, getDistance(points[0], points[1]));
    const nextZoom = clampZoom(state.startZoom * (distance / state.pinchDistance));
    const ratio = nextZoom / Math.max(MIN_IMAGE_ZOOM, state.startZoom);
    const nextPan = nextZoom <= MIN_IMAGE_ZOOM
      ? ZERO_IMAGE_PAN
      : clampImagePan({
        x: stageCenter.x - ((state.pinchCenter.x - state.startPan.x) * ratio),
        y: stageCenter.y - ((state.pinchCenter.y - state.startPan.y) * ratio),
      }, nextZoom, state.metrics);

    state.currentZoom = nextZoom;
    state.currentPan = nextPan;
    applyActiveImageTransform(nextZoom, nextPan, false);
  }, [applyActiveImageTransform, clampImagePan, getCenter, getDistance, getStagePoint]);

  const updateSinglePointGesture = React.useCallback((clientX: number, clientY: number) => {
    const state = gestureRef.current;
    if (!state || state.mode === "pinch") return;

    state.lastX = clientX;
    state.lastY = clientY;
    const deltaX = clientX - state.startX;
    const deltaY = clientY - state.startY;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    const isZoomedImage = activeStageMedia.kind === "image" && state.startZoom > MIN_IMAGE_ZOOM;

    if (state.mode === "tap" && (absX > TAP_THRESHOLD || absY > TAP_THRESHOLD)) {
      clearTapTimer();
      if (isZoomedImage) {
        state.mode = "pan";
      } else if (deltaY > 0 && absY > absX * 1.15) {
        state.mode = "vertical";
      } else if (absX > absY * 1.1) {
        state.mode = "horizontal";
      } else {
        state.mode = "ignored";
      }
    }

    if (state.mode === "horizontal") {
      applyTrackOffset(getBoundaryResistedOffset(deltaX, state.metrics), false, state.metrics);
      return;
    }

    if (state.mode === "vertical") {
      applyVerticalOffset(deltaY, false, state.metrics);
      return;
    }

    if (state.mode === "pan") {
      const desiredPan = {
        x: state.startPan.x + deltaX,
        y: state.startPan.y + deltaY,
      };
      const nextPan = clampImagePan(desiredPan, state.startZoom, state.metrics);
      state.currentPan = nextPan;
      applyActiveImageTransform(state.startZoom, nextPan, false);

      const horizontalOverflow = desiredPan.x - nextPan.x;
      const canHandOff = (horizontalOverflow < 0 && canGoNext)
        || (horizontalOverflow > 0 && canGoPrevious);
      if (
        canHandOff
        && Math.abs(horizontalOverflow) > TAP_THRESHOLD
        && absX > absY * 1.1
      ) {
        state.mode = "horizontal";
        state.startX = clientX - horizontalOverflow;
        state.startY = clientY;
        state.startTime = now();
        applyTrackOffset(
          getBoundaryResistedOffset(horizontalOverflow, state.metrics),
          false,
          state.metrics,
        );
      }
    }
  }, [activeStageMedia.kind, applyActiveImageTransform, applyTrackOffset, applyVerticalOffset, canGoNext, canGoPrevious, clampImagePan, clearTapTimer, getBoundaryResistedOffset]);

  const finishSinglePointGesture = React.useCallback((clientX: number, clientY: number) => {
    const state = gestureRef.current;
    if (!state || state.mode === "pinch") return;

    updateSinglePointGesture(clientX, clientY);
    const finalState = gestureRef.current;
    if (!finalState || finalState.mode === "pinch") return;

    const deltaX = clientX - finalState.startX;
    const deltaY = clientY - finalState.startY;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    const elapsed = Math.max(1, now() - finalState.startTime);
    const velocityY = deltaY / elapsed;

    gestureRef.current = null;
    mouseGestureActiveRef.current = false;

    if (finalState.mode === "horizontal") {
      if (finalState.startZoom > MIN_IMAGE_ZOOM) {
        commitImageTransform(
          finalState.startZoom,
          finalState.currentPan,
          false,
          finalState.metrics,
        );
      }
      const pageTarget = getHorizontalPageTarget({
        deltaX,
        deltaY,
        elapsedMs: elapsed,
        width: finalState.width,
        canGoPrevious,
        canGoNext,
      });

      if (pageTarget?.direction === "next") {
        // A page beyond the loaded range is still pending. Keep the current slide visible.
        applyTrackOffset(safeActiveIndex === trackItems.length - 1 ? 0 : pageTarget.settleOffset, true, finalState.metrics, pageTarget.durationMs);
        onNext();
        return;
      }

      if (pageTarget?.direction === "previous") {
        applyTrackOffset(safeActiveIndex === 0 ? 0 : pageTarget.settleOffset, true, finalState.metrics, pageTarget.durationMs);
        onPrevious();
        return;
      }

      applyTrackOffset(
        0,
        true,
        finalState.metrics,
        getHorizontalSettleTransitionMs(deltaX, elapsed, finalState.width),
      );
      return;
    }

    if (finalState.mode === "vertical") {
      const shouldDismiss = deltaY > SWIPE_DOWN_THRESHOLD
        || (velocityY > VERTICAL_VELOCITY_THRESHOLD && deltaY > TAP_THRESHOLD * 2 && absY > absX * 1.1);
      if (shouldDismiss) {
        resetVerticalVisuals();
        onDismiss();
        return;
      }
      applyVerticalOffset(0, true, finalState.metrics);
      return;
    }

    if (finalState.mode === "pan") {
      if (absX <= TAP_THRESHOLD && absY <= TAP_THRESHOLD) {
        scheduleTap(clientX, clientY, finalState.tapAction);
        return;
      }
      commitImageTransform(finalState.currentZoom, finalState.currentPan, true, finalState.metrics);
      return;
    }

    if (finalState.mode === "tap") {
      scheduleTap(clientX, clientY, finalState.tapAction);
      return;
    }

    applyTrackOffset(0, true, finalState.metrics);
    applyVerticalOffset(0, true, finalState.metrics);
  }, [applyTrackOffset, applyVerticalOffset, canGoNext, canGoPrevious, commitImageTransform, onDismiss, onNext, onPrevious, safeActiveIndex, resetVerticalVisuals, scheduleTap, trackItems.length, updateSinglePointGesture]);

  const finishPinchGesture = React.useCallback(() => {
    const state = gestureRef.current;
    if (!state || state.mode !== "pinch") return;

    const [remaining] = pointerPositionsRef.current;
    // Continue the gesture without requiring the user to lift and re-touch the photo.
    if (remaining && state.currentZoom > MIN_IMAGE_ZOOM) {
      const [pointerId, point] = remaining;
      gestureRef.current = {
        ...state,
        mode: "pan",
        pointerId,
        startX: point.x,
        startY: point.y,
        startZoom: state.currentZoom,
        startPan: state.currentPan,
      };
    } else {
      gestureRef.current = null;
    }
    commitImageTransform(state.currentZoom, state.currentPan, !remaining, state.metrics);
  }, [commitImageTransform]);

  React.useLayoutEffect(() => {
    const updateTrackSize = () => {
      const metrics = getStageMetrics();
      setTrackWidth(metrics.width);
      setTrackHeight(metrics.height);
    };

    updateTrackSize();
    const observedElement = trackRef.current || stageRef.current;
    if (!observedElement || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateTrackSize);
      return () => window.removeEventListener("resize", updateTrackSize);
    }

    const observer = new ResizeObserver(updateTrackSize);
    observer.observe(observedElement);
    return () => observer.disconnect();
  }, [getStageMetrics]);

  React.useLayoutEffect(() => {
    // Let the swipe finish instead of overwriting its pending animation on index change.
    const settling = pendingDomTransformsRef.current.track;
    if (settling?.transition && settling.translateX === -safeActiveIndex * trackWidth) return;
    applyTrackOffset(0, false);
  }, [activeStageMediaKey, applyTrackOffset, safeActiveIndex, trackWidth]);

  React.useLayoutEffect(() => {
    const nextPan = imageZoom <= MIN_IMAGE_ZOOM ? ZERO_IMAGE_PAN : clampImagePan(imagePan, imageZoom);
    imageTransformRef.current = { zoom: imageZoom, pan: nextPan };
    applyActiveImageTransform(imageZoom, nextPan, true);
    if (nextPan.x !== imagePan.x || nextPan.y !== imagePan.y) {
      onImageTransformChange(imageZoom, nextPan);
    }
  }, [activeStageMediaKey, applyActiveImageTransform, clampImagePan, imagePan, imageZoom, onImageTransformChange, trackHeight, trackWidth]);

  React.useLayoutEffect(() => {
    clearTapTimer();
    lastTapRef.current = null;
  }, [activeStageMediaKey, clearTapTimer]);

  React.useEffect(() => () => {
    clearTapTimer();
    capturedPointerIdsRef.current.clear();
    if (transformFrameRef.current !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(transformFrameRef.current);
      transformFrameRef.current = null;
    }
    pendingDomTransformsRef.current = {};
    resetVerticalVisuals();
  }, [clearTapTimer, resetVerticalVisuals]);

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    pointerSequenceRef.current = true;
    if (isInteractiveTarget(event.target)) {
      return;
    }

    pointerPositionsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!isVideoTarget(event.target) && typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
      capturedPointerIdsRef.current.add(event.pointerId);
    }

    if (pointerPositionsRef.current.size >= 2) {
      beginPinchGesture();
      return;
    }

    beginSinglePointGesture(event.clientX, event.clientY, event.pointerId, event.target);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (!pointerPositionsRef.current.has(event.pointerId)) return;

    pointerPositionsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const state = gestureRef.current;
    if (state?.mode === "pinch") {
      updatePinchGesture();
      return;
    }
    if (state?.pointerId === event.pointerId) {
      updateSinglePointGesture(event.clientX, event.clientY);
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLElement>) => {
    pointerPositionsRef.current.delete(event.pointerId);
    const state = gestureRef.current;
    if (state?.mode === "pinch") {
      finishPinchGesture();
    } else if (state?.pointerId === event.pointerId) {
      finishSinglePointGesture(event.clientX, event.clientY);
    }

    if (capturedPointerIdsRef.current.has(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      capturedPointerIdsRef.current.delete(event.pointerId);
    }
    if (pointerPositionsRef.current.size === 0) {
      gestureRef.current = null;
      window.setTimeout(() => {
        pointerSequenceRef.current = false;
      }, 350);
    }
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLElement>) => {
    const cancelledState = gestureRef.current;
    pointerPositionsRef.current.delete(event.pointerId);
    if (capturedPointerIdsRef.current.has(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      capturedPointerIdsRef.current.delete(event.pointerId);
    }
    if (
      cancelledState?.mode === "pinch"
      || cancelledState?.mode === "pan"
      || (cancelledState?.mode === "horizontal" && cancelledState.startZoom > MIN_IMAGE_ZOOM)
    ) {
      commitImageTransform(imageTransformRef.current.zoom, imageTransformRef.current.pan, true, cancelledState.metrics);
    }
    gestureRef.current = null;
    mouseGestureActiveRef.current = false;
    applyTrackOffset(0, true, cancelledState?.metrics);
    applyVerticalOffset(0, true, cancelledState?.metrics);
    window.setTimeout(() => {
      pointerSequenceRef.current = false;
    }, 350);
  };

  const videoGestureHandlers = {
    onPointerDown: (event: React.PointerEvent<HTMLVideoElement>) => {
      handlePointerDown(event);
      event.stopPropagation();
    },
    onPointerMove: (event: React.PointerEvent<HTMLVideoElement>) => {
      handlePointerMove(event);
      event.stopPropagation();
    },
    onPointerUp: (event: React.PointerEvent<HTMLVideoElement>) => {
      handlePointerUp(event);
      event.stopPropagation();
    },
    onPointerCancel: (event: React.PointerEvent<HTMLVideoElement>) => {
      handlePointerCancel(event);
      event.stopPropagation();
    },
  };

  const handleMouseDown = (event: React.MouseEvent<HTMLElement>) => {
    if (pointerSequenceRef.current || event.button !== 0) return;
    mouseGestureActiveRef.current = beginSinglePointGesture(event.clientX, event.clientY, null, event.target);
  };

  const handleMouseMove = (event: React.MouseEvent<HTMLElement>) => {
    if (pointerSequenceRef.current || !mouseGestureActiveRef.current) return;
    updateSinglePointGesture(event.clientX, event.clientY);
  };

  const handleMouseUp = (event: React.MouseEvent<HTMLElement>) => {
    if (pointerSequenceRef.current || !mouseGestureActiveRef.current) return;
    finishSinglePointGesture(event.clientX, event.clientY);
  };

  const handleMouseLeave = (event: React.MouseEvent<HTMLElement>) => {
    if (pointerSequenceRef.current || !mouseGestureActiveRef.current) return;
    finishSinglePointGesture(event.clientX, event.clientY);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target) || isVideoTarget(event.target)) return;
    event.preventDefault();
    // Native dblclick follows both pointer-up events, which may already have zoomed.
    if (event.detail === 2 && !lastTapRef.current) return;
    clearTapTimer();
    lastTapRef.current = null;
    handleDoubleTap(event.clientX, event.clientY);
  };

  const handleWheel = (event: React.WheelEvent<HTMLElement>) => {
    if (activeStageMedia.kind !== "image" || isInteractiveTarget(event.target)) {
      return;
    }

    event.preventDefault();
    const currentTransform = imageTransformRef.current;
    zoomAtPoint(
      event.clientX,
      event.clientY,
      currentTransform.zoom + (event.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP),
    );
  };


  return (
    <main
      ref={stageRef}
      data-testid={isHistoryPreview ? "history-media-stage" : "media-viewer-stage"}
      className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden will-change-[transform,opacity] ${className}`}
      style={{ touchAction: "none", transformOrigin: "center center" }}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
      onDoubleClick={handleDoubleClick}
    >
      <div
        ref={trackRef}
        data-testid="media-carousel-track"
        className="flex h-full w-full will-change-transform"
      >
        {trackItems.slice(firstSlide, safeActiveIndex + MEDIA_CAROUSEL_RENDER_RADIUS + 1).map((item, index) => {
          const isActive = firstSlide + index === safeActiveIndex;
          return (
            <div
              key={getMediaKey(item)}
              data-active-media={isActive ? "true" : undefined}
              style={index === 0 ? { marginLeft: `${firstSlide * 100}%` } : undefined}
              className="relative flex h-full min-w-full items-center justify-center overflow-hidden"
              aria-hidden={!isActive}
            >
              <MediaStageItem
                roomId={roomId}
                item={item}
                alt={item.filename || alt}
                isActive={isActive}
                imageZoom={isActive ? imageZoom : MIN_IMAGE_ZOOM}
                imagePan={isActive ? imagePan : ZERO_IMAGE_PAN}
                videoGestureHandlers={isActive ? videoGestureHandlers : undefined}
              />
            </div>
          );
        })}
      </div>

      {!immersive && canGoPrevious && (
        <div className="pointer-events-none absolute left-3 top-1/2 hidden -translate-y-1/2 sm:block">
          <ViewerButton
            label={previousLabel}
            icon="lucide:chevron-left"
            onPress={onPrevious}
            className="pointer-events-auto h-12 w-12 bg-black/35"
          />
        </div>
      )}
      {!immersive && canGoNext && (
        <div className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 sm:block">
          <ViewerButton
            label={nextLabel}
            icon="lucide:chevron-right"
            onPress={onNext}
            className="pointer-events-auto h-12 w-12 bg-black/35"
          />
        </div>
      )}
    </main>
  );
};

export const MediaViewerModal: React.FC<MediaViewerModalProps> = (props) => {
  // Each message owns a trigger. Mount history, gesture state and focus isolation only while viewing.
  if (!props.isOpen || !props.src || typeof document === "undefined") return null;
  return <OpenMediaViewer key={props.roomId + ":" + (props.assetId || props.src)} {...props} src={props.src} />;
};

const OpenMediaViewer: React.FC<MediaViewerModalProps & { src: string }> = ({
  src,
  kind,
  title,
  alt,
  roomId,
  localItems,
  historyEnabled = !localItems,
  actionsEnabled = true,
  dialogTestId,
  assetId,
  mimeType,
  byteSize,
  createdAt,
  onClose,
}) => {
  const { t, i18n } = useTranslation();
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const previouslyFocusedElementRef = React.useRef<HTMLElement | null>(null);
  const activeActionRef = React.useRef<symbol | null>(null);
  const statusResetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialHistoryRequestKeyRef = React.useRef<string | null>(null);
  const historyRequestSequenceRef = React.useRef(0);
  const historyScrollContainerRef = React.useRef<HTMLDivElement | null>(null);
  const historyLoadMoreSentinelRef = React.useRef<HTMLDivElement | null>(null);
  const historyNewerSentinelRef = React.useRef<HTMLDivElement | null>(null);
  const pendingSwipeRef = React.useRef<{ offset: -1 | 1; waitingForOtherEdge: boolean } | null>(null);
  const historyMoreInFlightRef = React.useRef(false);
  const unfilteredHistoryRef = React.useRef<HistoryWindow | null>(null);
  const newerExtentRef = React.useRef<number | null>(null);
  const positionHistoryRef = React.useRef(false);
  // Cache resolution may change the trigger URL for the same asset mid-swipe.
  const [activeMedia, setActiveMedia] = React.useState<ActiveMedia>(() => ({
    assetId, src, kind, mimeType, byteSize, createdAt,
  }));
  const [downloadStatus, setDownloadStatus] = React.useState<"idle" | "done" | "error">("idle");
  const [shareStatus, setShareStatus] = React.useState<"idle" | "done" | "error">("idle");
  const [immersive, setImmersive] = React.useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = React.useState(false);
  const [isHistoryPreviewOpen, setIsHistoryPreviewOpen] = React.useState(false);
  const [hasViewedHistoryItem, setHasViewedHistoryItem] = React.useState(false);
  const [historyWindow, setHistoryWindow] = React.useState<HistoryWindow>(EMPTY_HISTORY);
  const { items: historyItems, nextCursor: historyCursor, hasMore: hasMoreHistory, newerCursor } = historyWindow;
  const [historyLoading, setHistoryLoading] = React.useState<HistoryLoad | null>(null);
  const isHistoryLoading = historyLoading !== null;
  const [historyError, setHistoryError] = React.useState<HistoryLoad | null>(null);
  const [historyFilter, setHistoryFilter] = React.useState<MediaHistoryFilter>("all");
  const [imageZoom, setImageZoom] = React.useState(MIN_IMAGE_ZOOM);
  const [imagePan, setImagePan] = React.useState<ImagePan>(ZERO_IMAGE_PAN);
  const isHistoryOpenRef = React.useRef(isHistoryOpen);
  const isHistoryPreviewOpenRef = React.useRef(isHistoryPreviewOpen);
  const hasViewedHistoryItemRef = React.useRef(hasViewedHistoryItem);
  const historyPaginationStateRef = React.useRef({
    hasMore: hasMoreHistory,
    newerCursor,
    isLoading: isHistoryLoading,
    hasError: historyError,
  });
  const onCloseRef = React.useRef(onClose);
  isHistoryOpenRef.current = isHistoryOpen;
  isHistoryPreviewOpenRef.current = isHistoryPreviewOpen;
  hasViewedHistoryItemRef.current = hasViewedHistoryItem;
  historyPaginationStateRef.current = {
    hasMore: hasMoreHistory,
    newerCursor,
    isLoading: isHistoryLoading,
    hasError: historyError,
  };
  onCloseRef.current = onClose;

  const toggleControls = React.useCallback(() => setImmersive(hidden => !hidden), []);
  const resetImageZoom = React.useCallback(() => {
    setImageZoom(MIN_IMAGE_ZOOM);
    setImagePan(ZERO_IMAGE_PAN);
  }, []);

  const handleImageTransformChange = React.useCallback((nextZoom: number, nextPan: ImagePan) => {
    const clampedZoom = Math.max(MIN_IMAGE_ZOOM, Math.min(MAX_IMAGE_ZOOM, nextZoom));
    setImageZoom(clampedZoom);
    setImagePan(clampedZoom <= MIN_IMAGE_ZOOM ? ZERO_IMAGE_PAN : nextPan);
  }, []);

  const loadHistory = React.useCallback(async (
    mode: HistoryLoad,
    filterOverride?: MediaHistoryFilter,
  ) => {
    if (!historyEnabled) return;
    if (mode !== "reset" && (isHistoryLoading || historyMoreInFlightRef.current)) return;
    historyMoreInFlightRef.current = mode !== "reset";
    const requestSequence = historyRequestSequenceRef.current + 1;
    historyRequestSequenceRef.current = requestSequence;
    const nextFilter = filterOverride ?? historyFilter;
    setHistoryLoading(mode);
    setHistoryError(null);
    try {
      const page = await getRoomMediaHistory({
        roomId,
        ...(mode === "more" ? { before: historyCursor }
          : mode === "newer" ? { after: newerCursor }
          : nextFilter === "all" || nextFilter === activeMedia.kind ? { around: activeMedia.assetId } : {}),
        limit: HISTORY_PAGE_SIZE,
        ...(nextFilter === "all" ? {} : { kind: nextFilter }),
      });
      if (historyRequestSequenceRef.current !== requestSequence) {
        return;
      }
      const grid = historyScrollContainerRef.current;
      if (mode === "newer" && grid) {
        newerExtentRef.current = grid.scrollHeight - grid.clientHeight;
      }
      setHistoryWindow(prev => {
        // Pages arrive newest first. Keep one chronological sequence for both the grid and slides.
        const incoming = [...page.items].reverse();
        const next = mode === "reset" ? incoming
          : mode === "more" ? [...incoming, ...prev.items] : [...prev.items, ...incoming];
        const seen = new Set<string>();
        const items = next.filter(item => {
          if (seen.has(item.assetId)) return false;
          seen.add(item.assetId);
          return true;
        });
        // Only the month overlapping the old boundary can have existing rows to preserve.
        let monthPrepends = mode === "reset" ? {} : prev.monthPrepends;
        if (mode === "more" && prev.items.length) {
          const month = getMonthKey(prev.items[0].createdAt);
          const added = items.slice(0, items.length - prev.items.length)
            .filter(item => getMonthKey(item.createdAt) === month).length;
          if (added) monthPrepends = { ...monthPrepends, [month]: (monthPrepends[month] || 0) + added };
        }
        // Advancing one edge of the loaded range must not discard the opposite cursor.
        return {
          items,
          monthPrepends,
          nextCursor: mode === "newer" ? prev.nextCursor : page.nextCursor,
          hasMore: mode === "newer" ? prev.hasMore : page.hasMore,
          newerCursor: mode === "more" ? prev.newerCursor : page.newerCursor,
        };
      });
    } catch (error) {
      if (historyRequestSequenceRef.current !== requestSequence) {
        return;
      }
      console.error("Failed to load media history:", error);
      newerExtentRef.current = null;
      setHistoryError(mode);
    } finally {
      if (historyRequestSequenceRef.current === requestSequence) {
        historyMoreInFlightRef.current = false;
        setHistoryLoading(null);
      }
    }
  }, [activeMedia.assetId, activeMedia.kind, historyCursor, historyEnabled, historyFilter, isHistoryLoading, newerCursor, roomId]);

  const loadHistoryRef = React.useRef(loadHistory);
  loadHistoryRef.current = loadHistory;

  const requestMoreHistory = React.useCallback((mode: "more" | "newer") => {
    const pagination = historyPaginationStateRef.current;
    if (
      !isHistoryOpenRef.current
      || isHistoryPreviewOpenRef.current
      || !(mode === "newer" ? pagination.newerCursor : pagination.hasMore)
      || pagination.isLoading
      || pagination.hasError
      || historyMoreInFlightRef.current
    ) {
      return;
    }

    void loadHistoryRef.current(mode);
  }, []);

  React.useLayoutEffect(() => {
    const grid = historyScrollContainerRef.current;
    if (!grid || !historyItems.length) return;
    // The reversed scroll container grows upward without interrupting touch momentum.
    // Its single child keeps DOM, keyboard and carousel order chronological.
    if (positionHistoryRef.current) {
      const selected = grid.querySelector<HTMLElement>('[aria-current="true"]');
      grid.scrollTop = selected
        ? selected.getBoundingClientRect().top - grid.getBoundingClientRect().top + grid.scrollTop
          - (grid.clientHeight - selected.offsetHeight) / 2
        : 0;
      positionHistoryRef.current = false;
    } else if (newerExtentRef.current !== null) {
      grid.scrollTop -= grid.scrollHeight - grid.clientHeight - newerExtentRef.current;
    }
    newerExtentRef.current = null;
  }, [historyItems, isHistoryOpen]);

  React.useLayoutEffect(() => {
    // Keep the reader's exact position unless they swiped out of the visible rows.
    const grid = historyScrollContainerRef.current;
    if (isHistoryPreviewOpen || !grid?.clientHeight) return;
    const selected = grid.querySelector<HTMLElement>('[aria-current="true"]');
    if (!selected) return;
    const top = selected.getBoundingClientRect().top - grid.getBoundingClientRect().top;
    const heading = selected.closest("section")?.querySelector("h3")?.offsetHeight ?? 0;
    if (top + selected.offsetHeight <= heading || top >= grid.clientHeight) {
      grid.scrollTop += top - (grid.clientHeight - selected.offsetHeight) / 2;
    }
  }, [isHistoryPreviewOpen]);

  React.useEffect(() => {
    if (!isHistoryOpen || isHistoryPreviewOpen || historyError) return undefined;
    const scrollContainer = historyScrollContainerRef.current;
    const older = historyLoadMoreSentinelRef.current;
    const newer = historyNewerSentinelRef.current;
    if (!scrollContainer || (!older && !newer) || typeof IntersectionObserver === "undefined") return undefined;

    const extent = scrollContainer.scrollHeight - scrollContainer.clientHeight;
    const markers = (older?.offsetHeight || 0) + (newer?.offsetHeight || 0);
    // Fetch up to a screen ahead, without overlapping the two edges on a short first page.
    const prefetch = Math.max(MEDIA_HISTORY_PREFETCH_PX, scrollContainer.clientHeight);
    const lead = extent > 0
      ? Math.min(prefetch, Math.max(0, Math.floor((extent - markers) / 3)))
      : MEDIA_HISTORY_PREFETCH_PX;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) requestMoreHistory(entry.target === newer ? "newer" : "more");
      }
    }, {
      root: scrollContainer,
      rootMargin: `${lead}px 0px`,
      threshold: 0,
    });
    if (older) observer.observe(older);
    if (newer) observer.observe(newer);
    return () => observer.disconnect();
  }, [hasMoreHistory, historyError, historyItems, isHistoryOpen, isHistoryPreviewOpen, newerCursor, requestMoreHistory]);

  const handleHistoryScroll = React.useCallback((event: React.UIEvent<HTMLDivElement>) => {
    if (typeof IntersectionObserver !== "undefined") return;
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    if (scrollHeight - clientHeight + scrollTop <= MEDIA_HISTORY_PREFETCH_PX) requestMoreHistory("more");
    if (-scrollTop <= MEDIA_HISTORY_PREFETCH_PX) requestMoreHistory("newer");
  }, [requestMoreHistory]);

  React.useEffect(() => {
    if (statusResetTimerRef.current) {
      clearTimeout(statusResetTimerRef.current);
      statusResetTimerRef.current = null;
    }
    setDownloadStatus("idle");
    setShareStatus("idle");
    return () => { activeActionRef.current = null; };
  }, [activeMedia.assetId, activeMedia.src]);

  React.useEffect(() => {
    previouslyFocusedElementRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const appElement = document.getElementById("root");
    const previousAppAriaHidden = appElement?.getAttribute("aria-hidden") ?? null;
    const previousAppInert = appElement?.inert ?? false;
    if (appElement) {
      appElement.inert = true;
      appElement.setAttribute("aria-hidden", "true");
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.key === "Tab") setImmersive(false);
      if (event.key === "Escape") {
        event.preventDefault();
        if (isHistoryPreviewOpenRef.current) {
          setIsHistoryPreviewOpen(false);
          return;
        }
        if (isHistoryOpenRef.current) {
          if (hasViewedHistoryItemRef.current) {
            onCloseRef.current();
          } else {
            setIsHistoryOpen(false);
          }
          return;
        }
        onCloseRef.current();
        return;
      }

      if (event.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]),a[href],input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'
        )).filter((element) => {
          const styles = window.getComputedStyle(element);
          return !element.hidden
            && element.getAttribute("aria-hidden") !== "true"
            && element.closest('[aria-hidden="true"], [inert]') === null
            && styles.display !== "none"
            && styles.visibility !== "hidden";
        });
        if (focusable.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!dialog.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }

      if (target instanceof Element && target.closest("input,textarea,select")) {
        return;
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
      if (appElement) {
        appElement.inert = previousAppInert;
        if (previousAppAriaHidden === null) {
          appElement.removeAttribute("aria-hidden");
        } else {
          appElement.setAttribute("aria-hidden", previousAppAriaHidden);
        }
      }
      const previousFocus = previouslyFocusedElementRef.current;
      requestAnimationFrame(() => {
        if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      });
    };
  }, []);

  React.useLayoutEffect(() => {
    if (isHistoryOpen) return;
    setIsHistoryPreviewOpen(false);
    newerExtentRef.current = null;
    if (historyFilter === "all") return;
    // Back and Escape both leave the unfiltered carousel intact, even during a filter request.
    historyRequestSequenceRef.current++;
    historyMoreInFlightRef.current = false;
    initialHistoryRequestKeyRef.current = unfilteredHistoryRef.current ? `${roomId}:all` : null;
    setHistoryWindow(unfilteredHistoryRef.current || EMPTY_HISTORY);
    unfilteredHistoryRef.current = null;
    setHistoryFilter("all");
    setHistoryLoading(null);
    setHistoryError(null);
  }, [historyFilter, isHistoryOpen, roomId]);

  React.useEffect(() => {
    const requestKey = `${roomId}:${historyFilter}`;
    if (!historyEnabled || initialHistoryRequestKeyRef.current === requestKey) {
      return;
    }

    initialHistoryRequestKeyRef.current = requestKey;
    void loadHistory("reset");
  }, [historyEnabled, historyFilter, loadHistory, roomId]);

  React.useEffect(() => {
    return () => {
      if (statusResetTimerRef.current) {
        clearTimeout(statusResetTimerRef.current);
      }
    };
  }, []);

  const inHistory = React.useMemo(() => (
    historyEnabled && historyItems.some(item => item.assetId === activeMedia.assetId)
  ), [activeMedia.assetId, historyEnabled, historyItems]);
  const carouselItems = React.useMemo(() => {
    if (localItems) return localItems;
    // The server can return the latest grid when the trigger is outside its retention window.
    if (!inHistory) {
      return [activeMedia];
    }
    return historyItems.map(item =>
      activeMedia.assetId === item.assetId ? { ...historyItemToActiveMedia(item), src: activeMedia.src, thumbnailUrl: activeMedia.thumbnailUrl } : historyItemToActiveMedia(item)
    );
  }, [activeMedia, historyItems, inHistory, localItems]);

  const historyGroups = React.useMemo(() => (
    groupHistoryByMonth(historyItems, i18n.language)
  ), [historyItems, i18n.language]);

  const activeMediaIndex = React.useMemo(() => {
    return carouselItems.findIndex(item => isSameMedia(item, activeMedia));
  }, [activeMedia, carouselItems]);

  const activeMediaKey = getMediaKey(activeMedia);

  const canZoom = activeMedia.kind === "image" && activeMedia.mimeType !== LIVE_PHOTO_MIME;

  React.useLayoutEffect(() => {
    resetImageZoom();
  }, [activeMediaKey, isHistoryOpen, isHistoryPreviewOpen, resetImageZoom]);

  React.useLayoutEffect(() => {
    setImmersive(false);
  }, [canZoom, isHistoryOpen, isHistoryPreviewOpen]);

  const goToMedia = React.useCallback((offset: -1 | 1) => {
    pendingSwipeRef.current = null;
    if (activeMediaIndex < 0) return;
    const nextMedia = carouselItems[activeMediaIndex + offset];
    if (nextMedia) {
      setActiveMedia(nextMedia);
      return;
    }

    if (inHistory && (offset < 0 ? hasMoreHistory : newerCursor)) {
      const mode = offset < 0 ? "more" : "newer";
      pendingSwipeRef.current = { offset, waitingForOtherEdge: !!historyLoading && historyLoading !== mode };
      if (!historyLoading) void loadHistory(mode);
    }
  }, [activeMediaIndex, carouselItems, hasMoreHistory, inHistory, historyLoading, loadHistory, newerCursor]);

  React.useLayoutEffect(() => {
    // Grid prefetch and swiping share a page request. Resolve the gesture against
    // the merged window, unless the reader has already returned to the grid.
    const pending = pendingSwipeRef.current;
    if (!pending) return;
    if (isHistoryOpen && !isHistoryPreviewOpen) {
      pendingSwipeRef.current = null;
      return;
    }
    if (historyLoading) return;
    pendingSwipeRef.current = null;
    if (pending.waitingForOtherEdge || carouselItems[activeMediaIndex + pending.offset]) goToMedia(pending.offset);
  }, [activeMediaIndex, carouselItems, goToMedia, historyError, historyLoading, isHistoryOpen, isHistoryPreviewOpen]);

  const handlePreviousMedia = React.useCallback(() => {
    goToMedia(-1);
  }, [goToMedia]);

  const handleNextMedia = React.useCallback(() => {
    goToMedia(1);
  }, [goToMedia]);

  React.useEffect(() => {
    if (isHistoryOpen && !isHistoryPreviewOpen) return;

    const handleViewerKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (target instanceof Element && target.closest("input,textarea,select,video")) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        handlePreviousMedia();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        handleNextMedia();
      } else if (canZoom && (event.key === "+" || event.key === "=" || event.key === "-")) {
        event.preventDefault();
        handleImageTransformChange(imageZoom + (event.key === "-" ? -0.5 : 0.5), imagePan);
      } else if (canZoom && event.key === "0") {
        event.preventDefault();
        resetImageZoom();
      }
    };

    window.addEventListener("keydown", handleViewerKey);
    return () => window.removeEventListener("keydown", handleViewerKey);
  }, [canZoom, handleImageTransformChange, handleNextMedia, handlePreviousMedia, imagePan, imageZoom, isHistoryOpen, isHistoryPreviewOpen, resetImageZoom]);

  const showTemporaryStatus = (action: symbol, type: "download" | "share", value: "done" | "error") => {
    if (activeActionRef.current !== action) return;
    if (type === "download") {
      setDownloadStatus(value);
      setShareStatus("idle");
    } else {
      setDownloadStatus("idle");
      setShareStatus(value === "done" ? "done" : "error");
    }

    if (statusResetTimerRef.current) {
      clearTimeout(statusResetTimerRef.current);
    }
    statusResetTimerRef.current = setTimeout(() => {
      setDownloadStatus("idle");
      setShareStatus("idle");
      statusResetTimerRef.current = null;
    }, value === "error" ? 6000 : 3500);
  };

  const handleOpenHistory = () => {
    if (!historyEnabled) return;
    positionHistoryRef.current = true;
    setIsHistoryOpen(true);
    setHasViewedHistoryItem(false);
    if (historyItems.length === 0 && !isHistoryLoading) {
      void loadHistory("reset");
    }
  };

  const handleHistoryFilterChange = (nextFilter: MediaHistoryFilter) => {
    if (nextFilter === historyFilter) return;
    newerExtentRef.current = null;
    positionHistoryRef.current = true;
    if (historyFilter === "all" && historyItems.length) unfilteredHistoryRef.current = historyWindow;
    setHistoryFilter(nextFilter);
    setHistoryWindow(EMPTY_HISTORY);
    setHistoryError(null);
    setIsHistoryPreviewOpen(false);
    initialHistoryRequestKeyRef.current = `${roomId}:${nextFilter}`;
    if (isHistoryOpen) {
      void loadHistory("reset", nextFilter);
    }
  };

  const handleSelectHistoryItem = React.useCallback((item: RoomMediaHistoryItem, thumbnailUrl: string | null) => {
    setActiveMedia({ ...historyItemToActiveMedia(item), thumbnailUrl: thumbnailUrl || undefined });
    setIsHistoryPreviewOpen(true);
    setHasViewedHistoryItem(true);
  }, []);

  const handleDownload = async () => {
    const action = Symbol();
    activeActionRef.current = action;
    try {
      const fileName = getMediaFileName(activeMedia);
      const cachedBlob = await getCachedMediaBlob(activeMedia.assetId);
      if (cachedBlob) {
        downloadMediaBlob(cachedBlob, fileName);
      } else {
        const url = activeMedia.assetId
          ? (await getMediaDownloadUrl({ roomId, assetId: activeMedia.assetId })).url
          : activeMedia.src;
        await downloadMediaUrl(url, fileName);
      }
      showTemporaryStatus(action, "download", "done");
    } catch (error) {
      console.error("Failed to download media:", error);
      showTemporaryStatus(action, "download", "error");
    }
  };

  const handleShare = async () => {
    const action = Symbol();
    activeActionRef.current = action;
    const navigatorWithShare = navigator as NavigatorWithMediaShare;
    const shareTitle = activeMedia.kind === "video" ? t("videoMessage") : t("sharedImage");

    try {
      if (typeof navigatorWithShare.share === "function" && typeof navigatorWithShare.canShare === "function" && typeof File !== "undefined") {
        const cachedBlob = await getCachedMediaBlob(activeMedia.assetId);
        if (activeActionRef.current !== action) return;
        if (cachedBlob) {
          const file = new File([cachedBlob], getMediaFileName(activeMedia), {
            type: cachedBlob.type || activeMedia.mimeType || "application/octet-stream",
          });
          if (navigatorWithShare.canShare({ files: [file] })) {
            await navigatorWithShare.share({ title: shareTitle, text: shareTitle, files: [file] });
            showTemporaryStatus(action, "share", "done");
            return;
          }
        }
      }

      // A blob URL works only in this browser, and history URLs may already have expired.
      const url = activeMedia.assetId
        ? (await getMediaDownloadUrl({ roomId, assetId: activeMedia.assetId })).url
        : activeMedia.src;
      if (activeActionRef.current !== action) return;
      if (typeof navigatorWithShare.share === "function") {
        await navigatorWithShare.share({ title: shareTitle, text: shareTitle, url });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("Web Share and Clipboard APIs are unavailable");
      }
      showTemporaryStatus(action, "share", "done");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      console.error("Failed to share media:", error);
      showTemporaryStatus(action, "share", "error");
    }
  };

  const handleBackdropMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) {
      onClose();
    }
  };

  const downloadIcon = downloadStatus === "done" ? "lucide:check" : downloadStatus === "error" ? "lucide:alert-circle" : "lucide:download";
  const shareIcon = shareStatus === "done"
    ? "lucide:check"
    : shareStatus === "error"
      ? "lucide:alert-circle"
      : "lucide:share-2";
  const canGoPrevious = activeMediaIndex > 0 || (inHistory && hasMoreHistory);
  const canGoNext = (activeMediaIndex >= 0 && activeMediaIndex < carouselItems.length - 1) || (inHistory && !!newerCursor);
  const activePosition = activeMediaIndex >= 0 ? `${activeMediaIndex + 1} / ${Math.max(carouselItems.length, activeMediaIndex + 1)}` : "";
  const actionStatus = downloadStatus === "done"
    ? { tone: "success" as const, text: t("downloadSucceeded") }
    : downloadStatus === "error"
      ? { tone: "error" as const, text: t("downloadFailed") }
      : shareStatus === "done"
        ? { tone: "success" as const, text: t("shareSucceeded") }
        : shareStatus === "error"
          ? { tone: "error" as const, text: t("shareFailed") }
          : null;
  const renderActionToolbar = (centerAction: { label: string; icon: string; onPress: () => void }) => (
    <div className="relative flex flex-col items-center">
      <div className="flex items-center gap-4 rounded-full border border-white/10 bg-white/[0.08] px-3 py-0.5">
        <ViewerButton label={downloadStatus === "done" ? t("downloadSucceeded") : downloadStatus === "error" ? t("downloadFailed") : t("downloadMedia")} icon={downloadIcon} onPress={() => { void handleDownload(); }} />
        <ViewerButton label={centerAction.label} icon={centerAction.icon} onPress={centerAction.onPress} />
        <ViewerButton label={shareStatus === "done" ? t("shareSucceeded") : shareStatus === "error" ? t("shareFailed") : t("shareMedia")} icon={shareIcon} onPress={() => { void handleShare(); }} />
      </div>
      {actionStatus && (
        <span
          role={actionStatus.tone === "error" ? "alert" : "status"}
          aria-atomic="true"
          className={`absolute bottom-full mb-2 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium ${actionStatus.tone === "error" ? "bg-danger-500/90 text-white" : "bg-black/65 text-white"}`}
        >
          {actionStatus.text}
        </span>
      )}
    </div>
  );

  const renderHistoryEdge = (mode: "more" | "newer") => {
    const older = mode === "more";
    if (historyError === mode || (older && historyError === "reset")) {
      return (
        <div className="flex h-8 items-center justify-center gap-3 text-sm text-white/80">
          <span>{t("mediaHistoryLoadFailed")}</span>
          <Button size="sm" onPress={() => void loadHistory(historyError)}>{t("retry")}</Button>
        </div>
      );
    }
    const loading = historyLoading === mode || (older && historyLoading === "reset");
    if (!loading && !(older ? hasMoreHistory : newerCursor)) return null;
    return (
      <div
        ref={older ? historyLoadMoreSentinelRef : historyNewerSentinelRef}
        data-testid={older ? "media-history-load-more-sentinel" : "media-history-load-newer-sentinel"}
        className={older && historyItems.length
          ? "pointer-events-none absolute end-1 top-0 z-20 flex h-10 w-8 items-center justify-center text-white/60"
          : "flex h-8 items-center justify-center text-white/60"}
        role={loading ? "status" : undefined}
        aria-label={loading ? t("loadingMore") : undefined}
      >
        {loading && <Icon icon="lucide:loader-circle" className="h-5 w-5 animate-spin" aria-hidden="true" />}
      </div>
    );
  };

  const zoomed = imageZoom > MIN_IMAGE_ZOOM;
  const timestamp = activeMedia.createdAt ? new Date(activeMedia.createdAt) : null;
  const dated = timestamp && Number.isFinite(timestamp.getTime()) ? timestamp : null;
  const dateLabel = dated?.toLocaleDateString(i18n.language, { dateStyle: "medium" });
  const timeLabel = dated?.toLocaleTimeString(i18n.language, { timeStyle: "short" });
  const hasToolbar = actionsEnabled && historyEnabled;
  const backToGrid = () => setIsHistoryPreviewOpen(false);
  const viewer = (
    <div className="rt-media-viewer absolute inset-0 flex flex-col" data-compact-actions={hasToolbar}>
      {!immersive && (
        <header className="rt-media-bar safe-top flex shrink-0 items-center gap-2 px-3">
          <ViewerButton label={t("close")} icon="lucide:x" onPress={onClose} />
          <div className="flex h-14 min-w-0 flex-1 flex-col items-center justify-center">
            <span className="max-w-full truncate text-sm font-semibold">{dateLabel || carouselItems[activeMediaIndex]?.filename || title}</span>
            <span className="flex max-w-full items-center gap-2 whitespace-nowrap text-xs tabular-nums text-white/70">
              {timeLabel}
              {timeLabel && carouselItems.length > 1 && <span aria-hidden="true">·</span>}
              {carouselItems.length > 1 && activePosition}
              {zoomed && <span className="text-[#ffb699]">{Math.round(imageZoom * 100)}%</span>}
            </span>
          </div>
          {canZoom ? (
            <ViewerButton label={t(zoomed ? "resetMediaZoom" : "zoomMedia")} icon={zoomed ? "lucide:zoom-out" : "lucide:zoom-in"}
              onPress={() => zoomed ? resetImageZoom() : handleImageTransformChange(DEFAULT_ZOOMED_IMAGE_SCALE, ZERO_IMAGE_PAN)} />
          ) : <div className="w-11" />}
        </header>
      )}
      <MediaStage
        roomId={roomId}
        media={activeMedia}
        mediaItems={carouselItems}
        activeIndex={activeMediaIndex}
        alt={alt}
        variant={isHistoryPreviewOpen ? "historyPreview" : "viewer"}
        visualRootRef={dialogRef}
        canGoPrevious={canGoPrevious}
        canGoNext={canGoNext}
        previousLabel={t("previousMedia")}
        nextLabel={t("nextMedia")}
        onPrevious={handlePreviousMedia}
        onNext={handleNextMedia}
        onDismiss={isHistoryPreviewOpen ? backToGrid : onClose}
        immersive={immersive}
        onToggleControls={toggleControls}
        imageZoom={imageZoom}
        imagePan={imagePan}
        onImageTransformChange={handleImageTransformChange}
      />
      {!immersive && hasToolbar && (
        <footer className="rt-media-bar safe-bottom flex shrink-0 justify-center pt-2">
          {renderActionToolbar({
            label: t(isHistoryPreviewOpen ? "backToMediaHistory" : "openMediaHistory"),
            icon: "lucide:grid-3x3",
            onPress: isHistoryPreviewOpen ? backToGrid : handleOpenHistory,
          })}
        </footer>
      )}
    </div>
  );

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      data-testid={dialogTestId}
      className="fixed inset-0 z-[1000] flex h-[var(--app-height,100dvh)] w-screen flex-col overflow-hidden bg-[#080807] text-white outline-none"
      onMouseDown={handleBackdropMouseDown}
    >
      {!isHistoryOpen && viewer}
      <span className="sr-only" aria-live="polite">{activePosition}</span>

      {historyEnabled && isHistoryOpen && (
        <section
          aria-label={t("mediaHistory")}
          className="safe-top safe-bottom absolute inset-0 z-40 flex flex-col bg-[#111110] text-white"
        >
          {isHistoryPreviewOpen && (
            <div className="absolute inset-0 z-50 bg-[#080807]">{viewer}</div>
          )}
          <div aria-hidden={isHistoryPreviewOpen} className={`flex min-h-0 flex-1 flex-col ${isHistoryPreviewOpen ? "invisible" : ""}`}>
              <header className="shrink-0 border-b border-white/10 px-3 pb-2 sm:flex sm:items-center sm:justify-between sm:pb-0">
                <div className="flex h-14 min-w-0 items-center gap-2">
                  {hasViewedHistoryItem ? (
                    <ViewerButton label={t("close")} icon="lucide:x" onPress={onClose} />
                  ) : (
                    <ViewerButton label={t("closeMediaHistory")} icon="lucide:chevron-left" onPress={() => setIsHistoryOpen(false)} />
                  )}
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold">{t("mediaHistory")}</h2>
                    <p className="truncate text-xs text-white/65">{t("mediaHistoryRecentMonths")}</p>
                  </div>
                </div>
                <div role="group" aria-label={t("mediaHistory")} className="grid grid-cols-3 rounded-xl bg-white/[0.07] p-1 sm:w-80">
                  {MEDIA_HISTORY_FILTERS.map(filter => (
                    <button key={filter} type="button" aria-pressed={historyFilter === filter}
                      onClick={() => handleHistoryFilterChange(filter)}
                      className="flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-1 text-sm font-medium text-white/70 transition-colors hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-white aria-pressed:bg-white/15 aria-pressed:text-white">
                      <Icon icon={filter === "all" ? "lucide:layout-grid" : filter === "image" ? "lucide:image" : "lucide:video"} className="h-4 w-4 shrink-0" />
                      <span className="truncate">{t(getMediaHistoryFilterLabelKey(filter))}</span>
                    </button>
                  ))}
                </div>
              </header>

              <div
                ref={historyScrollContainerRef}
                data-testid="media-history-scroll-container"
                data-media-grid=""
                style={{ overflowAnchor: "none" }}
                className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-2 sm:px-4"
                onScroll={handleHistoryScroll}
              >
                <div className="relative min-h-full shrink-0 pb-2">
                  {renderHistoryEdge("more")}
                  {historyGroups.map(group => (
                    <section key={group.key} className="mb-4 last:mb-0">
                      <h3 className="sticky top-0 z-10 flex h-10 items-center gap-2 bg-[#111110] px-1 text-sm font-semibold">
                        {group.label}
                        <span className="text-xs font-normal tabular-nums text-white/60">{group.items.length}</span>
                      </h3>
                      <div
                        className="grid grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-8"
                        style={monthGridStyle(historyWindow.monthPrepends[group.key])}
                      >
                        {group.items.map(item => (
                          <MediaHistoryGridItem
                            key={item.assetId}
                            item={item}
                            roomId={roomId}
                            isActive={item.assetId === activeMedia.assetId}
                            paused={isHistoryPreviewOpen}
                            sharedImageLabel={t("sharedImage")}
                            openMediaLabel={t("openMediaItem")}
                            onSelect={handleSelectHistoryItem}
                          />
                        ))}
                      </div>
                    </section>
                  ))}

                  {renderHistoryEdge("newer")}
                  {!isHistoryLoading && historyItems.length === 0 && !historyError && (
                    <div className="flex min-h-[220px] flex-col items-center justify-center text-center text-white/60">
                      <Icon icon="lucide:images" className="mb-3 h-8 w-8" />
                      <p className="text-sm font-medium">{t("noMediaHistory")}</p>
                    </div>
                  )}
                </div>
              </div>
          </div>
        </section>
      )}
    </div>,
    document.body
  );
};

import { formatByteSize } from '../utils/formatByteSize';
import { LivePhoto } from "./LivePhoto";
import { LIVE_PHOTO_MIME } from "../utils/imageInput";
import React, { useState } from "react";
import {
  Avatar,
  Card,
  Button,
  Tooltip,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@heroui/react";
import { Icon } from "@iconify/react";
import { clientId, getAudioTranscription, getMediaDownloadUrl, requestAudioTranscription, sendA2UIAction } from "../utils/socket";
import { formatPercentage, formatTime, formatUsdCost } from "../utils/formatters";
import { A2UIActionEvent, AudioTranscription, Message, MessageMediaAsset, MessageReactionType, RoomMemberRole, RoomPermissions } from "../utils/types";
import { useTranslation } from "react-i18next";
import { useIsTouchDevice } from "../hooks/useIsTouchDevice";
import { useMessageSpeech } from "../hooks/useMessageSpeech";
import { useCachedMedia } from "../hooks/useCachedMedia";
import { useStickerUrl, useStickerName } from "../hooks/useStickers";
import { MediaViewerModal } from "./MediaViewerModal";
import { getVideoPreviewUrl } from "../utils/videoPreview";
import { buildMediaFilename, saveUrlAsFile } from "../utils/mediaDownload";
import { A2UIRenderer } from "./A2UIRenderer";
import { getRoomAIRequestSettingsForKind, type AIRequestRoomKind } from "../utils/aiRequestSettings";
import { CodeAgentToolMessage } from './CodeAgentToolMessage';
import { getSenderColorTheme } from "../utils/userProfile";
import { parseReviewCommentMessageSegments } from "../utils/codeAgentReviewComments";
import { getCodeAgentAssistantDisplayName, getCodeAgentModeLabelKey, normalizeCodeAgentMode } from "../utils/codeAgent";
import { clearCachedMediaAsset, getCachedMediaObjectUrlFromCache } from "../utils/mediaCache";
import { hasRegisteredMediaUpload } from "../utils/mediaUploadTasks";
import type { EnsureRoomOperationReady } from '../utils/roomSessionController';

interface MessageItemProps {
  message: Message;
  pairedToolResult?: Message;
  roomPermissions: RoomPermissions | null;
  senderRole?: RoomMemberRole | null;
  senderDisplayId?: string;
  aiRequestRoomKind?: AIRequestRoomKind;
  onStartEdit: (messageId: string) => void;
  onDeleteMessage: (messageId: string) => void;
  onSetReaction?: (messageId: string, reaction: MessageReactionType | null) => void;
  onEditQueuedMessage?: (messageId: string) => void;
  onSteerQueuedMessage?: (messageId: string) => void;
  onCancelQueuedMessage?: (messageId: string) => void;
  onRefreshAI?: (messageId: string, content: string) => void;
  onRetryDelivery?: (message: Message) => void;
  onReply: (message: Message) => void;
  onUserAction?: (action: MessageUserAction, message: Message) => void;
  onOpenWorkspaceFile?: (path: string) => void;
  workspaceRoot?: string | null;
  turnGrouped?: boolean;
  continuesSender?: boolean;
  onJumpToMessage?: (messageId: string) => void;
  isInteractionDisabled?: boolean;
  ensureRoomOperationReady?: EnsureRoomOperationReady;
}

export type MessageUserAction = 'setAdmin' | 'removeAdmin' | 'removeMember' | 'transferOwnership';

type ReplyReferenceValue = NonNullable<Message['replyTo']>;
type Translate = (key: string, values?: { name?: string }) => string;
type SenderOutlineStyle = React.CSSProperties & {
  "--roomtalk-sender-outline-light": string;
  "--roomtalk-sender-outline-dark": string;
};

const tooltipClassNames = {
  content: "border border-[#dedbd0] bg-[#faf9f5] px-2 py-1 text-xs font-medium text-[#141413] shadow-lg dark:border-[#30302e] dark:bg-[#1d1d1b] dark:text-[#faf9f5]",
};

const CodeAgentReviewCommentMessage = React.lazy(() =>
  import("./CodeAgentReviewCommentMessage").then(module => ({ default: module.CodeAgentReviewCommentMessage }))
);

const importMarkdownContent = () => import("./MarkdownContent");

const MarkdownContent = React.lazy(() =>
  importMarkdownContent().then(module => ({ default: module.MarkdownContent }))
);

// Eagerly warm the lazily-loaded markdown chunk so the first rendered message
// doesn't flash plain text before upgrading to rendered markdown.
export const preloadMarkdownContent = () => {
  void importMarkdownContent();
};

async function copyImageToClipboard(image: HTMLImageElement): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined') {
      if (image.src.startsWith('blob:')) return false;
      await navigator.clipboard.writeText(image.src);
      return true;
    }
    // Start the clipboard write inside the user gesture, before decoding finishes.
    const png = async () => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Image conversion unavailable');
      context.drawImage(image, 0, 0);
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image conversion failed')), 'image/png');
      });
    };
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
    return true;
  } catch (error) {
    console.error("Failed to copy image:", error);
    return false;
  }
}

const getReplyMediaLabel = (replyTo: ReplyReferenceValue, t: Translate) => {
  if (replyTo.messageType === "sticker") {
    return t("sticker");
  }
  if (replyTo.messageType !== "media") {
    return replyTo.preview;
  }

  const mediaKind = replyTo.mediaAsset?.kind || replyTo.mediaKind;
  if (mediaKind === "audio") return t("voiceMessage");
  if (mediaKind === "video") return t("videoMessage");
  if (mediaKind === "file") return replyTo.mediaAsset?.filename || t("fileAttachment");
  return t("sharedImage");
};

const getPlayableMediaKind = (mediaAsset?: MessageMediaAsset) => {
  if (!mediaAsset) {
    return undefined;
  }
  return mediaAsset.kind === "image" || mediaAsset.kind === "audio" || mediaAsset.kind === "video"
    ? mediaAsset.kind
    : undefined;
};

const useDeferredMediaCacheFetchKey = (resetKey: string | null) => {
  const [cacheBodyFetchKey, setCacheBodyFetchKey] = React.useState<number | null>(null);

  React.useEffect(() => {
    setCacheBodyFetchKey(null);
  }, [resetKey]);

  const markMediaLoadedForCache = React.useCallback(() => {
    setCacheBodyFetchKey(value => (value ?? 0) + 1);
  }, []);

  return { cacheBodyFetchKey, markMediaLoadedForCache };
};

const ReplyReference: React.FC<{
  replyTo: ReplyReferenceValue;
  roomId: string;
  onJumpToMessage?: (messageId: string) => void;
  isInteractionDisabled?: boolean;
}> = ({ replyTo, roomId, onJumpToMessage, isInteractionDisabled = false }) => {
  const { t } = useTranslation();
  const [signedUrl, setSignedUrl] = React.useState<string | null>(null);
  const [localCachedUrl, setLocalCachedUrl] = React.useState<string | null>(null);
  const [mediaError, setMediaError] = React.useState(false);
  const mediaAsset = replyTo.mediaAsset;
  const playableMediaKind = getPlayableMediaKind(mediaAsset);
  const canRenderMedia = replyTo.messageType === "media" && Boolean(mediaAsset?.id && playableMediaKind);
  const stickerUrl = useStickerUrl(replyTo.messageType === "sticker" ? replyTo.stickerId : undefined);
  const stickerName = useStickerName(replyTo.messageType === "sticker" ? replyTo.stickerId : undefined);
  const replySenderName = (replyTo.messageType === 'ai'
    ? getCodeAgentAssistantDisplayName(replyTo.username)
    : replyTo.username)
    || (replyTo.messageType === "ai" ? t("aiAssistantName") : t("participant"));
  const fallbackPreview = getReplyMediaLabel(replyTo, t);
  const { cacheBodyFetchKey, markMediaLoadedForCache } = useDeferredMediaCacheFetchKey(signedUrl);
  const { mediaUrl: cachedDisplayMediaUrl, posterUrl } = useCachedMedia({
    assetId: mediaAsset?.id,
    url: signedUrl,
    kind: playableMediaKind,
    mimeType: mediaAsset?.mimeType,
    byteSize: mediaAsset?.byteSize,
    cacheBodyFetchKey,
    roomId,
    isAccessVerified: !isInteractionDisabled,
  });
  const displayMediaUrl = localCachedUrl || cachedDisplayMediaUrl;

  React.useEffect(() => {
    setSignedUrl(null);
    setLocalCachedUrl(null);
    setMediaError(false);
  }, [mediaAsset?.id, roomId]);

  React.useEffect(() => {
    if (!canRenderMedia || !mediaAsset?.id) {
      setSignedUrl(null);
      setLocalCachedUrl(null);
      setMediaError(false);
      return () => {};
    }
    if (isInteractionDisabled || signedUrl || localCachedUrl) return () => {};

    let cancelled = false;
    setMediaError(false);

    void (async () => {
      const cachedUrl = playableMediaKind
        ? await getCachedMediaObjectUrlFromCache({
            assetId: mediaAsset.id,
            kind: playableMediaKind,
            byteSize: mediaAsset.byteSize,
            roomId,
          })
        : null;
      if (cancelled) return;
      if (cachedUrl) {
        setLocalCachedUrl(cachedUrl);
        return;
      }
      const { url } = await getMediaDownloadUrl({ roomId, assetId: mediaAsset.id });
      if (!cancelled) setSignedUrl(url);
    })()
      .catch((error) => {
        console.error("Failed to get quoted media URL:", error);
        if (!cancelled) {
          setMediaError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [canRenderMedia, isInteractionDisabled, localCachedUrl, mediaAsset?.byteSize, mediaAsset?.id, playableMediaKind, roomId, signedUrl]);

  let content: React.ReactNode = <div className="truncate">{fallbackPreview}</div>;
  if (replyTo.messageType === "sticker" && stickerUrl) {
    content = (
      <img
        src={stickerUrl}
        alt={stickerName || fallbackPreview}
        className="mt-1 block max-h-24 max-w-full rounded-md object-contain"
      />
    );
  } else if (canRenderMedia && displayMediaUrl && !mediaError) {
    if (mediaAsset?.mimeType === LIVE_PHOTO_MIME) {
      content = <LivePhoto src={displayMediaUrl} coverOnly className="max-h-32 rounded-md" onError={() => setMediaError(true)} />;
    } else if (playableMediaKind === "image") {
      content = (
        <img
          src={displayMediaUrl}
          alt={t("sharedImage")}
          crossOrigin="anonymous"
          className="mt-1 block max-h-32 max-w-full rounded-md bg-black/5 object-contain dark:bg-white/5"
          onLoad={markMediaLoadedForCache}
          onError={() => setMediaError(true)}
        />
      );
    } else if (playableMediaKind === "video") {
      content = (
        <video
          controls
          src={displayMediaUrl}
          poster={posterUrl || undefined}
          crossOrigin="anonymous"
          className="mt-1 block max-h-44 max-w-full rounded-md bg-black"
          preload="metadata"
          playsInline
          onLoadedData={markMediaLoadedForCache}
          onError={() => setMediaError(true)}
        />
      );
    } else if (playableMediaKind === "audio") {
      content = (
        <audio
          controls
          src={displayMediaUrl}
          crossOrigin="anonymous"
          className="roomtalk-audio-player mt-1 block h-8 min-w-[160px] max-w-full"
          onCanPlay={markMediaLoadedForCache}
          onError={() => setMediaError(true)}
        />
      );
    }
  }

  const textQuote = replyTo.messageType === 'text' || replyTo.messageType === 'ai';
  const jump = (
    <button
      type="button"
      className={`enabled:cursor-pointer enabled:hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-[#b55335] ${textQuote
        ? 'mb-1.5 block w-full min-w-0 border-l-2 border-[#c96442] py-1 pl-2 text-left text-[13px] leading-5 text-[#605850] dark:text-[#cdc4b9]'
        : 'flex size-8 shrink-0 items-center justify-center rounded-full text-[#86523e] dark:text-[#f2bfa8]'}`}
      onClick={() => onJumpToMessage?.(replyTo.messageId)}
      disabled={!onJumpToMessage}
      title={t('jumpToOriginal')}
    >
      <span className="sr-only">{t('jumpToOriginal')} · {replySenderName}</span>
      {textQuote ? (
        <span className="line-clamp-2 [overflow-wrap:anywhere]">{fallbackPreview}</span>
      ) : (
        <Icon icon="lucide:corner-left-up" className="size-4" />
      )}
    </button>
  );
  if (textQuote) return jump;
  return (
    <div className="mb-2 flex max-w-full items-start overflow-hidden text-xs text-[#5e5d59] dark:text-[#b0aea5]">
      {jump}
      <div className="min-w-0">{content}</div>
    </div>
  );
};

const MessageItemComponent: React.FC<MessageItemProps> = ({
  message,
  pairedToolResult,
  roomPermissions,
  senderRole,
  senderDisplayId,
  aiRequestRoomKind = 'chat',
  onStartEdit,
  onDeleteMessage,
  onSetReaction,
  onEditQueuedMessage,
  onSteerQueuedMessage,
  onCancelQueuedMessage,
  onRefreshAI,
  onRetryDelivery,
  onReply,
  onUserAction,
  onOpenWorkspaceFile,
  workspaceRoot,
  turnGrouped = false,
  continuesSender = false,
  onJumpToMessage,
  isInteractionDisabled = false,
  ensureRoomOperationReady,
}) => {
  const isAI = message.messageType === 'ai' || message.clientId === 'ai_assistant';
  const isMine = !isAI && message.clientId === clientId;
  const isTouchDevice = useIsTouchDevice();
  const replyGesture = React.useRef<{ x: number; y: number } | null>(null);
  const [mediaError, setMediaError] = React.useState(false);
  const [isMediaElementLoading, setIsMediaElementLoading] = React.useState(false);
  const [mediaLoadAttempt, setMediaLoadAttempt] = React.useState(0);
  const [videoPreviewError, setVideoPreviewError] = React.useState(false);
  const [signedMediaUrl, setSignedMediaUrl] = React.useState<string | null>(null);
  const [localCachedMediaUrl, setLocalCachedMediaUrl] = React.useState<string | null>(null);
  const [isMediaViewerOpen, setIsMediaViewerOpen] = React.useState(false);
  const [audioTranscription, setAudioTranscription] = React.useState<AudioTranscription | null>(null);
  const [isAudioTranscriptionLoading, setIsAudioTranscriptionLoading] = React.useState(false);
  const [isAudioTranscriptHidden, setIsAudioTranscriptHidden] = React.useState(false);
  const [fileDownloadStatus, setFileDownloadStatus] = React.useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const mediaRetryCountRef = React.useRef(0);
  const componentMountedRef = React.useRef(true);
  const interactionDisabledRef = React.useRef(isInteractionDisabled);
  interactionDisabledRef.current = isInteractionDisabled;
  const accessibilityLabelId = React.useId();
  const isMedia = message.messageType === "media";
  const mediaKind = message.mediaAsset?.kind;
  const mediaAssetId = message.mediaAsset?.id;
  const mediaAssetByteSize = message.mediaAsset?.byteSize;
  const isImage = isMedia && mediaKind === "image";
  const isAudio = isMedia && mediaKind === "audio";
  const isVideo = isMedia && mediaKind === "video";
  const isFile = isMedia && mediaKind === "file";
  const isSticker = message.messageType === "sticker";
  const isCodeAgentEvent = message.messageType === 'tool_call' || message.messageType === 'tool_result' || message.messageType === 'sandbox_status';
  const stickerUrl = useStickerUrl(isSticker ? message.content : undefined);
  const stickerName = useStickerName(isSticker ? message.content : undefined);
  const isText = message.messageType === "text";
  const isStreaming = isAI && message.status === 'streaming';
  const speech = useMessageSpeech(message.id, message.content);
  const isPending = message.deliveryStatus === 'pending';
  const isFailed = message.deliveryStatus === 'failed';
  const queuedInput = message.codeAgentQueuedInput;
  const isQueuedInput = Boolean(queuedInput && queuedInput.state !== 'started');
  const compactActions = isTouchDevice && isText && !isAI && !isPending && !isFailed && !isQueuedInput && !message.reactions?.length;
  const canControlQueuedInput = isMine && queuedInput?.state === 'queued';
  const canSteerQueuedInput = canControlQueuedInput && !message.codeAgentImageMessageIds?.length;
  const showsDeliveryRetry = isFailed
    && isMine
    && !!message.clientMessageId
    && (isText || isSticker || (isMedia && hasRegisteredMediaUpload(message.clientMessageId)))
    && message.deliveryAction !== 'ask-ai'
    && Boolean(onRetryDelivery);
  const canBeEdited = isText || (message.messageType === 'ai' && message.status !== 'streaming');
  const sentAt = Date.parse(message.timestamp);
  const isWithinMutationWindow = Number.isFinite(sentAt) && Date.now() - sentAt <= 24 * 60 * 60 * 1000;
  const canEditMessage = !isInteractionDisabled && !isQueuedInput && canBeEdited && isWithinMutationWindow && (isMine || Boolean(roomPermissions?.canEditAnyMessage));
  const canDeleteMessage = !isInteractionDisabled && !isQueuedInput && isWithinMutationWindow && (isMine || Boolean(roomPermissions?.canDeleteAnyMessage));
  const { t, i18n } = useTranslation();
  const assistantName = isAI ? getCodeAgentAssistantDisplayName(message.username) : undefined;
  const namedAssistant = assistantName && assistantName !== 'AI Assistant' && assistantName !== t('aiAssistantName');
  const assistantDisplayName = namedAssistant ? assistantName : t('aiAssistantName');
  const displayName = isAI ? assistantDisplayName : message.username?.trim() || `${t('participant')} · ${message.clientId.slice(-4)}`;
  const accessibilityState = isStreaming
    ? t('typing')
    : isPending
      ? t('messageSending')
      : isFailed
        ? message.deliveryError || t('messageFailedToSend')
        : '';
  const accessibilityLabel = [
    displayName,
    formatTime(message.timestamp, i18n.language),
    accessibilityState,
  ].filter(Boolean).join(', ');
  const displayId = senderDisplayId || `${displayName}#${message.clientId.slice(-4)}`;
  const canActOnSender = !isInteractionDisabled && !isAI && !isMine && Boolean(onUserAction);
  const canKickSender = canActOnSender && Boolean(roomPermissions?.canManageMembers) && senderRole !== 'owner' && (
    roomPermissions?.role === 'owner' || senderRole === 'member'
  );
  const canPromoteSender = canActOnSender && Boolean(roomPermissions?.canManageAdmins) && senderRole === 'member';
  const canDemoteSender = canActOnSender && Boolean(roomPermissions?.canManageAdmins) && senderRole === 'admin';
  const canTransferToSender = canActOnSender && Boolean(roomPermissions?.canTransferOwnership) && senderRole !== 'owner';
  const senderColorTheme = React.useMemo(() => getSenderColorTheme(message.clientId), [message.clientId]);
  const senderOutlineStyle = React.useMemo<SenderOutlineStyle>(() => ({
    "--roomtalk-sender-outline-light": senderColorTheme.outlineLight,
    "--roomtalk-sender-outline-dark": senderColorTheme.outlineDark,
  }), [senderColorTheme]);
  const senderAvatarStyle = React.useMemo<React.CSSProperties>(() => ({
    backgroundColor: senderColorTheme.avatarBackground,
    color: senderColorTheme.avatarForeground,
  }), [senderColorTheme]);
  const senderOutlineClassName = isAI ? "" : "roomtalk-sender-outline";
  const senderOutlineElementStyle = isAI ? undefined : senderOutlineStyle;
  const reviewCommentSegments = React.useMemo(
    () => parseReviewCommentMessageSegments(message.content),
    [message.content],
  );
  const hasReviewCommentSegments = reviewCommentSegments.some((segment) => segment.kind === 'review-comment');
  const markdownFallbackContent = hasReviewCommentSegments
    ? reviewCommentSegments
        .map((segment) => segment.kind === 'text' ? segment.text.trim() : `${segment.comment.filePath} ${segment.comment.rangeLabel}\n${segment.comment.text}`)
        .filter(Boolean)
        .join('\n\n')
    : message.content;
  const aiMetadataParts = isAI
    ? [
        message.codeAgentMode ? t(getCodeAgentModeLabelKey(normalizeCodeAgentMode(message.codeAgentMode))) : null,
        message.aiModel?.label,
        message.cost ? formatUsdCost(message.cost.totalUsd) : null,
        message.cost?.estimated ? t('estimatedCost') : null,
        typeof message.usage?.cacheHitRate === 'number'
          ? `${t('cacheHitRate')} ${formatPercentage(message.usage.cacheHitRate)}`
          : null,
      ].filter(Boolean)
    : [];
  const messageDetails = [
    (!isAI || turnGrouped) && formatTime(message.timestamp, i18n.language),
    isStreaming && t('typing'),
    isPending && t('messageSending'),
    isFailed && (message.deliveryError || t('messageFailedToSend')),
    aiMetadataParts.join(' · '),
  ].filter(Boolean).join(' • ');
  const replyReference = !isAI && message.replyTo ? (
    <ReplyReference replyTo={message.replyTo} roomId={message.roomId} onJumpToMessage={onJumpToMessage} isInteractionDisabled={isInteractionDisabled} />
  ) : null;
  const handleA2UIAction = React.useCallback(async (action: A2UIActionEvent) => {
    if (interactionDisabledRef.current) return;
    try {
      await ensureRoomOperationReady?.();
      if (!componentMountedRef.current || interactionDisabledRef.current) return;
      await sendA2UIAction({
        roomId: message.roomId,
        messageId: message.id,
        action,
        ...getRoomAIRequestSettingsForKind(message.roomId, aiRequestRoomKind),
      });
    } catch (error) {
      console.error("Failed to send A2UI action:", error);
    }
  }, [aiRequestRoomKind, ensureRoomOperationReady, message.id, message.roomId]);

  const [copyStatus, setCopyStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const ownReaction = message.reactions?.find(reaction => reaction.clientId === clientId)?.type;
  const liked = ownReaction === 'like';
  const disliked = ownReaction === 'dislike';
  const likeCount = message.reactions?.filter(reaction => reaction.type === 'like').length || 0;
  const dislikeCount = message.reactions?.filter(reaction => reaction.type === 'dislike').length || 0;
  const imageRef = React.useRef<HTMLImageElement>(null);
  const copyResetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileDownloadResetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const a2uiInteractionRootRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    componentMountedRef.current = true;
    return () => {
      componentMountedRef.current = false;
      if (copyResetTimerRef.current) {
        clearTimeout(copyResetTimerRef.current);
      }
      if (fileDownloadResetTimerRef.current) {
        clearTimeout(fileDownloadResetTimerRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    setFileDownloadStatus('idle');
    setSignedMediaUrl(null);
    setLocalCachedMediaUrl(null);
    setMediaError(false);
    setVideoPreviewError(false);
    setIsMediaElementLoading(false);
    setIsMediaViewerOpen(false);
    if (fileDownloadResetTimerRef.current) {
      clearTimeout(fileDownloadResetTimerRef.current);
      fileDownloadResetTimerRef.current = null;
    }
  }, [message.mediaAsset?.id]);

  React.useEffect(() => {
    if (a2uiInteractionRootRef.current) {
      a2uiInteractionRootRef.current.inert = isInteractionDisabled;
    }
  }, [isInteractionDisabled, message.uiPayload]);

  React.useEffect(() => {
    if (!(signedMediaUrl || localCachedMediaUrl) || mediaError || (!isImage && !isVideo)) {
      setIsMediaViewerOpen(false);
    }
  }, [isImage, isVideo, localCachedMediaUrl, mediaError, signedMediaUrl]);

  const { cacheBodyFetchKey, markMediaLoadedForCache } = useDeferredMediaCacheFetchKey(signedMediaUrl || localCachedMediaUrl);

  const loadSignedMediaUrl = React.useCallback(() => {
    if (message.localMediaPending) {
      setSignedMediaUrl(null);
      setLocalCachedMediaUrl(null);
      setMediaError(false);
      setIsMediaElementLoading(false);
      return () => {};
    }
    if (!isMedia || !mediaAssetId) {
      setSignedMediaUrl(null);
      setLocalCachedMediaUrl(null);
      setMediaError(false);
      setIsMediaElementLoading(false);
      return () => {};
    }

    // Cached messages can render before the restored room membership has been
    // verified. Do not request a signed URL until that session is ready; the
    // callback dependency below makes the ready transition start the first
    // load (or retry after a reconnect) exactly once.
    if (isInteractionDisabled) {
      return () => {};
    }
    if (signedMediaUrl || localCachedMediaUrl) return () => {};

    let settled = false;
    const hasLocalPreview = Boolean(message.localMediaPreviewUrl);
    setMediaError(false);
    setVideoPreviewError(false);
    setIsMediaElementLoading(!hasLocalPreview);
    const timeout = hasLocalPreview
      ? null
      : window.setTimeout(() => {
          if (settled) return;
          settled = true;
          setMediaError(true);
          setIsMediaElementLoading(false);
        }, 12000);
    const clearLoadTimeout = () => {
      if (timeout !== null) window.clearTimeout(timeout);
    };

    const playableKind = isImage ? "image" : isAudio ? "audio" : isVideo ? "video" : null;
    void (async () => {
      const cachedUrl = playableKind
        ? await getCachedMediaObjectUrlFromCache({
            assetId: mediaAssetId,
            kind: playableKind,
            byteSize: mediaAssetByteSize,
            roomId: message.roomId,
          })
        : null;
      if (settled) return;
      if (cachedUrl) {
        settled = true;
        clearLoadTimeout();
        setLocalCachedMediaUrl(cachedUrl);
        return;
      }

      const { url } = await getMediaDownloadUrl({ roomId: message.roomId, assetId: mediaAssetId });
      if (settled) return;
      settled = true;
      clearLoadTimeout();
      setSignedMediaUrl(url);
      if (isFile) setIsMediaElementLoading(false);
    })()
      .catch((error) => {
        if (settled) return;
        console.error("Failed to get media URL:", error);
        settled = true;
        clearLoadTimeout();
        setMediaError(!hasLocalPreview);
        setIsMediaElementLoading(false);
      });

    return () => {
      settled = true;
      clearLoadTimeout();
    };
  }, [
    isAudio,
    isFile,
    isImage,
    isInteractionDisabled,
    isMedia,
    isVideo,
    message.localMediaPending,
    message.localMediaPreviewUrl,
    mediaAssetByteSize,
    mediaAssetId,
    message.roomId,
    localCachedMediaUrl,
    signedMediaUrl,
  ]);

  React.useEffect(() => {
    return loadSignedMediaUrl();
  }, [loadSignedMediaUrl, mediaLoadAttempt]);

  React.useEffect(() => {
    mediaRetryCountRef.current = 0;
  }, [message.mediaAsset?.id]);

  React.useEffect(() => {
    if (!(signedMediaUrl || localCachedMediaUrl) || !isMediaElementLoading || (!isImage && !isAudio && !isVideo)) return;
    const timeout = window.setTimeout(() => {
      setMediaError(true);
      setIsMediaElementLoading(false);
    }, 15000);
    return () => window.clearTimeout(timeout);
  }, [isAudio, isImage, isMediaElementLoading, isVideo, localCachedMediaUrl, signedMediaUrl]);

  React.useEffect(() => {
    if (!isAudio) {
      setAudioTranscription(null);
      setIsAudioTranscriptionLoading(false);
      setIsAudioTranscriptHidden(false);
      return () => {};
    }

    if (isInteractionDisabled) {
      setIsAudioTranscriptionLoading(false);
      return () => {};
    }

    let cancelled = false;
    setAudioTranscription(null);
    setIsAudioTranscriptionLoading(false);
    setIsAudioTranscriptHidden(false);

    getAudioTranscription({ roomId: message.roomId, messageId: message.id })
      .then((record) => {
        if (!cancelled && !interactionDisabledRef.current) {
          setAudioTranscription(record);
        }
      })
      .catch((error) => {
        console.error("Failed to load audio transcription:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [isAudio, isInteractionDisabled, message.id, message.roomId]);

  React.useEffect(() => {
    if (
      !isAudio
      || isInteractionDisabled
      || (audioTranscription?.status !== 'pending' && audioTranscription?.status !== 'processing')
    ) {
      return () => {};
    }

    let cancelled = false;
    const poll = () => {
      if (interactionDisabledRef.current) return;
      getAudioTranscription({ roomId: message.roomId, messageId: message.id })
        .then((record) => {
          if (!cancelled && !interactionDisabledRef.current) {
            setAudioTranscription(record);
          }
        })
        .catch((error) => {
          console.error("Failed to refresh audio transcription:", error);
        });
    };
    const timer = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [audioTranscription?.status, isAudio, isInteractionDisabled, message.id, message.roomId]);

  const handleMediaError = () => {
    if (localCachedMediaUrl && message.mediaAsset?.id) {
      const assetId = message.mediaAsset.id;
      setLocalCachedMediaUrl(null);
      void clearCachedMediaAsset(assetId).finally(() => {
        if (componentMountedRef.current) setMediaLoadAttempt(value => value + 1);
      });
      return;
    }
    if (message.mediaAsset?.id && mediaRetryCountRef.current < 1) {
      mediaRetryCountRef.current += 1;
      setSignedMediaUrl(null);
      setMediaLoadAttempt(value => value + 1);
      return;
    }

    setMediaError(true);
    setIsMediaElementLoading(false);
  };

  const handleRetryMedia = () => {
    mediaRetryCountRef.current = 0;
    if (localCachedMediaUrl && message.mediaAsset?.id) {
      const assetId = message.mediaAsset.id;
      setLocalCachedMediaUrl(null);
      void clearCachedMediaAsset(assetId).finally(() => {
        if (componentMountedRef.current) setMediaLoadAttempt(value => value + 1);
      });
      return;
    }
    setSignedMediaUrl(null);
    setMediaLoadAttempt(value => value + 1);
  };

  const handleMediaLoaded = () => {
    setIsMediaElementLoading(false);
    markMediaLoadedForCache();
  };

  const handleVideoPreviewError = () => {
    if (message.mediaAsset?.id && mediaRetryCountRef.current < 1) {
      mediaRetryCountRef.current += 1;
      setSignedMediaUrl(null);
      setMediaLoadAttempt(value => value + 1);
      return;
    }

    setVideoPreviewError(true);
  };

  const handleRequestAudioTranscription = async () => {
    if (interactionDisabledRef.current || !isAudio || isAudioTranscriptionLoading) {
      return;
    }

    setIsAudioTranscriptionLoading(true);
    try {
      const record = await requestAudioTranscription({ roomId: message.roomId, messageId: message.id });
      if (!componentMountedRef.current || interactionDisabledRef.current) return;
      setAudioTranscription(record);
      setIsAudioTranscriptHidden(false);
    } catch (error) {
      if (!componentMountedRef.current || interactionDisabledRef.current) return;
      console.error("Failed to request audio transcription:", error);
      setAudioTranscription({
        assetId: message.mediaAsset?.id || '',
        roomId: message.roomId,
        messageId: message.id,
        status: 'failed',
        error: error instanceof Error ? error.message : t('audioTranscriptionFailed'),
      });
    } finally {
      if (componentMountedRef.current) {
        setIsAudioTranscriptionLoading(false);
      }
    }
  };

  const handleDownloadFile = async () => {
    if (interactionDisabledRef.current || !signedMediaUrl || fileDownloadStatus === 'loading') {
      return;
    }
    setFileDownloadStatus('loading');
    if (fileDownloadResetTimerRef.current) {
      clearTimeout(fileDownloadResetTimerRef.current);
    }
    try {
      await saveUrlAsFile(signedMediaUrl, buildMediaFilename(message));
      if (!componentMountedRef.current || interactionDisabledRef.current) return;
      setFileDownloadStatus('done');
      fileDownloadResetTimerRef.current = setTimeout(() => {
        setFileDownloadStatus('idle');
        fileDownloadResetTimerRef.current = null;
      }, 3500);
    } catch (error) {
      if (!componentMountedRef.current || interactionDisabledRef.current) return;
      console.error("Failed to download media attachment:", error);
      setFileDownloadStatus('error');
      fileDownloadResetTimerRef.current = setTimeout(() => {
        setFileDownloadStatus('idle');
        fileDownloadResetTimerRef.current = null;
      }, 6000);
    }
  };

  const fileDownloadLabel = fileDownloadStatus === 'loading'
    ? t('downloadStarted')
    : fileDownloadStatus === 'done'
      ? t('downloadSucceeded')
      : fileDownloadStatus === 'error'
        ? t('downloadFailed')
        : null;

  const { mediaUrl: cachedDisplayMediaUrl, posterUrl: videoPosterUrl } = useCachedMedia({
    assetId: message.mediaAsset?.id,
    url: signedMediaUrl,
    kind: isImage ? "image" : isAudio ? "audio" : isVideo ? "video" : undefined,
    mimeType: message.mediaAsset?.mimeType,
    byteSize: message.mediaAsset?.byteSize,
    cacheBodyFetchKey,
    roomId: message.roomId,
    isAccessVerified: !isInteractionDisabled && !message.localMediaPending,
    cacheLookupKey: mediaLoadAttempt,
  });
  const displayMediaUrl = localCachedMediaUrl || cachedDisplayMediaUrl || message.localMediaPreviewUrl || null;
  const canOpenMediaViewer = Boolean(displayMediaUrl && !mediaError && (isImage || isVideo));
  const videoPreviewUrl = displayMediaUrl && isVideo ? getVideoPreviewUrl(displayMediaUrl) : null;

  const audioTranscriptionStatus = audioTranscription?.status || 'not_requested';
  const isAudioTranscriptionRunning = audioTranscriptionStatus === 'pending' || audioTranscriptionStatus === 'processing';
  const audioTranscriptText = audioTranscription?.transcript?.trim() || '';
  const shouldShowAudioTranscript = audioTranscriptionStatus === 'completed' && !isAudioTranscriptHidden;
  const shouldShowAudioTranscriptionButton = isAudio && (
    audioTranscriptionStatus === 'not_requested' ||
    audioTranscriptionStatus === 'failed' ||
    (audioTranscriptionStatus === 'completed' && isAudioTranscriptHidden)
  );

  const audioTranscriptionContent = isAudio ? (
    <div className={`mt-1 flex max-w-[260px] flex-col gap-1 ${isMine ? 'items-end' : 'items-start'}`}>
      {shouldShowAudioTranscriptionButton && (
        <Button
          size="sm"
          variant="flat"
          className="h-7 min-w-0 rounded-md bg-[#e8e6dc] px-2 text-xs font-medium text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5]"
          startContent={<Icon icon={audioTranscriptionStatus === 'failed' ? "lucide:refresh-cw" : "lucide:captions"} className="h-3.5 w-3.5" />}
          onPress={audioTranscriptionStatus === 'completed' ? () => setIsAudioTranscriptHidden(false) : handleRequestAudioTranscription}
          isLoading={isAudioTranscriptionLoading}
          isDisabled={isAudioTranscriptionLoading || isInteractionDisabled}
        >
          {audioTranscriptionStatus === 'completed' ? t('showAudioTranscript') : audioTranscriptionStatus === 'failed' ? t('retryAudioTranscription') : t('transcribeAudio')}
        </Button>
      )}
      {isAudioTranscriptionRunning && (
        <div role="status" className="flex items-center gap-1 rounded-md bg-[#e8e6dc] px-2 py-1 text-xs text-[#5e5d59] dark:bg-[#30302e] dark:text-[#b0aea5]">
          <Icon icon="lucide:loader-2" className="h-3.5 w-3.5 animate-spin" />
          {t('audioTranscribing')}
        </div>
      )}
      {audioTranscriptionStatus === 'failed' && audioTranscription?.error && (
        <div role="alert" className="max-w-full rounded-md bg-danger-500/10 px-2 py-1 text-xs text-danger-600 dark:text-danger-300">
          {audioTranscription.error}
        </div>
      )}
      {shouldShowAudioTranscript && (
        <div className="relative max-w-full rounded-lg bg-[#1d1d1b]/90 px-3 py-2 pr-8 text-left text-sm leading-6 text-[#faf9f5] shadow-[0_0_0_1px_rgba(20,20,19,0.18)] dark:bg-[#242421] dark:shadow-[0_0_0_1px_rgba(77,76,72,0.8)]">
          <div className="whitespace-pre-wrap break-words">{audioTranscriptText || t('audioTranscriptionEmpty')}</div>
          <Tooltip content={t('hideAudioTranscript')} placement="top" size="sm" delay={500} classNames={tooltipClassNames} isDisabled={isTouchDevice}>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={t('hideAudioTranscript')}
              className="absolute right-1 top-1 h-6 w-6 min-w-0 text-[#faf9f5]/75"
              onPress={() => setIsAudioTranscriptHidden(true)}
            >
              <Icon icon="lucide:eye-off" className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </div>
      )}
    </div>
  ) : null;

  const handleOpenMediaViewer = () => {
    if (canOpenMediaViewer) {
      setIsMediaViewerOpen(true);
    }
  };

  let mediaContent: React.ReactNode = null;
  if (isMedia) {
    if (mediaError) {
      const failedFileName = message.mediaAsset?.filename || buildMediaFilename(message);
      mediaContent = (
        <div
          role="alert"
          className={`flex w-fit max-w-[20rem] items-center gap-2 rounded-lg bg-[#e8e6dc] px-3 py-2 text-sm text-danger shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          <Icon icon="lucide:alert-triangle" className="h-4 w-4 flex-shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block">{t('mediaLoadFailed')}</span>
            <span className="block truncate text-xs opacity-75" title={failedFileName}>{failedFileName}</span>
          </span>
          <Button
            isIconOnly
            size="sm"
            variant="light"
            aria-label={t('retryMedia')}
            className="h-7 w-7 min-w-7 flex-shrink-0 text-danger"
            onPress={handleRetryMedia}
          >
            <Icon icon="lucide:refresh-cw" className="h-3.5 w-3.5" />
          </Button>
        </div>
      );
    } else if (isFile) {
      const fileName = message.mediaAsset?.filename || buildMediaFilename(message);
      const fileSize = formatByteSize(message.mediaAsset?.byteSize, i18n.language);
      mediaContent = (
        <div
          className={`flex w-[min(20rem,100%)] items-center gap-3 rounded-lg bg-[#f0eee6] px-3 py-2 text-[#141413] shadow-[0_0_0_1px_rgba(222,219,208,0.95)] dark:bg-[#242421] dark:text-[#faf9f5] dark:shadow-[0_0_0_1px_rgba(61,61,58,0.9)] ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md bg-[#e8e6dc] text-[#5e5d59] dark:bg-[#30302e] dark:text-[#b0aea5]">
            <Icon icon="lucide:file" className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1 text-left">
            <div className="truncate text-sm font-medium">{fileName}</div>
            <div className="text-xs text-[#5e5d59] dark:text-[#b0aea5]">
              {fileSize && <span>{fileSize}</span>}
            </div>
          </div>
          <Tooltip content={t('downloadFile')} placement="top" size="sm" delay={500} classNames={tooltipClassNames} isDisabled={isTouchDevice}>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={fileDownloadLabel || t('downloadFile')}
              className="h-8 w-8 min-w-8 flex-shrink-0 text-[#c96442] dark:text-[#d97757]"
              onPress={handleDownloadFile}
              isDisabled={isInteractionDisabled || !signedMediaUrl || fileDownloadStatus === 'loading'}
              isLoading={fileDownloadStatus === 'loading'}
            >
              <Icon icon={fileDownloadStatus === 'done' ? "lucide:check" : fileDownloadStatus === 'error' ? "lucide:alert-circle" : "lucide:download"} className="h-4 w-4" />
            </Button>
          </Tooltip>
        </div>
      );
    } else if (displayMediaUrl && isImage) {
      const showImageLoading = isMediaElementLoading && !message.localMediaPreviewUrl;
      mediaContent = (
        <div
          aria-busy={showImageLoading}
          className={`relative inline-block max-w-full overflow-hidden rounded-xl bg-black/5 shadow-[0_0_0_1px_rgba(194,192,182,0.45)] dark:bg-white/5 dark:shadow-[0_0_0_1px_rgba(77,76,72,0.8)] ${showImageLoading ? 'h-24 w-36' : ''} ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          {message.mediaAsset?.mimeType === LIVE_PHOTO_MIME ? (
            <LivePhoto
              key={displayMediaUrl}
              src={displayMediaUrl}
              assetId={mediaAssetId}
              roomId={message.roomId}
              className="block max-h-[300px] max-w-full object-contain"
              onOpen={handleOpenMediaViewer}
              onLoad={() => setIsMediaElementLoading(false)}
              onError={handleMediaError}
            />
          ) : (
            <button
              type="button"
              aria-label={t('openMediaViewer')}
              className="block max-w-full cursor-zoom-in rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c96442] dark:focus-visible:ring-[#d97757]"
              onClick={handleOpenMediaViewer}
            >
              <img
                ref={imageRef}
                src={displayMediaUrl}
                alt={t('sharedImage')}
                crossOrigin="anonymous"
                decoding="async"
                className="block max-h-[300px] max-w-full object-contain"
                onLoad={handleMediaLoaded}
                onError={handleMediaError}
              />
            </button>
          )}
          {showImageLoading && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#e8e6dc]/85 text-xs text-[#5e5d59] dark:bg-[#30302e]/85 dark:text-[#b0aea5]">
              <Icon icon="lucide:image" className="mr-1 h-4 w-4" />
              {t('loadingMedia')}
            </span>
          )}
          {isPending && message.localMediaPreviewUrl && (
            <span
              role="status"
              aria-label={t('messageSending')}
              className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white shadow-lg">
                <Icon icon="lucide:loader-circle" className="h-5 w-5 animate-spin" />
              </span>
            </span>
          )}
          {showsDeliveryRetry && message.localMediaPreviewUrl && (
            <button
              type="button"
              aria-label={t('retry')}
              className="absolute inset-0 flex items-center justify-center bg-black/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
              onClick={() => onRetryDelivery?.(message)}
              disabled={isInteractionDisabled || roomPermissions?.canPost !== true}
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-danger-600 text-white shadow-lg">
                <Icon icon="lucide:rotate-ccw" className="h-5 w-5" />
              </span>
            </button>
          )}
        </div>
      );
    } else if (displayMediaUrl && isAudio) {
      mediaContent = (
        <div className={`flex w-fit max-w-full flex-col ${isMine ? 'items-end' : 'items-start'}`}>
          <audio
            controls
            src={displayMediaUrl}
            crossOrigin="anonymous"
            className={`roomtalk-audio-player block h-9 min-w-[180px] max-w-[240px] ${senderOutlineClassName}`}
            style={senderOutlineElementStyle}
            onCanPlay={handleMediaLoaded}
            onError={handleMediaError}
          />
          {isMediaElementLoading && (
            <span role="status" className="mt-1 text-xs text-[#5e5d59] dark:text-[#b0aea5]">{t('loadingMedia')}</span>
          )}
          {audioTranscriptionContent}
        </div>
      );
    } else if (displayMediaUrl && isVideo) {
      const fileName = message.mediaAsset?.filename || buildMediaFilename(message);
      const fileSize = formatByteSize(message.mediaAsset?.byteSize, i18n.language);
      mediaContent = videoPreviewError ? (
        <div
          className={`flex w-[min(20rem,100%)] items-center gap-3 rounded-lg bg-[#f0eee6] px-3 py-2 text-[#141413] shadow-[0_0_0_1px_rgba(222,219,208,0.95)] dark:bg-[#242421] dark:text-[#faf9f5] dark:shadow-[0_0_0_1px_rgba(61,61,58,0.9)] ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          <button
            type="button"
            aria-label={t('openMediaViewer')}
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md bg-[#e8e6dc] text-[#5e5d59] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c96442] dark:bg-[#30302e] dark:text-[#b0aea5] dark:focus-visible:ring-[#d97757]"
            onClick={handleOpenMediaViewer}
          >
            <Icon icon="lucide:video-off" className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label={t('openMediaViewer')}
            className="min-w-0 flex-1 text-left focus-visible:outline-none"
            onClick={handleOpenMediaViewer}
          >
            <div className="truncate text-sm font-medium">{fileName}</div>
            <div className="text-xs text-[#5e5d59] dark:text-[#b0aea5]">
              {fileSize ? `${t('videoPreviewUnsupported')} · ${fileSize}` : t('videoPreviewUnsupported')}
            </div>
          </button>
          <Tooltip content={t('downloadMedia')} placement="top" size="sm" delay={500} classNames={tooltipClassNames} isDisabled={isTouchDevice}>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={fileDownloadLabel || t('downloadMedia')}
              className="h-8 w-8 min-w-8 flex-shrink-0 text-[#c96442] dark:text-[#d97757]"
              onPress={handleDownloadFile}
              isDisabled={isInteractionDisabled || !signedMediaUrl || fileDownloadStatus === 'loading'}
              isLoading={fileDownloadStatus === 'loading'}
            >
              <Icon icon={fileDownloadStatus === 'done' ? "lucide:check" : fileDownloadStatus === 'error' ? "lucide:alert-circle" : "lucide:download"} className="h-4 w-4" />
            </Button>
          </Tooltip>
        </div>
      ) : (
        <div
          className={`relative inline-block max-w-full overflow-hidden rounded-xl bg-black shadow-[0_0_0_1px_rgba(20,20,19,0.35)] ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          <button
            type="button"
            aria-label={t('openMediaViewer')}
            className="group/video relative flex max-w-full cursor-zoom-in items-center justify-center rounded-xl bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c96442] dark:focus-visible:ring-[#d97757]"
            onClick={handleOpenMediaViewer}
          >
            <video
              src={videoPreviewUrl || displayMediaUrl}
              poster={videoPosterUrl || undefined}
              crossOrigin="anonymous"
              className="pointer-events-none block max-h-[360px] max-w-full object-contain"
              preload="metadata"
              muted
              playsInline
              onLoadedData={handleMediaLoaded}
              onError={handleVideoPreviewError}
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/10 transition group-hover/video:bg-black/20">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/45 text-white shadow-lg backdrop-blur">
                <Icon icon="lucide:play" className="ml-0.5 h-6 w-6" />
              </span>
            </span>
          </button>
        </div>
      );
    } else {
      mediaContent = (
        <div
          role="status"
          aria-label={t('loadingMedia')}
          aria-atomic="true"
          className={`flex h-24 w-36 animate-pulse items-center justify-center rounded-xl bg-[#e8e6dc] text-[#5e5d59] shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] dark:text-[#b0aea5] dark:shadow-[0_0_0_1px_rgba(77,76,72,0.8)] ${senderOutlineClassName}`}
          style={senderOutlineElementStyle}
        >
          <Icon icon={isAudio ? "lucide:audio-lines" : isVideo ? "lucide:video" : isFile ? "lucide:file" : "lucide:image"} className="h-5 w-5" />
        </div>
      );
    }
  }

  const copyLabel = copyStatus === 'success' ? t('copied') : copyStatus === 'error' ? t('copyFailed') : isImage ? t('copyImage') : t('copy');
  const handleCopyMessage = async () => {
    if (interactionDisabledRef.current) return;
    const success = isImage
      ? imageRef.current
        ? await copyImageToClipboard(imageRef.current)
        : false
      : await navigator.clipboard.writeText(message.content).then(() => true).catch((error) => {
        console.error("Failed to copy message:", error);
        return false;
      });

    if (!componentMountedRef.current) return;
    setCopyStatus(success ? 'success' : 'error');
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = setTimeout(() => {
      setCopyStatus('idle');
      copyResetTimerRef.current = null;
    }, 1500); // Reset status after a delay
  };

  const toggleLike = () => {
    if (!isInteractionDisabled) onSetReaction?.(message.id, liked ? null : 'like');
  };

  const toggleDislike = () => {
    if (!isInteractionDisabled) onSetReaction?.(message.id, disliked ? null : 'dislike');
  };

  // 修改成不使用事件参数的简单处理函数，避免类型错误
  const handleRefreshAIClick = () => {
    if (isAI && onRefreshAI && !isStreaming) {
      onRefreshAI(message.id, message.content);
    }
  };

  const userAvatar = () => {
    const avatar = (
      <Avatar
        name={message.avatar?.text || undefined}
        icon={!message.avatar?.text ? <Icon icon="lucide:user" /> : undefined}
        color="default"
        size="sm"
        style={senderAvatarStyle}
        classNames={{
          base: "flex-shrink-0 font-semibold",
        }}
      />
    );

    if (!canActOnSender) {
      return avatar;
    }

    return (
      <Dropdown placement="bottom-start">
        <DropdownTrigger>
          <button
            type="button"
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[#c96442]"
            aria-label={t('memberActions')}
          >
            {avatar}
          </button>
        </DropdownTrigger>
        <DropdownMenu aria-label={t('memberActions')}>
          <DropdownItem key="identity" isDisabled textValue={displayId}>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[#141413] dark:text-[#faf9f5]">{displayName}</div>
              <div className="truncate text-xs text-[#5e5d59] dark:text-[#b0aea5]">{displayId}</div>
            </div>
          </DropdownItem>
          {canPromoteSender ? (
            <DropdownItem key="setAdmin" startContent={<Icon icon="lucide:shield-plus" />} onPress={() => onUserAction?.('setAdmin', message)}>
              {t('addAdmin')}
            </DropdownItem>
          ) : null}
          {canDemoteSender ? (
            <DropdownItem key="removeAdmin" startContent={<Icon icon="lucide:shield-minus" />} onPress={() => onUserAction?.('removeAdmin', message)}>
              {t('removeAdmin')}
            </DropdownItem>
          ) : null}
          {canTransferToSender ? (
            <DropdownItem key="transferOwnership" className="text-danger" color="danger" startContent={<Icon icon="lucide:crown" />} onPress={() => onUserAction?.('transferOwnership', message)}>
              {t('transferOwnership')}
            </DropdownItem>
          ) : null}
          {canKickSender ? (
            <DropdownItem key="removeMember" className="text-danger" color="danger" startContent={<Icon icon="lucide:user-x" />} onPress={() => onUserAction?.('removeMember', message)}>
              {t('removeMember')}
            </DropdownItem>
          ) : null}
        </DropdownMenu>
      </Dropdown>
    );
  };

  if (isCodeAgentEvent) {
    return (
      <div
        data-testid="message-item"
        data-message-id={message.id}
        role="article"
        aria-labelledby={accessibilityLabelId}
        className="group mb-1 flex w-full items-start justify-start"
      >
        <span id={accessibilityLabelId} className="sr-only">{accessibilityLabel}</span>
        {!turnGrouped ? <Avatar
          icon={<Icon icon="lucide:bot" />}
          color="secondary"
          size="sm"
          classNames={{
            base: "mr-2 flex-shrink-0 bg-[#e8e6dc] text-[#4d4c48] dark:bg-[#30302e] dark:text-[#faf9f5] invisible",
          }}
        /> : null}
        <div className={`flex flex-col min-w-0 items-start ${turnGrouped ? 'max-w-full' : 'max-w-[82%] sm:max-w-[70%]'}`}>
          <CodeAgentToolMessage message={message} pairedResult={pairedToolResult} />
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="message-item"
      data-message-id={message.id}
      role="article"
      aria-labelledby={accessibilityLabelId}
      aria-busy={isStreaming || isPending}
      tabIndex={-1}
      data-continuation={continuesSender || undefined}
      data-speaker={isAI ? 'assistant' : isMine ? 'self' : 'member'}
      onTouchStart={event => {
        const point = event.touches[0];
        const canSwipe = event.touches.length === 1 && !isInteractionDisabled && !isStreaming && !isPending && !isFailed
          && (isText || isAI) && point.clientX > 24
          && !(event.target as Element).closest('button, a, input, textarea, pre, table, [role="button"]');
        replyGesture.current = canSwipe ? { x: point.clientX, y: point.clientY } : null;
      }}
      onTouchCancel={() => { replyGesture.current = null; }}
      onTouchEnd={event => {
        const start = replyGesture.current;
        replyGesture.current = null;
        if (!start || isInteractionDisabled || event.touches.length > 0) return;
        const point = event.changedTouches[0];
        if (point.clientX - start.x >= 55 && Math.abs(point.clientY - start.y) < 25 && !window.getSelection()?.toString()) {
          onReply(message);
        }
      }}
      className={`group flex w-full items-start ${isMine ? 'justify-end' : 'justify-start'}`}
    >
      <span id={accessibilityLabelId} className="sr-only">{accessibilityLabel}</span>
      {!turnGrouped && !isMine && (
        <div className="mr-2 w-8 flex-shrink-0">
          {isAI ? (
            <span className="flex size-8 items-center justify-center rounded-full bg-[#ede1d5] text-[#99442b] dark:bg-[#442b23] dark:text-[#ffb49c]">
              <Icon icon="lucide:bot" className="size-[18px]" />
            </span>
          ) : !continuesSender && userAvatar()}
        </div>
      )}
      <div className={`relative flex min-w-0 flex-col ${isAI || turnGrouped
        ? 'w-full max-w-[52rem]'
        : compactActions
          ? isMine ? 'max-w-[82%]' : 'max-w-[calc(100%-5rem)]'
          : 'max-w-[82%] sm:max-w-[72%]'} ${isMine ? 'items-end' : 'items-start'}`}>
        {!turnGrouped && !isMine && !continuesSender && (
          <div className="mb-1 flex max-w-full items-baseline gap-2 pr-1">
            <span
              className={`truncate text-[13px] font-semibold ${isAI
                ? 'text-[#91422c] dark:text-[#ffb49c]'
                : 'text-[color:var(--sender-name)] dark:text-[color:var(--sender-name-dark)]'}`}
              style={isAI ? undefined : { '--sender-name': `color-mix(in srgb, ${senderColorTheme.avatarBackground} 35%, ${senderColorTheme.avatarForeground})`, '--sender-name-dark': senderColorTheme.avatarBackground } as React.CSSProperties}
            >
              {displayName}
            </span>
            {namedAssistant && <span className="rounded bg-[#f1e5da] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#91422c] dark:bg-[#442b23] dark:text-[#ffb49c]">{t('aiBadge')}</span>}
            {(compactActions || isAI) && <time className="shrink-0 text-[11px] text-[#6b6963] dark:text-[#b0aea5]">{formatTime(message.timestamp, i18n.language)}</time>}
          </div>
        )}

        {/* Container for bubble/image */}
        <div className={`relative min-w-0 max-w-full ${isAI ? 'w-full' : 'w-fit'}`}>
          {isMedia ? (
            <div className="w-fit max-w-full">
              {replyReference}
              {mediaContent}
              {fileDownloadLabel && (
                <div
                  role={fileDownloadStatus === 'error' ? 'alert' : 'status'}
                  aria-atomic="true"
                  className={`mt-1 text-xs ${fileDownloadStatus === 'error' ? 'text-danger-600 dark:text-danger-300' : 'text-[#5e5d59] dark:text-[#b0aea5]'}`}
                >
                  {fileDownloadLabel}
                </div>
              )}
            </div>
          ) : isSticker ? (
            // ========== Sticker Message ==========
            <div className="w-fit max-w-full">
              {replyReference}
              {stickerUrl ? (
                <Tooltip content={stickerName} placement="top" size="sm" delay={400} classNames={tooltipClassNames} isDisabled={isTouchDevice || !stickerName}>
                  <img
                    src={stickerUrl}
                    alt={stickerName || t('sticker')}
                    className="block h-auto w-[120px] max-w-full select-none sm:w-[140px]"
                    draggable={false}
                    loading="lazy"
                  />
                </Tooltip>
              ) : (
                <div
                  className={`flex h-[120px] w-[120px] items-center justify-center rounded-xl bg-[#e8e6dc] text-[#8a8a85] dark:bg-[#30302e] sm:h-[140px] sm:w-[140px] ${senderOutlineClassName}`}
                  style={senderOutlineElementStyle}
                >
                  <Icon icon="lucide:sticker" className="h-6 w-6" />
                </div>
              )}
            </div>
          ) : (
            // ========== Text Message (Display Mode) ==========
            <>
              <Card
                style={senderOutlineElementStyle}
                className={`
                  min-w-0 max-w-full overflow-hidden shadow-none
                  ${senderOutlineClassName}
                  ${isPending ? "opacity-70" : ""}
                  ${isAI && turnGrouped
                    ? "roomtalk-answer w-full rounded-none bg-transparent text-[#262520] dark:text-[#f2f0e9]"
                    : isMine
                      ? "roomtalk-bubble w-fit rounded-2xl rounded-br-md bg-[#ede5d9] text-[#29241e] dark:bg-[#39332d] dark:text-[#fff2eb]"
                      : `roomtalk-bubble rounded-2xl rounded-tl-md bg-[#fffefa] text-[#24231f] dark:bg-[#2b2b28] dark:text-[#faf9f5] ${isAI ? 'roomtalk-answer w-full roomtalk-sender-outline' : 'w-fit'}`
                  }
                  ${isFailed ? "ring-1 ring-danger-500/75" : ""}
                `}
              >
                <div className={isAI && turnGrouped ? "min-w-0 max-w-full" : "max-w-full px-3 py-2.5"}>
                  {replyReference}
                  <div className="max-w-full overflow-hidden whitespace-pre-wrap break-words text-sm leading-6">
                    <div className="max-w-full overflow-x-auto" style={{ wordBreak: 'break-word', overflowWrap: 'break-word' }}>
                      <React.Suspense fallback={
                        <div className="whitespace-pre-wrap break-words">
                          {markdownFallbackContent}
                          {isStreaming && (
                            <span className="inline-block w-1.5 h-3 bg-current animate-pulse ml-0.5 align-baseline"></span>
                          )}
                        </div>
                      }>
                        {hasReviewCommentSegments ? (
                          <div className="space-y-3">
                            {reviewCommentSegments.map((segment) => {
                              if (segment.kind === 'text') {
                                const text = segment.text.trim();
                                return text.length > 0 ? (
                                  <MarkdownContent
                                    key={segment.id}
                                    content={text}
                                    onOpenWorkspaceFile={onOpenWorkspaceFile}
                                    workspaceRoot={workspaceRoot}
                                  />
                                ) : null;
                              }
                              return (
                                <CodeAgentReviewCommentMessage
                                  key={segment.comment.id}
                                  comment={segment.comment}
                                  onOpenWorkspaceFile={onOpenWorkspaceFile}
                                  workspaceRoot={workspaceRoot}
                                />
                              );
                            })}
                            {isStreaming && (
                              <span className="inline-block w-1.5 h-3 bg-current animate-pulse ml-0.5 align-baseline"></span>
                            )}
                          </div>
                        ) : (
                          <MarkdownContent
                            content={message.content}
                            isStreaming={isStreaming}
                            onOpenWorkspaceFile={onOpenWorkspaceFile}
                            workspaceRoot={workspaceRoot}
                          />
                        )}
                      </React.Suspense>
                    </div>
                  </div>
                </div>
              </Card>
              {message.uiPayload && (
                <div
                  ref={a2uiInteractionRootRef}
                  aria-disabled={isInteractionDisabled || undefined}
                  className={isInteractionDisabled ? 'pointer-events-none opacity-60' : undefined}
                >
                  <A2UIRenderer
                    payload={message.uiPayload}
                    roomId={message.roomId}
                    messageId={message.id}
                    onAction={isInteractionDisabled ? undefined : handleA2UIAction}
                  />
                </div>
              )}
            </>
          )}
        </div>
        {/* Timestamp and Actions Area - Below the bubble/image */}
        <div
            className={compactActions
              ? `absolute bottom-0 ${isMine ? 'right-full' : 'left-full'}`
              : `mt-0.5 flex min-h-8 max-w-full flex-wrap items-center md:min-h-5 ${isMine ? 'justify-end' : 'justify-start'}`}
        >
            {isMine && isQueuedInput && (
              <span className="mr-1 inline-flex items-center gap-1 text-tiny font-medium text-[#87867f] dark:text-[#b0aea5]">
                <Icon icon="lucide:list-end" width={12} height={12} />
                {queuedInput?.state === 'steering' ? t('codeAgentSteeringConversation') : t('codeAgentQueued')}
              </span>
            )}
            {/* Timestamp */}
            <span className={compactActions ? "sr-only" : "mr-1 max-w-full text-tiny text-[#5e5d59] dark:text-[#b0aea5]"}>
              {messageDetails}
            </span>

            {likeCount > 0 && (
              <Button
                size="sm"
                variant={liked ? 'flat' : 'light'}
                aria-label={`${t('like')} ${likeCount}`}
                aria-pressed={liked}
                data-testid={`message-reaction-like-${message.id}`}
                className={`mr-0.5 h-8 min-w-10 gap-1 px-2 text-xs md:h-6 ${liked ? 'text-[#c96442] dark:text-[#d97757]' : 'text-[#5e5d59] dark:text-[#b0aea5]'}`}
                onPress={toggleLike}
                isDisabled={isInteractionDisabled || !onSetReaction}
              >
                <Icon icon="lucide:thumbs-up" className="h-3.5 w-3.5" />
                <span>{likeCount}</span>
              </Button>
            )}
            {dislikeCount > 0 && (
              <Button
                size="sm"
                variant={disliked ? 'flat' : 'light'}
                aria-label={`${t('dislike')} ${dislikeCount}`}
                aria-pressed={disliked}
                data-testid={`message-reaction-dislike-${message.id}`}
                className={`mr-0.5 h-8 min-w-10 gap-1 px-2 text-xs md:h-6 ${disliked ? 'text-[#c96442] dark:text-[#d97757]' : 'text-[#5e5d59] dark:text-[#b0aea5]'}`}
                onPress={toggleDislike}
                isDisabled={isInteractionDisabled || !onSetReaction}
              >
                <Icon icon="lucide:thumbs-down" className="h-3.5 w-3.5" />
                <span>{dislikeCount}</span>
              </Button>
            )}

            <div className="ml-1 flex items-center gap-0.5 opacity-100 transition-opacity md:opacity-55 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
              {isMine && isQueuedInput && (
                <Dropdown placement="top-end" shouldCloseOnScroll={false}>
                  <DropdownTrigger>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      aria-label={t('codeAgentQueuedActions')}
                      className="h-9 w-9 min-w-9 text-[#5e5d59] dark:text-[#b0aea5] md:h-7 md:w-7 md:min-w-7"
                      isDisabled={isInteractionDisabled}
                    >
                      <Icon icon="lucide:more-horizontal" className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </Button>
                  </DropdownTrigger>
                  <DropdownMenu aria-label={t('codeAgentQueuedActions')}>
                    <DropdownItem
                      key="edit-queued"
                      startContent={<Icon icon="lucide:pencil" />}
                      onPress={() => {
                        if (!isInteractionDisabled) onEditQueuedMessage?.(message.id);
                      }}
                      isDisabled={isInteractionDisabled || !canControlQueuedInput}
                    >
                      {t('editMessage')}
                    </DropdownItem>
                    <DropdownItem
                      key="steer-queued"
                      startContent={<Icon icon="lucide:corner-down-right" />}
                      onPress={() => {
                        if (!isInteractionDisabled) onSteerQueuedMessage?.(message.id);
                      }}
                      isDisabled={isInteractionDisabled || !canSteerQueuedInput}
                    >
                      {t('codeAgentSteerInstead')}
                    </DropdownItem>
                    <DropdownItem
                      key="cancel-queued"
                      color="danger"
                      className="text-danger"
                      startContent={<Icon icon="lucide:trash-2" />}
                      onPress={() => {
                        if (!isInteractionDisabled) onCancelQueuedMessage?.(message.id);
                      }}
                      isDisabled={isInteractionDisabled || !canControlQueuedInput}
                    >
                      {t('codeAgentCancelQueued')}
                    </DropdownItem>
                  </DropdownMenu>
                </Dropdown>
              )}
              <span className="sr-only" role={copyStatus === 'error' ? 'alert' : 'status'} aria-atomic="true">
                {copyStatus === 'success' ? t('copied') : copyStatus === 'error' ? t('copyFailed') : ''}
              </span>
              {!compactActions && (
                <>
                  <Tooltip
                    content={copyLabel}
                    placement="top"
                    size="sm"
                    delay={500}
                    classNames={tooltipClassNames}
                    isDisabled={isTouchDevice}
                  >
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      aria-label={copyLabel}
                      className={`h-9 w-9 min-w-9 md:h-7 md:w-7 md:min-w-7 ${copyStatus === 'success' ? 'text-[#c96442] dark:text-[#d97757]' : 'text-[#5e5d59] dark:text-[#b0aea5]'}`}
                      onPress={handleCopyMessage}
                      isDisabled={isInteractionDisabled || (isMedia && (!isImage || !displayMediaUrl || mediaError || message.mediaAsset?.mimeType === LIVE_PHOTO_MIME))}
                    >
                      <Icon icon={copyStatus === 'success' ? "lucide:check" : "lucide:copy"} className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </Button>
                  </Tooltip>
                  <Tooltip content={t('replyToMessage')} placement="top" size="sm" delay={500} classNames={tooltipClassNames} isDisabled={isTouchDevice}>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      aria-label={t('replyToMessage')}
                      className="h-9 w-9 min-w-9 text-[#5e5d59] dark:text-[#b0aea5] md:h-7 md:w-7 md:min-w-7"
                      onPress={() => onReply(message)}
                      isDisabled={isStreaming || isInteractionDisabled}
                    >
                      <Icon icon="lucide:reply" className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </Button>
                  </Tooltip>
                </>
              )}
              {showsDeliveryRetry && (
                <Tooltip content={t('retry')} placement="top" size="sm" delay={500} classNames={tooltipClassNames} isDisabled={isTouchDevice}>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    aria-label={t('retry')}
                    className="h-9 w-9 min-w-9 text-danger-600 dark:text-danger-300 md:h-7 md:w-7 md:min-w-7"
                    onPress={() => onRetryDelivery?.(message)}
                    isDisabled={isInteractionDisabled || roomPermissions?.canPost !== true}
                  >
                    <Icon icon="lucide:rotate-ccw" className="h-3.5 w-3.5 md:h-3 md:w-3" />
                  </Button>
                </Tooltip>
              )}
              <Dropdown placement="top-end" shouldCloseOnScroll={false}>
                <DropdownTrigger>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="light"
                    aria-label={t('moreActions')}
                    className={compactActions
                      ? "h-10 w-10 min-w-10 text-[#79766e] dark:text-[#aaa79f]"
                      : "h-9 w-9 min-w-9 text-[#5e5d59] dark:text-[#b0aea5] md:h-7 md:w-7 md:min-w-7"}
                    isDisabled={isInteractionDisabled}
                  >
                    <Icon icon={compactActions && copyStatus === 'success' ? 'lucide:check' : 'lucide:more-horizontal'} className="h-3.5 w-3.5 md:h-3 md:w-3" />
                  </Button>
                </DropdownTrigger>
                <DropdownMenu
                  aria-label={t('moreActions')}
                  topContent={compactActions ? (
                    <time className="px-2 py-1 text-xs text-default-500">{formatTime(message.timestamp, i18n.language)}</time>
                  ) : undefined}
                >
                  {compactActions ? (
                    <DropdownItem key="reply" startContent={<Icon icon="lucide:reply" />} onPress={() => onReply(message)}>
                      {t('replyToMessage')}
                    </DropdownItem>
                  ) : null}
                  {compactActions ? (
                    <DropdownItem key="copy" startContent={<Icon icon="lucide:copy" />} onPress={handleCopyMessage}>
                      {copyLabel}
                    </DropdownItem>
                  ) : null}
                  {isAI && !isStreaming && message.content.trim() ? (
                    <DropdownItem
                      key="read-aloud"
                      startContent={<Icon icon={speech.isSpeaking ? 'lucide:square' : 'lucide:volume-2'} />}
                      onPress={speech.toggleSpeech}
                    >
                      {t(speech.isSpeaking ? 'stopReadingAloud' : 'readAloud')}
                    </DropdownItem>
                  ) : null}
                  {canEditMessage ? (
                    <DropdownItem
                      key="edit"
                      startContent={<Icon icon="lucide:pencil" />}
                      onPress={() => onStartEdit(message.id)}
                    >
                      {t('editMessage')}
                    </DropdownItem>
                  ) : null}
                  {isAI && !isStreaming && onRefreshAI ? (
                    <DropdownItem
                      key="retry-ai"
                      startContent={<Icon icon="lucide:refresh-cw" />}
                      onPress={handleRefreshAIClick}
                    >
                      {t('retry')}
                    </DropdownItem>
                  ) : null}
                  <DropdownItem
                    key="like"
                    startContent={<Icon icon="lucide:thumbs-up" />}
                    onPress={toggleLike}
                    className={liked ? "text-[#c96442] dark:text-[#d97757]" : ""}
                    isDisabled={isInteractionDisabled || !onSetReaction}
                  >
                    {liked ? t('cancelLike') : t('like')}
                  </DropdownItem>
                  <DropdownItem
                    key="dislike"
                    startContent={<Icon icon="lucide:thumbs-down" />}
                    onPress={toggleDislike}
                    className={disliked ? "text-[#c96442] dark:text-[#d97757]" : ""}
                    isDisabled={isInteractionDisabled || !onSetReaction}
                  >
                    {disliked ? t('cancelDislike') : t('dislike')}
                  </DropdownItem>
                  {canDeleteMessage ? (
                    <DropdownItem
                      key="delete"
                      color="danger"
                      className="text-danger"
                      startContent={<Icon icon="lucide:trash-2" />}
                      onPress={() => onDeleteMessage(message.id)}
                    >
                      {t('deleteMessage')}
                    </DropdownItem>
                  ) : null}
                </DropdownMenu>
              </Dropdown>
              {speech.error && <span role="alert" className="text-xs text-danger">{t(`readAloudError_${speech.error}`)}</span>}
            </div>
        </div>
      </div>

      <MediaViewerModal
        isOpen={isMediaViewerOpen && canOpenMediaViewer}
        // The message may be rendering an IndexedDB-backed blob URL while the
        // signed network URL is intentionally absent. The viewer must open the
        // media the user can actually see, not only the network fallback.
        src={displayMediaUrl}
        kind={isVideo ? "video" : "image"}
        title={t('mediaViewer')}
        alt={isVideo ? t('videoMessage') : t('sharedImage')}
        roomId={message.roomId}
        assetId={message.mediaAsset?.id}
        mimeType={message.mediaAsset?.mimeType}
        byteSize={message.mediaAsset?.byteSize}
        createdAt={message.timestamp}
        onClose={() => setIsMediaViewerOpen(false)}
      />
    </div>
  );
};

// Memoized: switching rooms, scrolling, cost/modal state changes etc. must not
// re-render every message. Handlers passed in are kept reference-stable by the
// parent, so an item only re-renders when its own `message` actually changes.
export const MessageItem = React.memo(MessageItemComponent);

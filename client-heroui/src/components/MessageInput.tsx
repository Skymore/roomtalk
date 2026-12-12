import { isIOSDevice } from '../utils/pushNotifications';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Button,
  Card,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useDisclosure,
} from "@heroui/react";
import { Icon } from '@iconify/react';
import { interruptCodeAgentTurn, queueCodeAgentInput, requestAIResponse, sendMessage, sendMessageAndAskAI, sendSticker, uploadMediaMessage } from '../utils/socket';
import { useRecentStickers, useStickerSearch } from '../hooks/useStickers';
import { inlineStickerQuery, loadStickerCatalog } from '../utils/stickerCatalog';
import { apiPath } from '../utils/apiBase';
import { StickerPicker } from './StickerPicker';
import { useTranslation } from 'react-i18next';
import {
  buildAIPrompt,
  buildOutgoingMessageItems,
  emptyMessageContent,
  hasMessageContent,
  MessageContentItem,
} from '../utils/messageInputState';
import {
  getFirstClipboardImageFile,
  groupMediaSelection,
  hasLivePhotoIndex,
  hasClipboardImageItem,
  ImageInputValidationError,
  isAllowedImageMediaMimeType,
  LIVE_PHOTO_MIME,
  MAX_LIVE_PHOTO_BYTES,
  MAX_IMAGE_FILE_BYTES,
  MAX_MESSAGE_IMAGES,
  MEDIA_PICKER_ACCEPT,
  PASTE_RESET_IDLE_MS,
  shouldResetPasteCount,
  shouldThrottlePaste,
  validateImageFile,
} from '../utils/imageInput';
import { useRoomTextDraft } from '../hooks/useRoomTextDraft';
import { useAIRoles } from '../hooks/useAIRoles';
import { useAIModelSelection } from '../hooks/useAIModelSelection';
import { startStreamingTranscription, StreamingTranscriber } from '../utils/streamingTranscription';
import { MessageInputAIControls, MessageInputAISettingsButton, type MessageInputAIAction } from './MessageInputAIControls';
import { PostingScheduleDetails } from './PostingScheduleDetails';
import { CodeAgentPendingReviewComments } from './CodeAgentPendingReviewComments';
import {
  normalizeAIContextMessageLimit,
} from '../utils/aiContext';
import { defaultRoomAISettings, getStoredRoomAISettings, updateStoredRoomAISettings } from '../utils/aiSettings';
import {
  getKeyboardCompositionSnapshot,
  isConfirmingIMEComposition,
} from '../utils/keyboardComposition';
import { Message, RoomPostingSchedule } from '../utils/types';
import {
  CodeAgentBackend,
  CodeAgentMode,
  getCodeAgentAssistantDisplayName,
  isCodexCodeAgentBackend,
  normalizeCodeAgentMode,
  normalizeCodeAgentModeList,
} from '../utils/codeAgent';
import {
  appendReviewCommentsToPrompt,
  type ReviewCommentContext,
} from '../utils/codeAgentReviewComments';
import { selectRoomAIRequestSettings } from '../utils/aiRequestSettings';
import {
  defaultCodexRunSettings,
  getStoredRoomCodexSettings,
  updateStoredRoomCodexSettings,
  type CodexPermissionMode,
  type CodexRunSettings,
} from '../utils/codexSettings';
import {
  completeRegisteredMediaUpload,
  prepareMediaUploadBatch,
  registerMediaUploadTask,
} from '../utils/mediaUploadTasks';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';

interface MessageInputProps {
  roomId: string;
  clientId: string;
  username: string;
  avatarText: string;
  avatarColor: string;
  replyToMessage: Message | null;
  onCancelReply: () => void;
  onOptimisticMessage?: (message: Message) => void;
  onOptimisticMessageSaved?: (clientMessageId: string, message: Message) => void;
  onOptimisticMessageFailed?: (clientMessageId: string, error?: string) => void;
  canPost?: boolean;
  isRoomSessionReady?: boolean;
  canUseRetainedRoomAccess?: boolean;
  ensureRoomSessionReady?: EnsureRoomSessionReady;
  postingRestrictionReason?: string;
  postingSchedule?: RoomPostingSchedule;
  isRoomAIProcessing?: boolean;
  isCodeAgentRoom?: boolean;
  codeAgentBackend?: CodeAgentBackend;
  codeAgentMode?: CodeAgentMode;
  codeAgentAvailableModes?: CodeAgentMode[];
  canSwitchCodeAgentMode?: boolean;
  onCodeAgentModeChange?: (mode: CodeAgentMode) => void;
  reviewComments?: readonly ReviewCommentContext[];
  onRemoveReviewComment?: (commentId: string) => void;
  onClearReviewComments?: () => void;
}

const createClientMessageId = () => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const isMacPlatform = (platform: string) => (
  platform.startsWith('Mac') || platform === 'iPhone' || platform === 'iPad' || platform === 'iPod'
);

const detectMacOS = () => (
  typeof navigator !== 'undefined' && isMacPlatform(navigator.platform || '')
);

const getErrorMessage = (error: unknown, fallback: string) => (
  error instanceof Error ? error.message : fallback
);

const MAX_FILE_UPLOAD_BYTES = 50 * 1024 * 1024;
const formatAttachmentSize = (byteSize: number) => {
  if (!Number.isFinite(byteSize) || byteSize < 0) return '';
  if (byteSize < 1024) return `${byteSize} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = byteSize / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value)} ${units[unitIndex]}`;
};
const VIDEO_MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  qt: 'video/quicktime',
  webm: 'video/webm',
};

const getFileExtension = (file: File) => {
  const match = file.name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?.[1] || '';
};

const getVideoMimeType = (file: File) => {
  const mimeType = file.type.toLowerCase();
  if (mimeType.startsWith('video/')) {
    return mimeType;
  }

  return VIDEO_MIME_TYPE_BY_EXTENSION[getFileExtension(file)];
};

const isVideoFile = (file: File) => Boolean(getVideoMimeType(file));

const getTranscriptionErrorKey = (error: unknown) => {
  const message = getErrorMessage(error, '').toLowerCase();

  if (message.includes('not configured')) {
    return 'errorTranscriptionNotConfigured';
  }

  if (
    message.includes('audiocontext') ||
    message.includes('createmediastreamsource') ||
    message.includes('audio context')
  ) {
    return 'errorTranscriptionAudioUnsupported';
  }

  return 'errorTranscriptionUnavailable';
};

type VoiceWorkflow = 'choice' | 'recording-voice' | 'recording-transcript' | 'voice-preview';
type VoiceRecordingIntent = 'voice' | 'transcript';
type VoiceStopAction = 'preview' | 'insert' | 'cancel';
interface AttachmentDraft {
  id: string;
  file: File;
  kind: 'image' | 'video' | 'file';
  mimeType: string;
  filename: string;
  previewUrl?: string;
  livePhoto?: { original: File; still: File };
  motionStatus?: 'checking' | 'missing';
}

function LivePhotoDraft({ draft, disabled, onToggle, onRemove }: {
  draft: AttachmentDraft;
  disabled: boolean;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [cover, setCover] = useState<string>();
  const still = draft.livePhoto!.still;
  const live = draft.mimeType === LIVE_PHOTO_MIME;
  useEffect(() => {
    const url = URL.createObjectURL(still);
    setCover(url);
    return () => URL.revokeObjectURL(url);
  }, [still]);

  return (
    <div role="listitem" data-testid="attachment-draft" className="relative h-24 w-32 shrink-0 overflow-hidden rounded-xl bg-default-100">
      <img src={cover} alt={draft.filename} className="h-full w-full object-cover" />
      <button
        type="button"
        disabled={disabled}
        aria-label={t('livePhotoBadge') + ' · ' + draft.livePhoto!.original.name}
        aria-pressed={live}
        onClick={onToggle}
        className="absolute left-0 top-0 flex h-11 items-center px-1.5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-secondary"
      >
        <span className={`flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold ${live ? 'bg-[#ffda65] text-[#30250c]' : 'bg-black/75 text-white'}`}>
          <Icon icon={live ? 'lucide:circle-dot' : 'lucide:image'} className="h-4 w-4" />
          {t(live ? 'livePhotoBadge' : 'stillPhoto')}
        </span>
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-label={t('removeAttachment', { name: draft.filename })}
        onClick={onRemove}
        className="absolute right-0 top-0 grid h-11 w-11 place-items-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-secondary"
      >
        <Icon icon="lucide:x" className="h-6 w-6 rounded-full bg-black/70 p-1 text-white" />
      </button>
    </div>
  );
}

export const MessageInput: React.FC<MessageInputProps> = ({
  roomId,
  clientId,
  username,
  avatarText,
  avatarColor,
  replyToMessage,
  onCancelReply,
  onOptimisticMessage,
  onOptimisticMessageSaved,
  onOptimisticMessageFailed,
  canPost = true,
  isRoomSessionReady = true,
  canUseRetainedRoomAccess = isRoomSessionReady,
  ensureRoomSessionReady,
  postingRestrictionReason,
  postingSchedule,
  isRoomAIProcessing = false,
  isCodeAgentRoom = false,
  codeAgentBackend = 'code-agent',
  codeAgentMode = 'plan',
  codeAgentAvailableModes = ['plan'],
  canSwitchCodeAgentMode = codeAgentAvailableModes.length > 1,
  onCodeAgentModeChange,
  reviewComments = [],
  onRemoveReviewComment,
  onClearReviewComments,
}) => {
  const { t } = useTranslation();
  const [_contentItems, setContentItems] = useState<MessageContentItem[]>(emptyMessageContent());
  const [sending, setIsSending] = useState(false);
  const [readingLivePhoto, setReadingLivePhoto] = useState(false);
  const isSending = sending || readingLivePhoto;
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isErrorPersistent, setIsErrorPersistent] = useState(false);
  const [shouldAnnounceError, setShouldAnnounceError] = useState(true);
  const [attachmentDrafts, setAttachmentDrafts] = useState<AttachmentDraft[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const arbitraryFileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [currentInputText, setCurrentInputText] = useState('');
  const imageCountRef = useRef(0); // 用于实时跟踪图片数量，避免状态更新延迟
  const lastPasteTime = useRef(0); // 用于限制粘贴频率
  const pasteCountRef = useRef(0); // 用于跟踪连续粘贴次数
  const pasteResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorFocusFrameRef = useRef<number | null>(null);
  const attachmentDraftsRef = useRef<AttachmentDraft[]>([]);
  const componentMountedRef = useRef(true);
  const attachmentRoomIdRef = useRef(roomId);
  const attachmentRoomGenerationRef = useRef(0);
  const roomAccessSnapshotRef = useRef({ roomId, isBlocked: !canUseRetainedRoomAccess });
  const roomSessionRecoveryPromiseRef = useRef<Promise<void> | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const [isAiProcessing, setIsAiProcessing] = useState(false); // 新增: 跟踪 AI 处理状态
  const [isInterruptingCodeAgent, setIsInterruptingCodeAgent] = useState(false);
  const [isRecoveringRoomSessionForOperation, setIsRecoveringRoomSessionForOperation] = useState(false);
  const isAgentRunning = isCodeAgentRoom && isRoomAIProcessing;
  const isAIInputLocked = isAiProcessing || isInterruptingCodeAgent || (isRoomAIProcessing && !isCodeAgentRoom);
  const isNonTextInputDisabled = isSending
    || isAIInputLocked
    || isRecoveringRoomSessionForOperation
    || !canPost
    || !canUseRetainedRoomAccess;

  useEffect(() => {
    if (!isRoomAIProcessing) {
      setIsInterruptingCodeAgent(false);
    }
  }, [isRoomAIProcessing]);

  // Voice recording state
  const [isVoiceMode, setIsVoiceMode] = useState(false);
  const [voiceWorkflow, setVoiceWorkflow] = useState<VoiceWorkflow>('choice');
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [recordedVoiceBlob, setRecordedVoiceBlob] = useState<Blob | null>(null);
  const [recordedVoiceUrl, setRecordedVoiceUrl] = useState<string | null>(null);
  const [recordedVoiceDuration, setRecordedVoiceDuration] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingSecondsRef = useRef(0);
  const recordingSessionRef = useRef(0);
  const recordingIntentRef = useRef<VoiceRecordingIntent>('voice');
  const recordingStopActionRef = useRef<VoiceStopAction>('cancel');
  const recordingMimeTypeRef = useRef('audio/webm');
  const voiceEditorSnapshotRef = useRef('');
  const recordedVoiceUrlRef = useRef<string | null>(null);
  const voiceUploadAbortControllerRef = useRef<AbortController | null>(null);
  const transcriberRef = useRef<StreamingTranscriber | null>(null);
  const recognizedTextRef = useRef('');
  const MAX_RECORDING_SECONDS = 60;

  // 检测是否为移动设备
  const [_isMobile, setIsMobile] = useState(false);
  // 检测操作系统类型
  const [isMacOS, setIsMacOS] = useState(() => detectMacOS());

  // 检测设备和操作系统类型
  useEffect(() => {
    // 检测移动设备
    const checkMobile = () => {
      const userAgent = navigator.userAgent || navigator.vendor || (window as any).opera;
      return /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(userAgent.toLowerCase());
    };

    setIsMobile(checkMobile());
    setIsMacOS(detectMacOS());
  }, []);

  const {
    aiRoles,
    selectedRoleId,
    selectedRole,
    handleRoleChange,
    handleAddRole,
    handleUpdateRole,
    handleDeleteRole,
  } = useAIRoles(roomId);
  const {
    aiModels,
    defaultAIModel,
    selectedAIModel,
    handleModelChange,
  } = useAIModelSelection(roomId);
  const [aiContextMessageLimit, setAIContextMessageLimit] = useState(() => (
    getStoredRoomAISettings(roomId, defaultRoomAISettings(defaultAIModel)).maxContextMessages
  ));
  const [codexRunSettings, setCodexRunSettings] = useState<CodexRunSettings>(() => (
    getStoredRoomCodexSettings(roomId, defaultCodexRunSettings())
  ));

  const dismissError = useCallback(() => {
    setErrorMessage(null);
    setIsErrorPersistent(false);
    setShouldAnnounceError(true);
  }, []);

  const showTransientError = useCallback((message: string) => {
    setErrorMessage(message);
    setIsErrorPersistent(false);
    setShouldAnnounceError(true);
  }, []);

  const showPersistentError = useCallback((message: string, options: { announce?: boolean } = {}) => {
    setErrorMessage(message);
    setIsErrorPersistent(true);
    setShouldAnnounceError(options.announce !== false);
  }, []);

  const ensureRoomOperationReady = useCallback(async (): Promise<boolean> => {
    if (!canUseRetainedRoomAccess) {
      showPersistentError(t('errorRestoringRoom'));
      return false;
    }
    if (isRoomSessionReady) {
      return true;
    }
    if (!ensureRoomSessionReady) {
      showPersistentError(t('errorRestoringRoom'));
      return false;
    }

    const requestRoomId = roomId;
    const requestRoomGeneration = attachmentRoomGenerationRef.current;
    let recovery = roomSessionRecoveryPromiseRef.current;
    if (!recovery) {
      setIsRecoveringRoomSessionForOperation(true);
      recovery = ensureRoomSessionReady(requestRoomId);
      roomSessionRecoveryPromiseRef.current = recovery;
    }

    try {
      await recovery;
      return componentMountedRef.current
        && attachmentRoomIdRef.current === requestRoomId
        && attachmentRoomGenerationRef.current === requestRoomGeneration;
    } catch (error) {
      if (
        componentMountedRef.current
        && attachmentRoomIdRef.current === requestRoomId
        && attachmentRoomGenerationRef.current === requestRoomGeneration
      ) {
        showPersistentError(getErrorMessage(error, t('errorRestoringRoom')));
      }
      return false;
    } finally {
      if (roomSessionRecoveryPromiseRef.current === recovery) {
        roomSessionRecoveryPromiseRef.current = null;
        if (
          componentMountedRef.current
          && attachmentRoomIdRef.current === requestRoomId
          && attachmentRoomGenerationRef.current === requestRoomGeneration
        ) {
          setIsRecoveringRoomSessionForOperation(false);
        }
      }
    }
  }, [canUseRetainedRoomAccess, ensureRoomSessionReady, isRoomSessionReady, roomId, showPersistentError, t]);

  useEffect(() => {
    attachmentDraftsRef.current = attachmentDrafts;
  }, [attachmentDrafts]);

  React.useLayoutEffect(() => {
    if (attachmentRoomIdRef.current === roomId) return;
    attachmentRoomGenerationRef.current += 1;
    setReadingLivePhoto(false);
    attachmentRoomIdRef.current = roomId;
    roomSessionRecoveryPromiseRef.current = null;
    setIsRecoveringRoomSessionForOperation(false);
    attachmentDraftsRef.current.forEach(draft => {
      if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
    });
    attachmentDraftsRef.current = [];
    setAttachmentDrafts([]);

    // Voice state belongs to the room where recording/upload started. Detach
    // recorder callbacks before stopping so an old async `onstop` cannot
    // overwrite the next room's composer state.
    recordingSessionRef.current += 1;
    recordingStopActionRef.current = 'cancel';
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* recorder may already be stopping */ }
      }
    }
    transcriberRef.current?.stop().catch(() => { /* ignore */ });
    transcriberRef.current = null;
    audioStreamRef.current?.getTracks().forEach(track => track.stop());
    audioStreamRef.current = null;
    audioChunksRef.current = [];
    recognizedTextRef.current = '';
    voiceUploadAbortControllerRef.current?.abort();
    voiceUploadAbortControllerRef.current = null;
    if (recordedVoiceUrlRef.current) {
      URL.revokeObjectURL(recordedVoiceUrlRef.current);
      recordedVoiceUrlRef.current = null;
    }
    voiceEditorSnapshotRef.current = '';
    setIsVoiceMode(false);
    setVoiceWorkflow('choice');
    setIsRecording(false);
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setLiveTranscript('');
    setRecordedVoiceBlob(null);
    setRecordedVoiceUrl(null);
    setRecordedVoiceDuration(0);

    if (editorRef.current) editorRef.current.innerHTML = '';
    setContentItems(emptyMessageContent());
    setCurrentInputText('');
    imageCountRef.current = 0;
    setIsSending(false);
    setIsAiProcessing(false);
    setIsInterruptingCodeAgent(false);
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (editorFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(editorFocusFrameRef.current);
      editorFocusFrameRef.current = null;
    }
    dismissError();
  }, [dismissError, roomId]);

  const { saveDraft, beginDraftSend } = useRoomTextDraft(clientId, roomId, editorRef, setCurrentInputText);

  // A transient transport loss does not revoke the last acknowledged room
  // access. Keep drafts, recording, and in-flight HTTP work alive while the
  // socket rejoins. Explicit access invalidation still stops every sensitive
  // callback synchronously; a room change is handled by the effect above.
  React.useLayoutEffect(() => {
    const isBlocked = !canUseRetainedRoomAccess;
    const previous = roomAccessSnapshotRef.current;
    roomAccessSnapshotRef.current = { roomId, isBlocked };
    if (previous.roomId !== roomId || previous.isBlocked || !isBlocked) {
      return;
    }

    attachmentRoomGenerationRef.current += 1;
    recordingSessionRef.current += 1;
    recordingStopActionRef.current = 'cancel';
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* recorder may already be stopping */ }
      }
    }
    transcriberRef.current?.stop().catch(() => { /* ignore */ });
    transcriberRef.current = null;
    audioStreamRef.current?.getTracks().forEach(track => track.stop());
    audioStreamRef.current = null;
    audioChunksRef.current = [];
    recognizedTextRef.current = '';
    voiceUploadAbortControllerRef.current?.abort();
    voiceUploadAbortControllerRef.current = null;
    setIsRecording(false);
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setLiveTranscript('');
    setVoiceWorkflow(current => (
      current === 'recording-voice' || current === 'recording-transcript' ? 'choice' : current
    ));
    setIsSending(false);
    setIsAiProcessing(false);
    setIsInterruptingCodeAgent(false);
    roomSessionRecoveryPromiseRef.current = null;
    setIsRecoveringRoomSessionForOperation(false);

    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (editorFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(editorFocusFrameRef.current);
      editorFocusFrameRef.current = null;
    }
  }, [canUseRetainedRoomAccess, roomId]);

  const removeAttachmentDraft = useCallback((id: string) => {
    setAttachmentDrafts(current => {
      const removed = current.find(draft => draft.id === id);
      if (removed?.previewUrl) {
        URL.revokeObjectURL(removed.previewUrl);
      }
      const next = current.filter(draft => draft.id !== id);
      attachmentDraftsRef.current = next;
      return next;
    });
  }, []);

  // 新增角色设置模态框的状态
  const { isOpen: isAISettingsOpen, onOpen: onAISettingsOpen, onClose: onAISettingsClose } = useDisclosure();
  useEffect(() => {
    if (!canUseRetainedRoomAccess && isAISettingsOpen) {
      onAISettingsClose();
    }
  }, [canUseRetainedRoomAccess, isAISettingsOpen, onAISettingsClose]);
  const postingClosedMessage = postingRestrictionReason || t('postingClosed');
  const normalizedCodeAgentAvailableModes = normalizeCodeAgentModeList(codeAgentAvailableModes);
  const normalizedCodeAgentMode = normalizeCodeAgentMode(codeAgentMode);
  const selectedCodeAgentMode = normalizedCodeAgentAvailableModes.includes(normalizedCodeAgentMode)
    ? normalizedCodeAgentMode
    : normalizedCodeAgentAvailableModes[0];
  const selectedCodexPermissionMode = selectedCodeAgentMode as CodexPermissionMode;

  const handleAIContextMessageLimitChange = useCallback((limit: number) => {
    const normalizedLimit = normalizeAIContextMessageLimit(limit);
    setAIContextMessageLimit(normalizedLimit);
    updateStoredRoomAISettings(roomId, { maxContextMessages: normalizedLimit }, defaultRoomAISettings(defaultAIModel));
  }, [defaultAIModel, roomId]);

  useEffect(() => {
    setAIContextMessageLimit(getStoredRoomAISettings(roomId, defaultRoomAISettings(defaultAIModel)).maxContextMessages);
  }, [defaultAIModel, roomId]);

  useEffect(() => {
    setCodexRunSettings(getStoredRoomCodexSettings(roomId, defaultCodexRunSettings()));
  }, [roomId]);

  const handleCodexRunSettingsChange = useCallback((updates: Partial<CodexRunSettings>) => {
    setCodexRunSettings(updateStoredRoomCodexSettings(roomId, updates, defaultCodexRunSettings()));
  }, [roomId]);

  const buildReplyReference = useCallback((message: Message | null): Message['replyTo'] => {
    if (!message) return undefined;

    const preview = message.messageType === 'media'
      ? (message.mediaAsset?.kind === 'audio'
        ? t('voiceMessage')
        : message.mediaAsset?.kind === 'video'
          ? t('videoMessage')
          : message.mediaAsset?.kind === 'file'
            ? t('fileAttachment')
            : t('sharedImage'))
      : message.content.replace(/\s+/g, ' ').trim().slice(0, 120) || '[Empty message]';

    return {
      messageId: message.id,
      username: message.username,
      messageType: message.messageType,
      mediaKind: message.messageType === 'media' ? message.mediaAsset?.kind : undefined,
      mediaAsset: message.messageType === 'media' && message.mediaAsset ? { ...message.mediaAsset } : undefined,
      stickerId: message.messageType === 'sticker' ? message.content : undefined,
      preview,
    };
  }, [t]);

  const buildOptimisticTextMessage = useCallback((
    content: string,
    clientMessageId: string,
    avatar: { text: string; color: string },
    replyTo: Message | null,
    deliveryAction: NonNullable<Message['deliveryAction']> = 'send',
  ): Message => ({
    id: `temp-${clientMessageId}`,
    clientMessageId,
    clientId,
    roomId,
    content,
    timestamp: new Date().toISOString(),
    messageType: 'text',
    username,
    avatar,
    replyTo: buildReplyReference(replyTo),
    deliveryStatus: 'pending',
    deliveryAction,
  }), [buildReplyReference, clientId, roomId, username]);

  const [isStickerPickerOpen, setIsStickerPickerOpen] = useState(false);
  const { pushRecent } = useRecentStickers();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const timer = window.setTimeout(() => {
      void loadStickerCatalog();
    }, 250);
    return () => window.clearTimeout(timer);
  }, []);

  const buildOptimisticStickerMessage = useCallback((
    stickerId: string,
    clientMessageId: string,
    avatar: { text: string; color: string },
    replyTo: Message | null,
  ): Message => ({
    id: `temp-${clientMessageId}`,
    clientMessageId,
    clientId,
    roomId,
    content: stickerId,
    timestamp: new Date().toISOString(),
    messageType: 'sticker',
    username,
    avatar,
    replyTo: buildReplyReference(replyTo),
    deliveryStatus: 'pending',
    deliveryAction: 'send',
  }), [buildReplyReference, clientId, roomId, username]);

  const buildOptimisticMediaMessage = useCallback((
    draft: AttachmentDraft,
    clientMessageId: string,
    avatar: { text: string; color: string },
    replyTo: Message | null,
    timestamp: string,
    clientBatch?: { id: string; index: number },
  ): Message => ({
    id: `temp-${clientMessageId}`,
    clientMessageId,
    clientBatchId: clientBatch?.id,
    clientBatchIndex: clientBatch?.index,
    clientId,
    roomId,
    content: '',
    timestamp,
    messageType: 'media',
    username,
    avatar,
    replyTo: buildReplyReference(replyTo),
    deliveryStatus: 'pending',
    deliveryAction: 'send',
    mediaAsset: {
      id: `local-${clientMessageId}`,
      kind: draft.kind,
      mimeType: draft.mimeType,
      byteSize: draft.file.size,
      filename: draft.filename,
    },
    localMediaPreviewUrl: draft.previewUrl,
    localMediaPending: true,
  }), [buildReplyReference, clientId, roomId, username]);

  const detachAttachmentDraftsForSend = useCallback((draftIds: readonly string[]) => {
    const detachedIds = new Set(draftIds);
    setAttachmentDrafts(current => {
      const next = current.filter(draft => !detachedIds.has(draft.id));
      attachmentDraftsRef.current = next;
      return next;
    });
  }, []);

  const startMediaUploadBatch = useCallback((
    drafts: readonly AttachmentDraft[],
    avatar: { text: string; color: string },
    replyTo: Message | null,
    baseTimestamp = Date.now(),
    clientBatchId?: string,
  ): Promise<Message[]> => {
    if (drafts.length === 0) return Promise.resolve([]);

    const uploadRoomId = roomId;
    const uploadRoomGeneration = attachmentRoomGenerationRef.current;
    const isUploadRoomCurrent = () => (
      componentMountedRef.current
      && attachmentRoomIdRef.current === uploadRoomId
      && attachmentRoomGenerationRef.current === uploadRoomGeneration
    );
    const entries = drafts.map((draft, index) => {
      const clientMessageId = createClientMessageId();
      registerMediaUploadTask({
        clientMessageId,
        clientBatchId,
        clientBatchIndex: clientBatchId ? index : undefined,
        roomId,
        file: draft.file,
        kind: draft.kind,
        mimeType: draft.mimeType,
        filename: draft.filename,
        previewUrl: draft.previewUrl,
        username,
        avatar,
        replyToMessageId: index === 0 ? replyTo?.id : undefined,
      });
      onOptimisticMessage?.(buildOptimisticMediaMessage(
        draft,
        clientMessageId,
        avatar,
        index === 0 ? replyTo : null,
        new Date(baseTimestamp + index).toISOString(),
        clientBatchId ? { id: clientBatchId, index } : undefined,
      ));
      return { clientMessageId };
    });

    detachAttachmentDraftsForSend(drafts.map(draft => draft.id));
    const preparations = prepareMediaUploadBatch(entries.map(entry => entry.clientMessageId));

    return (async () => {
      const savedMessages: Message[] = [];
      let firstError: unknown;
      for (let index = 0; index < entries.length; index += 1) {
        const { clientMessageId } = entries[index];
        const preparation = await preparations[index];
        if (!preparation.ok) {
          firstError ??= preparation.error;
          if (isUploadRoomCurrent()) {
            onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(preparation.error, t('errorSendingMessage')));
          }
          continue;
        }
        try {
          const savedMessage = await completeRegisteredMediaUpload(clientMessageId);
          savedMessages.push(savedMessage);
          if (isUploadRoomCurrent()) {
            onOptimisticMessageSaved?.(clientMessageId, savedMessage);
          }
        } catch (error) {
          firstError ??= error;
          if (isUploadRoomCurrent()) {
            onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(error, t('errorSendingMessage')));
          }
        }
      }
      if (firstError) throw firstError;
      return savedMessages;
    })();
  }, [buildOptimisticMediaMessage, detachAttachmentDraftsForSend, onOptimisticMessage, onOptimisticMessageFailed, onOptimisticMessageSaved, roomId, t, username]);

  const handleSelectSticker = useCallback(async (stickerId: string) => {
    setIsStickerPickerOpen(false);
    const requestRoomId = roomId;
    const requestRoomGeneration = attachmentRoomGenerationRef.current;
    const isRequestRoomCurrent = () => (
      componentMountedRef.current
      && attachmentRoomIdRef.current === requestRoomId
      && attachmentRoomGenerationRef.current === requestRoomGeneration
    );
    if (!canUseRetainedRoomAccess || !isRequestRoomCurrent() || isSending || isAIInputLocked) return;
    if (!canPost) {
      showTransientError(postingClosedMessage);
      return;
    }
    if (!(await ensureRoomOperationReady()) || !isRequestRoomCurrent()) return;

    pushRecent(stickerId);
    const avatar = { text: avatarText, color: avatarColor };
    const clientMessageId = createClientMessageId();
    const optimistic = buildOptimisticStickerMessage(stickerId, clientMessageId, avatar, replyToMessage);
    onOptimisticMessage?.(optimistic);
    try {
      const saved = await sendSticker(stickerId, requestRoomId, username, avatar, replyToMessage?.id, clientMessageId);
      if (!isRequestRoomCurrent()) return;
      onOptimisticMessageSaved?.(clientMessageId, saved);
      onCancelReply();
    } catch (error) {
      if (!isRequestRoomCurrent()) return;
      onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(error, t('failedToSendSticker')));
    }
  }, [avatarColor, avatarText, buildOptimisticStickerMessage, canPost, canUseRetainedRoomAccess, ensureRoomOperationReady, isAIInputLocked, isSending, onCancelReply, onOptimisticMessage, onOptimisticMessageFailed, onOptimisticMessageSaved, postingClosedMessage, pushRecent, replyToMessage, roomId, showTransientError, t, username]);

  const clearEditorImmediately = useCallback((options: { blur?: boolean } = {}) => {
    if (editorRef.current) {
      editorRef.current.innerHTML = '';
      if (options.blur) {
        editorRef.current.blur();
      }
    }

    setContentItems(emptyMessageContent());
    imageCountRef.current = 0;
    setCurrentInputText('');
    dismissError();
  }, [dismissError]);

  // Inline sticker hint: when the editor holds just a short keyword (1-2 CJK
  // chars), surface matching stickers above the input for one-tap sending.
  const stickerQuery = useMemo(() => inlineStickerQuery(currentInputText), [currentInputText]);
  const inlineStickerSuggestions = useStickerSearch(stickerQuery, 8);

  const handleInlineStickerSelect = useCallback((stickerId: string) => {
    clearEditorImmediately();
    void handleSelectSticker(stickerId);
  }, [clearEditorImmediately, handleSelectSticker]);

  // 将编辑器内容解析为ContentItem数组
  const parseEditorContent = useCallback((): MessageContentItem[] => {
    const editor = editorRef.current;
    if (!editor) return emptyMessageContent();
    const text = editor.innerText || '';
    const newItems: MessageContentItem[] = text.trim()
      ? [{ type: 'text', content: text }]
      : emptyMessageContent();

    // 更新内容项状态
    setContentItems(newItems);
    return newItems;
  }, []);

  // Validation and other transient notices clear themselves. Network/send
  // failures remain until the user dismisses or retries them.
  useEffect(() => {
    if (errorMessage && !isErrorPersistent) {
      const timer = setTimeout(() => {
        dismissError();
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [dismissError, errorMessage, isErrorPersistent]);

  // Attachment drafts are the source of truth for send-button state and the
  // image limit. This also gives images, videos and files the same explicit
  // confirmation step.
  useEffect(() => {
    const nextImageCount = attachmentDrafts.filter(draft => draft.kind === 'image').length;
    imageCountRef.current = nextImageCount;
  }, [attachmentDrafts]);

  // Detach the previous room observer before restoring the next room draft.
  React.useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    const syncEditorState = () => {
      const text = editor.innerText ?? editor.textContent ?? '';
      setCurrentInputText(text);
      saveDraft(text);
      parseEditorContent();
    };

    // 使用MutationObserver监听DOM变化，更准确地捕获图片添加/删除
    const observer = new MutationObserver(syncEditorState);

    observer.observe(editor, {
      childList: true,
      subtree: true,
      characterData: true
    });

    editor.addEventListener('input', syncEditorState);
    syncEditorState();

    return () => {
      observer.disconnect();
      editor.removeEventListener('input', syncEditorState);
    };
  }, [parseEditorContent, saveDraft]);

  const uploadAIImageMessages = async (
    avatar: { text: string; color: string },
  ): Promise<string[]> => {
    const imageDrafts = attachmentDraftsRef.current.filter(draft => draft.kind === 'image');
    if (imageDrafts.length !== imageCountRef.current) {
      throw new Error('One or more attached images are unavailable');
    }
    const savedMessages = await startMediaUploadBatch(imageDrafts, avatar, replyToMessage);
    return savedMessages.map(message => message.id);
  };

  // 发送AI消息的新方法
  const hasUnresolvedMotion = attachmentDrafts.some(draft => draft.motionStatus);
  const handleAskAI = async (requestedAction?: MessageInputAIAction) => {
    if (hasUnresolvedMotion) return;
    if (!canUseRetainedRoomAccess) return;
    if (!(await ensureRoomOperationReady())) return;
    const latestContentItems = parseEditorContent();
    const prompt = buildAIPrompt(latestContentItems);
    const hasInputContent = hasMessageContent(latestContentItems);
    const agentAction: MessageInputAIAction = isCodeAgentRoom
      ? (requestedAction || (isAgentRunning ? (hasInputContent ? 'queue' : 'stop') : 'run'))
      : 'run';

    if (!canPost && agentAction !== 'stop') {
      showTransientError(postingClosedMessage);
      return;
    }

    if (isSending || isAIInputLocked) return;

    const requestRoomId = roomId;
    const requestRoomGeneration = attachmentRoomGenerationRef.current;
    const isRequestRoomCurrent = () => (
      componentMountedRef.current
      && attachmentRoomIdRef.current === requestRoomId
      && attachmentRoomGenerationRef.current === requestRoomGeneration
    );
    if (!isRequestRoomCurrent()) return;
    let optimisticClientMessageId: string | null = null;
    setIsAiProcessing(true);
    try {
      // 创建头像信息对象
      const avatar = { text: avatarText, color: avatarColor };

      if (agentAction === 'stop') {
        setIsInterruptingCodeAgent(true);
        try {
          await interruptCodeAgentTurn(requestRoomId);
        } catch (error) {
          if (isRequestRoomCurrent()) {
            setIsInterruptingCodeAgent(false);
          }
          throw error;
        }
        return;
      }
      const basePromptForSend = isCodeAgentRoom
        ? appendReviewCommentsToPrompt(prompt, reviewComments)
        : prompt;
      const aiRequestSettings = selectRoomAIRequestSettings({
        systemPrompt: selectedRole.systemPrompt,
        roleName: selectedRole.name,
        model: selectedAIModel || defaultAIModel,
        maxContextMessages: aiContextMessageLimit,
      }, isCodeAgentRoom ? 'codeAgent' : 'chat');
      const codeAgentRunSettings = isCodeAgentRoom && isCodexCodeAgentBackend(codeAgentBackend)
        ? {
            codexModel: codexRunSettings.model,
            codexReasoningEffort: codexRunSettings.reasoningEffort,
            codexPermissionMode: selectedCodexPermissionMode,
            codexServiceTier: codexRunSettings.serviceTier,
          }
        : {};
      const imageMessageIds = imageCountRef.current > 0
        ? await uploadAIImageMessages(avatar)
        : [];
      const promptForSend = basePromptForSend || (imageMessageIds.length > 0 ? t('codeAgentInspectAttachedImages') : '');

      if (agentAction === 'queue') {
        if (!promptForSend) {
          return;
        }
        const clientMessageId = createClientMessageId();
        optimisticClientMessageId = clientMessageId;
        const optimisticMessage = buildOptimisticTextMessage(promptForSend, clientMessageId, avatar, replyToMessage, 'ask-ai');
        if (imageMessageIds.length > 0) optimisticMessage.codeAgentImageMessageIds = imageMessageIds;
        const queuedAt = new Date().toISOString();
        optimisticMessage.codeAgentQueuedInput = {
          state: 'queued',
          queuedAt,
          updatedAt: queuedAt,
        };
        onOptimisticMessage?.(optimisticMessage);
        const completeDraftSend = beginDraftSend();
        clearEditorImmediately({ blur: true });
        const savedMessage = await queueCodeAgentInput({
          roomId: requestRoomId,
          content: promptForSend,
          username,
          avatar,
          replyToMessageId: replyToMessage?.id,
          clientMessageId,
          ...(imageMessageIds.length > 0 ? { imageMessageIds } : {}),
          ...aiRequestSettings,
          ...codeAgentRunSettings,
          codeAgentMode,
        });
        completeDraftSend();
        if (!isRequestRoomCurrent()) return;
        onOptimisticMessageSaved?.(clientMessageId, savedMessage);
        if (reviewComments.length > 0) {
          onClearReviewComments?.();
        }
        onCancelReply();
        return;
      }

      if (!promptForSend) {
        await requestAIResponse({
          roomId: requestRoomId,
          ...aiRequestSettings,
          ...codeAgentRunSettings,
        });
        return;
      }

      const clientMessageId = createClientMessageId();
      optimisticClientMessageId = clientMessageId;
      const optimisticMessage = buildOptimisticTextMessage(promptForSend, clientMessageId, avatar, replyToMessage, 'ask-ai');
      if (imageMessageIds.length > 0) optimisticMessage.codeAgentImageMessageIds = imageMessageIds;
      onOptimisticMessage?.(optimisticMessage);
      const completeDraftSend = beginDraftSend();
      clearEditorImmediately({ blur: true });

      const { userMessage, aiError } = await sendMessageAndAskAI({
        roomId: requestRoomId,
        content: promptForSend,
        username,
        avatar,
        replyToMessageId: replyToMessage?.id,
        clientMessageId,
        ...(imageMessageIds.length > 0 ? { imageMessageIds } : {}),
        ...aiRequestSettings,
        ...codeAgentRunSettings,
      });

      completeDraftSend();
      if (!isRequestRoomCurrent()) return;
      onOptimisticMessageSaved?.(clientMessageId, userMessage);
      if (isCodeAgentRoom && reviewComments.length > 0) {
        onClearReviewComments?.();
      }
      if (aiError) {
        showPersistentError(aiError);
      }
      onCancelReply();
      console.log('Sent AI request (without prompt) with model:', selectedAIModel || defaultAIModel);

    } catch (error) {
      if (!isRequestRoomCurrent()) return;
      console.error('Error sending AI request:', error);
      let announcedByOptimisticMessage = false;
      if (optimisticClientMessageId) {
        onOptimisticMessageFailed?.(optimisticClientMessageId, getErrorMessage(error, t('errorSendingAiRequest')));
        announcedByOptimisticMessage = Boolean(onOptimisticMessageFailed);
      }
      showPersistentError(t('errorSendingAiRequest'), { announce: !announcedByOptimisticMessage });
    } finally {
      if (isRequestRoomCurrent()) {
        setIsAiProcessing(false);
      }
    }
  };

  // Handle regular message submission
  const handleSubmit = async () => {
    if (!canUseRetainedRoomAccess) return;
    if (!componentMountedRef.current) return;
    if (attachmentRoomIdRef.current !== roomId) return;
    if (!canPost) {
      showTransientError(postingClosedMessage);
      return;
    }

    let latestContentItems = parseEditorContent();
    let currentAttachmentDrafts = attachmentDraftsRef.current;
    if ((!hasMessageContent(latestContentItems) && currentAttachmentDrafts.length === 0) || isSending || isAIInputLocked) return;
    if (!(await ensureRoomOperationReady())) return;
    if (!componentMountedRef.current || attachmentRoomIdRef.current !== roomId) return;

    // The editor stays usable while a transient reconnect is in progress.
    // Re-read the draft after recovery so text or attachments added during
    // that wait are included instead of being cleared without being sent.
    latestContentItems = parseEditorContent();
    currentAttachmentDrafts = attachmentDraftsRef.current;
    if (currentAttachmentDrafts.some(draft => draft.motionStatus)) return;
    if (!hasMessageContent(latestContentItems) && currentAttachmentDrafts.length === 0) return;

    const avatar = { text: avatarText, color: avatarColor };
    const submitRoomId = roomId;
    const submitRoomGeneration = attachmentRoomGenerationRef.current;
    const isSubmitRoomCurrent = () => (
      componentMountedRef.current
      && attachmentRoomIdRef.current === submitRoomId
      && attachmentRoomGenerationRef.current === submitRoomGeneration
    );
    if (!isSubmitRoomCurrent()) return;
    const outgoingItems = buildOutgoingMessageItems(latestContentItems);
    const singleTextItem =
      outgoingItems.length === 1 && outgoingItems[0].type === 'text'
        ? outgoingItems[0]
        : null;

    if (singleTextItem && currentAttachmentDrafts.length === 0) {
      const textSendRoomId = roomId;
      const textSendRoomGeneration = attachmentRoomGenerationRef.current;
      const isTextSendRoomCurrent = () => (
        componentMountedRef.current
        && attachmentRoomIdRef.current === textSendRoomId
        && attachmentRoomGenerationRef.current === textSendRoomGeneration
      );
      if (!isTextSendRoomCurrent()) return;
      const clientMessageId = createClientMessageId();
      const optimisticMessage = buildOptimisticTextMessage(singleTextItem.content, clientMessageId, avatar, replyToMessage);

      onOptimisticMessage?.(optimisticMessage);
      const completeDraftSend = beginDraftSend();
      clearEditorImmediately();
      onCancelReply();

      sendMessage(singleTextItem.content, textSendRoomId, 'text', username, avatar, replyToMessage?.id, clientMessageId)
        .then((savedMessage) => {
          completeDraftSend();
          if (!isTextSendRoomCurrent()) return undefined;
          onOptimisticMessageSaved?.(clientMessageId, savedMessage);
          return undefined;
        })
        .catch((error) => {
          if (!isTextSendRoomCurrent()) return;
          console.error('Error sending message:', error);
          onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(error, t('errorSendingMessage')));
          showPersistentError(t('errorSendingMessage'), { announce: !onOptimisticMessageFailed });
        });

      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
      }
      focusTimerRef.current = setTimeout(() => {
        if (isTextSendRoomCurrent()) {
          editorRef.current?.focus();
        }
        focusTimerRef.current = null;
      }, 0);
      return;
    }

    if (currentAttachmentDrafts.length > 0) {
      const textItem = outgoingItems.find(item => item.type === 'text');
      const sendStartedAt = Date.now();
      const clientBatchId = textItem ? createClientMessageId() : undefined;
      const mediaPromise = startMediaUploadBatch(
        currentAttachmentDrafts,
        avatar,
        textItem ? null : replyToMessage,
        sendStartedAt,
        clientBatchId,
      );
      let textSendPromise: Promise<void> | undefined;

      if (textItem?.type === 'text') {
        const completeDraftSend = beginDraftSend();
        const clientMessageId = createClientMessageId();
        const optimisticMessage = buildOptimisticTextMessage(textItem.content, clientMessageId, avatar, replyToMessage);
        optimisticMessage.timestamp = new Date(sendStartedAt + currentAttachmentDrafts.length).toISOString();
        optimisticMessage.clientBatchId = clientBatchId;
        optimisticMessage.clientBatchIndex = currentAttachmentDrafts.length;
        onOptimisticMessage?.(optimisticMessage);
        textSendPromise = sendMessage(
          textItem.content,
          submitRoomId,
          'text',
          username,
          avatar,
          replyToMessage?.id,
          clientMessageId,
          clientBatchId ? { id: clientBatchId, index: currentAttachmentDrafts.length } : undefined,
        )
          .then(savedMessage => {
            completeDraftSend();
            if (isSubmitRoomCurrent()) {
              onOptimisticMessageSaved?.(clientMessageId, savedMessage);
            }
          })
          .catch(error => {
            if (isSubmitRoomCurrent()) {
              onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(error, t('errorSendingMessage')));
            }
            throw error;
          });
      }

      clearEditorImmediately();
      onCancelReply();
      void mediaPromise.catch(error => {
        console.error('Error sending media batch:', error);
        if (isSubmitRoomCurrent()) {
          showPersistentError(getErrorMessage(error, t('errorSendingMessage')), { announce: !onOptimisticMessageFailed });
        }
      });
      if (textSendPromise) {
        void textSendPromise.catch(error => {
          console.error('Error sending text in media batch:', error);
          if (isSubmitRoomCurrent()) {
            showPersistentError(t('errorSendingMessage'), { announce: !onOptimisticMessageFailed });
          }
        });
      }
      focusTimerRef.current = setTimeout(() => {
        if (isSubmitRoomCurrent()) editorRef.current?.focus();
        focusTimerRef.current = null;
      }, 0);
      return;
    }

    // buildOutgoingMessageItems currently collapses editor text to one item;
    // keep this guard for future rich-text item types without reintroducing a
    // blocking attachment send path.
    return;
  };

  const setImageInputError = (error: ImageInputValidationError) => {
    if (error.errorKey === 'maxImagesReached') {
      showTransientError(t(error.errorKey, { max: error.max ?? MAX_MESSAGE_IMAGES }));
      return;
    }

    showTransientError(t(error.errorKey));
  };

  const resetVoiceDraft = useCallback(() => {
    if (recordedVoiceUrlRef.current) {
      URL.revokeObjectURL(recordedVoiceUrlRef.current);
      recordedVoiceUrlRef.current = null;
    }
    setRecordedVoiceBlob(null);
    setRecordedVoiceUrl(null);
    setRecordedVoiceDuration(0);
  }, []);

  const focusEditorAtEnd = useCallback((text: string) => {
    const targetRoomId = attachmentRoomIdRef.current;
    const targetRoomGeneration = attachmentRoomGenerationRef.current;
    if (editorFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(editorFocusFrameRef.current);
    }
    editorFocusFrameRef.current = window.requestAnimationFrame(() => {
      editorFocusFrameRef.current = null;
      if (
        !componentMountedRef.current
        || attachmentRoomIdRef.current !== targetRoomId
        || attachmentRoomGenerationRef.current !== targetRoomGeneration
      ) {
        return;
      }
      const editor = editorRef.current;
      if (!editor) return;

      editor.textContent = text;
      editor.focus();

      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      parseEditorContent();
      setCurrentInputText(editor.innerText || '');
    });
  }, [parseEditorContent]);

  const restoreEditorSnapshot = useCallback(() => {
    focusEditorAtEnd(voiceEditorSnapshotRef.current);
  }, [focusEditorAtEnd]);

  const insertTranscriptIntoEditor = useCallback((text: string) => {
    const transcript = text.trim();
    const snapshot = voiceEditorSnapshotRef.current.trim();
    const nextText = snapshot && transcript
      ? `${snapshot} ${transcript}`
      : snapshot || transcript;

    focusEditorAtEnd(nextText);
  }, [focusEditorAtEnd]);

  const stopVoiceRecording = useCallback((action: VoiceStopAction) => {
    recordingStopActionRef.current = action;
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      return;
    }

    recordingSessionRef.current += 1;
    audioStreamRef.current?.getTracks().forEach(track => track.stop());
    audioStreamRef.current = null;
    transcriberRef.current?.stop().catch(() => { /* ignore */ });
    transcriberRef.current = null;
    setIsRecording(false);
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setLiveTranscript('');
    setVoiceWorkflow('choice');

    if (action === 'insert') {
      setIsVoiceMode(false);
      insertTranscriptIntoEditor(recognizedTextRef.current.trim());
    }
  }, [insertTranscriptIntoEditor]);

  const startVoiceRecording = useCallback(async (intent: VoiceRecordingIntent) => {
    if (!canUseRetainedRoomAccess) return;
    if (!canPost) {
      showTransientError(postingClosedMessage);
      return;
    }

    if (isRecording || isSending) return;

    const sessionId = recordingSessionRef.current + 1;
    recordingSessionRef.current = sessionId;
    resetVoiceDraft();
    recognizedTextRef.current = '';
    audioChunksRef.current = [];
    recordingIntentRef.current = intent;
    recordingStopActionRef.current = intent === 'voice' ? 'preview' : 'insert';
    recordingSecondsRef.current = 0;
    setRecordingSeconds(0);
    setLiveTranscript('');
    dismissError();
    setVoiceWorkflow(intent === 'voice' ? 'recording-voice' : 'recording-transcript');

    try {
      if (typeof MediaRecorder === 'undefined') {
        throw new Error('MediaRecorder unavailable');
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recordingSessionRef.current !== sessionId) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }

      audioStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      recordingMimeTypeRef.current = mimeType;

      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        const action = recordingStopActionRef.current;
        const stoppedIntent = recordingIntentRef.current;
        const stoppedDuration = Math.max(1, recordingSecondsRef.current);

        const transcriber = recordingSessionRef.current === sessionId ? transcriberRef.current : null;
        if (transcriberRef.current === transcriber) {
          transcriberRef.current = null;
        }
        if (transcriber) {
          try { await transcriber.stop(); } catch { /* ignore */ }
          const finalText = transcriber.getText().trim();
          if (finalText) recognizedTextRef.current = finalText;
        }

        stream.getTracks().forEach(track => track.stop());
        if (!componentMountedRef.current || recordingSessionRef.current !== sessionId) {
          return;
        }
        if (audioStreamRef.current === stream) {
          audioStreamRef.current = null;
        }
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }
        setIsRecording(false);
        setRecordingSeconds(0);
        recordingSecondsRef.current = 0;

        if (action === 'cancel') {
          setLiveTranscript('');
          setVoiceWorkflow('choice');
          return;
        }

        if (stoppedIntent === 'transcript') {
          const text = recognizedTextRef.current.trim();
          setLiveTranscript('');
          setVoiceWorkflow('choice');
          setIsVoiceMode(false);
          insertTranscriptIntoEditor(text);
          return;
        }

        const blob = new Blob(audioChunksRef.current, { type: recordingMimeTypeRef.current });
        if (blob.size < 1000) {
          showTransientError(t('voiceRecordingTooShort'));
          setVoiceWorkflow('choice');
          return;
        }

        const previewUrl = URL.createObjectURL(blob);
        recordedVoiceUrlRef.current = previewUrl;
        setRecordedVoiceBlob(blob);
        setRecordedVoiceUrl(previewUrl);
        setRecordedVoiceDuration(stoppedDuration);
        setVoiceWorkflow('voice-preview');
      };

      recorder.start();
      setIsRecording(true);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds(prev => {
          const next = prev + 1;
          recordingSecondsRef.current = next;
          if (next >= MAX_RECORDING_SECONDS) {
            stopVoiceRecording(intent === 'voice' ? 'preview' : 'insert');
          }
          return next;
        });
      }, 1000);

      if (intent === 'transcript') {
        startStreamingTranscription(stream, (text) => {
          recognizedTextRef.current = text;
          setLiveTranscript(text);
        }).then((transcriber) => {
          if (audioStreamRef.current === stream) {
            transcriberRef.current = transcriber;
          } else {
            transcriber.stop().catch(() => { /* ignore */ });
          }
        }).catch((error) => {
          if (
            recordingSessionRef.current !== sessionId ||
            recordingIntentRef.current !== 'transcript' ||
            recordingStopActionRef.current === 'cancel'
          ) {
            return;
          }
          console.warn('Voice transcription unavailable', error);
          showPersistentError(t(getTranscriptionErrorKey(error)));
          stopVoiceRecording('cancel');
        });
      }
    } catch {
      if (recordingSessionRef.current !== sessionId) {
        return;
      }
      audioStreamRef.current?.getTracks().forEach(track => track.stop());
      audioStreamRef.current = null;
      setIsRecording(false);
      setRecordingSeconds(0);
      recordingSecondsRef.current = 0;
      setVoiceWorkflow('choice');
      showTransientError(t('errorMicPermission'));
    }
  }, [canPost, canUseRetainedRoomAccess, dismissError, insertTranscriptIntoEditor, isRecording, isSending, postingClosedMessage, resetVoiceDraft, showPersistentError, showTransientError, stopVoiceRecording, t]);

  const handleStopVoiceRecording = useCallback(() => {
    stopVoiceRecording(recordingIntentRef.current === 'voice' ? 'preview' : 'insert');
  }, [stopVoiceRecording]);

  const handleCancelVoiceRecording = useCallback(() => {
    stopVoiceRecording('cancel');
  }, [stopVoiceRecording]);

  const handleDiscardVoiceDraft = useCallback(() => {
    resetVoiceDraft();
    setVoiceWorkflow('choice');
    setIsVoiceMode(false);
    restoreEditorSnapshot();
  }, [resetVoiceDraft, restoreEditorSnapshot]);

  const handleSendVoiceDraft = useCallback(async () => {
    if (!canUseRetainedRoomAccess) return;
    if (!canPost) {
      showTransientError(postingClosedMessage);
      return;
    }

    if (!recordedVoiceBlob || isSending) return;

    const requestRoomId = roomId;
    const requestRoomGeneration = attachmentRoomGenerationRef.current;
    const isRequestRoomCurrent = () => (
      componentMountedRef.current
      && attachmentRoomIdRef.current === requestRoomId
      && attachmentRoomGenerationRef.current === requestRoomGeneration
    );
    if (!isRequestRoomCurrent()) return;
    if (!(await ensureRoomOperationReady()) || !isRequestRoomCurrent()) return;

    const controller = new AbortController();
    voiceUploadAbortControllerRef.current?.abort();
    voiceUploadAbortControllerRef.current = controller;
    setIsSending(true);
    try {
      const avatar = { text: avatarText, color: avatarColor };
      await uploadMediaMessage({
        file: recordedVoiceBlob,
        roomId: requestRoomId,
        kind: 'audio',
        mimeType: recordedVoiceBlob.type || recordingMimeTypeRef.current || 'audio/webm',
        username,
        avatar,
        replyToMessageId: replyToMessage?.id,
        durationMs: Math.round(recordedVoiceDuration * 1000),
        signal: controller.signal,
      });
      if (!isRequestRoomCurrent() || controller.signal.aborted) return;
      resetVoiceDraft();
      setVoiceWorkflow('choice');
      setIsVoiceMode(false);
      onCancelReply();
      restoreEditorSnapshot();
    } catch {
      if (!isRequestRoomCurrent() || controller.signal.aborted) return;
      showPersistentError(t('errorSendingMessage'));
    } finally {
      if (voiceUploadAbortControllerRef.current === controller) {
        voiceUploadAbortControllerRef.current = null;
      }
      if (isRequestRoomCurrent()) {
        setIsSending(false);
      }
    }
  }, [avatarColor, avatarText, canPost, canUseRetainedRoomAccess, ensureRoomOperationReady, isSending, onCancelReply, postingClosedMessage, recordedVoiceBlob, recordedVoiceDuration, replyToMessage?.id, resetVoiceDraft, restoreEditorSnapshot, roomId, showPersistentError, showTransientError, t, username]);

  // Release the mic stream / transcription session if unmounted mid-recording.
  useEffect(() => {
    componentMountedRef.current = true;
    return () => {
      componentMountedRef.current = false;
      recordingSessionRef.current += 1;
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch { /* recorder may already be stopping */ }
        }
      }
      transcriberRef.current?.stop().catch(() => { /* ignore */ });
      audioStreamRef.current?.getTracks().forEach(track => track.stop());
      if (recordedVoiceUrlRef.current) {
        URL.revokeObjectURL(recordedVoiceUrlRef.current);
      }
      voiceUploadAbortControllerRef.current?.abort();
      if (editorFocusFrameRef.current !== null) {
        window.cancelAnimationFrame(editorFocusFrameRef.current);
        editorFocusFrameRef.current = null;
      }
      attachmentDraftsRef.current.forEach(draft => {
        if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
      });
    };
  }, []);

  const handleToggleVoiceMode = useCallback(() => {
    if (isRecording) {
      stopVoiceRecording('cancel');
      return;
    }

    setIsVoiceMode((wasVoice) => {
      if (wasVoice) {
        recordingSessionRef.current += 1;
        resetVoiceDraft();
        setVoiceWorkflow('choice');
        restoreEditorSnapshot();
        return false;
      }

      voiceEditorSnapshotRef.current = currentInputText;
      setVoiceWorkflow('choice');
      return true;
    });
  }, [currentInputText, isRecording, resetVoiceDraft, restoreEditorSnapshot, stopVoiceRecording]);

  const toggleLivePhoto = (draft: AttachmentDraft) => {
    if (!draft.livePhoto) return;
    const { original, still } = draft.livePhoto;
    const file = draft.file === original ? still : original;
    if (file === still && file.size > MAX_IMAGE_FILE_BYTES) {
      setImageInputError({ errorKey: 'imageTooLarge' });
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
    setAttachmentDrafts(current => current.map(item => item.id === draft.id
      ? { ...item, file, filename: file.name, mimeType: file.type, previewUrl }
      : item));
  };

  const enqueueAttachmentDraft = (file: File, kind: AttachmentDraft['kind'], livePhoto?: AttachmentDraft['livePhoto']) => {
    const id = createClientMessageId();
    const checkMotion = kind === 'image' && /\.(jpe?g|heic|heif)$/i.test(file.name);
    if (checkMotion) {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (!componentMountedRef.current) return;
        const missing = reader.result instanceof ArrayBuffer && hasLivePhotoIndex(reader.result);
        setAttachmentDrafts(current => current.map(draft => draft.id === id
          ? { ...draft, motionStatus: missing ? 'missing' : undefined } : draft));
      };
      reader.readAsArrayBuffer(file.slice(0, 256 * 1024));
    }
    const previewUrl = kind === 'image' ? URL.createObjectURL(file) : undefined;
    const mimeType = kind === 'video'
      ? getVideoMimeType(file) || 'video/mp4'
      : file.type || (kind === 'image' ? 'image/webp' : 'application/octet-stream');
    setAttachmentDrafts(current => [
      ...current,
      {
        id,
        livePhoto,
        motionStatus: checkMotion ? 'checking' : undefined,
        file,
        kind,
        mimeType,
        filename: file.name || t(kind === 'image' ? 'sharedImage' : kind === 'video' ? 'videoMessage' : 'fileAttachment'),
        previewUrl,
      },
    ]);
  };

  const handleArbitraryFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUseRetainedRoomAccess || !canPost) {
      showTransientError(postingClosedMessage);
      if (arbitraryFileInputRef.current) {
        arbitraryFileInputRef.current.value = '';
      }
      return;
    }

    const files = e.target.files;
    if (files) {
      Array.from(files).forEach(file => {
        if (file.size > MAX_FILE_UPLOAD_BYTES) {
          showTransientError(t('fileTooLarge'));
          return;
        }
        enqueueAttachmentDraft(file, 'file');
      });
    }

    if (arbitraryFileInputRef.current) {
      arbitraryFileInputRef.current.value = '';
    }
  };

  const addLivePhoto = async (files: File[], existing?: AttachmentDraft) => {
    if (!canUseRetainedRoomAccess || !canPost || !files.length) return;
    const generation = attachmentRoomGenerationRef.current;
    const currentRoom = () => componentMountedRef.current && attachmentRoomGenerationRef.current === generation;
    if (files.reduce((total, file) => total + file.size, 0) > MAX_LIVE_PHOTO_BYTES) {
      showTransientError(t('fileTooLarge'));
      return;
    }
    setReadingLivePhoto(true);
    try {
      const { importLivePhoto } = await import('../utils/livePhoto');
      const photo = await importLivePhoto(files);
      if (!currentRoom()) return;
      if (photo.original.size > MAX_LIVE_PHOTO_BYTES) {
        showTransientError(t('fileTooLarge'));
      } else if (existing) {
        const file = photo.original;
        const previewUrl = URL.createObjectURL(file);
        if (existing.previewUrl) URL.revokeObjectURL(existing.previewUrl);
        setAttachmentDrafts(current => current.map(item => item.id === existing.id
          ? { ...item, livePhoto: photo, motionStatus: undefined, file, filename: file.name, mimeType: file.type, previewUrl }
          : item));
      } else if (imageCountRef.current >= MAX_MESSAGE_IMAGES) {
        setImageInputError({ errorKey: 'maxImagesReached', max: MAX_MESSAGE_IMAGES });
      } else {
        imageCountRef.current += 1;
        enqueueAttachmentDraft(photo.original, 'image', photo);
      }
    } catch {
      if (currentRoom()) showTransientError(t('livePhotoReadError'));
    } finally {
      if (currentRoom()) setReadingLivePhoto(false);
    }
  };

  const attachMotion = (draft: AttachmentDraft, video: File) => {
    const extension = getFileExtension(video);
    if (extension !== 'mov' && extension !== 'mp4') {
      showTransientError(t('unsupportedMediaType'));
      return;
    }
    // "Save as Video" assigns a new filename. The user explicitly chose this pairing.
    const name = draft.filename.replace(/\.[^.]+$/, '') + '.' + extension;
    void addLivePhoto([draft.file, new File([video], name, { type: video.type })], draft);
  };

  // 处理媒体上传
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canUseRetainedRoomAccess || !canPost) {
      showTransientError(postingClosedMessage);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      return;
    }

    const files = e.target.files;
    if (!files || files.length === 0) return;

    const selected = Array.from(files);
    e.target.value = '';
    const generation = attachmentRoomGenerationRef.current;
    for (const group of groupMediaSelection(selected)) {
      const file = group[0];
      if (group.length === 2 || getFileExtension(file) === 'livp') {
        await addLivePhoto(group);
        if (!componentMountedRef.current || attachmentRoomGenerationRef.current !== generation) return;
      } else if (isVideoFile(file)) {
        if (file.size > MAX_FILE_UPLOAD_BYTES) {
          showTransientError(t('fileTooLarge'));
        } else {
          enqueueAttachmentDraft(file, 'video');
        }
      } else if (isAllowedImageMediaMimeType(file.type)) {
        processImageFile(file);
      } else {
        showTransientError(t('unsupportedMediaType'));
      }
    }
  };

  // 处理图片文件 - 优化性能
  const processImageFile = (file: File) => {
    const validation = validateImageFile(file, imageCountRef.current);
    if (!validation.ok) {
      setImageInputError(validation.error);
      return;
    }

    if (imageCountRef.current < MAX_MESSAGE_IMAGES) {
      imageCountRef.current += 1;
      enqueueAttachmentDraft(file, 'image');

      // 重置文件输入
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // 处理粘贴事件 - 防止快速粘贴和同步更新计数
  const handlePaste = (e: React.ClipboardEvent) => {
    // 限制粘贴频率
    const now = Date.now();
    if (shouldThrottlePaste(now, lastPasteTime.current, pasteCountRef.current)) {
      e.preventDefault();
      return;
    }
    lastPasteTime.current = now;

    // 更新粘贴计数
    pasteCountRef.current += 1;

    // 设置自动重置粘贴计数的定时器（如果2秒内没有新的粘贴，重置计数）
    if (pasteResetTimerRef.current) {
      clearTimeout(pasteResetTimerRef.current);
    }
    pasteResetTimerRef.current = setTimeout(() => {
      if (shouldResetPasteCount(Date.now(), lastPasteTime.current)) {
        pasteCountRef.current = 0;
      }
    }, PASTE_RESET_IDLE_MS);

    const clipboardItems = Array.from(e.clipboardData.items);

    // 检查是否达到图片数量上限 - 使用ref实时获取
    if (imageCountRef.current >= MAX_MESSAGE_IMAGES) {
      // 如果有图片类型内容，显示提示
      if (hasClipboardImageItem(clipboardItems)) {
        e.preventDefault();
        setImageInputError({ errorKey: 'maxImagesReached', max: MAX_MESSAGE_IMAGES });
        return;
      }

      // 只允许粘贴文本
      const text = e.clipboardData.getData('text/plain');
      if (text) {
        document.execCommand('insertText', false, text);
        e.preventDefault();
      }
      return;
    }

    const imageFile = getFirstClipboardImageFile(clipboardItems);
    const hasProcessedImage = Boolean(imageFile);
    if (imageFile) {
      e.preventDefault();
      processImageFile(imageFile);
    }

    // 如果没有处理图片，则使用默认行为处理文本
    if (!hasProcessedImage) {
      // 获取纯文本
      const text = e.clipboardData.getData('text/plain');
      if (text) {
        // 使用execCommand插入文本，保持简单
        document.execCommand('insertText', false, text);
        e.preventDefault();
      }
    }
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = () => {
    isComposingRef.current = false;
    lastCompositionEndAtRef.current = Date.now();
    parseEditorContent();
  };

  // 处理回车事件
  const handleKeyDown = (e: React.KeyboardEvent) => {
    const isEnterKey = e.key === 'Enter' || e.code === 'NumpadEnter';
    if (isEnterKey) {
      const compositionSnapshot = getKeyboardCompositionSnapshot(
        e,
        isComposingRef.current,
        lastCompositionEndAtRef.current
      );
      const isAIShortcut = !e.shiftKey && (isMacOS ? e.metaKey : e.ctrlKey);

      if (isAIShortcut) {
        if (
          compositionSnapshot.isComposing ||
          compositionSnapshot.nativeIsComposing ||
          compositionSnapshot.keyCode === 229
        ) {
          return;
        }

        e.preventDefault();
        handleAskAI();
        return;
      }

      if (isConfirmingIMEComposition(compositionSnapshot)) {
        return;
      }

      if (e.altKey || e.metaKey || e.ctrlKey) {
        return;
      }

      // Shift+Enter: 默认行为（换行）
      if (e.shiftKey) {
        return; // 允许默认的换行行为
      }
      // 单独Enter: 发送消息
      else {
        e.preventDefault();
        handleSubmit();
      }
    }
  };

  // 在组件卸载或输入框失去焦点时重置粘贴计数
  useEffect(() => {
    const resetPasteCount = () => {
      pasteCountRef.current = 0;
    };

    // 监听窗口焦点变化，重置粘贴计数
    window.addEventListener('blur', resetPasteCount);

    return () => {
      window.removeEventListener('blur', resetPasteCount);
      if (pasteResetTimerRef.current) {
        clearTimeout(pasteResetTimerRef.current);
      }
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
      }
    };
  }, [parseEditorContent]);

  const replySenderName = (replyToMessage?.messageType === 'ai'
    ? getCodeAgentAssistantDisplayName(replyToMessage.username)
    : replyToMessage?.username)
    || (replyToMessage?.messageType === 'ai' ? t('aiAssistantName') : t('participant'));
  const replyPreview = replyToMessage?.messageType === 'media'
    ? (replyToMessage.mediaAsset?.kind === 'audio'
      ? t('voiceMessage')
      : replyToMessage.mediaAsset?.kind === 'video'
        ? t('videoMessage')
        : replyToMessage.mediaAsset?.kind === 'file'
          ? t('fileAttachment')
          : t('sharedImage'))
    : replyToMessage?.content.replace(/\s+/g, ' ').trim().slice(0, 120);
  return (
    <div className="relative w-full">
      {/* 错误消息显示 */}
      {errorMessage && (
        <div className="absolute bottom-full left-0 right-0 z-40 mb-2 flex justify-center px-2">
          <Card
            role={shouldAnnounceError ? 'alert' : undefined}
            aria-live={shouldAnnounceError ? 'assertive' : 'off'}
            aria-atomic="true"
            className="flex max-w-full flex-row items-center gap-2 bg-danger-100 px-3 py-1.5 text-xs text-danger shadow-[0_0_0_1px_rgba(181,51,51,0.18)]"
          >
            <Icon icon="lucide:alert-circle" className="flex-shrink-0 text-xs" />
            <span className="min-w-0 break-words">{errorMessage}</span>
            <button
              type="button"
              aria-label={t('dismissError')}
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-danger transition-colors hover:bg-danger-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger sm:h-7 sm:w-7"
              onClick={dismissError}
            >
              <Icon icon="lucide:x" className="h-3.5 w-3.5" />
            </button>
          </Card>
        </div>
      )}

      {/* 表情候选:悬浮在输入框上方,不挤压聊天布局 */}
      {!isVoiceMode && !isNonTextInputDisabled && inlineStickerSuggestions.length > 0 && (
        <div
          role="listbox"
          aria-label={t('stickers')}
          className="absolute bottom-full left-0 right-0 z-30 mb-2 flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-[#dedbd0] bg-[#faf9f5] px-2.5 py-2 shadow-lg dark:border-[#30302e] dark:bg-[#2a2a28]"
        >
          {inlineStickerSuggestions.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-label={s.keywords[0] || t('sticker')}
              title={s.keywords[0] || ''}
              onClick={() => handleInlineStickerSelect(s.id)}
              disabled={isNonTextInputDisabled}
              className="flex h-[72px] w-[72px] flex-shrink-0 items-center justify-center rounded-xl p-1.5 transition-colors hover:bg-[#e8e6dc] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c96442] dark:hover:bg-[#30302e] dark:focus-visible:ring-[#d97757]"
            >
              <img src={apiPath(s.url)} alt="" loading="lazy" draggable={false} className="max-h-full max-w-full object-contain" />
            </button>
          ))}
        </div>
      )}

      <div className="w-full">
        <div className="flex flex-wrap items-center gap-1.5 overflow-hidden rounded-[1.45rem] border border-[#dedbd0] bg-[#faf9f5] px-1.5 py-1 shadow-[0_0_0_1px_rgba(194,192,182,0.35)] dark:border-[#30302e] dark:bg-[#2a2a28] sm:block sm:rounded-[1.65rem] sm:px-0 sm:py-0">
          {!canPost && (
            <Popover placement="top-start" showArrow>
              <PopoverTrigger>
                <button
                  type="button"
                  className="mx-1 flex basis-full items-center gap-1.5 rounded-full bg-[#e8e6dc] px-2.5 py-1 text-xs font-semibold text-[#5e5d59] outline-none transition-colors hover:bg-[#dedbd0] focus-visible:ring-2 focus-visible:ring-[#c96442] dark:bg-[#30302e] dark:text-[#d7d5cd] dark:hover:bg-[#3a3a37] sm:mx-3 sm:mt-2 sm:inline-flex"
                >
                  <Icon icon="lucide:clock-3" className="h-3.5 w-3.5 text-[#c96442]" />
                  <span>{postingClosedMessage}</span>
                  <Icon icon="lucide:chevron-up" className="h-3 w-3 opacity-70" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="max-w-[min(20rem,calc(100vw-2rem))] border border-[#dedbd0] bg-[#faf9f5] text-[#141413] dark:border-[#30302e] dark:bg-[#1d1d1b] dark:text-[#faf9f5]">
                <PostingScheduleDetails postingSchedule={postingSchedule} />
              </PopoverContent>
            </Popover>
          )}

          {readingLivePhoto && <span role="status" className="basis-full px-3 py-1 text-xs">{t('readingLivePhoto')}</span>}
          {attachmentDrafts.length > 0 && (
            <div
              role="list"
              aria-label={t('attachmentDrafts')}
              className="flex basis-full gap-1.5 overflow-x-auto px-1 py-1 sm:mx-3 sm:mt-2 sm:px-0"
            >
              {attachmentDrafts.map(draft => draft.livePhoto ? (
                <LivePhotoDraft
                  key={draft.id}
                  draft={draft}
                  disabled={isNonTextInputDisabled}
                  onToggle={() => toggleLivePhoto(draft)}
                  onRemove={() => removeAttachmentDraft(draft.id)}
                />
              ) : draft.motionStatus === 'missing' ? (
                <div key={draft.id} role="listitem" data-testid="attachment-draft"
                  className="flex w-[min(19rem,82vw)] shrink-0 items-center gap-2 rounded-xl border border-default-200 bg-default-100 p-2">
                  <img src={draft.previewUrl} alt={draft.filename} className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs leading-4 text-default-700">{t('livePhotoStillOnly')}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <button type="button" disabled={isNonTextInputDisabled}
                        className="min-h-10 rounded-lg px-2 text-xs font-semibold hover:bg-default-200"
                        onClick={() => setAttachmentDrafts(current => current.map(item =>
                          item.id === draft.id ? { ...item, motionStatus: undefined } : item))}>
                        {t('stillPhoto')}
                      </button>
                      <label className="relative inline-flex min-h-10 cursor-pointer items-center rounded-lg bg-default-200 px-2 text-xs font-semibold focus-within:ring-2 focus-within:ring-secondary">
                        {t('attachLiveVideo')}
                        <input type="file" accept="video/quicktime,video/mp4,.mov,.mp4"
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                          disabled={isNonTextInputDisabled}
                          onChange={event => {
                            const video = event.target.files?.[0];
                            event.target.value = '';
                            if (video) attachMotion(draft, video);
                          }}
                        />
                      </label>
                    </div>
                  </div>
                  <button type="button" disabled={readingLivePhoto}
                    aria-label={t('removeAttachment', { name: draft.filename })}
                    className="grid h-9 w-9 shrink-0 place-items-center self-start rounded-full hover:bg-default-200"
                    onClick={() => removeAttachmentDraft(draft.id)}>
                    <Icon icon="lucide:x" className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div
                  key={draft.id}
                  role="listitem"
                  data-testid="attachment-draft"
                  className="flex min-w-[10rem] max-w-[13rem] items-center gap-2 rounded-xl border border-[#dedbd0] bg-[#f0eee6] px-2 py-1.5 text-[#141413] dark:border-[#3d3d3a] dark:bg-[#242421] dark:text-[#faf9f5]"
                >
                  {draft.previewUrl ? (
                    <img src={draft.previewUrl} alt="" decoding="async" className="h-8 w-8 flex-shrink-0 rounded-md object-cover" />
                  ) : (
                    <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-[#e8e6dc] text-[#5e5d59] dark:bg-[#30302e] dark:text-[#b0aea5]">
                      <Icon icon={draft.kind === 'video' ? 'lucide:video' : 'lucide:file'} className="h-4 w-4" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium" title={draft.filename}>{draft.filename}</span>
                    <span className="block text-[10px] leading-4 opacity-75">
                      {formatAttachmentSize(draft.file.size)}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={readingLivePhoto}
                    aria-label={t('removeAttachment', { name: draft.filename })}
                    className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary dark:hover:bg-white/10"
                    onClick={() => removeAttachmentDraft(draft.id)}
                  >
                    <Icon icon="lucide:x" className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {replyToMessage && (
            <div className="mx-0 flex basis-full items-start gap-2 rounded-md border-l-2 border-[#c96442] bg-[#f0eee6] px-2.5 py-2 text-xs text-[#5e5d59] dark:bg-[#242421] dark:text-[#b0aea5] sm:mx-3 sm:mt-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{t('replyingTo', { name: replySenderName })}</div>
                <div className="truncate">{replyPreview}</div>
              </div>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={t('cancelReply')}
                className="h-6 w-6 min-w-6 text-[#5e5d59] dark:text-[#b0aea5]"
                onPress={onCancelReply}
              >
                <Icon icon="lucide:x" className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}

          {isCodeAgentRoom && reviewComments.length > 0 && (
            <CodeAgentPendingReviewComments
              comments={reviewComments}
              onRemove={(commentId) => onRemoveReviewComment?.(commentId)}
              removeLabel={(label) => t('codeAgentRemoveReviewComment', { label })}
              className="mx-0 basis-full px-1 py-1 sm:mx-3 sm:mt-3 sm:px-0 sm:py-0"
            />
          )}

          {isVoiceMode ? (
            <div key="voice-input" className="flex min-h-7 min-w-0 flex-1 px-2 py-0.5 sm:min-h-16 sm:px-4 sm:pb-2 sm:pt-4">
              <div className="w-full min-w-0">
                {voiceWorkflow === 'choice' && (
                  <div className="grid w-full grid-cols-2 gap-2">
                    <Button
                      type="button"
                      className="h-11 rounded-xl bg-[#e8e6dc] px-2 text-sm font-medium text-[#4d4c48] shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] dark:text-[#faf9f5]"
                      onPress={() => startVoiceRecording('voice')}
                      isDisabled={isNonTextInputDisabled}
                    >
                      <Icon icon="lucide:mic" className="mr-1 h-4 w-4" />
                      {t('recordVoice')}
                    </Button>
                    <Button
                      type="button"
                      className="h-11 rounded-xl bg-[#30302e] px-2 text-sm font-medium text-[#faf9f5] shadow-[0_0_0_1px_rgba(48,48,46,0.85)] dark:bg-[#faf9f5] dark:text-[#141413]"
                      onPress={() => startVoiceRecording('transcript')}
                      isDisabled={isNonTextInputDisabled}
                    >
                      <Icon icon="lucide:captions" className="mr-1 h-4 w-4" />
                      {t('voiceToText')}
                    </Button>
                  </div>
                )}

                {(voiceWorkflow === 'recording-voice' || voiceWorkflow === 'recording-transcript') && (
                  <div className="flex w-full min-w-0 flex-col gap-2">
                    <div className="flex min-w-0 items-center gap-2 text-sm text-[#141413] dark:text-[#faf9f5]">
                      <span className="h-2 w-2 flex-shrink-0 rounded-full bg-[#c96442]" />
                      <span className="min-w-0 truncate font-medium">
                        {voiceWorkflow === 'recording-voice' ? t('recordVoice') : t('voiceToText')}
                      </span>
                      <span className="ml-auto flex-shrink-0 tabular-nums text-[#5e5d59] dark:text-[#b0aea5]">
                        {t('recordingSeconds', { seconds: recordingSeconds })}
                      </span>
                    </div>

                    {voiceWorkflow === 'recording-transcript' && (
                      <div className="max-h-20 min-h-10 overflow-y-auto rounded-xl bg-[#e8e6dc] px-3 py-2 text-sm leading-5 text-[#4d4c48] shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] dark:text-[#faf9f5]">
                        {liveTranscript || t('listening')}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        className="h-10 rounded-xl bg-[#30302e] text-sm font-medium text-[#faf9f5] dark:bg-[#faf9f5] dark:text-[#141413]"
                        onPress={handleStopVoiceRecording}
                      >
                        <Icon icon="lucide:square" className="mr-1 h-4 w-4" />
                        {t('stopRecording')}
                      </Button>
                      <Button
                        type="button"
                        className="h-10 rounded-xl bg-[#e8e6dc] text-sm font-medium text-[#b53333] shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] dark:text-[#ffb4a6]"
                        onPress={handleCancelVoiceRecording}
                      >
                        <Icon icon="lucide:x" className="mr-1 h-4 w-4" />
                        {t('cancelRecording')}
                      </Button>
                    </div>
                  </div>
                )}

                {voiceWorkflow === 'voice-preview' && (
                  <div className="flex w-full min-w-0 flex-col gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {recordedVoiceUrl && (
                        <audio
                          controls
                          src={recordedVoiceUrl}
                          className="roomtalk-audio-player block h-9 min-w-[180px] max-w-full flex-1"
                        />
                      )}
                      <span className="flex-shrink-0 text-xs tabular-nums text-[#5e5d59] dark:text-[#b0aea5]">
                        {t('recordingSeconds', { seconds: recordedVoiceDuration })}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        className="h-10 rounded-xl bg-secondary text-sm font-medium text-secondary-foreground shadow-[0_0_0_1px_rgba(201,100,66,0.9)] hover:bg-[#94462f] dark:hover:bg-[#e08a6a]"
                        onPress={handleSendVoiceDraft}
                        isDisabled={isNonTextInputDisabled || !recordedVoiceBlob}
                      >
                        <Icon icon="lucide:send" className="mr-1 h-4 w-4" />
                        {t('send')}
                      </Button>
                      <Button
                        type="button"
                        className="h-10 rounded-xl bg-[#e8e6dc] text-sm font-medium text-[#4d4c48] shadow-[0_0_0_1px_rgba(194,192,182,0.75)] dark:bg-[#30302e] dark:text-[#faf9f5]"
                        onPress={handleDiscardVoiceDraft}
                        isDisabled={isSending}
                      >
                        <Icon icon="lucide:trash-2" className="mr-1 h-4 w-4" />
                        {t('doNotSend')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* ===== Text mode: normal editor ===== */
            <div
              key="text-input"
              className="min-h-8 max-h-28 min-w-0 basis-full overflow-y-auto px-2 py-1 text-base leading-5 text-[#141413] dark:text-[#faf9f5] sm:min-h-16 sm:max-h-36 sm:w-full sm:flex-none sm:px-4 sm:pb-2 sm:pt-4 sm:text-sm"
              contentEditable={canUseRetainedRoomAccess && !isSending && !isAIInputLocked && canPost}
              onInput={parseEditorContent}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              ref={editorRef}
              data-placeholder={isAIInputLocked ? t('aiProcessing') : ''}
              style={{ lineHeight: '1.35', whiteSpace: 'pre-wrap' }}
              role="textbox"
              data-testid="message-editor"
              aria-label={t('messageInput')}
              aria-multiline="true"
              title={`${t('messageInput')} (Enter: ${t('send')}, Shift+Enter: ${t('newLine')}, ${isMacOS ? 'Command+Enter' : 'Ctrl+Enter'}: ${t('askAI')})`}
            ></div>
          )}

          <div
            data-testid="message-input-toolbar"
            className="flex min-h-8 w-full flex-shrink-0 items-center justify-between gap-1 px-0 pb-0 sm:min-h-12 sm:justify-start sm:gap-2 sm:px-3 sm:pb-2"
          >
            {/* 语音/键盘切换按钮 */}
            <Button
              isIconOnly
              size="sm"
              variant="light"
              aria-label={isVoiceMode ? t('keyboardInput') : t('voiceInput')}
              className="h-8 w-8 min-w-8 rounded-full text-[#5e5d59] dark:text-[#b0aea5] sm:h-9 sm:w-9 sm:min-w-9"
              onPress={handleToggleVoiceMode}
              isDisabled={isNonTextInputDisabled || attachmentDrafts.length > 0}
            >
              <Icon icon={isVoiceMode ? 'lucide:keyboard' : 'lucide:mic'} className="h-4 w-4 sm:h-5 sm:w-5" />
            </Button>

            {!isVoiceMode && (
              <>
                {/* 媒体上传按钮 */}
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  aria-label={t('uploadMedia')}
                  className="h-8 w-8 min-w-8 rounded-full text-[#5e5d59] dark:text-[#b0aea5] sm:h-9 sm:w-9 sm:min-w-9"
                  onPress={() => fileInputRef.current?.click()}
                  isDisabled={isNonTextInputDisabled}
                >
                  <Icon icon="lucide:image-plus" className="h-4 w-4 sm:h-5 sm:w-5" />
                </Button>

                {/* 表情包按钮 */}
                <Popover
                  isOpen={isStickerPickerOpen}
                  onOpenChange={setIsStickerPickerOpen}
                  placement="top-start"
                  offset={10}
                >
                  <PopoverTrigger>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      aria-label={t('stickers')}
                      className="h-8 w-8 min-w-8 rounded-full text-[#5e5d59] dark:text-[#b0aea5] sm:h-9 sm:w-9 sm:min-w-9"
                      isDisabled={isNonTextInputDisabled}
                    >
                      <Icon icon="lucide:smile" className="h-4 w-4 sm:h-5 sm:w-5" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="p-0">
                    <StickerPicker onSelect={handleSelectSticker} />
                  </PopoverContent>
                </Popover>

                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  aria-label={t('attachFile')}
                  className="h-8 w-8 min-w-8 rounded-full text-[#5e5d59] dark:text-[#b0aea5] sm:h-9 sm:w-9 sm:min-w-9"
                  onPress={() => arbitraryFileInputRef.current?.click()}
                  isDisabled={isNonTextInputDisabled}
                >
                  <Icon icon="lucide:paperclip" className="h-4 w-4 sm:h-5 sm:w-5" />
                </Button>

                {/* AI设置按钮 */}
                <MessageInputAISettingsButton
                  onOpen={onAISettingsOpen}
                  isDisabled={isSending || isAIInputLocked || isAgentRunning || !canUseRetainedRoomAccess}
                />
              </>
            )}

            {/* 隐藏的文件输入 */}
            <input
              type="file"
              data-testid="image-upload-input"
              ref={fileInputRef}
              className="hidden"
              // WebKit can request a compatible JPEG when only specific image types are listed.
              accept={isIOSDevice() ? 'image/*,video/*,.livp' : MEDIA_PICKER_ACCEPT}
              multiple={true}
              onChange={handleImageUpload}
              disabled={isNonTextInputDisabled}
            />

            <input
              type="file"
              data-testid="file-upload-input"
              ref={arbitraryFileInputRef}
              className="hidden"
              multiple={true}
              onChange={handleArbitraryFileUpload}
              disabled={isNonTextInputDisabled}
            />

            {/* AI角色选择和发送按钮区 (text mode only) */}
            {!isVoiceMode && (
              <MessageInputAIControls
                roles={aiRoles}
                selectedRoleId={selectedRoleId}
                selectedRole={selectedRole}
                aiModels={aiModels}
                selectedAIModel={selectedAIModel}
                defaultAIModel={defaultAIModel}
                isSending={isSending}
                isAiProcessing={isAiProcessing || isInterruptingCodeAgent}
                isAgentRunning={isCodeAgentRoom && isRoomAIProcessing}
                isInputLocked={hasUnresolvedMotion || isAIInputLocked || isRecoveringRoomSessionForOperation || !canUseRetainedRoomAccess}
                canPost={canPost}
                isMacOS={isMacOS}
                currentInputText={currentInputText}
                imageCount={attachmentDrafts.length}
                aiContextMessageLimit={aiContextMessageLimit}
                isSettingsOpen={isAISettingsOpen}
                onSettingsClose={onAISettingsClose}
                onRoleChange={handleRoleChange}
                onModelChange={handleModelChange}
                onAIContextMessageLimitChange={handleAIContextMessageLimitChange}
                onAddRole={handleAddRole}
                onUpdateRole={handleUpdateRole}
                onDeleteRole={handleDeleteRole}
                onAskAI={handleAskAI}
                onSend={handleSubmit}
                isCodeAgentRoom={isCodeAgentRoom}
                codeAgentBackend={codeAgentBackend}
                codeAgentMode={selectedCodeAgentMode}
                codeAgentAvailableModes={normalizedCodeAgentAvailableModes}
                canSwitchCodeAgentMode={canSwitchCodeAgentMode}
                onCodeAgentModeChange={onCodeAgentModeChange}
                codexRunSettings={codexRunSettings}
                onCodexRunSettingsChange={handleCodexRunSettingsChange}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

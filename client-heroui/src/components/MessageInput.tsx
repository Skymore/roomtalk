import { AttachmentTray, type AttachmentDraft } from './AttachmentTray';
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
import { CirclePlus, Image as ImageIcon, Keyboard, Mic, Paperclip, Smile } from 'lucide-react';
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
  ImageInputValidationError,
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
import styles from './MessageInput.module.css';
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
  settingsCostRef?: React.Ref<HTMLDivElement>;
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

const EMPTY_REVIEW_COMMENTS: readonly ReviewCommentContext[] = [];
const MAX_FILE_UPLOAD_BYTES = 50 * 1024 * 1024;
const VIDEO_MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  qt: 'video/quicktime',
  webm: 'video/webm',
};

const getVideoMimeType = (file: File) => {
  const mime = file.type.toLowerCase();
  const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  return mime.startsWith('video/') ? mime : extension && VIDEO_MIME_TYPE_BY_EXTENSION[extension];
};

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
export const MessageInput: React.FC<MessageInputProps> = ({
  settingsCostRef,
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
  reviewComments = EMPTY_REVIEW_COMMENTS,
  onRemoveReviewComment,
  onClearReviewComments,
}) => {
  const { t } = useTranslation();
  const [isSending, setIsSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isErrorPersistent, setIsErrorPersistent] = useState(false);
  const [shouldAnnounceError, setShouldAnnounceError] = useState(true);
  const [attachmentDrafts, setAttachmentDrafts] = useState<AttachmentDraft[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const arbitraryFileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [currentInputText, setCurrentInputText] = useState('');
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
  const replyId = replyToMessage?.id;
  const latestReplyId = useRef(replyId);
  const latestReviewComments = useRef(reviewComments);
  React.useLayoutEffect(() => {
    latestReplyId.current = replyId;
    latestReviewComments.current = reviewComments;
  }, [replyId, reviewComments]);

  const clearSubmittedReply = useCallback(() => {
    // A delayed acknowledgement may arrive after another reply was selected.
    if (replyId && latestReplyId.current === replyId) onCancelReply();
  }, [onCancelReply, replyId]);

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
  // Mount the destination editor in time for its draft restoration layout effect.
  const [voiceModeRoomId, setVoiceModeRoomId] = useState<string | null>(null);
  const isVoiceMode = voiceModeRoomId === roomId;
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
    // The editor stays editable during recovery. Only the first submission
    // should resume, even if the user repeats a keyboard shortcut.
    if (roomSessionRecoveryPromiseRef.current) return false;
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
    const recovery = ensureRoomSessionReady(requestRoomId);
    roomSessionRecoveryPromiseRef.current = recovery;
    setIsRecoveringRoomSessionForOperation(true);

    try {
      await recovery;
      return componentMountedRef.current
        && latestReplyId.current === replyId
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
  }, [canUseRetainedRoomAccess, ensureRoomSessionReady, isRoomSessionReady, replyId, roomId, showPersistentError, t]);

  // Picker, paste and send can run before the next render. Keep one synchronous snapshot.
  const updateAttachments = useCallback((next: AttachmentDraft[]) => {
    attachmentDraftsRef.current = next;
    setAttachmentDrafts(next);
  }, []);

  React.useLayoutEffect(() => {
    if (attachmentRoomIdRef.current === roomId) return;
    attachmentRoomGenerationRef.current += 1;
    attachmentRoomIdRef.current = roomId;
    roomSessionRecoveryPromiseRef.current = null;
    setIsRecoveringRoomSessionForOperation(false);
    attachmentDraftsRef.current.forEach(draft => {
      if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
    });
    updateAttachments([]);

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
    setVoiceModeRoomId(null);
    setVoiceWorkflow('choice');
    setIsRecording(false);
    setRecordingSeconds(0);
    recordingSecondsRef.current = 0;
    setLiveTranscript('');
    setRecordedVoiceBlob(null);
    setRecordedVoiceUrl(null);
    setRecordedVoiceDuration(0);

    if (editorRef.current) editorRef.current.innerHTML = '';
    setCurrentInputText('');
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
  }, [dismissError, roomId, updateAttachments]);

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
    const drafts = attachmentDraftsRef.current;
    const removed = drafts.find(draft => draft.id === id);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    updateAttachments(drafts.filter(draft => draft.id !== id));
  }, [updateAttachments]);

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

  const [isAttachmentPickerOpen, setIsAttachmentPickerOpen] = useState(false);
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

    // Upload tasks now own the preview URLs until completion or cancellation.
    const sent = new Set(drafts);
    updateAttachments(attachmentDraftsRef.current.filter(draft => !sent.has(draft)));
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
  }, [buildOptimisticMediaMessage, updateAttachments, onOptimisticMessage, onOptimisticMessageFailed, onOptimisticMessageSaved, roomId, t, username]);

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
      clearSubmittedReply();
    } catch (error) {
      if (!isRequestRoomCurrent()) return;
      onOptimisticMessageFailed?.(clientMessageId, getErrorMessage(error, t('failedToSendSticker')));
    }
  }, [avatarColor, avatarText, buildOptimisticStickerMessage, canPost, canUseRetainedRoomAccess, ensureRoomOperationReady, isAIInputLocked, isSending, clearSubmittedReply, onOptimisticMessage, onOptimisticMessageFailed, onOptimisticMessageSaved, postingClosedMessage, pushRecent, replyToMessage, roomId, showTransientError, t, username]);

  const clearEditorImmediately = useCallback((options: { blur?: boolean } = {}) => {
    if (editorRef.current) {
      editorRef.current.innerHTML = '';
      if (options.blur) {
        editorRef.current.blur();
      }
    }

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

  const parseEditorContent = (): MessageContentItem[] => {
    const editor = editorRef.current;
    const text = editor?.innerText ?? editor?.textContent ?? '';
    return text.trim() ? [{ type: 'text', content: text }] : emptyMessageContent();
  };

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

  // Detach the previous room observer before restoring the next room draft.
  React.useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    const syncEditorState = () => {
      const text = editor.innerText ?? editor.textContent ?? '';
      setCurrentInputText(text);
      saveDraft(text);
    };

    // Programmatic edits (voice transcript, clear after send) do not fire input.
    const observer = new MutationObserver(syncEditorState);

    observer.observe(editor, {
      childList: true,
      subtree: true,
      characterData: true
    });

    editor.addEventListener('input', syncEditorState);

    return () => {
      observer.disconnect();
      editor.removeEventListener('input', syncEditorState);
    };
  }, [isVoiceMode, saveDraft]);

  const handleAskAI = async (requestedAction?: MessageInputAIAction) => {
    if (!canUseRetainedRoomAccess || isSending || isAIInputLocked) return;
    const latestContentItems = parseEditorContent();
    const prompt = buildAIPrompt(latestContentItems);
    const drafts = attachmentDraftsRef.current;
    const hasInputContent = hasMessageContent(latestContentItems) || drafts.length > 0 || reviewComments.length > 0;
    const agentAction: MessageInputAIAction = isCodeAgentRoom
      ? (requestedAction || (isAgentRunning ? (hasInputContent ? 'queue' : 'stop') : 'run'))
      : 'run';

    if (!canPost && agentAction !== 'stop') {
      showTransientError(postingClosedMessage);
      return;
    }

    if (!(await ensureRoomOperationReady())) return;
    // An empty prompt can start a new answer or interrupt a running agent.
    // If the draft changed while offline, leave it for the next explicit send.
    if (!isRoomSessionReady && agentAction !== 'stop' && (
      drafts !== attachmentDraftsRef.current || prompt !== buildAIPrompt(parseEditorContent())
      || (isCodeAgentRoom && reviewComments !== latestReviewComments.current)
    )) return;
    if (agentAction !== 'stop' && drafts.some(draft => draft.kind !== 'image')) {
      showTransientError(t('aiImageAttachmentsOnly'));
      return;
    }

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
      const images = drafts;
      if (!isCodeAgentRoom && images.length && aiModels.find(model => model.id === aiRequestSettings.model)?.supportsImages === false) {
        showTransientError(t('aiChooseImageModel'));
        return;
      }
      // The accompanying prompt carries the manual quote, just like a caption.
      const imageMessageIds = images.length
        ? (await startMediaUploadBatch(images, avatar, null)).map(message => message.id)
        : [];
      // Navigation or revoked access during upload invalidates this composer.
      if (!isRequestRoomCurrent()) return;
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
        const completeDraftSend = beginDraftSend(clientMessageId);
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
        clearSubmittedReply();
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
      const completeDraftSend = beginDraftSend(clientMessageId);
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
      clearSubmittedReply();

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
      const completeDraftSend = beginDraftSend(clientMessageId);
      clearEditorImmediately();
      clearSubmittedReply();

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
        const clientMessageId = createClientMessageId();
        const completeDraftSend = beginDraftSend(clientMessageId);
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
      clearSubmittedReply();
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

    if (error.errorKey === 'imageTooLarge') {
      showTransientError(t('imageTooLarge', { max: MAX_IMAGE_FILE_BYTES / 1024 / 1024 }));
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
      setCurrentInputText(text);
    });
  }, []);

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
      setVoiceModeRoomId(null);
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
        stream.getTracks().forEach(track => track.stop());
        if (audioStreamRef.current === stream) {
          audioStreamRef.current = null;
        }
        if (transcriber) {
          try { await transcriber.stop(); } catch { /* ignore */ }
        }
        if (!componentMountedRef.current || recordingSessionRef.current !== sessionId) {
          return;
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
          const text = transcriber?.getText().trim() || recognizedTextRef.current.trim();
          setLiveTranscript('');
          setVoiceWorkflow('choice');
          setVoiceModeRoomId(null);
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
        const isCurrentTranscription = () => (
          recordingSessionRef.current === sessionId && audioStreamRef.current === stream
        );
        startStreamingTranscription(stream, (text) => {
          if (!isCurrentTranscription()) return;
          recognizedTextRef.current = text;
          setLiveTranscript(text);
        }).then((transcriber) => {
          if (isCurrentTranscription()) {
            transcriberRef.current = transcriber;
          } else {
            transcriber.stop().catch(() => { /* ignore */ });
          }
        }).catch((error) => {
          if (!isCurrentTranscription() || recordingStopActionRef.current === 'cancel') {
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
    setVoiceModeRoomId(null);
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
      setVoiceModeRoomId(null);
      clearSubmittedReply();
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
  }, [avatarColor, avatarText, canPost, canUseRetainedRoomAccess, ensureRoomOperationReady, isSending, clearSubmittedReply, postingClosedMessage, recordedVoiceBlob, recordedVoiceDuration, replyToMessage?.id, resetVoiceDraft, restoreEditorSnapshot, roomId, showPersistentError, showTransientError, t, username]);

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

    if (isVoiceMode) {
      recordingSessionRef.current += 1;
      resetVoiceDraft();
      restoreEditorSnapshot();
    } else {
      voiceEditorSnapshotRef.current = currentInputText;
    }
    setVoiceWorkflow('choice');
    setVoiceModeRoomId(isVoiceMode ? null : roomId);
  }, [currentInputText, isRecording, isVoiceMode, resetVoiceDraft, restoreEditorSnapshot, roomId, stopVoiceRecording]);

  const stageAttachments = (files: File[], source: 'media' | 'file') => {
    if (!canUseRetainedRoomAccess || !canPost) {
      showTransientError(postingClosedMessage);
      return;
    }
    const current = attachmentDraftsRef.current;
    const next = [...current];
    let imageCount = current.filter(draft => draft.kind === 'image').length;
    for (const file of files) {
      const videoType = source === 'media' && getVideoMimeType(file);
      const kind = source === 'file' ? 'file' : videoType ? 'video' : 'image';
      if (kind === 'image') {
        const validation = validateImageFile(file, imageCount);
        if (!validation.ok) {
          if (validation.error.errorKey === 'onlyImagesAllowed') showTransientError(t('unsupportedMediaType'));
          else setImageInputError(validation.error);
          continue;
        }
        imageCount++;
      } else if (file.size > MAX_FILE_UPLOAD_BYTES) {
        showTransientError(t('fileTooLarge'));
        continue;
      }
      next.push({
        id: createClientMessageId(),
        file,
        kind,
        mimeType: videoType || file.type || 'application/octet-stream',
        filename: file.name || t(kind === 'image' ? 'sharedImage' : kind === 'video' ? 'videoMessage' : 'fileAttachment'),
        previewUrl: kind === 'file' ? undefined : URL.createObjectURL(file),
      });
    }
    if (next.length !== current.length) updateAttachments(next);
  };

  const handleFileSelection = (input: HTMLInputElement, source: 'media' | 'file') => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) stageAttachments(files, source);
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

    const imageFile = getFirstClipboardImageFile(clipboardItems);
    if (imageFile) {
      e.preventDefault();
      stageAttachments([imageFile], 'media');
      return;
    }
    const text = e.clipboardData.getData('text/plain');
    if (text) {
      e.preventDefault();
      document.execCommand('insertText', false, text);
    }
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = () => {
    isComposingRef.current = false;
    lastCompositionEndAtRef.current = Date.now();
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
  }, []);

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
          ? replyToMessage.mediaAsset.filename || t('fileAttachment')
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

      <div className="w-full min-w-0 pt-1 md:rounded-[1.65rem] md:border md:border-[#dedbd0] md:bg-[#faf9f5] md:px-3 md:pb-2 md:pt-0 md:shadow-[0_0_0_1px_rgba(194,192,182,0.35)] dark:md:border-[#30302e] dark:md:bg-[#2a2a28]">
        <div className="flex min-w-0 flex-col gap-1.5 empty:hidden max-md:mb-1.5">
          {!canPost && (
            <Popover placement="top-start" showArrow>
              <PopoverTrigger>
                <button
                  type="button"
                  className="mx-1 flex items-center gap-1.5 self-start rounded-full bg-[#e8e6dc] px-2.5 py-1 text-xs font-semibold text-[#5e5d59] outline-none transition-colors hover:bg-[#dedbd0] focus-visible:ring-2 focus-visible:ring-[#c96442] dark:bg-[#30302e] dark:text-[#d7d5cd] dark:hover:bg-[#3a3a37] md:mt-2"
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

          {attachmentDrafts.length > 0 && (
            <AttachmentTray drafts={attachmentDrafts} roomId={roomId} onRemove={removeAttachmentDraft} />
          )}

          {replyToMessage && (
            <div className="mx-1 flex min-w-0 items-center gap-1 rounded-xl border-l-2 border-[#c96442] bg-[#f0eee6] pl-3 pr-1 py-1 text-xs text-[#5e5d59] dark:bg-[#242421] dark:text-[#b0aea5] md:mt-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{t('replyingTo', { name: replySenderName })}</div>
                <div className="truncate">{replyPreview}</div>
              </div>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={t('cancelReply')}
                className="h-11 w-11 min-w-11 rounded-full text-[#5e5d59] dark:text-[#b0aea5]"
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
              className="mx-0 px-1 py-1 md:mt-3 md:px-0 md:py-0"
            />
          )}
        </div>

        <div className={isVoiceMode ? 'flex min-w-0 items-center' : styles.rows}>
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
              className={`${styles.editor} min-h-11 max-h-28 min-w-0 overflow-y-auto overscroll-contain rounded-[1.375rem] bg-[#f0eee6] py-[11px] pl-3.5 text-base text-[#141413] [overflow-wrap:anywhere] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#c96442] dark:bg-[#30302e] dark:text-[#faf9f5] md:min-h-16 md:max-h-36 md:rounded-xl md:bg-transparent md:pb-2 md:pl-1 md:pt-4 md:text-sm dark:md:bg-transparent`}
              contentEditable={canUseRetainedRoomAccess && !isSending && !isAIInputLocked && canPost}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              ref={editorRef}
              data-placeholder={isAIInputLocked ? t('aiProcessing') : undefined}
              style={{ lineHeight: '1.35', whiteSpace: 'pre-wrap' }}
              role="textbox"
              data-testid="message-editor"
              aria-label={t('messageInput')}
              aria-placeholder={isAIInputLocked ? t('aiProcessing') : t('roomMessagePlaceholder')}
              aria-disabled={!canUseRetainedRoomAccess || isSending || isAIInputLocked || !canPost}
              enterKeyHint="send"
              aria-multiline="true"
              title={`${t('messageInput')} (Enter: ${t('send')}, Shift+Enter: ${t('newLine')}, ${isMacOS ? 'Command+Enter' : 'Ctrl+Enter'}: ${t('askAI')})`}
            ></div>
          )}

          {!isVoiceMode && (
            <Popover
              isOpen={isAttachmentPickerOpen}
              onOpenChange={setIsAttachmentPickerOpen}
              placement="top-start"
              offset={8}
            >
              <PopoverTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  aria-label={t('attachment')}
                  className="[grid-area:file] h-11 w-full min-w-0 rounded-full text-[#5e5d59] dark:text-[#b0aea5] md:h-9"
                  isDisabled={isNonTextInputDisabled}
                >
                  <CirclePlus size={24} strokeWidth={1.75} />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="min-w-44 items-stretch p-1">
                <Button
                  variant="light"
                  className="h-11 justify-start gap-3 px-3"
                  isDisabled={isNonTextInputDisabled}
                  onPress={() => {
                    fileInputRef.current?.click();
                    setIsAttachmentPickerOpen(false);
                  }}
                >
                  <ImageIcon size={19} />
                  {t('uploadMedia')}
                </Button>
                <Button
                  variant="light"
                  className="h-11 justify-start gap-3 px-3"
                  isDisabled={isNonTextInputDisabled}
                  onPress={() => {
                    arbitraryFileInputRef.current?.click();
                    setIsAttachmentPickerOpen(false);
                  }}
                >
                  <Paperclip size={19} />
                  {t('attachFile')}
                </Button>
              </PopoverContent>
            </Popover>
          )}

          {/* 语音/键盘切换按钮 */}
          <Button
            isIconOnly
            size="sm"
            variant="light"
            aria-label={isVoiceMode ? t('keyboardInput') : t('voiceInput')}
            className={`${isVoiceMode ? 'shrink-0' : styles.microphone} h-11 w-full max-w-11 min-w-0 rounded-full text-[#5e5d59] dark:text-[#b0aea5] md:h-9 md:w-9`}
            onPress={handleToggleVoiceMode}
            isDisabled={isNonTextInputDisabled || attachmentDrafts.length > 0}
          >
            {isVoiceMode ? <Keyboard size={20} /> : <Mic size={20} />}
          </Button>

          {!isVoiceMode && (
            <div
              data-testid="message-input-toolbar"
              className="[grid-area:tools] flex min-w-0 items-center md:gap-2"
            >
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
                    className="h-11 min-w-0 max-w-11 flex-1 rounded-full text-[#5e5d59] dark:text-[#b0aea5] md:h-9 md:max-w-9"
                    isDisabled={isNonTextInputDisabled}
                  >
                      <Smile size={20} />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="p-0">
                  <StickerPicker onSelect={handleSelectSticker} />
                </PopoverContent>
              </Popover>

              {/* AI设置按钮 */}
              <MessageInputAISettingsButton
                onOpen={onAISettingsOpen}
                isDisabled={isSending || isAIInputLocked || isAgentRunning || !canUseRetainedRoomAccess}
              />
            </div>
          )}

          {/* 隐藏的文件输入 */}
          <input
            type="file"
            data-testid="image-upload-input"
            ref={fileInputRef}
            className="hidden"
            // WebKit can request a compatible JPEG when only specific image types are listed.
            accept={isIOSDevice() ? 'image/*,video/*' : MEDIA_PICKER_ACCEPT}
            multiple={true}
            onChange={event => handleFileSelection(event.currentTarget, 'media')}
            disabled={isNonTextInputDisabled}
          />

          <input
            type="file"
            data-testid="file-upload-input"
            ref={arbitraryFileInputRef}
            className="hidden"
            multiple={true}
            onChange={event => handleFileSelection(event.currentTarget, 'file')}
            disabled={isNonTextInputDisabled}
          />

          {/* AI角色选择和发送按钮区 (text mode only) */}
          {!isVoiceMode && (
            <MessageInputAIControls
              settingsCostRef={settingsCostRef}
              roles={aiRoles}
              selectedRoleId={selectedRoleId}
              selectedRole={selectedRole}
              aiModels={aiModels}
              selectedAIModel={selectedAIModel}
              defaultAIModel={defaultAIModel}
              isSending={isSending}
              isAiProcessing={isAiProcessing || isInterruptingCodeAgent}
              isAgentRunning={isCodeAgentRoom && isRoomAIProcessing}
              isInputLocked={isAIInputLocked || isRecoveringRoomSessionForOperation || !canUseRetainedRoomAccess}
              canPost={canPost}
              isMacOS={isMacOS}
              currentInputText={currentInputText}
              attachmentCount={attachmentDrafts.length}
              hasReviewComments={reviewComments.length > 0}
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
  );
};

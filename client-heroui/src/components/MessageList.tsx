import { useMessageHistory } from '../hooks/useMessageHistory';
import type { MessageContext } from '../utils/socket';
import { createPortal } from 'react-dom';
import type {PersonalWorkspaceOpener} from '../utils/personalToolSteps';
import type {PersonalChoiceSender} from '../utils/personalChoiceTranscript';
import { displayJevUserMessage } from '../utils/personalChoiceActions';
import { jevActionPrefix } from '../utils/personalChoiceDomain';
import {personalChoiceTranscript} from '../utils/personalChoiceTranscript';
import {readPersonalDesktopSteps} from '../utils/personalDesktopSteps';
import React, { useEffect, useState, useRef, useCallback, useImperativeHandle } from 'react';
import { Icon } from '@iconify/react';
import { ChartNoAxesCombined, ChevronDown, ChevronRight, ListChecks, NotebookPen, Send, X } from 'lucide-react';
import { cancelQueuedCodeAgentInput, clientId, deleteMessage, editMessage, editQueuedCodeAgentInput, getMediaDownloadUrl, getRoomMessagesForExport, getRoomRoleMembers, removeRoomAdmin, removeRoomMember, requestAIResponse, requestEditMessageAndAIResponse, restoreCodeAgentCheckpoint, sendMessage, sendSticker, setMessageReaction, setRoomAdmin, socket, steerQueuedCodeAgentInput, transferRoomOwnership } from '../utils/socket';
import { MessageItem, MessageUserAction, preloadMarkdownContent } from './MessageItem';
import { Message, MessageReactionType, Room, RoomAgentTurn, RoomEvent, RoomPermissions, RoomRoleMember } from '../utils/types';
import { PersonalAgentMessage, PersonalAgentTurn } from './PersonalAgentMessage';
import { AgentTurnItem } from './AgentTurnItem';
import { readMemoryRoomMessageWindow } from '../utils/messageHistoryCache';
import { useTranslation } from 'react-i18next';
import { getRoomAIRequestSettingsForKind, type AIRequestRoomKind } from '../utils/aiRequestSettings';
import { formatTime, formatUsdCost } from '../utils/formatters';
import { addToast, Button, Modal, ModalContent, ModalHeader, ModalBody } from '@heroui/react';
import { downloadTranscriptHtml, downloadTranscriptZip, type ExportMediaResolver } from '../utils/chatExport';
import {
  addOptimisticMessage,
  deleteMessageById,
  editMessageContent,
  getMessageById,
  markOptimisticMessageFailed,
  mergeLocalDeliveries,
  replaceMessage,
  replaceOptimisticMessage,
  sameDelivery,
  sortMessages,
} from '../utils/messageState';
import { acknowledgeTextDraft } from '../hooks/useRoomTextDraft';
import { useRoomMessageEvents, type RoomMessageHistoryRequest } from '../hooks/useRoomMessageEvents';
import { CodeAgentBackend, CodeAgentMode, getCodeAgentAssistantDisplayName } from '../utils/codeAgent';
import { CodeAgentWorkspaceSnapshot, loadCodeAgentWorkspaceSnapshot } from '../utils/codeAgentWorkspace';
import type { ReviewCommentContext } from '../utils/codeAgentReviewComments';
import { hasRegisteredMediaUpload, retryRegisteredMediaUpload } from '../utils/mediaUploadTasks';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';

// Import your new modals
import { DeleteConfirmationModal } from './DeleteConfirmationModal';
import { EditMessageModal } from './EditMessageModal';
import { CodeAgentWorkspacePanel } from './CodeAgentWorkspacePanel';
import { AppConfirmDialog } from './AppActionDialog';

const LOAD_MORE_MESSAGE_COUNT = 80;
// The server replaces the optimistic id. Keep the row and its open controls mounted.
const messageRowKey = (message: Message) => message.clientMessageId && message.deliveryAction !== 'personal' && message.deliveryAction !== 'personal-choice'
  ? JSON.stringify([message.clientId, message.clientMessageId])
  : message.id;

const LOAD_MORE_SCROLL_THRESHOLD_PX = 240;
const AI_COMPLETION_ANNOUNCEMENT_MAX_CHARACTERS = 160;
const ignoreReply = () => {};

const EMPTY_PERSONAL_CHOICE_MESSAGES:Message[]=[];

function PersonalQueuedText({text}: {text: string}) {
  const preview = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  React.useLayoutEffect(() => {
    const node = preview.current;
    if (!node) return;
    if (expanded) {
      node.scrollIntoView({ block: 'end', inline: 'nearest' });
      return;
    }
    const measure = () => setClipped(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [clipped, expanded, text]);
  const content = <span ref={preview} className={expanded ? 'block' : 'line-clamp-2'}>{text}</span>;
  return <div className="min-w-0 flex-1 whitespace-pre-wrap text-sm text-default-600 [overflow-wrap:anywhere]">
    {clipped ? <button type="button" className="flex min-h-11 w-full items-center justify-between gap-1 text-left"
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {content}<ChevronDown size={16} aria-hidden="true" className={expanded ? 'shrink-0 rotate-180' : 'shrink-0'}/>
    </button> : content}
  </div>;
}

type MessageTimelineItem =
  | { kind: 'message'; message: Message }
  | { kind: 'agent-turn'; turn: RoomAgentTurn; messages: Message[] };

const startsTimeGroup = (previous: MessageTimelineItem | undefined, current: MessageTimelineItem) => {
  if (!previous) return true;
  const last = previous.kind === 'message' ? previous.message : previous.messages.at(-1)!;
  const first = current.kind === 'message' ? current.message : current.messages[0];
  const before = new Date(last.timestamp);
  const after = new Date(first.timestamp);
  return after.getTime() - before.getTime() >= 5 * 60_000 || after.toDateString() !== before.toDateString();
};

const continuesSender = (previous: MessageTimelineItem | undefined, current: Message) => {
  if (previous?.kind !== 'message' || current.messageType !== 'text' || current.replyTo) return false;
  const last = previous.message;
  if (last.messageType !== 'text' || last.clientId !== current.clientId || last.username !== current.username) return false;
  return Date.parse(current.timestamp) >= Date.parse(last.timestamp);
};

export const buildMessageTimeline = (
  messages: Message[],
  turns: RoomAgentTurn[],
  activeTurnId?: string,
): MessageTimelineItem[] => {
  const historyMessages = messages.filter(message => message.codeAgentQueuedInput?.state === 'started' || !message.codeAgentQueuedInput);
  const turnById = new Map(turns.map(turn => [turn.id, turn]));
  const lastIndexByTurn = new Map<string, number>();
  historyMessages.forEach((message, index) => {
    if (message.turnId) lastIndexByTurn.set(message.turnId, index);
  });

  const timeline: MessageTimelineItem[] = [];
  for (let index = 0; index < historyMessages.length;) {
    const message = historyMessages[index];
    if (!message.turnId) {
      timeline.push({ kind: 'message', message });
      index++;
      continue;
    }

    const lastIndex = lastIndexByTurn.get(message.turnId) ?? index;
    const groupedMessages = historyMessages.slice(index, lastIndex + 1);
    const ownMessages = groupedMessages.filter(item => item.turnId === message.turnId);
    const firstTimestamp = ownMessages[0]?.timestamp || message.timestamp;
    const lastTimestamp = ownMessages.at(-1)?.timestamp || firstTimestamp;
    const lastAIMessage = [...ownMessages].reverse().find(item => item.messageType === 'ai');
    const persisted = turnById.get(message.turnId);
    const isRunning = persisted?.status === 'running' || (!persisted && activeTurnId === message.turnId);
    const assistantName = getCodeAgentAssistantDisplayName(message.username) || 'Coco';
    timeline.push({
      kind: 'agent-turn',
      messages: groupedMessages,
      turn: persisted || {
        id: message.turnId,
        roomId: message.roomId,
        status: isRunning ? 'running' : 'complete',
        startedAt: firstTimestamp,
        ...(!isRunning ? { completedAt: lastTimestamp } : {}),
        ...(lastAIMessage ? { finalMessageId: lastAIMessage.id } : {}),
        backend: assistantName === 'Codex'
          ? 'codex-app-server'
          : assistantName === 'OpenCode'
            ? 'opencode'
            : assistantName === 'Hermes'
              ? 'hermes-agent'
              : 'code-agent',
        assistantName,
        updatedAt: lastTimestamp,
      },
    });
    index = lastIndex + 1;
  }
  return timeline;
};

const buildAccessibleMessageSummary = (content: string) => {
  const plainText = content
    .replace(/```(?:[a-z0-9_-]+)?/gi, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*+\-]+\s*/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(plainText);
  if (characters.length <= AI_COMPLETION_ANNOUNCEMENT_MAX_CHARACTERS) {
    return plainText;
  }
  return `${characters.slice(0, AI_COMPLETION_ANNOUNCEMENT_MAX_CHARACTERS).join('')}…`;
};

interface MessageListProps {
  headerActionsContainer?: HTMLElement | null;
  settingsCostContainer?: HTMLElement | null;
  roomId: string;
  room?: Room;
  onReply?: (message: Message) => void;
  roomPermissions?: RoomPermissions | null;
  bottomInsetPx?: number;
  onScrollButtonVisibilityChange?: (isVisible: boolean) => void;
  presentation?: 'chat' | 'code-agent' | 'personal-agent';
  onOpenPersonalComputer?:()=>void;
  onOpenPersonalTask?:()=>void;
  onPersonalDelivery?: (messages: Message[], deletedIds?: ReadonlySet<string>) => void;
  initialPersonalDeliveries?: Message[];
  onSendPersonalChoice?:PersonalChoiceSender;
  onOpenPersonalWorkspace?:PersonalWorkspaceOpener;
  onRetryPersonalMessage?:(message:Message)=>void;
  onSendPersonalPrompt?:(content:string)=>void;
  currentRoom?: Room;
  codeAgentMode?: CodeAgentMode;
  codeAgentBackend?: CodeAgentBackend;
  codeAgentAvailableModes?: CodeAgentMode[];
  codeAgentAvailableBackends?: CodeAgentBackend[];
  onCodeAgentModeChange?: (mode: CodeAgentMode) => void;
  onCodeAgentBackendChange?: (backend: CodeAgentBackend) => void;
  onOpenWorkspaceFile?: (path: string) => void;
  onOpenWorkspaceArtifact?: (url: string) => boolean;
  onWorkspaceRootChange?: (workspaceRoot: string | null) => void;
  onWorkspaceChangesChange?: (changes: CodeAgentWorkspaceSnapshot['changes'] | null) => void;
  reviewComments?: readonly ReviewCommentContext[];
  onAddReviewComment?: (comment: ReviewCommentContext) => void;
  onRemoveReviewComment?: (commentId: string) => void;
  isRoomSessionReady?: boolean;
  canUseRetainedRoomAccess?: boolean;
  ensureRoomSessionReady?: EnsureRoomSessionReady;
  messageSyncRequestId?: number;
  onRoomUpdated?: (room: Room) => void;
  onMembersChanged?: (roomId: string) => void;
  onRoomDeleted?: (roomId: string) => void;
  onRoomAccessDenied?: (roomId: string) => void;
}

export interface MessageListHandle {
  jumpToHistory: (page: MessageContext) => void;
  openExport: () => void;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  addOptimisticMessage: (message: Message, retry?: boolean) => void;
  replaceOptimisticMessage: (clientMessageId: string, savedMessage: Message) => void;
  discardOptimisticMessage: (message: Message, recheckQueue?: boolean) => void;
  markOptimisticMessageFailed: (clientMessageId: string, error?: string) => void;
}

export const MessageList = React.forwardRef<MessageListHandle, MessageListProps>(({
  roomId,
  room,
  onReply = ignoreReply,
  headerActionsContainer,
  settingsCostContainer,
  roomPermissions = null,
  bottomInsetPx = 16,
  onScrollButtonVisibilityChange,
  presentation = 'chat',
  currentRoom,
  codeAgentMode = 'plan',
  codeAgentBackend,
  codeAgentAvailableModes = ['plan'],
  codeAgentAvailableBackends = ['code-agent'],
  onCodeAgentModeChange,
  onCodeAgentBackendChange,
  onOpenWorkspaceFile,
  onOpenPersonalComputer,
  onOpenPersonalTask,
  onPersonalDelivery,
  initialPersonalDeliveries,
  onSendPersonalChoice,
  onOpenPersonalWorkspace,
  onRetryPersonalMessage,
  onSendPersonalPrompt,
  onOpenWorkspaceArtifact,
  onWorkspaceRootChange,
  onWorkspaceChangesChange,
  reviewComments = [],
  onAddReviewComment,
  onRemoveReviewComment,
  isRoomSessionReady = true,
  canUseRetainedRoomAccess = isRoomSessionReady,
  ensureRoomSessionReady,
  messageSyncRequestId = 0,
  onRoomUpdated,
  onMembersChanged,
  onRoomDeleted,
  onRoomAccessDenied,
}, ref) => {
  const { t, i18n } = useTranslation();
  // generate a stable ID for the scroll container
  const scrollContainerId = `message-list-scroll-${roomId}`;
  const canManageCodeAgentMode = Boolean(roomPermissions?.canManageRoom);
  // Lazy initializers read the synchronous in-memory cache so the first paint
  // already shows the cached window (requires the `key={roomId}` remount in the
  // parent so these run per room).
  const [liveMessages, updateMessages] = useState<Message[]>(() => {
    const cached = readMemoryRoomMessageWindow(roomId);
    const rows = cached ? sortMessages(cached.messages.filter(msg => msg.roomId === roomId)) : [];
    return initialPersonalDeliveries?.length ? mergeLocalDeliveries(roomId, rows, initialPersonalDeliveries) : rows;
  });
  const [liveTurns, setAgentTurns] = useState<RoomAgentTurn[]>(() => (
    readMemoryRoomMessageWindow(roomId)?.turns || []
  ));
  const { page, open, load, loading, failed, onEvents } = useMessageHistory(roomId);
  const pendingJump = useRef<string>();
  const messages = page?.messages ?? liveMessages;
  const agentTurns = React.useMemo(() => page ? page.turns ?? [] : liveTurns, [page, liveTurns]);
  const [exportOpen, setExportOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(() => !readMemoryRoomMessageWindow(roomId));
  const [loadingLivePage, setIsLoadingMore] = useState(false);
  const [failedCursor, setFailedCursor] = useState<string>();
  const [hasMoreLive, setHasMoreMessages] = useState(() => readMemoryRoomMessageWindow(roomId)?.hasMore ?? false);
  const hasMoreMessages = page?.hasMore ?? hasMoreLive;
  const isLoadingMore = page ? loading === 'before' : loadingLivePage;
  const [, setLastAppliedSeq] = useState(() => readMemoryRoomMessageWindow(roomId)?.lastAppliedSeq ?? 0);
  const [oldestMessageId, setOldestMessageId] = useState<string | undefined>(() => readMemoryRoomMessageWindow(roomId)?.oldestMessageId);
  // Always points at the latest messages so item handlers can stay reference-stable.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const agentTurnsRef = useRef(liveTurns);
  agentTurnsRef.current = liveTurns;
  const roomSessionReadyRef = useRef(isRoomSessionReady);
  roomSessionReadyRef.current = isRoomSessionReady;
  const retainedRoomAccessRef = useRef(canUseRetainedRoomAccess);
  retainedRoomAccessRef.current = canUseRetainedRoomAccess;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const historyLoadSentinelRef = useRef<HTMLDivElement>(null);
  const requestHistoryRef = useRef<RoomMessageHistoryRequest | null>(null);
  const loadMoreInFlightRef = useRef(false);
  const retryScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryingClientMessageIdsRef = useRef(new Set<string>());
  const reactionMutationSequenceRef = useRef(0);
  const reactionMutationGenerationRef = useRef(new Map<string, number>());
  const confirmedOwnReactionRef = useRef(new Map<string, MessageReactionType | undefined>());
  const isNearBottomRef = useRef(true);
  const timelineRef = useRef<HTMLDivElement>(null);
  const readingAnchorRef = useRef<{ row: Element; offset: number; scrollTop: number } | null>(null);
  const pendingScrollFrameRef = useRef<number | null>(null);
  const workspaceFetchAbortRef = useRef<AbortController | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  // State for modals
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [messageToDelete, setMessageToDelete] = useState<Message | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [messageToEdit, setMessageToEdit] = useState<Message | null>(null);
  const [pendingOwnershipTransfer, setPendingOwnershipTransfer] = useState<Message | null>(null);
  const [isOwnershipTransferPending, setIsOwnershipTransferPending] = useState(false);
  const [sessionCostUsd, setSessionCostUsd] = useState<number | null>(null);
  const [isSessionCostUnavailable, setIsSessionCostUnavailable] = useState(false);
  const [timelineNotice, setTimelineNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);
  const timelineNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accessibilityMessageStateRef = useRef(new Map<string, { status?: Message['status']; deliveryStatus?: Message['deliveryStatus'] }>());
  const accessibilityRoomRef = useRef(roomId);
  const announcementSequenceRef = useRef(0);
  const [statusAnnouncement, setStatusAnnouncement] = useState<{ id: number; text: string } | null>(null);
  const [errorAnnouncement, setErrorAnnouncement] = useState<{ id: number; text: string; deliveryId?: string } | null>(null);
  const [isMessageLogLive, setIsMessageLogLive] = useState(false);
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState<CodeAgentWorkspaceSnapshot | null>(null);
  const [isWorkspaceRefreshing, setIsWorkspaceRefreshing] = useState(false);
  const [workspaceRefreshError, setWorkspaceRefreshError] = useState<string | null>(null);
  const [roleMembers, setRoleMembers] = useState<RoomRoleMember[]>([]);
  const codeAgentRoom = currentRoom || (presentation === 'code-agent' ? room : undefined);
  const currentRoomId = codeAgentRoom?.id;
  const roomCreatorId = (codeAgentRoom || room)?.creatorId;

  const ensureRoomOperationReady = useCallback(async () => {
    if (!retainedRoomAccessRef.current) {
      throw new Error(t('errorRestoringRoom'));
    }
    if (roomSessionReadyRef.current) {
      return;
    }
    if (!ensureRoomSessionReady) {
      throw new Error(t('errorRestoringRoom'));
    }
    await ensureRoomSessionReady(roomId);
  }, [ensureRoomSessionReady, roomId, t]);
  const workspaceRefreshKey = `${currentRoomId || ''}:${codeAgentRoom?.sandboxStatus || 'none'}:${codeAgentRoom?.sandboxUpdatedAt || ''}`;
  const workspaceRoot = workspaceSnapshot?.workspaceRoot ?? null;
  const canManageSenderActions = Boolean(roomPermissions?.canManageMembers || roomPermissions?.canManageAdmins || roomPermissions?.canTransferOwnership);
  const aiRequestRoomKind: AIRequestRoomKind = presentation !== 'chat' ? 'codeAgent' : 'chat';
  const getAIRequestSettingsForRoom = useCallback(() => (
    getRoomAIRequestSettingsForKind(roomId, aiRequestRoomKind)
  ), [aiRequestRoomKind, roomId]);

  const notifyActionError = useCallback((message: string) => {
    addToast({
      title: message,
      severity: 'danger',
      timeout: 6000,
      shouldShowTimeoutProgress: true,
    });
    announcementSequenceRef.current += 1;
    setErrorAnnouncement({ id: announcementSequenceRef.current, text: message });
  }, []);

  const roleMemberByClientId = React.useMemo(() => {
    const map = new Map<string, RoomRoleMember>();
    roleMembers.forEach(member => map.set(member.clientId, member));
    return map;
  }, [roleMembers]);

  const previousToolResultPairing = useRef<{
    resultByCallId: Map<string, Message>;
    consumed: Set<string>;
  }>({ resultByCallId: new Map(), consumed: new Set() });
  const toolResultPairing = React.useMemo(() => {
    const resultByCallId = new Map<string, Message>();
    const consumed = new Set<string>();
    const callIds = new Set<string>();
    for (const msg of messages) {
      if (msg.messageType === 'tool_call' && msg.toolCallId) {
        callIds.add(msg.toolCallId);
      }
    }
    for (const msg of messages) {
      if (msg.messageType === 'tool_result' && msg.toolCallId && callIds.has(msg.toolCallId)) {
        resultByCallId.set(msg.toolCallId, msg);
        consumed.add(msg.id);
      }
    }
    const previous = previousToolResultPairing.current;
    if (
      previous.resultByCallId.size === resultByCallId.size
      && previous.consumed.size === consumed.size
      && [...resultByCallId].every(([id, result]) => previous.resultByCallId.get(id) === result)
      && [...consumed].every(id => previous.consumed.has(id))
    ) return previous;
    previousToolResultPairing.current = { resultByCallId, consumed };
    return previousToolResultPairing.current;
  }, [messages]);
  const { displayMessages, continuationTurnId, continuationStatus } = React.useMemo(() => {
    if (presentation !== 'personal-agent') {
      return { displayMessages: messages.filter(message => !(message.messageType === 'tool_result' && toolResultPairing.consumed.has(message.id))) };
    }
    // Keep the original stream for pagination. Only the runner needs the summary text.
    const displayMessages: Message[] = [];
    let continuationTurnId: string | undefined;
    let continuationStatus: string | undefined;
    for (const message of messages) {
      const queued = message.codeAgentQueuedInput;
      if (!queued?.personalAgentContinuation) displayMessages.push(message);
      else if (queued.state === 'started') continuationTurnId = queued.turnId;
      else continuationStatus = queued.state === 'starting' ? 'personalContinuationStarting' : 'personalContinuationQueued';
    }
    return { displayMessages, continuationTurnId, continuationStatus };
  }, [messages, presentation, toolResultPairing.consumed]);
  const pendingQueueMessages = React.useMemo(
    () => displayMessages.filter(message => Boolean(message.codeAgentQueuedInput && message.codeAgentQueuedInput.state !== 'started')),
    [displayMessages],
  );
  const activeTurnId = React.useMemo(() => {
    if (codeAgentRoom?.codeAgentStatus !== 'running') return undefined;
    return [...messages].reverse().find(message => message.turnId)?.turnId;
  }, [codeAgentRoom?.codeAgentStatus, messages]);
  const desktopSteps=React.useMemo(()=>presentation==='personal-agent'?readPersonalDesktopSteps(messages):[],[messages,presentation]);
  const timelineItems = React.useMemo(
    () => buildMessageTimeline(displayMessages, agentTurns, activeTurnId),
    [activeTurnId, agentTurns, displayMessages],
  );

  const getCurrentAgentTurns = useCallback(() => agentTurnsRef.current, []);
  const handleCanonicalMessagesApplied = useCallback((canonicalMessages: Message[], deletedIds?: ReadonlySet<string>, events?: RoomEvent[]) => {
    if (onPersonalDelivery) {
      // A single replay may contain both the receipt and its removal.
      // Confirm the send without ever rendering or caching the removed row.
      const removed = deletedIds?.size && events ? events.flatMap(event =>
        event.type === 'messages.upserted'
          ? (event.payload.messages ?? []).filter(item => item.clientMessageId && deletedIds.has(item.id))
          : []) : [];
      onPersonalDelivery(removed.length ? canonicalMessages.concat(removed) : canonicalMessages, deletedIds);
    }
    // The durable event also confirms the draft if the direct ACK was lost.
    const unsettled = messagesRef.current.filter(message => message.messageType === 'text'
      && (message.deliveryStatus === 'pending' || message.deliveryStatus === 'failed'));
    if (unsettled.length) {
      acknowledgeTextDraft(clientId, roomId, onPersonalDelivery
        ? canonicalMessages.filter(saved => unsettled.some(local => sameDelivery(local, saved)))
        : canonicalMessages);
    }
    reactionMutationGenerationRef.current.forEach((_generation, messageId) => {
      const canonicalReaction = canonicalMessages
        .find(message => message.id === messageId)
        ?.reactions?.find(reaction => reaction.clientId === clientId)?.type;
      confirmedOwnReactionRef.current.set(messageId, canonicalReaction);
    });
  }, [onPersonalDelivery, roomId]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const container = containerRef.current;
    if (container) {
      const effectiveBehavior = behavior === 'smooth'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : behavior;
      readingAnchorRef.current = null;
      isNearBottomRef.current = true;
      setShowScrollButton(false);
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({
          top: container.scrollHeight,
          behavior: effectiveBehavior,
        });
      } else {
        container.scrollTop = container.scrollHeight;
      }
      return;
    }

    // Intentionally avoid scrollIntoView here: it can scroll outer layout
    // ancestors and push the code workspace summary out of view.
  }, []);

  const scheduleScrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    if (typeof requestAnimationFrame !== 'function') {
      scrollToBottom(behavior);
      return;
    }

    if (pendingScrollFrameRef.current !== null) {
      cancelAnimationFrame(pendingScrollFrameRef.current);
    }

    pendingScrollFrameRef.current = requestAnimationFrame(() => {
      pendingScrollFrameRef.current = null;
      // A queued bottom pin must not move the message under its open action menu.
      if (document.activeElement?.closest('[data-message-menu]')) return;
      if (isNearBottomRef.current) scrollToBottom(behavior);
    });
  }, [scrollToBottom]);

  useImperativeHandle(ref, () => ({
    scrollToBottom: behavior => {
      open();
      scrollToBottom(page ? 'auto' : behavior);
    },
    openExport: () => setExportOpen(true),
    jumpToHistory: next => {
      isNearBottomRef.current = false;
      readingAnchorRef.current = null;
      pendingJump.current = next.anchorId;
      open(next);
    },
    addOptimisticMessage: (message: Message, retry = false) => {
      open();
      readingAnchorRef.current = null;
      isNearBottomRef.current = true;
      updateMessages(prev => retry
        ? prev.map(item => item.deliveryStatus === 'failed' && item.id === message.id ? message : item)
        : addOptimisticMessage(prev, message));
    },
    replaceOptimisticMessage: (clientMessageId: string, savedMessage: Message) => {
      updateMessages(prev => replaceOptimisticMessage(prev, clientMessageId, savedMessage));
    },
    discardOptimisticMessage: (message: Message, recheckQueue = false) => {
      updateMessages(prev => prev.filter(item => !(item.roomId === message.roomId && item.clientId === message.clientId &&
        item.clientMessageId === message.clientMessageId && (item.deliveryStatus === 'pending' || item.deliveryStatus === 'failed'))));
      setErrorAnnouncement(current => current?.deliveryId === message.id ? null : current);
      if (recheckQueue) void requestHistoryRef.current?.({ reason: 'personal-queue-ack' });
    },
    markOptimisticMessageFailed: (clientMessageId: string, error?: string) => {
      updateMessages(prev => markOptimisticMessageFailed(prev, clientMessageId, error));
    },
  }), [open, page, scrollToBottom, updateMessages]);

  const captureReadingAnchor = useCallback((container: HTMLDivElement) => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    const top = container.getBoundingClientRect().top;
    for (const row of timeline.children) {
      // Prepending older messages can merge time groups and remove this separator.
      if (row.tagName === 'TIME') continue;
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) {
        readingAnchorRef.current = { row, offset: rect.top - top, scrollTop: container.scrollTop };
        return;
      }
    }
  }, []);

  const historyCursor = hasMoreMessages && messages.length ? (!page && oldestMessageId) || messages[0].id : undefined;
  const historyPageFailed = page ? failed === 'before' : Boolean(historyCursor && historyCursor === failedCursor);
  const handleLoadMore = useCallback((retry = false) => {
    if (page) {
      if (containerRef.current && page.hasMore && !loading) captureReadingAnchor(containerRef.current);
      void load('before', retry);
      return;
    }
    const requestHistory = requestHistoryRef.current;
    if (!requestHistory || !isRoomSessionReady || loadMoreInFlightRef.current || isLoadingMore || !historyCursor) return;
    if (historyPageFailed && !retry) return;

    loadMoreInFlightRef.current = true;
    setFailedCursor(undefined);

    const container = containerRef.current;
    if (container && !isNearBottomRef.current) captureReadingAnchor(container);

    setIsLoadingMore(true);
    void requestHistory({
      beforeMessageId: historyCursor,
      limit: LOAD_MORE_MESSAGE_COUNT,
      reason: 'pagination',
      // A visible sentinel would otherwise retry this same failed page on every reattachment.
      onPageError: () => {
        loadMoreInFlightRef.current = false;
        setFailedCursor(historyCursor);
      },
    });
  }, [captureReadingAnchor, historyCursor, historyPageFailed, isLoadingMore, isRoomSessionReady, load, loading, page]);

  React.useLayoutEffect(() => {
    // A fast prepend can batch both loading updates. Unlock when the new cursor commits too.
    if (!isLoadingMore) {
      loadMoreInFlightRef.current = false;
    }
  }, [historyCursor, isLoadingMore]);

  useEffect(() => {
    const container = containerRef.current;
    const sentinel = historyLoadSentinelRef.current;
    if (!container || !sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        handleLoadMore();
      }
    }, {
      root: container,
      rootMargin: `${LOAD_MORE_SCROLL_THRESHOLD_PX}px 0px 0px`,
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [handleLoadMore]);

  useEffect(() => {
    onScrollButtonVisibilityChange?.(showScrollButton);
  }, [showScrollButton, onScrollButtonVisibilityChange]);

  useEffect(() => {
    return () => {
      if (retryScrollTimerRef.current) {
        clearTimeout(retryScrollTimerRef.current);
      }
      if (pendingScrollFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingScrollFrameRef.current);
      }
      const workspaceController = workspaceFetchAbortRef.current;
      workspaceFetchAbortRef.current = null;
      workspaceController?.abort();
      if (timelineNoticeTimerRef.current) {
        clearTimeout(timelineNoticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setIsSessionCostUnavailable(false);
    if (sessionCostUsd !== null) return;
    const timer = setTimeout(() => setIsSessionCostUnavailable(true), 8000);
    return () => clearTimeout(timer);
  }, [roomId, sessionCostUsd]);

  useEffect(() => {
    setIsMessageLogLive(false);
    if (isLoading) return undefined;

    let cancelled = false;
    const enableLiveMessages = () => {
      if (!cancelled) setIsMessageLogLive(true);
    };
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(enableLiveMessages);
      return () => {
        cancelled = true;
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      };
    }

    const timer = setTimeout(enableLiveMessages, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isLoading, roomId]);

  useEffect(() => {
    if (accessibilityRoomRef.current !== roomId) {
      accessibilityRoomRef.current = roomId;
      accessibilityMessageStateRef.current.clear();
      setStatusAnnouncement(null);
      setErrorAnnouncement(null);
    }

    const previous = accessibilityMessageStateRef.current;
    let nextStatusAnnouncement = '';
    let nextErrorAnnouncement = '';
    let failedDeliveryId: string | undefined;

    messages.forEach(message => {
      // The choice card reports submission errors without reading the protocol payload.
      if (message.deliveryAction === 'personal-choice') return;
      const previousState = previous.get(message.id);
      if (previousState && previousState.deliveryStatus !== 'failed' && message.deliveryStatus === 'failed') {
        failedDeliveryId = message.id;
        nextErrorAnnouncement = t('messageDeliveryFailedAnnouncement', {
          message: message.content.trim().slice(0, 80),
        });
      }
      if (previousState?.status === 'streaming' && message.status === 'complete') {
        const summary = buildAccessibleMessageSummary(message.content);
        nextStatusAnnouncement = summary
          ? t('aiResponseCompleteSummaryAnnouncement', { message: summary })
          : t('aiResponseCompleteAnnouncement');
      } else if (previousState?.status === 'streaming' && message.status === 'error') {
        failedDeliveryId = undefined;
        nextErrorAnnouncement = t('aiResponseFailedAnnouncement');
      }
    });

    accessibilityMessageStateRef.current = new Map(messages.map(message => [message.id, {
      status: message.status,
      deliveryStatus: message.deliveryStatus,
    }]));

    if (nextStatusAnnouncement) {
      announcementSequenceRef.current += 1;
      setStatusAnnouncement({ id: announcementSequenceRef.current, text: nextStatusAnnouncement });
    }
    if (nextErrorAnnouncement) {
      announcementSequenceRef.current += 1;
      setErrorAnnouncement({ id: announcementSequenceRef.current, text: nextErrorAnnouncement, deliveryId: failedDeliveryId });
    }
  }, [messages, roomId, t]);

  const refreshWorkspaceSnapshot = useCallback(async () => {
    if (!roomSessionReadyRef.current || presentation !== 'code-agent' || !currentRoomId) {
      return;
    }

    workspaceFetchAbortRef.current?.abort();
    const controller = new AbortController();
    workspaceFetchAbortRef.current = controller;
    setIsWorkspaceRefreshing(true);
    setWorkspaceRefreshError(null);

    try {
      const snapshot = await loadCodeAgentWorkspaceSnapshot(currentRoomId, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setWorkspaceSnapshot(snapshot);
        onWorkspaceRootChange?.(snapshot.workspaceRoot ?? null);
        onWorkspaceChangesChange?.(snapshot.changes);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error('Failed to refresh code-agent workspace snapshot:', error);
        setWorkspaceRefreshError(error instanceof Error ? error.message : 'Failed to load workspace snapshot');
      }
    } finally {
      if (workspaceFetchAbortRef.current === controller) {
        workspaceFetchAbortRef.current = null;
        setIsWorkspaceRefreshing(false);
      }
    }
  }, [currentRoomId, onWorkspaceChangesChange, onWorkspaceRootChange, presentation]);

  const handleCodeAgentTurnSettled = useCallback(() => {
    if (presentation !== 'code-agent') {
      return;
    }
    void refreshWorkspaceSnapshot();
  }, [presentation, refreshWorkspaceSnapshot]);

  const handleRestoreAgentCheckpoint = useCallback(async (
    turn: RoomAgentTurn,
    targetBoundary: 'before' | 'after',
  ) => {
    if (!roomPermissions?.canManageRoom) {
      throw new Error(t('agentCheckpointManagerOnly'));
    }
    await ensureRoomOperationReady();
    const result = await restoreCodeAgentCheckpoint(roomId, turn.id, targetBoundary);
    await refreshWorkspaceSnapshot();
    if (result.alreadyAtTarget) return t('agentCheckpointAlreadyCurrent');
    const restored = result.restoredPaths?.length || 0;
    return t('agentCheckpointRestored', { count: restored });
  }, [ensureRoomOperationReady, refreshWorkspaceSnapshot, roomId, roomPermissions?.canManageRoom, t]);

  useEffect(() => {
    if (presentation !== 'code-agent' || !currentRoomId) {
      setWorkspaceSnapshot(null);
      setWorkspaceRefreshError(null);
      onWorkspaceRootChange?.(null);
      onWorkspaceChangesChange?.(null);
      return;
    }
    if (!isRoomSessionReady) {
      return;
    }

    void refreshWorkspaceSnapshot();

    return () => {
      const workspaceController = workspaceFetchAbortRef.current;
      workspaceFetchAbortRef.current = null;
      workspaceController?.abort();
    };
  }, [currentRoomId, isRoomSessionReady, onWorkspaceChangesChange, onWorkspaceRootChange, presentation, refreshWorkspaceSnapshot, workspaceRefreshKey]);

  // Warm the lazily-loaded markdown chunk on mount so the first message renders
  // as markdown immediately instead of flashing plain text. The component
  // remounts per room (key={roomId}), so per-room state already resets via the
  // lazy useState initializers above — no manual roomId reset needed here.
  useEffect(() => {
    preloadMarkdownContent();
  }, []);

  const loadRoleMembers = useCallback(async () => {
    if (!canManageSenderActions) {
      setRoleMembers([]);
      return;
    }

    try {
      setRoleMembers(await getRoomRoleMembers(roomId));
    } catch (error) {
      console.error('Failed to load room role members:', error);
    }
  }, [canManageSenderActions, roomId]);

  useEffect(() => {
    if (!isRoomSessionReady) return;
    void loadRoleMembers();
  }, [isRoomSessionReady, loadRoleMembers]);

  useEffect(() => {
    if (!canManageSenderActions) {
      return;
    }

    const handleRoleMembersUpdated = (updatedRoomId: string) => {
      if (updatedRoomId === roomId) {
        void loadRoleMembers();
      }
    };

    socket.on('room_role_members_updated', handleRoleMembersUpdated);
    return () => {
      socket.off('room_role_members_updated', handleRoleMembersUpdated);
    };
  }, [canManageSenderActions, loadRoleMembers, roomId]);

  // Anchor the row the reader actually sees. Markdown and images below it
  // can change total scrollHeight without moving that row at all.
  const restoreReadingAnchor = useCallback(() => {
    const anchor = readingAnchorRef.current;
    const container = containerRef.current;
    if (!anchor || !container) return;
    if (!container.contains(anchor.row)) {
      readingAnchorRef.current = null;
      return;
    }
    const offset = anchor.row.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const delta = offset - anchor.offset;
    if (Math.abs(delta) >= 1) container.scrollTop += delta;
    anchor.scrollTop = container.scrollTop;
  }, []);

  React.useLayoutEffect(restoreReadingAnchor, [messages.length, restoreReadingAnchor]);

  React.useLayoutEffect(() => {
    if (isNearBottomRef.current) {
      scheduleScrollToBottom('auto');
    }
  }, [agentTurns, bottomInsetPx, messages, scheduleScrollToBottom]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const stickToBottomIfNeeded = () => {
      if (isNearBottomRef.current) {
        scheduleScrollToBottom('auto');
      }
    };

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        restoreReadingAnchor();
        stickToBottomIfNeeded();
      });
      observer.observe(contentRef.current || container);
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && contentRef.current) {
      mutationObserver = new MutationObserver(stickToBottomIfNeeded);
      mutationObserver.observe(contentRef.current, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }

    container.addEventListener('load', stickToBottomIfNeeded, true);

    return () => {
      observer?.disconnect();
      mutationObserver?.disconnect();
      container.removeEventListener('load', stickToBottomIfNeeded, true);
    };
  }, [restoreReadingAnchor, scheduleScrollToBottom]);

  // --- Modal Handlers (Keep dependencies as they are or simplify if possible) ---
  const handleOpenDeleteModal = useCallback((messageId: string) => {
    if (!retainedRoomAccessRef.current) return;
    const msg = getMessageById(messagesRef.current, messageId);
    if (msg) {
      setMessageToDelete(msg);
      setIsDeleteModalOpen(true);
    }
   }, []);
  const handleCloseDeleteModal = useCallback(() => {
      setIsDeleteModalOpen(false);
    setMessageToDelete(null);
   }, []);
  const handleOpenEditModal = useCallback((messageId: string) => {
    if (!retainedRoomAccessRef.current) return;
      const msg = getMessageById(messagesRef.current, messageId);
    if (msg) {
      setMessageToEdit(msg);
      setIsEditModalOpen(true);
    }
  }, []);
  const handleCloseEditModal = useCallback(() => {
      setIsEditModalOpen(false);
    setMessageToEdit(null);
   }, []);

  useEffect(() => {
    if (canUseRetainedRoomAccess) return;
    handleCloseDeleteModal();
    handleCloseEditModal();
    setPendingOwnershipTransfer(null);
    setIsOwnershipTransferPending(false);
  }, [canUseRetainedRoomAccess, handleCloseDeleteModal, handleCloseEditModal]);

  // --- Edit/Delete Logic ---
  const handleSaveEdit = useCallback(async (messageId: string, newContent: string) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
    } catch (error) {
      notifyActionError(t('errorEditingMessage', { error: error instanceof Error ? error.message : t('unknownError') }));
      return;
    }
    const target = getMessageById(messagesRef.current, messageId);
    if (!target || target.roomId !== roomId) return;
    const [optimistic] = editMessageContent([target], messageId, newContent);
    // A later edit or room event can supersede this edit before its ACK.
    // Settle only our own optimistic row, preserving concurrent messages.
    const settle = (result: Message) => updateMessages(previous => (
      previous.includes(optimistic) ? replaceMessage(previous, result) : previous
    ));
    updateMessages(previous => previous.includes(target) ? replaceMessage(previous, optimistic) : previous);
    try {
      if (target.codeAgentQueuedInput) {
        await editQueuedCodeAgentInput(roomId, messageId, newContent);
      } else {
        settle(await editMessage(roomId, messageId, newContent));
      }
    } catch (error) {
      settle(target);
      void requestHistoryRef.current?.({ reason: 'edit-recovery' });
      notifyActionError(t('errorEditingMessage', { error: error instanceof Error ? error.message : t('unknownError') }));
    }
  }, [ensureRoomOperationReady, notifyActionError, roomId, updateMessages, t]);

  const handleSetReaction = useCallback(async (
    messageId: string,
    reaction: MessageReactionType | null,
  ) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
    } catch (error) {
      notifyActionError(error instanceof Error ? error.message : t('unknownError'));
      return;
    }

    if (!reactionMutationGenerationRef.current.has(messageId)) {
      confirmedOwnReactionRef.current.set(
        messageId,
        messagesRef.current
          .find(message => message.id === messageId)
          ?.reactions?.find(item => item.clientId === clientId)?.type,
      );
    }
    const mutationGeneration = ++reactionMutationSequenceRef.current;
    reactionMutationGenerationRef.current.set(messageId, mutationGeneration);
    updateMessages(previous => previous.map(message => {
      if (message.id !== messageId) return message;
      const reactions = (message.reactions || []).filter(item => item.clientId !== clientId);
      if (reaction) reactions.push({ clientId, type: reaction });
      return { ...message, reactions };
    }));

    try {
      const updatedMessage = await setMessageReaction(roomId, messageId, reaction);
      const savedOwnReaction = updatedMessage.reactions
        ?.find(item => item.clientId === clientId);
      confirmedOwnReactionRef.current.set(messageId, savedOwnReaction?.type);
      if (reactionMutationGenerationRef.current.get(messageId) !== mutationGeneration) return;
      updateMessages(previous => previous.map(message => {
        if (message.id !== messageId) return message;
        const reactions = (message.reactions || []).filter(item => item.clientId !== clientId);
        if (savedOwnReaction) reactions.push(savedOwnReaction);
        return { ...message, reactions };
      }));
    } catch (error) {
      console.error('Failed to update message reaction:', error);
      if (reactionMutationGenerationRef.current.get(messageId) !== mutationGeneration) return;
      const confirmedReaction = confirmedOwnReactionRef.current.get(messageId);
      updateMessages(previous => previous.map(message => {
        if (message.id !== messageId) return message;
        const reactions = (message.reactions || []).filter(item => item.clientId !== clientId);
        if (confirmedReaction) reactions.push({ clientId, type: confirmedReaction });
        return { ...message, reactions };
      }));
      notifyActionError(error instanceof Error ? error.message : t('unknownError'));
    } finally {
      if (reactionMutationGenerationRef.current.get(messageId) === mutationGeneration) {
        reactionMutationGenerationRef.current.delete(messageId);
        confirmedOwnReactionRef.current.delete(messageId);
      }
    }
  }, [ensureRoomOperationReady, notifyActionError, roomId, t, updateMessages]);

  const handleSteerQueuedMessage = useCallback(async (messageId: string) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
      await steerQueuedCodeAgentInput(roomId, messageId);
    } catch (error) {
      console.error('Failed to steer with queued agent input:', error);
      void requestHistoryRef.current?.({ reason: 'queued-steer-recovery' });
      notifyActionError(t('codeAgentQueuedActionFailed'));
    }
  }, [ensureRoomOperationReady, notifyActionError, roomId, t]);

  const handleCancelQueuedMessage = useCallback(async (messageId: string) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
      await cancelQueuedCodeAgentInput(roomId, messageId);
    } catch (error) {
      console.error('Failed to cancel queued agent input:', error);
      void requestHistoryRef.current?.({ reason: 'queued-cancel-recovery' });
      notifyActionError(t('codeAgentQueuedActionFailed'));
    }
  }, [ensureRoomOperationReady, notifyActionError, roomId, t]);

  const handleSaveEditAndAskAI = useCallback(async (messageId: string, newContent: string) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
      if (getMessageById(messagesRef.current, messageId)?.roomId !== roomId) return;
      // The server commits history changes with the AI operation. Truncating
      // the rendered list early can hide later messages and unsent drafts.
      await requestEditMessageAndAIResponse({
        roomId,
        messageId,
        newContent,
        ...((codeAgentRoom || room)?.personalAgentOwnerId ? { expectedTurnId: messageToEdit?.turnId ?? null } : {}),
        ...getAIRequestSettingsForRoom(),
      });
    } catch (error) {
      notifyActionError(t('errorEditingMessage', { error: error instanceof Error ? error.message : t('unknownError') }));
    }
  }, [ensureRoomOperationReady, roomId, codeAgentRoom, room, messageToEdit, getAIRequestSettingsForRoom, notifyActionError, t]);

  const handleConfirmDelete = useCallback(async () => {
    if (!retainedRoomAccessRef.current || !messageToDelete) return;
    const messageId = messageToDelete.id;
    handleCloseDeleteModal();
    try {
      await ensureRoomOperationReady();
      await deleteMessage(roomId, messageId);
      updateMessages(previous => deleteMessageById(previous, messageId));
    } catch (error) {
      void requestHistoryRef.current?.({ reason: 'delete-recovery' });
      notifyActionError(t('errorDeletingMessage', { error: error instanceof Error ? error.message : t('unknownError') }));
    }
  }, [ensureRoomOperationReady, roomId, messageToDelete, handleCloseDeleteModal, notifyActionError, updateMessages, t]);

  const performUserAction = useCallback(async (action: MessageUserAction, message: Message) => {
    if (!retainedRoomAccessRef.current) return;
    try {
      await ensureRoomOperationReady();
      if (action === 'setAdmin') {
        await setRoomAdmin(roomId, message.clientId);
      } else if (action === 'removeAdmin') {
        await removeRoomAdmin(roomId, message.clientId);
      } else if (action === 'removeMember') {
        await removeRoomMember(roomId, message.clientId);
      } else if (action === 'transferOwnership') {
        await transferRoomOwnership(roomId, message.clientId);
      }
      await loadRoleMembers();
      return true;
    } catch (error) {
      console.error('Failed to perform member action:', error);
      notifyActionError(error instanceof Error ? error.message : t('unknownError'));
      return false;
    }
  }, [ensureRoomOperationReady, loadRoleMembers, notifyActionError, roomId, t]);

  const handleUserAction = useCallback(async (action: MessageUserAction, message: Message) => {
    if (action === 'transferOwnership') {
      setPendingOwnershipTransfer(message);
      return;
    }
    await performUserAction(action, message);
  }, [performUserAction]);

  const handleConfirmOwnershipTransfer = useCallback(async () => {
    if (!pendingOwnershipTransfer || isOwnershipTransferPending) return;
    setIsOwnershipTransferPending(true);
    const transferred = await performUserAction('transferOwnership', pendingOwnershipTransfer);
    setIsOwnershipTransferPending(false);
    if (transferred) setPendingOwnershipTransfer(null);
  }, [isOwnershipTransferPending, pendingOwnershipTransfer, performUserAction]);

  const handleRetryDelivery = useCallback(async (failedMessage: Message) => {
    const clientMessageId = failedMessage.clientMessageId;
    if (
      !retainedRoomAccessRef.current
      || roomPermissions?.canPost !== true
      || failedMessage.roomId !== roomId
      || failedMessage.deliveryStatus !== 'failed'
      || !clientMessageId
      || (
        failedMessage.messageType !== 'text'
        && failedMessage.messageType !== 'sticker'
        && !(failedMessage.messageType === 'media' && hasRegisteredMediaUpload(clientMessageId))
      )
      || failedMessage.deliveryAction === 'ask-ai'
      || retryingClientMessageIdsRef.current.has(clientMessageId)
    ) {
      return;
    }

    retryingClientMessageIdsRef.current.add(clientMessageId);
    updateMessages(previous => previous.map(message => (
      message.clientMessageId === clientMessageId && message.deliveryStatus === 'failed'
        ? { ...message, deliveryStatus: 'pending' as const, deliveryError: undefined }
        : message
    )));

    try {
      await ensureRoomOperationReady();
      const savedMessage = failedMessage.messageType === 'media'
        ? await retryRegisteredMediaUpload(clientMessageId)
        : failedMessage.messageType === 'sticker'
        ? await sendSticker(
            failedMessage.content,
            roomId,
            failedMessage.username,
            failedMessage.avatar,
            failedMessage.replyTo?.messageId,
            clientMessageId,
          )
        : await sendMessage(
            failedMessage.content,
            roomId,
            'text',
            failedMessage.username,
            failedMessage.avatar,
            failedMessage.replyTo?.messageId,
            clientMessageId,
            failedMessage.clientBatchId && failedMessage.clientBatchIndex !== undefined
              ? { id: failedMessage.clientBatchId, index: failedMessage.clientBatchIndex }
              : undefined,
          );
      if (failedMessage.messageType === 'text') acknowledgeTextDraft(failedMessage.clientId, roomId, [savedMessage]);
      updateMessages(previous => replaceOptimisticMessage(previous, clientMessageId, savedMessage));
    } catch (error) {
      const deliveryError = error instanceof Error
        ? error.message
        : t(failedMessage.messageType === 'sticker' ? 'failedToSendSticker' : 'errorSendingMessage');
      // A durable room event can replace the optimistic row before its ack
      // times out. Never turn that already-saved canonical row back into failed.
      updateMessages(previous => previous.map(message => (
        message.clientMessageId === clientMessageId && message.deliveryStatus === 'pending'
          ? { ...message, deliveryStatus: 'failed' as const, deliveryError }
          : message
      )));
    } finally {
      retryingClientMessageIdsRef.current.delete(clientMessageId);
    }
  }, [ensureRoomOperationReady, roomId, roomPermissions?.canPost, t, updateMessages]);

  const retryingAIRef = useRef(new Set<string>());
  const handleRefreshAI = useCallback(async (messageId: string) => {
    if (!retainedRoomAccessRef.current || retryingAIRef.current.has(messageId)) return;
    retryingAIRef.current.add(messageId);
    const initialScrollTop = containerRef.current?.scrollTop;
    try {
      await ensureRoomOperationReady();
      if (getMessageById(messagesRef.current, messageId)?.roomId !== roomId) return;
      await requestAIResponse({
        roomId,
        retryForMessageId: messageId,
        ...getAIRequestSettingsForRoom(),
      });
    } catch (error) {
      void requestHistoryRef.current?.({ reason: 'ai-retry-recovery' });
      notifyActionError(error instanceof Error ? error.message : t('errorSendingAiRequest'));
      return;
    } finally {
      retryingAIRef.current.delete(messageId);
    }

    // 自动滚动到底部
    if (retryScrollTimerRef.current) {
      clearTimeout(retryScrollTimerRef.current);
    }
    retryScrollTimerRef.current = setTimeout(() => {
      // A delayed acknowledgement must not override a scroll or quote jump.
      if (containerRef.current?.scrollTop === initialScrollTop || isNearBottomRef.current) scrollToBottom('smooth');
      retryScrollTimerRef.current = null;
    }, 100);
  }, [ensureRoomOperationReady, roomId, scrollToBottom, getAIRequestSettingsForRoom, notifyActionError, t]);

  useRoomMessageEvents({
    roomId,
    isRoomSessionReady,
    messageSyncRequestId,
    getCurrentAgentTurns,
    updateMessages,
    onHistoryEvents: onEvents,
    onCanonicalMessagesApplied: handleCanonicalMessagesApplied,
    setAgentTurns,
    setIsLoading,
    setIsLoadingMore,
    setHasMoreMessages,
    setLastAppliedSeq,
    setOldestMessageId,
    setSessionCostUsd,
    closeDeleteModal: handleCloseDeleteModal,
    closeEditModal: handleCloseEditModal,
    messageToDeleteId: messageToDelete?.id,
    messageToEditId: messageToEdit?.id,
    onAIStreamSettled: presentation === 'code-agent' ? handleCodeAgentTurnSettled : undefined,
    onRoomUpdated,
    onMembersChanged,
    onRoomDeleted,
    onRoomAccessDenied,
    requestHistoryRef,
  });

  const syncBottomState = useCallback((container: HTMLDivElement) => {
    const isAtBottom = !page?.hasNewer && container.scrollHeight - container.scrollTop - container.clientHeight < 150;
    isNearBottomRef.current = isAtBottom;
    setShowScrollButton(!isAtBottom && messagesRef.current.length > 0);
    return isAtBottom;
  }, [page?.hasNewer]);

  const handleScroll = () => {
    const container = containerRef.current;
    if (container) {
      const isAtBottom = syncBottomState(container);
      const anchor = readingAnchorRef.current;
      if (anchor && Math.abs(anchor.scrollTop - container.scrollTop) >= 1) {
        readingAnchorRef.current = null;
        if ((loadMoreInFlightRef.current || loading === 'before') && !isAtBottom) captureReadingAnchor(container);
      }
      if (container.scrollTop <= LOAD_MORE_SCROLL_THRESHOLD_PX) {
        handleLoadMore();
      }
      if (container.scrollHeight - container.scrollTop - container.clientHeight <= LOAD_MORE_SCROLL_THRESHOLD_PX) {
        void load('after');
      }
    }
  };

  const [isExporting, setIsExporting] = useState(false);

  // Fall back to roomId when tests or older call sites do not provide room metadata.
  const loadMessagesForExport = useCallback(async () => (
    sortMessages(await getRoomMessagesForExport(roomId))
  ), [roomId]);

  const resolveExportMediaUrl = useCallback<ExportMediaResolver>(async (message) => {
    if (!message.mediaAsset?.id) {
      return null;
    }
    const { url } = await getMediaDownloadUrl({ roomId: message.roomId, assetId: message.mediaAsset.id });
    return url;
  }, []);

  const showTimelineNotice = useCallback((notice: { tone: 'success' | 'error'; message: string }) => {
    setTimelineNotice(notice);
    if (timelineNoticeTimerRef.current) clearTimeout(timelineNoticeTimerRef.current);
    timelineNoticeTimerRef.current = setTimeout(() => {
      setTimelineNotice(null);
      timelineNoticeTimerRef.current = null;
    }, notice.tone === 'error' ? 8000 : 4000);
  }, []);

  const handleExportHtml = useCallback(async () => {
    if (!retainedRoomAccessRef.current || isExporting) return;
    setIsExporting(true);
    setTimelineNotice(null);
    try {
      await ensureRoomOperationReady();
      await downloadTranscriptHtml(room || { id: roomId, name: roomId }, await loadMessagesForExport(), resolveExportMediaUrl);
      showTimelineNotice({ tone: 'success', message: t('exportSucceeded', { format: 'HTML' }) });
    } catch (error) {
      console.error('Failed to export HTML transcript:', error);
      showTimelineNotice({ tone: 'error', message: t('exportFormatFailed', { format: 'HTML' }) });
    } finally {
      setIsExporting(false);
      setExportOpen(false);
    }
  }, [ensureRoomOperationReady, isExporting, loadMessagesForExport, resolveExportMediaUrl, room, roomId, showTimelineNotice, t]);

  const handleExportZip = useCallback(async () => {
    if (!retainedRoomAccessRef.current || isExporting) return;
    setIsExporting(true);
    setTimelineNotice(null);
    try {
      await ensureRoomOperationReady();
      await downloadTranscriptZip(room || { id: roomId, name: roomId }, await loadMessagesForExport(), resolveExportMediaUrl);
      showTimelineNotice({ tone: 'success', message: t('exportSucceeded', { format: 'ZIP' }) });
    } catch (error) {
      console.error('Failed to export ZIP transcript:', error);
      showTimelineNotice({ tone: 'error', message: t('exportFormatFailed', { format: 'ZIP' }) });
    } finally {
      setIsExporting(false);
      setExportOpen(false);
    }
  }, [ensureRoomOperationReady, isExporting, loadMessagesForExport, resolveExportMediaUrl, room, roomId, showTimelineNotice, t]);

  const jumpToMessage = useCallback((messageId: string) => {
    const timeline = timelineRef.current;
    const container = containerRef.current;
    if (!timeline || !container) return;
    const turnId = messagesRef.current.find(message => message.id === messageId)?.turnId;
    const item = Array.from(timeline.querySelectorAll<HTMLElement>('[data-message-id]'))
      .find(row => row.dataset.messageId === messageId)
      ?? (turnId && Array.from(timeline.querySelectorAll<HTMLElement>('[data-turn-id]'))
        .find(row => row.dataset.turnId === turnId));
    if (!item) {
      showTimelineNotice({ tone: 'error', message: t('originalNotLoaded') });
      return;
    }

    // Move only the chat viewport. Scrolling the page can displace the mobile composer.
    const viewportTop = container.getBoundingClientRect().top;
    const delta = item.getBoundingClientRect().top - viewportTop;
    container.scrollTop += delta - Math.min(100, container.clientHeight / 4);
    // A clamped jump may fire no scroll event. Anchor the actual position before older rows arrive.
    readingAnchorRef.current = syncBottomState(container) ? null : {
      row: item,
      offset: item.getBoundingClientRect().top - viewportTop,
      scrollTop: container.scrollTop,
    };
    item.focus({ preventScroll: true });
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      item.animate?.([{ backgroundColor: 'rgba(201, 100, 66, .2)' }, { backgroundColor: 'transparent' }], 1400);
    }
  }, [showTimelineNotice, syncBottomState, t]);

  React.useLayoutEffect(() => {
    if (pendingJump.current && !isLoading && page) {
      jumpToMessage(pendingJump.current);
      pendingJump.current = undefined;
    }
  }, [isLoading, jumpToMessage, page]);

  const personalChoiceMessages=presentation==='personal-agent'?displayMessages:EMPTY_PERSONAL_CHOICE_MESSAGES;
  const renderMessage = useCallback((message: Message, turnGrouped = false, continuation = false) => presentation === 'personal-agent' ? (
    <PersonalAgentMessage
      key={messageRowKey(message)}
      message={message}
      displayText={message.messageType === 'text' && message.content.startsWith(jevActionPrefix)
        ? displayJevUserMessage(message.content, personalChoiceTranscript(personalChoiceMessages.slice(0, personalChoiceMessages.indexOf(message)))) ?? t('personalPendingUnavailable')
        : undefined}
      onRetry={onRetryPersonalMessage}
      onOpenFile={onOpenWorkspaceFile}
      canInteract={canUseRetainedRoomAccess}
    />
  ) : (
    <MessageItem
      key={turnGrouped ? undefined : messageRowKey(message)}
      message={message}
      pairedToolResult={message.messageType === 'tool_call' && message.toolCallId
        ? toolResultPairing.resultByCallId.get(message.toolCallId)
        : undefined}
      roomPermissions={roomPermissions}
      senderRole={message.clientId === roomCreatorId
        ? 'owner'
        : roleMemberByClientId.get(message.clientId)?.role ?? null}
      senderDisplayId={roleMemberByClientId.get(message.clientId)?.displayId}
      aiRequestRoomKind={aiRequestRoomKind}
      onStartEdit={handleOpenEditModal}
      onDeleteMessage={handleOpenDeleteModal}
      onSetReaction={handleSetReaction}
      onEditQueuedMessage={handleOpenEditModal}
      onSteerQueuedMessage={handleSteerQueuedMessage}
      onCancelQueuedMessage={handleCancelQueuedMessage}
      onRefreshAI={handleRefreshAI}
      onRetryDelivery={handleRetryDelivery}
      onReply={onReply}
      onUserAction={handleUserAction}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
      workspaceRoot={workspaceRoot}
      turnGrouped={turnGrouped}
      continuesSender={continuation}
      onJumpToMessage={jumpToMessage}
      isInteractionDisabled={!canUseRetainedRoomAccess}
      ensureRoomOperationReady={ensureRoomOperationReady}
    />
  ), [t, jumpToMessage, personalChoiceMessages, presentation, aiRequestRoomKind, canUseRetainedRoomAccess, ensureRoomOperationReady,
    handleCancelQueuedMessage, handleOpenDeleteModal, handleOpenEditModal, handleRefreshAI, handleRetryDelivery,
    handleSetReaction, handleSteerQueuedMessage, handleUserAction, onRetryPersonalMessage, onOpenWorkspaceFile, onReply,
    roleMemberByClientId, roomCreatorId, roomPermissions, toolResultPairing.resultByCallId, workspaceRoot]);
  const renderAgentMessage = useCallback((message: Message) => renderMessage(message, true), [renderMessage]);

  const cost = (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-[#5e5d59] dark:text-[#b0aea5]">
      <Icon icon="lucide:coins" className="size-3.5" />
      {t('sessionCost')}: {sessionCostUsd !== null ? formatUsdCost(sessionCostUsd)
        : isSessionCostUnavailable ? t('costUnavailable') : <span>{t('loadingSessionCost')}</span>}
    </span>
  );
  return (
    <>
      {presentation === 'chat' && (headerActionsContainer ? createPortal(cost, headerActionsContainer) : <div className="hidden xl:block">{cost}</div>)}
      <Modal isOpen={exportOpen} onClose={() => setExportOpen(false)} size="xs" placement="center">
        <ModalContent>
          <ModalHeader>{t('exportChat')}</ModalHeader>
          <ModalBody className="pb-5">
            {isExporting ? (
              <div role="status" aria-busy="true" className="flex items-center gap-2">
                <Icon icon="lucide:loader-circle" className="animate-spin" />{t('exportingChat')}
              </div>
            ) : (
              <>
                <Button className="justify-start" variant="flat" isDisabled={!canUseRetainedRoomAccess} startContent={<Icon icon="lucide:file-code-2" />} onPress={handleExportHtml}>
                  {t('exportHtml')}
                </Button>
                <Button className="justify-start" variant="flat" isDisabled={!canUseRetainedRoomAccess} startContent={<Icon icon="lucide:archive" />} onPress={handleExportZip}>
                  {t('exportZip')}
                </Button>
              </>
            )}
          </ModalBody>
        </ModalContent>
      </Modal>
      {settingsCostContainer && createPortal(cost, settingsCostContainer)}
      {timelineNotice && (
        <div className="absolute right-3 top-3 z-20 max-w-[calc(100%-1.5rem)]">
          <div
            role={timelineNotice.tone === 'error' ? 'alert' : 'status'}
            aria-atomic="true"
            className={`max-w-full rounded-lg border px-2.5 py-1.5 text-xs shadow-sm backdrop-blur ${timelineNotice.tone === 'error'
              ? 'border-danger-300 bg-danger-50 text-danger-700 dark:border-danger-700 dark:bg-danger-950/90 dark:text-danger-200'
              : 'border-success-300 bg-success-50 text-success-700 dark:border-success-700 dark:bg-success-950/90 dark:text-success-200'}`}
          >
            {timelineNotice.message}
          </div>
        </div>
      )}
      <div
        data-testid="message-list-shell"
        className={`flex h-full min-h-0 w-full flex-col overflow-hidden ${presentation==='personal-agent'?'bg-transparent':'bg-[#f5f4ed] dark:bg-[#141413]'}`}
      >
        {presentation === 'code-agent' && codeAgentRoom && (
          <CodeAgentWorkspacePanel
            room={codeAgentRoom}
            messages={messages}
            mode={codeAgentMode}
            availableModes={codeAgentAvailableModes}
            availableBackends={codeAgentAvailableBackends}
            backend={codeAgentBackend}
            canSwitchMode={codeAgentAvailableModes.length > 1 && canManageCodeAgentMode}
            canSwitchBackend={canManageCodeAgentMode}
            onModeChange={onCodeAgentModeChange}
            onBackendChange={onCodeAgentBackendChange}
            sessionCostUsd={sessionCostUsd}
            isSessionCostUnavailable={isSessionCostUnavailable}
            isRoomSessionReady={isRoomSessionReady}
            workspaceSnapshot={workspaceSnapshot}
            isRefreshingWorkspace={isWorkspaceRefreshing}
            workspaceRefreshError={workspaceRefreshError}
            onRefreshWorkspace={isRoomSessionReady ? refreshWorkspaceSnapshot : undefined}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onOpenWorkspaceArtifact={onOpenWorkspaceArtifact}
            reviewComments={reviewComments}
            onAddReviewComment={onAddReviewComment}
            onRemoveReviewComment={onRemoveReviewComment}
          />
        )}
        <div
          id={scrollContainerId}
          data-testid="message-list-scroll"
          ref={containerRef}
          role="log"
          aria-label={t('messageLog')}
          aria-live={isMessageLogLive && !page ? 'polite' : 'off'}
          aria-relevant="additions"
          aria-busy={isLoading}
          className={`relative flex min-h-0 w-full flex-1 flex-col overflow-y-auto ${presentation==='personal-agent'?'px-0':'px-3'} pt-3`}
          onScroll={handleScroll}
        >
          <div ref={contentRef} data-testid="message-list-content" className="flex min-h-full shrink-0 flex-col">
            {hasMoreMessages && (
              <div
                ref={historyLoadSentinelRef}
                data-testid="history-load-sentinel"
                className="mb-3 flex min-h-6 items-center justify-center"
                role={isLoadingMore ? 'status' : undefined}
                aria-live="polite"
              >
                {historyPageFailed && (
                  <button
                    type="button"
                    disabled={!isRoomSessionReady}
                    className="inline-flex min-h-9 items-center gap-1.5 px-3 text-sm text-default-600"
                    onClick={() => handleLoadMore(true)}
                  >
                    <Icon icon="lucide:refresh-cw" className="h-4 w-4" />
                    {t('loadMoreHistory')}
                  </button>
                )}
                {isLoadingMore && (
                  <>
                    <Icon icon="lucide:loader-circle" className="mr-1.5 h-4 w-4 animate-spin text-[#c96442] dark:text-[#d97757]" />
                    <span className="text-xs font-medium text-[#5e5d59] dark:text-[#b0aea5]">{t('loadingMore')}</span>
                  </>
                )}
              </div>
            )}
            {isLoading && messages.length === 0 && (
              <div className="flex min-h-[220px] flex-1 items-center justify-center">
                <Icon icon="lucide:loader-circle" className="h-6 w-6 animate-spin text-[#c96442] dark:text-[#d97757]" />
              </div>
            )}
            {!isLoading && messages.length === 0 && presentation === 'personal-agent' && (
              <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-6">
                <div className="divide-y divide-divider">
                  {([
                    {icon:ChartNoAxesCombined, label:'personalChatWatchWebsite', tab:'goals'},
                    {icon:NotebookPen, label:'personalAgentPersonalityMemory', tab:'memory'},
                  ] as const).map(({icon: ActionIcon,label,tab}) => <button key={tab} type="button" disabled={!onOpenPersonalWorkspace} onClick={()=>onOpenPersonalWorkspace?.(tab)}
                    className="flex min-h-12 w-full items-center gap-3 px-1 py-3 text-left text-sm hover:bg-content2 focus-visible:outline-secondary disabled:opacity-50">
                    <ActionIcon size={18} className="shrink-0 text-secondary" aria-hidden="true"/>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(label)}</span>
                    <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden="true"/>
                  </button>)}
                  <details className="group">
                    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-1 text-sm text-default-600 hover:bg-content2 focus-visible:outline-secondary [&::-webkit-details-marker]:hidden">
                      {t('personalChatExamples')}
                      <ChevronDown size={16} className="shrink-0 group-open:rotate-180" aria-hidden="true"/>
                    </summary>
                    {[
                      {label:'personalChatHackerNews', prompt:'Check out Hacker News for cool stuff'},
                      {label:'personalChatSummarize', prompt:'Summarize copilotkit.ai'},
                    ].map(({label,prompt}) => <button key={label} type="button" disabled={!canUseRetainedRoomAccess || !onSendPersonalPrompt} onClick={()=>onSendPersonalPrompt?.(prompt)}
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-1 text-left text-sm hover:bg-content2 focus-visible:outline-secondary disabled:opacity-50">
                      {t(label)}
                      <Send size={16} className="shrink-0 text-secondary" aria-hidden="true"/>
                    </button>)}
                  </details>
                </div>
              </div>
            )}
            {!isLoading && messages.length === 0 && presentation !== 'personal-agent' && (
              <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center text-center">
                <Icon icon="lucide:message-circle" className="mb-3 h-8 w-8 text-[#5e5d59] dark:text-[#8f8d86]" />
                <p className="font-serif text-lg font-medium text-[#141413] dark:text-[#faf9f5]">{t('noMessages')}</p>
              </div>
            )}
            {!isLoading && messages.length > 0 && (
              <div ref={timelineRef} className="roomtalk-timeline flex flex-col space-y-2">
                {timelineItems.map((item, index) => {
                  const previous = timelineItems[index - 1];
                  const first = item.kind === 'message' ? item.message : item.messages[0];
                  if (presentation === 'personal-agent') {
                    return item.kind === 'message' ? renderMessage(item.message) : (
                      <React.Fragment key={`turn:${item.turn.id}`}>
                        {onOpenPersonalTask && continuationTurnId === item.turn.id &&
                          <button type="button" className="flex min-h-11 items-center gap-2 text-sm text-secondary" disabled={!canUseRetainedRoomAccess} onClick={onOpenPersonalTask}>
                            <ListChecks size={16} aria-hidden="true"/>{t('personalTaskDetail')}
                          </button>}
                        <PersonalAgentTurn clientId={clientId} transcript={personalChoiceMessages} busy={room?.codeAgentStatus==='running'} onChoice={onSendPersonalChoice} onOpenWorkspace={onOpenPersonalWorkspace} canInteract={canUseRetainedRoomAccess} turn={item.turn} messages={item.messages} desktopSteps={desktopSteps.filter(step=>step.turnId===item.turn.id)} liveDesktopStepId={desktopSteps.at(-1)?.id} onOpenComputer={onOpenPersonalComputer} renderMessage={renderMessage} />
                      </React.Fragment>
                    );
                  }
                  const showTime = startsTimeGroup(previous, item);
                  return (
                    <React.Fragment key={item.kind === 'message' ? messageRowKey(item.message) : `turn:${item.turn.id}`}>
                      {showTime && (
                        <time dateTime={first.timestamp} className="my-1 self-center rounded-md bg-black/[0.045] px-2 py-0.5 text-[12px] leading-4 text-[#67655f] dark:bg-white/[0.07] dark:text-[#c3c2bb]">
                          {formatTime(first.timestamp, i18n?.language)}
                        </time>
                      )}
                      {item.kind === 'message' ? renderMessage(item.message, false, !showTime && continuesSender(previous, item.message)) : (
                        <AgentTurnItem
                          turn={item.turn}
                          messages={item.messages}
                          renderAgentMessage={renderAgentMessage}
                          renderStandaloneMessage={renderMessage}
                          onRestoreCheckpoint={roomPermissions?.canManageRoom ? handleRestoreAgentCheckpoint : undefined}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
            {page?.hasNewer && (
              <button className="min-h-11 self-center text-sm text-default-600" disabled={Boolean(loading)} onClick={() => void load('after', true)}>
                {t(failed === 'after' ? 'retry' : loading === 'after' ? 'loading' : 'loadMore')}
              </button>
            )}
            <div
              aria-hidden="true"
              data-testid="message-list-scroll-end-inset"
              className="flex-shrink-0"
              style={{ height: bottomInsetPx }}
            />
            <div ref={messagesEndRef} />
          </div>
        </div>
        {presentation !== 'chat' && (continuationStatus || pendingQueueMessages.length > 0) && (
          <div
            data-testid="code-agent-pending-queue"
            className="z-20 flex max-h-[40%] flex-shrink-0 flex-col gap-2 overflow-y-auto bg-background/95 px-3 pb-2 pt-3 backdrop-blur"
          >
            {presentation === 'personal-agent' && <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-default-500">
              {pendingQueueMessages.length > 0 && <span>{t('personalQueueUpNext')}</span>}
              {continuationStatus && <span role="status" className="text-secondary">{t(continuationStatus)}</span>}
            </div>}
            {pendingQueueMessages.map(message => {
              if (presentation === 'personal-agent') {
                const text = message.content.startsWith(jevActionPrefix)
                  ? displayJevUserMessage(message.content, personalChoiceTranscript(personalChoiceMessages)) ?? t('personalPendingUnavailable') : message.content;
                return <div key={message.id} className="flex items-center gap-2" data-testid="personal-pending-message">
                  <PersonalQueuedText text={text}/>
                  <button type="button" className="grid size-11 shrink-0 self-end place-items-center rounded-lg text-default-500 hover:bg-content2 disabled:opacity-50"
                    aria-label={t('personalQueueRemove',{message:text})} onClick={()=>void handleCancelQueuedMessage(message.id)}
                    disabled={!canUseRetainedRoomAccess || !roomPermissions?.canPost || message.clientId!==clientId || message.codeAgentQueuedInput?.state!=='queued'}>
                    <X size={16} aria-hidden="true"/>
                  </button>
                </div>;
              }
              return (
              <MessageItem
                key={`pending:${message.id}`}
                message={message}
                roomPermissions={roomPermissions}
                senderRole={message.clientId === (codeAgentRoom || room)?.creatorId
                  ? 'owner'
                  : roleMemberByClientId.get(message.clientId)?.role ?? null}
                senderDisplayId={roleMemberByClientId.get(message.clientId)?.displayId}
                aiRequestRoomKind={aiRequestRoomKind}
                onStartEdit={handleOpenEditModal}
                onDeleteMessage={handleOpenDeleteModal}
                onSetReaction={handleSetReaction}
                onEditQueuedMessage={handleOpenEditModal}
                onSteerQueuedMessage={handleSteerQueuedMessage}
                onCancelQueuedMessage={handleCancelQueuedMessage}
                onRefreshAI={handleRefreshAI}
                onRetryDelivery={handleRetryDelivery}
                onReply={onReply}
                onUserAction={handleUserAction}
                onOpenWorkspaceFile={onOpenWorkspaceFile}
                workspaceRoot={workspaceRoot}
                isInteractionDisabled={!canUseRetainedRoomAccess}
                ensureRoomOperationReady={ensureRoomOperationReady}
              />
              );
            })}
          </div>
        )}
      </div>

      {statusAnnouncement && <span key={statusAnnouncement.id} className="sr-only" role="status" aria-atomic="true">{statusAnnouncement.text}</span>}
      {errorAnnouncement && <span key={errorAnnouncement.id} className="sr-only" role="alert" aria-atomic="true">{errorAnnouncement.text}</span>}

      {/* Render Modals */}
      <DeleteConfirmationModal
        isOpen={isDeleteModalOpen}
        onClose={handleCloseDeleteModal}
        onConfirm={handleConfirmDelete}
        messageContent={messageToDelete?.content ? messageToDelete.content.substring(0, 100) : ''}
      />
      <EditMessageModal
        isOpen={isEditModalOpen}
        onClose={handleCloseEditModal}
        message={messageToEdit?.clientMessageId
          ? messages.find(message => message.clientMessageId === messageToEdit.clientMessageId) ?? messageToEdit
          : messageToEdit}
        onSave={handleSaveEdit}
        onSaveAndAskAI={handleSaveEditAndAskAI}
        showSaveAndAskAI={!messageToEdit?.codeAgentQueuedInput}
      />
      <AppConfirmDialog
        isOpen={pendingOwnershipTransfer !== null}
        title={t('transferOwnership')}
        description={t('confirmTransferToUser', {
          name: pendingOwnershipTransfer?.username?.trim() || pendingOwnershipTransfer?.clientId.slice(-4) || '',
        })}
        confirmLabel={t('transferOwnership')}
        tone="danger"
        isPending={isOwnershipTransferPending}
        onClose={() => {
          if (!isOwnershipTransferPending) setPendingOwnershipTransfer(null);
        }}
        onConfirm={() => void handleConfirmOwnershipTransfer()}
      />
    </>
  );
});

MessageList.displayName = 'MessageList';

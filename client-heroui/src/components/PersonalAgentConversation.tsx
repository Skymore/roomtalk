import type {PersonalWorkspaceOpener} from '../utils/personalToolSteps';
import { PersonalAgentTaskDetailView } from './PersonalAgentTaskDetail';
import { answerPersonalAgentTaskInput } from '../utils/personalAgent';
import React from 'react';
import { Button } from '@heroui/react';
import { ArrowUp, ListChecks, Plus, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MessageList, type MessageListHandle } from './MessageList';
import { getAvatarColor, getAvatarText } from '../utils/userProfile';
import { interruptCodeAgentTurn, queueCodeAgentInput, requestCodeWorkspaceAssetUrl, requestCodeWorkspaceFile, sendMessageAndAskAI, uploadMediaMessage } from '../utils/socket';
import type { MediaKind, Message, Room, RoomPermissions } from '../utils/types';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';
import { apiPath } from '../utils/apiBase';
import { isWorkspaceBrowserPreviewPath, isWorkspaceImagePreviewPath } from '../utils/codeWorkspaceFilePreview';
import { jevActionPrefix } from '../utils/personalChoiceDomain';
import { acknowledgeTextDraft, useRoomTextDraft } from '../hooks/useRoomTextDraft';
import { sameDelivery } from '../utils/messageState';
import { getKeyboardCompositionSnapshot, isConfirmingIMEComposition } from '../utils/keyboardComposition';

// Retain only rooms with an unresolved send or an uploaded attachment.
export type PersonalRoomDelivery = {
  unresolved: Map<string, Message>;
  attachments: { id: string; kind: MediaKind; filename: string }[];
  list: React.RefObject<MessageListHandle>;
  setSending?: (sending: boolean) => void;
  pending?: {
    id: string;
    resolve: (message: Message) => void;
    cancelPreparation?: () => void;
    deletedIds: Set<string>;
    reloaded: boolean;
  };
};

export const PersonalAgentConversation: React.FC<{
  active?: boolean;
  deliveries: Map<string, PersonalRoomDelivery>;
  room: Room; clientId: string; username: string; roomPermissions: RoomPermissions | null;
  isRoomSessionReady: boolean; canUseRetainedRoomAccess: boolean; ensureRoomSessionReady: EnsureRoomSessionReady;
  messageSyncRequestId?: number; onRoomUpdated: (room: Room) => void; onRoomDeleted: (roomId: string) => void;
  onRoomAccessDenied: (roomId: string) => void; onBack: () => void; onComputer:(tab?:'Desktop')=>void;onOpenWorkspace?:PersonalWorkspaceOpener; showError: (message: string) => void;
}> = props => {
  const { t } = useTranslation();
  const { room, clientId, username, ensureRoomSessionReady, showError, deliveries } = props;
  const [delivery] = React.useState<PersonalRoomDelivery>(() => deliveries.get(room.id) ?? {
    unresolved: new Map(), attachments: [], list: React.createRef<MessageListHandle>(),
  });
  const { unresolved, list } = delivery;
  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(!!delivery.pending);
  const [stopping, setStopping] = React.useState(false);
  const [taskOpen,setTaskOpen] = React.useState(false);
  const [attachments, setAttachments] = React.useState(delivery.attachments);
  const editor = React.useRef<HTMLDivElement>(null);
  const composing = React.useRef(false);
  const compositionEndedAt = React.useRef(0);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const mounted = React.useRef(true);
  const restoreDraft = React.useCallback((value: string) => setText(value), []);
  const { saveDraft, beginDraftSend } = useRoomTextDraft(clientId, room.id, editor, restoreDraft, unresolved);
  React.useLayoutEffect(() => {
    mounted.current = true;
    delivery.setSending = setSending;
    return () => {
      mounted.current = false;
      delivery.setSending = undefined;
      // Never submit in the background. An already-dispatched request still
      // owns its original acknowledgement and stays pending across rooms.
      delivery.pending?.cancelPreparation?.();
    };
  }, [delivery]);

  const running = room.codeAgentStatus === 'running';
  const canSend = props.canUseRetainedRoomAccess && Boolean(props.roomPermissions?.canPost && props.roomPermissions?.canUseCodeAgent);
  const releaseIfIdle = React.useCallback(() => {
    if (!delivery.pending && !unresolved.size && !delivery.attachments.length && deliveries.get(room.id) === delivery) deliveries.delete(room.id);
  }, [deliveries, delivery, room.id, unresolved]);
  const updateAttachments = (next: PersonalRoomDelivery['attachments']) => {
    delivery.attachments = next;
    setAttachments(next);
    if (next.length) deliveries.set(room.id, delivery);
    else releaseIfIdle();
  };
  const onDelivery = React.useCallback((messages: Message[], deletedIds?: ReadonlySet<string>) => {
    if (!unresolved.size || deliveries.get(room.id) !== delivery) return;
    // Remember deletes even when the original insert is missing from this page.
    const attempt = delivery.pending;
    if (attempt) {
      if (deletedIds) deletedIds.forEach(id => attempt.deletedIds.add(id));
      else attempt.reloaded = true;
    }
    for (const saved of messages) {
      const id = saved.clientMessageId;
      const local = id && unresolved.get(id);
      if (!local || !sameDelivery(local, saved)) continue;
      unresolved.delete(id);
      // Cached history may have merged the optimistic row before first paint.
      acknowledgeTextDraft(clientId, room.id, [saved]);
      // A replay can confirm and remove an input in the same page, even
      // after its acknowledgement timed out and there is no waiter left.
      if (deletedIds?.has(saved.id)) list.current?.discardOptimisticMessage(local);
      if (attempt?.id === id) attempt.resolve(saved);
    }
    releaseIfIdle();
  }, [clientId, deliveries, delivery, list, releaseIfIdle, room.id, unresolved]);

  const deliver = async (message:Message, retry = false) => {
    const id = message.clientMessageId || message.id;
    const choice = message.content.startsWith(jevActionPrefix);
    // An event can confirm the same delivery before the socket ACK or its timeout.
    const received = new Promise<Message>((resolve, reject) => {
      delivery.pending = {
        id, resolve, deletedIds: new Set(), reloaded: false,
        cancelPreparation: () => reject(new Error(t('errorSendingMessage'))),
      };
    });
    const discard = (recheckHistory = false) => {
      unresolved.delete(id);
      acknowledgeTextDraft(clientId, room.id, [message]);
      list.current?.discardOptimisticMessage(message, recheckHistory);
    };
    setSending(true);
    const sendingMessage: Message = {...message, deliveryStatus:'pending', deliveryError:undefined};
    unresolved.set(id, sendingMessage);
    deliveries.set(room.id, delivery);
    list.current?.addOptimisticMessage(sendingMessage, retry);
    const submit = async () => {
      await ensureRoomSessionReady(room.id);
      if (!mounted.current || deliveries.get(room.id) !== delivery || delivery.pending?.id !== id || !unresolved.has(id)) return;
      delivery.pending.cancelPreparation = undefined;
      const params = {roomId:room.id, content:message.content, username:message.username, avatar:message.avatar,
        clientMessageId:id, imageMessageIds:message.codeAgentImageMessageIds,
        codeAgentMode:'fullAccess' as const, codexPermissionMode:'fullAccess' as const};
      if (running && !choice) return queueCodeAgentInput(params);
      const result = await sendMessageAndAskAI(params);
      if (result.aiError) throw new Error(result.aiError);
      return result.userMessage;
    };
    try {
      const saved = await Promise.race([received, submit()]);
      if (!saved || deliveries.get(room.id) !== delivery) return;
      // A replay can retain the accepted turn after its AI placeholder is gone.
      if (!sameDelivery(message, saved)) throw new Error(t('errorSendingMessage'));
      if (delivery.pending?.deletedIds.has(saved.id)) {
        if (unresolved.has(id)) discard();
        return;
      }
      // A replacement snapshot may precede the insert or already include its
      // deletion. Catch up from that cursor instead of restoring a stale ACK.
      if (delivery.pending?.reloaded && unresolved.has(id)) return discard(true);
      unresolved.delete(id);
      acknowledgeTextDraft(clientId, room.id, [saved]);
      list.current?.replaceOptimisticMessage(id, saved);
      list.current?.scrollToBottom();
    } catch (failure) {
      if (deliveries.get(room.id) !== delivery || !unresolved.has(id)) return;
      const code = failure instanceof Error && 'code' in failure ? failure.code : undefined;
      if (code === 'PERSONAL_INPUT_REMOVED') return discard();
      const key = code === 'PERSONAL_TASK_PAUSED' ? 'personalSendPaused'
        : code === 'PERSONAL_TASK_CANCELLED' ? 'personalSendCancelled'
        : code === 'PERSONAL_TASK_ERROR' ? 'personalSendFailed' : undefined;
      const error = !key && failure instanceof Error ? failure : new Error(t(key ?? 'errorSendingMessage'));
      unresolved.set(id, {...message, deliveryStatus:'failed', deliveryError:error.message});
      list.current?.markOptimisticMessageFailed(id, error.message);
      if (choice) throw error;
    } finally {
      delivery.pending = undefined;
      delivery.setSending?.(false);
      releaseIfIdle();
    }
  };
  const newMessage = (content:string): Message => {
    const id = crypto.randomUUID();
    return {
      id, clientMessageId:id, clientId, roomId:room.id, content, timestamp:new Date().toISOString(), username,
      avatar:{text:getAvatarText(username), color:getAvatarColor(clientId)}, messageType:'text', deliveryAction:'personal',
    };
  };
  const sendChoice = async (content:string, retry = false) => {
    if (running || sending || delivery.pending || !canSend) throw new Error(t('errorSendingMessage'));
    if (retry) {
      const previous = Array.from(unresolved.values()).reverse().find(item =>
        item.deliveryAction === 'personal-choice' && item.deliveryStatus === 'failed' && item.content === content);
      if (!previous || deliveries.get(room.id) !== delivery) throw new Error(t('errorSendingMessage'));
      return deliver(previous, true);
    }
    const message = newMessage(content);
    if (content.startsWith(jevActionPrefix)) message.deliveryAction = 'personal-choice';
    await deliver(message);
  };
  const retry = (message:Message) => {
    if (sending || delivery.pending || !canSend || message.roomId!==room.id || message.clientId!==clientId ||
      message.deliveryStatus!=='failed' || message.messageType!=='text' || !message.clientMessageId) return;
    const failed = unresolved.get(message.clientMessageId);
    if (failed?.deliveryStatus !== 'failed' || deliveries.get(room.id) !== delivery) return;
    void deliver(failed, true).catch(error=>showError(error.message));
  };
  const send = () => {
    if (!text.trim() || sending || delivery.pending || !canSend) return;
    const message = newMessage(text.trim());
    message.codeAgentImageMessageIds = attachments.filter(item => item.kind === 'image').map(item => item.id);
    beginDraftSend(message.id);
    if (editor.current) editor.current.textContent = '';
    setText('');
    updateAttachments([]);
    void deliver(message).catch(error=>showError(error.message));
  };
  const upload = async (files: File[]) => {
    if (!canSend || sending) return;
    setSending(true);
    try {
      await ensureRoomSessionReady(room.id);
      for (const file of files) {
        if (!mounted.current) break;
        const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'file';
        const saved = await uploadMediaMessage({ file, roomId: room.id, kind, filename: file.name, username, avatar: { text: getAvatarText(username), color: getAvatarColor(clientId) } });
        if (mounted.current) updateAttachments([...delivery.attachments, {
          id: saved.id, kind: saved.mediaAsset?.kind ?? kind, filename: saved.mediaAsset?.filename || file.name,
        }]);
      }
    } catch (error) { if (mounted.current) showError(error instanceof Error ? error.message : t('errorSendingMessage')); }
    finally { if (mounted.current) setSending(false); }
  };
  const openFile = async (path: string) => {
    try {
      await ensureRoomSessionReady(room.id);
      if (isWorkspaceBrowserPreviewPath(path) || isWorkspaceImagePreviewPath(path)) {
        const asset = await requestCodeWorkspaceAssetUrl(room.id, path) as { relativeUrl: string };
        if (mounted.current) window.open(apiPath(asset.relativeUrl), '_blank', 'noopener,noreferrer');
      } else {
        const file = await requestCodeWorkspaceFile(room.id, path) as { content: string; encoding: 'utf-8' | 'base64'; truncated: boolean };
        if (!mounted.current) return;
        if (file.truncated) throw new Error(t('personalAgentFileTooLarge'));
        const bytes = file.encoding === 'base64' ? Uint8Array.from(atob(file.content), character => character.charCodeAt(0)) : file.content;
        const url = URL.createObjectURL(new Blob([bytes]));
        const link = document.createElement('a'); link.href = url; link.download = path.split('/').at(-1) || 'download'; link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) { if (mounted.current) showError(error instanceof Error ? error.message : t('personalAgentLoadFailed')); }
  };
  return <section className="flex h-full min-h-0 w-full flex-col bg-background" data-testid="personal-agent-conversation">
    {room.personalAgentThreadKind!=='main' && <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-divider"><p className="min-w-0 flex-1 truncate text-sm font-medium">{room.name}</p><Button isIconOnly size="sm" variant="light" className="size-11" aria-label={t('personalTaskDetail')} onPress={()=>setTaskOpen(true)}><ListChecks/></Button></header>}
    <div className="relative flex min-h-0 flex-1 flex-col pt-4">
      {props.active !== false && <MessageList key={room.id} ref={list} roomId={room.id} room={room} currentRoom={room} presentation="personal-agent"
        onSendPersonalChoice={canSend && !sending ? sendChoice : undefined}
        onSendPersonalPrompt={canSend && !sending && !running ? content=>void sendChoice(content).catch(error=>showError(error.message)) : undefined}
        onRetryPersonalMessage={canSend && !sending ? retry : undefined}
        onOpenPersonalWorkspace={props.onOpenWorkspace} onOpenPersonalComputer={()=>props.onComputer('Desktop')}
        onPersonalDelivery={onDelivery}
        initialPersonalDeliveries={Array.from(unresolved.values())}
        onOpenPersonalTask={room.personalAgentThreadKind==='main' ? ()=>setTaskOpen(true) : undefined}
        roomPermissions={props.roomPermissions} isRoomSessionReady={props.isRoomSessionReady} canUseRetainedRoomAccess={props.canUseRetainedRoomAccess}
        ensureRoomSessionReady={ensureRoomSessionReady} messageSyncRequestId={props.messageSyncRequestId} onRoomUpdated={props.onRoomUpdated}
        onRoomDeleted={props.onRoomDeleted} onRoomAccessDenied={props.onRoomAccessDenied} onOpenWorkspaceFile={path => void openFile(path)} />}
    </div>
    <div className="mx-auto w-full max-w-3xl shrink-0 pb-1.5 pt-2">
      {attachments.length > 0 && <div className="mb-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto">{attachments.map(item => <span key={item.id} className="flex max-w-full items-center rounded-lg bg-default-100 pl-3 text-xs"><span className="truncate">{item.filename || t('attachment')}</span><button type="button" className="grid size-10 shrink-0 place-items-center" aria-label={t('remove')} onClick={() => updateAttachments(attachments.filter(entry => entry.id !== item.id))}><X size={16} /></button></span>)}</div>}
      <div className="flex items-end gap-2 rounded-xl border border-default-300 bg-content1 p-1.5 focus-within:border-secondary">
        <input ref={fileInput} type="file" multiple className="hidden" onChange={event => { void upload(Array.from(event.target.files || [])); event.target.value = ''; }} />
        <Button isIconOnly variant="light" radius="full" aria-label={t('personalAgentAttach')} isDisabled={!canSend || sending} onPress={() => fileInput.current?.click()}><Plus className="h-5 w-5" /></Button>
        <div ref={editor} contentEditable={canSend} role="textbox" aria-label={t('personalAgentMessageInput')} aria-multiline="true" data-testid="message-editor" data-placeholder={t('personalAgentMessagePlaceholder')}
          className="max-h-40 min-h-10 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-1 py-2 text-sm outline-none empty:before:pointer-events-none empty:before:text-default-400 empty:before:content-[attr(data-placeholder)]"
          onInput={event => { const value = event.currentTarget.innerText; setText(value); saveDraft(value); }}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => {
            composing.current = false;
            compositionEndedAt.current = Date.now();
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey) return;
            if (isConfirmingIMEComposition(getKeyboardCompositionSnapshot(event, composing.current, compositionEndedAt.current))) return;
            event.preventDefault();
            send();
          }} />
        {running && <Button isIconOnly radius="full" color="secondary" aria-label={t('personalAgentStop')} isLoading={stopping} isDisabled={!canSend} onPress={() => { setStopping(true); void ensureRoomSessionReady(room.id).then(() => interruptCodeAgentTurn(room.id)).catch(error => showError(error.message)).finally(() => { if (mounted.current) setStopping(false); }); }}><Square className="h-4 w-4 fill-current" /></Button>}
        {(!running || text.trim()) && <Button isIconOnly radius="full" color="secondary" aria-label={t('sendMessage')} isLoading={sending} isDisabled={!canSend || !text.trim()} onPress={() => void send()}><ArrowUp className="h-5 w-5" /></Button>}
      </div>
    </div>
    <PersonalAgentTaskDetailView clientId={clientId} roomId={room.id} isOpen={taskOpen} onClose={()=>setTaskOpen(false)} onSubmit={async(request,answer)=>{
      if(!canSend)throw new Error(t('errorSendingMessage'));
      await ensureRoomSessionReady(room.id);
      await answerPersonalAgentTaskInput(clientId,room.id,request.id,answer);
    }} onAnswered={()=>list.current?.scrollToBottom()} />
  </section>;
};

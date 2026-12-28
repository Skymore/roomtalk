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
import type { Message, Room, RoomPermissions } from '../utils/types';
import type { EnsureRoomSessionReady } from '../utils/roomSessionController';
import { apiPath } from '../utils/apiBase';
import { isWorkspaceBrowserPreviewPath, isWorkspaceImagePreviewPath } from '../utils/codeWorkspaceFilePreview';
import { jevActionPrefix } from '../utils/personalChoiceDomain';
import { acknowledgeTextDraft, useRoomTextDraft } from '../hooks/useRoomTextDraft';
import { sameDelivery } from '../utils/messageState';

export const PersonalAgentConversation: React.FC<{
  active?: boolean;
  room: Room; clientId: string; username: string; roomPermissions: RoomPermissions | null;
  isRoomSessionReady: boolean; canUseRetainedRoomAccess: boolean; ensureRoomSessionReady: EnsureRoomSessionReady;
  messageSyncRequestId?: number; onRoomUpdated: (room: Room) => void; onRoomDeleted: (roomId: string) => void;
  onRoomAccessDenied: (roomId: string) => void; onBack: () => void; onComputer:(tab?:'Desktop')=>void;onOpenWorkspace?:PersonalWorkspaceOpener; showError: (message: string) => void;
}> = props => {
  const { t } = useTranslation();
  const { room, clientId, username, ensureRoomSessionReady, showError } = props;
  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  const [taskOpen,setTaskOpen] = React.useState(false);
  const [attachments, setAttachments] = React.useState<Message[]>([]);
  const list = React.useRef<MessageListHandle>(null);
  const editor = React.useRef<HTMLDivElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const mounted = React.useRef(true);
  const restoreDraft = React.useCallback((value: string) => setText(value), []);
  const { saveDraft, beginDraftSend } = useRoomTextDraft(clientId, room.id, editor, restoreDraft);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const running = room.codeAgentStatus === 'running';
  const canSend = props.canUseRetainedRoomAccess && Boolean(props.roomPermissions?.canPost && props.roomPermissions?.canUseCodeAgent);
  const failedChoice = React.useRef<{content:string;id:string}>();
  // Keep only unresolved sends in this conversation while other tabs unmount its message list.
  const outbox = React.useRef(new Map<string, Message>());
  const pending = React.useRef<{message:Message; resolve:(message:Message)=>void; deletedIds:Set<string>; reloaded:boolean}>();
  const onDelivery = React.useCallback((messages: Message[], deletedIds?: ReadonlySet<string>) => {
    if (!outbox.current.size) return;
    // A replay can include both the insert and the deletion. Only the ACK still has the server ID.
    const attempt = pending.current;
    if (attempt) {
      if (deletedIds) deletedIds.forEach(id => attempt.deletedIds.add(id));
      else attempt.reloaded = true;
    }
    for (const saved of messages) {
      const id = saved.clientMessageId;
      const local = id && outbox.current.get(id);
      if (!local || !sameDelivery(local, saved)) continue;
      outbox.current.delete(id);
      if (pending.current?.message.clientMessageId === id) pending.current.resolve(saved);
    }
  }, []);

  const deliver = async (message:Message, retry = false) => {
    const id = message.clientMessageId || message.id;
    const choice = message.content.startsWith(jevActionPrefix);
    // An event can confirm the same delivery before the socket ACK or its timeout.
    const received = new Promise<Message>(resolve => {
      pending.current = {message, resolve, deletedIds: new Set(), reloaded: false};
    });
    const discard = (recheckQueue = false) => {
      outbox.current.delete(id);
      acknowledgeTextDraft(clientId, room.id, [message]);
      list.current?.discardOptimisticMessage(message, recheckQueue);
    };
    setSending(true);
    const sendingMessage: Message = {...message, deliveryStatus:'pending', deliveryError:undefined};
    outbox.current.set(id, sendingMessage);
    list.current?.addOptimisticMessage(sendingMessage, retry);
    const submit = async () => {
      await ensureRoomSessionReady(room.id);
      if (!mounted.current || pending.current?.message !== message) return;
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
      if (!saved) return;
      // A replay can retain the accepted turn after its AI placeholder is gone.
      if (!sameDelivery(message, saved)) throw new Error(t('errorSendingMessage'));
      if (pending.current?.deletedIds.has(saved.id)) return discard();
      // A replacement snapshot may be newer than the queued ACK, or precede its insert.
      // Catch up from that cursor instead of restoring a possibly removed queue entry.
      if (pending.current?.reloaded && saved.codeAgentQueuedInput && outbox.current.has(id)) return discard(true);
      outbox.current.delete(id);
      acknowledgeTextDraft(clientId, room.id, [saved]);
      list.current?.replaceOptimisticMessage(id, saved);
      list.current?.scrollToBottom();
    } catch (failure) {
      const code = failure instanceof Error && 'code' in failure ? failure.code : undefined;
      if (code === 'PERSONAL_INPUT_REMOVED') return discard();
      const key = code === 'PERSONAL_TASK_PAUSED' ? 'personalSendPaused'
        : code === 'PERSONAL_TASK_CANCELLED' ? 'personalSendCancelled'
        : code === 'PERSONAL_TASK_ERROR' ? 'personalSendFailed' : undefined;
      const error = !key && failure instanceof Error ? failure : new Error(t(key ?? 'errorSendingMessage'));
      outbox.current.set(id, {...message, deliveryStatus:'failed', deliveryError:error.message});
      list.current?.markOptimisticMessageFailed(id, error.message);
      if (choice) throw error;
    } finally {
      pending.current = undefined;
      if (mounted.current) setSending(false);
    }
  };
  const newMessage = (content:string, id:string = crypto.randomUUID()): Message => ({
    id, clientMessageId:id, clientId, roomId:room.id, content, timestamp:new Date().toISOString(), username,
    avatar:{text:getAvatarText(username), color:getAvatarColor(clientId)}, messageType:'text', deliveryAction:'personal',
  });
  const sendChoice = async (content:string, retry = false) => {
    if (running || sending || pending.current || !canSend) throw new Error(t('errorSendingMessage'));
    const previous = retry && failedChoice.current?.content === content ? failedChoice.current.id : undefined;
    const message = newMessage(content, previous);
    if (content.startsWith(jevActionPrefix)) message.deliveryAction = 'personal-choice';
    try {
      await deliver(message, !!previous);
      failedChoice.current = undefined;
    } catch (error) {
      failedChoice.current = {content, id:message.id};
      throw error;
    }
  };
  const retry = (message:Message) => {
    if (sending || pending.current || !canSend || message.roomId!==room.id || message.clientId!==clientId ||
      message.deliveryStatus!=='failed' || message.messageType!=='text' || !message.clientMessageId) return;
    void deliver(message, true).catch(error=>showError(error.message));
  };
  const send = () => {
    if (!text.trim() || sending || pending.current || !canSend) return;
    const message = newMessage(text.trim());
    message.codeAgentImageMessageIds = attachments.filter(item => item.mediaAsset?.kind === 'image').map(item => item.id);
    beginDraftSend(message.id);
    if (editor.current) editor.current.textContent = '';
    setText('');
    setAttachments([]);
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
        if (mounted.current) setAttachments(previous => [...previous, saved]);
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
      {props.active !== false && <MessageList key={room.id} ref={list} roomId={room.id} room={room} currentRoom={room} presentation="personal-agent" onSendPersonalChoice={sendChoice} onSendPersonalPrompt={canSend && !sending && !running ? content=>void sendChoice(content).catch(error=>showError(error.message)) : undefined} onOpenPersonalWorkspace={props.onOpenWorkspace} onRetryPersonalMessage={retry} onPersonalDelivery={onDelivery} onOpenPersonalComputer={()=>props.onComputer('Desktop')}
        initialPersonalDeliveries={Array.from(outbox.current.values())}
        onOpenPersonalTask={room.personalAgentThreadKind==='main' ? ()=>setTaskOpen(true) : undefined}
        roomPermissions={props.roomPermissions} isRoomSessionReady={props.isRoomSessionReady} canUseRetainedRoomAccess={props.canUseRetainedRoomAccess}
        ensureRoomSessionReady={ensureRoomSessionReady} messageSyncRequestId={props.messageSyncRequestId} onRoomUpdated={props.onRoomUpdated}
        onRoomDeleted={props.onRoomDeleted} onRoomAccessDenied={props.onRoomAccessDenied} onOpenWorkspaceFile={path => void openFile(path)} />}
    </div>
    <div className="mx-auto w-full max-w-3xl shrink-0 pb-1.5 pt-2">
      {attachments.length > 0 && <div className="mb-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto">{attachments.map(item => <span key={item.id} className="flex max-w-full items-center rounded-lg bg-default-100 pl-3 text-xs"><span className="truncate">{item.mediaAsset?.filename || t('attachment')}</span><button type="button" className="grid size-10 shrink-0 place-items-center" aria-label={t('remove')} onClick={() => setAttachments(previous => previous.filter(entry => entry.id !== item.id))}><X size={16} /></button></span>)}</div>}
      <div className="flex items-end gap-2 rounded-xl border border-default-300 bg-content1 p-1.5 focus-within:border-secondary">
        <input ref={fileInput} type="file" multiple className="hidden" onChange={event => { void upload(Array.from(event.target.files || [])); event.target.value = ''; }} />
        <Button isIconOnly variant="light" radius="full" aria-label={t('personalAgentAttach')} isDisabled={!canSend || sending} onPress={() => fileInput.current?.click()}><Plus className="h-5 w-5" /></Button>
        <div ref={editor} contentEditable={canSend} role="textbox" aria-label={t('personalAgentMessageInput')} aria-multiline="true" data-testid="message-editor" data-placeholder={t('personalAgentMessagePlaceholder')}
          className="max-h-40 min-h-10 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-1 py-2 text-sm outline-none empty:before:pointer-events-none empty:before:text-default-400 empty:before:content-[attr(data-placeholder)]"
          onInput={event => { const value = event.currentTarget.innerText; setText(value); saveDraft(value); }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        {running && <Button isIconOnly radius="full" color="secondary" aria-label={t('personalAgentStop')} isLoading={stopping} isDisabled={!canSend} onPress={() => { setStopping(true); void ensureRoomSessionReady(room.id).then(() => interruptCodeAgentTurn(room.id)).catch(error => showError(error.message)).finally(() => { if (mounted.current) setStopping(false); }); }}><Square className="h-4 w-4 fill-current" /></Button>}
        {(!running || text.trim()) && <Button isIconOnly radius="full" color="secondary" aria-label={t('sendMessage')} isLoading={sending} isDisabled={!canSend || !text.trim()} onPress={() => void send()}><ArrowUp className="h-5 w-5" /></Button>}
      </div>
    </div>
    <PersonalAgentTaskDetailView clientId={clientId} roomId={room.id} isOpen={taskOpen} onClose={()=>setTaskOpen(false)} onSubmit={async(request,answer)=>{
      if(!canSend)throw new Error(t('errorSendingMessage'));
      await ensureRoomSessionReady(room.id);
      await answerPersonalAgentTaskInput(clientId,room.id,request.id,answer);
      list.current?.scrollToBottom();
    }} />
  </section>;
};

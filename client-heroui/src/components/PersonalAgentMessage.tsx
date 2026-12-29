import {PersonalInlineTool} from './PersonalInlineTools';
import {readPersonalInlineSteps,type PersonalWorkspaceOpener} from '../utils/personalToolSteps';
import { isPersonalChoicesCall, type PersonalChoiceSender } from '../utils/personalChoiceTranscript';
import {PersonalChoiceCards} from './PersonalChoiceCards';
import {readPersonalTaskSteps} from '../utils/personalTaskSteps';
import {PersonalAgentTaskReceipt} from './PersonalAgentTaskReceipt';
import {DesktopToolCard} from './personalComputer/DesktopToolCard';
import type {PersonalDesktopStep} from '../utils/personalDesktopSteps';
import React from 'react';
import { PersonalAgentBrowserVisits } from './PersonalAgentBrowser';
import { PersonalAgentResults } from './PersonalAgentResults';
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { MarkdownContent } from './MarkdownContent';
import { MessageItem } from './MessageItem';
import type { Message, RoomAgentTurn } from '../utils/types';

export const PersonalAgentMessage: React.FC<{ message: Message; displayText?:string; onRetry?: (message: Message) => void; onOpenFile?: (path: string) => void; canInteract?: boolean }> = ({ message, displayText, onRetry, onOpenFile, canInteract = true }) => {
  const { t } = useTranslation();
  const textId = React.useId();
  if (message.messageType === 'media') return <div className="mx-auto w-full max-w-3xl"><MessageItem message={message} roomPermissions={null} onStartEdit={() => {}} onDeleteMessage={() => {}} onReply={() => {}} isInteractionDisabled={!canInteract} /></div>;
  if (message.messageType !== 'text' && message.messageType !== 'ai') return null;
  if (message.deliveryAction === 'personal-choice' && (message.deliveryStatus === 'pending' || message.deliveryStatus === 'failed')) return null;
  if (!message.content.trim()) return null;
  const own = message.messageType === 'text';
  return <div className={`mx-auto flex w-full max-w-3xl ${own ? 'justify-end' : 'justify-start'}`} data-testid={own ? 'personal-user-message' : 'personal-agent-message'}>
    <div className={`min-w-0 rounded-[22px] px-4 py-[13px] text-base leading-6 ${own ? 'max-w-[85%] rounded-br-[7px] bg-secondary/15' : 'max-w-[95%] rounded-bl-[7px] bg-content2'} ${message.status === 'error' || message.deliveryStatus === 'failed' ? 'border border-danger-200' : ''}`}>
      {own ? <p id={textId} className="whitespace-pre-wrap break-words">{displayText ?? message.content}</p> : <MarkdownContent content={message.content} isStreaming={message.status === 'streaming'} onOpenWorkspaceFile={onOpenFile} />}
      {message.deliveryStatus === 'pending' && <p className="mt-1 text-xs text-default-500">{t('messageSending')}</p>}
      {message.deliveryStatus === 'failed' && <div className="flex flex-wrap items-center gap-x-2 text-sm text-danger-700 dark:text-danger-300">
        <span className="[overflow-wrap:anywhere]">{message.deliveryError || t('errorSendingMessage')}</span>
        <button type="button" aria-describedby={textId} className="min-h-11 min-w-11 text-start underline disabled:opacity-50" disabled={!canInteract || !onRetry} onClick={() => onRetry?.(message)}>{t('retry')}</button>
      </div>}
      {message.codeAgentQueuedInput?.state === 'queued' && <p className="mt-1 text-xs text-default-500">{t('personalAgentQueued')}</p>}
    </div>
  </div>;
};

export const PersonalAgentTurn: React.FC<{ clientId: string; onOpenWorkspace?:PersonalWorkspaceOpener; transcript?:Message[];busy?:boolean;onChoice?:PersonalChoiceSender;canInteract?: boolean; desktopSteps?:PersonalDesktopStep[];liveDesktopStepId?:string;onOpenComputer?:()=>void;turn: RoomAgentTurn; messages: Message[]; renderMessage: (message: Message) => React.ReactNode }> = ({ clientId, onOpenWorkspace, transcript=[],busy=false,onChoice,canInteract = true, turn, messages, renderMessage, desktopSteps=[],liveDesktopStepId,onOpenComputer }) => {
  const { t } = useTranslation();
  const turnRef = React.useRef<HTMLDivElement>(null);
  const [loadDetails, setLoadDetails] = React.useState(() => turn.status === 'running' || typeof IntersectionObserver === 'undefined');
  // A restored conversation can contain dozens of turns. Load their two
  // optional histories once, just before the reader reaches each turn.
  React.useEffect(() => {
    const row = turnRef.current;
    if (!row || !canInteract || loadDetails) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        setLoadDetails(true);
      }
    }, { root: row.closest('[role="log"]'), rootMargin: '600px 0px' });
    observer.observe(row);
    return () => observer.disconnect();
  }, [canInteract, loadDetails]);
  const answers = messages.filter(message => message.messageType === 'ai' && message.content.trim());
  const inlineSteps=new Map(readPersonalInlineSteps(messages).map(step=>[step.id,step]));
  const tasks=canInteract ? new Map(readPersonalTaskSteps(messages).map(step=>[step.id,step])) : undefined;
  const results=new Map(messages.filter(message=>message.messageType==='tool_result').map(message=>[message.toolCallId,message]));
  return <div ref={turnRef} className="space-y-3" data-testid="personal-agent-turn">
    {messages.map(message=>{
      if(message.messageType==='text' || message.messageType==='media' || message.messageType==='ai')return <React.Fragment key={message.id}>{renderMessage(message)}</React.Fragment>;
      if(message.messageType!=='tool_call')return null;
      const receipt=results.get(message.toolCallId),step=receipt?[message,receipt]:[message];
      const inline=inlineSteps.get(message.id),task=tasks?.get(message.id);
      return <React.Fragment key={task?.roomId ? 'task:'+task.roomId : message.id}>
        {inline && <PersonalInlineTool step={inline} active={turn.status==='running'} open={canInteract?onOpenWorkspace:undefined}/>}
        {isPersonalChoicesCall(message) && <PersonalChoiceCards messages={step} transcript={transcript} threadId={turn.roomId} busy={busy} canInteract={canInteract} send={onChoice}/>}
        {task && <PersonalAgentTaskReceipt clientId={clientId} step={task} active={turn.status==='running'}/>}
      </React.Fragment>;
    })}
    {canInteract && desktopSteps.map(step=><DesktopToolCard key={step.id} clientId={clientId} step={step} live={step.id===liveDesktopStepId} onOpen={onOpenComputer}/>)}
    {canInteract && (loadDetails || turn.status === 'running') && <>
      <PersonalAgentBrowserVisits clientId={clientId} turn={turn} canInteract />
      <PersonalAgentResults clientId={clientId} turn={turn} canInteract />
    </>}
    {turn.status === 'running' && <p className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-2 text-sm text-default-500" role="status"><Icon icon="lucide:ellipsis" className="h-5 w-5 motion-safe:animate-pulse" />{t('personalAgentThinking')}</p>}
    {turn.status === 'error' && answers.length === 0 && <p className="mx-auto max-w-3xl text-sm text-danger" role="alert">{t('personalAgentTaskFailed')}</p>}
    {turn.status === 'cancelled' && <p className="mx-auto max-w-3xl px-4 text-xs text-default-500">{t('personalAgentStopped')}</p>}
  </div>;
};

/*
MIT License

Copyright (c) 2026 OpenMuse contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Ported from OpenMuse IdeasScreen and IdeaCard in agent-ui.tsx (73a7149).
*/
import React from 'react';
import {Button,Spinner,Textarea} from '@heroui/react';
import {ChevronDown,RefreshCw} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import type {usePersonalAgentIdeas} from '../hooks/usePersonalAgentIdeas';
import {HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} from '../utils/accessibility';
import {answerPersonalAgentTaskInput,type PersonalAgentIdea} from '../utils/personalAgent';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
import {PersonalSourceLink} from './PersonalInlineTools';

interface Props {
  clientId: string;
  list: Omit<ReturnType<typeof usePersonalAgentIdeas>, 'receive'|'clear'>;
}

function LocalDraft({text,onClose}:{text:string;onClose:()=>void}) {
  const {t}=useTranslation();
  const [copied,setCopied]=React.useState<boolean>();
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return <div className="grid min-w-0 gap-2 pb-3">
    <Textarea variant="bordered" labelPlacement="outside" label={t('personalTaskLocalDraft')}
      aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} value={text} minRows={2} isReadOnly/>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onPress={()=>void copy()}>{t(copied?'personalResultCopied':'copy')}</Button>
      <Button size="sm" variant="light" onPress={onClose}>{t('close')}</Button>
      {copied===false && <span role="alert" className="text-sm text-danger">{t('copyFailed')}</span>}
    </div>
  </div>;
}

function IdeaCard({idea,decide,onTask}:{
  idea:PersonalAgentIdea;
  decide:Props['list']['decide'];
  onTask:(id:string)=>void;
}) {
  const {t,i18n}=useTranslation();
  const [expanded,setExpanded]=React.useState(false);
  const [editing,setEditing]=React.useState(false);
  const [draft,setDraft]=React.useState<string>();
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState('');
  const editor=React.useRef<HTMLTextAreaElement>(null);
  const descriptionId=React.useId();
  const panelId=React.useId();
  const {source,acceptedRoomId}=idea;
  const plan=idea.automatic && source.kind==='goal';
  const title=plan ? t('personalIdeaPlanTitle',{title:source.title}) : idea.title;
  const prompt=draft ?? idea.prompt;

  React.useLayoutEffect(()=>{
    if(editing) editor.current?.focus();
  },[editing]);

  async function act(instructions?:string) {
    if(busy)return;
    setBusy(true);
    setError('');
    try {
      const roomId=await decide(idea,instructions);
      setDraft(undefined);
      if(roomId) onTask(roomId);
    } catch(failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  if(idea.status!=='new') {
    const keepDraft=draft!==undefined && draft!==idea.prompt && !!draft.trim();
    if(idea.status==='dismissed' && !keepDraft) return null;
    return <article className="border-b border-divider text-sm [overflow-wrap:anywhere]">
      <div className="flex items-center gap-2 py-2">
        <div className="min-w-0 flex-1">
          <h3 id={descriptionId} className="font-medium">{title}</h3>
          {!acceptedRoomId && <span className="text-xs text-default-500">{t(idea.status==='accepted'?'personalIdeaStarted':'personalIdeaDismissed')}</span>}
        </div>
        {idea.status==='accepted' && acceptedRoomId && <Button size="sm" variant="light" color="secondary"
          aria-describedby={descriptionId} onPress={()=>onTask(acceptedRoomId)}>{t('personalIdeaViewTask')}</Button>}
      </div>
      {keepDraft && <LocalDraft text={draft} onClose={()=>setDraft(undefined)}/>}
    </article>;
  }

  return <article className="border-b border-divider text-sm [overflow-wrap:anywhere]" data-testid="personal-idea-card">
    <button type="button" aria-expanded={expanded} aria-controls={expanded?panelId:undefined}
      aria-label={t('personalIdeaOpen',{title})} aria-describedby={!plan && idea.reason ? descriptionId : undefined}
      className="flex w-full items-center gap-3 px-1 py-3 text-left hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
      onClick={()=>setExpanded(!expanded)}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        {!plan && idea.reason && <span id={descriptionId} className="mt-1 block text-default-600">{idea.reason}</span>}
      </span>
      <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-default-500 ${expanded?'rotate-180':''}`}/>
    </button>
    {expanded && <div id={panelId} className="grid min-w-0 gap-4 px-1 pb-4">
      <div className="min-w-0 space-y-1 border-l-2 border-divider pl-3">
        {!plan && source.title && source.title!==title && <p className="font-medium">{source.title}</p>}
        {source.excerpt && source.excerpt!==source.url && <p className="whitespace-pre-wrap text-default-600">{source.excerpt}</p>}
        {source.url && (/^https?:\/\//i.test(source.url) ? <PersonalSourceLink url={source.url}/> : <p>{source.url}</p>)}
        <time dateTime={source.recordedAt} className="block text-xs text-default-500">{new Date(source.recordedAt).toLocaleString(i18n.language)}</time>
      </div>
      {editing ? <Textarea ref={editor} variant="bordered" labelPlacement="outside" label={t('personalIdeaSourceInstructions')}
        aria-label={HEROUI_VISIBLE_LABEL_ARIA_OVERRIDE} value={prompt} isReadOnly={busy} maxLength={16000} minRows={3}
        onValueChange={value=>setDraft(value===idea.prompt?undefined:value)}/>
        : draft!==undefined && <p className="min-w-0 whitespace-pre-wrap">{draft}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button size="sm" color="secondary" isDisabled={busy || !prompt.trim()} onPress={()=>void act(prompt)}>{t('personalIdeaSourceAccept')}</Button>
        <Button size="sm" isDisabled={busy} onPress={()=>setEditing(!editing)}>{t(editing?'personalIdeaKeepEdits':'edit')}</Button>
        <Button size="sm" variant="light" isDisabled={busy} onPress={()=>void act()}>{t('personalIdeaDismiss')}</Button>
      </div>
    </div>}
  </article>;
}

export function PersonalAgentIdeas({clientId,list}:Props) {
  const {t}=useTranslation();
  const [taskId,setTaskId]=React.useState<string>();
  const {ideas,hasMore,busy,error,find,retry,loadMore,decide}=list;
  const pending=ideas.filter(idea=>idea.status==='new');
  const handled=ideas.filter(idea=>idea.status!=='new');
  const allDismissed=ideas.every(idea=>idea.status==='dismissed');
  React.useEffect(()=>{
    if (allDismissed && hasMore && !busy && !error) loadMore();
  },[allDismissed,hasMore,busy,error,loadMore]);
  // A late acceptance must not replace the task the user is already viewing.
  const openTask=(id:string)=>setTaskId(current=>current??id);
  return <section aria-label={t('personalAgentIdeas')} className="[&_button]:min-h-11 [&_button]:rounded-lg">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[23px] font-semibold leading-tight [overflow-wrap:anywhere]">{t('personalAgentIdeas')}</h2>
      <Button size="sm" color="secondary" variant="light" startContent={<RefreshCw size={16} aria-hidden="true"/>}
        isDisabled={busy} onPress={find}>{t('personalIdeaFind')}</Button>
    </div>
    {error && <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert" className="text-danger [overflow-wrap:anywhere]">{error}</p>
      <Button size="sm" variant="light" isDisabled={busy} onPress={retry}>{t('retry')}</Button>
    </div>}
    {allDismissed && !error && (busy || hasMore
      ? <Spinner size="sm" aria-label={t('personalAgentLoading')}/>
      : <p className="hidden text-sm text-default-500 last:block">{t('personalIdeaSourceEmpty')}</p>)}
    {[...pending,...handled].map(idea=><IdeaCard key={idea.id} idea={idea} decide={decide} onTask={openTask}/>)}
    {hasMore && !allDismissed && !error && <Button isDisabled={busy} variant="light" onPress={loadMore}>{t('loadMore')}</Button>}
    {taskId && <PersonalAgentTaskDetailView clientId={clientId} roomId={taskId} isOpen onClose={()=>setTaskId(undefined)}
      onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(clientId,taskId,request.id,answer);}}/>}
  </section>;
}

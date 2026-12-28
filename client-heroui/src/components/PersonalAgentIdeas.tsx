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
import {Button,Textarea} from '@heroui/react';
import {ChevronDown,RefreshCw} from 'lucide-react';
import {useTranslation} from 'react-i18next';
import {acceptPersonalAgentIdea,dismissPersonalAgentIdea,readPersonalAgentIdeas,refreshPersonalAgentIdeas,answerPersonalAgentTaskInput,type PersonalAgentIdea} from '../utils/personalAgent';
import {PersonalAgentTaskDetailView} from './PersonalAgentTaskDetail';
import type {Room} from '../utils/types';

interface Props {
  clientId: string;
  ideas: PersonalAgentIdea[];
  rooms: Room[];
  isConnected: boolean;
  onRoomSelect: (room: Room) => void;
  onIdeasChange: (ideas: PersonalAgentIdea[]) => void;
  onIdeaChange: (idea: PersonalAgentIdea) => void;
  onIdeasAppend: (ideas: PersonalAgentIdea[]) => void;
  showSuccess: (message: string) => void;
  showError: (message: string) => void;
}

const IdeaCard:React.FC<{idea:PersonalAgentIdea;props:Props;onTask:(id:string)=>void}>=({idea,props,onTask})=>{
  const {t}=useTranslation();
  const [expanded,setExpanded]=React.useState(false);
  const [editing,setEditing]=React.useState(false);
  const [prompt,setPrompt]=React.useState(idea.prompt);
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState('');
  async function act(action:'accept'|'dismiss'){
    if(busy)return;setBusy(true);setError('');
    try{if(action==='accept'){const saved=await acceptPersonalAgentIdea(props.clientId,idea,prompt);props.onIdeaChange(saved.idea);onTask(saved.room.id);}else{const saved=await dismissPersonalAgentIdea(props.clientId,idea);props.onIdeaChange(saved.idea);}}
    catch(error){setError(error instanceof Error?error.message:String(error));}finally{setBusy(false);}
  }
  return <article className="border-b border-divider [overflow-wrap:anywhere]" data-testid="personal-idea-card">
    <button type="button" aria-expanded={expanded} aria-label={t('personalIdeaOpen',{title:idea.title})}
      className="flex min-h-11 w-full items-center gap-3 px-1 py-3 text-left text-sm hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary"
      onClick={()=>setExpanded(!expanded)}>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{idea.title}</span>
        {idea.reason && <span className="mt-1 block text-default-600">{idea.reason}</span>}
      </span>
      <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-default-500 ${expanded?'rotate-180':''}`}/>
    </button>
    {expanded && <div className="space-y-4 px-1 pb-4">
      <div className="space-y-1 border-l-2 border-divider pl-3 text-sm">
        <p className="font-medium">{idea.source.title}</p>
        <p className="whitespace-pre-wrap text-default-600">{idea.source.excerpt}</p>
        {idea.source.url && <p className="break-all text-xs text-default-500">{idea.source.url}</p>}
        <time dateTime={idea.source.recordedAt} className="block text-xs text-default-500">{new Date(idea.source.recordedAt).toLocaleString()}</time>
      </div>
      {editing && <Textarea variant="bordered" labelPlacement="outside" label={t('personalIdeaSourceInstructions')} value={prompt} onValueChange={setPrompt} maxLength={16000} minRows={3}/>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" color="secondary" isLoading={busy} isDisabled={!prompt.trim()} onPress={()=>void act('accept')}>{t('personalIdeaSourceAccept')}</Button><Button size="sm" isDisabled={busy} onPress={()=>setEditing(!editing)}>{t(editing?'personalIdeaKeepEdits':'edit')}</Button><Button size="sm" variant="light" isDisabled={busy} onPress={()=>void act('dismiss')}>{t('personalIdeaDismiss')}</Button></div>
    </div>}
  </article>;
};
export const PersonalAgentIdeas:React.FC<Props>=props=>{
  const {t}=useTranslation();
  const [refreshing,setRefreshing]=React.useState(false);
  const [hasMore,setHasMore]=React.useState(props.ideas.length>=50);
  const [error,setError]=React.useState('');
  const [taskId,setTaskId]=React.useState<string>();
  const active=React.useRef(true);React.useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const pending=props.ideas.filter(idea=>idea.status==='new');
  return <section aria-label={t('personalAgentIdeas')} className="[&_button]:min-h-11 [&_button]:rounded-lg">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!pending.length && !refreshing && !error && <p className="text-sm text-default-500">{t('personalIdeaSourceEmpty')}</p>}
      <Button size="sm" color="secondary" variant="light" className="ml-auto min-h-11 rounded-lg" startContent={<RefreshCw size={16} aria-hidden="true"/>} isLoading={refreshing} onPress={()=>{
      if(refreshing)return;setRefreshing(true);setError('');void refreshPersonalAgentIdeas(props.clientId).then(saved=>{if(active.current){props.onIdeasChange(saved.ideas);setHasMore(saved.total>saved.ideas.length);}}).catch(error=>{if(active.current)setError(error.message);}).finally(()=>{if(active.current)setRefreshing(false);});
    }}>{t('personalIdeaFind')}</Button></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {pending.map(idea=><IdeaCard key={idea.id} idea={idea} props={props} onTask={setTaskId}/>)}
    {props.ideas.filter(idea=>idea.status==='accepted').map(idea=>
      <article key={idea.id} className="flex flex-wrap items-center gap-2 border-b border-divider py-2 text-sm [overflow-wrap:anywhere]">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{idea.title}</h3>
          <span className="text-xs text-default-500">{t('personalIdeaStarted')}</span>
        </div>
        {idea.acceptedRoomId && <Button size="sm" variant="light" color="secondary" className="min-h-11 rounded-lg" onPress={()=>setTaskId(idea.acceptedRoomId)}>{t('personalIdeaViewTask')}</Button>}
      </article>)}
    {hasMore && <Button isLoading={refreshing} onPress={()=>{if(refreshing)return;setRefreshing(true);setError('');void readPersonalAgentIdeas(props.clientId,props.ideas.length).then(saved=>{if(active.current){props.onIdeasAppend(saved.ideas);setHasMore(saved.total>props.ideas.length+saved.ideas.length);}}).catch(error=>{if(active.current)setError(error.message);}).finally(()=>{if(active.current)setRefreshing(false);});}}>{t('loadMore')}</Button>}
    {taskId && <PersonalAgentTaskDetailView clientId={props.clientId} roomId={taskId} isOpen onClose={()=>setTaskId(undefined)} onSubmit={async(request,answer)=>{await answerPersonalAgentTaskInput(props.clientId,taskId,request.id,answer);}}/>}
  </section>;
};

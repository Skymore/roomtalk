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

Ported from CopilotKit/OpenMuse 73a714963b57e5cd1747fd3fbc6833e09a36b81a.
*/
import {useId} from 'react';
import {Bookmark,ChevronRight,ExternalLink,FileCheck2,ListChecks,LoaderCircle,Mail,Search,Target} from 'lucide-react';
import {Spinner} from '@heroui/react';
import {useTranslation} from 'react-i18next';
import {z} from 'openmuse-zod';
import type {PersonalInlineStep,PersonalWorkspaceOpener} from '../utils/personalToolSteps';

const errorSchema=z.object({error:z.string()});
const mailSchema=z.object({id:z.string(),threadId:z.string(),sender:z.string(),from:z.string(),to:z.array(z.string()),subject:z.string(),body:z.string(),date:z.string(),unread:z.boolean(),label:z.string(),attachments:z.array(z.string())});
const threadSchema=z.object({messages:z.array(mailSchema),truncated:z.boolean(),connectionId:z.string().trim().min(1).optional()});
const mailSearchSchema=z.object({matches:z.array(z.object({id:z.string()})),truncated:z.boolean()});
const searchSchema=z.object({results:z.array(z.object({url:z.url({protocol:/^https?$/}),title:z.string().nullish()})),warnings:z.array(z.string()),truncated:z.boolean()});
const ErrorNotice=({error}:{error:string})=><p role="alert" className="text-sm text-danger-700 [overflow-wrap:anywhere] dark:text-danger-300">{error}</p>;
const actionClass='flex min-h-11 max-w-full items-center gap-2 rounded-lg text-start text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-secondary disabled:opacity-50';
const statusClass='flex items-center gap-2 text-sm text-default-600 [overflow-wrap:anywhere]';

// OpenMuse mail-tool-card.tsx, adapted from React Native to DOM with the same states and actions.
export function PersonalMailToolCard({step,active,open}:{step:PersonalInlineStep;active:boolean;open?:PersonalWorkspaceOpener}){
  const {t}=useTranslation(),failure=errorSchema.safeParse(step.result),search=step.kind==='mail-search';
  const summary=useId();
  if(failure.success)return <ErrorNotice error={failure.data.error}/>;
  if(step.loading)return <div role="status" className={statusClass}>{active?<Spinner size="sm"/>:<Mail size={16} aria-hidden className="shrink-0"/>}<span>{t(!active?'personalToolMailPaused':search?'personalToolMailSearching':'personalToolMailReading')}</span></div>;
  if(search){
    const parsed=mailSearchSchema.safeParse(step.result);
    if(!parsed.success)return <ErrorNotice error={t('personalToolMailSearchUnreadable')}/>;
    return <div className={statusClass}><Search size={16} aria-hidden className="shrink-0"/><span>{t(parsed.data.matches.length?'personalToolMailFound':'personalToolMailEmpty',{count:parsed.data.matches.length,atLeast:parsed.data.truncated?t('personalToolAtLeast'):''})}</span></div>;
  }
  const parsed=threadSchema.safeParse(step.result);
  if(!parsed.success)return <ErrorNotice error={t('personalToolMailUnreadable')}/>;
  const message=parsed.data.messages.at(-1);
  if(!message)return <p className="text-sm text-default-500">{t('personalToolThreadEmpty')}</p>;
  const {connectionId}=parsed.data;
  return <button type="button" data-testid="personal-mail-tool-card" aria-label={t('personalToolOpenMail')}
    aria-describedby={summary} disabled={!open} onClick={()=>open?.('mail',connectionId?{...message,connectionId}:message)}
    className={`${actionClass} w-full max-w-[440px] bg-content2 p-3 enabled:hover:bg-content3`}>
    <Mail size={17} aria-hidden className="mt-0.5 shrink-0 self-start text-default-600"/>
    <span id={summary} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <span className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span>{message.sender}</span>
        <span className="text-xs font-normal text-default-600">{t('personalToolMailMessages',{count:parsed.data.messages.length})}</span>
      </span>
      <span className="mt-1 block text-[15px] font-semibold">{message.subject}</span>
      <span className="mt-1 line-clamp-2 whitespace-pre-wrap font-normal text-default-600">{message.body}</span>
      {parsed.data.truncated && <span className="mt-1 block text-xs font-normal text-default-600">{t('personalToolMailExcerpt')}</span>}
    </span>
    {open && <ChevronRight size={16} aria-hidden className="shrink-0 text-default-500"/>}
  </button>;
}
export function PersonalSourceLink({url,title}:{url:string;title?:string|null}){
  return <a href={url} target="_blank" rel="noopener noreferrer"
    className="flex min-h-11 w-fit min-w-11 max-w-full items-center gap-1.5 rounded text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary">
    <span className="min-w-0 underline underline-offset-2 [overflow-wrap:anywhere]">{title?.trim() || url}</span>
    <ExternalLink size={14} className="shrink-0 text-default-600" aria-hidden="true"/>
  </a>;
}

// OpenMuse search-tool-card.tsx: deduplicated real URLs, honest stopped/error/empty/truncated states.
export function PersonalSearchToolCard({step,active}:{step:PersonalInlineStep;active:boolean}){
  const {t}=useTranslation(),failure=errorSchema.safeParse(step.result),parsed=searchSchema.safeParse(step.result);
  if(step.savedSearchCount)return <div className={statusClass} data-testid="personal-search-tool-card">
    <FileCheck2 size={16} aria-hidden className="shrink-0"/>
    <span>{step.savedSearchCount===1?t('personalToolSearchSavedToFile'):t('personalToolSearchSavedBatch',{count:step.savedSearchCount})}</span>
  </div>;
  const error=failure.success?failure.data.error:!step.loading && !parsed.success?t('personalToolSearchUnreadable'):'';
  const sources=parsed.success?[...new Map(parsed.data.results.map(source=>[source.url,source])).values()]:[];
  const status=error?'personalToolSearchFailed':step.loading?active?'personalToolSearching':'personalToolSearchStopped'
    :sources.length?'personalToolSourcesFound':'personalToolSourcesEmpty';
  return <div className="max-w-[440px] space-y-1 text-sm [overflow-wrap:anywhere]" data-testid="personal-search-tool-card">
    <div className={statusClass}>
      {step.loading && active?<Spinner size="sm"/>:<Search size={16} aria-hidden className="shrink-0"/>}
      <span>{t(status,{count:sources.length})}</span>
    </div>
    {!step.loading && parsed.success && <>
      {sources.map(source=><PersonalSourceLink key={source.url} url={source.url} title={source.title}/>)}
      {parsed.data.truncated && <p className="text-xs text-default-600">{t('personalToolSearchTruncated')}</p>}
      {[...new Set(parsed.data.warnings)].map(warning=><p key={warning} className="text-xs text-default-600">{warning}</p>)}
    </>}
    {error && <ErrorNotice error={error}/>}
  </div>;
}

// Saved task threads use PersonalAgentTaskReceipt. These tools open an existing view.
export function PersonalServerToolCard({step,active,open}:{step:PersonalInlineStep;active:boolean;open?:PersonalWorkspaceOpener}){
  const {t}=useTranslation();
  const label=t(step.kind==='goal'?'personalAgentGoals':step.kind==='memory'?'personalAgentMemory':'personalToolAgentProgress');
  const tab=step.kind==='goal'?'goals':step.kind==='memory'?'memory':'activity';
  const Glyph=step.kind==='goal'?Target:step.kind==='memory'?Bookmark:ListChecks;
  const busy=step.loading && active;
  const error=errorSchema.safeParse(step.result).data?.error || (step.failed?t('personalToolFailed'):'');
  return <div data-testid="personal-server-tool-card" className="flex max-w-[440px] flex-wrap items-center gap-x-3 [overflow-wrap:anywhere]">
    <button type="button" className={`${actionClass} px-2 enabled:hover:bg-content2`} disabled={!open} aria-busy={busy}
      onClick={()=>step.memoryId ? open?.('memory',step.memoryId) : open?.(tab)}>
      {busy?<LoaderCircle size={17} aria-hidden className="shrink-0 text-secondary motion-safe:animate-spin"/>:<Glyph size={17} aria-hidden className="shrink-0 text-secondary"/>}
      <span>{t('personalToolView',{name:label})}</span>
      {open && <ChevronRight size={16} aria-hidden className="shrink-0 text-default-500"/>}
    </button>
    {error ? <ErrorNotice error={error}/> : step.loading && !active && <span className={statusClass} role="status">{t('personalToolNoResult')}</span>}
  </div>;
}
export function PersonalInlineTool({step,active,open}:{step:PersonalInlineStep;active:boolean;open?:PersonalWorkspaceOpener}){
  if(step.kind==='mail-search' || step.kind==='mail-thread')return <PersonalMailToolCard step={step} active={active} open={open}/>;
  if(step.kind==='search')return <PersonalSearchToolCard step={step} active={active}/>;
  return <PersonalServerToolCard step={step} active={active} open={open}/>;
}

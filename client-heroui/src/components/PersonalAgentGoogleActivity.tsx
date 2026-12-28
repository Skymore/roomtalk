// ActivityScreen port; original MIT notice retained in personalAgentDateTime.ts.
import React from 'react';
import { CalendarDays, ChevronRight, Mail } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PersonalGoogleAction,personalGoogleRequest } from '../utils/personalAgent';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';

interface ActionsResponse {actions:PersonalGoogleAction[]}
interface ActivityResponse {activity:WorkspaceActivity[]}
interface WorkspaceActivity {id:string;title:string;detail:string;date:string;status:string}
export const PersonalAgentGoogleActivity: React.FC<{clientId:string;showError:(message:string)=>void}> = ({clientId,showError}) => {
  const {t} = useTranslation();
  const [actions,setActions] = React.useState<PersonalGoogleAction[]>();
  const [activity,setActivity]=React.useState<WorkspaceActivity[]>([]);
  const [reviewOnly,setReviewOnly] = React.useState(false);
  const [selected,setSelected] = React.useState<string>();
  const version = React.useRef(0);
  const refresh = React.useCallback(async()=>{
    const current = ++version.current;
    try {
      const actionsRequest=personalGoogleRequest<ActionsResponse>(clientId,'/actions');
      const timelineRequest=personalGoogleRequest<ActivityResponse>(clientId,'/activity');
      const [result,timeline]=await Promise.all([actionsRequest,timelineRequest]);
      if (current !== version.current) return;
      setActions(result.actions);setActivity(timeline.activity);
    }
    catch(error) {if (current === version.current) showError(error instanceof Error ? error.message : String(error));}
  },[clientId,showError]);
  React.useEffect(()=>{
    void refresh();
    const visible=()=>{if(!document.hidden)void refresh();};
    const timer=window.setInterval(visible,15000);
    document.addEventListener('visibilitychange',visible);
    return()=>{version.current += 1;window.clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
  const pending = actions?.filter(action=>action.status==='awaiting_review');
  const visible = reviewOnly ? pending : actions;
  return <section>
    <div className="flex flex-wrap gap-x-4 border-b border-divider">
      {[false,true].map(value=><button key={String(value)} type="button" aria-pressed={reviewOnly===value} onClick={()=>setReviewOnly(value)}
        className="min-h-11 border-b-2 border-transparent px-1 text-sm text-default-600 hover:text-foreground aria-pressed:border-secondary aria-pressed:font-semibold aria-pressed:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary">
        {t(value?'personalGoogleNeedsReview':'personalGoogleAllActivity')}{value && pending?.length ? ` · ${pending.length}` : ''}
      </button>)}
    </div>
    <div className="divide-y divide-divider">
      {visible?.map(action=><button key={action.id} type="button" className="flex min-h-11 w-full items-center gap-3 py-3 text-left [overflow-wrap:anywhere]" onClick={()=>setSelected(action.id)}>
        {action.kind==='email.send' ? <Mail size={18} className="shrink-0" aria-hidden="true"/> : <CalendarDays size={18} className="shrink-0" aria-hidden="true"/>}
        <span className="min-w-0 flex-1">
          <span className="block text-sm">{action.title}</span>
          <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-default-600">
            <time>{new Date(action.createdAt).toLocaleString()}</time>
            <span className={action.status==='awaiting_review'?'font-medium text-secondary':''}>{t(`personalGoogleAction_${action.status}`)}</span>
          </span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden="true" />
      </button>)}
    </div>
    {!reviewOnly && activity.length>0 && <>
      <h4 className="mt-4 text-sm font-semibold">{t('personalWorkspaceTimeline')}</h4>
      <div className="divide-y divide-divider">
        {activity.map(item=><article key={item.id} className="space-y-1 py-3 text-sm [overflow-wrap:anywhere]">
          <p>{item.title}</p>
          <p className="whitespace-pre-wrap text-default-600">{item.detail}</p>
          <div className="flex flex-wrap gap-x-2 text-xs text-default-600">
            <time>{new Date(item.date).toLocaleString()}</time>
            <span>{t(`personalGoogleAction_${item.status}`)}</span>
          </div>
        </article>)}
      </div>
    </>}
    {visible?.length===0 && (reviewOnly || !activity.length) && <p className="py-4 text-sm text-default-600">
      {t(reviewOnly?'personalWorkspaceReviewEmpty':'personalWorkspaceTimelineEmpty')}
    </p>}
    {selected && <PersonalAgentGoogleReview clientId={clientId} actionId={selected} onClose={()=>setSelected(undefined)} onDone={()=>void refresh()} />}
  </section>;
};

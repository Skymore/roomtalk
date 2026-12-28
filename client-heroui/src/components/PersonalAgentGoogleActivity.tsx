// ActivityScreen port; original MIT notice retained in personalAgentDateTime.ts.
import React from 'react';
import { CalendarDays, ChevronRight, History, Mail } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PersonalGoogleAction, personalGoogleRequest } from '../utils/personalAgent';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';

interface ActivityLists {
  actions: PersonalGoogleAction[];
  activity: { id: string; title: string; detail: string; date: string; status: string }[];
}

// Keep the two requests independent. A slow timeline must not hold up the
// next account update or make an already loaded receipt disappear.
function useActivityList<K extends keyof ActivityLists>(clientId: string, key: K) {
  const [items, setItems] = React.useState<ActivityLists[K]>();
  const [failed, setFailed] = React.useState(false);
  const version = React.useRef(0);
  const reading = React.useRef(false);
  const refresh = React.useCallback(async () => {
    const current = ++version.current;
    reading.current = true;
    try {
      const result = await personalGoogleRequest<Pick<ActivityLists,K>>(clientId, '/' + key);
      if (current !== version.current) return;
      setItems(result[key]);
      setFailed(false);
    } catch (error) {
      if (current !== version.current) return;
      if ([401,403].includes((error as {status:number}).status)) setItems(undefined);
      setFailed(true);
    } finally {
      if (current === version.current) reading.current = false;
    }
  }, [clientId,key]);
  React.useEffect(() => {
    void refresh();
    const unsubscribe = subscribePersonalAgentUpdates(clientId, refresh);
    const timer = window.setInterval(() => { if (!document.hidden && !reading.current) void refresh(); }, 15000);
    return () => {
      version.current += 1;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [clientId,refresh]);
  return {items,failed,refresh};
}

export const PersonalAgentGoogleActivity: React.FC<{clientId:string}> = ({clientId}) => {
  const {t} = useTranslation();
  const actions = useActivityList(clientId,'actions');
  const timeline = useActivityList(clientId,'activity');
  const [reviewOnly,setReviewOnly] = React.useState(false);
  const [selected,setSelected] = React.useState<string>();
  const filter = React.useRef<HTMLButtonElement>(null);
  const opener = React.useRef<HTMLButtonElement>(null);
  const errorId = React.useId();
  const pending = actions.items?.filter(action => action.status === 'awaiting_review');
  const visible = reviewOnly ? pending : actions.items;
  if (!actions.items?.length && !timeline.items?.length && !actions.failed && !timeline.failed && !reviewOnly && !selected) {
    return actions.items && timeline.items ? null :
      <p role="status" className="py-4 text-sm text-default-500">{t('personalAgentLoading')}</p>;
  }

  const refresh = () => {
    void actions.refresh();
    void timeline.refresh();
  };
  const closeReview = () => {
    const target = opener.current;
    setSelected(undefined);
    refresh();
    // A decision on another device may have removed the original row.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) (target?.isConnected ? target : filter.current)?.focus({preventScroll:true});
    });
  };
  const retry = (label:'personalGoogleActionsFailed'|'personalGoogleTimelineFailed', load:()=>Promise<void>) => <div className="flex items-center gap-3 py-1 text-sm">
    <p id={errorId+label} role="alert" className="min-w-0 flex-1 text-danger [overflow-wrap:anywhere]">{t(label)}</p>
    <button type="button" aria-describedby={errorId+label} className="min-h-11 min-w-11 font-medium text-secondary" onClick={()=>void load()}>{t('retry')}</button>
  </div>;

  return <section>
    <h3 className="mb-1 mt-5 text-base font-semibold">{t('personalTaskReviewsReceipts')}</h3>
    {(reviewOnly || !!actions.items?.length) && <div className="flex flex-wrap gap-x-4 border-b border-divider">
      {[false,true].map(value=><button key={String(value)} ref={reviewOnly===value ? filter : undefined}
        type="button" aria-pressed={reviewOnly===value} onClick={()=>setReviewOnly(value)}
        className="min-h-11 border-b-2 border-transparent px-1 text-sm text-default-600 hover:text-foreground aria-pressed:border-secondary aria-pressed:font-semibold aria-pressed:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary">
        {t(value?'personalGoogleNeedsReview':'personalGoogleAllActivity')}{value && pending?.length ? ' · ' + pending.length : ''}
      </button>)}
    </div>}
    {actions.failed && retry('personalGoogleActionsFailed',actions.refresh)}
    <div className="divide-y divide-divider">
      {visible?.map(action=><button key={action.id} type="button" ref={action.id===selected ? opener : undefined}
        className="flex min-h-11 w-full items-center gap-3 py-3 text-left [overflow-wrap:anywhere] hover:bg-content2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-secondary" onClick={()=>setSelected(action.id)}>
        {action.kind==='email.send' ? <Mail size={18} className="shrink-0" aria-hidden="true"/> : <CalendarDays size={18} className="shrink-0" aria-hidden="true"/>}
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm" title={action.title}>{action.title}</span>
          <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-default-600">
            <time dateTime={action.createdAt}>{new Date(action.createdAt).toLocaleString()}</time>
            <span className={action.status==='awaiting_review'?'font-medium text-secondary':''}>{t(`personalGoogleAction_${action.status}`)}</span>
          </span>
        </span>
        <ChevronRight size={16} className="shrink-0 text-default-500" aria-hidden="true" />
      </button>)}
    </div>
    {reviewOnly && !actions.failed && pending?.length===0 && <p role="status" className="py-4 text-sm text-default-600">{t('personalWorkspaceReviewEmpty')}</p>}
    {!reviewOnly && timeline.failed && retry('personalGoogleTimelineFailed',timeline.refresh)}
    {!reviewOnly && !!timeline.items?.length && <details className="group mt-2" open={actions.failed && !actions.items?.length}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-default-600 [&::-webkit-details-marker]:hidden">
        <History size={16} aria-hidden="true"/>{t('personalWorkspaceTimeline')}
        <ChevronRight size={16} className="ml-auto group-open:rotate-90" aria-hidden="true"/>
      </summary>
      <div className="divide-y divide-divider">
        {timeline.items.map(item=><article key={item.id} className="space-y-1 py-3 text-sm [overflow-wrap:anywhere]">
          <p>{item.title}</p>
          <p className="whitespace-pre-wrap text-default-600">{item.detail}</p>
          <div className="flex flex-wrap gap-x-2 text-xs text-default-600">
            <time dateTime={item.date}>{new Date(item.date).toLocaleString()}</time>
            <span>{t(`personalGoogleAction_${item.status}`)}</span>
          </div>
        </article>)}
      </div>
    </details>}
    {selected && <PersonalAgentGoogleReview clientId={clientId} actionId={selected} onClose={closeReview} onDone={refresh}/>}
  </section>;
};

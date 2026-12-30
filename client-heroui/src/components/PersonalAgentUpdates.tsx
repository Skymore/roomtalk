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

Ported from OpenMuse NotificationsSheet in agent-ui.tsx (73a7149).
*/
import React from 'react';
import { Button, Spinner } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { readPersonalAgentNotifications, markPersonalAgentNotificationRead, type PersonalAgentNotification } from '../utils/personalAgent';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';
import { formatGoalRunTime, type GoalRuns } from '../utils/personalGoalTime';

export const PersonalAgentUpdates: React.FC<{
  clientId: string; mode: 'banner'|'list'; enabled: boolean;
  showEmpty?: boolean;
  goalRuns?: GoalRuns;
  onUnreadChange: (count: number) => void;
  accessLost: (error: unknown) => boolean;
  onTask?: (roomId: string)=>void; onOpenUpdates: ()=>void; showError: (message: string)=>void;
}> = ({clientId,goalRuns,mode,enabled,showEmpty=true,onUnreadChange,accessLost,onTask,onOpenUpdates,showError})=>{
  const {t,i18n}=useTranslation();
  const listId=React.useId();
  const [updates,setUpdates]=React.useState<PersonalAgentNotification[]>([]),[unread,setUnread]=React.useState(0);
  const [hasMore,setHasMore]=React.useState(false);
  const nextOffset=React.useRef(0);
  const [busy,setBusy]=React.useState<string>();
  const [loading,setLoading]=React.useState(true);
  const [failed,setFailed]=React.useState<'refresh'|'more'>();
  const receipts=React.useRef(new Map<string,{readAt?:string;removed:boolean}>());
  const pendingRead=React.useRef<{id:string;roomId?:string;remaining:number;navigate:boolean}>();
  React.useLayoutEffect(()=>{
    // Keep the read receipt, but never let it interrupt a newer question or review.
    if(pendingRead.current && (!enabled || !onTask)) pendingRead.current.navigate=false;
  },[enabled,onTask]);
  const live=React.useRef(true),version=React.useRef(0);
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;version.current += 1;}},[]);
  const refresh=React.useCallback(async(offset=0,background=false)=>{
    if(!enabled)return;
    const current=++version.current;
    if(!background)setLoading(true);
    try {
      const readCount = receipts.current.size;
      // An insertion can shift the page boundary. Advance by rows read, but
      // use the latest version of each notification for both display and receipts.
      const rows=new Map<string,PersonalAgentNotification>();
      let next=offset, page;
      do {
        page=await readPersonalAgentNotifications(clientId,mode==='banner',next);
        if(current!==version.current)return;
        if(!page.notifications.length)break;
        next+=page.notifications.length;
        const pending=pendingRead.current;
        for(const notice of page.notifications){
          rows.set(notice.id,notice);
          // Only this page tells us whether its unread count already
          // reflects the POST. A later page can see a different count.
          if(pending?.id===notice.id){
            if(!notice.roomId)pending.roomId=undefined;
            pending.remaining=Math.max(0,page.unread-(notice.readAt ? 0 : 1));
          }
        }
      } while(!offset && mode==='list' && next<nextOffset.current && next<page.total);
      nextOffset.current=next;
      const more=page.notifications.length>0 && next<page.total;
      setHasMore(more);
      // A refresh of the loaded prefix is not a retry of the missing next page.
      setFailed(previous=>!offset && previous==='more' && more ? 'more' : undefined);
      // Read status survives a late snapshot, but a deleted task never comes
      // back. A receipt must not replace the notification's current target.
      const notices=Array.from(rows.values(),notice=>{
        const receipt=receipts.current.get(notice.id);
        return receipt ? {...notice,readAt:notice.readAt || receipt.readAt,roomId:receipt.removed ? undefined : notice.roomId} : notice;
      }).filter(notice=>mode!=='banner'||!notice.readAt);
      setUpdates(previous=>{
        if(!offset)return notices;
        const merged=new Map(previous.map(item=>[item.id,item]));
        for(const notice of notices)merged.set(notice.id,notice);
        return [...merged.values()];
      });
      // Keep a late background read from restoring a badge just cleared here.
      if (receipts.current.size === readCount) {
        setUnread(page.unread);
        onUnreadChange(page.unread);
      }
    }catch(error){
      if(current===version.current && !accessLost(error)) {
        setFailed(previous=>offset || (background && previous==='more') ? 'more' : 'refresh');
      }
    }
    finally{if(current===version.current)setLoading(false)}
  },[clientId,mode,enabled,onUnreadChange,accessLost]);
  React.useEffect(()=>{
    if(!enabled)return;
    void refresh();
    const visible=async()=>{if(!document.hidden)await refresh(0,true);};
    const timer=window.setInterval(visible,15000);
    const unsubscribe=subscribePersonalAgentUpdates(clientId,visible);
    return()=>{version.current += 1;window.clearInterval(timer);unsubscribe();};
  },[clientId,enabled,refresh]);
  const markRead=async(notice:PersonalAgentNotification,button:Element)=>{
    if(pendingRead.current)return;
    // Reading disables the button. Keep keyboard navigation and the task's
    // return target in this dialog, including when a tap didn't focus the button.
    const dialog=mode==='list' ? button.closest<HTMLElement>('[role="dialog"]') : null;
    dialog?.focus({preventScroll:true});
    const focus=document.activeElement;
    if(notice.readAt)return notice.roomId;
    const pending={id:notice.id,roomId:notice.roomId,remaining:Math.max(0,unread-1),navigate:true};
    pendingRead.current=pending;
    setBusy(notice.id);
    try {
      const {notification}=await markPersonalAgentNotificationRead(clientId,notice.id);
      if(!live.current)return;
      const roomId=pending.roomId && notification.roomId;
      receipts.current.set(notice.id,{readAt:notification.readAt,removed:!roomId});
      setUpdates(previous=>mode==='banner' ? previous.filter(item=>item.id!==notice.id) :
        previous.map(item=>item.id===notice.id ? {...item,readAt:notification.readAt,roomId} : item));
      setUnread(pending.remaining);
      onUnreadChange(pending.remaining);
      // HeroUI keeps the closed inbox mounted during its exit animation.
      if(pending.navigate && (!dialog || (dialog.hasAttribute('data-open') &&
        document.activeElement===focus && !dialog.closest('[aria-hidden="true"]'))))return roomId;
    }catch(error){
      if(!live.current || accessLost(error))return;
      if((error as {status?:number})?.status===404){
        setUpdates(previous=>previous.filter(item=>item.id!==notice.id));
        showError(t('personalPendingUnavailable'));
        void refresh(0,true);
      }else showError(error instanceof Error ? error.message : String(error));
    }
    finally{pendingRead.current=undefined;if(live.current)setBusy(undefined)}
  };
  if(!enabled||(mode==='banner'&&!updates.length))return null;
  if(mode==='list' && showEmpty && !loading && !failed && !updates.length) {
    return <p role="status" className="py-3 text-sm text-default-600">{t('personalNotificationCaughtUp')}</p>;
  }
  const visible=mode==='banner' ? updates.slice(0,1) : updates;
  return <section className="space-y-1" aria-label={t('notifications')}>
    {mode==='list' && <h3 className="flex items-center gap-2 text-sm font-semibold">
      {t('notifications')}
      {unread>0 && <span className="text-xs text-secondary">{t('personalNotificationsUnread',{count:unread})}</span>}
    </h3>}
    {loading&&!updates.length&&<Spinner size="sm" label={t('personalAgentLoading')}/>}
    {mode==='list'&&!loading&&!failed&&!updates.length&&<p className="py-2 text-sm text-default-600">{t('personalNotificationsEmpty')}</p>}
    <div className="divide-y divide-divider">
      {visible.map((notice,index)=>{
        const titleId=`${listId}-title-${index}`;
        const run=notice.roomId ? goalRuns?.get(notice.roomId) : undefined;
        const createdId=`${listId}-created-${index}`;
        return <article key={notice.id} className="flex flex-wrap items-start gap-x-3 gap-y-0.5 py-2.5 text-sm [overflow-wrap:anywhere]" data-testid="personal-update-card">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-baseline gap-2">
              <h4 id={titleId} className="min-w-0 font-medium">{notice.title}</h4>
              {!notice.readAt && <span className="shrink-0 text-xs font-medium text-secondary">{t('personalNotificationNew')}</span>}
            </div>
            {notice.body && <p className="select-text whitespace-pre-wrap text-default-600">
              {notice.kind==='task_error' && notice.body==='Response interrupted.' ? t('personalTaskInterrupted') : notice.body}
            </p>}
            {!run && <time dateTime={notice.createdAt} className="block text-xs text-default-600">{new Date(notice.createdAt).toLocaleString(i18n.language)}</time>}
          </div>
          {notice.readAt && !notice.roomId
            ? <span className="px-1 text-xs text-default-600">{t('personalNotificationRead')}</span>
            : <Button variant="light" color="secondary" className="h-auto min-h-11 min-w-11 max-w-[40%] shrink-0 whitespace-normal rounded-lg px-1 py-1"
              aria-describedby={run ? titleId+' '+createdId : titleId} isDisabled={Boolean(busy)} onPress={event=>{
                void markRead(notice,event.target).then(roomId=>{if(roomId)onTask?.(roomId);});
              }}>
              {t(notice.roomId?'personalUpdateViewTask':'personalUpdateRead')}
            </Button>}
          {run && <div className="flex w-full flex-wrap gap-x-4 text-xs text-default-600">
            <span id={createdId}>{t('personalRunCreated')}{' '}
              <time dateTime={run.createdAt}>{formatGoalRunTime(run.createdAt,i18n.language,run.timeZone)}</time>
            </span>
            {Date.parse(run.createdAt)!==Date.parse(notice.createdAt) && <span>{t('personalRunNotified')}{' '}
              <time dateTime={notice.createdAt}>{formatGoalRunTime(notice.createdAt,i18n.language,run.timeZone)}</time>
            </span>}
          </div>}
        </article>;
      })}
    </div>
    {mode==='banner'&&unread>1&&<Button className="min-h-11 rounded-lg" variant="light" onPress={onOpenUpdates}>{t('personalUpdateMore',{count:unread-1})}</Button>}
    {failed ? <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert" className="text-danger">{t('personalNotificationsLoadFailed')}</p>
      <Button className="min-h-11 rounded-lg" isLoading={loading}
        onPress={()=>void refresh(failed==='more'?nextOffset.current:0)}>{t('retry')}</Button>
    </div> : mode==='list'&&hasMore&&<Button className="min-h-11 rounded-lg" variant="light" isLoading={loading} onPress={()=>void refresh(nextOffset.current)}>{t('loadMore')}</Button>}
  </section>;
};

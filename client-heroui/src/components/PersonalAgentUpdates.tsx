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
import { Icon } from '@iconify/react';
import { useTranslation } from 'react-i18next';
import { readPersonalAgentNotifications, markPersonalAgentNotificationRead, type PersonalAgentNotification } from '../utils/personalAgent';
import type { Room } from '../utils/types';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';

export const PersonalAgentUpdates: React.FC<{
  clientId: string; rooms: Room[]; mode: 'banner'|'list'; enabled: boolean;
  showEmpty?: boolean;
  onUnreadChange: (count: number) => void;
  onRoomSelect?: (room: Room)=>void; onOpenUpdates: ()=>void; showError: (message: string)=>void;
}> = ({clientId,rooms,mode,enabled,showEmpty=true,onUnreadChange,onRoomSelect,onOpenUpdates,showError})=>{
  const {t}=useTranslation();
  const [updates,setUpdates]=React.useState<PersonalAgentNotification[]>([]),[total,setTotal]=React.useState(0),[unread,setUnread]=React.useState(0);
  const [busy,setBusy]=React.useState<string>();
  const [loading,setLoading]=React.useState(true);
  const [failed,setFailed]=React.useState(false);
  const receipts=React.useRef(new Map<string,PersonalAgentNotification>());
  const pendingRead=React.useRef<{id:string;remaining:number;navigate:boolean}>();
  React.useLayoutEffect(()=>{
    // Keep the read receipt, but never let it interrupt a newer question or review.
    if(pendingRead.current && (!enabled || !onRoomSelect)) pendingRead.current.navigate=false;
  },[enabled,onRoomSelect]);
  const live=React.useRef(true),version=React.useRef(0),loaded=React.useRef(50);loaded.current=Math.max(50,updates.length);
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;version.current += 1;}},[]);
  const refresh=React.useCallback(async(offset=0,background=false)=>{
    if(!enabled)return;
    const current=++version.current;
    if(!background)setLoading(true);
    try {
      const readCount = receipts.current.size;
      const found=await readPersonalAgentNotifications(clientId,mode==='banner',offset);
      if(background&&mode==='list')while(current===version.current&&found.notifications.length<loaded.current&&found.notifications.length<found.total){
        const next=await readPersonalAgentNotifications(clientId,false,found.notifications.length);if(!next.notifications.length)break;found.notifications.push(...next.notifications);found.total=next.total;
      }
      if(current!==version.current)return;
      setFailed(false);
      found.notifications=found.notifications.map(notice=>receipts.current.get(notice.id)||notice).filter(notice=>mode!=='banner'||!notice.readAt);
      setUpdates(previous=>offset ? [...previous,...found.notifications.filter(notice=>!previous.some(item=>item.id===notice.id))] : found.notifications);
      setTotal(found.total);
      // Keep a late background read from restoring a badge just cleared here.
      if (receipts.current.size === readCount) {
        // The socket refresh can see our read before the POST returns. In
        // that case its unread count already includes this receipt.
        const pending=pendingRead.current;
        if (pending) {
          const included=found.notifications.some(item=>item.id===pending.id && item.readAt);
          pending.remaining=Math.max(0,found.unread-(included ? 0 : 1));
        }
        setUnread(found.unread);
        onUnreadChange(found.unread);
      }
    }catch{if(current===version.current)setFailed(true);}
    finally{if(current===version.current)setLoading(false)}
  },[clientId,mode,enabled,onUnreadChange]);
  React.useEffect(()=>{
    if(!enabled)return;
    void refresh();
    const visible=async()=>{if(!document.hidden)await refresh(0,true);};
    const timer=window.setInterval(visible,15000);
    const unsubscribe=subscribePersonalAgentUpdates(clientId,visible);
    return()=>{version.current += 1;window.clearInterval(timer);unsubscribe();};
  },[clientId,enabled,refresh]);
  const markRead=async(notice:PersonalAgentNotification,button:Element)=>{
    if(pendingRead.current)return false;
    // Reading disables the button. Keep keyboard navigation and the task's
    // return target in this dialog, including when a tap didn't focus the button.
    const dialog=mode==='list' ? button.closest<HTMLElement>('[role="dialog"]') : null;
    dialog?.focus({preventScroll:true});
    const focus=document.activeElement;
    if(notice.readAt)return true;
    const pending={id:notice.id,remaining:Math.max(0,unread-1),navigate:true};
    pendingRead.current=pending;
    setBusy(notice.id);
    try {const saved=await markPersonalAgentNotificationRead(clientId,notice.id);if(!live.current)return false;
      receipts.current.set(notice.id,saved.notification);
      setUpdates(previous=>mode==='banner' ? previous.filter(item=>item.id!==notice.id) : previous.map(item=>item.id===notice.id ? saved.notification : item));
      setUnread(pending.remaining);
      onUnreadChange(pending.remaining);
      // HeroUI keeps the closed inbox mounted during its exit animation.
      return pending.navigate && (!dialog || (dialog.hasAttribute('data-open') &&
        document.activeElement===focus && !dialog.closest('[aria-hidden="true"]')));
    }catch(error){if(live.current)showError(error instanceof Error ? error.message : String(error));return false;}finally{pendingRead.current=undefined;if(live.current)setBusy(undefined)}
  };
  if(!enabled||(mode==='banner'&&!updates.length))return null;
  const visible=mode==='banner' ? updates.slice(0,1) : updates;
  return <section className="space-y-3" aria-label={t('personalUpdates')}>
    {mode==='list'&&<h3 className="text-sm font-semibold">{t('notifications')}{unread>0 && <span className="ml-2 rounded-full bg-secondary/10 px-2 py-0.5 text-xs text-secondary">{t('personalNotificationsUnread',{count:unread})}</span>}</h3>}
    {loading&&!updates.length&&<Spinner size="sm" label={t('personalAgentLoading')}/>}
    {failed&&<div className="flex flex-wrap items-center gap-2 text-sm"><p role="alert" className="text-danger">{t('personalNotificationsLoadFailed')}</p><Button size="sm" isLoading={loading} onPress={()=>void refresh()}>{t('retry')}</Button></div>}
    {mode==='list'&&showEmpty&&!loading&&!failed&&!updates.length&&<div className="space-y-2 py-8 text-center"><Icon icon="lucide:bell" className="mx-auto h-6 w-6 text-default-400"/><p className="font-medium">{t('personalNotificationCaughtUp')}</p><p className="text-sm text-default-500">{t('personalNotificationEmptyHint')}</p></div>}
    {mode==='list'&&!showEmpty&&!loading&&!failed&&!updates.length&&<p className="text-sm text-default-500">{t('personalNotificationsEmpty')}</p>}
    {visible.map(notice=>{
      const room=rooms.find(value=>value.id===notice.roomId);
      return <article key={notice.id} className={`space-y-2 rounded-[22px] p-5 ${notice.readAt?'bg-content2':'bg-secondary/15'}`} data-testid="personal-update-card">
      <div className="flex items-start justify-between gap-3"><h4 className="break-words font-semibold">{notice.title}</h4>{!notice.readAt && <span className="shrink-0 rounded-full bg-content1/60 px-2 py-1 text-xs dark:bg-black/20">{t('personalNotificationNew')}</span>}</div>
      <p className="whitespace-pre-wrap break-words text-sm text-default-500">{notice.body}</p>
      <time className="block text-xs text-default-500">{new Date(notice.createdAt).toLocaleString()}</time>
      <div className="flex flex-wrap gap-2"><Button size="sm" isDisabled={Boolean(busy || (notice.readAt && !room))} onPress={event=>{void markRead(notice,event.target).then(navigate=>{if(navigate && room)onRoomSelect?.(room);});}}>{t(room?'personalUpdateViewTask':notice.readAt?'personalNotificationRead':'personalUpdateRead')}</Button>
        {mode==='banner'&&unread>1&&<Button size="sm" variant="light" onPress={onOpenUpdates}>{t('personalUpdateMore',{count:unread-1})}</Button>}
      </div>
    </article>})}
    {mode==='list'&&updates.length<total&&<Button variant="light" isLoading={loading} onPress={()=>void refresh(updates.length)}>{t('loadMore')}</Button>}
  </section>;
};

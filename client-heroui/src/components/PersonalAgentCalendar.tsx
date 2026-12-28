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
// CalendarScreen and EventEditor port; original MIT notice retained in personalAgentDateTime.ts.
import React from 'react';
import { Check, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalFooter,ModalHeader,Spinner,Textarea } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { PersonalCalendarChoice,PersonalCalendarEvent,PersonalGoogleAction,PersonalGoogleSource,personalGoogleRequest } from '../utils/personalAgent';
import { localDateTime,zonedInstant } from '../utils/personalAgentDateTime';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import { usePersonalGoogleEditor } from './usePersonalGoogleEditor';

const plusDays = (date:string,days:number) => {const value=new Date(`${date}T12:00:00Z`);value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);};
interface EventFields {
  id?:string;calendarId:string;title:string;startDate:string;startTime:string;endDate:string;endTime:string;
  allDay:boolean;timeZone:string;location:string;description:string;attendees:string;
}
type CalendarList = PersonalGoogleSource & {calendars:PersonalCalendarChoice[]};
type CalendarEditor = EventFields & {source:PersonalGoogleSource; calendarName:string};
function eventFields(event:PersonalCalendarEvent): EventFields {
  const start = event.allDay ? {date:event.start,time:'09:00'} : localDateTime(event.start,event.timeZone);
  const end = event.allDay ? {date:event.end,time:'10:00'} : localDateTime(event.end,event.timeZone);
  return {...event,startDate:start.date,startTime:start.time,endDate:end.date,endTime:end.time,attendees:event.attendees.join(', ')};
}
export const PersonalAgentCalendar: React.FC<{clientId:string}> = ({clientId}) => {
  const {t,i18n} = useTranslation();
  const [date,setDate] = React.useState(()=>localDateTime(new Date().toISOString(),Intl.DateTimeFormat().resolvedOptions().timeZone).date);
  const [list,setList] = React.useState<CalendarList>();
  const calendars = list?.calendars ?? [];
  const [calendarId,setCalendarId] = React.useState('primary');
  const [events,setEvents] = React.useState<PersonalCalendarEvent[]>([]);
  const [all,setAll] = React.useState(false);
  const [busy,setBusy] = React.useState(true);
  const [saving,setSaving] = React.useState(false);
  const [error,setError] = React.useState('');
  const [submitError,setSubmitError] = React.useState('');
  const [retry,setRetry] = React.useState(0);
  const [editing,setEditing] = React.useState<CalendarEditor>();
  const editor = usePersonalGoogleEditor(clientId,editing?.source);
  const notice = editor.notice || (error==='personalGoogleConnectionChanged' ? error : '');
  const editVersion = React.useRef(0);
  const [action,setAction] = React.useState<PersonalGoogleAction>();
  const selected = calendars.find(item=>item.id === calendarId),zone = selected?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const writable = Boolean(list?.connectionId && selected && ['owner','writer'].includes(selected.accessRole));
  const canSubmit = writable && editing?.calendarId === calendarId && editing.source.connectionId === list?.connectionId && editor.ready;
  React.useEffect(()=>{
    let active = true;
    setBusy(true);setList(undefined);setEvents([]);setError('');
    void personalGoogleRequest<CalendarList>(clientId,'/calendars').then(result=>{
      if (!active) return;
      setList(result);
      if (!result.calendars.length) setBusy(false);
      setCalendarId(current=>result.calendars.some(item=>item.id === current) ? current : result.calendars[0]?.id || 'primary');
    }).catch(error=>{if(active){setError(error.status===409?'personalGoogleConnectionChanged':error.message);setBusy(false);}});
    return ()=>{active=false;};
  },[clientId,retry]);
  React.useEffect(()=>{
    if (!list || !selected) return;
    let active = true;setBusy(true);setError('');setEvents([]);
    const connectionChanged = () => {
      setList(undefined);setBusy(false);setError('personalGoogleConnectionChanged');
    };
    void Promise.resolve().then(()=>{
      const query = new URLSearchParams({calendarId,expectedConnectionId:list.connectionId,
        timeMin:zonedInstant(date,'00:00',zone),timeMax:zonedInstant(plusDays(date,all ? 30 : 1),'00:00',zone)});
      return personalGoogleRequest<PersonalGoogleSource & {events:PersonalCalendarEvent[]}>(clientId,`/calendar/events?${query}`);
    }).then(result=>{
      if (!active) return;
      if (!list.connectionId || result.connectionId!==list.connectionId || result.account!==list.account) {
        return connectionChanged();
      }
      setEvents(result.events.filter(event=>event.calendarId===calendarId).sort((a,b)=>a.start.localeCompare(b.start)));
    }).catch(error=>{
      if (!active) return;
      if (error.status===409) return connectionChanged();
      setError(error.message);
    }).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[clientId,list,selected,calendarId,date,all,zone]);
  const conflicts=React.useMemo(()=>{
    if(!editing || editing.source.connectionId!==list?.connectionId || editing.calendarId!==calendarId)return [];
    try{
      const start=Date.parse(editing.allDay?editing.startDate:zonedInstant(editing.startDate,editing.startTime,editing.timeZone));
      const end=Date.parse(editing.allDay?editing.endDate:zonedInstant(editing.endDate,editing.endTime,editing.timeZone));
      return events.filter(item=>item.id!==editing.id && start<Date.parse(item.end) && end>Date.parse(item.start));
    }catch{return [];}
  },[editing,events,list,calendarId]);
  const openEditor = (fields:EventFields, source:PersonalGoogleSource | undefined = list) => {
    if (!source || !selected) return;
    setSubmitError('');
    setEditing({...fields,calendarName:selected.name,source:{connectionId:source.connectionId,account:source.account}});
  };
  const closeEditor = () => {
    editVersion.current++;
    setEditing(undefined);setSaving(false);setSubmitError('');
    if (notice) setRetry(value=>value+1);
  };
  const propose = async (remove = false) => {
    if (!editing || !canSubmit || saving) return;
    const version = ++editVersion.current;
    setSaving(true);setSubmitError('');
    try {
      const data = {calendarId:editing.calendarId,title:editing.title,
        start:editing.allDay ? editing.startDate : zonedInstant(editing.startDate,editing.startTime,editing.timeZone),
        end:editing.allDay ? editing.endDate : zonedInstant(editing.endDate,editing.endTime,editing.timeZone),
        allDay:editing.allDay,timeZone:editing.timeZone,location:editing.location,description:editing.description,
        attendees:editing.attendees.split(/[,;\n]/).map(value=>value.trim()).filter(Boolean),...(editing.id ? {eventId:editing.id} : {})};
      const result = await personalGoogleRequest<{action:PersonalGoogleAction}>(clientId,'/actions','POST',{
        expectedConnectionId:editing.source.connectionId,
        kind:remove ? 'calendar.delete' : editing.id ? 'calendar.update' : 'calendar.create',
        data:remove ? {calendarId:editing.calendarId,eventId:editing.id,title:editing.title} : data,
      });
      if (version===editVersion.current) {setEditing(undefined);setAction(result.action);}
    } catch(error) {
      if (version!==editVersion.current) return;
      if ((error as {status?:number}).status===409) editor.invalidate();
      else setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {if(version===editVersion.current)setSaving(false);}
  };
  const weekStart = plusDays(date,-new Date(`${date}T12:00:00Z`).getUTCDay());
  const newEvent = () => openEditor({calendarId,title:'',startDate:date,startTime:'09:00',endDate:date,endTime:'10:00',allDay:false,timeZone:zone,location:'',description:'',attendees:''});
  return <section className="space-y-3 [overflow-wrap:anywhere] [&_button]:min-h-11">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center">
        <h3 className="mr-2 font-semibold">{new Date(`${date}T12:00:00Z`).toLocaleDateString(i18n.language,{month:'long',year:'numeric',timeZone:'UTC'})}</h3>
        <Button isIconOnly className="min-w-11 rounded-lg" variant="light" aria-label={t('personalGooglePreviousWeek')} onPress={()=>setDate(plusDays(date,-7))}><ChevronLeft size={18}/></Button>
        <Button isIconOnly className="min-w-11 rounded-lg" variant="light" aria-label={t('personalGoogleNextWeek')} onPress={()=>setDate(plusDays(date,7))}><ChevronRight size={18}/></Button>
      </div>
      <Button color="secondary" className="rounded-lg" isDisabled={!writable} onPress={newEvent}>{t('personalGoogleNewEvent')}</Button>
    </div>
    {calendars.length>0 && <div className="flex flex-wrap gap-1">{calendars.map(item=><Button key={item.id} size="sm" aria-pressed={item.id===calendarId}
      className="h-auto max-w-full whitespace-normal rounded-lg py-2 text-left" variant={item.id===calendarId?'flat':'light'}
      startContent={item.id===calendarId && <Check size={16} className="shrink-0" aria-hidden="true"/>} onPress={()=>setCalendarId(item.id)}>
      <span className="min-w-0">{item.name}{!['owner','writer'].includes(item.accessRole) && ` · ${t('personalGoogleReadOnly')}`}</span>
    </Button>)}</div>}
    <div className="grid grid-cols-7 border-y border-divider py-1">{Array.from({length:7},(_,index)=>{
      const day=plusDays(weekStart,index);
      const stamp=new Date(`${day}T12:00:00Z`);
      return <button key={day} type="button" onClick={()=>setDate(day)} aria-pressed={day===date}
        aria-label={stamp.toLocaleDateString(i18n.language,{dateStyle:'full',timeZone:'UTC'})}
        className="flex min-h-11 flex-col items-center rounded-lg py-1 aria-pressed:bg-secondary/10 aria-pressed:font-semibold aria-pressed:text-secondary">
        <span className="text-xs">{stamp.toLocaleDateString(i18n.language,{weekday:'short',timeZone:'UTC'})}</span>
        <span className={day===date?'text-sm underline underline-offset-2':'text-sm'}>{Number(day.slice(-2))}</span>
      </button>;
    })}</div>
    <div className="flex flex-wrap items-center gap-1">
      {[false,true].map(upcoming=><Button key={String(upcoming)} size="sm" variant="light" aria-pressed={all===upcoming}
        className="min-w-11 rounded-lg px-2 aria-pressed:font-semibold aria-pressed:text-secondary aria-pressed:underline aria-pressed:underline-offset-4"
        onPress={()=>setAll(upcoming)}>{t(upcoming ? 'personalGoogleUpcoming' : 'personalGoogleToday')}</Button>)}
      <Button isIconOnly className="ml-auto min-w-11 rounded-lg" variant="light" aria-label={t('refresh')} onPress={()=>setRetry(value=>value+1)}><RefreshCw size={16}/></Button>
    </div>
    {busy && <Spinner />}{error && !editing && <p className="text-sm text-danger" role="alert">{error==='personalGoogleConnectionChanged'?t(error):error}</p>}
    <div className="divide-y divide-divider">{events.map(event=><button key={`${event.calendarId}:${event.id}`} type="button"
      className="flex min-h-11 w-full items-start gap-3 py-3 text-left" onClick={()=>openEditor(eventFields(event))}>
      <span className="w-24 text-xs leading-5 text-default-600">
        {all && <span className="block">{new Date(event.start).toLocaleDateString(i18n.language,{month:'short',day:'numeric',timeZone:event.allDay?'UTC':event.timeZone})}</span>}
        {event.allDay ? t('personalGoogleAllDay') : new Date(event.start).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit',timeZone:event.timeZone})}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{event.title}</span>
        {event.location && <span className="mt-1 block text-xs text-default-600">{event.location}</span>}
      </span>
    </button>)}</div>
    {!busy && !error && !events.length && <p className="py-2 text-sm text-default-600">{t('personalGoogleNoEvents')}</p>}
    <Modal ref={editor.dialog} isOpen={Boolean(editing)} onClose={closeEditor} size="2xl" scrollBehavior="inside">
      <ModalContent className="personal-agent-theme max-h-[90dvh] rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg">
        <ModalHeader className="flex-col gap-1 pr-12 text-base">
          {t(editing?.id ? 'personalGoogleEditEvent' : 'personalGoogleNewEvent')}
          {editing && <span className="max-h-20 overflow-y-auto text-sm font-normal text-default-600">
            <span className="sr-only">{t('personalGoogleAccount')} </span>
            <bdi>{editing.source.account}</bdi> · <bdi>{editing.calendarName}</bdi>
          </span>}
        </ModalHeader>
        <ModalBody className="gap-4">{editing && <>
          <Input variant="bordered" labelPlacement="outside" label={t('personalGoogleTitle')} value={editing.title} onValueChange={title=>setEditing({...editing,title})} />
          <Checkbox isSelected={editing.allDay} onValueChange={allDay=>setEditing({...editing,allDay})}>{t('personalGoogleAllDay')}</Checkbox>
          <div className="grid gap-3 sm:grid-cols-2"><Input variant="bordered" labelPlacement="outside" type="date" label={t('personalGoogleStart')} value={editing.startDate} onValueChange={startDate=>setEditing({...editing,startDate})} /><Input variant="bordered" labelPlacement="outside" type="date" label={t('personalGoogleEnd')} value={editing.endDate} onValueChange={endDate=>setEditing({...editing,endDate})} />{!editing.allDay && <><Input variant="bordered" labelPlacement="outside" type="time" label={t('personalGoogleStartTime')} value={editing.startTime} onValueChange={startTime=>setEditing({...editing,startTime})} /><Input variant="bordered" labelPlacement="outside" type="time" label={t('personalGoogleEndTime')} value={editing.endTime} onValueChange={endTime=>setEditing({...editing,endTime})} /></>}</div>
          <Input variant="bordered" labelPlacement="outside" label={t('personalGoogleTimeZone')} value={editing.timeZone} onValueChange={timeZone=>setEditing({...editing,timeZone})} />
          <Input variant="bordered" labelPlacement="outside" label={t('personalGoogleLocation')} value={editing.location} onValueChange={location=>setEditing({...editing,location})} />
          <Textarea variant="bordered" labelPlacement="outside" label={t('personalGoogleDescriptionField')} value={editing.description} onValueChange={description=>setEditing({...editing,description})} />
          <Input variant="bordered" labelPlacement="outside" label={t('personalGoogleAttendees')} value={editing.attendees} onValueChange={attendees=>setEditing({...editing,attendees})} />
          {conflicts.length>0 && <section className="space-y-2 rounded-lg bg-warning/10 p-3"><h3 className="font-semibold">{t('personalGoogleTimeOverlaps')}</h3>{conflicts.map(event=><p key={event.id} className="text-sm text-default-600">{event.title} · {new Date(event.start).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit',timeZone:event.timeZone})}–{new Date(event.end).toLocaleTimeString(i18n.language,{hour:'2-digit',minute:'2-digit',timeZone:event.timeZone})}</p>)}</section>}
        </>}</ModalBody>
        <ModalFooter className="flex-wrap items-center">
          {notice ? <div className="flex w-full items-center gap-2">
            <p className="min-w-0 flex-1 text-sm font-normal text-danger" role="alert">{t(notice)}</p>
            <Button isIconOnly aria-label={t('retry')} variant="light" isLoading={editor.checking}
              onPress={()=>{if(!list)setRetry(value=>value+1);void editor.refresh();}}><RefreshCw size={16}/></Button>
          </div> : submitError && <p className="max-h-20 w-full overflow-y-auto text-sm text-danger" role="alert">{submitError}</p>}
          {editing?.id && <Button color="danger" variant="light" isDisabled={!canSubmit || saving}
            onPress={()=>void propose(true)}>{t('delete')}</Button>}
          <Button color="secondary" isLoading={saving} isDisabled={!canSubmit || saving}
            onPress={()=>void propose()}>{t('personalGoogleReviewEvent')}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
    {action && <PersonalAgentGoogleReview clientId={clientId} action={action} onClose={()=>setAction(undefined)}
      onDone={()=>setRetry(value=>value+1)} onEdit={value=>{
        setAction(undefined);
        const data=value.data as unknown as PersonalCalendarEvent;
        openEditor(eventFields({...data,id:value.kind==='calendar.update'?String(value.data.eventId):''}),
          {connectionId:value.connectionId ?? '',account:value.account});
      }}/>}
  </section>;
};

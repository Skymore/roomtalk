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
// ReviewDetail port; original MIT notice is retained in personalAgentDateTime.ts.
import React from 'react';
import { PersonalAgentAttachmentLookup } from './PersonalAgentAttachmentLookup';
import { Button,Modal,ModalBody,ModalContent,ModalFooter,ModalHeader,Spinner } from '@heroui/react';
import { useTranslation } from 'react-i18next';
import { PersonalGoogleAction,personalGoogleRequest,type PersonalAgentFile,readPersonalAgentAction } from '../utils/personalAgent';
import { subscribePersonalAgentUpdates } from '../utils/personalAgentUpdates';

type ReviewProps = {
  clientId:string;onClose:()=>void;onDone:()=>void;onEdit?:(action:PersonalGoogleAction)=>void;
} & ({action:PersonalGoogleAction;actionId?:never} | {actionId:string;action?:never});

export const PersonalAgentGoogleReview: React.FC<ReviewProps> = props =>
  <ReviewDetail key={JSON.stringify([props.clientId,props.actionId || props.action?.id])} {...props}/>;

function ReviewDetail({clientId,action:initial,actionId,onClose,onDone,onEdit}: ReviewProps) {
  const {t} = useTranslation();
  const id = actionId ?? initial.id;
  const [action,setAction] = React.useState(initial),[error,setError] = React.useState('');
  const [busy,setBusy] = React.useState<'approve'|'deny'|'edit'>();
  const [readError,setReadError] = React.useState('');
  const [checking,setChecking] = React.useState(false);
  const [attachmentNames,setAttachmentNames] = React.useState(new Map<string,string>());
  const loadedAttachment = React.useCallback(({id,name}:PersonalAgentFile) => {
    setAttachmentNames(previous=>new Map(previous).set(id,name));
  }, []);
  const dialog = React.useRef<HTMLElement>(null);
  const title = React.useRef<HTMLElement>(null);
  const account = React.useRef<HTMLParagraphElement>(null);
  const pending = action?.status === 'awaiting_review';
  const message = pending && !busy && error ? error : action?.error;
  React.useLayoutEffect(() => {
    // Show a new receipt or revised proposal even after reading a long email.
    const body = account.current?.parentElement;
    if (body) body.scrollTop = 0;
  }, [action?.status,action?.updatedAt,message]);
  React.useLayoutEffect(() => {
    // A disabled or replaced decision button can leave keyboard focus on the page.
    if (dialog.current && !dialog.current.contains(document.activeElement)) {
      title.current?.focus({preventScroll:true});
    }
  }, [action?.status,busy,checking,readError]);
  const version = React.useRef(0);
  const reading = React.useRef(false);
  const deciding = React.useRef(false);
  const load = React.useCallback(async (foreground = false) => {
    if (deciding.current || document.hidden) return;
    const request = ++version.current;
    reading.current = true;
    setReadError('');
    if (foreground) setChecking(true);
    try {
      const {action} = await readPersonalAgentAction(clientId,id);
      if (version.current !== request) return;
      if (action.status === 'awaiting_review' && Date.parse(action.expiresAt) <= Date.now()) {
        setAction(undefined);
        setReadError('personalPendingUnavailable');
        return;
      }
      setAction(action);
    } catch (failure) {
      if (version.current !== request) return;
      setAction(undefined);
      setReadError([401,403,404].includes((failure as {status:number}).status) ? 'personalPendingUnavailable' : 'personalPendingLoadFailed');
    } finally {
      if (version.current === request) {
        reading.current = false;
        setChecking(false);
      }
    }
  }, [id,clientId]);
  const terminal = !!action && !['awaiting_review','executing','outcome_unknown'].includes(action.status);
  React.useEffect(() => {
    if (terminal) return;
    if (actionId) void load();
    const refresh = () => load(true);
    const timer = window.setInterval(() => { if (!reading.current) void load(); },15000);
    const unsubscribe = subscribePersonalAgentUpdates(clientId, refresh);
    return () => {
      version.current += 1;
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [clientId,actionId,load,terminal]);
  React.useEffect(() => {
    if (action?.status !== 'awaiting_review') return;
    const expire = () => {
      if (deciding.current) return;
      version.current += 1;
      reading.current = false;
      setChecking(false);
      setAction(undefined);
      setReadError('personalPendingUnavailable');
    };
    const timer = window.setTimeout(expire, Date.parse(action.expiresAt) - Date.now());
    return () => window.clearTimeout(timer);
  }, [action?.expiresAt,action?.status]);
  if (!action) return <Modal ref={dialog} isOpen onClose={onClose} scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none">
    <ModalHeader ref={title} tabIndex={-1} className="pr-12 text-base">{t('personalPendingReview')}</ModalHeader>
    <ModalBody className="pb-6">{readError ? <>
      <p role="alert" className="text-sm text-danger">{t(readError)}</p>
      <Button className="min-h-11 rounded-lg" onPress={()=>void load()}>{t('retry')}</Button>
    </> : <Spinner size="sm" label={t('personalAgentLoading')}/>}</ModalBody>
  </ModalContent></Modal>;
  const attachmentIds: string[] = action.kind === 'email.send' && Array.isArray(action.data.attachmentIds)
    ? action.data.attachmentIds : [];
  const ready = attachmentIds.every(id=>attachmentNames.has(id));
  const decide = async (decision:'approve'|'deny',edit = false) => {
    if (deciding.current || checking || (decision === 'approve' && !ready)) return;
    deciding.current = true;
    const attempt = ++version.current;
    reading.current = false;
    setBusy(edit ? 'edit' : decision);setError('');
    try {
      const result = await personalGoogleRequest<{action:PersonalGoogleAction}>(clientId,`/actions/${encodeURIComponent(action.id)}/decide`,'POST',{expectedUpdatedAt:action.updatedAt,decision});
      if (version.current !== attempt) return;
      setAction(result.action);onDone();
      if (edit && result.action.status === 'denied') onEdit?.(action);
    } catch(error) {
      if (version.current !== attempt) return;
      setError((error as {status?:number}).status === 409 ? t('personalGoogleReviewChanged') : error instanceof Error ? error.message : String(error));
      deciding.current = false;
      await load(true);
    } finally {deciding.current = false;setBusy(undefined);}
  };
  const data = action.data;
  const deleting = action.kind === 'calendar.delete';
  const labels: [string, unknown][] = deleting
    ? action.target ? [] : [['personalGoogleTitle',data.title]]
    : action.kind === 'email.send'
    ? [['personalGoogleTo',data.to],['personalGoogleCc',data.cc],['personalGoogleBcc',data.bcc],['personalGoogleSubject',data.subject],['personalGoogleMessage',data.body]]
    : [['personalGoogleTitle',data.title],['personalGoogleStart',data.start],['personalGoogleEnd',data.end],['personalGoogleTimeZone',data.timeZone],['personalGoogleLocation',data.location],['personalGoogleDescriptionField',data.description],['personalGoogleAttendees',data.attendees]];
  return <Modal ref={dialog} isOpen onClose={onClose} scrollBehavior="inside" size="2xl"><ModalContent className="personal-agent-theme max-h-[90dvh] rounded-xl shadow-none">
    <ModalHeader ref={title} tabIndex={-1} aria-live="polite" className="pr-12 text-base [overflow-wrap:anywhere]">{pending ? t(deleting ? 'personalGoogleDeleteEvent' : 'personalGoogleLastLook') : t(`personalGoogleAction_${action.status}`)}</ModalHeader>
    <ModalBody className="gap-3 text-sm [overflow-wrap:anywhere]">
      <p ref={account}>{t('personalGoogleAccount')}: {action.account}</p>
      {action.result && <p className="whitespace-pre-wrap" role="status">{action.result}</p>}
      {message && <p className="whitespace-pre-wrap text-danger" role="alert">{message}</p>}
      {!pending && <h3 className="font-medium">{action.title}</h3>}
      {labels.length > 0 && <dl className="divide-y divide-divider border-y border-divider">{labels.map(([label,value])=>{
        const text = Array.isArray(value) ? value.join(', ') : String(value ?? '');
        // An empty value on an update can mean that an existing field is being cleared.
        if (!text && action.kind !== 'calendar.update') return null;
        return <div key={label} className="grid gap-1 py-2 sm:grid-cols-[8rem_1fr]">
          <dt className="text-default-600">{t(label)}</dt>
          <dd className="min-w-0 whitespace-pre-wrap">{text || '—'}</dd>
        </div>;
      })}</dl>}
      {attachmentIds.length > 0 && <div className="space-y-1">
        <p className="text-default-600">{t('personalGoogleAttachments')}</p>
        {attachmentIds.map(id=>attachmentNames.has(id)
          ? <p key={id} className="break-words text-sm">{attachmentNames.get(id)}</p>
          : <PersonalAgentAttachmentLookup key={id} clientId={clientId} id={id} onFound={loadedAttachment}/>)}
      </div>}
      {action.target && <section className="space-y-1">
        <p className="text-default-600">{t('personalGoogleCurrentEvent')}</p>
        <p className="font-medium">{action.target.title}</p>
        <p>{action.target.start} — {action.target.end}</p>
        {action.target.timeZone && <p>{action.target.timeZone}</p>}
      </section>}
    </ModalBody>
    <ModalFooter className="flex-wrap [&_button]:min-h-11 [&_button]:min-w-16 [&_button]:rounded-lg">{pending ? <>
      {onEdit && action.kind !== 'calendar.delete' && <Button variant="light" isDisabled={!!busy || checking} isLoading={busy==='edit'} onPress={()=>void decide('deny',true)}>{t('edit')}</Button>}
      <Button variant="light" isDisabled={!!busy || checking} isLoading={busy==='deny'} onPress={()=>void decide('deny')}>{t('personalGoogleDecline')}</Button>
      <Button color={deleting ? 'danger' : 'secondary'} isDisabled={!!busy || checking || !ready} isLoading={busy==='approve'} onPress={()=>void decide('approve')}>
        {t(deleting ? 'confirmDelete' : action.kind === 'email.send' ? 'personalGoogleSend' : 'personalGoogleConfirm')}
      </Button>
    </> : <Button onPress={onClose}>{t('close')}</Button>}</ModalFooter>
  </ModalContent></Modal>;
}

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
  const [action,setAction] = React.useState(initial),[busy,setBusy] = React.useState(false),[error,setError] = React.useState('');
  const [readError,setReadError] = React.useState('');
  const [checking,setChecking] = React.useState(false);
  const [attachmentNames,setAttachmentNames] = React.useState(new Map<string,string>());
  const loadedAttachment = React.useCallback(({id,name}:PersonalAgentFile) => {
    setAttachmentNames(previous=>new Map(previous).set(id,name));
  }, []);
  const version = React.useRef(0);
  const deciding = React.useRef(false);
  const load = React.useCallback(async (foreground = false) => {
    if (deciding.current || document.hidden) return;
    const request = ++version.current;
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
      if (version.current === request) setChecking(false);
    }
  }, [id,clientId]);
  const terminal = !!action && !['awaiting_review','executing'].includes(action.status);
  React.useEffect(() => {
    if (terminal) return;
    if (actionId) void load();
    const refresh = () => load(true);
    const timer = window.setInterval(() => void load(),15000);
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
      setAction(undefined);
      setReadError('personalPendingUnavailable');
    };
    const timer = window.setTimeout(expire, Date.parse(action.expiresAt) - Date.now());
    return () => window.clearTimeout(timer);
  }, [action?.expiresAt,action?.status]);
  if (!action) return <Modal isOpen onClose={onClose} scrollBehavior="inside"><ModalContent className="personal-agent-theme">
    <ModalHeader>{t('personalPendingReview')}</ModalHeader>
    <ModalBody className="pb-6">{readError ? <>
      <p role="alert" className="text-sm text-danger">{t(readError)}</p>
      <Button size="sm" onPress={()=>void load()}>{t('retry')}</Button>
    </> : <Spinner size="sm" label={t('personalAgentLoading')}/>}</ModalBody>
  </ModalContent></Modal>;
  const attachmentIds: string[] = action.kind === 'email.send' && Array.isArray(action.data.attachmentIds)
    ? action.data.attachmentIds : [];
  const ready = attachmentIds.every(id=>attachmentNames.has(id));
  const decide = async (decision:'approve'|'deny',edit = false) => {
    if (deciding.current || checking || (decision === 'approve' && !ready)) return;
    deciding.current = true;
    version.current += 1;
    setBusy(true);setError('');
    try {
      const result = await personalGoogleRequest<{action:PersonalGoogleAction}>(clientId,`/actions/${encodeURIComponent(action.id)}/decide`,'POST',{expectedUpdatedAt:action.updatedAt,decision});
      setAction(result.action);onDone();
      if (edit && result.action.status === 'denied') onEdit?.(action);
    } catch(error) {
      setError(error instanceof Error ? error.message : String(error));
      deciding.current = false;
      await load();
    } finally {deciding.current = false;setBusy(false);}
  };
  const pending = action.status === 'awaiting_review', data = action.data;
  const labels = action.kind === 'email.send'
    ? [['personalGoogleTo',data.to],['personalGoogleCc',data.cc],['personalGoogleBcc',data.bcc],['personalGoogleSubject',data.subject],['personalGoogleMessage',data.body]]
    : [['personalGoogleTitle',data.title],['personalGoogleStart',data.start],['personalGoogleEnd',data.end],['personalGoogleTimeZone',data.timeZone],['personalGoogleLocation',data.location],['personalGoogleDescriptionField',data.description],['personalGoogleAttendees',data.attendees]];
  return <Modal isOpen onClose={onClose} scrollBehavior="inside" size="2xl"><ModalContent className="personal-agent-theme">
    <ModalHeader className="[overflow-wrap:anywhere]">{pending ? t('personalGoogleLastLook') : action.title}</ModalHeader>
    <ModalBody className="space-y-4 [overflow-wrap:anywhere]">
      <p className="text-sm text-default-500">{t('personalGoogleReviewDescription')}</p>
      <p className="text-xs text-default-500">{t('personalGoogleAccount')}: {action.account}</p>
      <dl className="space-y-3 rounded-3xl border border-default-200 p-5">{labels.map(([label,value])=><div key={String(label)}><dt className="text-xs text-default-500">{t(String(label))}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-sm">{Array.isArray(value) ? value.join(', ') : String(value ?? '')}</dd></div>)}</dl>
      {attachmentIds.length > 0 && <div>
        <p className="text-xs text-default-500">{t('personalGoogleAttachments')}</p>
        {attachmentIds.map(id=>attachmentNames.has(id)
          ? <p key={id} className="break-words text-sm">{attachmentNames.get(id)}</p>
          : <PersonalAgentAttachmentLookup key={id} clientId={clientId} id={id} onFound={loadedAttachment}/>)}
      </div>}
      {action.target && <section className="rounded-3xl bg-default-100 p-4"><p className="text-xs text-default-500">{t('personalGoogleCurrentEvent')}</p><p className="text-sm">{action.target.title}</p><p className="text-xs">{action.target.start} — {action.target.end}</p></section>}
      {action.result && <p className="text-sm" role="status">{action.result}</p>}
      {(error || action.error) && <p className="whitespace-pre-wrap text-sm text-danger" role="alert">{error || action.error}</p>}
      {!pending && <p className="text-sm text-default-500">{t(`personalGoogleAction_${action.status}`)}</p>}
    </ModalBody>
    <ModalFooter className="flex-wrap">{pending ? <>
      {onEdit && action.kind !== 'calendar.delete' && <Button variant="light" isDisabled={busy || checking} onPress={()=>void decide('deny',true)}>{t('edit')}</Button>}
      <Button variant="light" isDisabled={busy || checking} onPress={()=>void decide('deny')}>{t('personalGoogleDecline')}</Button>
      <Button color="secondary" isDisabled={checking || !ready} isLoading={busy} onPress={()=>void decide('approve')}>{t(action.kind === 'email.send' ? 'personalGoogleSend' : 'personalGoogleConfirm')}</Button>
    </> : <Button onPress={onClose}>{t('close')}</Button>}</ModalFooter>
  </ModalContent></Modal>;
}

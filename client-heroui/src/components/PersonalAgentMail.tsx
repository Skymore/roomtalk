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
// MailScreen, MailDetail and EmailEditor port; MIT notice retained in personalAgentDateTime.ts.
import React from 'react';
import { PersonalAgentAttachmentLookup } from './PersonalAgentAttachmentLookup';
import { PersonalAgentFiles } from './PersonalAgentFiles';
import { Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalFooter,ModalHeader,Spinner,Textarea } from '@heroui/react';
import { Paperclip, RefreshCw, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { personalGoogleRequest,PersonalMail,PersonalEmailDraft,PersonalGoogleAction,PersonalAgentFile,PersonalGoogleSource,readPersonalAgentFiles } from '../utils/personalAgent';
import { formatDate } from '../utils/formatters';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';
import { usePersonalGoogleEditor } from './usePersonalGoogleEditor';

const emptyDraft: PersonalEmailDraft = {to:[],cc:[],bcc:[],subject:'',body:'',attachmentIds:[]};
const addresses = (value:string) => value.split(/[,;\n]/).map(value=>value.trim()).filter(Boolean);
interface MailProps {clientId:string;showError:(message:string)=>void;initialMail?:PersonalMail;onMailOpened?:()=>void}
type MailResult = PersonalGoogleSource & {mail:PersonalMail[]};
export const PersonalAgentMail = (props:MailProps) => <MailAccount key={props.clientId} {...props}/>;

const MailAccount:React.FC<MailProps> = ({clientId,showError,initialMail,onMailOpened}) => {
  const {t,i18n} = useTranslation();
  const [inbox,setInbox] = React.useState<MailResult>();
  const inboxRead = React.useRef<{rejectedConnectionId?:string;added?:Set<string>}>({});
  const [drafts,setDrafts] = React.useState<PersonalEmailDraft[]>();
  const [tab,setTab] = React.useState<'all'|'unread'|'drafts'>('all');
  const [query,setQuery] = React.useState('');
  const [busy,setBusy] = React.useState(false);
  const [thread,setThread] = React.useState<PersonalMail[]>();
  const [selected,setSelected] = React.useState<PersonalMail>();
  const [threadSource,setThreadSource] = React.useState<PersonalGoogleSource>();
  const threadVersion = React.useRef(0);
  const [threadBusy,setThreadBusy] = React.useState(false);
  const [threadError,setThreadError] = React.useState('');
  const threadChanged = threadError==='personalGoogleConnectionChanged';
  const [attachment,setAttachment] = React.useState<{reference:string;file?:PersonalAgentFile}>();
  const opening = !!attachment && !threadError;
  const closeAttachment = React.useCallback(()=>setAttachment(undefined),[]);
  const [editing,setEditing] = React.useState<PersonalEmailDraft>();
  const [editorSource,setEditorSource] = React.useState<PersonalGoogleSource>();
  const [replyUnavailable,setReplyUnavailable] = React.useState(false);
  const editor = usePersonalGoogleEditor(clientId,editing && !replyUnavailable ? editorSource : undefined);
  const editVersion = React.useRef(0);
  const [action,setAction] = React.useState<PersonalGoogleAction>();
  const [addressText,setAddressText] = React.useState({to:'',cc:'',bcc:''});
  const openEditor = (draft:PersonalEmailDraft,original?:PersonalGoogleSource) => {
    editVersion.current++;
    const source = original ?? inbox;
    const reply = draft.threadId || draft.replyToMessageId;
    if (reply && original) draft = {...draft,replyConnectionId:original.connectionId};
    const verified = !reply || (draft.threadId && draft.replyToMessageId && draft.replyConnectionId === source?.connectionId);
    const bound = verified && source?.connectionId && source.account ? {connectionId:source.connectionId,account:source.account} : undefined;
    setEditorSource(bound);
    setReplyUnavailable(!!reply && !bound);
    setEditing(draft);
    setAddressText({to:draft.to.join(', '),cc:draft.cc.join(', '),bcc:draft.bcc.join(', ')});
  };
  const notice = replyUnavailable ? 'personalGoogleReplyUnavailable' : editorSource ? editor.notice : 'personalGoogleDraftOnly';
  const [files,setFiles] = React.useState<PersonalAgentFile[]>([]);
  const missing = editing?.attachmentIds.filter(id=>!files.some(file=>file.id===id && file.name.trim())) ?? [];
  const addFile = React.useCallback((file:PersonalAgentFile)=>{
    inboxRead.current.added?.add(file.id);
    setFiles(previous=>[file,...previous.filter(item=>item.id!==file.id)]);
  },[]);
  const [error,setError] = React.useState('');
  const errorText = error==='personalGoogleConnectionChanged' ? t(error) : error;
  const refresh = React.useCallback(async()=>{
    const added = new Set<string>();
    const read:typeof inboxRead.current = {added};
    inboxRead.current = read;
    setBusy(true);setError('');
    const results = await Promise.allSettled([
      personalGoogleRequest<MailResult>(clientId,'/mail'),
      personalGoogleRequest<{drafts:PersonalEmailDraft[]}>(clientId,'/drafts'),
      readPersonalAgentFiles(clientId),
    ]);
    if (read!==inboxRead.current) return;
    read.added=undefined;
    if (results[0].status === 'fulfilled') {
      const result = results[0].value;
      setInbox(result.connectionId===read.rejectedConnectionId ? undefined : result);
    } else {setInbox(undefined);setError(results[0].reason.status===409?'personalGoogleConnectionChanged':results[0].reason.message);}
    if (results[1].status === 'fulfilled') setDrafts(results[1].value.drafts); else showError(results[1].reason.message);
    if (results[2].status === 'fulfilled') {
      // A thread opened from chat can finish importing before the inbox page arrives.
      const page = results[2].value.files;
      setFiles(previous=>[...previous.filter(file=>added.has(file.id)),...page.filter(file=>!added.has(file.id))]);
    } else showError(results[2].reason.message);
    setBusy(false);
  },[clientId,showError]);
  React.useEffect(()=>{void refresh();},[refresh]);
  React.useEffect(()=>()=>{inboxRead.current={};threadVersion.current+=1;editVersion.current+=1;},[]);
  const closeThread = () => {
    threadVersion.current++;
    setAttachment(undefined);
    setSelected(undefined);setThread(undefined);setThreadSource(undefined);setThreadBusy(false);setThreadError('');
    if (threadChanged && !inbox) void refresh();
  };
  const connectionChanged = React.useCallback((expectedConnectionId?:string) => {
    setAttachment(undefined);
    setThread([]);
    setThreadError('personalGoogleConnectionChanged');
    inboxRead.current.rejectedConnectionId=expectedConnectionId;
    setInbox(current=>current?.connectionId===expectedConnectionId?undefined:current);
  },[]);
  const openThread = React.useCallback(async (message:PersonalMail,source?:PersonalGoogleSource) => {
    const version = ++threadVersion.current;
    const expectedConnectionId = source?.connectionId ?? message.connectionId;
    const query = expectedConnectionId ? `?expectedConnectionId=${encodeURIComponent(expectedConnectionId)}` : '';
    setAttachment(undefined);
    setThreadSource(source);
    setSelected(message);setThread([message]);setThreadBusy(true);setThreadError('');
    try {
      const {mail,connectionId,account} = await personalGoogleRequest<MailResult>(clientId,`/mail/threads/${encodeURIComponent(message.threadId)}${query}`);
      if (version !== threadVersion.current) return;
      if (!connectionId || !account || (expectedConnectionId && connectionId!==expectedConnectionId) || (source && account!==source.account)) {
        return connectionChanged(expectedConnectionId);
      }
      const messages = mail.filter(item=>item.threadId===message.threadId);
      const actual = messages.find(item=>item.id===message.id);
      if (!actual) {
        setThread([]);
        setThreadError('personalGoogleReplyUnavailable');
        return;
      }
      setThreadSource({connectionId,account});
      setSelected(actual);
      setThread(messages);
    } catch(error) {
      if (version === threadVersion.current) {
        if ((error as {status?:number}).status===409) return connectionChanged(expectedConnectionId);
        setThread([]);
        setThreadError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (version === threadVersion.current) setThreadBusy(false);
    }
  },[clientId,connectionChanged]);
  React.useEffect(()=>{if(initialMail){void openThread(initialMail);onMailOpened?.();}},[initialMail,onMailOpened,openThread]);
  const importAttachment = async (reference:string) => {
    if (!threadSource || threadBusy || opening) return;
    const version = threadVersion.current;
    const expectedConnectionId = threadSource.connectionId;
    setAttachment({reference});setThreadError('');
    try {
      const {file} = await personalGoogleRequest<{file:PersonalAgentFile}>(clientId,'/mail/attachments','POST',{reference,expectedConnectionId});
      if (version === threadVersion.current) setAttachment({reference,file});
    } catch(error) {
      if (version !== threadVersion.current) return;
      if ((error as {status?:number}).status===409) return connectionChanged(expectedConnectionId);
      setThreadError(error instanceof Error ? error.message : String(error));
    }
  };
  const saveDraft = async (review:boolean) => {
    if (!editing || busy || (review && (missing.length || !editor.ready))) return;
    const version = editVersion.current;
    setBusy(true);setError('');
    try {
      if (review) {
        const result = await personalGoogleRequest<{action:PersonalGoogleAction}>(clientId,'/actions','POST',{expectedConnectionId:editorSource?.connectionId,kind:'email.send',data:{...editing,to:addresses(addressText.to),cc:addresses(addressText.cc),bcc:addresses(addressText.bcc)}});
        if (version !== editVersion.current) return;
        setEditing(undefined);setAction(result.action);
      } else {
        const {updatedAt,...draft} = {...editing,to:addresses(addressText.to),cc:addresses(addressText.cc),bcc:addresses(addressText.bcc)};
        await personalGoogleRequest(clientId,'/drafts','POST',{...draft,...(updatedAt ? {expectedUpdatedAt:updatedAt} : {})});
        if (version === editVersion.current) setEditing(undefined);
        await refresh();
      }
    } catch(error) {
      if (version !== editVersion.current) return;
      const failure = error as {status?:number;code?:string};
      if (review && failure.status===409) {
        // Rechecking the account cannot restore an unavailable message.
        if (failure.code==='google_reply_unavailable') setReplyUnavailable(true);
        editor.invalidate();
      }
      else setError(error instanceof Error ? error.message : String(error));
    }
    finally {setBusy(false);}
  };
  const items = inbox?.mail.filter(message=>(tab !== 'unread' || message.unread) && `${message.sender} ${message.subject} ${message.body}`.toLowerCase().includes(query.toLowerCase()));
  const matchingDrafts = drafts?.filter(draft=>`${draft.to.join(' ')} ${draft.subject} ${draft.body}`.toLowerCase().includes(query.toLowerCase()));
  const empty = tab === 'drafts' ? matchingDrafts?.length === 0 : items?.length === 0;
  return <section className="space-y-3 [overflow-wrap:anywhere] [&_button]:min-h-11">
    <div className="flex items-center gap-2">
      <Input variant="bordered" className="min-w-0 flex-1" aria-label={t('personalGoogleSearchMail')} placeholder={t('personalGoogleSearchMail')} value={query} onValueChange={setQuery} startContent={<Search size={16} aria-hidden="true" className="shrink-0"/>} />
      <Button color="secondary" className="rounded-lg" onPress={()=>{setError('');openEditor({...emptyDraft});}}>{t('personalGoogleCompose')}</Button>
    </div>
    <div>
      <div className="flex flex-wrap items-center gap-1 border-b border-divider pb-2">
        {(['all','unread','drafts'] as const).map(value=><Button key={value} size="sm" variant="light" aria-pressed={value===tab}
          className="min-w-11 px-2 aria-pressed:font-semibold aria-pressed:text-secondary aria-pressed:underline aria-pressed:underline-offset-4"
          onPress={()=>setTab(value)}>{t(`personalGoogleMail_${value}`)}</Button>)}
        <Button isIconOnly aria-label={t('refresh')} className="ml-auto min-w-11 rounded-lg" variant="light" isLoading={busy} onPress={()=>void refresh()}><RefreshCw size={16}/></Button>
      </div>
      {error && !selected && !editing && <p className="py-3 text-sm text-danger" role="alert">{errorText}</p>}
      <div className="divide-y divide-divider">
        {tab === 'drafts' ? matchingDrafts?.map(draft=><button key={draft.id} type="button" className="block w-full py-3 text-left" onClick={()=>{setError('');openEditor(draft);}}>
          <span className="block text-sm font-medium">{draft.subject}</span>
          <span className="mt-1 block text-xs text-default-600">{draft.to.join(', ')}</span>
        </button>) : items?.map(message=><button key={message.id} type="button" className="flex w-full gap-3 py-3 text-left" onClick={()=>void openThread(message,inbox)}>
          <span className="min-w-0 flex-1">
            <span className="flex items-start justify-between gap-2">
              <span className={`min-w-0 text-sm ${message.unread ? 'font-semibold' : ''}`}>{message.sender}</span>
              <span className="shrink-0 text-xs text-default-600">{formatDate(message.date,i18n.language)}</span>
            </span>
            <span className="mt-1 block text-sm font-medium">{message.subject}</span>
            <span className="mt-1 block truncate text-xs text-default-600">{message.body.replace(/\n/g,' ')}</span>
          </span>
          {(message.unread || message.attachments.length>0) && <span className="mt-1 flex flex-col items-center gap-2">
            {message.unread && <span className="h-2 w-2 rounded-full bg-secondary" role="img" aria-label={t('personalGoogleMail_unread')} />}
            {message.attachments.length>0 && <Paperclip size={16} role="img" aria-label={t('personalGoogleAttachments')}/>}
          </span>}
        </button>)}
      </div>
      {!busy && !error && empty && <p className="py-4 text-sm text-default-600">{t(tab === 'drafts' && !query ? 'personalGoogleNoDrafts' : 'personalGoogleNoMail')}</p>}
    </div>
    <Modal isOpen={Boolean(selected)} onClose={closeThread} size="2xl" scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:rounded-lg">
      <ModalHeader className="pr-12">{threadChanged?t('personalGoogleMail'):selected?.subject}</ModalHeader><ModalBody>
      {threadBusy && <Spinner />}
      {thread?.map(message=><article key={message.id} className="space-y-3 border-b border-divider pb-4 last:border-0">
        <header>
          <p className="text-sm font-semibold">{message.sender}</p>
          {message.from!==message.sender && <p className="text-xs text-default-600">{message.from}</p>}
          <p className="text-xs text-default-600">{t('personalGoogleTo')}: {message.to.join(', ')}</p>
          <p className="text-xs text-default-600">{formatDate(message.date,i18n.language)}</p>
        </header>
        <p className="whitespace-pre-wrap text-sm leading-6">{message.body}</p>
        {message.attachments.map(ref=><button type="button" key={ref} data-testid="personal-mail-attachment"
          className="flex min-h-11 max-w-full items-center gap-2 rounded-lg px-2 py-2 text-start text-sm hover:bg-content2 focus-visible:outline-2 focus-visible:outline-secondary"
          disabled={threadBusy || !threadSource} aria-disabled={opening || undefined} aria-busy={opening && attachment.reference===ref}
          onClick={()=>void importAttachment(ref)}>
          {opening && attachment.reference===ref ? <Spinner size="sm" aria-hidden/> : <Paperclip size={16} aria-hidden className="shrink-0"/>}
          <span className="min-w-0 [overflow-wrap:anywhere]">{decodeURIComponent(ref.split(':').slice(2).join(':')) || files.find(file=>file.id===ref)?.name || t('personalGoogleAttachments')}</span>
        </button>)}
      </article>)}
      {threadError && <><p className="text-sm text-danger" role="alert">{threadChanged || threadError==='personalGoogleReplyUnavailable'?t(threadError):threadError}</p>
        {selected && !threadChanged && <Button onPress={()=>void (attachment ? importAttachment(attachment.reference) : openThread(selected,threadSource))}>{t('retry')}</Button>}</>}
      {attachment?.file && <PersonalAgentFiles clientId={clientId} detailOnly initialFile={attachment.file} onFileOpen={addFile} onFileClose={closeAttachment} showError={showError}/>}
    </ModalBody><ModalFooter><Button color="secondary" isDisabled={threadBusy || opening || !threadSource || !thread?.length} onPress={()=>{if (selected && threadSource) {openEditor({...emptyDraft,to:[selected.from],subject:/^re:/i.test(selected.subject) ? selected.subject : `Re: ${selected.subject}`,threadId:selected.threadId,replyToMessageId:selected.id},threadSource);closeThread();setError('');}}}>{t('personalGoogleReply')}</Button></ModalFooter></ModalContent></Modal>
    <Modal ref={editor.dialog} isOpen={Boolean(editing)} onClose={()=>{editVersion.current++;setEditing(undefined);}} size="2xl" scrollBehavior="inside"><ModalContent className="personal-agent-theme max-h-[90dvh] rounded-xl shadow-none [&_button]:min-h-11 [&_button]:rounded-lg">
      <ModalHeader className="flex-col gap-1 pr-12 text-base">{t(editing?.threadId ? 'personalGoogleReply' : 'personalGoogleCompose')}
        {editorSource && <span className="max-h-20 overflow-y-auto text-sm font-normal text-default-600 [overflow-wrap:anywhere]">
          <span className="sr-only">{t('personalGoogleAccount')} </span>
          <bdi>{editorSource.account}</bdi>
        </span>}
      </ModalHeader><ModalBody className="gap-4">
      {editing && <>
        {(['to','cc','bcc'] as const).map(field=><Input variant="bordered" labelPlacement="outside" key={field} label={t(`personalGoogle${field === 'to' ? 'To' : field === 'cc' ? 'Cc' : 'Bcc'}`)} value={addressText[field]} onValueChange={value=>setAddressText({...addressText,[field]:value})} />)}
        <Input variant="bordered" labelPlacement="outside" label={t('personalGoogleSubject')} value={editing.subject} onValueChange={subject=>setEditing({...editing,subject})} />
        <Textarea variant="bordered" labelPlacement="outside" label={t('personalGoogleMessage')} minRows={7} value={editing.body} onValueChange={body=>setEditing({...editing,body})} />
        {(files.length>0 || missing.length>0) && <section className="space-y-3 [overflow-wrap:anywhere]">
          <h3 className="text-sm font-medium">{t('personalGoogleAttachments')}</h3>
          {missing.map(id=><div key={id} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{t('attachment')} {editing.attachmentIds.indexOf(id)+1}</span>
            <PersonalAgentAttachmentLookup clientId={clientId} id={id} onFound={addFile}/>
            <Button size="sm" color="danger" variant="light"
              onPress={()=>setEditing({...editing,attachmentIds:editing.attachmentIds.filter(value=>value!==id)})}>{t('remove')}</Button>
          </div>)}
          {files.map(file=><Checkbox className="m-0 flex min-h-11 max-w-full" key={file.id} isSelected={editing.attachmentIds.includes(file.id)} onValueChange={selected=>setEditing({...editing,attachmentIds:selected ? [...editing.attachmentIds,file.id] : editing.attachmentIds.filter(id=>id !== file.id)})}>{file.name}</Checkbox>)}
        </section>}
      </>}
      {error && <p className="text-sm text-danger" role="alert">{errorText}</p>}
    </ModalBody><ModalFooter className="flex-wrap">
      {notice && <div className="flex w-full items-center gap-2">
        <p role="alert" className="flex-1 text-sm text-danger">{t(notice)}</p>
        {editorSource && !replyUnavailable && <Button isIconOnly variant="light" aria-label={t('retry')} isLoading={editor.checking} onPress={()=>void editor.refresh()}><RefreshCw size={16}/></Button>}
      </div>}
      <Button isDisabled={busy} onPress={()=>void saveDraft(false)}>{t('personalGoogleSaveDraft')}</Button>
      <Button color="secondary" isLoading={busy} isDisabled={!editor.ready || missing.length>0} onPress={()=>void saveDraft(true)}>{t('personalGoogleReviewEmail')}</Button>
    </ModalFooter></ModalContent></Modal>
    {action && <PersonalAgentGoogleReview clientId={clientId} action={action} onClose={()=>setAction(undefined)} onDone={()=>void refresh()} onEdit={value=>{setAction(undefined);openEditor(value.data as unknown as PersonalEmailDraft,{connectionId:value.connectionId||'',account:value.account});}} />}
  </section>;
};

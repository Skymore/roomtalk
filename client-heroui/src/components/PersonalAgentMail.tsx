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
import { Button,Checkbox,Input,Modal,ModalBody,ModalContent,ModalFooter,ModalHeader,Spinner,Textarea } from '@heroui/react';
import { Paperclip, RefreshCw, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { personalGoogleRequest,PersonalMail,PersonalEmailDraft,PersonalGoogleAction,PersonalAgentFile,readPersonalAgentFiles } from '../utils/personalAgent';
import { formatDate } from '../utils/formatters';
import { PersonalAgentGoogleReview } from './PersonalAgentGoogleReview';

const emptyDraft: PersonalEmailDraft = {to:[],cc:[],bcc:[],subject:'',body:'',attachmentIds:[]};
const addresses = (value:string) => value.split(/[,;\n]/).map(value=>value.trim()).filter(Boolean);
interface MailProps {clientId:string;showError:(message:string)=>void;onOpenFiles:()=>void;initialMail?:PersonalMail;onMailOpened?:()=>void}
export const PersonalAgentMail = (props:MailProps) => <MailAccount key={props.clientId} {...props}/>;

const MailAccount:React.FC<MailProps> = ({clientId,showError,onOpenFiles,initialMail,onMailOpened}) => {
  const {t,i18n} = useTranslation();
  const [mail,setMail] = React.useState<PersonalMail[]>();
  const [drafts,setDrafts] = React.useState<PersonalEmailDraft[]>();
  const [tab,setTab] = React.useState<'all'|'unread'|'drafts'>('all');
  const [query,setQuery] = React.useState('');
  const [busy,setBusy] = React.useState(false);
  const [thread,setThread] = React.useState<PersonalMail[]>();
  const [selected,setSelected] = React.useState<PersonalMail>();
  const threadVersion = React.useRef(0);
  const [threadBusy,setThreadBusy] = React.useState(false);
  const [threadError,setThreadError] = React.useState('');
  const [editing,setEditing] = React.useState<PersonalEmailDraft>();
  const [action,setAction] = React.useState<PersonalGoogleAction>();
  const [addressText,setAddressText] = React.useState({to:'',cc:'',bcc:''});
  const openEditor = (draft:PersonalEmailDraft) => {setEditing(draft);setAddressText({to:draft.to.join(', '),cc:draft.cc.join(', '),bcc:draft.bcc.join(', ')});};
  const [files,setFiles] = React.useState<PersonalAgentFile[]>([]);
  const missing = editing?.attachmentIds.filter(id=>!files.some(file=>file.id===id && file.name.trim())) ?? [];
  const addFile = React.useCallback((file:PersonalAgentFile)=>{
    setFiles(previous=>[file,...previous.filter(item=>item.id!==file.id)]);
  },[]);
  const [error,setError] = React.useState('');
  const refresh = React.useCallback(async()=>{
    setBusy(true);setError('');
    const results = await Promise.allSettled([
      personalGoogleRequest<{mail:PersonalMail[]}>(clientId,'/mail'),
      personalGoogleRequest<{drafts:PersonalEmailDraft[]}>(clientId,'/drafts'),
      readPersonalAgentFiles(clientId),
    ]);
    if (results[0].status === 'fulfilled') setMail(results[0].value.mail); else setError(results[0].reason.message);
    if (results[1].status === 'fulfilled') setDrafts(results[1].value.drafts); else showError(results[1].reason.message);
    if (results[2].status === 'fulfilled') setFiles(results[2].value.files); else showError(results[2].reason.message);
    setBusy(false);
  },[clientId,showError]);
  React.useEffect(()=>{void refresh();},[refresh]);
  React.useEffect(()=>()=>{threadVersion.current++;},[]);
  const closeThread = () => {
    threadVersion.current++;
    setSelected(undefined);setThread(undefined);setThreadBusy(false);setThreadError('');
  };
  const openThread = React.useCallback(async (message:PersonalMail) => {
    const version = ++threadVersion.current;
    setSelected(message);setThread([message]);setThreadBusy(true);setThreadError('');
    try {
      const result = await personalGoogleRequest<{mail:PersonalMail[]}>(clientId,`/mail/threads/${encodeURIComponent(message.threadId)}`);
      if (version === threadVersion.current) setThread(result.mail);
    } catch(error) {
      if (version === threadVersion.current) setThreadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (version === threadVersion.current) setThreadBusy(false);
    }
  },[clientId]);
  React.useEffect(()=>{if(initialMail){void openThread(initialMail);onMailOpened?.();}},[initialMail,onMailOpened,openThread]);
  const importAttachment = async (reference:string) => {
    const version = threadVersion.current;
    setThreadBusy(true);setThreadError('');
    try {
      if (!files.some(file=>file.id === reference)) await personalGoogleRequest(clientId,'/mail/attachments','POST',{reference});
      if (version === threadVersion.current) onOpenFiles();
    } catch(error) {
      if (version === threadVersion.current) setThreadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (version === threadVersion.current) setThreadBusy(false);
    }
  };
  const saveDraft = async (review:boolean) => {
    if (!editing || busy || (review && missing.length)) return;
    setBusy(true);setError('');
    try {
      if (review) {
        const result = await personalGoogleRequest<{action:PersonalGoogleAction}>(clientId,'/actions','POST',{kind:'email.send',data:{...editing,to:addresses(addressText.to),cc:addresses(addressText.cc),bcc:addresses(addressText.bcc)}});
        setEditing(undefined);setAction(result.action);
      } else {
        const {updatedAt,...draft} = {...editing,to:addresses(addressText.to),cc:addresses(addressText.cc),bcc:addresses(addressText.bcc)};
        await personalGoogleRequest(clientId,'/drafts','POST',{...draft,...(updatedAt ? {expectedUpdatedAt:updatedAt} : {})});
        setEditing(undefined);await refresh();
      }
    } catch(error) {setError(error instanceof Error ? error.message : String(error));}
    finally {setBusy(false);}
  };
  const items = mail?.filter(message=>(tab !== 'unread' || message.unread) && `${message.sender} ${message.subject} ${message.body}`.toLowerCase().includes(query.toLowerCase()));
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
      {error && !selected && !editing && <p className="py-3 text-sm text-danger" role="alert">{error}</p>}
      <div className="divide-y divide-divider">
        {tab === 'drafts' ? matchingDrafts?.map(draft=><button key={draft.id} type="button" className="block w-full py-3 text-left" onClick={()=>{setError('');openEditor(draft);}}>
          <span className="block text-sm font-medium">{draft.subject}</span>
          <span className="mt-1 block text-xs text-default-600">{draft.to.join(', ')}</span>
        </button>) : items?.map(message=><button key={message.id} type="button" className="flex w-full gap-3 py-3 text-left" onClick={()=>void openThread(message)}>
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
      <ModalHeader className="pr-12">{selected?.subject}</ModalHeader><ModalBody>
      {threadBusy && <Spinner />}
      {thread?.map(message=><article key={message.id} className="space-y-3 border-b border-divider pb-4 last:border-0">
        <header>
          <p className="text-sm font-semibold">{message.sender}</p>
          {message.from!==message.sender && <p className="text-xs text-default-600">{message.from}</p>}
          <p className="text-xs text-default-600">{t('personalGoogleTo')}: {message.to.join(', ')}</p>
          <p className="text-xs text-default-600">{formatDate(message.date,i18n.language)}</p>
        </header>
        <p className="whitespace-pre-wrap text-sm leading-6">{message.body}</p>
        {message.attachments.map(ref=><Button key={ref} size="sm" variant="light" className="h-auto max-w-full whitespace-normal py-2 text-left" startContent={<Paperclip size={16} aria-hidden="true" className="shrink-0"/>} isDisabled={threadBusy} onPress={()=>void importAttachment(ref)}>
          {files.find(file=>file.id === ref)?.name || decodeURIComponent(ref.split(':').slice(2).join(':')) || t('personalGoogleAttachments')}
        </Button>)}
      </article>)}
      {threadError && <><p className="text-sm text-danger" role="alert">{threadError}</p>{selected && <Button onPress={()=>void openThread(selected)}>{t('retry')}</Button>}</>}
    </ModalBody><ModalFooter><Button color="secondary" onPress={()=>{if (selected) {openEditor({...emptyDraft,to:[selected.from],subject:/^re:/i.test(selected.subject) ? selected.subject : `Re: ${selected.subject}`,threadId:selected.threadId,replyToMessageId:selected.id});closeThread();setError('');}}}>{t('personalGoogleReply')}</Button></ModalFooter></ModalContent></Modal>
    <Modal isOpen={Boolean(editing)} onClose={()=>setEditing(undefined)} size="2xl" scrollBehavior="inside"><ModalContent className="personal-agent-theme rounded-xl shadow-none [&_button]:min-h-11 [&_button]:rounded-lg"><ModalHeader className="pr-12">{t(editing?.threadId ? 'personalGoogleReply' : 'personalGoogleCompose')}</ModalHeader><ModalBody className="gap-4">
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
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </ModalBody><ModalFooter className="flex-wrap"><Button isDisabled={busy} onPress={()=>void saveDraft(false)}>{t('personalGoogleSaveDraft')}</Button><Button color="secondary" isLoading={busy} isDisabled={missing.length>0} onPress={()=>void saveDraft(true)}>{t('personalGoogleReviewEmail')}</Button></ModalFooter></ModalContent></Modal>
    {action && <PersonalAgentGoogleReview clientId={clientId} action={action} onClose={()=>setAction(undefined)} onDone={()=>void refresh()} onEdit={value=>{setAction(undefined);openEditor(value.data as unknown as PersonalEmailDraft);}} />}
  </section>;
};

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentMail } from './PersonalAgentMail';
import type { PersonalEmailDraft, PersonalMail, PersonalGoogleAction } from '../utils/personalAgent';

const api = vi.hoisted(() => ({personalGoogleRequest:vi.fn(), readPersonalAgentFiles:vi.fn(),readPersonalAgentFile:vi.fn()}));
vi.mock('../utils/personalAgent', () => api);
vi.mock('@iconify/react', () => ({Icon:()=>null}));
vi.mock('react-i18next', () => ({useTranslation:()=>({t:(key:string)=>key, i18n:{language:'en'}})}));
vi.mock('./PersonalAgentGoogleReview', () => ({PersonalAgentGoogleReview:({action,onEdit}:{action:PersonalGoogleAction;onEdit:(value:PersonalGoogleAction)=>void})=>
  <button onClick={()=>onEdit(action)}>Edit reviewed mail</button>}));

const source={account:'owner@example.org',connectionId:'original'};
const status={...source,connected:true};
const posted=(url:string)=>api.personalGoogleRequest.mock.calls.filter(([,path,method])=>path===url && method==='POST').map(call=>call[3]);

const message = (id: string): PersonalMail => ({
  id, threadId:id, from:id+'@example.org', sender:id, to:['owner@example.org'], subject:'Subject '+id,
  body:'Summary '+id, date:'2026-12-28T12:00:00Z', unread:true, label:'Inbox', attachments:[],
});
const file = (index: number) => ({id:'doc'+index, name:'File '+index+'.pdf'});
const draft: PersonalEmailDraft = {
  id:'draft', subject:'Existing draft', body:'Original text', to:['first@example.org','second@example.org'],
  cc:['cc@example.org'], bcc:['bcc@example.org'], attachmentIds:['doc1','doc51'],
};
const props = {clientId:'owner', showError:vi.fn()};
const delayed = () => {
  let resolve!: (data:unknown) => void;
  let reject!: (error:Error) => void;
  const promise = new Promise((yes,no) => {resolve=yes;reject=no;});
  return {promise,resolve,reject};
};
const button = (name:string) => screen.getByRole('button',{name}) as HTMLButtonElement;
const proposal = () => api.personalGoogleRequest.mock.calls.find(([,path])=>path==='/actions')?.[3].data;
const openDraft = async () => {
  render(<PersonalAgentMail {...props}/>);
  fireEvent.click(button('personalGoogleMail_drafts'));
  fireEvent.click(await screen.findByText(draft.subject));
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem('clientId','owner');
  api.personalGoogleRequest.mockImplementation(async (_client,path) => {
    if (path === '/google') return status;
    if (path === '/mail') return {...source,mail:[message('A'),message('B')]};
    if (path === '/drafts') return {drafts:[draft]};
    if (path === '/actions') return {action:{...source,id:'preview'}};
    throw new Error('Unexpected request: '+path);
  });
  api.readPersonalAgentFiles.mockResolvedValueOnce({files:Array.from({length:50}, (_,i) => file(i+1)), total:51});
});
afterEach(() => {cleanup();vi.unstubAllGlobals();localStorage.clear();});

describe('opening a mail attachment',()=>{
  const name='File 1.pdf', first='A:first:File%201.pdf', second='A:second:File%201.pdf';
  const result={file:{...file(51),name,fields:[]}};
  const open=async (attachments=[first])=>{
    const view=render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[{...message('A'),body:'Original thread',attachments}]});
    fireEvent.click(screen.getByText('Subject A'));
    await screen.findByText('Original thread');
    return view;
  };
  beforeEach(()=>{
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL=vi.fn(()=>'blob:mail');
      static revokeObjectURL=vi.fn();
    });
    api.readPersonalAgentFile.mockResolvedValue(new Blob());
  });

  it('opens the exact older file once, then returns to the thread with the file available for replies',async()=>{
    await open([first,second]);
    const pending=delayed();
    api.personalGoogleRequest.mockReturnValueOnce(pending.promise);
    const target=screen.getAllByRole('button',{name})[1];
    fireEvent.click(target);
    fireEvent.click(target);
    expect(posted('/mail/attachments')).toEqual([{reference:second,expectedConnectionId:source.connectionId}]);
    await act(async()=>pending.resolve(result));
    expect(await screen.findByTitle(name)).toHaveProperty('src','blob:mail');
    expect(api.readPersonalAgentFile.mock.calls).toEqual([['owner','doc51']]);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(1);
    fireEvent.click(button('close'));
    await waitFor(()=>expect(screen.queryByTitle(name)).toBeNull());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mail');
    expect(screen.getByText('Original thread')).toBeTruthy();
    fireEvent.click(button('personalGoogleReply'));
    expect(await screen.findAllByRole('checkbox',{name})).toHaveLength(2);
  });

  it('retries only the failed import and checks a legacy file ID against the current thread',async()=>{
    await open(['doc1']);
    const existing={file:{...result.file,id:'doc1'}};
    api.personalGoogleRequest.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(existing);
    fireEvent.click(button(name));
    await screen.findByText('Offline');
    fireEvent.click(button('retry'));
    await screen.findByTitle(name);
    expect(posted('/mail/attachments')).toEqual(Array(2).fill({reference:'doc1',expectedConnectionId:source.connectionId}));
    expect(api.readPersonalAgentFile.mock.calls).toEqual([['owner','doc1']]);
  });

  it('keeps a card attachment available for replies when the original mailbox page finishes last',async()=>{
    const mailbox=delayed();
    api.personalGoogleRequest.mockReturnValueOnce(mailbox.promise).mockResolvedValueOnce({drafts:[]})
      .mockResolvedValueOnce({...source,mail:[{...message('A'),attachments:[first]}]}).mockResolvedValueOnce(result);
    render(<PersonalAgentMail {...props} initialMail={{...message('A'),connectionId:source.connectionId}}/>);
    fireEvent.click(await screen.findByRole('button',{name}));
    await screen.findByTitle(name);
    fireEvent.click(button('close'));
    await act(async()=>mailbox.resolve({...source,mail:[message('B')]}));
    fireEvent.click(button('personalGoogleReply'));
    expect(await screen.findAllByRole('checkbox',{name})).toHaveLength(2);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(1);
  });

  it('allows a new selection after the file owner loses access to the preview',async()=>{
    await open([first,second]);
    api.personalGoogleRequest.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
    api.readPersonalAgentFile.mockRejectedValueOnce({status:403});
    fireEvent.click(screen.getAllByRole('button',{name})[0]);
    await waitFor(()=>expect(props.showError).toHaveBeenCalledWith('personalPendingUnavailable'));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button',{name})[1]);
    await screen.findByTitle(name);
    expect(posted('/mail/attachments').map(item=>item.reference)).toEqual([first,second]);
  });

  it('does not open an old PDF when the content arrives after changing threads',async()=>{
    const view=await open();
    const pending=delayed();
    api.personalGoogleRequest.mockResolvedValueOnce(result)
      .mockResolvedValueOnce({...source,mail:[{...message('B'),body:'Next thread'}]});
    api.readPersonalAgentFile.mockReturnValueOnce(pending.promise);
    fireEvent.click(button(name));
    await waitFor(()=>expect(api.readPersonalAgentFile).toHaveBeenCalledWith('owner','doc51'));
    view.rerender(<PersonalAgentMail {...props} initialMail={message('B')}/>);
    await screen.findByText('Next thread');
    await act(async()=>pending.resolve(new Blob()));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByTitle(name)).toBeNull();
  });

  it('discards a switched attachment and prevents retries with the invalid connection',async()=>{
    await open();
    api.personalGoogleRequest.mockRejectedValueOnce(Object.assign(new Error('Changed'),{status:409}));
    fireEvent.click(button(name));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
    expect(screen.queryByText('Original thread')).toBeNull();
    expect(button('personalGoogleReply').disabled).toBe(true);
    expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
    expect(api.readPersonalAgentFile).not.toHaveBeenCalled();
  });

  it.each(['close','switch','exit'])('ignores a late import after %s',async action=>{
    const view=await open();
    const pending=delayed();
    api.personalGoogleRequest.mockReturnValueOnce(pending.promise);
    fireEvent.click(button(name));
    expect(posted('/mail/attachments')).toHaveLength(1);
    if (action==='close') fireEvent.click(button('Close'));
    if (action==='exit') view.unmount();
    if (action==='switch') {
      api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[{...message('B'),body:'Next thread'}]});
      view.rerender(<PersonalAgentMail {...props} initialMail={message('B')}/>);
      await screen.findByText('Next thread');
    }
    await act(async()=>pending.resolve(result));
    expect(api.readPersonalAgentFile).not.toHaveBeenCalled();
    expect(props.showError).not.toHaveBeenCalled();
  });
});

describe('mail thread selection', () => {
  const changed = () => Object.assign(new Error('Connection switched'),{status:409});
  it('does not leave a disconnected mailbox visible and keeps local drafts available',async()=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockRejectedValueOnce(changed());
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    fireEvent.click(button('refresh'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
    expect(screen.queryByText('Subject A')).toBeNull();
    fireEvent.click(button('personalGoogleMail_drafts'));
    expect(screen.getByText(draft.subject)).toBeTruthy();
  });

  it('pins thread reads and retries to the mailbox row and refreshes the list after a conflict',async()=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce(changed());
    fireEvent.click(screen.getByText('Subject A'));
    await screen.findByText('Offline');
    fireEvent.click(button('retry'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
    expect(api.personalGoogleRequest.mock.calls.slice(-2)).toEqual(Array(2).fill(['owner','/mail/threads/A?expectedConnectionId=original']));
    expect(button('personalGoogleReply').disabled).toBe(true);
    expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
    expect(screen.queryByText('Summary A')).toBeNull();
    api.personalGoogleRequest.mockResolvedValueOnce({...source,connectionId:'new',mail:[message('C')]});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    fireEvent.click(button('Close'));
    await screen.findByText('Subject C');
    expect(screen.queryByText('Subject A')).toBeNull();
    expect(posted('/actions')).toHaveLength(0);
  });

  it('does not clear a newer mailbox when an old card has the same message id',async()=>{
    const card={...message('A'),subject:'Old card',connectionId:'card:old'};
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[message('A')]})
      .mockResolvedValueOnce({drafts:[]}).mockRejectedValueOnce(changed());
    render(<PersonalAgentMail {...props} initialMail={card}/>);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
    expect(api.personalGoogleRequest).toHaveBeenCalledWith('owner','/mail/threads/A?expectedConnectionId=card%3Aold');
    expect(button('personalGoogleReply').disabled).toBe(true);
    fireEvent.click(button('Close'));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Subject A')).toBeTruthy();
    expect(api.personalGoogleRequest).toHaveBeenCalledTimes(3);
  });

  it.each(['before','after'])('ignores the old mailbox when it arrives %s closing a stale card',async when=>{
    const first=delayed();
    api.personalGoogleRequest.mockReturnValueOnce(first.promise).mockResolvedValueOnce({drafts:[]})
      .mockRejectedValueOnce(changed()).mockResolvedValueOnce({...source,connectionId:'new',mail:[message('C')]});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    render(<PersonalAgentMail {...props} initialMail={{...message('A'),connectionId:'original'}}/>);
    await screen.findByRole('alert');
    const lateMailbox=()=>act(async()=>first.resolve({...source,mail:[message('A')]}));
    if (when==='before') await lateMailbox();
    fireEvent.click(button('Close'));
    await screen.findByText('Subject C');
    if (when==='after') await lateMailbox();
    expect(screen.getByText('Subject C')).toBeTruthy();
    expect(screen.queryByText('Subject A')).toBeNull();
  });

  it('rejects an old card when the returned connection differs even for the same message',async()=>{
    const card={...message('A'),connectionId:'old'};
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[]}).mockResolvedValueOnce({drafts:[]})
      .mockResolvedValueOnce({...source,mail:[{...message('A'),body:'Wrong connection'}]});
    render(<PersonalAgentMail {...props} initialMail={card}/>);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','personalGoogleConnectionChanged');
    expect(screen.queryByText('Wrong connection')).toBeNull();
    expect(button('personalGoogleReply').disabled).toBe(true);
  });

  it('only offers an empty state after a successful read and identifies the active filter', async () => {
    const read = delayed();
    api.personalGoogleRequest.mockReturnValueOnce(read.promise);
    render(<PersonalAgentMail {...props}/>);
    expect(screen.queryByText('personalGoogleNoMail')).toBeNull();
    await act(async () => read.reject(new Error('Offline')));
    await screen.findByRole('alert');
    expect(screen.queryByText('personalGoogleNoMail')).toBeNull();
    fireEvent.click(button('personalGoogleMail_drafts'));
    expect(button('personalGoogleMail_drafts').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(draft.subject)).toBeTruthy();
  });

  it('keeps the body, subject and reply target together when a closed thread resolves last', async () => {
    const old = delayed();
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({...source,mail:[{...message('B'),body:'Full thread B'}]});
    fireEvent.click(screen.getByText('Subject A'));
    fireEvent.click(button('Close'));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('Subject B'));
    await screen.findByText('Full thread B');
    await act(async () => old.resolve({...source,mail:[{...message('A'),body:'Private thread A'}]}));
    const thread = within(screen.getByRole('dialog'));
    expect(thread.getByText('Subject B')).toBeTruthy();
    expect(thread.getByText('Full thread B')).toBeTruthy();
    expect(thread.queryByText('Private thread A')).toBeNull();
    fireEvent.click(button('personalGoogleReply'));
    expect(screen.getByDisplayValue(message('B').from)).toBeTruthy();
    expect(screen.getByDisplayValue('Re: Subject B')).toBeTruthy();
    await waitFor(()=>expect(button('personalGoogleReviewEmail').disabled).toBe(false));
  });

  it('ignores a late error without clearing the new thread’s loading state', async () => {
    const old = delayed(), current = delayed();
    const view = render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    fireEvent.click(screen.getByText('Subject A'));
    view.rerender(<PersonalAgentMail {...props} initialMail={{...message('B'),attachments:['m:a:File.pdf']}}/>);
    await act(async () => old.reject(changed()));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('File.pdf').disabled).toBe(true);
    await act(async () => current.resolve({...source,mail:[{...message('B'),body:'Full thread B'}]}));
    expect(screen.getByText('Full thread B')).toBeTruthy();
  });

  it('discards the prior account’s selected message while its request is pending', async () => {
    const old = delayed();
    const view = render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockReturnValueOnce(old.promise);
    fireEvent.click(screen.getByText('Subject A'));
    localStorage.setItem('clientId','other');
    api.personalGoogleRequest.mockResolvedValueOnce({mail:[]}).mockResolvedValueOnce({drafts:[]});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    view.rerender(<PersonalAgentMail {...props} clientId="other"/>);
    await act(async () => old.resolve({...source,mail:[{...message('A'),body:'Private thread A'}]}));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Private thread A')).toBeNull();
  });
});

describe('saved mail draft attachments', () => {
  it('fetches just the missing selection once and keeps recipients and attachments through review', async () => {
    const extra = delayed();
    api.readPersonalAgentFiles.mockReturnValueOnce(extra.promise);
    await openDraft();
    expect(api.readPersonalAgentFiles).toHaveBeenLastCalledWith('owner',0,'doc51');
    expect(button('personalGoogleReviewEmail').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('personalGoogleMessage'),{target:{value:'Edited text'}});
    await act(async () => extra.resolve({files:[file(51)],total:1}));
    expect((screen.getByRole('checkbox',{name:'File 51.pdf'}) as HTMLInputElement).checked).toBe(true);
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(2);
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,body:'Edited text'}));
  });

  it.each(['timeout','wrong file'])('allows retry after %s and removes only the chosen attachment', async failure => {
    if (failure === 'timeout') api.readPersonalAgentFiles.mockRejectedValueOnce(new Error('Timeout'));
    else api.readPersonalAgentFiles.mockResolvedValueOnce({files:[file(60)],total:1});
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[file(51)],total:1});
    await openDraft();
    const retry = await screen.findByRole('button',{name:'retry'});
    expect(screen.queryByText('File 60.pdf')).toBeNull();
    expect(button('personalGoogleReviewEmail').disabled).toBe(true);
    fireEvent.click(button('personalGoogleReviewEmail'));
    expect(proposal()).toBeUndefined();
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole('checkbox',{name:'File 51.pdf'}));
    expect(api.readPersonalAgentFiles).toHaveBeenCalledTimes(3);
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });

  it('lets the user remove an unavailable attachment without dropping other selections', async () => {
    api.readPersonalAgentFiles.mockResolvedValueOnce({files:[],total:0});
    await openDraft();
    await screen.findByText('personalPendingUnavailable');
    fireEvent.click(button('remove'));
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });

  it('does not reselect a removed attachment when its lookup eventually resolves', async () => {
    const extra = delayed();
    api.readPersonalAgentFiles.mockReturnValueOnce(extra.promise);
    await openDraft();
    fireEvent.click(button('remove'));
    await act(async () => extra.resolve({files:[file(51)],total:1}));
    expect(screen.queryByText('File 51.pdf')).toBeNull();
    fireEvent.click(button('personalGoogleReviewEmail'));
    await waitFor(()=>expect(proposal()).toMatchObject({...draft,attachmentIds:['doc1']}));
  });
});

describe('Google account while writing mail',()=>{
  const compose=async()=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    fireEvent.click(button('personalGoogleCompose'));
    fireEvent.change(screen.getByLabelText('personalGoogleTo'),{target:{value:'to@example.org'}});
    fireEvent.change(screen.getByLabelText('personalGoogleCc'),{target:{value:'cc@example.org'}});
    fireEvent.change(screen.getByLabelText('personalGoogleBcc'),{target:{value:'bcc@example.org'}});
    fireEvent.change(screen.getByLabelText('personalGoogleSubject'),{target:{value:'A private subject'}});
    fireEvent.change(screen.getByLabelText('personalGoogleMessage'),{target:{value:'My draft'}});
  };
  const review=()=>button('personalGoogleReviewEmail');
  it('keeps the draft and its attachment on account change, with only local saving available',async()=>{
    await compose();
    await waitFor(()=>expect(review().disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox',{name:'File 1.pdf'}));
    api.personalGoogleRequest.mockResolvedValueOnce({...status,connectionId:'other'});
    fireEvent.focus(window);
    await screen.findByText('personalGoogleConnectionChanged');
    expect(screen.getByText(source.account)).toBeTruthy();
    expect(review().disabled).toBe(true);
    expect(button('personalGoogleSaveDraft').disabled).toBe(false);
    fireEvent.click(review());
    expect(posted('/actions')).toHaveLength(0);
    fireEvent.click(button('personalGoogleSaveDraft'));
    await waitFor(()=>expect(posted('/drafts')).toEqual([{
      subject:'A private subject',to:['to@example.org'],cc:['cc@example.org'],bcc:['bcc@example.org'],
      body:'My draft',attachmentIds:['doc1'],
    }]));
  });

  it('uses the source of the displayed mailbox even if switched before composing',async()=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockResolvedValueOnce({...status,account:'b@example.org',connectionId:'other'});
    fireEvent.click(button('personalGoogleCompose'));
    await screen.findByText('personalGoogleConnectionChanged');
    expect(review().disabled).toBe(true);
    expect(posted('/actions')).toHaveLength(0);
  });

  it('keeps the active field in view when the account warning reduces the editor height',async()=>{
    await compose();
    await waitFor(()=>expect(review().disabled).toBe(false));
    const body=screen.getByLabelText('personalGoogleMessage');
    const scroll=vi.fn();
    body.scrollIntoView=scroll;
    act(()=>body.focus());
    api.personalGoogleRequest.mockResolvedValueOnce({connected:false});
    fireEvent.focus(window);
    await screen.findByText('personalGoogleConnectionChanged');
    expect(document.activeElement).toBe(body);
    expect(scroll).toHaveBeenCalledWith({block:'nearest'});
    fireEvent.click(button('retry'));
    await waitFor(()=>expect(review().disabled).toBe(false));
    expect(screen.getByDisplayValue('My draft')).toBeTruthy();
    expect(posted('/actions')).toHaveLength(0);
  });

  it('ignores a late proposal after closing and starting a different draft',async()=>{
    await compose();
    await waitFor(()=>expect(review().disabled).toBe(false));
    const pending=delayed();
    api.personalGoogleRequest.mockReturnValueOnce(pending.promise);
    const submit=review();
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(posted('/actions')).toHaveLength(1);
    fireEvent.click(button('Close'));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button('personalGoogleCompose'));
    fireEvent.change(screen.getByLabelText('personalGoogleSubject'),{target:{value:'Second draft'}});
    await act(async()=>pending.resolve({action:{...source,id:'preview'}}));
    expect(screen.getByDisplayValue('Second draft')).toBeTruthy();
    expect(screen.queryByText('Edit reviewed mail')).toBeNull();
  });

  it('preserves a local draft without an inbox, even if Google connects later',async()=>{
    api.personalGoogleRequest.mockRejectedValueOnce(new Error('Disconnected'));
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Disconnected');
    fireEvent.click(button('personalGoogleCompose'));
    fireEvent.focus(window);
    expect(review().disabled).toBe(true);
    expect(button('personalGoogleSaveDraft').disabled).toBe(false);
    expect(screen.getByText('personalGoogleDraftOnly')).toBeTruthy();
  });

  it('checks the original connection on review and leaves all fields available after a conflict',async()=>{
    await compose();
    await waitFor(()=>expect(review().disabled).toBe(false));
    api.personalGoogleRequest.mockRejectedValueOnce(Object.assign(new Error('Conflict'),{status:409}));
    fireEvent.click(review());
    await screen.findByText('personalGoogleConnectionChanged');
    expect(posted('/actions')).toEqual([{expectedConnectionId:source.connectionId,kind:'email.send',data:expect.objectContaining({subject:'A private subject',body:'My draft'})}]);
    expect(review().disabled).toBe(true);
    for(const value of ['A private subject','My draft','to@example.org','cc@example.org','bcc@example.org'])expect(screen.getByDisplayValue(value)).toBeTruthy();
  });

  it('requires a verified original message before replying from a chat card and saves its connection',async()=>{
    const pending=delayed(),actual={...message('A'),from:'actual@example.org',subject:'Actual subject'};
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[]}).mockResolvedValueOnce({drafts:[]}).mockReturnValueOnce(pending.promise);
    render(<PersonalAgentMail {...props} initialMail={message('A')}/>);
    expect((await screen.findByRole('button',{name:'personalGoogleReply'}) as HTMLButtonElement).disabled).toBe(true);
    expect(api.personalGoogleRequest).toHaveBeenCalledWith('owner','/mail/threads/A');
    await act(async()=>pending.resolve({...source,mail:[actual]}));
    fireEvent.click(button('personalGoogleReply'));
    expect(screen.getByDisplayValue(actual.from)).toBeTruthy();
    expect(screen.getByDisplayValue('Re: Actual subject')).toBeTruthy();
    await waitFor(()=>expect(review().disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('personalGoogleMessage'),{target:{value:'Reply'}});
    fireEvent.click(button('personalGoogleSaveDraft'));
    expect(posted('/drafts')).toEqual([expect.objectContaining({threadId:'A',replyToMessageId:'A',replyConnectionId:source.connectionId,to:[actual.from]})]);
  });

  it('keeps a missing reply target locked on focus even when the Google account is unchanged',async()=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[message('A')]});
    fireEvent.click(screen.getByText('Subject A'));
    await waitFor(()=>expect(button('personalGoogleReply').disabled).toBe(false));
    fireEvent.click(button('personalGoogleReply'));
    await waitFor(()=>expect(review().disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('personalGoogleMessage'),{target:{value:'Keep me'}});
    api.personalGoogleRequest.mockRejectedValueOnce(Object.assign(new Error('Missing'),{status:409,code:'google_reply_unavailable'}));
    fireEvent.click(review());
    await screen.findByText('personalGoogleReplyUnavailable');
    await act(async()=>{fireEvent.focus(window);});
    expect(screen.getByText('personalGoogleReplyUnavailable')).toBeTruthy();
    expect(screen.getByText(source.account)).toBeTruthy();
    expect(screen.getByDisplayValue('Keep me')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'retry'})).toBeNull();
    expect(review().disabled).toBe(true);
    expect(posted('/actions')).toHaveLength(1);
    fireEvent.click(button('personalGoogleSaveDraft'));
    expect(posted('/drafts')).toEqual([expect.objectContaining({body:'Keep me',replyConnectionId:source.connectionId})]);
  });

  it.each([
    {...source,connectionId:'other',mail:[message('A')]},
    {...source,mail:[message('B')]},
    {...source,mail:[{...message('A'),threadId:'unrelated'}]},
  ])('blocks an unverified message or thread from a mailbox row',async response=>{
    render(<PersonalAgentMail {...props}/>);
    await screen.findByText('Subject A');
    api.personalGoogleRequest.mockResolvedValueOnce(response);
    fireEvent.click(screen.getByText('Subject A'));
    await screen.findByRole('alert');
    expect(button('personalGoogleReply').disabled).toBe(true);
    expect(posted('/actions')).toHaveLength(0);
  });

  it.each([undefined,'other'])('does not assign the current connection to an old reply draft (%s)',async replyConnectionId=>{
    api.personalGoogleRequest.mockResolvedValueOnce({...source,mail:[]}).mockResolvedValueOnce({drafts:[
      {...draft,attachmentIds:[],threadId:'thread',replyToMessageId:'mail',replyConnectionId},
    ]});
    await openDraft();
    expect(await screen.findByText('personalGoogleReplyUnavailable')).toBeTruthy();
    expect(review().disabled).toBe(true);
    expect(screen.getByDisplayValue(draft.body)).toBeTruthy();
    expect(button('personalGoogleSaveDraft').disabled).toBe(false);
  });

  it('retains the approved source when returning to edit a proposal',async()=>{
    await compose();
    await waitFor(()=>expect(review().disabled).toBe(false));
    const original={...source,account:'original@example.org',connectionId:'reviewed'};
    api.personalGoogleRequest.mockResolvedValueOnce({action:{...original,id:'review',data:{...draft,attachmentIds:[]}}});
    fireEvent.click(review());
    fireEvent.click(await screen.findByText('Edit reviewed mail'));
    await screen.findByText('personalGoogleConnectionChanged');
    expect(screen.getByText(original.account)).toBeTruthy();
    expect(screen.getByDisplayValue(draft.body)).toBeTruthy();
    expect(review().disabled).toBe(true);
  });
});

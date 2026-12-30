// @vitest-environment jsdom
import React from 'react';
import {act,render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PersonalAgentConversation, type PersonalRoomDelivery} from './PersonalAgentConversation';
import {encodeJevAction} from '../utils/personalChoiceDomain';
import {COMPOSITION_END_GRACE_MS} from '../utils/keyboardComposition';
import type {Message} from '../utils/types';
const mocks=vi.hoisted(()=>({send:vi.fn(),queue:vi.fn(),upload:vi.fn(),add:vi.fn(),failed:vi.fn(),replace:vi.fn(),discard:vi.fn(),delivery:vi.fn(),choice:vi.fn(),initial:[] as Message[],retry:undefined as undefined|((message:Message)=>void)}));
vi.mock('../utils/socket',()=>({sendMessageAndAskAI:mocks.send,queueCodeAgentInput:mocks.queue,uploadMediaMessage:mocks.upload,interruptCodeAgentTurn:vi.fn(),requestCodeWorkspaceAssetUrl:vi.fn(),requestCodeWorkspaceFile:vi.fn()}));
vi.mock('./PersonalAgentTaskDetail',()=>({PersonalAgentTaskDetailView:()=>null}));
vi.mock('./MessageList',()=>({MessageList:React.forwardRef((props:any,ref)=>{
  mocks.retry=props.onRetryPersonalMessage;
  mocks.initial=props.initialPersonalDeliveries;
  mocks.choice.mockImplementation(props.onSendPersonalChoice ?? (()=>{throw new Error('Choice unavailable');}));
  mocks.delivery.mockImplementation(props.onPersonalDelivery);
  React.useImperativeHandle(ref,()=>({
    addOptimisticMessage:mocks.add, markOptimisticMessageFailed:mocks.failed,
    replaceOptimisticMessage:mocks.replace, discardOptimisticMessage:mocks.discard, scrollToBottom:vi.fn(),
  }));
  return <span data-testid="outbox">{props.initialPersonalDeliveries.length}</span>;
})}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('@iconify/react',()=>({Icon:()=>null}));
vi.mock('@heroui/react',()=>({Button:({onPress,isDisabled,children,...props}:any)=><button aria-label={props['aria-label']} disabled={isDisabled} onClick={onPress}>{children}</button>}));
function openConversation(ensure: React.ComponentProps<typeof PersonalAgentConversation>["ensureRoomSessionReady"], showError = vi.fn(), running=false) {
  const deliveries = new Map<string,PersonalRoomDelivery>();
  const conversation=(id:string)=><PersonalAgentConversation key={id} deliveries={deliveries}
    room={{id,creatorId:'owner',name:'Assistant',createdAt:'2026-10-06T10:00:00Z',personalAgentOwnerId:'owner',
      personalAgentThreadKind:id==='room'?'main':'task',codeAgentStatus:running?'running':'idle'}}
    clientId="owner" username="Owner" roomPermissions={{canPost:true,canUseCodeAgent:true} as any}
    isRoomSessionReady canUseRetainedRoomAccess ensureRoomSessionReady={ensure} onRoomUpdated={vi.fn()}
    onRoomDeleted={vi.fn()} onRoomAccessDenied={vi.fn()} onBack={vi.fn()} onComputer={vi.fn()} showError={showError}/>;
  const {rerender}=render(conversation('room'));
  return {deliveries,select:(id:string)=>rerender(conversation(id))};
}
function typeDraft(text:string){
  const editor=screen.getByRole('textbox');
  Object.defineProperty(editor,'innerText',{configurable:true,value:text});
  editor.textContent=text;
  fireEvent.input(editor);
}
function sendDraft(){
  typeDraft('First question');
  fireEvent.click(screen.getByRole('button',{name:'sendMessage'}));
  return mocks.add.mock.calls[0][0] as Message;
}
async function attachImage(id:string){
  mocks.upload.mockResolvedValueOnce({id,content:'private',localMediaPreviewUrl:'blob:private',
    mediaAsset:{kind:'image',filename:id+'.jpg',byteSize:500}});
  const file=screen.getByTestId('personal-agent-conversation').querySelector('input[type=file]')!;
  fireEvent.change(file,{target:{files:[new File(['image'],id+'.jpg',{type:'image/jpeg'})]}});
  await screen.findByText(id+'.jpg');
}
afterEach(()=>{vi.useRealTimers();cleanup();localStorage.clear();vi.resetAllMocks();});

it.each([false,true])('keeps an image draft through IME confirmation and sends once on a later Enter (queued %s)',async running=>{
  openConversation(vi.fn().mockResolvedValue(undefined),vi.fn(),running);
  await attachImage('train');
  const editor=screen.getByRole('textbox');
  const transport=running?mocks.queue:mocks.send;
  transport.mockImplementationOnce(async params=>{
    const saved={...params,id:'saved',turnId:'turn',clientId:'owner',codeAgentImageMessageIds:params.imageMessageIds};
    return running?saved:{userMessage:saved};
  });
  vi.useFakeTimers({toFake:['Date']});
  typeDraft('查一下车次');
  const draft=localStorage.getItem('roomtalk.textDraft.owner.room');
  fireEvent.keyDown(editor,{key:'Enter',isComposing:true});
  fireEvent.keyDown(editor,{key:'Enter',keyCode:229});
  fireEvent.compositionStart(editor);
  fireEvent.keyDown(editor,{key:'Enter'});
  fireEvent.compositionEnd(editor);
  fireEvent.keyDown(editor,{key:'Enter',keyCode:229,isComposing:false});
  await act(async()=>{fireEvent.keyDown(editor,{key:'Enter'});});
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.queue).not.toHaveBeenCalled();
  vi.advanceTimersByTime(COMPOSITION_END_GRACE_MS);
  expect(fireEvent.keyDown(editor,{key:'Enter',shiftKey:true})).toBe(true);
  expect(mocks.add).not.toHaveBeenCalled();
  expect(editor.textContent).toBe('查一下车次');
  expect(screen.getByText('train.jpg')).toBeTruthy();
  expect(localStorage.getItem('roomtalk.textDraft.owner.room')).toBe(draft);
  await act(async()=>{expect(fireEvent.keyDown(editor,{key:'Enter'})).toBe(false);});
  expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({content:'查一下车次',imageMessageIds:['train']}));
  expect(running?mocks.send:mocks.queue).not.toHaveBeenCalled();
  expect(editor.textContent).toBe('');
  expect(screen.queryByText('train.jpg')).toBeNull();
});

it.each([false,true])('retains failed image sends only in their room and retries the original ID (queued %s)',async running=>{
  const {deliveries,select}=openConversation(vi.fn().mockResolvedValue(undefined),vi.fn(),running);
  await attachImage('image');
  const transport=running?mocks.queue:mocks.send;
  transport.mockRejectedValueOnce(new Error('Offline'));
  const local=sendDraft();
  await waitFor(()=>expect(mocks.failed).toHaveBeenCalledOnce());
  typeDraft(local.content); // identical text, different draft
  select('side');
  expect(mocks.initial).toHaveLength(0);
  expect(screen.getByRole('textbox').textContent).toBe('');
  select('room');
  expect(mocks.initial).toEqual([{...local,deliveryStatus:'failed',deliveryError:'Offline'}]);
  expect(transport).toHaveBeenCalledOnce();
  const saved={...local,id:'saved',turnId:'turn'};
  transport.mockResolvedValueOnce(running?saved:{userMessage:saved});
  await act(async()=>mocks.retry!(mocks.initial[0]));
  expect(transport.mock.calls[1][0]).toEqual(transport.mock.calls[0][0]);
  expect(transport.mock.calls[1][0].imageMessageIds).toEqual(['image']);
  expect(deliveries.size).toBe(0);
  expect(screen.getByRole('textbox').textContent).toBe(local.content);
  expect(JSON.parse(localStorage.getItem('roomtalk.textDraft.owner.room')!).text).toBe(local.content);
});

it.each(['send','remove'])('keeps the next image separate from retry and releases it on %s',async action=>{
  const {deliveries,select}=openConversation(vi.fn().mockResolvedValue(undefined));
  await attachImage('first');
  mocks.send.mockRejectedValueOnce(new Error('Offline')).mockImplementation(async params=>({
    userMessage:{...params,id:'saved',turnId:'turn',clientId:'owner',codeAgentImageMessageIds:params.imageMessageIds},
  }));
  sendDraft();
  await waitFor(()=>expect(mocks.failed).toHaveBeenCalledOnce());
  typeDraft('Next question');
  await attachImage('next');
  select('side');
  expect(screen.queryByText('next.jpg')).toBeNull();
  select('room');
  expect(screen.getByText('next.jpg')).toBeTruthy();
  await act(async()=>mocks.retry!(mocks.initial[0]));
  expect(mocks.send.mock.calls[1][0].imageMessageIds).toEqual(['first']);
  expect(screen.getByText('next.jpg')).toBeTruthy();
  expect(deliveries.get('room')?.attachments).toEqual([{id:'next',kind:'image',filename:'next.jpg'}]);
  expect(localStorage.getItem('roomtalk.textDraft.owner.room')).not.toContain('next.jpg');
  if(action==='remove'){
    fireEvent.click(screen.getByRole('button',{name:'remove'}));
    expect(mocks.send).toHaveBeenCalledTimes(2);
  } else {
    fireEvent.click(screen.getByRole('button',{name:'sendMessage'}));
    await waitFor(()=>expect(mocks.send).toHaveBeenCalledTimes(3));
    expect(mocks.send.mock.calls[2][0]).toMatchObject({content:'Next question',imageMessageIds:['next']});
  }
  expect(deliveries.size).toBe(0);
  select('side');
  select('room');
  expect(screen.queryByText('next.jpg')).toBeNull();
});

it('makes a preparing send retryable immediately without letting late readiness send in the background',async()=>{
  let ready!:()=>void;
  const {select}=openConversation(vi.fn().mockReturnValueOnce(new Promise<void>(resolve=>{ready=resolve;})));
  const local=sendDraft();
  await act(async()=>select('side'));
  select('room');
  expect(mocks.initial[0]).toMatchObject({clientMessageId:local.id,deliveryStatus:'failed'});
  expect(screen.getByRole('textbox').textContent).toBe('');
  await act(async()=>ready());
  expect(mocks.send).not.toHaveBeenCalled();
  mocks.send.mockResolvedValueOnce({userMessage:{...local,id:'saved',turnId:'turn'}});
  await act(async()=>mocks.retry!(mocks.initial[0]));
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({clientMessageId:local.id}));
});

it.each(['accepted','failed','history','removed','replaced','revoked'])('settles a delayed %s send after switching rooms',async scenario=>{
  let finish!:()=>void;
  mocks.send.mockImplementationOnce(params=>new Promise((resolve,reject)=>{
    finish=()=>scenario==='accepted'||scenario==='removed'||scenario==='replaced'
      ? resolve({userMessage:{...params,id:'saved',clientId:'owner',turnId:'turn'}})
      : reject(new Error('Late failure'));
  }));
  const {select,deliveries}=openConversation(vi.fn().mockResolvedValue(undefined));
  const local=sendDraft();
  await waitFor(()=>expect(mocks.send).toHaveBeenCalledOnce());
  select('side');
  if(scenario==='revoked')deliveries.delete('room');
  select('room');
  if(scenario==='revoked')expect(mocks.initial).toHaveLength(0);
  else expect(screen.getByRole('textbox').textContent).toBe('');
  if(scenario==='history'){
    await act(async()=>mocks.delivery([{...local,id:'saved',turnId:'turn'}]));
    expect(localStorage.getItem('roomtalk.textDraft.owner.room')).toBeNull();
  }
  if(scenario==='removed')mocks.delivery([],new Set(['saved']));
  if(scenario==='replaced')mocks.delivery([]);
  await act(async()=>finish());
  expect(mocks.send).toHaveBeenCalledOnce();
  expect(mocks.failed).toHaveBeenCalledTimes(scenario==='failed'?1:0);
  expect(mocks.discard).toHaveBeenCalledTimes(scenario==='removed'||scenario==='replaced'?1:0);
  if(scenario==='replaced'){
    expect(mocks.discard).toHaveBeenCalledWith(expect.objectContaining({id:local.id}),true);
    expect(mocks.replace).not.toHaveBeenCalled();
  }
  if(scenario==='accepted')expect(mocks.replace).toHaveBeenCalledOnce();
  expect(deliveries.size).toBe(scenario==='failed'?1:0);
});

it.each(['failed','pending','same tick'])('discards a %s send inserted and removed in the same replay',async timing=>{
  let timeout!:()=>void;
  mocks.send.mockReturnValueOnce(new Promise((_resolve,reject)=>{timeout=()=>reject(new Error('Timeout'));}));
  const {select,deliveries}=openConversation(vi.fn().mockResolvedValue(undefined));
  const local=sendDraft();
  await waitFor(()=>expect(mocks.send).toHaveBeenCalledOnce());
  select('side');
  if(timing==='failed')await act(async()=>timeout());
  select('room');
  const saved={...local,id:'server-id',turnId:'turn'};
  const deleted=new Set([saved.id]);
  mocks.delivery([{...saved,codeAgentImageMessageIds:['different']}],deleted);
  expect(mocks.discard).not.toHaveBeenCalled();
  await act(async()=>{
    if(timing==='same tick')timeout();
    mocks.delivery([saved],deleted);
    if(timing==='pending')timeout();
  });
  expect(mocks.discard).toHaveBeenCalledOnce();
  expect(mocks.discard.mock.calls[0][0].clientMessageId).toBe(local.clientMessageId);
  expect(mocks.failed).not.toHaveBeenCalled();
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(deliveries.size).toBe(0);
  expect(localStorage.getItem('roomtalk.textDraft.owner.room')).toBeNull();
});

it('retires a failed send when matching history is restored and ignores a stale retry',async()=>{
  const {deliveries,select}=openConversation(vi.fn().mockResolvedValue(undefined));
  mocks.send.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  const local=sendDraft();
  await waitFor(()=>expect(mocks.failed).toHaveBeenCalledOnce());
  select('side');
  select('room');
  const failed=mocks.initial[0];
  const saved={...local,id:'server-id',turnId:'turn'};
  mocks.delivery([{...saved,content:'Different text'}]);
  expect(deliveries.size).toBe(1);
  mocks.delivery([saved]);
  expect(deliveries.size).toBe(0);
  expect(localStorage.getItem('roomtalk.textDraft.owner.room')).toBeNull();
  await act(async()=>mocks.retry!(failed));
  expect(mocks.send).toHaveBeenCalledOnce();
});

it('restores a failed choice in the original panel with the same ID',async()=>{
  const {deliveries,select}=openConversation(vi.fn().mockResolvedValue(undefined));
  const content=encodeJevAction({panelId:'trip',threadId:'room',candidateSetVersion:1,optionId:'rail'});
  mocks.send.mockRejectedValueOnce(new Error('Offline'));
  await act(async()=>{await expect(mocks.choice(content)).rejects.toThrow('Offline');});
  select('side');
  expect(mocks.initial).toHaveLength(0);
  select('room');
  expect(mocks.initial[0]).toMatchObject({deliveryAction:'personal-choice',deliveryStatus:'failed',deliveryError:'Offline'});
  mocks.send.mockResolvedValueOnce({userMessage:{...mocks.initial[0],turnId:'trip-turn'}});
  await act(async()=>mocks.choice(content,true));
  expect(mocks.send.mock.calls[1][0]).toEqual(mocks.send.mock.calls[0][0]);
  expect(deliveries.size).toBe(0);
});
it('retries the same failed personal message with its images and leaves a newer composer draft untouched',async()=>{
 const ensure=vi.fn().mockResolvedValue(undefined),showError=vi.fn();
 mocks.upload.mockResolvedValue({id:'image',mediaAsset:{kind:'image',filename:'picture.jpg'}});
 mocks.send.mockRejectedValueOnce(new Error('Transport interrupted')).mockImplementation(async params=>({userMessage:{id:params.clientMessageId,clientMessageId:params.clientMessageId,roomId:'room',clientId:'owner',turnId:'turn',content:params.content,codeAgentImageMessageIds:params.imageMessageIds},aiStarted:false}));
 openConversation(ensure,showError);
 const file=screen.getByTestId('personal-agent-conversation').querySelector('input[type=file]')!;
 fireEvent.change(file,{target:{files:[new File(['actual image'],'picture.jpg',{type:'image/jpeg'})]}});await screen.findByText('picture.jpg');
 const editor=screen.getByRole('textbox');Object.defineProperty(editor,'innerText',{configurable:true,value:'Read this picture'});editor.textContent='Read this picture';fireEvent.input(editor);fireEvent.click(screen.getByRole('button',{name:'sendMessage'}));
 await waitFor(()=>expect(mocks.failed).toHaveBeenCalled());
 const message={...mocks.add.mock.calls[0][0],deliveryStatus:'failed'};
 Object.defineProperty(editor,'innerText',{configurable:true,value:'A newer unsent draft'});editor.textContent='A newer unsent draft';fireEvent.input(editor);
 mocks.retry!(message);await waitFor(()=>expect(mocks.send).toHaveBeenCalledTimes(2));
 expect(mocks.send.mock.calls[1][0]).toEqual(mocks.send.mock.calls[0][0]);expect(mocks.send.mock.calls[1][0].imageMessageIds).toEqual(['image']);expect(editor.textContent).toBe('A newer unsent draft');expect(mocks.replace).toHaveBeenCalledWith(message.clientMessageId,expect.objectContaining({id:message.clientMessageId,content:'Read this picture'}));
});

it('keeps the next draft editable while reconnecting and waiting for the first acknowledgement', async () => {
  let ready!: () => void;
  let finish!: () => void;
  const ensure = vi.fn(() => new Promise<void>(resolve => { ready = resolve; }));
  mocks.send.mockImplementationOnce(({clientMessageId}) => new Promise(resolve => {
    finish = () => resolve({ userMessage: { id: 'saved', clientMessageId, clientId:'owner', roomId:'room', turnId:'turn', content: 'First question' } });
  }));
  openConversation(ensure);
  const editor = screen.getByRole('textbox');
  const type = (text: string) => {
    Object.defineProperty(editor, 'innerText', { configurable: true, value: text });
    editor.textContent = text;
    fireEvent.input(editor);
  };
  type('First question');
  fireEvent.click(screen.getByRole('button', { name: 'sendMessage' }));
  expect(editor.getAttribute('contenteditable')).toBe('true');
  type('New draft');
  ready();
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0][0].content).toBe('First question');
  expect(editor.textContent).toBe('New draft');
  expect(editor.getAttribute('contenteditable')).toBe('true');
  type('New draft continued');
  finish();
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledTimes(1));
  expect(editor.textContent).toBe('New draft continued');
});

it.each(['removed', 'late', 'reloaded', 'unrelated'])('reconciles a %s receipt with the pending send and preserves a new draft', async scenario => {
  let finish!: () => void;
  mocks.send.mockImplementationOnce(params => new Promise((resolve, reject) => {
    finish = () => scenario === 'removed'
      ? reject(Object.assign(new Error('Removed'), {code: 'PERSONAL_INPUT_REMOVED'}))
      : resolve({userMessage: {id: 'saved', clientMessageId: params.clientMessageId, roomId: 'room',
          clientId: 'owner', content: params.content, codeAgentQueuedInput: {state: 'queued'}}});
  }));
  openConversation(vi.fn().mockResolvedValue(undefined));
  const editor = screen.getByRole('textbox');
  const type = (text: string) => {
    Object.defineProperty(editor, 'innerText', {configurable: true, value: text});
    editor.textContent = text;
    fireEvent.input(editor);
  };
  type('Original input');
  fireEvent.click(screen.getByRole('button', {name: 'sendMessage'}));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
  const local = mocks.add.mock.calls[0][0];
  if (scenario === 'reloaded') mocks.delivery([]);
  else if (scenario !== 'removed') mocks.delivery([], new Set([scenario === 'late' ? 'saved' : 'other']));
  type('Next question');
  finish();
  await waitFor(() => expect(screen.getByTestId('outbox').textContent).toBe('0'));
  expect(mocks.failed).not.toHaveBeenCalled();
  if (scenario === 'unrelated') {
    expect(mocks.replace).toHaveBeenCalledOnce();
    expect(mocks.discard).not.toHaveBeenCalled();
  } else {
    expect(mocks.discard).toHaveBeenCalledWith(expect.objectContaining({clientMessageId: local.clientMessageId}), scenario === 'reloaded');
    expect(mocks.replace).not.toHaveBeenCalled();
  }
  expect(editor.textContent).toBe('Next question');
  expect(JSON.parse(localStorage.getItem('roomtalk.textDraft.owner.room')!).text).toBe('Next question');
});

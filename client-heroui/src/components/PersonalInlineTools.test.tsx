// @vitest-environment jsdom
import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PersonalInlineTool,PersonalSearchToolCard} from './PersonalInlineTools';
import {readPersonalInlineSteps,type PersonalWorkspaceOpener} from '../utils/personalToolSteps';
import type {Message} from '../utils/types';
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string,args?:Record<string,unknown>)=>
 key==='personalToolView' ? `${key} ${args?.name}` : args ? `${key} ${JSON.stringify(args)}` : key})}));
vi.mock('@iconify/react',()=>({Icon:()=>null}));
vi.mock('@heroui/react',()=>({Spinner:()=>null}));
afterEach(cleanup);
function PersonalInlineTools({messages,active,open}:{messages:Message[];active:boolean;open?:PersonalWorkspaceOpener}){
 return readPersonalInlineSteps(messages).map(step=><PersonalInlineTool key={step.id} step={step} active={active} open={open}/>);
}
const mail={id:'message',threadId:'thread',sender:'Sender',from:'sender@example.org',to:['owner@example.org'],subject:'Actual subject',body:'Actual message body',date:'2026-10-06T10:00:00Z',unread:true,label:'Inbox',attachments:[]};
function history(command:string,result:unknown):Message[]{return [{id:'call',roomId:'room',clientId:'ai',username:'Agent',timestamp:'2026-10-06T10:00:00Z',content:command,messageType:'tool_call',toolCallId:'call',toolName:'exec_command',toolArgs:{cmd:command}},{id:'result',roomId:'room',clientId:'ai',username:'Agent',timestamp:'2026-10-06T10:00:01Z',messageType:'tool_result',toolCallId:'call',content:'Process exited with code 0\n'+JSON.stringify(result),toolOutputPreview:'truncated preview'}];}
it('opens the exact last message through the personal workspace and keeps full receipts beyond the preview',()=>{
 const open=vi.fn();render(<PersonalInlineTools messages={history('roomtalk google thread --id thread --json',{success:true,tool:'PersonalGoogle',messages:[{...mail,id:'earlier'},mail],truncated:true})} active={false} open={open}/>);
 expect(screen.getByText(mail.sender)).toBeTruthy();expect(screen.getByText(mail.subject)).toBeTruthy();expect(screen.getByText(mail.body)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'personalToolOpenMail'}));expect(open).toHaveBeenCalledWith('mail',mail);
 expect(screen.getByText('personalToolMailExcerpt')).toBeTruthy();
});
it('carries the thread receipt connection into Mail, not an individual message field',()=>{
 const open=vi.fn();
 const messages=history('roomtalk google thread --id thread --json',{
  success:true,tool:'PersonalGoogle',connectionId:'thread-owner',messages:[{...mail,connectionId:'not-the-source'}],truncated:false,
 });
 render(<PersonalInlineTools messages={messages} active={false} open={open}/>);
 fireEvent.click(screen.getByRole('button',{name:'personalToolOpenMail'}));
 expect(open).toHaveBeenCalledExactlyOnceWith('mail',{...mail,connectionId:'thread-owner'});
});
it('keeps a readable link name for a search result with a blank title',()=>{
 const url='https://example.org/'+ 'stock'.repeat(48);
 const step=readPersonalInlineSteps(history('roomtalk search web --objective research --query public --json',{results:[{url,title:'   '}],warnings:[],truncated:false}))[0];
 render(<PersonalSearchToolCard step={step} active={false}/>);
 const link=screen.getByRole('link',{name:url});
 expect(link.getAttribute('href')).toBe(url);
 expect(link.getAttribute('target')).toBe('_blank');
 expect(link.getAttribute('rel')).toBe('noopener noreferrer');
});
it('deduplicates real search URLs, excludes unreadable unsafe results and reports paused/error states honestly',()=>{
 const step=readPersonalInlineSteps(history('roomtalk search web --objective research --query public --json',{results:[{url:'https://example.org/source',title:'Observed source'},{url:'https://example.org/source',title:'Observed source'}],warnings:['Bounded result','Bounded result'],truncated:true}))[0];
 const {rerender}=render(<PersonalSearchToolCard step={step} active={false}/>);
 expect(screen.getAllByRole('link')).toHaveLength(1);expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.org/source');expect(screen.getAllByText('Bounded result')).toHaveLength(1);
 expect(screen.getByText('personalToolSearchTruncated')).toBeTruthy();
 rerender(<PersonalSearchToolCard step={{...step,loading:true,result:null}} active={false}/>);expect(screen.getByText('personalToolSearchStopped {"count":0}')).toBeTruthy();
 rerender(<PersonalSearchToolCard step={{...step,result:{results:[{url:'javascript:alert(1)'}],warnings:[],truncated:false}}} active={false}/>);expect(screen.queryByRole('link')).toBeNull();expect(screen.getByRole('alert').textContent).toBe('personalToolSearchUnreadable');
 rerender(<PersonalSearchToolCard step={{...step,result:{error:'Provider rate limited'}}} active={false}/>);expect(screen.getByRole('alert').textContent).toBe('Provider rate limited');
});
it.each([
 {command:'memory save --file memory.json',name:'personalAgentMemory',target:['memory','memory'],receipt:{tool:'PersonalMemory',memory:{id:'memory',text:'Private note'}}},
 {command:'memory merge --file entries.json',name:'personalAgentMemory',target:['memory','combined'],receipt:{tool:'PersonalMemory',memory:{id:'combined'}}},
 {command:'goal create --file goal.json',name:'personalAgentGoals',target:['goals'],receipt:{tool:'PersonalGoal',goal:{id:'goal'}}},
 {command:'task list',name:'personalToolAgentProgress',target:['activity'],receipt:{tasks:[]}},
])('shows only a single named action for $command',({command,name,target,receipt})=>{
 const messages=history(`roomtalk ${command} --json`,{success:true,...receipt});
 const open=vi.fn(),label=`personalToolView ${name}`;
 const {container,rerender}=render(<PersonalInlineTools messages={messages} active={false} open={open}/>);
 expect(container.textContent).toBe(label);
 expect(screen.getAllByRole('button')).toHaveLength(1);
 fireEvent.click(screen.getByRole('button',{name:label}));
 expect(open).toHaveBeenCalledExactlyOnceWith(...target);
 rerender(<PersonalInlineTools messages={messages} active={false}/>);
 expect((screen.getByRole('button',{name:label}) as HTMLButtonElement).disabled).toBe(true);
});
it('marks pending tools as working only during the active run',()=>{
 const messages=history('roomtalk task list --json',null).slice(0,1);
 const {rerender}=render(<PersonalInlineTools messages={messages} active/>);
 expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('true');
 expect(screen.queryByRole('status')).toBeNull();
 rerender(<PersonalInlineTools messages={messages} active={false}/>);
 expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('false');
 expect(screen.getByRole('status').textContent).toBe('personalToolNoResult');
});
it.each([
 {reason:'nonzero exit',result:{exitCode:2},receipt:{success:true}},
 {reason:'error flag',result:{isError:true},receipt:{success:true}},
 {reason:'unsuccessful receipt',result:{exitCode:0},receipt:{success:false}},
])('reports $reason without exposing a saved memory target',({result,receipt})=>{
 const messages=history('roomtalk memory save --json',{...receipt,tool:'PersonalMemory',memory:{id:'private-entry'}});
 messages[1]={...messages[1],...result};
 const open=vi.fn();
 render(<PersonalInlineTools messages={messages} active={false} open={open}/>);
 expect(screen.getByRole('alert').textContent).toBe('personalToolFailed');
 fireEvent.click(screen.getByRole('button',{name:'personalToolView personalAgentMemory'}));
 expect(open).toHaveBeenCalledExactlyOnceWith('memory');
});
it('keeps the specific error instead of the generic failure label',()=>{
 const error='Write rejected: '+ 'x'.repeat(250);
 const messages=history('roomtalk goal create --file goal.json --json',{success:false,error});
 messages[1]={...messages[1],exitCode:1,isError:true};
 render(<PersonalInlineTools messages={messages} active={false}/>);
 expect(screen.getByRole('alert').textContent).toBe(error);
 expect(screen.queryByText('personalToolFailed')).toBeNull();
});
it('does not treat a tool message, profile, forgotten note or failed write as a saved memory',()=>{
 const open=vi.fn(),receipt={tool:'PersonalMemory',success:true,memory:{id:'private-entry'}};
 const {rerender}=render(<PersonalInlineTools messages={[]} active={false} open={open}/>);
 for (const messages of [
  history('roomtalk memory set --json',{...receipt,memory:'about me'}),
  history('roomtalk memory forget --json',{...receipt,id:'gone'}),
  history('roomtalk memory save --json',{...receipt,memory:{}}),
  history('roomtalk memory save --json',{...receipt,success:false,error:'Rejected'}),
  history('roomtalk memory save --json',{...receipt,error:'Write blocked'}),
  history('roomtalk memory save --json',receipt).map(message=>({...message,isError:true})),
  history('roomtalk memory save --json',receipt).slice(0,1),
 ]){
  open.mockClear();
  rerender(<PersonalInlineTools messages={messages} active={false} open={open}/>);
  fireEvent.click(screen.getByRole('button'));expect(open).toHaveBeenCalledExactlyOnceWith('memory');
 }
});
it('groups only consecutive successful file redirects without hiding failures or messages',()=>{
 const search=(id:string,exitCode=0)=>history('roomtalk search web --json > out.json',null)
   .map(message=>({...message,id:id+message.id,toolCallId:id,exitCode,content:''}));
 const first=search('a'),second=search('b'),third=search('c');
 const {rerender}=render(<PersonalInlineTools messages={[...first,...second,...third]} active={false}/>);
 expect(screen.getByText('personalToolSearchSavedBatch {"count":3}')).toBeTruthy();
 rerender(<PersonalInlineTools messages={[...first,...search('bad',1),...second]} active={false}/>);
 expect(screen.getAllByText('personalToolSearchSavedToFile')).toHaveLength(2);
 expect(screen.getByRole('alert').textContent).toBe('personalToolSearchUnreadable');
 rerender(<PersonalInlineTools messages={[...first,{...third[0],messageType:'ai',content:'Next'},...second]} active={false}/>);
 expect(screen.getAllByText('personalToolSearchSavedToFile')).toHaveLength(2);
});
it('shows successful redirected searches as saved results and preserves actual failures',()=>{
 const messages=history('/bin/sh -lc "roomtalk search web --objective research --query public --json > /workspace/ski-search.json"',null);
 messages[1]={...messages[1],content:'',exitCode:0,isError:false};
 const {container,rerender}=render(<PersonalInlineTools messages={messages} active={false}/>);
 expect(container.textContent).toBe('personalToolSearchSavedToFile');expect(screen.queryByRole('alert')).toBeNull();
 rerender(<PersonalInlineTools messages={[messages[0],{...messages[1],exitCode:1,isError:true}]} active={false}/>);
 expect(screen.getByRole('alert').textContent).toBe('personalToolSearchUnreadable');expect(screen.queryByText('personalToolSearchSavedToFile')).toBeNull();
 rerender(<PersonalInlineTools messages={[messages[0],{...messages[1],exitCode:1,isError:true,content:JSON.stringify({success:false,error:'Parallel search failed: rate limited'})}]} active={false}/>);
 expect(screen.getByRole('alert').textContent).toBe('Parallel search failed: rate limited');
 rerender(<PersonalInlineTools messages={history('roomtalk search web --objective research --query public --json',null).map(message=>({...message,exitCode:0,content:message.messageType==='tool_result'?'':message.content}))} active={false}/>);
 expect(screen.getByRole('alert').textContent).toBe('personalToolSearchUnreadable');
});

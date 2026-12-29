// @vitest-environment jsdom
import {HeroUIProvider} from '@heroui/react';
import type {ReactElement} from 'react';
import {act,cleanup,fireEvent,render as renderView,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {PersonalAgentConnections} from './PersonalAgentConnections';
import {signalPersonalAgentUpdate} from '../utils/personalAgentUpdates';
const api=vi.hoisted(()=>({personalGoogleRequest:vi.fn()}));
vi.mock('../utils/personalAgent',()=>api);
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
const render=(view:ReactElement)=>renderView(view,{wrapper:({children})=><HeroUIProvider disableAnimation>{children}</HeroUIProvider>});
const props=()=>({clientId:'owner',query:'',onOpen:vi.fn(),computerStatus:'connected' as const,onComputer:vi.fn(),showError:vi.fn()});
const google={configured:true,connected:true,account:'owner@example.com',connectionId:'grant-1'};
describe('personal app navigation',()=>{
  beforeEach(()=>{localStorage.setItem('clientId','owner');vi.clearAllMocks();api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>Promise.resolve(path==='/google'?google:{state:'disabled'}));});
  afterEach(()=>{cleanup();localStorage.clear();});
  it('opens connected apps directly and retains a separate connection management action',async()=>{
    const callbacks=props();render(<PersonalAgentConnections {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalGoogleGmail'}));
    expect(callbacks.onOpen).toHaveBeenLastCalledWith('mail');expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'personalGoogleCalendar'}));
    expect(callbacks.onOpen).toHaveBeenLastCalledWith('calendar');
    fireEvent.click(screen.getByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'}));
    expect(screen.getByRole('dialog')).toBeTruthy();expect(screen.getByText(google.account)).toBeTruthy();
    expect(screen.queryByText('personalGoogleConfigured')).toBeNull();
    expect(screen.getByText('personalGoogleDescription')).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalGoogleWrite'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'personalGoogleDisconnect'})).toBeTruthy();
  });
  it.each([[true,true],[true,false],[false,true],[false,false]])('shows granted mail (%s) and calendar (%s) access separately',async(canSend,canEditCalendar)=>{
    api.personalGoogleRequest.mockResolvedValue({...google,canSend,canEditCalendar});
    const callbacks=props();
    render(<PersonalAgentConnections {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'}));
    const dialog=within(screen.getByRole('dialog'));
    expect(dialog.getByText(google.account)).toBeTruthy();
    expect(dialog.queryByText('personalGoogleDescription')).toBeNull();
    const mail=dialog.getByRole('button',{name:/personalGoogleGmail/});
    const calendar=dialog.getByRole('button',{name:/personalGoogleCalendar/});
    expect(within(mail).getByText(canSend?'personalGoogleCanSend':'personalGoogleReadOnly')).toBeTruthy();
    expect(within(calendar).getByText(canEditCalendar?'personalGoogleCanEdit':'personalGoogleReadOnly')).toBeTruthy();
    expect(Boolean(dialog.queryByRole('button',{name:'personalGoogleWrite'}))).toBe(!(canSend && canEditCalendar));
    expect(dialog.getByRole('button',{name:'personalGoogleReconnect'})).toHaveProperty('disabled',false);
    fireEvent.click(calendar);
    expect(callbacks.onOpen).toHaveBeenCalledWith('calendar');
  });
  it('keeps reauthorization available after both permissions are granted',async()=>{
    api.personalGoogleRequest.mockResolvedValue({...google,canSend:true,canEditCalendar:true});
    const open=vi.spyOn(window,'open').mockReturnValue(null);
    try {
      render(<PersonalAgentConnections {...props()}/>);
      fireEvent.click(await screen.findByRole('button',{name:'personalAgentManageConnection: personalGoogleCalendar'}));
      api.personalGoogleRequest.mockResolvedValueOnce({url:'https://example.test/authorize'});
      fireEvent.click(screen.getByRole('button',{name:'personalGoogleReconnect'}));
      await waitFor(()=>expect(open).toHaveBeenCalledWith('https://example.test/authorize','_blank','noopener,noreferrer'));
      expect(api.personalGoogleRequest).toHaveBeenLastCalledWith('owner','/google/connect','POST',{capability:'read'});
    } finally {open.mockRestore();}
  });
  it('explains why authorization is unavailable and keeps both permission actions disabled',async()=>{
    api.personalGoogleRequest.mockResolvedValue({configured:false,connected:false});
    render(<PersonalAgentConnections {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalGoogleGmail personalGoogleConnect'}));
    expect(screen.getByText('personalGoogleUnconfigured')).toBeTruthy();
    for(const name of ['personalGoogleConnectGoogle','personalGoogleWrite']){
      expect(screen.getByRole<HTMLButtonElement>('button',{name}).disabled).toBe(true);
    }
  });
  it('keeps unavailable apps in the connect flow',async()=>{
    api.personalGoogleRequest.mockResolvedValue({configured:true,connected:false});
    const callbacks=props();render(<PersonalAgentConnections {...callbacks}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalGoogleGmail personalGoogleConnect'}));
    expect(screen.getByRole('dialog')).toBeTruthy();expect(callbacks.onOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('button',{name:/personalAgentManageConnection:/})).toBeNull();
  });
  it('searches tools without displaying a false empty result or an empty group',async()=>{
    const callbacks={...props(),query:'  personalAgentFiles  '};
    const view=render(<PersonalAgentConnections {...callbacks}/>);
    await waitFor(()=>expect(screen.queryByText('personalAgentLoading')).toBeNull());
    fireEvent.click(screen.getByRole('button',{name:/personalAgentFiles/}));expect(callbacks.onOpen).toHaveBeenCalledWith('files');
    expect(screen.queryByText('personalAppsNoApps')).toBeNull();expect(screen.queryByText('personalGoogleConnected')).toBeNull();
    view.rerender(<PersonalAgentConnections {...callbacks} query="no-such-app"/>);
    expect(screen.getByText('personalAppsNoApps')).toBeTruthy();expect(screen.queryByText('personalAgentTools')).toBeNull();
  });
  it('shows the computer state and action in search without waiting for Google',()=>{
    api.personalGoogleRequest.mockReturnValue(new Promise(()=>{}));
    const callbacks={...props(),query:'codex'};
    const view=render(<PersonalAgentConnections {...callbacks} computerStatus="checking"/>);
    const checking=screen.getByRole('button',{name:'personalComputerTitle personalCodexChecking'});
    expect(checking).toHaveProperty('disabled',true);
    fireEvent.click(checking);
    expect(callbacks.onComputer).not.toHaveBeenCalled();
    for (const [state,label] of [
      ['unavailable','personalCodexUnavailable retry'],['denied','personalCodexAccessLost settings'],
      ['pending','codexConnectionStatusConnecting'],['disconnected','personalAgentConnectCodex'],
      ['reauth_required','personalAgentConnectCodex'],['connected',''],
    ] as const) {
      view.rerender(<PersonalAgentConnections {...callbacks} computerStatus={state}/>);
      fireEvent.click(screen.getByRole('button',{name:`personalComputerTitle ${label}`.trim()}));
      expect(callbacks.onComputer).toHaveBeenCalledTimes(1);
      callbacks.onComputer.mockClear();
    }
  });
  it.each([false,true])('returns keyboard focus to the reconnected computer unless focus moved (%s)',async moved=>{
    const callbacks=props();
    const view=render(<PersonalAgentConnections {...callbacks} computerStatus="unavailable"/>);
    await screen.findByRole('button',{name:'personalGoogleGmail'});
    const retry=screen.getByRole('button',{name:/retry/});
    retry.focus();
    fireEvent.click(retry);
    view.rerender(<PersonalAgentConnections {...callbacks} computerStatus="checking"/>);
    const files=screen.getByRole('button',{name:'personalAgentFiles'});
    if (moved) files.focus();
    view.rerender(<PersonalAgentConnections {...callbacks} computerStatus="connected"/>);
    expect(document.activeElement).toBe(moved?files:screen.getByRole('button',{name:'personalComputerTitle'}));
  });
  it('refreshes app status when returning from authorization',async()=>{
    api.personalGoogleRequest.mockResolvedValue({configured:true,connected:false});
    render(<PersonalAgentConnections {...props()}/>);
    await screen.findByRole('button',{name:'personalGoogleGmail personalGoogleConnect'});
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>Promise.resolve(path==='/google'?google:{state:'disabled'}));
    fireEvent(window,new Event('focus'));
    await screen.findByRole('button',{name:'personalGoogleGmail'});
    expect(screen.getByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'})).toBeTruthy();
  });

  it('shows the disabled OpenBot probe as a searchable status without a setup action',async()=>{
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>Promise.resolve(path==='/openbot'?{state:'disabled'}:google));
    render(<PersonalAgentConnections {...props()} query="openbot"/>);
    expect(await screen.findByText('personalOpenBot')).toBeTruthy();
    expect(screen.queryByRole('button',{name:/OpenBot/})).toBeNull();
    expect(screen.getByText('personalOpenBotDisabled')).toBeTruthy();
    expect(screen.queryByText('personalAppsNoApps')).toBeNull();
    expect(screen.queryByText('personalGoogleAvailable')).toBeNull();
  });
  const manage=async()=>{
    render(<PersonalAgentConnections {...props()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'}));
    return within(screen.getByRole('dialog'));
  };
  const failure=(status:number,code?:string)=>Object.assign(new Error('Request failed'),{status,code});
  const off={configured:true,connected:false,canSend:false,canEditCalendar:false};
  it.each([
    ['refresh',401],['personalGoogleReconnect',403],['personalGoogleDisconnect',401],
  ] as const)('retires the grant after %s loses access and retries only the read',async(action,code)=>{
    api.personalGoogleRequest.mockResolvedValue({...google,canSend:true,canEditCalendar:true});
    const dialog=await manage();
    let release!:(value:typeof google)=>void;
    api.personalGoogleRequest.mockReturnValueOnce(new Promise(done=>{release=done;})).mockRejectedValueOnce(failure(code));
    fireEvent(window,new Event('focus'));
    await act(async()=>{fireEvent.click(dialog.getByRole('button',{name:action}));});
    await act(async()=>release(google));
    expect(dialog.queryByText(google.account)).toBeNull();
    expect(dialog.queryByText('personalGoogleCanSend')).toBeNull();
    expect(dialog.queryByRole('button',{name:/personalGoogle/})).toBeNull();
    expect(dialog.getByRole('alert').textContent).toBe('personalGoogleAccessLost');
    const before=api.personalGoogleRequest.mock.calls.length;
    api.personalGoogleRequest.mockResolvedValueOnce({...google,account:'new@example.com',connectionId:'grant-2'});
    fireEvent.click(dialog.getByRole('button',{name:'refresh'}));
    await dialog.findByText('new@example.com');
    expect(api.personalGoogleRequest.mock.calls.slice(before)).toEqual([['owner','/google']]);
  });
  it('ignores an authorization URL returned after a background read denied access',async()=>{
    const open=vi.spyOn(window,'open').mockReturnValue(null);
    try {
      const dialog=await manage();
      let finish!:(value:{url:string})=>void;
      api.personalGoogleRequest.mockReturnValueOnce(new Promise(done=>{finish=done;})).mockRejectedValueOnce(failure(403));
      fireEvent.click(dialog.getByRole('button',{name:'personalGoogleReconnect'}));
      fireEvent(window,new Event('focus'));
      await dialog.findByRole('alert');
      expect(dialog.getByRole('button',{name:'refresh'})).toHaveProperty('disabled',false);
      await act(async()=>finish({url:'https://example.test/stale'}));
      expect(open).not.toHaveBeenCalled();
      expect(dialog.queryByText(google.account)).toBeNull();
      fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});
      await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByRole('button',{name:/personalGoogle(Gmail|Calendar)/})).toBeNull();
      await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'refresh'})));
    } finally {open.mockRestore();}
  });
  it('keeps the last grant visible on a temporary read failure',async()=>{
    const dialog=await manage();
    api.personalGoogleRequest.mockRejectedValueOnce(failure(503));
    fireEvent.click(dialog.getByRole('button',{name:'refresh'}));
    await dialog.findByRole('alert');
    expect(dialog.getByText(google.account)).toBeTruthy();
    expect(dialog.getByRole('button',{name:'personalGoogleDisconnect'})).toHaveProperty('disabled',true);
  });
  it('marks only the requested permission change as pending',async()=>{
    const dialog=await manage();
    const write=dialog.getByRole('button',{name:'personalGoogleWrite'});
    let reject!:(error:Error)=>void;
    api.personalGoogleRequest.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
    act(()=>write.focus());
    fireEvent.click(write);
    fireEvent.click(write);
    expect(write.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('dialog').querySelectorAll('[aria-busy=true]')).toHaveLength(1);
    expect(dialog.getByRole('button',{name:'personalGoogleDisconnect'})).toHaveProperty('disabled',true);
    expect(api.personalGoogleRequest.mock.calls.filter(call=>call[1]==='/google/connect')).toEqual([
      ['owner','/google/connect','POST',{capability:'write'}],
    ]);
    await act(async()=>reject(failure(503)));
    expect(document.activeElement).toBe(write);
    expect(write.hasAttribute('aria-busy')).toBe(false);
  });
  it.each([google.account,'another@example.com'])('refreshes a replaced grant for %s without resending the disconnect',async account=>{
    let reject!:(error:Error)=>void;
    const dialog=await manage();
    const next={...google,account,connectionId:'grant-2',canSend:true,canEditCalendar:true};
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>{
      if(path==='/google/disconnect')return new Promise((_,fail)=>{reject=fail;});
      return Promise.resolve(path==='/google'?next:{state:'disabled'});
    });
    const disconnect=dialog.getByRole('button',{name:'personalGoogleDisconnect'});
    act(()=>disconnect.focus());
    fireEvent.click(disconnect);
    fireEvent.click(disconnect);
    const submissions=()=>api.personalGoogleRequest.mock.calls.filter(call=>call[1]==='/google/disconnect');
    expect(submissions()).toEqual([['owner','/google/disconnect','POST',{expectedConnectionId:'grant-1'}]]);
    expect(screen.getByRole('dialog').querySelectorAll('[aria-busy=true]')).toHaveLength(1);
    expect(disconnect.getAttribute('aria-busy')).toBe('true');
    await act(async()=>reject(failure(409)));
    expect(dialog.getByRole('alert').textContent).toContain('personalGoogleConnectionChanged');
    expect(dialog.getByText(account)).toBeTruthy();
    expect(dialog.getByText('personalGoogleCanSend')).toBeTruthy();
    expect(submissions()).toHaveLength(1);
    api.personalGoogleRequest.mockResolvedValueOnce({disconnected:true}).mockResolvedValue(off);
    fireEvent.click(dialog.getByRole('button',{name:'personalGoogleDisconnect'}));
    await dialog.findByRole('button',{name:'personalGoogleConnectGoogle'});
    expect(submissions().at(-1)?.[3]).toEqual({expectedConnectionId:'grant-2'});
  });
  it('keeps an unconfirmed revocation visible after a failed status read and a late old grant',async()=>{
    const dialog=await manage();
    let resolve!:(value:typeof google)=>void;
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>{
      if(path==='/openbot')return Promise.reject(failure(503));
      if(path==='/google/disconnect')return Promise.reject(failure(502,'google_revocation_unconfirmed'));
      return Promise.reject(failure(503));
    }).mockReturnValueOnce(new Promise(done=>{resolve=done;}));
    fireEvent(window,new Event('focus'));
    const disconnect=dialog.getByRole('button',{name:'personalGoogleDisconnect'});
    act(()=>disconnect.focus());
    fireEvent.click(disconnect);
    await dialog.findByText('personalGoogleRevocationUnconfirmed');
    await act(async()=>resolve(google));
    expect(dialog.queryByText(google.account)).toBeNull();
    expect(dialog.queryByRole('button',{name:'personalGoogleDisconnect'})).toBeNull();
    expect(dialog.getByRole('button',{name:'personalGoogleConnectGoogle'})).toBeTruthy();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'personalGoogleGmail personalGoogleConnect'})));
  });
  it('does not report a gateway failure as a local disconnect',async()=>{
    const dialog=await manage();
    api.personalGoogleRequest.mockRejectedValueOnce(failure(502));
    fireEvent.click(dialog.getByRole('button',{name:'personalGoogleDisconnect'}));
    await waitFor(()=>expect(api.personalGoogleRequest.mock.calls.filter(call=>call[1]==='/google')).toHaveLength(2));
    expect(dialog.getByText(google.account)).toBeTruthy();
    expect(dialog.queryByText('personalGoogleRevocationUnconfirmed')).toBeNull();
  });
  it('retires the old account on conflict even if the following read fails',async()=>{
    const dialog=await manage();
    api.personalGoogleRequest.mockRejectedValueOnce(failure(409)).mockRejectedValueOnce(failure(503));
    fireEvent.click(dialog.getByRole('button',{name:'personalGoogleDisconnect'}));
    await dialog.findByText('personalGoogleConnectionChanged');
    expect(dialog.queryByText(google.account)).toBeNull();
    expect(dialog.queryByRole('button',{name:'personalGoogleDisconnect'})).toBeNull();
    expect(dialog.queryByRole('button',{name:'personalGoogleConnectGoogle'})).toBeNull();
    api.personalGoogleRequest.mockResolvedValueOnce({...google,account:'another@example.com',connectionId:'new'});
    fireEvent.click(dialog.getByRole('button',{name:'refresh'}));
    await dialog.findByText('another@example.com');
    expect(api.personalGoogleRequest.mock.calls.filter(call=>call[1]==='/google/disconnect')).toHaveLength(1);
  });
  it('uses account updates even when OpenBot is unavailable without replacing the search field',async()=>{
    const callbacks=props();
    const next={...google,account:'replacement@example.com',connectionId:'grant-2'};
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>path==='/openbot'?Promise.reject(failure(503)):Promise.resolve(google));
    render(<><input aria-label="Search"/><PersonalAgentConnections {...callbacks}/></>);
    const manage=await screen.findByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'});
    const field=screen.getByRole('textbox');
    field.focus();
    fireEvent.change(field,{target:{value:'Gmail'}});
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>path==='/openbot'?Promise.reject(failure(503)):Promise.resolve(next));
    signalPersonalAgentUpdate('owner');
    await waitFor(()=>expect(api.personalGoogleRequest.mock.calls.filter(call=>call[1]==='/google')).toHaveLength(2));
    expect(document.activeElement).toBe(field);
    expect(screen.getByDisplayValue('Gmail')).toBe(field);
    fireEvent.click(manage);
    expect(await screen.findByText(next.account)).toBeTruthy();
  });
});

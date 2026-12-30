import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentBrowserSessionCard, PersonalAgentComputer } from './PersonalAgentComputer';
import { DesktopToolCard } from './personalComputer/DesktopToolCard';
import type { CodexConnectionState } from '../utils/codexConnection';

const api = vi.hoisted(()=>({readComputer:vi.fn(),changeComputer:vi.fn(),preview:vi.fn(),
  sessions:vi.fn().mockResolvedValue({sessions:[]}),files:vi.fn().mockResolvedValue({files:[]})}));
vi.mock('../utils/personalComputer', () => api);
vi.mock('../utils/personalAgent', () => ({
  requestPersonalAgent:api.sessions,
  readPersonalAgentFiles:api.files,
  readPersonalBrowserPreview:api.preview,
}));
vi.mock('react-i18next', () => ({useTranslation:()=>({t:(key:string,values?:{title?:string})=>
  key==='personalBrowserSessionPreview' ? 'Preview '+values?.title : key})}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

it('distinguishes account access from a browser session or running computer', async ()=>{
  api.readComputer.mockResolvedValue({enabled:true,status:'stopped',provider:'docker',network:'disabled',commands:[]});
  const sheet=(connection:CodexConnectionState)=><PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen connection={connection} onConnectionAction={vi.fn()} onClose={vi.fn()} onFiles={vi.fn()}/>;
  const view=render(sheet('disconnected'));
  await screen.findByText('personalComputerBrowserOfflineHint');
  fireEvent.change(screen.getByLabelText('personalComputerWebsiteAddress'),{target:{value:'https://example.org'}});
  expect(screen.getByRole('button',{name:'personalComputerOpenBrowser'})).toHaveProperty('disabled',true);
  view.rerender(sheet('connected'));
  expect(screen.queryByText('personalComputerBrowserConnected')).toBeNull();
  expect(screen.getByText('personalComputerBrowserSessionsHint')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab',{name:'personalComputerTab_Terminal'}));
  await screen.findByText('personalComputerStopped');
  expect(screen.getByRole('tab',{name:'personalComputerTab_Terminal',selected:true})).toBeTruthy();
  expect(screen.queryByText('personalComputerFirstCommand')).toBeNull();
  expect(screen.getByRole('button',{name:'personalComputerRun'})).toHaveProperty('disabled',true);
  expect(screen.getByText('personalComputerNetworkOff')).toBeTruthy();
  expect(api.changeComputer).not.toHaveBeenCalled();
});

describe('personal computer',()=>{
  const session={id:'one',roomId:'browser',title:'Timetable',url:'https://example.org/timetable',
    previewUrl:'/preview?version=1',status:'active' as const,updatedAt:'2026-12-28T13:00:00Z'};
  const button=(name:string)=>screen.getByRole('button',{name});
  const onOpen=vi.fn();
  const select=(tab:string)=>fireEvent.click(screen.getByRole('tab',{name:'personalComputerTab_'+tab}));
  const sheet=(isOpen=true)=><PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen={isOpen} connection="connected" onConnectionAction={vi.fn()} onClose={vi.fn()} onFiles={onOpen}/>;

  it('keeps sessions and the address draft while checking Codex and blocks all new browser submissions until connected',async()=>{
    const action=vi.fn();
    const show=(connection:CodexConnectionState)=><PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen
      connection={connection} onConnectionAction={action} onClose={vi.fn()} onFiles={onOpen}/>;
    api.sessions.mockResolvedValueOnce({sessions:[session]}).mockRejectedValueOnce(new Error('Browser unavailable'));
    const view=render(show('checking'));
    await screen.findByText(session.title);
    const input=screen.getByLabelText('personalComputerWebsiteAddress');
    const url='https://example.org/trips';
    fireEvent.change(input,{target:{value:url}});
    const open=button('personalComputerOpenBrowser');
    for(const [state,message,control] of [
      ['checking','personalCodexChecking',null],
      ['pending','codexConnectionStatusConnecting','settings'],
      ['unavailable','personalCodexUnavailable','retry'],
      ['denied','personalCodexAccessLost','settings'],
      ['reauth_required','personalComputerBrowserOfflineHint','settings'],
      ['disconnected','personalComputerBrowserOfflineHint','settings'],
    ] as const){
      view.rerender(show(state));
      expect(screen.getByText(message)).toBeTruthy();
      if(message!=='personalComputerBrowserOfflineHint')expect(screen.queryByText('personalComputerBrowserOfflineHint')).toBeNull();
      expect(button('personalBrowserTakeControl')).toHaveProperty('disabled',false);
      expect(open).toHaveProperty('disabled',true);
      fireEvent.submit(open.closest('form')!);
      expect(api.sessions).toHaveBeenCalledOnce();
      if(control)fireEvent.click(button(control));
      else expect(screen.queryByRole('button',{name:'settings'})).toBeNull();
      expect(action).toHaveBeenCalledTimes(control?1:0);
      action.mockClear();
    }
    view.rerender(show('connected'));
    expect(input).toHaveProperty('value',url);
    expect(open).toHaveProperty('disabled',false);
    fireEvent.click(open);
    await screen.findByText('Browser unavailable');
    expect(api.sessions).toHaveBeenLastCalledWith('owner','/browsers','POST',{url});
  });

  it('distinguishes retrying the Codex check from retrying the session list',async()=>{
    const action=vi.fn();
    api.sessions.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({sessions:[session]});
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen connection="unavailable" onConnectionAction={action} onClose={vi.fn()} onFiles={onOpen}/>);
    const retry=(description:string)=>screen.getByRole('button',{name:'retry',description});
    await screen.findByText('personalComputerSessionsLoadFailed');
    fireEvent.click(retry('personalCodexUnavailable'));
    expect(action).toHaveBeenCalledOnce();
    expect(api.sessions).toHaveBeenCalledOnce();
    fireEvent.click(retry('personalComputerSessionsLoadFailed'));
    await screen.findByText(session.title);
    expect(retry('personalCodexUnavailable')).toBeTruthy();
    expect(action).toHaveBeenCalledOnce();
  });

  it('returns focus to the address on retry and leaves it alone when the check finishes',async()=>{
    const action=vi.fn();
    const view=render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen connection="unavailable"
      onConnectionAction={action} onClose={vi.fn()} onFiles={onOpen}/>);
    const retry=await screen.findByRole('button',{name:'retry'});
    retry.focus();
    fireEvent.click(retry);
    view.rerender(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen connection="checking"
      onConnectionAction={action} onClose={vi.fn()} onFiles={onOpen}/>);
    expect(document.activeElement).toBe(screen.getByLabelText('personalComputerWebsiteAddress'));
    const files=screen.getByRole('tab',{name:'personalComputerTab_Files'});
    files.focus();
    view.rerender(sheet());
    expect(document.activeElement).toBe(files);
  });

  it('opens the desktop shortcut without requesting a hidden list',async()=>{
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen initialTab="Desktop" connection="connected" onConnectionAction={vi.fn()} onClose={vi.fn()} onFiles={onOpen}/>);
    await screen.findByRole('tab',{name:'personalComputerTab_Terminal',selected:true});
    expect(api.sessions).not.toHaveBeenCalled();
    expect(api.files).not.toHaveBeenCalled();
    select('Browser');
    await screen.findByText('personalComputerBrowserSessionsHint');
    expect(api.sessions).toHaveBeenCalledOnce();
  });

  it('loads only the active list and ignores a late browser error while reading files',async()=>{
    let reject!: (error:Error)=>void;
    api.sessions.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
    api.files.mockResolvedValueOnce({files:[{id:'file',name:'Travel.pdf'}],total:51});
    render(sheet());
    await screen.findByText('personalComputerBrowserSessionsHint');
    expect(api.sessions).toHaveBeenCalledOnce();
    expect(api.files).not.toHaveBeenCalled();
    select('Files');
    await screen.findByText('Travel.pdf');
    await act(async()=>reject(new Error('Late error')));
    expect(screen.queryByText('Late error')).toBeNull();
    expect(screen.getByText('Travel.pdf')).toBeTruthy();
    fireEvent.click(button('personalComputerAllFiles'));
    expect(onOpen).toHaveBeenCalledWith();
  });

  it('keeps the current list on a temporary failure and retries only that tab',async()=>{
    api.sessions.mockResolvedValueOnce({sessions:[session]})
      .mockRejectedValueOnce(Object.assign(new Error('Offline'),{status:503}))
      .mockResolvedValueOnce({sessions:[{...session,title:'New timetable'}]});
    render(sheet());
    await screen.findByText(session.title);
    fireEvent.click(within(button('personalComputerOpenBrowser').closest('form')!).getByRole('button',{name:'refresh'}));
    await screen.findByText('personalComputerSessionsLoadFailed');
    expect(screen.getByText(session.title)).toBeTruthy();
    fireEvent.click(button('retry'));
    await screen.findByText('New timetable');
    expect(screen.queryByText('personalComputerSessionsLoadFailed')).toBeNull();
    expect(api.files).not.toHaveBeenCalled();
  });

  it('does not start another poll during a slow read, in Terminal or after closing',async()=>{
    vi.useFakeTimers({toFake:['setInterval','clearInterval']});
    api.sessions.mockReturnValueOnce(new Promise(()=>{}));
    const view=render(sheet());
    await screen.findByText('personalComputerBrowserSessionsHint');
    const tick=()=>act(async()=>{await vi.advanceTimersByTimeAsync(11000);});
    await tick();
    expect(api.sessions).toHaveBeenCalledOnce();
    select('Terminal');
    await tick();
    expect(api.files).not.toHaveBeenCalled();
    select('Files');
    await tick();
    expect(api.files).toHaveBeenCalledTimes(2);
    view.rerender(sheet(false));
    await tick();
    expect(api.sessions).toHaveBeenCalledOnce();
    expect(api.files).toHaveBeenCalledTimes(2);
  });

  it('clears files and sessions on denied refresh even if a previous read finishes later',async()=>{
    api.readComputer.mockResolvedValue({enabled:true,status:'stopped',provider:'docker',network:'disabled',commands:[]});
    const page={sessions:[session]};
    let finish!:()=>void;
    api.sessions.mockResolvedValueOnce(page).mockResolvedValueOnce(page)
      .mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve(page);}))
      .mockRejectedValueOnce(Object.assign(new Error('Denied'),{status:403}));
    api.files.mockResolvedValueOnce({files:[{id:'file',name:'Travel.pdf'}]});
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen connection="connected" onConnectionAction={vi.fn()} onClose={vi.fn()} onFiles={vi.fn()}/>);
    await screen.findByText(session.title);
    select('Files');
    await screen.findByText('Travel.pdf');
    select('Browser');
    await screen.findByText(session.title);
    const refresh = within(button('personalComputerOpenBrowser').closest('form')!).getByRole('button',{name:'refresh'});
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await screen.findByText('personalPendingUnavailable');
    await act(async()=>finish());
    expect(screen.queryByText(session.title)).toBeNull();
    fireEvent.click(screen.getByRole('tab',{name:'personalComputerTab_Files'}));
    await screen.findByText('personalComputerDocuments');
    expect(screen.queryByText('Travel.pdf')).toBeNull();
  });
  beforeEach(()=>{
    api.sessions.mockReset().mockResolvedValue({sessions:[]});
    api.files.mockReset().mockResolvedValue({files:[],total:0});
    api.readComputer.mockResolvedValue({enabled:false,status:'unconfigured',provider:'docker',network:'disabled',commands:[]});
    onOpen.mockClear();
    api.preview.mockReset().mockResolvedValue(new Blob(['rail']));
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL=vi.fn(()=>'blob:preview');
      static revokeObjectURL=vi.fn();
    });
  });

  describe('running workspace',()=>{
    const running={enabled:true,status:'running',provider:'docker',network:'disabled',commands:[]};
    const directory={path:'/workspace',entries:[]};
    const file={id:'rail',name:'Rail.pdf',byteSize:2048,pageCount:2,createdAt:'2026-12-28T10:00:00Z'};
    const copy=()=>fireEvent.click(button('personalComputerCopyDocument'));
    const refreshDocuments=()=>fireEvent.click(within(screen.getByText('personalComputerChoosePdf').closest('section')!).getByRole('button',{name:'refresh'}));
    const change=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});
    const delayDocuments=()=>{
      let finish!:()=>void;
      api.files.mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve({files:[file],total:1});}));
      return finish;
    };
    const openFiles=async()=>{
      render(sheet());
      select('Files');
      await screen.findByText('personalComputerFilesEmpty');
    };
    beforeEach(()=>{
      api.readComputer.mockReset().mockImplementation(async(_,operation)=>operation==='list'?directory:running);
      api.changeComputer.mockReset().mockResolvedValue({});
      api.files.mockResolvedValue({files:[file],total:1});
    });

    const receipt={id:'rail',command:'pwd',cwd:'/workspace',startedAt:'2026-12-28T10:00:00Z',
      status:'succeeded',exitCode:0,stdout:'Private station map',stderr:'',truncated:false};
    const history=Array.from({length:6},(_,i)=>({...receipt,id:String(i),stdout:'Station '+i}));
    const openTerminal=async(commands: Array<typeof receipt> = [],commandRunning=false)=>{
      api.readComputer.mockImplementation(async(_,operation,options)=>{
        if(operation==='list')return directory;
        if(options?.history==='none')return running;
        if(options?.history==='recent')return {...running,commands:commands.slice(0,5),hasEarlierCommands:commands.length>5,commandRunning};
        if(options?.history==='full')return {...running,commands,commandRunning};
        return {...running,commands};
      });
      render(sheet());
      select('Terminal');
      await screen.findByText('personalComputerRunning');
      if(commands.length)await screen.findAllByTestId('personal-computer-command');
    };
    const failure=(status:number,message='Unavailable')=>Object.assign(new Error(message),{status});

    it.each(['Run','Start','Stop','SaveFile','CreateFolder'])('keeps keyboard focus in the panel while %s waits and after a 503',async action=>{
      if(action==='Start')api.readComputer.mockResolvedValue({...running,status:'stopped'});
      const view=sheet();
      render(view);
      if(action==='SaveFile' || action==='CreateFolder'){
        select('Files');
        await screen.findByText('personalComputerFilesEmpty');
        fireEvent.click(button(action==='SaveFile'?'personalComputerNewFile':'personalComputerNewFolder'));
        change(action==='SaveFile'?'personalComputerFileContents':'personalComputerFolderName','Draft');
      }else select('Terminal');
      const submit=await screen.findByRole('button',{name:'personalComputer'+action});
      if(action==='Run')change('personalComputerCommand','pwd');
      const panel=screen.getByRole('tabpanel');
      let reject!:(error:Error)=>void;
      api.changeComputer.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
      submit.focus();
      fireEvent.click(submit);
      expect(panel.matches(':focus')).toBe(true);
      expect(submit).toHaveProperty('disabled',true);
      fireEvent.click(submit);
      await act(async()=>reject(failure(503)));
      expect(screen.getByRole('alert').textContent).toBe('Unavailable');
      expect(panel.matches(':focus')).toBe(true);
      expect(submit).toHaveProperty('disabled',false);
      if(action==='Run')expect(screen.getByLabelText('personalComputerCommand')).toHaveProperty('value','pwd');
      if(action==='SaveFile')expect(screen.getByLabelText('personalComputerFileContents')).toHaveProperty('value','Draft');
      fireEvent.keyDown(panel,{key:'Escape',code:'Escape'});
      expect(view.props.onClose).toHaveBeenCalledOnce();
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    it.each(['Run','Stop'])('does not focus another action after a successful %s',async action=>{
      await openTerminal();
      if(action==='Run')change('personalComputerCommand','pwd');
      const next=action==='Run'?{...running,commands:[receipt]}:{...running,status:'stopped'};
      api.readComputer.mockResolvedValue(next);
      api.changeComputer.mockResolvedValueOnce(action==='Run'?receipt:next);
      const submit=button('personalComputer'+action);
      submit.focus();
      await act(async()=>{fireEvent.click(submit);});
      expect(button(action==='Run'?'personalComputerNewCommand':'personalComputerStart')).toBeTruthy();
      expect(screen.getByRole('tabpanel').matches(':focus')).toBe(true);
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    it('can leave a pending run with Escape without its receipt changing a reopened terminal',async()=>{
      const view=sheet();
      const {rerender}=render(view);
      select('Terminal');
      await screen.findByLabelText('personalComputerCommand');
      change('personalComputerCommand','pwd');
      let finish!:()=>void;
      api.changeComputer.mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve(receipt);}));
      const submit=button('personalComputerRun');
      submit.focus();
      fireEvent.click(submit);
      fireEvent.keyDown(document.activeElement!,{key:'Escape',code:'Escape'});
      expect(view.props.onClose).toHaveBeenCalledOnce();
      rerender(sheet(false));
      rerender(sheet());
      const input=await screen.findByLabelText('personalComputerCommand');
      expect(input).toHaveProperty('value','pwd');
      input.focus();
      change('personalComputerCommand','ls');
      await act(async()=>finish());
      expect(input.matches(':focus')).toBe(true);
      expect(input).toHaveProperty('value','ls');
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    const desktop={...running,provider:'e2b-desktop',network:'enabled'};
    const desktopCard=()=>render(<DesktopToolCard clientId="owner" step={{id:'step',loading:false}} live onOpen={onOpen}/>);
    const statusOnly=['owner','status',{history:'none'}];
    const fullStatus=['owner','status',{history:'full'}];

    it('reads status once on opening Browser and skips command history on Files and Desktop',async()=>{
      api.readComputer.mockImplementation(async(_,op)=>op==='desktop-url'?{url:'about:blank'}:op==='list'?directory:desktop);
      render(sheet());
      await screen.findByRole('tab',{name:'personalComputerTab_Desktop'});
      expect(api.readComputer.mock.calls).toEqual([statusOnly]);
      select('Files');
      await screen.findByText('personalComputerFilesEmpty');
      await act(async()=>{fireEvent(document,new Event('visibilitychange'));});
      select('Desktop');
      await screen.findByTitle('personalComputerDesktopTitle');
      await act(async()=>{fireEvent(document,new Event('visibilitychange'));});
      for(const call of api.readComputer.mock.calls){
        if(call[1]!=='list' && call[1]!=='desktop-url')expect(call).toEqual(statusOnly);
      }
      expect(screen.queryAllByTestId('personal-computer-command')).toHaveLength(0);
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('honours a running command beyond the five recent receipts',async()=>{
      await openTerminal(history,true);
      expect(api.readComputer).toHaveBeenLastCalledWith('owner','status',{history:'recent'});
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      expect(screen.getByText('personalComputerWorking')).toBeTruthy();
      expect(button('personalComputerNewCommand')).toHaveProperty('disabled',true);
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('keeps a running command outside the 100 visible receipts until a recent refresh clears it',async()=>{
      const archive=Array.from({length:100},(_,i)=>({...receipt,id:String(i),stdout:'Station '+i}));
      await openTerminal(archive,true);
      fireEvent.click(button('personalComputerEarlier'));
      await screen.findByText('Station 99');
      expect(api.readComputer).toHaveBeenLastCalledWith(...fullStatus);
      expect(button('personalComputerNewCommand')).toHaveProperty('disabled',true);
      fireEvent.click(button('personalComputerRecent'));
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      expect(button('personalComputerNewCommand')).toHaveProperty('disabled',true);
      expect(screen.getByText('personalComputerWorking')).toBeTruthy();
      api.readComputer.mockResolvedValueOnce({...running,commands:archive.slice(0,5),hasEarlierCommands:true,commandRunning:false});
      await act(async()=>{fireEvent.click(button('refresh'));});
      expect(api.readComputer).toHaveBeenLastCalledWith('owner','status',{history:'recent'});
      expect(screen.queryByText('personalComputerWorking')).toBeNull();
      expect(button('personalComputerNewCommand')).toHaveProperty('disabled',false);
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('revokes access when a pending full refresh returns 403 after collapse',async()=>{
      await openTerminal(history);
      fireEvent.click(button('personalComputerEarlier'));
      await screen.findByText('Station 5');
      let reject!:(error:Error)=>void;
      api.readComputer.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
      fireEvent.click(button('refresh'));
      expect(api.readComputer).toHaveBeenLastCalledWith(...fullStatus);
      fireEvent.click(button('personalComputerRecent'));
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      await act(async()=>reject(failure(403)));
      expect(screen.queryAllByTestId('personal-computer-command')).toHaveLength(0);
      const workspace=within(screen.getByTestId('personal-computer-workspace'));
      expect(workspace.getByText('personalComputerUnavailable')).toBeTruthy();
      expect(workspace.getAllByRole('button')).toEqual([button('retry')]);
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('keeps five recent commands on a history failure and retries only on request',async()=>{
      await openTerminal(history);
      expect(api.readComputer).toHaveBeenLastCalledWith('owner','status',{history:'recent'});
      const earlier=button('personalComputerEarlier');
      expect(earlier.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText('Station 5')).toBeNull();
      api.readComputer.mockClear().mockRejectedValueOnce(failure(503));
      fireEvent.click(earlier);
      await screen.findByText('personalComputerHistoryFailed');
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      expect(api.readComputer.mock.calls).toEqual([fullStatus]);
      fireEvent.click(button('personalComputerEarlier'));
      await screen.findByText('Station 5');
      expect(api.readComputer.mock.calls).toEqual([fullStatus,fullStatus]);
      expect(screen.queryByText('personalComputerHistoryFailed')).toBeNull();
      const recent=button('personalComputerRecent');
      expect(recent.getAttribute('aria-expanded')).toBe('true');
      await act(async()=>{fireEvent.click(recent);});
      expect(screen.queryByText('Station 5')).toBeNull();
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it.each([401,403])('removes recent commands when loading earlier history returns %i',async status=>{
      await openTerminal(history);
      api.readComputer.mockRejectedValueOnce(failure(status));
      fireEvent.click(button('personalComputerEarlier'));
      await screen.findByText('personalComputerUnavailable');
      expect(screen.queryAllByTestId('personal-computer-command')).toHaveLength(0);
      expect(screen.queryByText('personalComputerEarlier')).toBeNull();
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('ignores late history after switching to Files and keeps the terminal draft',async()=>{
      await openTerminal(history);
      fireEvent.click(button('personalComputerNewCommand'));
      change('personalComputerCommand','pwd');
      let finish!:()=>void;
      api.readComputer.mockReturnValueOnce(new Promise(resolve=>{
        finish=()=>resolve({...running,commands:[{...receipt,stdout:'Late command output'}]});
      }));
      fireEvent.click(button('personalComputerEarlier'));
      expect(api.readComputer).toHaveBeenLastCalledWith(...fullStatus);
      select('Files');
      await screen.findByText(file.name);
      await act(async()=>finish());
      expect(screen.queryAllByTestId('personal-computer-command')).toHaveLength(0);
      expect(screen.getByText(file.name)).toBeTruthy();
      select('Terminal');
      await screen.findByText('Station 0');
      expect(screen.queryByText('Late command output')).toBeNull();
      expect(screen.getByLabelText('personalComputerCommand')).toHaveProperty('value','pwd');
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it.each([['status',403],['desktop-url',401]] as const)('keeps the live desktop on 503 but removes it on %s %i until retry',async(operation,status)=>{
      vi.useFakeTimers({toFake:['setInterval','clearInterval']});
      const refresh=()=>act(async()=>{fireEvent(document,new Event('visibilitychange'));});
      const link={url:'about:blank'};
      api.readComputer.mockImplementation(async(_,op='status')=>op==='desktop-url'?link:desktop);
      desktopCard();
      const frame=await screen.findByTitle('personalComputerDesktopTitle');
      for(const call of api.readComputer.mock.calls)if(call[1]!=='desktop-url')expect(call).toEqual(statusOnly);
      api.readComputer.mockImplementation(async(_,op='status')=>{
        if(op===operation)throw failure(503);
        return op==='desktop-url'?link:desktop;
      });
      await refresh();
      expect(screen.getByTitle('personalComputerDesktopTitle')).toBe(frame);
      let finish!:()=>void;
      const late=new Promise(resolve=>{finish=()=>resolve(operation==='status'?link:desktop);});
      api.readComputer.mockImplementation(async(_,op='status')=>{
        if(op===operation)throw failure(status);
        return late;
      });
      await refresh();
      await act(async()=>finish());
      expect(screen.queryByTitle('personalComputerDesktopTitle')).toBeNull();
      expect(screen.getByText('personalComputerUnavailable')).toBeTruthy();
      expect(screen.getAllByRole('button')).toEqual([button('retry')]);
      api.readComputer.mockClear().mockImplementation(async(_,op='status')=>op==='desktop-url'?link:desktop);
      await refresh();
      await act(async()=>{await vi.advanceTimersByTimeAsync(125000);});
      expect(api.readComputer).not.toHaveBeenCalled();
      fireEvent.click(button('retry'));
      await screen.findByTitle('personalComputerDesktopTitle');
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('keeps a failed start visible after the desktop status refreshes',async()=>{
      api.readComputer.mockResolvedValue({...desktop,status:'stopped'});
      api.changeComputer.mockRejectedValueOnce(failure(409,'Computer is busy'));
      desktopCard();
      const start=await screen.findByRole('button',{name:'personalComputerStart'});
      await act(async()=>{fireEvent.click(start);});
      expect(screen.getByText('Computer is busy')).toBeTruthy();
      expect(api.changeComputer).toHaveBeenCalledOnce();
      expect(button('personalComputerStart')).toHaveProperty('disabled',false);
    });

    it('rechecks the live desktop without replaying a denied start',async()=>{
      api.readComputer.mockResolvedValue({...desktop,status:'stopped'});
      api.changeComputer.mockRejectedValueOnce(failure(403));
      desktopCard();
      const start=await screen.findByRole('button',{name:'personalComputerStart'});
      api.readComputer.mockClear();
      await act(async()=>{fireEvent.click(start);});
      expect(screen.getByText('personalComputerUnavailable')).toBeTruthy();
      expect(screen.getAllByRole('button')).toEqual([button('retry')]);
      expect(api.readComputer).not.toHaveBeenCalled();
      fireEvent.click(button('retry'));
      await screen.findByRole('button',{name:'personalComputerStart'});
      expect(api.readComputer).toHaveBeenCalled();
      expect(api.changeComputer.mock.calls).toEqual([['owner','start',{history:'none'}]]);
    });

    it.each([401,403])('hides terminal commands on a %i status and only reads on retry',async status=>{
      await openTerminal(Array.from({length:5},(_,i)=>({...receipt,id:String(i),stdout:receipt.stdout+i})));
      expect(screen.getAllByTestId('personal-computer-command')).toHaveLength(5);
      api.readComputer.mockClear().mockRejectedValueOnce(failure(status));
      await act(async()=>{fireEvent.click(button('refresh'));});
      expect(screen.queryAllByTestId('personal-computer-command')).toHaveLength(0);
      expect(api.readComputer).toHaveBeenCalledOnce();
      expect(screen.queryByText('personalComputerNewCommand')).toBeNull();
      expect(screen.queryByText('personalComputerStop')).toBeNull();
      expect(screen.getByText('personalComputerUnavailable')).toBeTruthy();
      api.readComputer.mockResolvedValue(running);
      fireEvent.click(button('retry'));
      await screen.findByLabelText('personalComputerCommand');
      expect(screen.queryByText(/Private station map/)).toBeNull();
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it.each(['run','stop'])('ignores a late status after %s loses access',async action=>{
      await openTerminal([receipt]);
      if(action==='run'){
        fireEvent.click(button('personalComputerNewCommand'));
        change('personalComputerCommand','pwd');
      }
      let finish!:()=>void;
      api.readComputer.mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve({...running,commands:[receipt]});}));
      fireEvent.click(button('refresh'));
      api.changeComputer.mockRejectedValueOnce(failure(403));
      const submit=button(action==='run'?'personalComputerRun':'personalComputerStop');
      submit.focus();
      await act(async()=>{fireEvent.click(submit);});
      await act(async()=>finish());
      expect(screen.getByRole('tabpanel').matches(':focus')).toBe(true);
      expect(screen.queryByText(receipt.stdout)).toBeNull();
      expect(screen.queryByText('personalComputerStop')).toBeNull();
      expect(screen.getByText('personalComputerUnavailable')).toBeTruthy();
      expect(button('retry')).toBeTruthy();
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    it.each(['success','failure'])('keeps a newer terminal draft after a late %s',async result=>{
      await openTerminal();
      let finish!:()=>void;
      api.changeComputer.mockReturnValueOnce(new Promise((resolve,reject)=>{
        finish=()=>result==='success'?resolve(receipt):reject(failure(422,'Choose an absolute path inside /workspace'));
      }));
      if(result==='failure')change('personalComputerCwd','work');
      change('personalComputerCommand','pwd');
      button('personalComputerRun').focus();
      fireEvent.click(button('personalComputerRun'));
      const path=screen.getByLabelText('personalComputerCwd');
      path.focus();
      change('personalComputerCwd','/workspace/trains');
      if(result==='failure')change('personalComputerCommand','ls');
      await act(async()=>finish());
      expect(path.matches(':focus')).toBe(true);
      expect(screen.getByLabelText('personalComputerCwd')).toHaveProperty('value','/workspace/trains');
      expect(screen.getByLabelText('personalComputerCommand')).toHaveProperty('value',result==='success'?'pwd':'ls');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('personalComputerCwdInvalid')).toBeNull();
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    it('distinguishes a command rejection from a path error, failed stop and stale status',async()=>{
      await openTerminal();
      change('personalComputerCommand','pwd');
      api.changeComputer.mockRejectedValueOnce(failure(422,'Invalid command'));
      await act(async()=>{fireEvent.click(button('personalComputerRun'));});
      expect(screen.getByText('Invalid command')).toBeTruthy();
      expect(screen.queryByText('personalComputerCwdInvalid')).toBeNull();
      api.changeComputer.mockRejectedValueOnce(failure(409,'Computer is busy'));
      await act(async()=>{fireEvent.click(button('personalComputerStop'));});
      expect(api.changeComputer).toHaveBeenLastCalledWith('owner','stop',{history:'recent'});
      api.readComputer.mockRejectedValueOnce(failure(503));
      await act(async()=>{fireEvent(document,new Event('visibilitychange'));});
      expect(screen.getByText('Computer is busy')).toBeTruthy();
      expect(screen.getByText('personalComputerStatusFailed')).toBeTruthy();
      expect(screen.getByText('Invalid command')).toBeTruthy();
      change('personalComputerCommand','ls');
      expect(screen.queryByText('Invalid command')).toBeNull();
      expect(api.changeComputer).toHaveBeenCalledTimes(2);
    });

    it('keeps a late path error in Terminal and shows status failure on Files',async()=>{
      await openTerminal();
      let reject!:(error:Error)=>void;
      api.changeComputer.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
      change('personalComputerCwd','work');
      change('personalComputerCommand','pwd');
      fireEvent.click(button('personalComputerRun'));
      select('Files');
      await screen.findByText(file.name);
      const invalid='Choose an absolute path inside /workspace';
      await act(async()=>reject(failure(422,invalid)));
      expect(screen.queryByText(invalid)).toBeNull();
      api.readComputer.mockRejectedValueOnce(failure(503));
      await act(async()=>{fireEvent(document,new Event('visibilitychange'));});
      expect(screen.getByText('personalComputerStatusFailed')).toBeTruthy();
      expect(screen.getByText(file.name)).toBeTruthy();
      let resume!:()=>void;
      api.readComputer.mockReturnValueOnce(new Promise(resolve=>{resume=()=>resolve(running);}));
      select('Terminal');
      const path=screen.getByLabelText('personalComputerCwd');
      expect(path.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByText('personalComputerCwdInvalid')).toBeTruthy();
      expect(screen.getByLabelText('personalComputerCommand')).toHaveProperty('value','pwd');
      change('personalComputerCwd','/workspace');
      expect(screen.queryByText('personalComputerCwdInvalid')).toBeNull();
      expect(api.changeComputer).toHaveBeenCalledOnce();
      expect(button('personalComputerRun')).toHaveProperty('disabled',true);
      await act(async()=>resume());
      expect(button('personalComputerRun')).toHaveProperty('disabled',false);
      api.changeComputer.mockResolvedValueOnce(receipt);
      await act(async()=>{fireEvent.click(button('personalComputerRun'));});
      expect(api.changeComputer).toHaveBeenCalledTimes(2);
      expect(api.changeComputer).toHaveBeenLastCalledWith('owner','run',expect.objectContaining({command:'pwd',cwd:'/workspace'}));
    });

    it('keeps short errors visible and long output expandable through status refreshes',async()=>{
      const output=Array.from({length:80},(_,index)=>`Train ${index+1}`).join('\n');
      const commands=[
        {...receipt,stdout:output,truncated:true},
        {...receipt,id:'failed',command:'ls missing',status:'failed',exitCode:2,stdout:'',stderr:'No timetable'},
        ...Array.from({length:4},(_,i)=>({...receipt,id:'older'+i,stdout:'Previous '+i})),
      ];
      await openTerminal(commands);
      expect(screen.getByText('No timetable')).toBeTruthy();
      expect(screen.getByText('personalComputerTruncated')).toBeTruthy();
      expect(screen.queryByText('Previous 3')).toBeNull();
      const latest=()=>within(screen.getAllByTestId('personal-computer-command')[0]);
      const show=latest().getByRole('button',{name:'personalComputerShowOutput'});
      expect(show.getAttribute('aria-expanded')).toBe('false');
      expect(latest().queryByText(/Train 80/)).toBeNull();
      fireEvent.click(show);
      expect(latest().getByText(/Train 80/)).toBeTruthy();
      api.readComputer.mockRejectedValueOnce(failure(503));
      await act(async()=>{fireEvent.click(button('refresh'));});
      expect(screen.getByText('personalComputerStatusFailed')).toBeTruthy();
      expect(latest().getByText(/Train 80/)).toBeTruthy();
      api.readComputer.mockResolvedValueOnce({...running,commands:commands.slice(0,5).map(row=>({...row})),hasEarlierCommands:true,commandRunning:false});
      await act(async()=>{fireEvent.click(button('refresh'));});
      const hide=latest().getByRole('button',{name:'personalComputerHideOutput'});
      expect(hide.getAttribute('aria-expanded')).toBe('true');
      expect(document.getElementById(hide.getAttribute('aria-controls')!)?.textContent).toContain('Train 80');
      fireEvent.click(hide);
      expect(latest().getByRole('button',{name:'personalComputerShowOutput'}).getAttribute('aria-expanded')).toBe('false');
      expect(latest().queryByText(/Train 80/)).toBeNull();
      fireEvent.click(button('personalComputerEarlier'));
      expect(await screen.findByText('Previous 3')).toBeTruthy();
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('shares one document list and copies only after confirming the destination',async()=>{
      const finish=delayDocuments();
      await openFiles();
      copy();
      expect(screen.getByText('personalAgentLoading')).toBeTruthy();
      expect(screen.queryByText('personalFilesEmpty')).toBeNull();
      await act(async()=>finish());
      expect(screen.getAllByText(file.name)).toHaveLength(1);
      fireEvent.click(button(file.name));
      await screen.findByText('/workspace/Rail.pdf');
      expect(screen.getByText('personalComputerReplaceHint')).toBeTruthy();
      fireEvent.click(button('cancel'));
      expect(api.changeComputer).not.toHaveBeenCalled();
      expect(onOpen).not.toHaveBeenCalled();
      copy();
      expect(api.files).toHaveBeenCalledOnce();
      fireEvent.click(button(file.name));
      expect(api.changeComputer).not.toHaveBeenCalled();
      api.readComputer.mockClear();
      fireEvent.click(button('copy'));
      await screen.findByText('personalComputerCopied');
      expect(api.changeComputer.mock.calls).toEqual([['owner','copy-document',{fileId:file.id,path:'/workspace/Rail.pdf'}]]);
      expect(api.readComputer).toHaveBeenCalledWith('owner','list',{path:'/workspace'});
    });

    it('retries the second page and still copies the 51st file after a same-name upload',async()=>{
      const first=Array.from({length:50},(_,i)=>({...file,id:String(i),name:`Trip ${i}.pdf`}));
      const last={...file,id:'last',name:'Last.pdf',byteSize:4096};
      const uploaded={...file,id:'new',name:last.name};
      api.files.mockResolvedValueOnce({files:first,total:51})
        .mockRejectedValueOnce(Object.assign(new Error('Offline'),{status:503}))
        .mockResolvedValueOnce({files:[last],total:51})
        .mockImplementation(async(_,offset=0)=>({files:[uploaded,...first,last].slice(offset,offset+50),total:52}));
      await openFiles();
      copy();
      fireEvent.click(button('loadMore'));
      await screen.findByText('personalFilesLoadFailed');
      expect(screen.getByText(first[0].name)).toBeTruthy();
      fireEvent.click(button('retry'));
      await screen.findByText(last.name);
      expect(api.files.mock.calls.map(([,offset=0])=>offset)).toEqual([0,50,50]);
      refreshDocuments();
      await screen.findByRole('button',{name:last.name,description:/2 KB/});
      expect(screen.getAllByText(last.name)).toHaveLength(2);
      fireEvent.click(screen.getByRole('button',{name:last.name,description:/4 KB/}));
      fireEvent.click(button('copy'));
      await screen.findByText('personalComputerCopied');
      expect(api.changeComputer.mock.calls).toEqual([['owner','copy-document',{fileId:last.id,path:'/workspace/Last.pdf'}]]);
    });

    it('keeps all 51 previous documents when 51 more arrive before a poll',async()=>{
      vi.useFakeTimers({toFake:['setInterval','clearInterval']});
      const batch=(prefix:string)=>Array.from({length:51},(_,i)=>({...file,id:prefix+i,name:`${prefix}${i}.pdf`}));
      let files=batch('Old');
      api.files.mockImplementation(async(_,offset=0)=>({files:files.slice(offset,offset+50),total:files.length}));
      await openFiles();
      fireEvent.click(button('loadMore'));
      await screen.findByText('Old50.pdf');
      files=[...batch('New'),...files];
      await act(async()=>{await vi.advanceTimersByTimeAsync(11000);});
      expect(screen.getAllByText(/^(New|Old)\d+\.pdf$/).map(node=>node.textContent)).toEqual(files.map(row=>row.name));
      expect(screen.queryByText('loadMore')).toBeNull();
    });

    it.each([['refresh',401],['refresh',403],['copy',403]] as const)('clears the selection on %s %i despite a late document list',async(action,status)=>{
      await openFiles();
      copy();
      fireEvent.click(button(file.name));
      await screen.findByText('/workspace/Rail.pdf');
      const finish=delayDocuments();
      refreshDocuments();
      const denied=Object.assign(new Error('Denied'),{status});
      if(action==='copy'){
        api.changeComputer.mockRejectedValueOnce(denied);
        fireEvent.click(button('copy'));
      }else{
        api.files.mockRejectedValueOnce(denied);
        refreshDocuments();
      }
      await screen.findByText('personalPendingUnavailable');
      await act(async()=>finish());
      expect(screen.queryByText(file.name)).toBeNull();
      expect(screen.queryByText('/workspace/Rail.pdf')).toBeNull();
      expect(screen.queryByRole('button',{name:'copy'})).toBeNull();
      expect(api.changeComputer).toHaveBeenCalledTimes(action==='copy'?1:0);
    });

    it.each([['status',401],['list',403]] as const)('clears an unconfirmed copy when workspace %s returns %i',async(operation,status)=>{
      await openFiles();
      let reject!: (error:Error)=>void;
      api.readComputer.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
      if(operation==='list')fireEvent.click(button('personalComputerRefreshFiles'));
      copy();
      fireEvent.click(button(file.name));
      await screen.findByText('/workspace/Rail.pdf');
      if(operation==='status'){
        const workspace=screen.getByText('personalComputerWorkspaceFiles').closest('section')!;
        fireEvent.click(within(workspace).getByRole('button',{name:'refresh'}));
      }
      await act(async()=>reject(Object.assign(new Error('Denied'),{status})));
      expect(screen.queryByText(file.name)).toBeNull();
      expect(screen.queryByText('/workspace/Rail.pdf')).toBeNull();
      expect(screen.queryByRole('button',{name:'copy'})).toBeNull();
      expect(api.changeComputer).not.toHaveBeenCalled();
    });

    it('closes the copy selection when the computer stops',async()=>{
      await openFiles();
      copy();
      fireEvent.click(button(file.name));
      await screen.findByText('/workspace/Rail.pdf');
      const stopped={...running,status:'stopped'};
      api.readComputer.mockResolvedValue(stopped);
      api.changeComputer.mockResolvedValueOnce(stopped);
      fireEvent.click(button('personalComputerStop'));
      await screen.findByText('personalComputerStopped');
      expect(screen.queryByText('personalComputerChoosePdf')).toBeNull();
      expect(screen.queryByText('/workspace/Rail.pdf')).toBeNull();
      expect(api.changeComputer.mock.calls).toEqual([['owner','stop',{history:'none'}]]);
    });

    it('locks the folder name while creating it and clears it only after a successful retry',async()=>{
      await openFiles();
      const label='personalComputerFolderName';
      fireEvent.click(button('personalComputerNewFolder'));
      const input=screen.getByLabelText(label);
      change(label,'first');
      let reject!:(error:Error)=>void;
      api.changeComputer.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
      fireEvent.click(button('personalComputerCreateFolder'));
      expect(input).toHaveProperty('readOnly',true);
      input.focus();
      await act(async()=>reject(failure(503)));
      expect(document.activeElement).toBe(input);
      expect(input).toHaveProperty('value','first');
      expect(input).toHaveProperty('readOnly',false);
      change(label,'next');
      await act(async()=>{fireEvent.click(button('personalComputerCreateFolder'));});
      expect(screen.queryByLabelText(label)).toBeNull();
      fireEvent.click(button('personalComputerNewFolder'));
      expect(screen.getByLabelText(label)).toHaveProperty('value','');
      expect(api.changeComputer.mock.calls).toEqual([
        ['owner','mkdir',{path:'/workspace/first'}],
        ['owner','mkdir',{path:'/workspace/next'}],
      ]);
    });

    it('saves after returning from Terminal despite a slow directory and keeps newer edits',async()=>{
      await openFiles();
      fireEvent.click(button('personalComputerNewFile'));
      change('personalComputerFilePath','/workspace/rail.txt');
      change('personalComputerFileContents','First');
      select('Terminal');
      api.readComputer.mockImplementation(async(_,operation)=>operation==='list'?new Promise(()=>{}):running);
      select('Files');
      let saved!:()=>void;
      api.changeComputer.mockReturnValueOnce(new Promise<void>(resolve=>{saved=resolve;}));
      fireEvent.click(button('personalComputerSaveFile'));
      expect(api.changeComputer.mock.calls).toEqual([['owner','write',{path:'/workspace/rail.txt',text:'First'}]]);
      change('personalComputerFileContents','Second');
      await act(async()=>saved());
      expect(screen.getByLabelText('personalComputerFileContents')).toHaveProperty('value','Second');
      expect(button('personalComputerDiscard')).toBeTruthy();
      expect(screen.queryByText('personalComputerSaved')).toBeNull();
      expect(api.changeComputer).toHaveBeenCalledOnce();
    });

    it('keeps the failed write and its error across tabs and saves the correction once',async()=>{
      await openFiles();
      fireEvent.click(button('personalComputerNewFile'));
      change('personalComputerFilePath','/workspace/stops.txt');
      change('personalComputerFileContents','Draft');
      api.changeComputer.mockRejectedValueOnce(new Error('File too large'));
      fireEvent.click(button('personalComputerSaveFile'));
      await screen.findByText('File too large');
      select('Terminal');
      await act(async()=>{select('Files');});
      expect(screen.getByText('File too large')).toBeTruthy();
      expect(screen.getByLabelText('personalComputerFileContents')).toHaveProperty('value','Draft');
      change('personalComputerFileContents','Fix');
      fireEvent.click(button('personalComputerSaveFile'));
      await screen.findByText('personalComputerSaved');
      expect(screen.queryByText('File too large')).toBeNull();
      expect(api.changeComputer.mock.calls).toEqual([
        ['owner','write',{path:'/workspace/stops.txt',text:'Draft'}],
        ['owner','write',{path:'/workspace/stops.txt',text:'Fix'}],
      ]);
    });
  });

  it('loads just the expanded preview, releases it on collapse and keeps control separate',async()=>{
    render(<>
      <PersonalAgentBrowserSessionCard clientId="owner" session={session} onOpen={onOpen}/>
      <PersonalAgentBrowserSessionCard clientId="owner" session={{...session,id:'two',title:session.url,url:session.url,roomId:'next'}} onOpen={vi.fn()}/>
    </>);
    expect(api.preview).not.toHaveBeenCalled();
    const toggle=button('Preview Timetable');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const panel=document.getElementById(toggle.getAttribute('aria-controls')!)!;
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(await within(panel).findByAltText('Preview Timetable')).toBeTruthy();
    expect(api.preview.mock.calls).toEqual([['owner',session.previewUrl]]);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(screen.queryByRole('img')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    expect(screen.getAllByText(session.url)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'personalBrowserTakeControl',description:session.title}));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(api.preview).toHaveBeenCalledOnce();
  });

  it('keeps reopen and reconnect available without offering a missing preview',()=>{
    const {rerender}=render(<PersonalAgentBrowserSessionCard clientId="owner" session={{...session,status:'closed'}} onOpen={onOpen}/>);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('personalBrowserSessionClosed')).toBeTruthy();
    fireEvent.click(button('personalBrowserSessionReopen'));
    rerender(<PersonalAgentBrowserSessionCard clientId="owner" session={{...session,status:'error',previewUrl:undefined}} onOpen={onOpen}/>);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('personalBrowserSessionReconnect')).toBeTruthy();
    fireEvent.click(button('personalBrowserSessionReconnectButton'));
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(api.preview).not.toHaveBeenCalled();
  });

  it('retries only the preview after a temporary failure',async()=>{
    api.preview.mockRejectedValueOnce(Object.assign(new Error('offline'),{status:503}));
    render(<PersonalAgentBrowserSessionCard clientId="owner" session={session} onOpen={onOpen}/>);
    fireEvent.click(button('Preview Timetable'));
    await screen.findByText('personalBrowserSessionPreviewFailed');
    fireEvent.click(button('retry'));
    await screen.findByRole('img');
    expect(api.preview).toHaveBeenCalledTimes(2);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it.each([401,403])('removes the title, address, screenshot and actions after a %i',async status=>{
    const {rerender}=render(<PersonalAgentBrowserSessionCard clientId="owner" session={session} onOpen={onOpen}/>);
    fireEvent.click(button('Preview Timetable'));
    await screen.findByRole('img');
    api.preview.mockRejectedValueOnce(Object.assign(new Error('denied'),{status}));
    rerender(<PersonalAgentBrowserSessionCard clientId="owner" session={{...session,previewUrl:'/preview?version=2'}} onOpen={onOpen}/>);
    await screen.findByText('personalPendingUnavailable');
    expect(screen.queryByText(session.title)).toBeNull();
    expect(screen.queryByText(session.url)).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it.each(['collapse','switch'])('discards an image arriving after %s',async action=>{
    let finish!:(file:Blob)=>void;
    api.preview.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    const {rerender}=render(<PersonalAgentBrowserSessionCard clientId="owner" session={session} onOpen={onOpen}/>);
    fireEvent.click(button('Preview Timetable'));
    if(action==='collapse') fireEvent.click(button('Preview Timetable'));
    else rerender(<PersonalAgentBrowserSessionCard clientId="other" session={session} onOpen={onOpen}/>);
    await act(async()=>finish(new Blob(['late'])));
    expect(screen.queryByRole('img')).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(api.preview).toHaveBeenCalledOnce();
  });
});

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAgentBrowserSessionCard, PersonalAgentComputer } from './PersonalAgentComputer';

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
  const sheet=(available:boolean)=><PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen available={available} onClose={vi.fn()} onFiles={vi.fn()}/>;
  const view=render(sheet(false));
  await screen.findByText('personalComputerBrowserOfflineHint');
  fireEvent.change(screen.getByLabelText('personalComputerWebsiteAddress'),{target:{value:'https://example.org'}});
  expect(screen.getByRole('button',{name:'personalComputerOpenBrowser'})).toHaveProperty('disabled',true);
  view.rerender(sheet(true));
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
  const sheet=(isOpen=true)=><PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen={isOpen} available onClose={vi.fn()} onFiles={onOpen}/>;

  it('opens the desktop shortcut without requesting a hidden list',async()=>{
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen initialTab="Desktop" available onClose={vi.fn()} onFiles={onOpen}/>);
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
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen available onClose={vi.fn()} onFiles={vi.fn()}/>);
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
      expect(api.changeComputer.mock.calls).toEqual([['owner','stop']]);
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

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
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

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

describe('personal browser sessions',()=>{
  const session={id:'one',roomId:'browser',title:'Timetable',url:'https://example.org/timetable',
    previewUrl:'/preview?version=1',status:'active' as const,updatedAt:'2026-12-28T13:00:00Z'};
  const button=(name:string)=>screen.getByRole('button',{name});
  const onOpen=vi.fn();
  it('clears files and sessions on denied refresh even if a previous read finishes later',async()=>{
    api.readComputer.mockResolvedValue({enabled:true,status:'stopped',provider:'docker',network:'disabled',commands:[]});
    const page={sessions:[session]};
    let finish!:()=>void;
    api.sessions.mockResolvedValueOnce(page)
      .mockReturnValueOnce(new Promise(resolve=>{finish=()=>resolve(page);}))
      .mockRejectedValueOnce(Object.assign(new Error('Denied'),{status:403}));
    api.files.mockResolvedValueOnce({files:[{id:'file',name:'Travel.pdf'}]});
    render(<PersonalAgentComputer clientId="owner" mainRoomId="main" isOpen available onClose={vi.fn()} onFiles={vi.fn()}/>);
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
    onOpen.mockClear();
    api.preview.mockReset().mockResolvedValue(new Blob(['rail']));
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL=vi.fn(()=>'blob:preview');
      static revokeObjectURL=vi.fn();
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

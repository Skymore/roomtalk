// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {PersonalAgentConnections} from './PersonalAgentConnections';
const api=vi.hoisted(()=>({personalGoogleRequest:vi.fn()}));
vi.mock('../utils/personalAgent',()=>api);
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock('@heroui/react',()=>({
  Button:({children,onPress,isDisabled,...props}:Record<string,any>)=><button aria-label={props['aria-label']} disabled={isDisabled} onClick={onPress}>{children}</button>,
  Spinner:({label}:{label:string})=><span>{label}</span>,
  Modal:({children,isOpen}:Record<string,any>)=>isOpen?<div role="dialog">{children}</div>:null,
  ModalContent:({children}:Record<string,any>)=><div>{children}</div>,
  ModalHeader:({children}:Record<string,any>)=><h2>{children}</h2>,
  ModalBody:({children}:Record<string,any>)=><div>{children}</div>,
}));
const props=()=>({clientId:'owner',query:'',onOpen:vi.fn(),computerAvailable:true,onComputer:vi.fn(),showError:vi.fn()});
const google={configured:true,connected:true,account:'owner@example.com'};
describe('personal app navigation',()=>{
  beforeEach(()=>{vi.clearAllMocks();api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>Promise.resolve(path==='/google'?google:{state:'disabled'}));});
  afterEach(cleanup);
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
  it('refreshes app status when returning from authorization',async()=>{
    api.personalGoogleRequest.mockResolvedValue({configured:true,connected:false});
    render(<PersonalAgentConnections {...props()}/>);
    await screen.findByRole('button',{name:'personalGoogleGmail personalGoogleConnect'});
    api.personalGoogleRequest.mockImplementation((_client:string,path:string)=>Promise.resolve(path==='/google'?google:{state:'disabled'}));
    fireEvent(window,new Event('focus'));
    await screen.findByRole('button',{name:'personalGoogleGmail'});
    expect(screen.getByRole('button',{name:'personalAgentManageConnection: personalGoogleGmail'})).toBeTruthy();
  });
});

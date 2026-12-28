import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PersonalAgentComputer } from './PersonalAgentComputer';

const api = vi.hoisted(()=>({readComputer:vi.fn(),changeComputer:vi.fn()}));
vi.mock('../utils/personalComputer', () => api);
vi.mock('../utils/personalAgent', () => ({
  requestPersonalAgent:async()=>({sessions:[]}),
  readPersonalAgentFiles:async()=>({files:[]}),
}));
vi.mock('react-i18next', () => ({useTranslation:()=>({t:(key:string)=>key})}));
afterEach(cleanup);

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

import {act,cleanup,fireEvent,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {signalPersonalAgentUpdate} from '../utils/personalAgentUpdates';
import {usePersonalGoogleEditor} from './usePersonalGoogleEditor';

const request=vi.hoisted(()=>vi.fn());
vi.mock('../utils/personalAgent',()=>({personalGoogleRequest:request}));
const source={connectionId:'a',account:'sender@example.org'};
const google={...source,connected:true};

beforeEach(()=>{localStorage.setItem('clientId','owner');request.mockResolvedValue(google);});
afterEach(()=>{cleanup();request.mockReset();localStorage.clear();});

it('pins a new message to the original connection, even when the same email reconnects',async()=>{
  const {result}=renderHook(()=>usePersonalGoogleEditor('owner',source));
  await waitFor(()=>expect(result.current.ready).toBe(true));
  request.mockResolvedValue({...google,connectionId:'b'});
  signalPersonalAgentUpdate('owner');
  await waitFor(()=>expect(result.current.notice).toBe('personalGoogleConnectionChanged'));
  expect(result.current.ready).toBe(false);
  expect(request).toHaveBeenCalledTimes(2);
});

it('ignores an older read after wake, locks while offline and verifies on reconnect',async()=>{
  let finish!:(status:unknown)=>void;
  request.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;})).mockRejectedValueOnce(new Error('Offline'));
  const {result}=renderHook(()=>usePersonalGoogleEditor('owner',source));
  expect(result.current.checking).toBe(true);
  expect(result.current.ready).toBe(false);
  fireEvent.focus(window);
  await waitFor(()=>expect(result.current.notice).toBe('personalGoogleCheckConnection'));
  await act(async()=>finish(google));
  expect(result.current.ready).toBe(false);
  fireEvent(window,new Event('online'));
  await waitFor(()=>expect(result.current.ready).toBe(true));
  expect(request).toHaveBeenCalledTimes(3);
});

it('keeps a conflict locked against late success, and removes listeners after the editor closes',async()=>{
  let finish!:(status:unknown)=>void;
  request.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const {result,rerender}=renderHook((open:boolean)=>usePersonalGoogleEditor('owner',open?source:undefined),{initialProps:true});
  act(()=>result.current.invalidate());
  await act(async()=>finish(google));
  expect(result.current.notice).toBe('personalGoogleConnectionChanged');
  expect(result.current.ready).toBe(false);
  rerender(false);
  fireEvent.focus(window);
  fireEvent(window,new Event('online'));
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not accept a different account after a failed opening check',async()=>{
  request.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({...google,account:'other@example.org',connectionId:'b'});
  const {result}=renderHook(()=>usePersonalGoogleEditor('owner',source));
  await waitFor(()=>expect(result.current.notice).toBe('personalGoogleCheckConnection'));
  await act(result.current.refresh);
  expect(result.current.notice).toBe('personalGoogleConnectionChanged');
  expect(result.current.ready).toBe(false);
});

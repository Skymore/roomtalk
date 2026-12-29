// @vitest-environment jsdom
import {act, cleanup, renderHook} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {usePersonalAgentIdeas} from './usePersonalAgentIdeas';
import type {PersonalAgentIdea as Idea} from '../utils/personalAgent';

const api=vi.hoisted(()=>({
  readPersonalAgentIdeas:vi.fn(),refreshPersonalAgentIdeas:vi.fn(),
  acceptPersonalAgentIdea:vi.fn(),dismissPersonalAgentIdea:vi.fn(),
}));
vi.mock('../utils/personalAgent',()=>api);
vi.mock('react-i18next',()=>{const t=(key:string)=>key;return {useTranslation:()=>({t})};});

const entry=(id:string):Idea=>({
  id,title:id,prompt:'Draft',reason:'Trip',status:'new',automatic:false,createdAt:'2026-01-01',updatedAt:'2026-01-01',
  source:{kind:'goal',id,title:id,excerpt:'Plan',recordedAt:'2026-01-01'},
});
const list=(size:number)=>Array.from({length:size},(_,i)=>entry(String(i)));
const page=(rows:Idea[],offset=0)=>({ideas:rows.slice(offset,offset+50),total:rows.length});
const failed=(status:number)=>Object.assign(new Error('Read failed'),{status});
async function mount(rows:Idea[]) {
  const denied=vi.fn(),error=vi.fn();
  const {result}=renderHook(()=>usePersonalAgentIdeas('owner',error,denied,true));
  const receive=async (all:Idea[])=>act(async()=>{result.current.receive(all.slice(0,50),all.length);});
  await receive(rows);
  return {result,denied,error,receive};
}

describe('personal idea windows',()=>{
  beforeEach(()=>{vi.resetAllMocks();localStorage.setItem('clientId','owner');});
  afterEach(cleanup);

  it('does not read later pages on a chat-only foreground update',async()=>{
    const {result}=renderHook(()=>usePersonalAgentIdeas('owner',vi.fn(),vi.fn(),false));
    const rows=list(50);
    await act(async()=>{result.current.receive(rows,50);});
    await act(async()=>{result.current.receive([entry('new'),...rows.slice(0,49)],51);});
    expect(api.readPersonalAgentIdeas).not.toHaveBeenCalled();
    expect(result.current.ideas[0].id).toBe('new');
    expect(result.current.hasMore).toBe(true);
  });

  it('keeps the old bottom across insertions and re-reads a moving offset without duplicating a page',async()=>{
    const rows=list(120);
    api.readPersonalAgentIdeas.mockImplementation(async (_id,offset)=>page(rows,offset));
    const {result,receive}=await mount(rows);
    rows.unshift(entry('first'));
    await act(async()=>{result.current.loadMore();});
    expect(result.current.ideas).toEqual(rows.slice(0,101));
    expect(result.current.hasMore).toBe(true);
    rows.unshift(entry('second'));
    await receive(rows);
    expect(result.current.ideas).toEqual(rows.slice(0,102));
    await act(async()=>{result.current.loadMore();});
    expect(result.current.ideas).toEqual(rows);
    expect(result.current.hasMore).toBe(false);
  });

  it('reconciles a foreground update during load more without discarding its decision or loading twice',async()=>{
    const rows=list(101);
    const {result,receive}=await mount(rows);
    let finish!: (value:ReturnType<typeof page>)=>void;
    api.readPersonalAgentIdeas.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
    const old=page(rows,50);
    act(()=>{result.current.loadMore();});
    rows[50]={...rows[50],status:'accepted',acceptedRoomId:'task'};
    api.readPersonalAgentIdeas.mockResolvedValue(page(rows,50));
    await receive(rows);
    await act(async()=>finish(old));
    expect(result.current.ideas).toEqual(rows.slice(0,100));
    expect(result.current.hasMore).toBe(true);
    expect(api.refreshPersonalAgentIdeas).not.toHaveBeenCalled();
  });

  it('keeps an open window on transient failures and retries only the reads after a manual refresh',async()=>{
    const rows=list(51);
    const {result,error}=await mount(rows);
    api.readPersonalAgentIdeas.mockResolvedValue(page(rows,50));
    await act(async()=>{result.current.loadMore();});
    api.refreshPersonalAgentIdeas.mockResolvedValueOnce(page(rows));
    api.readPersonalAgentIdeas.mockRejectedValueOnce(failed(503));
    await act(async()=>{result.current.find();});
    expect(result.current.ideas).toEqual(rows);
    expect(result.current.error).toBeTruthy();
    api.readPersonalAgentIdeas.mockResolvedValueOnce(page(rows));
    await act(async()=>{result.current.retry();});
    expect(result.current.error).toBe('');
    expect(api.refreshPersonalAgentIdeas).toHaveBeenCalledTimes(1);
    api.refreshPersonalAgentIdeas.mockRejectedValueOnce(failed(403));
    api.readPersonalAgentIdeas.mockResolvedValueOnce(page(rows));
    await act(async()=>{result.current.find();});
    expect(error).toHaveBeenCalledWith('Read failed');
    expect(result.current.ideas).toEqual(rows);
    expect(result.current.error).toBe('');
  });

  it('checks access without another mail sync when finding suggestions returns 401',async()=>{
    const {result,denied}=await mount(list(2));
    api.refreshPersonalAgentIdeas.mockRejectedValueOnce(failed(401));
    api.readPersonalAgentIdeas.mockRejectedValueOnce(failed(401));
    await act(async()=>{result.current.find();});
    expect(denied).toHaveBeenCalledOnce();
    expect(result.current.ideas).toEqual([]);
    expect(api.refreshPersonalAgentIdeas).toHaveBeenCalledOnce();
    expect(api.readPersonalAgentIdeas).toHaveBeenCalledOnce();
  });

  it('never lets an earlier snapshot resurrect a decision or a removed task link',async()=>{
    const rows=list(2);
    const {result,receive}=await mount(rows);
    const accepted={...rows[0],status:'accepted' as const,acceptedRoomId:'task'};
    api.dismissPersonalAgentIdea.mockResolvedValueOnce({idea:accepted});
    await act(async()=>{await expect(result.current.decide(rows[0])).rejects.toThrow('personalIdeaAlreadyAccepted');});
    await receive(rows);
    expect(result.current.ideas[0]).toEqual(accepted);
    await receive([{...accepted,acceptedRoomId:undefined},rows[1]]);
    await receive([accepted,rows[1]]);
    expect(result.current.ideas[0].acceptedRoomId).toBeUndefined();
  });

  it('does not replace a manual result with an earlier, shorter home snapshot',async()=>{
    const old=list(3);
    const {result,receive}=await mount(old);
    const latest=[entry('new'),...old];
    api.refreshPersonalAgentIdeas.mockResolvedValueOnce(page(latest));
    await act(async()=>{result.current.find();});
    await receive(old);
    expect(result.current.ideas).toEqual(latest);
  });

  it('does not open a task deleted while its receipt was in flight',async()=>{
    const rows=list(1);
    const {result,receive}=await mount(rows);
    let finish!: (value:unknown)=>void;
    api.acceptPersonalAgentIdea.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    const pending=result.current.decide(rows[0],'Draft');
    const accepted={...rows[0],status:'accepted' as const};
    await receive([accepted]);
    await act(async()=>{
      finish({idea:{...accepted,acceptedRoomId:'gone'},room:{id:'gone'}});
      expect(await pending).toBeUndefined();
    });
    expect(result.current.ideas).toEqual([accepted]);
  });

  it('keeps a different local prompt when the other device already accepted the original',async()=>{
    const rows=list(1);
    const {result}=await mount(rows);
    const accepted={...rows[0],status:'accepted' as const,acceptedRoomId:'other'};
    api.acceptPersonalAgentIdea.mockResolvedValueOnce({idea:accepted,room:{id:'other'}});
    await act(async()=>{await expect(result.current.decide(rows[0],'Changed')).rejects.toThrow('personalIdeaAlreadyAccepted');});
    expect(result.current.ideas).toEqual([accepted]);
  });

  it('clears expired access on a decision but retains the other rows for an unavailable item',async()=>{
    const rows=list(2);
    const {result,denied}=await mount(rows);
    api.dismissPersonalAgentIdea.mockRejectedValueOnce(failed(404)).mockRejectedValueOnce(failed(401));
    await act(async()=>{await expect(result.current.decide(rows[0])).rejects.toThrow();});
    expect(result.current.ideas).toEqual(rows);
    await act(async()=>{await expect(result.current.decide(rows[1])).rejects.toThrow();});
    expect(result.current.ideas).toEqual([]);
    expect(denied).toHaveBeenCalledOnce();
  });

  it.each([401,403])('clears on a %i list read and ignores an earlier acceptance',async status=>{
    const rows=list(51);
    const {result,denied}=await mount(rows);
    let finish!: (value:unknown)=>void;
    api.acceptPersonalAgentIdea.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    const pending=result.current.decide(rows[0],'Only trains');
    api.readPersonalAgentIdeas.mockRejectedValue(failed(status));
    await act(async()=>{result.current.loadMore();});
    expect(denied).toHaveBeenCalledOnce();
    finish({idea:{...rows[0],status:'accepted'},room:{id:'other'}});
    await expect(pending).rejects.toThrow();
    expect(result.current.ideas).toEqual([]);
  });
});

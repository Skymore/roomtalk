// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPersonalAgentTaskInput, getPersonalAgent, readPersonalAgentAction, readPersonalAgentNotificationTarget, readPersonalAgentPending, readPersonalAgentTask, runPersonalAgentGoal, updatePersonalAgentGoal, updatePersonalAgentThread } from './personalAgent';

describe('personalAgent API', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  it('passes the account credential on private reads and goal mutations', async () => {
    localStorage.setItem('clientAuthToken', 'account-token');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ goal: { id: 'goal-1' } }) });
    vi.stubGlobal('fetch', fetchMock);
    await getPersonalAgent('client-1');
    expect(fetchMock.mock.calls[0][0]).toContain('/api/personal-agent?clientId=client-1');
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Client-Id': 'client-1', 'X-Client-Auth-Token': 'account-token' });
    await updatePersonalAgentGoal('client-1', 'goal-1', { enabled: false });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ clientId: 'client-1', enabled: false }) });
    await runPersonalAgentGoal('client-1', 'goal-1');
    expect(fetchMock.mock.calls[2][0]).toContain('/api/personal-agent/goals/goal-1/run');
    expect(fetchMock.mock.calls[2][1].method).toBe('POST');
    await updatePersonalAgentThread('client-1', 'task/1', { archived: true });
    expect(fetchMock.mock.calls[3][0]).toContain('/api/personal-agent/threads/task%2F1');
    expect(fetchMock.mock.calls[3][1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ clientId: 'client-1', archived: true }) });
  });

  it('preserves an account sign-in error status for the guest UI', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: 'Sign in required' }) }));
    await expect(getPersonalAgent('guest-1')).rejects.toMatchObject({ message: 'Sign in required', status: 401 });
  });

  it('discards an old private read when a suspended tab changes account before the response', async () => {
    localStorage.setItem('clientId','owner');
    let finish!: (value: Response)=>void;
    const fetchMock=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve;}));
    vi.stubGlobal('fetch',fetchMock);
    const target=readPersonalAgentNotificationTarget('owner','private');
    localStorage.setItem('clientId','new-account');
    finish(Response.json({roomId:'previous-private-room'}));
    await expect(target).rejects.toMatchObject({status:401});
    await expect(readPersonalAgentTask('owner','previous-private-room')).rejects.toMatchObject({status:401});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requests one pending page or an exact private action or question without writing', async () => {
    localStorage.setItem('clientAuthToken','owner-token');
    const fetchMock = vi.fn().mockResolvedValue({ok:true,json:async()=>({})});
    vi.stubGlobal('fetch',fetchMock);
    await readPersonalAgentPending('owner',20);
    await readPersonalAgentAction('owner','approval/one');
    await readPersonalAgentTask('owner','room/main',undefined,'request&1');
    await readPersonalAgentNotificationTarget('owner','notice/one?');
    expect(fetchMock.mock.calls.map(([path])=>path)).toEqual([
      expect.stringContaining('/api/personal-agent/pending?limit=20&offset=20'),
      expect.stringContaining('/api/personal-agent/actions/approval%2Fone'),
      expect.stringContaining('/api/personal-agent/tasks/room%2Fmain?requestId=request%261'),
      expect.stringContaining('/api/personal-agent/notifications/notice%2Fone%3F/target'),
    ]);
    for(const [,init] of fetchMock.mock.calls)expect(init).toMatchObject({
      method:'GET',cache:'no-store',headers:{'X-Client-Id':'owner','X-Client-Auth-Token':'owner-token'},
    });
  });

  it('accepts reordered saved PDF fields, but reports different text, keys and field types even on HTTP success', async () => {
    const saved = {id:'question',answer:{text:'',fields:{Checked:true, Name:'Taylor'}}};
    const fetchMock = vi.fn(async () => Response.json({request:saved}));
    vi.stubGlobal('fetch',fetchMock);
    const submit = (fields: Record<string,string|boolean>,text='') =>
      answerPersonalAgentTaskInput('owner','task','question',{text,fields});
    await expect(submit({Name:'Taylor', Checked:true})).resolves.toEqual({request:saved});
    const mismatches: Record<string,string|boolean>[]=[{Name:'Taylor',Checked:'true'},{Name:'Taylor'}, {Name:'Taylor',Checked:true,extra:false}];
    for (const fields of mismatches) {
      await expect(submit(fields)).rejects.toMatchObject({savedAnswer:saved.answer});
    }
    await expect(submit(saved.answer.fields,'Other text')).rejects.toMatchObject({savedAnswer:saved.answer});
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPersonalAgent, readPersonalAgentAction, readPersonalAgentPending, readPersonalAgentTask, runPersonalAgentGoal, updatePersonalAgentGoal, updatePersonalAgentThread } from './personalAgent';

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

  it('requests one pending page or an exact private action or question without writing', async () => {
    localStorage.setItem('clientAuthToken','owner-token');
    const fetchMock = vi.fn().mockResolvedValue({ok:true,json:async()=>({})});
    vi.stubGlobal('fetch',fetchMock);
    await readPersonalAgentPending('owner',20);
    await readPersonalAgentAction('owner','approval/one');
    await readPersonalAgentTask('owner','room/main',undefined,'request&1');
    expect(fetchMock.mock.calls.map(([path])=>path)).toEqual([
      expect.stringContaining('/api/personal-agent/pending?limit=20&offset=20'),
      expect.stringContaining('/api/personal-agent/actions/approval%2Fone'),
      expect.stringContaining('/api/personal-agent/tasks/room%2Fmain?requestId=request%261'),
    ]);
    for(const [,init] of fetchMock.mock.calls)expect(init).toMatchObject({
      method:'GET',cache:'no-store',headers:{'X-Client-Id':'owner','X-Client-Auth-Token':'owner-token'},
    });
  });
});

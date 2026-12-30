// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerPersonalAgentTaskInput, controlPersonalAgentTask, controlPersonalAgentWatch, delegatePersonalAgentTask, getPersonalAgent, importPersonalAgentFile, personalGoogleRequest, readPersonalAgentAction, readPersonalAgentNotificationTarget, readPersonalAgentPending, readPersonalAgentTask, readPersonalAgentTaskAnswers, readPersonalAgentTaskHistory, readPersonalAgentMemory, readPersonalAgentResults, readRecentPersonalAgentResults, readPersonalAgentResultFile, readPersonalAgentFile, readPersonalAgentTaskFiles, readPersonalAgentWatch, readPersonalBrowserImage, readPersonalBrowserPreview, runPersonalAgentGoal, updatePersonalAgentGoal, updatePersonalAgentThread } from './personalAgent';

describe('personalAgent API', () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  it('sends the displayed watch control version without treating background checks as edits',async()=>{
    const fetchMock=vi.fn().mockImplementation(async()=>Response.json({}));
    vi.stubGlobal('fetch',fetchMock);
    const legacy={id:'w/1',roomId:'task',title:'Tickets',url:'https://example.org',condition:'change',value:'',
      intervalMinutes:15,status:'active',checks:2,failures:0,createdAt:'2026-10-01T00:00:00Z',updatedAt:'2026-10-01T01:00:00Z'} as const;
    await controlPersonalAgentWatch('owner',{...legacy,controlVersion:'0:active'},'check');
    await controlPersonalAgentTask('owner','task','cancel','2:paused');
    await controlPersonalAgentWatch('owner',legacy,'pause');
    await controlPersonalAgentTask('owner','ordinary','retry');
    expect(fetchMock.mock.calls.map(([,init])=>JSON.parse(init.body))).toEqual([
      {clientId:'owner',action:'check',expectedControlVersion:'0:active'},
      {clientId:'owner',action:'cancel',expectedControlVersion:'2:paused'},
      {clientId:'owner',action:'pause'},
      {clientId:'owner',action:'retry'},
    ]);
  });

  it('reads one watch by id even if another watch has the same title',async()=>{
    const page={watches:[{id:'w/1&2'}],total:1};
    const fetchMock=vi.fn().mockResolvedValue(Response.json(page));
    vi.stubGlobal('fetch',fetchMock);
    await expect(readPersonalAgentWatch('owner','w/1&2')).resolves.toEqual(page);
    expect(fetchMock.mock.calls[0][0]).toContain('/watches?id=w%2F1%262');
  });

  it('requests exact memory IDs and rejects stale or missing entries', async () => {
    const memory = { id: 'a/b&c', title: 'Selected' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ memories: [memory] }))
      .mockResolvedValueOnce(Response.json({ memories: [{ id: 'other' }] }))
      .mockResolvedValueOnce(Response.json({ memories: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(readPersonalAgentMemory('owner', memory.id)).resolves.toEqual(memory);
    await expect(readPersonalAgentMemory('owner', memory.id)).resolves.toBeNull();
    await expect(readPersonalAgentMemory('owner', memory.id)).resolves.toBeNull();
    expect(fetchMock.mock.calls[0][0]).toContain('/memories?id=a%2Fb%26c&limit=1');
  });

  it('requests only older messages and keeps the notification scope on every page', async () => {
    const page = {messages:[{id:'first'}],hasMore:false};
    const fetchMock = vi.fn().mockImplementation(async () => Response.json(page));
    vi.stubGlobal('fetch', fetchMock);
    await expect(readPersonalAgentTaskHistory('owner', 'room/1', 'm+1')).resolves.toEqual(page);
    await readPersonalAgentTaskHistory('owner', 'room/1', 'before &2', 'q/1+2');
    await readPersonalAgentTask('owner', 'room/1', 'm+1');
    const paths = fetchMock.mock.calls.map(([url])=>new URL(url,location.href));
    expect(paths.every(url=>url.pathname.endsWith('/tasks/room%2F1'))).toBe(true);
    expect(paths.map(url=>Object.fromEntries(url.searchParams))).toEqual([
      {view:'history',beforeMessageId:'m+1'},
      {view:'history',beforeMessageId:'before &2',requestId:'q/1+2'},
      {beforeMessageId:'m+1'},
    ]);
  });

  it('keeps the saved answer cursor independent of messages and single questions', async () => {
    const page = {answers:[],total:20,hasMore:false};
    const fetchMock = vi.fn(async (_url:string) => Response.json(page));
    vi.stubGlobal('fetch', fetchMock);
    await readPersonalAgentTaskAnswers('owner','room/1');
    await expect(readPersonalAgentTaskAnswers('owner','room/1','q+2 &/3')).resolves.toEqual(page);
    const urls = fetchMock.mock.calls.map(([url])=>new URL(url,location.href));
    expect(urls.every(url=>url.pathname.endsWith('/tasks/room%2F1'))).toBe(true);
    expect(urls.map(url=>Object.fromEntries(url.searchParams))).toEqual([
      {view:'answers'}, {view:'answers',beforeAnswerId:'q+2 &/3'},
    ]);
  });

  it.each([401,403,404,409,503])('keeps the status of an unsuccessful answer read (%i)', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unavailable', { status })));
    await expect(readPersonalAgentTaskAnswers('owner','room','boundary')).rejects.toMatchObject({status});
  });

  it.each([404,409,503])('keeps the status of an unsuccessful history read (%i)', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unavailable', { status })));
    await expect(readPersonalAgentTaskHistory('owner','room','boundary')).rejects.toMatchObject({status});
  });

  it('loads recent task results with one direction and the exact anchor id', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({results:[],hasMore:false}));
    vi.stubGlobal('fetch', fetchMock);
    await readRecentPersonalAgentResults('owner', 'room&1');
    await readRecentPersonalAgentResults('owner', 'room&1', {beforeId:'old/1+2'});
    await readRecentPersonalAgentResults('owner', 'room&1', {afterId:'new &3'});
    const page = {roomId:'room&1', order:'newest', limit:'10'};
    expect(fetchMock.mock.calls.map(([url])=>Object.fromEntries(new URL(url,location.href).searchParams))).toEqual([
      page, {...page,beforeId:'old/1+2'}, {...page,afterId:'new &3'},
    ]);
  });

  it('distinguishes room pages, individual turns and task files', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    await readPersonalAgentResults('owner', 'room&1');
    await readPersonalAgentResults('owner', 'room&1', 'turn/2', 50);
    await readPersonalAgentTaskFiles('owner', 'room&1', 100);
    const query = (index: number) => Object.fromEntries(new URL(fetchMock.mock.calls[index][0], location.href).searchParams);
    expect(query(0)).toEqual({ roomId: 'room&1', limit: '50', offset: '0' });
    expect(query(1)).toEqual({ roomId: 'room&1', turnId: 'turn/2', limit: '50', offset: '50' });
    expect(fetchMock.mock.calls[2][0]).toContain('/files?roomId=room%261&limit=50&offset=100');
  });

  it.each([
    { kind: 'result', read: readPersonalAgentResultFile, path: '/results/private%2F1/content?clientId=owner' },
    { kind: 'PDF', read: readPersonalAgentFile, path: '/files/private%2F1/content' },
    { kind: 'session preview', read: (owner: string) => readPersonalBrowserPreview(owner, '/api/personal-agent/browser/room/preview?version=1'), path: '/api/personal-agent/browser/room/preview?version=1' },
    { kind: 'browser visit image', read: readPersonalBrowserImage, path: '/browser-observations/private%2F1/image' },
  ])('checks the account before opening a $kind and again when the body is ready', async ({ read, path }) => {
    localStorage.setItem('clientId', 'owner');
    localStorage.setItem('clientAuthToken', 'owner-token');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => {
      localStorage.setItem('clientId', 'new-account');
      return new Blob(['secret']);
    } });
    vi.stubGlobal('fetch', fetchMock);
    await expect(read('owner', 'private/1')).rejects.toMatchObject({ status: 401 });
    await expect(read('owner', 'private/2')).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain(path);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      cache: 'no-store', headers: { 'X-Client-Id': 'owner', 'X-Client-Auth-Token': 'owner-token' },
    });
  });

  it.each([401, 403, 503])('preserves a non-JSON browser image failure (%i)', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unavailable', { status })));
    await expect(readPersonalBrowserPreview('owner', '/api/personal-agent/browser/room/preview')).rejects.toMatchObject({ status });
    await expect(readPersonalBrowserImage('owner', 'visit')).rejects.toMatchObject({ status });
  });

  it('discards a stale browser image error after sign-out', async () => {
    localStorage.setItem('clientId', 'owner');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => {
      localStorage.removeItem('clientId');
      return { error: 'Private visit' };
    } }));
    await expect(readPersonalBrowserImage('owner', 'visit')).rejects.toMatchObject({ status: 401, message: 'Account changed' });
  });

  it('preserves a non-JSON 403 when opening a private PDF', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Forbidden', {status:403})));
    await expect(readPersonalAgentFile('owner','private')).rejects.toMatchObject({status:403});
  });

  it('imports the original PDF bytes in one authenticated request', async () => {
    localStorage.setItem('clientId', 'owner');
    localStorage.setItem('clientAuthToken', 'owner-token');
    const file = new File(['%PDF-1.7'], 'A & B.pdf', { type: 'application/pdf' });
    const saved = { file: { id: 'form', name: file.name } };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(saved, { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(importPersonalAgentFile('owner', file)).resolves.toEqual(saved);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/personal-agent/files?name=A%20%26%20B.pdf');
    expect(options).toMatchObject({
      method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-Client-Id': 'owner', 'X-Client-Auth-Token': 'owner-token' },
    });
    expect(options.body).toBe(file);
  });

  it('preserves PDF import failures even without a JSON body and never retries the write', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: 'Invalid PDF' }, { status: 422 }));
    vi.stubGlobal('fetch', fetchMock);
    const upload = () => importPersonalAgentFile('owner', new File([], 'form.pdf'));
    await expect(upload()).rejects.toMatchObject({ status: 401 });
    await expect(upload()).rejects.toMatchObject({ status: 403 });
    await expect(upload()).rejects.toMatchObject({ status: 422, message: 'Invalid PDF' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([201, 403])('discards a PDF import response after an account change during decoding (%i)', async status => {
    localStorage.setItem('clientId', 'owner');
    const fetchMock = vi.fn().mockResolvedValue({ ok: status === 201, status, json: async () => {
      localStorage.setItem('clientId', 'other');
      return { file: { name: 'Private' }, error: 'Previous account' };
    } });
    vi.stubGlobal('fetch', fetchMock);
    const file = new File([], 'form.pdf');
    await expect(importPersonalAgentFile('owner', file)).rejects.toMatchObject({ status: 401, message: 'Account changed' });
    await expect(importPersonalAgentFile('owner', file)).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves access errors on result content with and without a JSON body', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({error:'Denied'}, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 })));
    await expect(readPersonalAgentResultFile('owner','private')).rejects.toMatchObject({status:403, message:'Denied'});
    await expect(readPersonalAgentResultFile('owner','private')).rejects.toMatchObject({status:404});
    await expect(readPersonalAgentResults('owner','room')).rejects.toMatchObject({status:401});
  });

  it('sends the displayed goal version outside task input and leaves a conflict for the user', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({error:'Goal changed'}, {status:409}))
      .mockResolvedValueOnce(Response.json({room:{id:'separate'}}));
    vi.stubGlobal('fetch', fetchMock);
    const task = {kind:'plan' as const,prompt:'Compare trains',input:{}};
    const target = {goalId:'trip',expectedGoalUpdatedAt:'2026-12-29T18:00:00.123Z'};
    await expect(delegatePersonalAgentTask('owner',{...task,...target})).rejects.toMatchObject({status:409});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/personal-agent/tasks');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({clientId:'owner',...task,...target});
    await delegatePersonalAgentTask('owner',task);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({clientId:'owner',...task});
  });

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

  it('distinguishes a locally disconnected Google grant from an ordinary gateway error', async () => {
    const code = 'google_revocation_unconfirmed';
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ error: 'Revoke failed', code }, { status: 502 }))
      .mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    const disconnect = () => personalGoogleRequest('owner', '/google/disconnect', 'POST', { expectedConnectionId: 'grant' });
    await expect(disconnect()).rejects.toMatchObject({ status: 502, code });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ clientId: 'owner', expectedConnectionId: 'grant' });
    await expect(disconnect()).rejects.toMatchObject({ status: 502, code: undefined });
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

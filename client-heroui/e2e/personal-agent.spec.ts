import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openRoomsPage, resetE2EData, seedClient, serverURL, tinyPng, uniqueName } from './helpers';
import type { Message, Room } from '../src/utils/types';

test.beforeEach(async ({ request, page }) => {
  await resetE2EData(request);
  // Keep the fake CLI login local without suppressing other windows under test.
  await page.addInitScript(() => {
    const open = window.open.bind(window);
    window.open = (url, ...args) => String(url) === 'https://auth.openai.com/codex/device' ? null : open(url, ...args);
  });
  const stateDir = path.join('/tmp', `roomtalk-codex-ui-e2e-${process.env.E2E_SERVER_PORT || '3332'}`);
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  // The test server uses the existing deterministic Codex login double.
  writeFileSync(path.join(stateDir, 'device-auth-attempts.txt'), '1\n');
});

// A sliding dialog can briefly report 43.99997px for a 44px button.
const expectTouchHeight = async (target: Locator) => {
  await expect.poll(async () => (await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
};

const openPersonalAgent = async (page: Page) => {
  await page.getByRole('button', { name: 'Personal Agent', exact: true }).first().click();
  await expect(page.getByTestId('personal-agent-view')).toBeVisible();
};

const openMemorySettings = async (page: Page) => {
  await page.getByRole('button', {name:'Apps',exact:true}).click();
  await page.getByRole('button', {name:/^Personality & memory/}).click();
  await expect(page.getByTestId('personal-memory-library')).toBeVisible();
  await expect(page.getByLabel('Agent name',{exact:true})).toHaveCount(0);
  await page.getByTestId('personal-agent-profile-summary').getByRole('button',{name:'Edit',exact:true}).click();
};
const openFiles = async (page: Page) => {
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:/^Files/}).click();
};


const openThreads=async(page:Page)=>{
  if(await page.getByRole('dialog').getByRole('button',{name:'New side chat',exact:true}).first().isVisible())return;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Conversations',exact:true}).first().click();
  await expect(page.getByRole('dialog').getByRole('button',{name:'New side chat',exact:true})).toBeVisible();
};
const closeThreads=async(page:Page)=>{await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).first().click();await expect(page.getByRole('dialog')).toHaveCount(0);};
const openConversationActions = async (card: Locator) => {
  const actions = card.getByRole('button', { name: /^Conversation actions:/ });
  // A scroll during the dialog or editor animation dismisses the menu.
  // Let Playwright position the button before sending the one real click.
  await actions.click({ trial: true });
  await actions.click();
};
const createSideChat=async(page:Page,name:string)=>{
  await openThreads(page);await page.getByRole('button',{name:'New side chat',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('personal-agent-conversation')).toBeVisible();
  await openThreads(page);
  const row=page.getByTestId('personal-agent-chat-card').filter({hasText:'Side chat'}).first();
  await openConversationActions(row);
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const field = page.getByLabel('Conversation name', { exact: true });
  await expect(field).toBeFocused();
  await field.fill(name);
  await expect(field).toHaveValue(name);
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(field).toHaveCount(0);
  await page.getByRole('button', { name: 'Open conversation: ' + name, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

const accountHeaders = (clientId: string, token: string) => ({ 'X-Client-Id': clientId, 'X-Client-Auth-Token': token });

const expectCompletedTurn = async (request: APIRequestContext, clientId: string, token: string, roomId: string) => {
  await expect.poll(async () => {
    const [roomResponse, messagesResponse,taskResponse] = await Promise.all([
      request.get(`${serverURL}/api/clients/${clientId}/rooms/${roomId}`, { headers: accountHeaders(clientId, token) }),
      request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${encodeURIComponent(clientId)}`, { headers: accountHeaders(clientId, token) }),
      request.get(`${serverURL}/api/personal-agent/tasks/${roomId}`,{headers:accountHeaders(clientId,token)}),
    ]);
    if (!roomResponse.ok() || !messagesResponse.ok() || !taskResponse.ok()) return 'unavailable';
    const room = await roomResponse.json() as Room;
    const messages = await messagesResponse.json() as Message[];
    const answers = messages.filter(message => message.messageType === 'ai');
    const task=await taskResponse.json();
    const latest=answers.at(-1);
    const complete=task.turns.at(-1)?.status==='complete' && !['queued','running','paused','cancelled','error'].includes(task.room.personalAgentTaskStatus) && latest?.status==='complete' && latest.content.includes('fake runner received the task');
    return room.codeAgentStatus==='idle' && room.codeAgentSessionId && complete?'complete':room.codeAgentStatus;
  }, { timeout: 20000 }).toBe('complete');
};

test('retries only the original message after switching conversations and keeps the next attachment', async ({page,context,request})=>{
  test.setTimeout(70000);
  const clientId=await seedClient(context,uniqueName('personal-return'));
  const sends:{roomId:string;clientMessageId:string;imageMessageIds?:string[]}[]=[];
  // Reject just the first Socket.IO send. The retry goes through the real store and test executor.
  await page.routeWebSocket(/\/socket\.io\//,socket=>{
    const server=socket.connectToServer();
    socket.onMessage(data=>{
      const event=typeof data==='string' && /^42(\d+)(\["send_message_and_ask_ai",.*\])$/.exec(data);
      if(event){
        sends.push(JSON.parse(event[2])[1]);
        if(sends.length===1){
          socket.send('43'+event[1]+JSON.stringify([{success:false,error:'Could not send the message.'}]));
          return;
        }
      }
      server.send(data);
    });
  });
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Send-return-test-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();
  await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  await openPersonalAgent(page);
  await page.setViewportSize({width:390,height:844});
  await createSideChat(page,'Train tickets');
  const chat=page.getByTestId('personal-agent-conversation');
  const editor=chat.getByTestId('message-editor');
  const upload=chat.locator('input[type=file]');
  await editor.fill('Read this ticket');
  await editor.press('Enter');
  const failed=chat.getByTestId('personal-user-message').filter({hasText:'Read this ticket'});
  const retry=failed.getByRole('button',{name:'Retry',exact:true});
  await expect(retry).toBeVisible();
  expect(sends).toHaveLength(1);
  await editor.fill('A new draft');
  const remove=chat.getByRole('button',{name:'Remove',exact:true});
  await upload.setInputFiles(tinyPng);
  await expect(remove).toBeVisible();
  await openThreads(page);
  await page.getByRole('dialog').getByRole('button',{name:'Main chat',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(chat.getByRole('button',{name:'Track a website',exact:true})).toBeVisible();
  await expect(editor).toHaveText('');
  await expect(failed).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await openThreads(page);
  await page.getByRole('dialog').getByRole('button',{name:'Open conversation: Train tickets',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(chat.getByText('Train tickets',{exact:true})).toBeVisible();
  await expect(editor).toHaveText('A new draft');
  await expect(remove).toBeVisible();
  await expect(retry).toBeEnabled();
  expect(sends).toHaveLength(1);
  await retry.press('Enter');
  await expectCompletedTurn(request,clientId,token,sends[0].roomId);
  expect(sends).toHaveLength(2);
  expect(sends[1]).toMatchObject({roomId:sends[0].roomId,clientMessageId:sends[0].clientMessageId});
  expect(sends[1].imageMessageIds ?? []).toHaveLength(0);
  const response=await request.get(serverURL+'/api/rooms/'+sends[0].roomId+'/messages?clientId='+clientId,{headers:accountHeaders(clientId,token)});
  const history=await response.json() as Message[];
  const saved=history.filter(item=>item.clientMessageId===sends[0].clientMessageId);
  expect(saved).toHaveLength(1);
  expect(saved[0].codeAgentImageMessageIds ?? []).toHaveLength(0);
  await expect(remove).toBeEnabled();
  await expect(retry).toHaveCount(0);
  await expect(failed).toHaveCount(1);
  await expect(editor).toHaveText('A new draft');
});

test('shows account sign-in guidance to guests', async ({ page, context }) => {
  await seedClient(context, uniqueName('personal-guest'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Personal Agent', exact: true }).first().click();
  await expect(page.getByText('Sign in to your RoomTalk account to use your personal agent.', { exact: true })).toBeVisible();
});

test('tracks a real page, deduplicates updates, pauses and preserves read/preferences across reload', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const { createServer } = await import('node:http');
  let text = 'Sold out';
  const fixture = createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>Actual stock</title><h1>${text}</h1>`); });
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const address = fixture.address(); if (!address || typeof address === 'string') throw new Error('Fixture did not listen');
  try {
    const clientId = await seedClient(context, uniqueName('tracking-owner'));
    await openRoomsPage(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-tracking-test-2026');
    await page.getByRole('button', { name: 'Set password', exact: true }).click();
    await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
    await openPersonalAgent(page);
    const token = (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!;
    const headers = accountHeaders(clientId, token);
    const readWatch = async () => (await (await request.get(`${serverURL}/api/personal-agent/watches`, { headers })).json()).watches[0];
    await page.getByRole('button', { name: 'Goals', exact: true }).click();
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    const tracking = page.getByRole('dialog');
    const title = tracking.getByRole('textbox', { name: 'What are you watching?', exact: true });
    // Chromium can repeat the label when aria-labelledby also references the field itself.
    await expect(title).toHaveAttribute('aria-labelledby', /^\S+$/);
    await tracking.getByText('What are you watching?', { exact: true }).click();
    await expect(title).toBeFocused();
    await title.fill('Stock availability');
    await tracking.getByRole('textbox', { name: 'Public page URL', exact: true }).fill(`http://127.0.0.1:${address.port}/`);
    await expect(tracking.getByRole('textbox', { name: 'Check every (minutes)', exact: true })).toHaveValue('15');
    await tracking.getByRole('button', { name: 'Text appears', exact: true }).click();
    await expect(tracking.getByRole('textbox', { name: 'Text to look for', exact: true })).toBeVisible();
    await tracking.getByRole('button', { name: 'Price drops below', exact: true }).click();
    await expect(tracking.getByRole('textbox', { name: 'Target price (USD)', exact: true })).toBeVisible();
    await tracking.getByRole('button', { name: 'Page changes', exact: true }).click();
    await page.getByRole('button', { name: 'Start tracking', exact: true }).click();
    await expect(page.getByTestId('personal-watch-card')).toBeVisible();
    await expect.poll(async () => (await readWatch())?.checks || 0, { timeout: 30000 }).toBe(1);
    const baseline = await readWatch(); expect(baseline.lastExcerpt).toBe('Sold out');
    expect((await (await request.get(`${serverURL}/api/personal-agent/notifications`, { headers })).json()).total).toBe(0);
    text = 'Available for $90';
    await page.getByTestId('personal-watch-card').click();
    await expect(page.getByRole('dialog').getByText(/^Last checked:/)).toBeVisible();
    await page.getByRole('dialog').getByRole('button',{name:'Check now',exact:true}).click();
    await expect.poll(async () => (await readWatch()).checks, { timeout: 20000 }).toBe(2);
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
    await page.getByRole('button', { name: 'Updates for you', exact: true }).click();
    const update = page.getByTestId('personal-update-card');
    await expect(update).toContainText('Available for $90');
    await update.getByRole('button', { name: 'View task', exact: true }).press('Enter');
    await expect(tracking.getByText('Tracking', { exact: true })).toBeVisible();
    await expect(tracking.getByText('Page text changes', { exact: true })).toBeVisible();
    await expect(tracking.getByRole('link')).toHaveAttribute('href', `http://127.0.0.1:${address.port}/`);
    await expect(tracking).not.toContainText('Watch http');
    await expect(tracking.getByTestId('personal-task-timeline')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Updates for you', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Updates for you', exact: true }).click();
    await expect(update.getByText('New', {exact:true})).toHaveCount(0);
    await page.reload(); await page.getByRole('button', { name: 'Updates for you', exact: true }).click();
    await expect(update).toContainText('Available for $90');
    await expect(update.getByText('New', {exact:true})).toHaveCount(0);
    const changed = await readWatch();
    expect((await request.patch(`${serverURL}/api/personal-agent/watches/${changed.id}`, { headers, data: { action: 'check', expectedUpdatedAt: changed.updatedAt } })).ok()).toBe(true);
    await expect.poll(async () => (await readWatch()).checks, { timeout: 20000 }).toBe(3);
    expect((await (await request.get(`${serverURL}/api/personal-agent/notifications`, { headers })).json()).total).toBe(1);
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
    await page.getByRole('button', { name: 'Goals', exact: true }).click();
    await page.getByTestId('personal-watch-card').click();
    // The other device pauses after this page has already prepared its check.
    const visible = await readWatch();
    const endpoint = `${serverURL}/api/personal-agent/watches/${visible.id}`;
    await page.route(endpoint, async route => {
      expect(route.request().postDataJSON()).toMatchObject({ action: 'check', expectedControlVersion: visible.controlVersion });
      const pause = await request.patch(endpoint, { headers, data: { action: 'pause', expectedControlVersion: visible.controlVersion } });
      expect(pause.ok()).toBe(true);
      await route.continue();
    }, { times: 1 });
    await tracking.getByRole('button', { name: 'Check now', exact: true }).click();
    await expect(tracking.getByRole('alert')).toContainText('Tracking changed');
    await expect(tracking.getByRole('button', { name: 'Check now and resume', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button',{name:'Resume',exact:true})).toBeVisible();
    const cancel = await request.post(`${serverURL}/api/personal-agent/tasks/${visible.roomId}/control`, {
      headers, data: { action: 'cancel', expectedControlVersion: visible.controlVersion },
    });
    expect(cancel.status()).toBe(409);
    expect(await readWatch()).toMatchObject({ status: 'paused', checks: visible.checks });
    await page.reload(); await page.getByRole('button', { name: 'Goals', exact: true }).click();
    await expect(page.getByTestId('personal-watch-card')).toContainText('Paused');
    await page.getByRole('button',{name:'Activity',exact:true}).click();
    const monitorTask=page.getByTestId('personal-activity-room').filter({hasText:'Stock availability'});
    await expect(monitorTask).toContainText('Paused');await monitorTask.click();
    await expect(page.getByRole('dialog').getByText('Available for $90',{exact:true})).toBeVisible();
    await page.getByRole('dialog').getByRole('button',{name:'Resume',exact:true}).click();
    await expect(page.getByRole('dialog').getByRole('button',{name:'Pause',exact:true})).toBeVisible();
    await page.getByRole('dialog').getByRole('button',{name:'Pause',exact:true}).click();
    await expect(page.getByRole('dialog').getByRole('button',{name:'Resume',exact:true})).toBeVisible();
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
    await page.getByRole('button',{name:'Goals',exact:true}).click();
    await page.getByTestId('personal-watch-card').click();
    await page.getByRole('dialog').getByRole('button',{name:'View task',exact:true}).click();
    await expect(page.getByRole('dialog').getByText('Tracking',{exact:true})).toBeVisible();
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'Apps', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: '/tmp/roomtalk-personal-tracking-mobile.png', fullPage: true });
    await openMemorySettings(page);
    await page.getByRole('checkbox', { name: 'Show background updates', exact: true }).uncheck();

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Agent preferences and memory saved', { exact: true })).toBeVisible();
    await page.reload(); await openMemorySettings(page);
    await expect(page.getByRole('checkbox', { name: 'Show background updates', exact: true })).not.toBeChecked();
    await page.getByRole('button', { name: 'Goals', exact: true }).click();
    await page.getByTestId('personal-watch-card').click();
    await page.getByRole('dialog').getByRole('button',{name:'Permanently stop tracking',exact:true}).click();
    await expect(page.getByRole('dialog').getByText('Stopped',{exact:true})).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
    await page.reload();await page.getByRole('button',{name:'Goals',exact:true}).click();
    await expect(page.getByTestId('personal-watch-card')).toContainText('Stopped');
    expect((await readWatch()).lastExcerpt).toBe('Available for $90');

    text = 'Back in stock';
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    await title.fill('Stock availability');
    await tracking.getByRole('textbox', { name: 'Public page URL', exact: true }).fill(baseline.url);
    await tracking.getByRole('button', { name: 'Start tracking', exact: true }).click();
    const cards = page.getByTestId('personal-watch-card');
    await expect(cards).toHaveCount(2);
    await expect.poll(async () => (await readWatch()).lastExcerpt, { timeout: 30000 }).toBe('Back in stock');
    const restarted = await readWatch();
    expect(restarted.id).not.toBe(baseline.id);
    expect(restarted.roomId).not.toBe(baseline.roomId);
    await page.reload();
    await page.getByRole('button', { name: 'Goals', exact: true }).click();
    await cards.filter({ hasText: 'Stopped' }).click();
    await expect(tracking.getByText('Available for $90', { exact: true })).toBeVisible();
    await expect(tracking.getByRole('button', { name: 'Check now', exact: true })).toHaveCount(0);
    await tracking.getByRole('button', { name: 'Close', exact: true }).click();
    await cards.filter({ hasNotText: 'Stopped' }).click();
    await expect(tracking.getByText('Back in stock', { exact: true })).toBeVisible();
    await expect(tracking.getByRole('button', { name: 'Check now', exact: true })).toBeEnabled();
  } finally { const closed=new Promise<void>(resolve=>fixture.close(()=>resolve()));fixture.closeAllConnections();await closed; }
});

test('accepts an edited sourced suggestion exactly once and preserves dismissed decisions', async ({ page, context, request }, testInfo) => {
  test.setTimeout(90_000);
  const clientId = await seedClient(context, uniqueName('idea-owner'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-ideas-test-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 15000 });
  const token = (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!;
  await openPersonalAgent(page);
  const headers = accountHeaders(clientId, token);
  for (const title of ['Prepare my trip', 'Review my reading']) {
    const saved = await request.post(`${serverURL}/api/personal-agent/goals`, { headers,
      data: { title, prompt: `Create steps for ${title}`, schedule: 'manual', time: '09:00', timezone: 'UTC' } });
    expect(saved.status()).toBe(201);
  }
  await page.getByRole('button', { name: 'Ideas', exact: true }).click();
  await page.getByRole('button', { name: 'Find ideas', exact: true }).click();
  const card = page.getByTestId('personal-idea-card').filter({ hasText: 'Prepare my trip' });
  await expect(card).toBeVisible();
  await card.getByRole('button',{name:/^View idea:/}).click();
  await expect(card.getByText('Create steps for Prepare my trip', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await card.getByLabel('What should the agent do?', { exact: true }).fill('Prepare a concise itinerary for my trip.');
  const before = await request.get(`${serverURL}/api/personal-agent/ideas`, { headers });
  const original = (await before.json()).ideas.find((idea: any) => idea.source.title === 'Prepare my trip');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('personal-ideas-mobile.png'), fullPage: true });
  copyFileSync(testInfo.outputPath('personal-ideas-mobile.png'), '/tmp/roomtalk-personal-ideas-mobile.png');
  const [accepted]=await Promise.all([page.waitForResponse(response=>response.url().endsWith(`/ideas/${original.id}`) && response.request().method()==='PATCH'),card.getByRole('button',{name:'Start this',exact:true}).click()]);
  const roomId=(await accepted.json()).room.id;
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectCompletedTurn(request, clientId, token, roomId);
  const replay = await request.patch(`${serverURL}/api/personal-agent/ideas/${original.id}`, { headers,
    data: { action: 'accept', prompt: 'Retry must not create another task', expectedUpdatedAt: original.updatedAt } });
  expect(replay.status()).toBe(200); expect((await replay.json()).room.id).toBe(roomId);
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ideas', exact: true }).click();
  const reading=page.getByTestId('personal-idea-card').filter({hasText:'Review my reading'});
  await expect(reading).toBeVisible();await reading.getByRole('button',{name:/^View idea:/}).click();
  await reading.getByRole('button', { name: 'Dismiss', exact: true }).click();await expect(reading).toHaveCount(0);
  await page.reload();await page.getByRole('button', { name: 'Ideas', exact: true }).click();
  await expect(reading).toHaveCount(0);
  const final = await request.get(`${serverURL}/api/personal-agent/ideas?status=all`, { headers });
  const finalIdeas=(await final.json()).ideas;
  expect(finalIdeas.find((idea:any)=>idea.id===original.id).status).toBe('accepted');
  expect(finalIdeas.find((idea:any)=>idea.source.title==='Review my reading').status).toBe('dismissed');
  // Accepting an idea creates a separate goal, as OpenMuse does. Its plan may generate a new suggestion.
  const snapshot = await request.get(`${serverURL}/api/personal-agent`, { headers });
  const rooms = (await snapshot.json()).rooms;
  expect(rooms.filter((room: Room) => room.personalAgentThreadKind === 'task')).toHaveLength(1);
  expect(rooms.find((room: Room) => room.id === roomId).codeAgentMode).toBe('fullAccess');
});

test('creates a private Codex agent, persists memory, runs a task and goal, and denies another account', async ({ page, context, request, browser }, testInfo) => {
  test.setTimeout(120_000);
  const clientId = await seedClient(context, uniqueName('personal-owner'));
  console.log(`Personal agent UI fixture owner: ${clientId}`);
  await openRoomsPage(page);

  // Provision a real password account through RoomTalk's existing settings UI.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-agent-test-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 15000 });
  const token = await page.evaluate(() => localStorage.getItem('clientAuthToken'));
  expect(token).toBeTruthy();

  await openPersonalAgent(page);
  await openMemorySettings(page);
  await page.getByLabel('Agent name', { exact: true }).fill('Willow');
  await page.getByRole('radio',{name:'Lilac avatar',exact:true}).click();
  await page.getByRole('button',{name:'Concise',exact:true}).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Agent preferences and memory saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('personal-agent-view')).toBeVisible();
  await expect(page.getByTestId('personal-agent-view').getByRole('button',{name:/Open Willow activity/})).toBeVisible();
  await openMemorySettings(page);
  await expect(page.getByLabel('Agent name',{exact:true})).toHaveValue('Willow');
  await expect(page.getByRole('radio',{name:'Lilac avatar',exact:true})).toHaveAttribute('aria-checked','true');

  await page.getByLabel('Remember something about me',{exact:true}).fill('Please answer in Chinese.');
  await page.getByRole('button',{name:'Remember',exact:true}).click();
  await expect(page.getByTestId('personal-memory-entry')).toContainText('Please answer in Chinese.');
  await page.reload();await openMemorySettings(page);
  await page.getByTestId('personal-memory-entry').getByRole('button',{name:'Edit',exact:true}).click();
  await page.getByTestId('personal-memory-entry').getByLabel('Memory',{exact:true}).fill('Please answer in Chinese and keep it concise.');
  await page.getByTestId('personal-memory-entry').getByRole('button',{name:'Save correction',exact:true}).click();
  await expect(page.getByTestId('personal-memory-entry')).toContainText('keep it concise');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('personal-agent-desktop.png'), fullPage: true });
  copyFileSync(testInfo.outputPath('personal-agent-desktop.png'), '/tmp/roomtalk-personal-agent-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('bottom-nav')).toHaveCount(0);
  await expect(page.getByTestId('personal-agent-conversation')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('personal-agent-mobile.png'), fullPage: true });
  copyFileSync(testInfo.outputPath('personal-agent-mobile.png'), '/tmp/roomtalk-personal-agent-mobile.png');
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole('button', { name: 'Talk to your agent', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('message-editor')).toBeVisible();
  await page.screenshot({ path: '/tmp/roomtalk-personal-conversation-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/roomtalk-personal-conversation-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

  await expect(page.getByTestId('personal-agent-conversation')).toBeVisible();
  await expect(page.getByRole('button', { name: /Overview|Artifacts|Changes|Codex|Permission|Context|Cost/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Room Actions', exact: true })).toHaveCount(0);
  await openThreads(page);

  await createSideChat(page,'Plan my week');
  await expect(page.getByTestId('personal-agent-conversation').getByText('Plan my week', { exact: true })).toBeVisible();
  await page.getByTestId('message-editor').fill('Suggest a simple weekly plan.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByTestId('personal-agent-message').filter({ hasText: /fake runner received the task/ })).toBeVisible({ timeout: 20000 });
  const topicRoomId = await page.evaluate(() => JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
  await expectCompletedTurn(request, clientId, token!, topicRoomId);
  await page.screenshot({ path: '/tmp/roomtalk-personal-conversation-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '/tmp/roomtalk-personal-conversation-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  await openThreads(page);

  // Organizing a topic keeps the same room, transcript, shared memory and main chat.
  const topicCard = page.getByTestId('personal-agent-chat-card').filter({ hasText: 'Plan my week' });
  await openConversationActions(topicCard);
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await page.getByLabel('Conversation name', { exact: true }).fill('My weekly plan');
  await page.getByRole('dialog').getByRole('button', { name: 'Save name', exact: true }).click();
  const renamedCard = page.getByTestId('personal-agent-chat-card').filter({ hasText: 'My weekly plan' });
  await expect(renamedCard).toBeVisible();
  await openConversationActions(renamedCard);
  const menu = page.getByRole('menu', { name: 'Conversation actions: My weekly plan', exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.getByTestId('personal-agent-chat-card')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('personal-agent-conversation')).toBeVisible();
  await expect(page.getByTestId('personal-agent-chat-card')).toHaveCount(0);
  await openThreads(page);
  const archiveToggle=page.getByRole('button',{name:/^(Archived|Show active)$/});
  if(await archiveToggle.textContent()==='Archived')await archiveToggle.click();
  await expect(renamedCard).toBeVisible();
  await page.screenshot({ path: '/tmp/roomtalk-personal-chats-archive-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/roomtalk-personal-chats-archive-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  await renamedCard.getByRole('button').filter({ hasText: 'My weekly plan' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('personal-agent-message').filter({ hasText: /fake runner received the task/ })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('roomtalk_current_room')!).id)).toBe(topicRoomId);
  await openThreads(page);
  if(await page.getByRole('button',{name:'Archived',exact:true}).count())await page.getByRole('button',{name:'Archived',exact:true}).click();
  await openConversationActions(renamedCard);
  await page.getByRole('menuitem', { name: 'Restore', exact: true }).click();
  await expect(page.getByTestId('personal-agent-chat-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show active', exact: true }).click();
  await expect(renamedCard).toBeVisible();
  await page.reload();await openThreads(page);
  await expect(renamedCard).toBeVisible();

  await createSideChat(page,'Interrupt a task');
  await page.getByTestId('message-editor').fill('Help me plan a long project.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await page.getByTestId('message-editor').fill('Keep this draft while stopping.');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByTestId('message-editor')).toHaveText('Keep this draft while stopping.');
  await page.reload();
  await expect(page.getByTestId('message-editor')).toHaveText('Keep this draft while stopping.');
  await openThreads(page);await closeThreads(page);

  await page.getByRole('button', { name: 'Goals', exact: true }).click();
  await page.getByRole('button',{name:'Create Finances goal',exact:true}).click();
  const sheet=page.getByRole('dialog');
  await sheet.getByLabel('Your goal',{exact:true}).fill('Daily planning');
  await sheet.getByLabel('What does success look like?',{exact:true}).fill('Make a concise plan for today.');
  await sheet.getByLabel('Milestones (one per line)',{exact:true}).fill('Prepare a weekly plan');
  await sheet.getByRole('button',{name:'Create goal',exact:true}).click();
  const goalRow=page.getByRole('button',{name:'Open goal: Daily planning',exact:true});
  await expect(goalRow).toBeVisible();
  await expect(page.getByRole('checkbox',{name:'Prepare a weekly plan',exact:true})).toHaveCount(0);
  await goalRow.click();
  await sheet.getByRole('button',{name:'Pause',exact:true}).click();await expect(sheet.getByText('Paused',{exact:true})).toBeVisible();
  await sheet.getByRole('button',{name:'Resume',exact:true}).click();await expect(sheet.getByText('Active',{exact:true})).toBeVisible();
  const [runResponse]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/api/personal-agent/tasks') && response.request().method()==='POST'),
    sheet.getByRole('button',{name:'Plan next steps',exact:true}).click(),
  ]);
  expect(runResponse.ok()).toBe(true);const goalRun=await runResponse.json() as {room:Room};
  await expect(sheet.getByRole('banner').filter({hasText:'Plan: Daily planning'})).toBeVisible();
  await expectCompletedTurn(request,clientId,token!,goalRun.room.id);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();
  await page.reload();await page.getByRole('button',{name:'Goals',exact:true}).click();await goalRow.click();
  await expect(sheet.getByRole('button').filter({hasText:'Plan: Daily planning'})).toBeVisible();
  await sheet.getByRole('checkbox',{name:'Prepare a weekly plan',exact:true}).click();
  await expect(sheet.getByRole('checkbox',{name:'Prepare a weekly plan',exact:true})).toBeChecked();
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-openmuse-goal-detail-mobile.png',fullPage:true});
  await sheet.getByRole('button',{name:'Complete goal',exact:true}).click();
  await expect(sheet).toHaveCount(0);await expect(goalRow).not.toBeVisible();
  const completed=page.getByTestId('personal-completed-goals');
  await expect(completed).not.toHaveAttribute('open','');
  await completed.locator('summary').click();await goalRow.click();
  await expect(sheet.getByRole('paragraph').filter({hasText:/^Completed$/})).toBeVisible();
  await expect(sheet.getByRole('checkbox',{name:'Prepare a weekly plan',exact:true})).toBeChecked();
  await expect(sheet.getByRole('checkbox',{name:'Prepare a weekly plan',exact:true})).toBeDisabled();
  await expect(sheet.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
  await expect(sheet.getByRole('button',{name:'Plan next steps',exact:true})).toHaveCount(0);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Create Health goal',exact:true}).click();
  await sheet.getByLabel('Your goal',{exact:true}).fill('A short walk');
  await sheet.getByRole('button',{name:'Create goal',exact:true}).click();
  await expect(page.getByRole('button',{name:'Open goal: A short walk',exact:true})).toBeVisible();
  await page.screenshot({path:'/tmp/roomtalk-openmuse-goals-mobile.png',fullPage:true});
  await page.setViewportSize({width:1280,height:720});

  await openMemorySettings(page);
  await page.getByTestId('personal-memory-entry').getByRole('button', { name: 'Forget', exact: true }).click();
  await expect(page.getByTestId('personal-memory-entry')).toHaveCount(0);

  const agentResponse = await request.get(`${serverURL}/api/personal-agent`, { headers: { 'X-Client-Id': clientId, 'X-Client-Auth-Token': token! } });
  expect(agentResponse.ok()).toBeTruthy();
  const snapshot = await agentResponse.json();
  expect(snapshot.rooms).toHaveLength(4);
  expect(snapshot.rooms.some((room:Room)=>room.id===goalRun.room.id && room.personalAgentGoalId)).toBe(true);
  expect(snapshot.rooms.every((room: { personalAgentOwnerId: string; codeAgentBackend: string }) => room.personalAgentOwnerId === clientId && room.codeAgentBackend === 'codex-app-server' && (room as Room).codeAgentMode === 'fullAccess')).toBe(true);

  const otherContext = await browser.newContext();
  try {
    const otherId = await seedClient(otherContext, uniqueName('personal-other'));
    const otherPage = await otherContext.newPage();
    await openRoomsPage(otherPage);
    await otherPage.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await otherPage.getByLabel('User ID password', { exact: true }).first().fill('Personal-agent-other-2026');
    await otherPage.getByRole('button', { name: 'Set password', exact: true }).click();
    await expect(otherPage.getByText('User ID password saved.', { exact: true })).toBeVisible();
    const otherToken = await otherPage.evaluate(() => localStorage.getItem('clientAuthToken'));
    const deniedEdit = await request.patch(`${serverURL}/api/personal-agent/threads/${topicRoomId}`, {
      headers: accountHeaders(otherId, otherToken!), data: { name: 'Stolen topic', archived: true },
    });
    expect(deniedEdit.status()).toBe(404);
    const metadata = await request.get(`${serverURL}/api/clients/${otherId}/rooms/${snapshot.profile.mainRoomId}`, { headers: { 'X-Client-Id': otherId, 'X-Client-Auth-Token': otherToken! } });
    expect(metadata.status()).toBe(404);
    const denied = await request.get(`${serverURL}/api/rooms/${snapshot.profile.mainRoomId}/messages?clientId=${encodeURIComponent(otherId)}`, { headers: { 'X-Client-Id': otherId, 'X-Client-Auth-Token': otherToken! } });
    expect(denied.status()).toBe(403);
    await otherPage.goto(`/?room=${snapshot.profile.mainRoomId}`);
    await expect(otherPage.getByTestId('message-editor')).toHaveCount(0);
    await expect(otherPage.getByTestId('personal-agent-view')).toHaveCount(0);
    await expect(otherPage.getByTestId('chat-room-title')).toHaveCount(0);
    const privateRoom = snapshot.rooms.find((room: { id: string }) => room.id === snapshot.profile.mainRoomId);
    await otherPage.evaluate(room => {
      localStorage.setItem('roomtalk_current_room', JSON.stringify(room));
      localStorage.setItem('roomtalk_current_view', 'chat');
    }, privateRoom);
    await otherPage.goto('/');
    await expect.poll(() => otherPage.evaluate(() => localStorage.getItem('roomtalk_current_room'))).toBeNull();
    await expect(otherPage.getByTestId('chat-room-title')).toHaveCount(0);
    await expect(otherPage.getByTestId('message-editor')).toHaveCount(0);
  } finally { await otherContext.close(); }
});

const signInToPersonalAgent = async (page: Page) => {
  const clientId = await seedClient(page.context(),uniqueName('agent-mobile'));
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Memory-mobile-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);
  return accountHeaders(clientId,(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!);
};

test('keeps a second-page idea draft on wake and preserves it for copying after a remote decision', async ({page,request})=>{
  const headers=await signInToPersonalAgent(page);
  const base=serverURL+'/api/personal-agent';
  const title='Weekend trains';
  const goal=await request.post(base+'/goals',{headers,data:{
    title,prompt:'Check the Kyoto timetable.',schedule:'manual',time:'09:00',timezone:'UTC',
  }});
  expect(goal.status()).toBe(201);
  const snapshot=await (await request.get(base,{headers})).json();
  const [idea]=snapshot.ideas;
  expect(idea.source.title).toBe(title);

  // Seed old dismissed entries ahead of the real suggestion. Decisions and
  // foreground refreshes still go through the server.
  const requireServer=createRequire(new URL('../../server/package.json',import.meta.url));
  const {createPostgresPool}=requireServer('./dist/src/repositories/postgresPool.js');
  const pool=createPostgresPool(process.env.E2E_DATABASE_URL!,{debug(){},info(){},warn(){},error(){}});
  try{
    await pool.query(`INSERT INTO personal_agent_ideas
      (id,client_id,title,reason,prompt,source_kind,source_id,source_recorded_at,source,status,created_at)
      SELECT id||'-'||n,client_id,'Earlier idea',reason,prompt,source_kind,source_id||'-'||n,source_recorded_at,
        source,'dismissed',created_at + n * interval '1 millisecond'
      FROM personal_agent_ideas, generate_series(1,50) n WHERE id=$1 AND client_id=$2`,[idea.id,headers['X-Client-Id']]);
  } finally {await pool.end();}

  await page.setViewportSize({width:320,height:568});
  await page.reload();
  await page.getByRole('button',{name:'Ideas',exact:true}).click();
  const more=page.getByRole('button',{name:'Load more',exact:true});
  await expect(more).toHaveCount(0);
  await expect(page.getByText('No new ideas',{exact:true})).toHaveCount(0);
  const row=page.getByTestId('personal-idea-card');
  await row.getByRole('button',{name:/Weekend trains/}).press('Enter');
  expect((await row.innerText()).split(title)).toHaveLength(2);
  const edit=row.getByRole('button',{name:'Edit',exact:true});
  await edit.press('Enter');
  const editor=row.getByLabel('What should the agent do?',{exact:true});
  await expect(editor).toBeFocused();
  const draft='Saturday morning departures only.';
  await editor.fill(draft);
  const readTail=page.waitForResponse(r=>r.url().includes('/ideas?status=all&limit=50&offset=50'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  expect((await (await readTail).json()).ideas[0].id).toBe(idea.id);
  const find=page.getByRole('button',{name:'Find ideas',exact:true});
  await expect(find).toBeEnabled();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await expect(more).toHaveCount(0);

  const other=await request.patch(base+'/ideas/'+idea.id,{headers,data:{action:'dismiss',expectedUpdatedAt:idea.updatedAt}});
  expect(other.ok()).toBe(true);
  await find.click();
  const local=page.getByLabel('Your draft',{exact:true});
  await expect(local).toHaveValue(draft);
  await expect(local).not.toBeEditable();
  await expect(row).toHaveCount(0);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expect(local).toHaveCount(0);
});

test('keeps the loaded memory window in sync when another device deletes, edits, adds or merges notes', async ({page,request}) => {
  test.setTimeout(60000);
  const headers = await signInToPersonalAgent(page);
  const endpoint = `${serverURL}/api/personal-agent/memories`;
  const add = async (content:string) => {
    const response = await request.post(endpoint,{headers,data:{kind:'fact',title:content,content}});
    expect(response.status()).toBe(201);
    return (await response.json()).memory;
  };
  type Note = {id:string;content:string;updatedAt:string};
  const stored = async ():Promise<Note[]> =>
    (await (await request.get(endpoint,{headers,params:{limit:100}})).json()).memories;
  for(let i=1;i<=51;i++) await add('Journey '+i);
  await openMemorySettings(page);
  const library = page.getByTestId('personal-memory-library');
  const rows = library.getByTestId('personal-memory-entry');
  const more = library.getByRole('button',{name:'Load more',exact:true});
  const compare = async (limit=100) => {
    const expected = (await stored()).slice(0,limit).map(note=>note.content);
    await expect(rows.getByText(/^Journey [0-9]+$/)).toHaveText(expected);
  };
  await compare(50);
  const draft = library.getByLabel('Remember something about me',{exact:true});
  // A duplicate outside the loaded page must still be correctable in place.
  await page.setViewportSize({width:320,height:568});
  await expect(rows.getByText('Journey 1',{exact:true})).toHaveCount(0);
  await draft.fill('JOURNEY   1');
  await library.getByRole('button',{name:'Remember',exact:true}).click();
  const duplicate=library.getByText('Another memory has this title. Change the opening words.');
  await expect(duplicate).toBeInViewport({ratio:0.98});
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('JOURNEY   1');
  await draft.fill('Unsent note');
  await expect(duplicate).toHaveCount(0);
  const [latest,previous] = await stored();
  const removed = await request.delete(endpoint+'/'+latest.id,{headers,data:{expectedUpdatedAt:latest.updatedAt}});
  expect(removed.ok()).toBe(true);
  await compare();
  await expect(more).toHaveCount(0);
  await expect(draft).toBeFocused();
  const changed = await request.patch(endpoint+'/'+previous.id,{headers,data:{
    expectedUpdatedAt:previous.updatedAt,kind:'fact',title:'Journey 100',content:'Journey 100',
  }});
  expect(changed.ok()).toBe(true);
  await compare();
  await add('Journey 101');
  await add('Journey 102');
  await compare(50);
  await more.click();
  await compare();
  const notes=await stored();
  const merged=await request.post(endpoint+'/merge',{headers,data:{
    id:notes[0].id,kind:'fact',title:'Journey 103',content:'Journey 103',
    entries:[notes[0],notes.at(-1)!].map(({id,updatedAt})=>({id,updatedAt})),
  }});
  expect(merged.ok()).toBe(true);
  await compare();
  await expect(more).toHaveCount(0);
  await expect(draft).toHaveValue('Unsent note');
  const search=library.getByLabel('Search memories',{exact:true});
  // The shared memory search matches any whitespace-separated term.
  await search.fill('103');
  await expect(rows).toHaveCount(1);
  await add('Journey 1030');
  await expect(rows.getByText(/^Journey [0-9]+$/)).toHaveText(['Journey 1030','Journey 103']);
  await expect(search).toHaveValue('103');
  await expect(search).toBeFocused();
  const newest=rows.first();
  const edit=newest.getByRole('button',{name:'Edit',exact:true});
  await edit.press('Enter');
  await newest.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
  await expect(edit).toBeFocused();
  await edit.press('Enter');
  await newest.getByLabel('Memory',{exact:true}).fill('Journey 999');
  await newest.getByRole('button',{name:'Save correction',exact:true}).press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Journey 103');
  await expect(search).toBeFocused();
  await expect(draft).toHaveValue('Unsent note');
});

test('corrects a duplicate memory title without replacing the original or losing the draft', async ({page,request})=>{
  const headers=await signInToPersonalAgent(page);
  const endpoint=serverURL+'/api/personal-agent/memories';
  for(const title of ['Station Codes','Weekend plan']){
    const res=await request.post(endpoint,{headers,data:{kind:'fact',title,content:title}});
    expect(res.status()).toBe(201);
  }
  await page.setViewportSize({width:320,height:568});
  await openMemorySettings(page);
  const entry=page.getByTestId('personal-memory-entry').first();
  await expect(entry).toContainText('Weekend plan');
  await entry.getByRole('button',{name:'Edit',exact:true}).press('Enter');
  const title=entry.getByLabel('Title',{exact:true});
  const body=entry.getByLabel('Memory',{exact:true});
  const submit=entry.getByRole('button',{name:'Save correction',exact:true});
  const text='STATION   codes\nTake the train to Kyoto.';
  await body.fill(text);
  await submit.press('Enter');
  await expect(entry.getByText('Another memory has this title. Change the first line or enter a title.')).toBeVisible();
  await expect(body).toBeFocused();
  await expect(body).toHaveValue(text);
  await title.fill('station codes');
  await submit.press('Enter');
  await expect(entry.getByText('Another memory has this title. Choose a different title.')).toBeVisible();
  await expect(title).toBeFocused();
  await expect(body).toHaveValue(text);
  await title.fill('Kyoto trains');
  await submit.press('Enter');
  await expect(entry.getByRole('button',{name:'Edit',exact:true})).toBeFocused();
  const saved=await (await request.get(endpoint,{headers})).json();
  expect(saved.memories).toMatchObject([{title:'Kyoto trains',content:text},{title:'Station Codes',content:'Station Codes'}]);
});

test('repairs an outdated memory title and keeps an unsaved profile when another device changes it', async ({page,request}) => {
  const headers = await signInToPersonalAgent(page);
  const endpoint = `${serverURL}/api/personal-agent`;
  const response=await request.post(endpoint+'/memories',{headers,data:{kind:'fact',title:'I live in Shanghai',content:'I live in Hangzhou'}});
  expect(response.status()).toBe(201);
  await page.setViewportSize({width:390,height:844});
  await openMemorySettings(page);
  const row=page.getByTestId('personal-memory-entry');
  await row.getByRole('button',{name:'Edit',exact:true}).press('Enter');
  const title=row.getByLabel('Title',{exact:true});
  await expect(title).toHaveValue('I live in Shanghai');
  await expect(title).toBeFocused();
  await title.clear();
  await row.getByRole('button',{name:'Save correction',exact:true}).press('Enter');
  await expect(row).not.toContainText('Shanghai');
  await expect(row).toContainText('Hangzhou');
  await expect(row.getByRole('button',{name:'Edit',exact:true})).toBeFocused();
  const saved=await (await request.get(endpoint+'/memories',{headers})).json();
  expect(saved.memories).toMatchObject([{title:'I live in Hangzhou',content:'I live in Hangzhou'}]);
  const about=page.getByLabel('About you',{exact:true});
  await about.fill('My draft');
  const {profile}=await (await request.get(endpoint,{headers})).json();
  const remote=await request.put(endpoint+'/profile',{headers,data:{memory:'Other device',expectedUpdatedAt:profile.updatedAt}});
  expect(remote.ok()).toBe(true);
  await expect(page.getByText('Other device',{exact:true})).toBeVisible();
  await expect(about).toHaveValue('My draft');
  await expect(page.getByRole('button',{name:'Save',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
  const summary=page.getByTestId('personal-agent-profile-summary');
  await expect(summary).toContainText('Other device');
  const editProfile=summary.getByRole('button',{name:'Edit',exact:true});
  await expect(editProfile).toBeFocused();
  await editProfile.press('Enter');
  await expect(page.getByLabel('Agent name',{exact:true})).toBeFocused();
  await page.getByRole('button',{name:'Save',exact:true}).press('Enter');
  await expect(editProfile).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('corrects an auto-titled memory, searches it, and clears saved profile context on mobile', async ({page,request}) => {
  const headers=await signInToPersonalAgent(page);
  await page.setViewportSize({width:390,height:844});
  await openMemorySettings(page);
  const summary = page.getByTestId('personal-agent-profile-summary');
  const about = page.getByLabel('About you',{exact:true});
  const instructions = page.getByLabel('How to work with you',{exact:true});
  const save = page.getByRole('button',{name:'Save',exact:true});
  await about.fill('I travel by train.');
  await instructions.fill('List direct trains first.');
  await save.click();
  await expect(summary).toContainText('I travel by train.');
  await expect(summary).toContainText('List direct trains first.');
  const library = page.getByTestId('personal-memory-library');
  const entry = library.getByTestId('personal-memory-entry');
  const note='我住在上海\n  出行优先坐火车\n\n尽量早上出发';
  const draft=library.getByRole('textbox',{name:'Remember something about me',exact:true});
  await draft.fill(note);
  await expect(draft).toHaveValue(note);
  await page.route('**/api/personal-agent/memories', route => route.fulfill({status:503,json:{error:'Note unavailable'}}),{times:1});
  await library.getByRole('button',{name:'Remember',exact:true}).click();
  await expect(library.getByRole('alert')).toHaveText('Note unavailable');
  await expect(draft).toHaveValue(note);
  await library.getByRole('button',{name:'Remember',exact:true}).click();
  await expect(entry).toContainText('我住在上海');
  await expect(page.getByText('Note unavailable')).toHaveCount(0);
  await entry.getByRole('button',{name:'Edit',exact:true}).click();
  const corrected=note.replace('上海','杭州');
  const body=entry.getByRole('textbox',{name:'Memory',exact:true});
  await expect(body).toHaveValue(note);
  await expect(entry.getByRole('textbox',{name:'Title',exact:true})).toHaveValue('');
  await body.fill(corrected);
  await entry.getByRole('button',{name:'Save correction',exact:true}).click();
  await expect(entry).toContainText('我住在杭州');
  const search = library.getByLabel('Search memories',{exact:true});
  await search.fill('上海');
  await expect(library.getByText('No matching memories.',{exact:true})).toBeVisible();
  const memories = async (query: string) => (await request.get(`${serverURL}/api/personal-agent/memories`,{headers, params:{query}})).json();
  expect((await memories('上海')).total).toEqual(0);
  expect((await memories('杭州')).memories).toMatchObject([{title:'我住在杭州',content:corrected}]);
  await library.getByRole('button',{name:'Clear search'}).press('Enter');
  await expect(entry).toContainText('我住在杭州');
  await expect(search).toBeFocused();
  await summary.getByRole('button',{name:'Edit',exact:true}).click();
  await about.clear();
  await instructions.clear();
  await save.click();
  await expect(summary).toBeVisible();
  await page.reload();
  await openMemorySettings(page);
  await expect(about).toHaveValue('');
  await expect(instructions).toHaveValue('');
  await expect(entry).toContainText('我住在杭州');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('inspects and corrects source memory inline, preserves conflicting drafts, and forgets it',async({page,context,request})=>{
  const clientId=await seedClient(context,uniqueName('memory-source-owner'));
  await openRoomsPage(page);await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Memory-source-test-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();await openPersonalAgent(page);
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;const headers=accountHeaders(clientId,token);
  const original=(await (await request.post(`${serverURL}/api/personal-agent/memories`,{headers,data:{kind:'fact',title:'Preference',content:'Morning meetings work best.'}})).json()).memory;
  await openMemorySettings(page);const row=page.getByTestId('personal-memory-entry');
  await expect(row).toContainText(original.content);
  await row.getByRole('button',{name:'Edit',exact:true}).click();await row.getByLabel('Memory',{exact:true}).fill('Afternoons now work best.');
  const corrected=await request.patch(`${serverURL}/api/personal-agent/memories/${original.id}`,{headers,data:{...original,content:'Evenings confirmed.',expectedUpdatedAt:original.updatedAt}});expect(corrected.ok()).toBe(true);
  await row.getByRole('button',{name:'Save correction',exact:true}).click();
  await expect(row.getByRole('alert')).toBeVisible();await expect(row.getByLabel('Memory',{exact:true})).toHaveValue('Afternoons now work best.');
  await openMemorySettings(page);await expect(row).toContainText('Evenings confirmed.');
  await row.getByRole('button',{name:'Edit',exact:true}).click();await row.getByLabel('Memory',{exact:true}).fill('Late afternoons confirmed.');
  await row.getByRole('button',{name:'Save correction',exact:true}).click();await expect(row).toContainText('Late afternoons confirmed.');
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-openmuse-memory-inline-mobile.png',fullPage:true});
  await row.getByRole('button',{name:'Forget',exact:true}).click();await expect(row).toHaveCount(0);
});

test('replays private plan, document and interactive web cards and downloads persisted files', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const clientId = await seedClient(context, uniqueName('result-owner'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-result-test-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 15000 });
  const token = (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!;
  const headers = accountHeaders(clientId, token);
  await openPersonalAgent(page);
  await createSideChat(page,'Reusable results');
  await expect(page.getByTestId('personal-agent-conversation').getByText('Reusable results', { exact: true })).toBeVisible();
  const roomId = await page.evaluate(() => JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
  await page.getByTestId('message-editor').fill('Create reusable results.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  let turnId = '';
  await expect.poll(async () => {
    const response = await request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${clientId}`, { headers });
    const messages = await response.json() as Message[];
    turnId = messages.find(message => message.turnId)?.turnId || '';
    return Boolean(turnId);
  }).toBe(true);
  // Exercise the real broker while the deterministic test executor owns this turn.
  const claims = { v: 1, jti: randomUUID(), roomId, clientId, turnId, mode: 'fullAccess', exp: Math.floor(Date.now() / 1000) + 60 };
  const payload = Buffer.from(JSON.stringify(claims, Object.keys(claims).sort())).toString('base64url');
  const authorization = `Bearer ${payload}.${createHmac('sha256', 'e2e-personal-result-context-secret').update(payload).digest('base64url')}`;
  const plan = '# Confirmed week plan\n\n- [ ] Monday: finish the confirmed draft.\n- [ ] Tuesday: review the result.\n';
  const web = '<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui;padding:24px}button{padding:12px}</style></head><body><h1>Saved week page</h1><button id="next">Complete one step</button><p id="count">0 completed</p><script>let count=0;document.getElementById("next").onclick=()=>document.getElementById("count").textContent=(++count)+" completed";</script></body></html>';
  const stream = 'BT /F1 18 Tf 20 80 Td (Confirmed report) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const records = [];
  for (const item of [ { kind: 'plan', title: 'Confirmed week plan', filename: 'week.md', body: plan },
    { kind: 'document', title: 'Confirmed report', filename: 'report.pdf', body: pdf },
    { kind: 'web', title: 'Saved week page', filename: 'week.html', body: web } ]) {
    const saved = await request.patch(`${serverURL}/api/code-agent/room-context/personal-results`, { headers: { authorization }, data: {
      kind: item.kind, title: item.title, summary: 'A saved result from this conversation.', filename: item.filename, content: Buffer.from(item.body).toString('base64'),
    } });
    expect(saved.status()).toBe(200);
    const payload = await saved.json(); records.push({ ...item, result: payload.result });
    expect(payload.result.objectKey).toBeUndefined();
  }
  await expectCompletedTurn(request, clientId, token, roomId);
  await expect(page.getByTestId('personal-result-card')).toHaveCount(3);
  await page.reload();
  await expect(page.getByTestId('personal-result-card')).toHaveCount(3);
  const planCard = page.getByTestId('personal-result-card').filter({ hasText: 'Confirmed week plan' });
  await page.route(`**/api/personal-agent/results/${records[0].result.id}/content?*`, route =>
    route.fulfill({ status: 503, json: { error: 'Plan temporarily unavailable' } }), { times: 1 });
  await planCard.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(planCard.getByRole('alert')).toContainText('Plan temporarily unavailable');
  await planCard.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(page.getByRole('dialog').getByText('Monday: finish the confirmed draft.', { exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  const pdfCard = page.getByTestId('personal-result-card').filter({ hasText: 'Confirmed report' });
  const downloadWait = page.waitForEvent('download');
  await pdfCard.getByRole('button', { name: 'Download', exact: true }).click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe('report.pdf');
  expect(readFileSync((await download.path())!, 'utf8')).toBe(pdf);
  await pdfCard.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('dialog').locator('iframe[title="Confirmed report"]')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.getByTestId('personal-result-card').filter({ hasText: 'Saved week page' }).getByRole('button', { name: 'Open', exact: true }).click();
  const frame = page.frameLocator('iframe[title="Saved week page"]');
  await expect(frame.getByRole('heading', { name: 'Saved week page' })).toBeVisible();
  await frame.getByRole('button', { name: 'Complete one step' }).click();
  await expect(frame.getByText('1 completed', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole('dialog')).toHaveCSS('opacity', '1');
  await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/roomtalk-personal-result-web-mobile.png', fullPage: true });
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.screenshot({ path: '/tmp/roomtalk-personal-result-cards-mobile.png', fullPage: true });
  const lateSave = await request.patch(`${serverURL}/api/code-agent/room-context/personal-results`, { headers: { authorization }, data: {
    kind: 'plan', title: 'Too late', filename: 'late.md', content: Buffer.from(plan).toString('base64'),
  } });
  expect(lateSave.status()).toBe(403);
  expect((await request.get(`${serverURL}/api/personal-agent/results/${records[0].result.id}/content?clientId=${clientId}`)).status()).toBe(401);
  await expect(page.getByRole('button', { name: /Overview|Artifacts|Changes|Codex|Permission|Context|Cost/ })).toHaveCount(0);
});

test('shares a real browser with user takeover, sourced replay and restored login state', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const { createServer } = await import('node:http');
  const {PDFDocument}=createRequire(path.resolve('../server/package.json'))('pdf-lib');
  const pdf=await PDFDocument.create(),sheet=pdf.addPage();pdf.getForm().createTextField('Full name').addToPage(sheet,{x:40,y:550,width:300,height:30});const originalPdf=Buffer.from(await pdf.save());
  let clicks = 0, loginName = '', signedInVisits = 0;
  const fixture = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if(url.pathname==='/form.pdf'){res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename=browser-form.pdf'});res.end(originalPdf);return;}
    if (url.pathname === '/clicked') { clicks++; res.end('ok'); return; }
    if (url.pathname === '/login') { loginName = url.searchParams.get('name') || ''; res.writeHead(302, { 'Set-Cookie': 'session=confirmed; HttpOnly; Path=/', Location: '/' }); res.end(); return; }
    const signedIn = req.headers.cookie?.includes('session=confirmed');
    if (signedIn) signedInVisits++;
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>${url.pathname === '/other' ? 'Second page' : 'Confirmed browser page'}</title><style>body{margin:0;font:20px sans-serif}h1{position:absolute;left:40px;top:20px}#counter{position:absolute;left:40px;top:100px;width:160px;height:50px}input{position:absolute;left:40px;top:180px;width:220px;height:40px}p{position:absolute;left:40px;top:250px}</style><h1>Actual shared browser</h1><button id="counter" onclick="this.textContent=Number(this.textContent)+1;fetch('/clicked')">0</button><form action="/login"><input name="name" aria-label="Name"><button style="display:none">Submit</button></form><p>${signedIn ? 'Signed in' : 'Signed out'}</p><a id="pdf" style="position:absolute;left:40px;top:320px" href="/form.pdf">Download PDF form</a>`);
  });
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const address = fixture.address(); if (!address || typeof address === 'string') throw new Error('Browser fixture did not listen');
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    const clientId = await seedClient(context, uniqueName('browser-owner'));
    await openRoomsPage(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-browser-test-2026');
    await page.getByRole('button', { name: 'Set password', exact: true }).click();
    await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
    await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await openPersonalAgent(page);
    const token = await page.evaluate(() => localStorage.getItem('clientAuthToken')!);
    const headers = accountHeaders(clientId, token);
    await createSideChat(page,'Shared browsing');
    await expect(page.getByTestId('personal-agent-conversation').getByText('Shared browsing', { exact: true })).toBeVisible();
    const roomId = await page.evaluate(() => JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
    // Start Chromium through the same user control path before the short fake
    // model turn. Cold browser startup must not race its fixed event script.
    await page.getByRole('button',{name:'Agent computer',exact:true}).click();
    await page.getByRole('dialog').getByLabel('Website address',{exact:true}).fill(url);
    await page.getByRole('button',{name:'Open a browser session',exact:true}).click();
    await expect(page.getByRole('dialog').getByTestId('personal-browser-screen').locator('img')).toBeVisible({ timeout: 20000 });
    await page.getByRole('dialog').getByRole('button', { name: 'Return to chat', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const created=(await (await request.get(`${serverURL}/api/personal-agent/browsers`,{headers})).json()).sessions;
    expect(created).toHaveLength(1);
    const browserRoomId=created[0].roomId,sessionId=created[0].id;
    expect(browserRoomId).not.toBe(roomId);
    expect(created[0].previewUrl).toBeTruthy();
    expect((await request.get(`${serverURL}${created[0].previewUrl}`,{headers})).status()).toBe(200);
    let previousTurnId = '';
    async function browserAgentAction(action: Record<string, unknown>) {
      let turnId = '';
      await page.getByTestId('message-editor').fill(`Browser operation ${action.action}`);
      await page.getByTestId('personal-agent-conversation').getByRole('button', { name: 'Send message', exact: true }).click();
      await expect.poll(async () => {
        const messages = await (await request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${clientId}`, { headers })).json() as Message[];
        turnId = messages.filter(message => message.turnId).at(-1)?.turnId || '';
        return Boolean(turnId) && turnId !== previousTurnId;
      }).toBe(true);
      const claims = { v: 1, jti: randomUUID(), roomId, clientId, turnId, mode: 'fullAccess', exp: Math.floor(Date.now() / 1000) + 60 };
      const payload = Buffer.from(JSON.stringify(claims, Object.keys(claims).sort())).toString('base64url');
      const authorization = `Bearer ${payload}.${createHmac('sha256', 'e2e-personal-result-context-secret').update(payload).digest('base64url')}`;
      const response = await request.patch(`${serverURL}/api/code-agent/room-context/personal-browser`, { headers: { authorization }, data: {...action,sessionId} });
      expect(response.ok(), await response.text()).toBe(true);
      previousTurnId = turnId;
      const observed = await response.json();
      expect(observed.session.encryptedState).toBeUndefined(); expect(observed.storageState).toBeUndefined();
      await expectCompletedTurn(request, clientId, token, roomId);
      return observed;
    }
    const observed = await browserAgentAction({ action: 'open', url });
    expect(observed.text).toContain('Actual shared browser');
    expect(observed.observation.url).toBe(url);
    expect(observed.observation.sessionId).toBe(sessionId);
    expect(observed.observation.browserRoomId).toBe(browserRoomId);
    expect(observed.observation.roomId).toBe(roomId);
    const taskDetail=await (await request.get(`${serverURL}/api/personal-agent/tasks/${roomId}`,{headers})).json();
    expect(taskDetail.browsers[0].id).toBe(sessionId);
    const visit = page.getByTestId('personal-browser-visit').first();
    await expect(visit.getByText(url, { exact: true })).toBeVisible();
    await page.reload(); await expect(visit.getByText(url, { exact: true })).toBeVisible();
    await visit.getByRole('button', { name: 'Take control', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const image = dialog.getByTestId('personal-browser-screen').locator('img');
    await expect(image).toBeVisible({ timeout: 20000 });
    expect((await request.post(`${serverURL}/api/personal-agent/browser/${browserRoomId}/take-control`, { headers, data: {} })).status()).toBe(409);
    const clickAt = async (x: number, y: number) => {
      const rect = await image.boundingBox(); if (!rect) throw new Error('Actual browser screenshot missing');
      await page.mouse.click(rect.x + x * rect.width / 1280, rect.y + y * rect.height / 800);
    };
    await clickAt(120, 125); await expect.poll(() => clicks).toBe(1);
    await expect(dialog.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled();
    await clickAt(150, 200);
    await expect(dialog.getByLabel('Text for the selected field')).toBeEnabled();
    await dialog.getByLabel('Text for the selected field').fill('confirmed-user');
    await dialog.getByRole('button', { name: 'Insert text', exact: true }).click();
    await expect(dialog.getByLabel('Text for the selected field')).toHaveValue('');
    await dialog.getByRole('button', { name: 'Enter', exact: true }).click();
    await expect.poll(() => loginName).toBe('confirmed-user'); await expect.poll(() => signedInVisits).toBeGreaterThan(0);
    await expect(dialog.getByLabel('Page address')).toBeEnabled();
    await dialog.getByLabel('Page address').fill(`${url}other`);
    await dialog.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(dialog.getByText('Second page', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Zoom out', exact: true })).toBeVisible();
    expect(await dialog.getByTestId('personal-browser-screen').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    await clickAt(100, 125);
    await expect.poll(() => clicks).toBe(2);
    await page.screenshot({ path: '/tmp/roomtalk-personal-browser-control-mobile.png', fullPage: true });
    await dialog.getByRole('button', { name: 'Return to chat', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(visit.getByText(url, { exact: true })).toBeVisible();
    await browserAgentAction({ action: 'close' });
    const beforeReopen = signedInVisits;
    await visit.getByRole('button',{name:'Take control',exact:true}).click();
    await expect(image).toBeVisible({ timeout: 20000 });
    await expect(dialog.getByText('Second page', { exact: true })).toBeVisible();
    await expect.poll(() => signedInVisits).toBeGreaterThan(beforeReopen);
    await dialog.getByRole('button', { name: 'Return to chat', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await browserAgentAction({action:'click',selector:'#pdf'});
    await visit.getByRole('button',{name:'Take control',exact:true}).click();
    await expect(dialog.getByText('browser-form.pdf',{exact:true})).toBeVisible();
    await dialog.getByRole('button',{name:'Import PDF to files',exact:true}).click();
    await expect(dialog.getByRole('button',{name:'PDF saved in Files',exact:true})).toBeDisabled();
    await dialog.getByRole('button',{name:'Return to chat',exact:true}).click();
    await openFiles(page);await page.getByTestId('personal-file-card').filter({hasText:'browser-form.pdf'}).click();
    await dialog.getByLabel('Full name',{exact:true}).fill('Browser PDF User');
    await dialog.getByRole('button',{name:'Save filled copy',exact:true}).click();
    await expect(dialog).toContainText('browser-form — filled.pdf');
    const downloadPromise=page.waitForEvent('download');await dialog.getByRole('button',{name:'Open / download',exact:true}).click();
    const file=await downloadPromise,filled=await PDFDocument.load(readFileSync((await file.path())!));
    expect(filled.getForm().getTextField('Full name').getText()).toBe('Browser PDF User');
    expect((await request.get(`${serverURL}/api/personal-agent/browser-observations/${observed.observation.id}/image?clientId=${clientId}`)).status()).toBe(401);
    expect((await request.get(`${serverURL}/api/personal-agent/browser-observations/${observed.observation.id}/image`, { headers })).status()).toBe(200);
  } finally { const closing=new Promise<void>(resolve=>fixture.close(()=>resolve()));fixture.closeAllConnections();await closing; }
});


test('imports a real fillable PDF and downloads a distinct saved copy on mobile', async ({ page, context, request }) => {
  const requireServer = createRequire(path.resolve('../server/package.json'));
  const { PDFDocument } = requireServer('pdf-lib');
  const document = await PDFDocument.create();
  const sheet = document.addPage([500, 700]);
  const form = document.getForm();
  form.createTextField('Full name').addToPage(sheet, { x: 40, y: 550, width: 300, height: 30 });
  form.createCheckBox('Confirmed').addToPage(sheet, { x: 40, y: 500, width: 20, height: 20 });
  const original = Buffer.from(await document.save());
  const clientId = await seedClient(context, uniqueName('pdf-owner'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-files-test-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  const token = (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!;
  const headers = accountHeaders(clientId, token);
  await openPersonalAgent(page);
  await page.setViewportSize({ width: 390, height: 844 });
  // Hold the empty snapshot until both the original and its filled copy are visible.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const empty = await request.get(`${serverURL}/api/personal-agent/files?limit=50&offset=0`, { headers });
  expect((await empty.json()).total).toBe(0);
  await page.route('**/api/personal-agent/files?limit=50&offset=0', async route => {
    await gate;
    await route.fulfill({ response: empty });
  }, { times: 1 });
  await openFiles(page);
  const status = page.getByTestId('personal-files-view').getByRole('status');
  await expect(status).toBeVisible();
  await page.getByLabel('Import PDF', { exact: true }).setInputFiles({ name: 'real-form.pdf', mimeType: 'application/pdf', buffer: original });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Full name', { exact: true })).toBeVisible();
  await dialog.getByLabel('Full name', { exact: true }).fill('Actual PDF User');
  await dialog.getByRole('checkbox', { name: 'Confirmed', exact: true }).check();
  await dialog.getByRole('button', { name: 'Save filled copy', exact: true }).click();
  await expect(dialog).toContainText('real-form — filled.pdf');
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Open / download', exact: true }).click();
  const download = await downloadPromise;
  const savedPath = await download.path();
  const filled = await PDFDocument.load(readFileSync(savedPath!));
  expect(filled.getForm().getTextField('Full name').getText()).toBe('Actual PDF User');
  expect(filled.getForm().getCheckBox('Confirmed').isChecked()).toBe(true);
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  const names = page.getByTestId('personal-file-card').locator('h3');
  await expect(names).toHaveText(['real-form — filled.pdf', 'real-form.pdf']);
  release();
  await expect(status).toHaveCount(0);
  await expect(names).toHaveText(['real-form — filled.pdf', 'real-form.pdf']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/roomtalk-personal-files-mobile.png', fullPage: true, animations: 'disabled' });
  await page.reload();
  // A specific document selected on the computer should open just once.
  await page.getByRole('button', { name: 'Agent computer', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Files', exact: true }).click();
  await dialog.getByRole('button', { name: /real-form\.pdf/ }).click();
  await expect(dialog.getByLabel('Full name', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  // The local tools stay under the pointer while connected apps load.
  let finishStatus!: () => void;
  const statusGate = new Promise<void>(resolve => { finishStatus = resolve; });
  await page.route('**/api/personal-agent/google', async route => {
    await statusGate;
    await route.fulfill({ json: { configured: true, connected: false } });
  }, { times: 1 });
  await page.getByRole('button', { name: 'Back to Apps', exact: true }).click();
  const reopened: string[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/personal-agent/files' && url.searchParams.has('id')) reopened.push(url.search);
  });
  const filesButton = page.getByRole('button', { name: 'Files', exact: true });
  await filesButton.hover();
  await page.mouse.down();
  finishStatus();
  await expect(page.getByRole('button', { name: 'Gmail Connect', exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId('personal-file-card')).toHaveCount(2);
  expect(reopened).toEqual([]);
  await expect(dialog).toHaveCount(0);
  const list = await (await request.get(`${serverURL}/api/personal-agent/files`, { headers })).json();
  const source = list.files.find((file: { parentId?: string }) => !file.parentId);
  const originalRead = await request.get(`${serverURL}/api/personal-agent/files/${source.id}/content`, { headers });
  expect(await originalRead.body()).toEqual(original);
  const forbidden = await request.get(`${serverURL}/api/personal-agent/files/${source.id}/content`, { headers: accountHeaders('other-owner',token) });
  expect(forbidden.status()).toBe(401);
});

test('automatically titles a new side chat and preserves a manual rename across reload', async ({page,context,request}) => {
  test.setTimeout(90000);
  await page.setViewportSize({width:390,height:844});
  const clientId=await seedClient(context,uniqueName('automatic-title-owner'));
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Automatic-title-ui-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();
  await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  await openPersonalAgent(page);await openThreads(page);
  await page.getByRole('button',{name:'New side chat',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByTestId('message-editor').fill('我想计划12月去滑雪 给我几个方案');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.getByTestId('personal-agent-conversation').getByText('十二月滑雪计划',{exact:true})).toBeVisible({timeout:20000});
  await openThreads(page);
  const row=page.getByTestId('personal-agent-chat-card').filter({hasText:'十二月滑雪计划'});
  await openConversationActions(row);
  await page.getByRole('menuitem',{name:'Rename',exact:true}).click();
  await page.getByLabel('Conversation name',{exact:true}).fill('我的雪季');
  await page.getByRole('button',{name:'Save name',exact:true}).click();
  await expect(page.getByTestId('personal-agent-chat-card').filter({hasText:'我的雪季'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-chat-titles-menu-mobile.png',fullPage:true});
  await closeThreads(page);await page.reload();await openThreads(page);
  await expect(page.getByTestId('personal-agent-chat-card').filter({hasText:'我的雪季'})).toBeVisible();
  const token=await page.evaluate(()=>localStorage.getItem('clientAuthToken')!);
  const snapshot=await (await request.get(`${serverURL}/api/personal-agent?clientId=${clientId}`,{headers:accountHeaders(clientId,token)})).json();
  const room=snapshot.rooms.find((item:Room)=>item.name==='我的雪季');
  expect(room.personalAgentAutoTitle).toBe(false);
});

test('shows a side chat title once while work is starting on mobile',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  await seedClient(context,uniqueName('side-chat-title-owner'));
  let runningRoomId:string | undefined;
  await page.route('**/api/personal-agent?*',async route=>{
    const response=await route.fetch();
    const snapshot=await response.json();
    if(runningRoomId)snapshot.rooms=snapshot.rooms.map((room:Record<string,unknown>)=>room.id===runningRoomId?{...room,personalAgentTaskStatus:'running',personalAgentTaskPlan:undefined}:room);
    await route.fulfill({response,json:snapshot});
  });
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Side-chat-title-ui-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);
  await createSideChat(page,'Side chat');
  runningRoomId=await page.evaluate(()=>JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
  await page.getByRole('button',{name:'Activity',exact:true}).click();
  const status=page.locator('header').getByRole('button',{name:'Task details · Side chat',exact:true});
  await expect(status.getByText('Working on it…',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Chat',exact:true}).click();
  await status.press('Enter');
  const details=page.getByRole('dialog',{name:'Side chat',exact:true});
  await expect(details).toBeVisible();
  await details.getByRole('button',{name:'Close',exact:true}).first().click();
  await expect(status).toBeFocused();
  await expect(page.getByText('Side chat',{exact:true})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'Task details',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-side-chat-title-fixed-mobile.png',fullPage:true});
  const editor=page.getByTestId('message-editor');
  for(const height of [844,420]){
    await page.setViewportSize({width:390,height});
    await editor.click();
    await expect(editor).toBeFocused();
    const layout=await editor.evaluate(element=>{
      const style=getComputedStyle(element);
      const composer=element.parentElement!.getBoundingClientRect();
      const menu=document.querySelector('nav[aria-label="Personal agent sections"] > div')!.getBoundingClientRect();
      return {shadow:style.boxShadow,outline:style.outlineStyle,border:style.borderWidth,gap:menu.top-composer.bottom,composerBottom:composer.bottom,menuBottom:menu.bottom,height:innerHeight};
    });
    expect(layout.shadow).toBe('none');
    expect(layout.outline).toBe('none');
    expect(layout.border).toBe('0px');
    expect(layout.gap).toBeGreaterThanOrEqual(0);
    expect(layout.gap).toBeLessThanOrEqual(12);
    expect(layout.composerBottom).toBeLessThanOrEqual(height);
    expect(layout.menuBottom).toBeLessThanOrEqual(height);
    await page.screenshot({path:`/tmp/roomtalk-composer-${height}-fixed-mobile.png`,fullPage:true});
  }
  // A refresh triggered by the last focus can still be in route.fetch().
  await page.unrouteAll({behavior:'wait'});
});

test('rechecks the agent computer without leaving Apps when Codex is slow or unavailable',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const headers=await signInToPersonalAgent(page);
  const clientId=headers['X-Client-Id'];
  let release!:()=>void;
  const first=new Promise<void>(resolve=>{release=resolve;});
  let checks=0;
  await page.route('**/api/codex/connection',async route=>{
    if(++checks===1){
      await first;
      await route.fulfill({status:503,json:{error:'Status unavailable'}});
    } else {
      await route.fulfill({json:{clientId,status:'connected',provider:'codex',authVersion:1,locked:false}});
    }
  });
  await page.goto('/?personal=1&tab=activity');
  const agent=page.getByTestId('personal-agent-view');
  const computer=agent.getByRole('button',{name:/^Agent computer/});
  try {
    await agent.getByRole('button',{name:'Apps',exact:true}).click();
    await expect(computer).toBeDisabled();
    await expect(computer).toContainText('Codex');
    expect(checks).toBe(1);
  } finally {
    release();
  }
  await expect(agent.getByText('OpenBot',{exact:true})).toBeVisible();
  await expect(agent.getByText('Disabled',{exact:true})).toBeVisible();
  await expect(agent.getByRole('button',{name:/OpenBot/})).toHaveCount(0);
  await expect(computer).toContainText('Retry');
  await computer.press('Enter');
  await expect(computer).toHaveAccessibleName('Agent computer');
  await expect(computer).toBeFocused();
  expect(checks).toBe(2);
  await computer.press('Enter');
  await expect(page.getByRole('dialog').getByRole('heading',{name:'Agent computer'})).toBeVisible();
});

test('keeps one app entry, searches all tools and opens connected apps directly on mobile',async({page,context})=>{
  test.setTimeout(90000);
  await page.setViewportSize({width:390,height:844});
  await seedClient(context,uniqueName('apps-ui-owner'));
  let connected=false;
  await page.route('**/api/personal-agent/google',route=>route.fulfill({json:{configured:true,connected,connectionId:connected?'current':undefined,account:connected?'owner@example.com':undefined,canSend:false,canEditCalendar:false}}));
  await page.route('**/api/personal-agent/mail',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',mail:[]}}));
  await page.route('**/api/personal-agent/calendars',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',calendars:[]}}));
  await page.route('**/api/personal-agent/calendar/events?**',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',events:[]}}));
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Apps-navigation-ui-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);
  const conversation=page.getByTestId('personal-agent-conversation');
  const examples=conversation.getByText('Chat examples',{exact:true});
  await expect(examples).toBeVisible();
  const example=conversation.getByText('Summarize copilotkit.ai',{exact:true});
  await expect(example).toBeHidden();
  await examples.focus();
  await page.keyboard.press('Enter');
  await expect(example).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(example).toBeHidden();
  await conversation.getByRole('button',{name:'Personality & memory',exact:true}).click();
  await expect(page.getByTestId('personal-memory-library')).toBeVisible();
  const apps=async()=>{await page.getByRole('button',{name:'Apps',exact:true}).click();};
  await apps();
  await expect(page.getByRole('button',{name:/^Agent computer/})).toHaveCount(1);
  await expect(page.getByRole('button',{name:/^Google Calendar/})).toHaveCount(1);
  await expect(page.getByRole('button',{name:/^Mail /})).toHaveCount(0);
  await page.getByRole('button',{name:'Gmail Connect',exact:true}).click();
  await expect(page.getByRole('dialog').getByRole('button',{name:'Connect Google',exact:true})).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const search=page.getByPlaceholder('Search apps',{exact:true});
  await search.fill('  Files  ');
  await expect(page.getByRole('button',{name:'Files',exact:true})).toHaveCount(1);
  await expect(page.getByText('No matching apps.',{exact:true})).toHaveCount(0);
  await search.fill('no-such-app');
  await expect(page.getByText('No matching apps.',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Tools',exact:true})).toHaveCount(0);
  await search.press('ControlOrMeta+A');
  await search.press('Backspace');
  await expect(search).toHaveValue('');
  connected=true;
  await page.getByRole('button',{name:'Files',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Files',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Back to Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await expect(page.getByRole('button',{name:'Compose',exact:true})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await apps();
  await page.getByRole('button',{name:'Manage connection: Gmail',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('owner@example.com',{exact:true})).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button',{name:'Disconnect Google',exact:true})).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Google Calendar',exact:true}).click();
  await expect(page.getByRole('button',{name:'New event',exact:true})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await apps();
  await page.getByRole('button',{name:/^Personality & memory/}).click();
  await expect(page.getByTestId('personal-memory-library')).toBeVisible();
  for(const tab of ['Activity','Ideas','Goals','Apps']){
    await page.getByRole('button',{name:tab,exact:true}).click();
    await expect(page.getByRole('heading',{name:tab,exact:true}).first()).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await expect(page.getByRole('button',{name:'Apps',exact:true})).toBeInViewport();
  }
  await page.screenshot({path:'/tmp/roomtalk-apps-fixed-mobile.png',fullPage:true});
});

test('disconnects only the displayed Google grant and keeps revocation warnings inside the dialog', async ({page}) => {
  test.setTimeout(60000);
  await page.setViewportSize({width:320, height:568});
  let grant: string | undefined = 'first';
  const attempts: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/personal-agent/google', route => route.fulfill({json:{
    configured:true, connected:!!grant, account:grant ? 'same@example.com' : undefined,
    connectionId:grant, canSend:grant === 'second', canEditCalendar:grant === 'second',
  }}));
  await page.route('**/api/personal-agent/google/disconnect', async route => {
    attempts.push(route.request().postDataJSON().expectedConnectionId);
    if (attempts.length === 1) {
      await hold;
      grant = 'second';
      return route.fulfill({status:409, json:{error:'Changed'}});
    }
    grant = undefined;
    return route.fulfill({status:502, json:{error:'Unconfirmed', code:'google_revocation_unconfirmed'}});
  });
  await signInToPersonalAgent(page);
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Manage connection: Gmail',exact:true}).click();
  const dialog = page.getByRole('dialog');
  const disconnect = dialog.getByRole('button',{name:'Disconnect Google',exact:true});
  const enable = dialog.getByRole('button',{name:'Enable sending & editing',exact:true});
  await expect(enable).toBeVisible();
  try {
    await disconnect.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(() => attempts).toEqual(['first']);
    await expect(disconnect).toBeDisabled();
  } finally { release(); }
  await expect(dialog.getByRole('alert')).toContainText(/connection changed/i);
  await expect(dialog.getByText('same@example.com',{exact:true})).toBeVisible();
  await expect(enable).toHaveCount(0);
  await expect(disconnect).toBeEnabled();
  expect(attempts).toEqual(['first']);
  await disconnect.click();
  await expect(dialog.getByRole('alert')).toContainText(/revocation/i);
  await expect(dialog.getByRole('button',{name:'Connect Google',exact:true})).toBeVisible();
  await expect(disconnect).toHaveCount(0);
  await expect(dialog.getByText('same@example.com')).toHaveCount(0);
  expect(attempts).toEqual(['first','second']);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Gmail Connect',exact:true})).toBeFocused();
});

test('ports OpenMuse mail/thread/review UI with Google response fixtures and persists real drafts', async ({page,context,request})=>{
  test.setTimeout(90000);
  const clientId = await seedClient(context,uniqueName('google-ui-owner'));
  const message = {id:'message-1',threadId:'thread-1',from:'sender@example.com',sender:'Sender',to:['owner@example.com'],subject:'Complete conversation',body:'The first actual fixture message.',date:'2026-10-06T10:00:00Z',unread:true,label:'Inbox',attachments:[]};
  await page.route('**/api/personal-agent/google',route=>route.fulfill({json:{configured:true,connected:true,connectionId:'current',account:'owner@example.com',canSend:true,canEditCalendar:true}}));
  await page.route('**/api/personal-agent/mail',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',mail:[message]}}));
  await page.route('**/api/personal-agent/mail/threads/thread-1?expectedConnectionId=current',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',mail:[message,{...message,id:'message-2',sender:'You',from:'owner@example.com',body:'A second message outside the inbox.',date:'2026-10-06T11:00:00Z'}]}}));
  let proposed:Record<string,unknown> | undefined;
  const attachment = {id:randomUUID(),name:'Journey.pdf',fields:[],pageCount:1,byteSize:40,source:'upload',createdAt:new Date().toISOString()};
  let firstReview = true;
  await page.route('**/api/personal-agent/files?*', route => {
    const id=new URL(route.request().url()).searchParams.get('id');
    if (id && id!==attachment.id) return route.fulfill({json:{files:[],total:0}});
    if (id && firstReview) {
      firstReview=false;
      return route.fulfill({status:503,json:{error:'Temporary attachment outage'}});
    }
    return route.fulfill({json:{files:[attachment],total:1}});
  });
  const action = {id:randomUUID(),kind:'email.send',title:'Reviewed reply',connectionId:'current',account:'owner@example.com',status:'awaiting_review',updatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+600000).toISOString(),data:{}};
  await page.route('**/api/personal-agent/actions',async route=>{
    if(route.request().method() === 'GET')return route.fulfill({json:{actions:[]}});
    proposed = route.request().postDataJSON();
    return route.fulfill({json:{action:{...action,data:proposed!.data}},status:201});
  });
  await page.route(`**/api/personal-agent/actions/${action.id}/decide`,async route=>{
    const decision=route.request().postDataJSON();
    expect(decision.decision).toBe('deny');
    return route.fulfill({json:{action:{...action,data:proposed!.data,status:'denied'}}});
  });
  await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Personal-google-ui-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button').filter({hasText:'Complete conversation'}).click();
  await expect(page.getByText('A second message outside the inbox.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Write a reply',exact:true}).click();
  await page.getByLabel('Message',{exact:true}).fill('A privately saved reply.');
  await page.getByRole('checkbox',{name:attachment.name,exact:true}).check();
  await page.getByRole('button',{name:'Save draft',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button',{name:'Drafts',exact:true}).click();
  await page.getByRole('button').filter({hasText:'Re: Complete conversation'}).click();
  await expect(page.getByLabel('Message',{exact:true})).toHaveValue('A privately saved reply.');
  // Typing commas must retain raw editor text until save, including multiple recipients.
  await page.getByLabel('To',{exact:true}).fill('first@example.com, second@example.com');
  await page.getByRole('button',{name:'Review email',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('Review details',{exact:true})).toBeVisible();
  expect(proposed!.expectedConnectionId).toBe('current');
  expect((proposed!.data as {to:string[]}).to).toEqual(['first@example.com','second@example.com']);
  expect((proposed!.data as {threadId:string}).threadId).toBe('thread-1');
  expect((proposed!.data as {attachmentIds:string[]}).attachmentIds).toEqual([attachment.id]);
  const send = page.getByRole('button',{name:'Send email',exact:true});
  await expect(send).toBeDisabled();
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText(attachment.name);
  await expect(send).toBeEnabled();
  await page.getByRole('button',{name:'Decline',exact:true}).click();
  await expect(page.getByText('Declined; no changes made',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Close',exact:true}).last().click();
  const token = (await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  const durable = await request.get(`${serverURL}/api/personal-agent/drafts`,{headers:accountHeaders(clientId,token)});
  const drafts = (await durable.json()).drafts;
  expect(drafts).toHaveLength(1);expect(drafts[0].body).toBe('A privately saved reply.');expect(drafts[0].threadId).toBe('thread-1');
  await page.reload();await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByRole('button',{name:'Drafts',exact:true}).click();await expect(page.getByRole('button').filter({hasText:'Re: Complete conversation'})).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-openmuse-mail-mobile.png',fullPage:true});
});

test('preserves a reply draft and blocks the old editor after switching Google accounts', async ({page,request})=>{
  await page.setViewportSize({width:320,height:568});
  const headers=await signInToPersonalAgent(page);
  const root='/api/personal-agent';
  const original={account:'editor.one@example.org',connectionId:'editor-1'};
  let connection=original;
  const mail={id:'shared-id',threadId:'same-thread',from:'sender@example.org',sender:'Riley',to:[original.account],
    subject:'Lunch plans',body:'Meet at noon?',date:'2026-12-28T11:00:00Z',unread:true,label:'Inbox',attachments:[]};
  const posts:string[]=[];
  await page.route('**'+root+'/google',route=>route.fulfill({json:{...connection,configured:true,connected:true,canSend:true}}));
  await page.route('**'+root+'/mail',route=>route.fulfill({json:{...connection,mail:[mail]}}));
  await page.route('**'+root+'/mail/threads/same-thread?expectedConnectionId=editor-1',route=>route.fulfill({json:{...connection,mail:[mail]}}));
  await page.route('**'+root+'/actions',route=>{
    if(route.request().method()==='GET')return route.continue();
    posts.push(route.request().postData()!);
    return route.fulfill({status:409,json:{error:'Connection changed'}});
  });
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByRole('button').filter({hasText:mail.subject}).click();
  await page.getByRole('button',{name:'Write a reply',exact:true}).click();
  const dialog=page.getByRole('dialog');
  const review=dialog.getByRole('button',{name:'Review email',exact:true});
  const body=dialog.getByLabel('Message',{exact:true});
  await expect(review).toBeEnabled();
  await expect(dialog).toContainText(original.account);
  await dialog.getByLabel('Cc',{exact:true}).fill('colleague@example.org');
  await body.fill('Meet by the station');
  connection={account:'editor.two@example.org',connectionId:'editor-2'};
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(review).toBeDisabled();
  await expect(dialog).toContainText(original.account);
  await expect(body).toHaveValue('Meet by the station');
  await dialog.getByRole('button',{name:'Save draft',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  const result=await request.get(serverURL+root+'/drafts',{headers});
  expect((await result.json()).drafts).toEqual([expect.objectContaining({replyConnectionId:'editor-1',
    replyToMessageId:mail.id,threadId:mail.threadId,cc:['colleague@example.org'],body:'Meet by the station'})]);
  await page.reload();
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByRole('button',{name:'Drafts',exact:true}).click();
  await page.getByRole('button').filter({hasText:'Re: '+mail.subject}).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(review).toBeDisabled();
  await expect(body).toHaveValue('Meet by the station');
  expect(posts).toHaveLength(0);
});

test('reopens the inbox after a stale thread read without using the replacement grant', async ({page})=>{
  await page.setViewportSize({width:320,height:568});
  await signInToPersonalAgent(page);
  const root='**/api/personal-agent',account='same@example.org';
  let connectionId='first';
  const mail={id:'shared',threadId:'thread',from:'sender@example.org',sender:'Riley',to:[account],
    subject:'Lunch plans',body:'Original text',date:'2026-12-28T11:00:00Z',unread:true,label:'Inbox',attachments:[]};
  await page.route(root+'/google',route=>route.fulfill({json:{account,connectionId,configured:true,connected:true}}));
  await page.route(root+'/mail',route=>route.fulfill({json:{account,connectionId,mail:[connectionId==='first'?mail:{...mail,subject:'Updated inbox'}]}}));
  const attempts:string[]=[];
  await page.route(root+'/mail/threads/thread**',route=>{
    attempts.push(new URL(route.request().url()).searchParams.get('expectedConnectionId') ?? '');
    return route.fulfill({status:409,json:{error:'stale thread'}});
  });
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  const row=page.getByRole('button').filter({hasText:mail.subject});
  await expect(row).toBeVisible();
  connectionId='second';
  await row.click();
  const dialog=page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toHaveText(/Google connection changed/);
  await expect(dialog.getByRole('button',{name:'Write a reply',exact:true})).toBeDisabled();
  await expect(dialog.getByText(mail.body)).toHaveCount(0);
  expect(attempts).toEqual(['first']);
  await page.keyboard.press('Escape');
  await expect(page.getByText('Updated inbox',{exact:true})).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('opens the exact mail attachment outside the first 50 files and returns to the thread',async({page,request})=>{
  await page.setViewportSize({width:320,height:640});
  const headers=await signInToPersonalAgent(page);
  const {PDFDocument}=createRequire(new URL('../../server/package.json',import.meta.url))('pdf-lib') as typeof import('pdf-lib');
  const pdf=await PDFDocument.create();
  pdf.addPage().drawText('Original attachment');
  const bytes=Buffer.from(await pdf.save());
  const uploaded=await request.post(`${serverURL}/api/personal-agent/files?name=Trip%20receipt.pdf`,{
    headers:{...headers,'content-type':'application/pdf'},data:bytes,
  });
  expect(uploaded.status()).toBe(201);
  const {file}=await uploaded.json();
  const root='**/api/personal-agent',connection={account:'owner@example.org',connectionId:'source'};
  const reference='message:attachment:Trip%20receipt.pdf';
  const mail={id:'message',threadId:'thread',from:'sender@example.org',sender:'Riley',to:[connection.account],
    subject:'Trip receipts',body:'The original receipt.',date:'2026-12-28T11:00:00Z',unread:false,label:'Inbox',attachments:[reference]};
  await page.route(root+'/google',route=>route.fulfill({json:{...connection,configured:true,connected:true}}));
  await page.route(root+'/mail',route=>route.fulfill({json:{...connection,mail:[mail]}}));
  await page.route(root+'/mail/threads/thread?expectedConnectionId=source',route=>route.fulfill({json:{...connection,mail:[mail]}}));
  const otherFiles=Array.from({length:50},()=>({...file,id:randomUUID()}));
  await page.route(root+'/files?*',route=>route.fulfill({json:{files:otherFiles,total:51}}));
  const imports:unknown[]=[],reads:string[]=[];
  await page.route(root+'/mail/attachments',route=>{
    imports.push(route.request().postDataJSON());
    if (imports.length===1) return route.fulfill({status:503,json:{error:'Attachment temporarily unavailable'}});
    if (imports.length>2) return route.fulfill({status:409,json:{error:'Stale connection'}});
    return route.fulfill({status:201,json:{file}});
  });
  page.on('request',req=>{
    const path=new URL(req.url()).pathname;
    if (path.startsWith('/api/personal-agent/files/') && path.endsWith('/content')) reads.push(path);
  });
  await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByRole('button').filter({hasText:mail.subject}).click();
  const attachment=page.getByRole('button',{name:file.name,exact:true});
  await expect(attachment).toBeVisible();
  await expectTouchHeight(attachment);
  await attachment.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Attachment temporarily unavailable');
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await expect(page.getByTitle(file.name)).toBeVisible();
  expect(reads).toEqual([`/api/personal-agent/files/${file.id}/content`]);
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Open / download',exact:true}).click();
  expect(readFileSync((await (await download).path())!)).toEqual(bytes);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog',{name:mail.subject}).getByText(mail.body,{exact:true})).toBeVisible();
  await attachment.click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(/Google connection changed/);
  expect(imports).toEqual(Array(3).fill({clientId:headers['X-Client-Id'],reference,expectedConnectionId:'source'}));
  expect(reads).toHaveLength(1);
});

test('resumes a persisted PDF input request and replays a real computed finance result',async({page,context,request})=>{
  test.setTimeout(120000);
  const {createRequire} = await import('node:module');
  const {PDFDocument} = createRequire(new URL('../../server/package.json',import.meta.url))('pdf-lib') as typeof import('pdf-lib');
  const document = await PDFDocument.create(),sheet=document.addPage(),form=document.getForm();
  form.createTextField('Full name').addToPage(sheet,{x:40,y:400,width:200,height:30});
  form.createCheckBox('Confirmed').addToPage(sheet,{x:40,y:350,width:20,height:20});
  const bytes=Buffer.from(await document.save());
  const clientId=await seedClient(context,uniqueName('task-input-owner'));
  await openRoomsPage(page);await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Task-input-ui-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;const headers=accountHeaders(clientId,token);
  await openPersonalAgent(page);
  const imported=await request.post(`${serverURL}/api/personal-agent/files?name=verified-form.pdf`,{headers:{...headers,'content-type':'application/pdf'},data:bytes});
  expect(imported.status()).toBe(201);const file=(await imported.json()).file;
  const created=await request.post(`${serverURL}/api/personal-agent/threads`,{headers,data:{name:'Confirmed inputs and spending'}});
  const room=(await created.json()).room;
  await page.reload();await openThreads(page);await page.getByTestId('personal-agent-chat-card').filter({hasText:room.name}).getByRole('button').first().click();
  await page.getByTestId('message-editor').fill('Prepare my form and spending summary.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  let turnId='';
  await expect.poll(async()=>{
    const messages=await (await request.get(`${serverURL}/api/rooms/${room.id}/messages?clientId=${clientId}`,{headers})).json() as Message[];
    turnId=messages.find(message=>message.turnId)?.turnId || '';return Boolean(turnId);
  }).toBe(true);
  const claims={v:1,jti:randomUUID(),roomId:room.id,clientId,turnId,mode:'fullAccess',exp:Math.floor(Date.now()/1000)+60};
  const payload=Buffer.from(JSON.stringify(claims,Object.keys(claims).sort())).toString('base64url');
  const authorization=`Bearer ${payload}.${createHmac('sha256','e2e-personal-result-context-secret').update(payload).digest('base64url')}`;
  const needed=await request.patch(`${serverURL}/api/code-agent/room-context/personal-task`,{headers:{authorization},data:{question:'What name should be used on the form?',fileId:file.id,fields:['Full name','Confirmed']}});
  expect(needed.status()).toBe(200);const requested=(await needed.json()).request;
  const csv='date,description,amount,category\n2026-10-01,Salary,-2000,Income\n2026-10-02,Groceries,100,Food\n2026-10-03,Coffee,5,Food\n';
  const saved=await request.patch(`${serverURL}/api/code-agent/room-context/personal-results`,{headers:{authorization},data:{kind:'finance',title:'Imported spending',summary:'Three actual imported rows.',filename:'spending.csv',content:Buffer.from(csv).toString('base64')}});
  expect(saved.status()).toBe(200);const result=(await saved.json()).result;
  expect(result.data.spending).toBe(105);expect(result.data.income).toBe(2000);
  await expectCompletedTurn(request,clientId,token,room.id);
  await page.reload();await expect(page.getByTestId('personal-agent-conversation')).toBeVisible();
  await page.getByRole('button',{name:'Task details',exact:true}).click();
  await expect(page.getByRole('heading',{name:'What name should be used on the form?',exact:true})).toBeVisible();
  await page.getByLabel('Full name',{exact:true}).fill('Confirmed PDF User');
  // Leave Confirmed unchecked: false is a valid explicit checkbox answer.
  await page.getByRole('button',{name:'Continue task',exact:true}).click();
  await expect(page.getByRole('heading',{name:'What name should be used on the form?',exact:true})).toHaveCount(0);
  const detail=await (await request.get(`${serverURL}/api/personal-agent/tasks/${room.id}`,{headers})).json();
  const answer=detail.requests.find((item:{id:string})=>item.id===requested.id).answer;
  expect(answer.fields).toEqual({'Full name':'Confirmed PDF User',Confirmed:false});
  await expect.poll(async()=>((await (await request.get(`${serverURL}/api/personal-agent/tasks/${room.id}`,{headers})).json()).turns.length)).toBe(2);
  const fileCard=page.getByTestId('personal-file-thread-card');
  await expect(fileCard).toContainText('verified-form.pdf');
  expect((await fileCard.innerText()).match(/verified-form/g)).toHaveLength(1);
  await expect(fileCard).toContainText('Unchecked');
  const opened=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/personal-agent/files' && new URL(req.url()).searchParams.get('id')===file.id);
  await fileCard.press('Enter');
  await opened;
  await expect(page.getByTitle('verified-form.pdf')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTitle('verified-form.pdf')).toHaveCount(0);
  const financeCard=page.getByRole('dialog').last().getByTestId('personal-result-card').filter({has:page.getByTestId('personal-finance-result')});
  const download=page.waitForEvent('download');
  await financeCard.getByRole('button',{name:'Download',exact:true}).click();
  const original=await download;
  expect(original.suggestedFilename()).toBe('spending.csv');
  expect(readFileSync((await original.path())!,'utf8')).toBe(csv);
  const summary=financeCard.getByRole('button',{name:'Income and spending',exact:true});
  await expect(summary).toHaveAttribute('aria-expanded','false');
  await expect(summary).toContainText('3 transactions');
  await expect(summary).toContainText('No currency conversion');
  await expect(summary).toContainText('1,895.00');
  await summary.press('Enter');
  await expect(summary).toHaveAttribute('aria-expanded','true');
  await expect(page.getByText('Where your money went',{exact:true})).toBeVisible();
  await expect(financeCard).toContainText('105.00');
  const transactions=financeCard.getByRole('button',{name:'View transactions',exact:true});
  await transactions.click();
  await expect(financeCard).toContainText('-2,000.00');
  await financeCard.getByRole('button',{name:'Hide transactions',exact:true}).click();
  await expect(transactions).toHaveAttribute('aria-expanded','false');
  await page.getByLabel('Turn this into a savings goal',{exact:true}).fill('Actual spending review');
  await page.getByRole('button',{name:'Create savings goal',exact:true}).click();
  await expect(page.getByText('Your savings goal is saved in Goals.',{exact:true})).toBeVisible();
  const goals=(await (await request.get(`${serverURL}/api/personal-agent`,{headers})).json()).goals;
  expect(goals.find((goal:{title:string})=>goal.title==='Actual spending review').schedule).toBe('manual');
});

test('ports calendar zone-aware editing and read-only choices with explicit Google response fixtures',async({page,context})=>{
  test.setTimeout(90000);
  await seedClient(context,uniqueName('calendar-ui-owner'));
  const event={id:'event-1',calendarId:'primary',title:'Calendar zone meeting',start:'2026-10-06T13:00:00-04:00',end:'2026-10-06T14:00:00-04:00',allDay:false,timeZone:'America/New_York',location:'Studio',description:'Confirmed fixture event',attendees:[]};
  let source={connectionId:'current',account:'owner@example.com'};
  await page.route('**/api/personal-agent/google',route=>route.fulfill({json:{configured:true,connected:true,...source,canSend:true,canEditCalendar:true}}));
  await page.route('**/api/personal-agent/calendars',route=>route.fulfill({json:{...source,calendars:[{id:'primary',name:'Work calendar',timeZone:'America/New_York',accessRole:'writer'},{id:'readonly',name:'Shared read only',timeZone:'UTC',accessRole:'reader'}]}}));
  await page.route('**/api/personal-agent/calendar/events?**',route=>route.fulfill({json:{...source,events:[event,{...event,id:'overlap',title:'Confirmed neighbor',start:'2026-10-06T14:00:00-04:00',end:'2026-10-06T15:00:00-04:00'}]}}));
  let proposal:Record<string,unknown> | undefined;
  const reviewId=randomUUID();
  const decisions:string[]=[];
  let proposals=0;
  await page.route('**/api/personal-agent/actions',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{actions:[]}});
    proposals++;
    proposal=route.request().postDataJSON();
    return route.fulfill({status:201,json:{action:{id:reviewId,kind:proposal!.kind,title:'Updated meeting',data:proposal!.data,target:event,status:'awaiting_review',...source,updatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+600000).toISOString()}}});
  });
  await page.route(`**/api/personal-agent/actions/${reviewId}/decide`,route=>{
    decisions.push(route.request().postDataJSON().decision);
    // Reconnect the same address while returning to edit the original proposal.
    source={...source,connectionId:'reconnected'};
    return route.fulfill({json:{action:{id:reviewId,status:'denied'}}});
  });
  await openRoomsPage(page);await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Calendar-ui-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);await page.getByRole('button',{name:'Apps',exact:true}).click();
  await page.getByRole('button',{name:'Google Calendar',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'New event',exact:true})).toBeEnabled();
  await page.getByRole('button').filter({hasText:'Calendar zone meeting'}).click();
  await expect(page.getByLabel('Start time',{exact:true})).toHaveValue('13:00');
  await expect(page.getByLabel('Time zone',{exact:true})).toHaveValue('America/New_York');
  await page.getByLabel('End time',{exact:true}).fill('14:30');await expect(page.getByText('This time overlaps',{exact:true})).toBeVisible();await expect(page.getByRole('dialog').getByText(/Confirmed neighbor/)).toBeVisible();await page.getByLabel('End time',{exact:true}).fill('14:00');await expect(page.getByText('This time overlaps',{exact:true})).toHaveCount(0);
  await page.getByLabel('Title',{exact:true}).fill('Updated meeting');
  await page.getByRole('button',{name:'Review event',exact:true}).click();
  await expect(page.getByText('Review details',{exact:true})).toBeVisible();
  expect(proposal!.expectedConnectionId).toBe('current');
  expect(proposal!.kind).toBe('calendar.update');
  expect((proposal!.data as {start:string}).start).toBe('2026-10-06T17:00:00.000Z');
  expect((proposal!.data as {eventId:string}).eventId).toBe('event-1');
  await expect(page.getByText('Current event',{exact:true})).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'Edit',exact:true}).click();
  const editor=page.getByRole('dialog');
  await expect(editor.getByRole('alert')).toHaveText(/Google connection changed/);
  await expect(editor.getByLabel('Title',{exact:true})).toHaveValue('Updated meeting');
  await expect(editor).toContainText('owner@example.com');
  await expect(editor.getByRole('button',{name:'Delete',exact:true})).toBeDisabled();
  await expect(editor.getByRole('button',{name:'Review event',exact:true})).toBeDisabled();
  for (const [width,height] of [[320,568],[390,844],[1280,800]]) {
    await page.setViewportSize({width,height});
    expect(await editor.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(editor.getByRole('alert')).toBeInViewport();
  }
  expect(decisions).toEqual(['deny']);
  expect(proposals).toBe(1);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await page.getByRole('button',{name:/Shared read only/}).click();
  await expect(page.getByRole('button',{name:'New event',exact:true})).toBeDisabled();
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-openmuse-calendar-mobile.png',fullPage:true,animations:'disabled'});
  // Even when the address is unchanged, the selected calendar belongs to the displayed grant.
  const eventRead=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/personal-agent/calendar/events');
  await page.route('**/api/personal-agent/calendar/events?**',route=>route.fulfill({status:409,json:{error:'stale calendar'}}),{times:1});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  expect(new URL((await eventRead).url()).searchParams.get('expectedConnectionId')).toBe('reconnected');
  await expect(page.getByRole('alert')).toHaveText(/Google connection changed/);
  await expect(page.getByText(event.title,{exact:true})).toHaveCount(0);
  // Reproduce the disabled Calendar API error observed in production.
  const apiError='Google API (403): Google Calendar API is disabled. Enable it by visiting https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview then retry.';
  await page.route('**/api/personal-agent/calendar/events?**',route=>route.fulfill({status:403,json:{error:apiError}}));
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText(apiError);
  await expect(page.getByText('No events in this time range.',{exact:true})).toHaveCount(0);
  expect(await page.getByRole('alert').evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-calendar-error-fixed-mobile.png',fullPage:true,animations:'disabled'});
});


test('uses the personal computer source tabs and preserves unsent work on mobile',async({page,context,request})=>{
  const clientId=await seedClient(context,uniqueName('computer-owner'));
  await page.setViewportSize({width:390,height:844});await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Computer-source-ui-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await openPersonalAgent(page);const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  expect((await request.get(`${serverURL}/api/personal-agent/computer?operation=status`,{headers:accountHeaders(clientId,token)})).ok()).toBe(true);
  expect((await request.get(`${serverURL}/api/personal-agent/computer?operation=status`)).status()).toBe(401);
  await page.getByRole('button',{name:'Agent computer',exact:true}).click();
  const sheet=page.getByRole('dialog');await expect(sheet.getByRole('heading',{name:'Agent computer',exact:true})).toBeVisible();
  await expect(sheet.getByRole('tab',{name:'Browser',exact:true})).toHaveAttribute('aria-selected','true');
  await sheet.getByRole('tab',{name:'Terminal',exact:true}).click();
  await expect(sheet.getByText('Set up the computer to get started',{exact:true})).toBeVisible();
  await expect(sheet.getByRole('button',{name:'Start computer',exact:true})).toHaveCount(0);
  await expect(sheet.getByRole('tab',{name:'Desktop',exact:true})).toHaveCount(0);
  await sheet.getByRole('tab',{name:'Files',exact:true}).click();
  await expect(sheet.getByRole('heading',{name:'Documents',exact:true})).toBeVisible();
  await sheet.getByRole('tab',{name:'Browser',exact:true}).click();
  await sheet.getByLabel('Website address',{exact:true}).fill('https://example.org/unfinished');
  await expect(sheet.getByRole('button',{name:'Open a browser session',exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/roomtalk-openmuse-computer-unconfigured-mobile.png',fullPage:true});
  await sheet.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Agent computer',exact:true}).click();
  await expect(sheet.getByLabel('Website address',{exact:true})).toHaveValue('https://example.org/unfinished');
  await sheet.getByRole('button',{name:'Close',exact:true}).click();
  await openThreads(page);await sheet.getByRole('button',{name:'Agent computer',exact:true}).click();
  await expect(sheet.getByRole('tab',{name:'Browser',exact:true})).toBeVisible();
});


test('names terminal and file fields once and keeps failed saves visible on mobile',async({page})=>{
  await page.setViewportSize({width:320,height:568});
  const writes:string[]=[];
  await page.route(url=>url.pathname==='/api/personal-agent/computer',route=>{
    const request=route.request();
    if(request.method()!=='GET'){
      writes.push(request.postDataJSON().operation);
      return route.fulfill({status:503,json:{error:'Computer unavailable'}});
    }
    const operation=new URL(request.url()).searchParams.get('operation');
    if(operation==='list')return route.fulfill({json:{path:'/workspace',entries:[{name:'plan.txt',path:'/workspace/plan.txt',type:'file',size:6}]}});
    if(operation==='read')return route.fulfill({json:{path:'/workspace/plan.txt',text:'Plan A'}});
    return route.fulfill({json:{enabled:true,status:'running',provider:'docker',network:'disabled',workspacePath:'/workspace',commands:[]}});
  });
  await signInToPersonalAgent(page);
  await page.getByRole('button',{name:'Agent computer',exact:true}).click();
  const sheet=page.getByRole('dialog');
  const field=(name:string)=>sheet.getByRole('textbox',{name,exact:true});
  await sheet.getByRole('tab',{name:'Terminal',exact:true}).click();
  await expect(field('Working directory')).toHaveValue('/workspace');
  await expect(field('Working directory')).toHaveAttribute('aria-labelledby',/^\S+$/);
  await field('Command').fill('Synthetic draft');
  await sheet.getByRole('button',{name:'Run command',exact:true}).press('Enter');
  await expect(sheet.getByRole('alert')).toHaveText('Computer unavailable');
  await expect(field('Command')).toHaveValue('Synthetic draft');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button',{name:'Agent computer',exact:true}).click();
  await sheet.getByRole('tab',{name:'Terminal',exact:true}).click();
  await expect(field('Command')).toHaveValue('Synthetic draft');
  await sheet.getByRole('tab',{name:'Files',exact:true}).click();
  await sheet.getByRole('button',{name:'New folder',exact:true}).click();
  await sheet.getByText('Folder name',{exact:true}).click();
  await expect(field('Folder name')).toBeFocused();
  await sheet.getByRole('button',{name:'Cancel',exact:true}).click();
  await sheet.getByRole('button',{name:/plan\.txt/}).click();
  await expect(field('File path')).toHaveValue('/workspace/plan.txt');
  await expect(field('File contents')).toHaveValue('Plan A');
  await field('File contents').fill('Unsaved text');
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('button',{name:'Save file',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('alert')).toHaveText('Computer unavailable');
  await expect(sheet.getByRole('alert')).toBeInViewport();
  await expect(field('File contents')).toHaveValue('Unsaved text');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(writes).toEqual(['run','write']);
});

test('controls the real personal desktop, terminal and persisted files through the source UI',async({page,context})=>{
  test.skip(process.env.ROOMTALK_COMPUTER_REAL_E2E!=='true','Explicit real desktop acceptance only');
  test.setTimeout(180000);
  const clientId=await seedClient(context,uniqueName('desktop-real-ui'));
  const require=createRequire(new URL('../../server/package.json',import.meta.url));
  const {Sandbox}=require('@e2b/desktop') as typeof import('@e2b/desktop');
  const {computerIdentity}=require('./dist/src/services/personalComputer/computer.js') as typeof import('../../server/src/services/personalComputer/computer');
  const apiKey=process.env.E2B_API_KEY!;
  const metadata=computerIdentity({publicUrl:'unused',computerDeploymentId:process.env.COMPUTER_DEPLOYMENT_ID},clientId).labels;
  try{
    await page.setViewportSize({width:390,height:844});await openRoomsPage(page);
    await page.getByRole('button',{name:'Settings',exact:true}).first().click();
    await page.getByLabel('User ID password',{exact:true}).first().fill('Desktop-real-ui-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();
    await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();await openPersonalAgent(page);
    await page.getByRole('button',{name:'Agent computer',exact:true}).click();
    const sheet=page.getByRole('dialog');await sheet.getByRole('tab',{name:'Terminal',exact:true}).click();
    await sheet.getByRole('button',{name:'Start computer',exact:true}).click();
    await expect(sheet.getByText('Running · files persist when stopped',{exact:true})).toBeVisible({timeout:30000});
    await sheet.getByRole('tab',{name:'Desktop',exact:true}).click();
    const canvas=sheet.frameLocator('iframe').locator('#noVNC_container canvas');
    await expect(canvas).toBeVisible({timeout:30000});await page.screenshot({path:'/tmp/roomtalk-openmuse-real-desktop-mobile.png',fullPage:true});
    await sheet.getByRole('tab',{name:'Terminal',exact:true}).click();
    await sheet.getByLabel('Command',{exact:true}).fill("printf 'actual UI command' > /workspace/verified-ui.txt; cat /workspace/verified-ui.txt");
    await sheet.getByRole('button',{name:'Run command',exact:true}).click();
    await expect(sheet.getByTestId('personal-computer-command').getByText('actual UI command',{exact:true})).toBeVisible({timeout:20000});
    await sheet.getByRole('tab',{name:'Files',exact:true}).click();
    await sheet.getByRole('button',{name:/verified-ui.txt/}).click();
    await expect(sheet.getByLabel('File contents',{exact:true})).toHaveValue('actual UI command');
    await sheet.getByLabel('File contents',{exact:true}).fill('Edited through the source file UI');await sheet.getByRole('button',{name:'Save file',exact:true}).click();
    await expect(sheet.getByText('File saved to your computer.',{exact:true})).toBeVisible();
    await sheet.getByRole('button',{name:'Back to files',exact:true}).click();
    await sheet.getByRole('button',{name:'New folder',exact:true}).click();await sheet.getByLabel('Folder name',{exact:true}).fill('verified-folder');await sheet.getByRole('button',{name:'Create folder',exact:true}).click();
    await expect(sheet.getByRole('button',{name:/verified-folder/})).toBeVisible();
    await sheet.getByRole('button',{name:'Stop computer',exact:true}).click();await expect(sheet.getByText('Stopped · your files are saved',{exact:true})).toBeVisible({timeout:30000});
    await sheet.getByRole('button',{name:'Start computer',exact:true}).click();await expect(sheet.getByText('Running · files persist when stopped',{exact:true})).toBeVisible({timeout:30000});
    await sheet.getByRole('button',{name:/verified-ui.txt/}).click();await expect(sheet.getByLabel('File contents',{exact:true})).toHaveValue('Edited through the source file UI');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'/tmp/roomtalk-openmuse-real-files-mobile.png',fullPage:true});
    await sheet.getByRole('button',{name:'Stop computer',exact:true}).click();await expect(sheet.getByText('Stopped · your files are saved',{exact:true})).toBeVisible({timeout:30000});
  }finally{
    const sandboxes=await Sandbox.list({apiKey,query:{metadata,state:['running','paused']}}).nextItems();
    assertDesktopCleanup(await Promise.all(sandboxes.map(box=>Sandbox.kill(box.sandboxId,{apiKey}))));
  }
});
const assertDesktopCleanup=(results:boolean[])=>{expect(results.length).toBeGreaterThan(0);expect(results.every(Boolean)).toBe(true);};


test('uses the source goal categories, read-only list and milestone-preserving completion on mobile',async({page,context,request})=>{
  test.setTimeout(60000);const clientId=await seedClient(context,uniqueName('goal-source-owner'));
  await page.setViewportSize({width:390,height:844});await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Goal-source-test-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  await openPersonalAgent(page);await page.getByRole('button',{name:'Goals',exact:true}).click();
  for(const category of ['Health','Relationships','Finances','Something else'])await expect(page.getByRole('button',{name:`Create ${category} goal`,exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Create Finances goal',exact:true}).click();const sheet=page.getByRole('dialog');
  const description='Build an emergency fund with a clear budget, regular saving, and a review of expenses. '.repeat(8).trim();
  await sheet.getByLabel('Your goal',{exact:true}).fill('Emergency fund');await sheet.getByLabel('Milestones (one per line)',{exact:true}).fill('Review my budget');
  await sheet.getByLabel('What does success look like?',{exact:true}).fill(description);
  await expect(sheet.getByLabel('Schedule',{exact:true})).toHaveCount(0);await sheet.getByRole('button',{name:'Create goal',exact:true}).click();
  const row=page.getByRole('button',{name:'Open goal: Emergency fund',exact:true});await expect(row).toBeVisible();
  const summary=row.getByText(description,{exact:true});
  expect(await summary.evaluate(element=>element.getBoundingClientRect().height <= parseFloat(getComputedStyle(element).lineHeight)*2+1)).toBe(true);
  await expect(page.getByRole('checkbox',{name:'Review my budget',exact:true})).toHaveCount(0);await row.click();
  await expect(sheet.getByText(description,{exact:true})).toBeVisible();
  await expect(sheet.getByText('Active',{exact:true})).toBeVisible();
  const [response]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/personal-agent/tasks') && response.request().method()==='POST'),sheet.getByRole('button',{name:'Plan next steps',exact:true}).click()]);
  expect(response.ok()).toBe(true);const task=(await response.json()).room as Room;
  await expect(sheet.getByRole('banner').filter({hasText:'Plan: Emergency fund'})).toBeVisible();
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;await expectCompletedTurn(request,clientId,token,task.id);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Goals',exact:true}).click();await row.click();
  const planRun=sheet.getByRole('button').filter({hasText:'Plan: Emergency fund'});
  await expect(planRun.getByText('Completed',{exact:true})).toBeVisible();
  await expect(planRun.locator('time')).toHaveAttribute('datetime',task.createdAt);
  const snapshot=await (await request.get(`${serverURL}/api/personal-agent`,{headers:accountHeaders(clientId,token)})).json();
  expect(snapshot.goals[0].category).toBe('Finances');expect(snapshot.goals[0].prompt).toBe(description);expect(snapshot.goals[0].milestones[0].done).toBe(false);expect(task.personalAgentGoalId).toBe(snapshot.goals[0].id);
  await sheet.getByRole('button',{name:'Complete goal',exact:true}).click();await expect(sheet).toHaveCount(0);
  const completed=page.getByTestId('personal-completed-goals');
  await expect(row).not.toBeVisible();await completed.locator('summary').click();await row.click();
  await expect(sheet.getByRole('paragraph').filter({hasText:/^Completed$/})).toBeVisible();
  await expect(sheet.getByRole('checkbox',{name:'Review my budget',exact:true})).not.toBeChecked();
  await expect(sheet.getByRole('checkbox',{name:'Review my budget',exact:true})).toBeDisabled();
  await expect(sheet.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
  await expect(sheet.getByRole('button',{name:'Plan next steps',exact:true})).toHaveCount(0);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();await page.reload();
  await page.getByRole('button',{name:'Goals',exact:true}).click();await expect(row).not.toBeVisible();
  await completed.locator('summary').click();await row.click();
  await expect(sheet.getByRole('paragraph').filter({hasText:/^Completed$/})).toBeVisible();
  await expect(sheet.getByRole('checkbox',{name:'Review my budget',exact:true})).not.toBeChecked();
  await expect(planRun.getByText('Completed',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'/tmp/roomtalk-openmuse-goal-detail-mobile.png',fullPage:true});
});

test('uses source task sheets and activity filters to pause, resume and cancel durable delegated work on mobile',async({page,context,request})=>{
  test.setTimeout(90000);const clientId=await seedClient(context,uniqueName('task-controls-ui'));
  await page.setViewportSize({width:390,height:844});await openRoomsPage(page);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Task-controls-source-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();
  await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  await openPersonalAgent(page);const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  const sheet=page.getByRole('dialog');
  const delegate=async(prompt:string)=>{
    await openThreads(page);await sheet.getByRole('button',{name:'Delegate task',exact:true}).click();
    await sheet.getByLabel('What would you like done?',{exact:true}).fill(prompt);
    const [response]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/personal-agent/tasks') && response.request().method()==='POST'),sheet.getByRole('button',{name:'Delegate task',exact:true}).click()]);
    expect(response.status()).toBe(201);const room=(await response.json()).room as Room;
    await expect(sheet.getByRole('banner').filter({hasText:prompt})).toBeVisible();return room;
  };
  const room=await delegate('Prepare a practical weekend plan');
  await sheet.getByRole('button',{name:'Pause',exact:true}).click();await expect(sheet.getByText('Paused',{exact:true}).first()).toBeVisible();
  await page.reload();await page.getByRole('button',{name:'Activity',exact:true}).click();
  const card=page.getByRole('button',{name:`Open task: ${room.name}`,exact:true});await expect(card).toContainText('Paused');
  await page.getByRole('button',{name:'Finished',exact:true}).click();await expect(card).toHaveCount(0);
  await page.getByRole('button',{name:'In progress',exact:true}).click();await card.click();
  await sheet.getByRole('button',{name:'Resume',exact:true}).click();await expectCompletedTurn(request,clientId,token,room.id);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Finished',exact:true}).click();
  await expect(card).toContainText('Completed');
  await page.getByRole('button',{name:'Chat',exact:true}).click();
  const cancelled=await delegate('Prepare a second saved plan');
  await sheet.getByRole('button',{name:'Pause',exact:true}).click();await expect(sheet.getByText('Paused',{exact:true}).first()).toBeVisible();
  const taskPath=`**/api/personal-agent/tasks/${cancelled.id}`;
  let cancellations=0,offline=true;
  await page.route(taskPath+'/control',async route=>{
    if(route.request().postDataJSON().action==='cancel') cancellations++;
    await route.continue();
  });
  await page.route(taskPath,route=>cancellations && offline
    ? route.fulfill({status:503,json:{error:'Task details temporarily unavailable'}})
    : route.continue());
  await sheet.getByRole('button',{name:'Cancel task',exact:true}).click();await expect(sheet.getByText('Stopped',{exact:true}).first()).toBeVisible();
  const stale=sheet.getByText('Couldn’t refresh the task.',{exact:true});
  await expect(stale).toBeVisible();
  await expect(sheet.getByRole('button',{name:'Cancel task',exact:true})).toHaveCount(0);
  offline=false;
  await sheet.getByRole('button',{name:'Refresh',exact:true}).press('Enter');
  await expect(stale).toHaveCount(0);
  expect(cancellations).toBe(1);
  await expect(sheet.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);
  await sheet.getByRole('button',{name:'Close',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Activity',exact:true}).click();
  const stopped=page.getByRole('button',{name:`Open task: ${cancelled.name}`,exact:true});await expect(stopped).toContainText('Stopped');
  await stopped.click();await expect(sheet.getByRole('button',{name:'Resume',exact:true})).toHaveCount(0);await expect(sheet.getByRole('button',{name:'Continue task',exact:true})).toHaveCount(0);
  const saved=await (await request.get(`${serverURL}/api/personal-agent/tasks/${cancelled.id}`,{headers:accountHeaders(clientId,token)})).json();expect(saved.room.personalAgentTaskControl).toBe('cancelled');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'/tmp/roomtalk-openmuse-task-controls-mobile.png',fullPage:true});
});

test('replays and selects source interactive choices with explicit scripted Jev and executor fixtures',async({page,context,request})=>{
  test.skip(process.env.JEV_MODE!=='sample','Requires the explicit upstream scripted Jev fixture');
  test.setTimeout(120_000);
  const clientId=await seedClient(context,uniqueName('choices-owner'));
  await openRoomsPage(page);await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Personal-choices-test-2026');
  await page.getByRole('button',{name:'Set password',exact:true}).click();await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  await openPersonalAgent(page);await createSideChat(page,'Interactive choices');await page.setViewportSize({width:390,height:844});
  const roomId=await page.evaluate(()=>JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
  await page.getByTestId('message-editor').fill('Help me choose the next step.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  let turnId='';
  await expect.poll(async()=>{const history=await(await request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${clientId}`,{headers:accountHeaders(clientId,token)})).json() as Message[];turnId=history.find(message=>message.turnId)?.turnId || '';return !!turnId;}).toBe(true);
  const claims={v:1,jti:randomUUID(),roomId,clientId,turnId,mode:'fullAccess',exp:Math.floor(Date.now()/1000)+60};
  const payload=Buffer.from(JSON.stringify(claims,Object.keys(claims).sort())).toString('base64url');
  const authorization=`Bearer ${payload}.${createHmac('sha256','e2e-personal-result-context-secret').update(payload).digest('base64url')}`;
  const response=await request.patch(`${serverURL}/api/code-agent/room-context/personal-choices`,{headers:{authorization},data:{message:'Choose next step',context:'The user asked for help choosing.',title:'What next?',control:'clarification',options:[{id:'plan',label:'Plan my day',details:[],sources:[]},{id:'research',label:'Research options',details:[],sources:[]}]}});
  expect(response.status()).toBe(200);const {panel}=await response.json();expect(panel.mode).toBe('sample');
  // Seed the native CLI transcript fixture through the normal durable event writer;
  // the panel and its selection themselves use the real service, broker and PostgreSQL CAS.
  const requireServer=createRequire(new URL('../../server/package.json',import.meta.url));
  const {createPostgresPool}=requireServer('./dist/src/repositories/postgresPool.js');
  const {PostgresStore}=requireServer('./dist/src/repositories/postgresStore.js');
  const logger={debug(){},info(){},warn(){},error(){}};
  const pool=createPostgresPool(process.env.E2E_DATABASE_URL!,logger),store=new PostgresStore(pool,logger);
  try {
    const callId=randomUUID();const common={clientId:'ai',roomId,turnId,timestamp:new Date().toISOString(),username:'Agent',status:'complete'};
    await store.appendMessage({...common,id:randomUUID(),content:'roomtalk choices present',messageType:'tool_call',toolCallId:callId,toolName:'exec_command',toolArgs:{cmd:'roomtalk choices present --file choices.json --json'}});
    await store.appendMessage({...common,id:randomUUID(),content:JSON.stringify({success:true,tool:'PersonalChoices',panel}),messageType:'tool_result',toolCallId:callId,toolName:'exec_command'});
    await expectCompletedTurn(request,clientId,token,roomId);await page.reload();
    await expect(page.getByTestId('personal-choice-card')).toContainText('Sample · scripted decisions');
    await page.getByTestId('message-editor').fill('Unsent draft stays here');
    await page.getByRole('button',{name:'Plan my day',exact:true}).click();
    await expect(page.getByTestId('personal-choice-card')).toContainText('Choice submitted');
    await expect(page.getByTestId('personal-user-message').last()).toHaveText('Plan my day');
    expect((await store.readPersonalComputerRecords(clientId,'jev_threads',roomId))[0].data.selectedId).toBe('plan');
    await expect(page.getByTestId('message-editor')).toHaveText('Unsent draft stays here');
    await expectCompletedTurn(request,clientId,token,roomId);await page.reload();
    await expect(page.getByRole('button',{name:'Research options',exact:true})).toBeDisabled();
    await expect(page.getByTestId('personal-user-message').last()).toHaveText('Plan my day');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:'/tmp/roomtalk-openmuse-choices-mobile.png',fullPage:true});
  }finally{await pool.end();}
});

test('opens source mail and memory cards from the personal chat with explicit tool response fixtures',async({page,context,request})=>{
  test.setTimeout(120000);
  const clientId=await seedClient(context,uniqueName('inline-source-owner'));
  const mail={id:'mail-inline',threadId:'thread-inline',from:'sender@example.com',sender:'Source fixture sender',to:['owner@example.com'],subject:'Source email card',body:'Complete fixture message body. '.repeat(25),date:'2026-10-06T10:00:00Z',unread:true,label:'Inbox',attachments:[]};
  await page.route('**/api/personal-agent/mail',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',mail:[mail]}}));
  await page.route('**/api/personal-agent/mail/threads/thread-inline?expectedConnectionId=current',route=>route.fulfill({json:{connectionId:'current',account:'owner@example.com',mail:[mail,{...mail,id:'second-mail',body:'Second complete thread message'}]}}));
  await openRoomsPage(page);await page.getByRole('button',{name:'Settings',exact:true}).first().click();
  await page.getByLabel('User ID password',{exact:true}).first().fill('Personal-inline-test-2026');await page.getByRole('button',{name:'Set password',exact:true}).click();await expect(page.getByText('User ID password saved.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Connect Codex',exact:true}).click();await expect(page.getByText('Connected',{exact:true}).first()).toBeVisible({timeout:15000});
  const token=(await page.evaluate(()=>localStorage.getItem('clientAuthToken')))!;
  expect(context.pages()).toHaveLength(1);
  await openPersonalAgent(page);await createSideChat(page,'Source inline cards');await page.setViewportSize({width:390,height:844});
  const roomId=await page.evaluate(()=>JSON.parse(localStorage.getItem('roomtalk_current_room')!).id as string);
  await page.getByTestId('message-editor').fill('Read my selected thread and research public sources.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expectCompletedTurn(request,clientId,token,roomId);
  const history=await(await request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${clientId}`,{headers:accountHeaders(clientId,token)})).json() as Message[],turnId=history.find(message=>message.turnId)!.turnId;
  const requireServer=createRequire(new URL('../../server/package.json',import.meta.url)),{createPostgresPool}=requireServer('./dist/src/repositories/postgresPool.js'),{PostgresStore}=requireServer('./dist/src/repositories/postgresStore.js');
  const logger={debug(){},info(){},warn(){},error(){}},pool=createPostgresPool(process.env.E2E_DATABASE_URL!,logger),store=new PostgresStore(pool,logger);
  try{
    const memoryId=randomUUID(),originalTime=new Date(Date.now()-60000).toISOString();
    await store.savePersonalAgentMemory({id:memoryId,clientId,kind:'fact',title:'Original journey',content:'I travel to Kyoto by train.',
      source:'Remembered in conversation',sourceRoomId:roomId,sourceTurnId:turnId,createdAt:originalTime,updatedAt:originalTime});
    for(let i=0;i<50;i++){
      const now=new Date().toISOString();
      await store.savePersonalAgentMemory({id:randomUUID(),clientId,kind:'fact',title:'Recent note '+i,content:'Unrelated note '+i,
        source:'Added by you',createdAt:now,updatedAt:now});
    }
    const firstPage=await (await request.get(`${serverURL}/api/personal-agent/memories?limit=50`,{headers:accountHeaders(clientId,token)})).json();
    expect(firstPage.memories).toHaveLength(50);
    expect(firstPage.memories.map((item:{id:string})=>item.id)).not.toContain(memoryId);
    for(const [command,result] of [
      ['roomtalk google thread --id thread-inline --json',{success:true,tool:'PersonalGoogle',connectionId:'current',messages:[mail],truncated:false}],
      ['roomtalk search web --objective public --query public --json',{success:true,tool:'PersonalSearch',results:[
        {url:'https://rail.example/trains',title:'Previous schedule',excerpts:['Superseded departures']},
        {url:'https://rail.example/map',title:'  '},
        {url:'https://rail.example/trains',title:'Timetable',excerpts:['Next departure at 8:15.']},
      ],warnings:[],truncated:false}],
      ['roomtalk memory save --file memory.json --json',{success:true,tool:'PersonalMemory',memory:{id:memoryId}}],
    ] as const){
      const callId=randomUUID(),common={clientId:'ai',roomId,turnId,timestamp:new Date().toISOString(),username:'Agent',status:'complete'};
      await store.appendMessage({...common,id:randomUUID(),content:command,messageType:'tool_call',toolCallId:callId,toolName:'exec_command',toolArgs:{cmd:command}});
      await store.appendMessage({...common,id:randomUUID(),content:JSON.stringify(result),messageType:'tool_result',toolCallId:callId,toolName:'exec_command'});
    }
    // Replay the two successful searches whose output was redirected in the reported chat.
    for(const filename of ['ski-search.json','ski-search2.json']){
      const callId=randomUUID(),command=`/bin/sh -lc "roomtalk search web --objective public --query public --json > /workspace/${filename}"`;
      const common={clientId:'ai',roomId,turnId,timestamp:new Date().toISOString(),username:'Agent',status:'complete'};
      await store.appendMessage({...common,id:randomUUID(),content:command,messageType:'tool_call',toolCallId:callId,toolName:'shell',toolArgs:{command}});
      await store.appendMessage({...common,id:randomUUID(),content:'',messageType:'tool_result',toolCallId:callId,toolName:'shell',exitCode:0,isError:false});
    }
    await page.reload();await expect(page.getByTestId('personal-mail-tool-card')).toContainText('Source email card');
    const checkSources = async (group: Locator) => {
      await expect(group.getByRole('link')).toHaveCount(2);
      const trains = group.getByRole('link',{name:'Timetable',exact:true});
      await expect(trains).toHaveAttribute('href','https://rail.example/trains');
      await expect(group.getByRole('link',{name:'https://rail.example/map',exact:true})).toBeVisible();
      await expectTouchHeight(trains);
    };
    await checkSources(page.getByTestId('personal-search-tool-card'));
    await expect(page.getByText('Results saved for 2 searches',{exact:true})).toHaveCount(1);
    await expect(page.getByTestId('personal-search-tool-card')).toHaveCount(2);
    await page.getByRole('button',{name:'Task details',exact:true}).click();
    const sources = page.getByTestId('personal-task-sources');
    await checkSources(sources);
    await expect(sources).toContainText('Next departure at 8:15.');
    await expect(sources).not.toContainText('Superseded departures');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const memoryLink=page.getByTestId('personal-server-tool-card');
    await expect(memoryLink).toHaveText('View Memory');
    const viewMemory=memoryLink.getByRole('button',{name:'View Memory',exact:true});
    for (const [width,height] of [[320,568],[1280,800],[390,844]]) {
      await page.setViewportSize({width,height});
      await expect(viewMemory).toBeVisible();
      const size=await viewMemory.evaluate(button=>({
        hit:button.clientHeight,
        row:button.parentElement!.clientHeight,
        overflow:button.scrollWidth-button.clientWidth,
      }));
      expect(size.hit).toBeGreaterThanOrEqual(44);
      expect(size.row).toBe(size.hit);
      expect(size.overflow).toBeLessThanOrEqual(1);
    }
    await expect(page.getByText('Search failed',{exact:true})).toHaveCount(0);
    await expect(page.getByText('Search did not return readable results.',{exact:true})).toHaveCount(0);
    await page.screenshot({path:'/tmp/roomtalk-openmuse-inline-cards-mobile.png',fullPage:true});
    await page.getByRole('button',{name:'Open email',exact:true}).click();await expect(page.getByRole('dialog')).toContainText('Second complete thread message');
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Chat',exact:true}).click();
    await viewMemory.press('Enter');
    await expect(page.getByTestId('personal-memory-library')).toBeVisible();await expect(page.getByTestId('personal-agent-profile-summary')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    const entry=page.getByTestId('personal-memory-entry');
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText('I travel to Kyoto by train.');
    const headers=accountHeaders(clientId,token);
    const endpoint=`${serverURL}/api/personal-agent/memories`;
    const {memories:[note]}=await (await request.get(endpoint,{headers,params:{id:memoryId}})).json();
    const revision=await request.patch(endpoint+'/'+memoryId,{headers,data:{
      kind:note.kind,title:note.title,content:'I travel to Nara by train.',expectedUpdatedAt:note.updatedAt,
    }});
    expect(revision.ok()).toBe(true);
    await expect(entry).toContainText('I travel to Nara by train.');
    await expect(entry).toHaveCount(1);
    await page.screenshot({path:'/tmp/roomtalk-openmuse-source-memory-mobile.png',fullPage:true});
    await entry.getByRole('button',{name:'Source inline cards',exact:true}).press('Enter');
    await expect(page.getByTestId('personal-mail-tool-card')).toContainText('Source email card');
    await expect(page.getByTestId('personal-memory-library')).toHaveCount(0);

    // Return from the library while the home snapshot is still missing this side chat.
    await openThreads(page);
    await page.getByRole('dialog').getByRole('button',{name:'Main chat',exact:true}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('personal-agent-conversation').getByRole('button',{name:'Track a website',exact:true})).toBeVisible();
    const snapshot=await (await request.get(serverURL+'/api/personal-agent',{headers})).json();
    expect(snapshot.rooms.some((room:Room)=>room.id===roomId)).toBe(true);
    snapshot.rooms=snapshot.rooms.filter((room:Room)=>room.id!==roomId);
    await page.route(url=>url.pathname==='/api/personal-agent',route=>route.fulfill({json:snapshot}));
    await page.goto('/?personal=1');
    await openMemorySettings(page);
    await page.getByLabel('Search memories',{exact:true}).fill('Nara');
    await expect(entry).toHaveCount(1);
    await expect(entry).not.toContainText('Source inline cards');
    await entry.getByRole('button',{name:'View conversation',exact:true}).press('Enter');
    await expect(page.getByTestId('personal-mail-tool-card')).toContainText('Source email card');
    await expect(page.getByTestId('personal-memory-library')).toHaveCount(0);
  }finally{await pool.end();}
});

test('resumes an unanswered main chat question from Updates with no task notification', async ({ page, context, request }) => {
  test.setTimeout(90000);
  const clientId = await seedClient(context, uniqueName('pending-question'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Pending-question-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 15000 });
  const token = (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!;
  const headers = accountHeaders(clientId, token);
  await openPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const roomId = (await (await request.get(root, { headers })).json()).profile.mainRoomId;
  const editor = page.getByTestId('message-editor');
  await editor.fill('Plan an afternoon walk.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  let turnId = '';
  await expect.poll(async () => {
    const messages = await (await request.get(`${serverURL}/api/rooms/${roomId}/messages?clientId=${clientId}`, { headers })).json() as Message[];
    turnId = messages.find(message => message.turnId)?.turnId || '';
    return Boolean(turnId);
  }).toBe(true);
  const claims = { v: 1, jti: randomUUID(), roomId, clientId, turnId, mode: 'fullAccess', exp: Math.floor(Date.now() / 1000) + 60 };
  const payload = Buffer.from(JSON.stringify(claims, Object.keys(claims).sort())).toString('base64url');
  const authorization = `Bearer ${payload}.${createHmac('sha256', 'e2e-personal-result-context-secret').update(payload).digest('base64url')}`;
  const question = 'Where should the walk start?';
  const needed = await request.patch(`${serverURL}/api/code-agent/room-context/personal-task`, { headers: { authorization }, data: { question } });
  expect(needed.status()).toBe(200);
  const id = (await needed.json()).request.id;
  const followUp = 'Also find a playground nearby.';
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await editor.fill(followUp);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const remove = page.getByRole('button', { name: 'Remove queued message: ' + followUp, exact: true });
  await expect(remove).toBeEnabled();
  await expectCompletedTurn(request, clientId, token, roomId);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(remove).toBeEnabled();
  const readTask = async () => (await request.get(`${root}/tasks/${roomId}`, { headers })).json();
  expect(await readTask()).toMatchObject({ room: { personalAgentTaskStatus: 'waiting_input' }, turns: [{ id: turnId }] });
  const later = 'Check the route for stairs.';
  await editor.fill(later);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const removeLater = page.getByRole('button', { name: 'Remove queued message: ' + later, exact: true });
  await expect(removeLater).toBeEnabled();
  await expect(remove).toBeEnabled();
  expect(await readTask()).toMatchObject({ room: { personalAgentTaskStatus: 'waiting_input' }, turns: [{ id: turnId }] });
  const extra = 'Find a coffee shop too.';
  await editor.fill(extra);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const removeExtra = page.getByRole('button', { name: 'Remove queued message: ' + extra, exact: true });
  await expect(removeExtra).toBeEnabled();
  await editor.fill('Keep this draft');
  await removeExtra.click();
  await expect(removeExtra).toHaveCount(0);
  await expect(editor).toHaveText('Keep this draft');
  await expect(remove).toBeEnabled();
  await expect(removeLater).toBeEnabled();
  const insideDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role=dialog]') &&
    !document.activeElement?.closest('[aria-hidden=true]')));
  const status = page.getByRole('button', { name: /^Needs your input · / });
  await expect(status).toHaveAttribute('aria-haspopup', 'dialog');
  // Opening a task must not wait for a transition in the background.
  await status.evaluate(node => new Promise<void>(resolve => {
    node.addEventListener('transitionrun', () => resolve(), { once: true });
    node.style.transition = 'opacity 30s linear';
    node.style.opacity = '0.99';
  }));
  await status.press('Enter');
  await expect(page.getByRole('heading', { name: question, exact: true })).toBeVisible();
  await expect.poll(insideDialog).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(status).toBeFocused();
  await status.evaluate(node => {
    node.style.removeProperty('transition');
    node.style.removeProperty('opacity');
  });
  await expect(editor).toHaveText('Keep this draft');
  await expect(removeLater).toBeEnabled();
  const bell = page.getByRole('button', { name: 'Updates for you', exact: true });
  await bell.click();
  const item = page.getByTestId('personal-pending-item').filter({ hasText: question });
  await expect(item).toHaveAttribute('data-item-id', id);
  await expect(item).toHaveAttribute('data-kind', 'input');
  await expect(page.getByText("You're all caught up", { exact: true })).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click();
  await bell.click();
  await item.press('Enter');
  await expect(page.getByRole('heading', { name: question, exact: true })).toBeVisible();
  await page.getByLabel('Your answer', { exact: true }).fill('The public library');
  await page.getByRole('button', { name: 'Continue task', exact: true }).press('Enter');
  await expect.poll(async () => (await (await request.get(`${root}/pending`, { headers })).json()).total).toBe(0);
  await expect(page.getByRole('heading', { name: question, exact: true })).toHaveCount(0);
  await expect.poll(insideDialog).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(item).toHaveCount(0);
  await expect.poll(insideDialog).toBe(true);
  await page.keyboard.press('Escape');
  await expect(bell).toBeFocused();
  await expect(editor).toHaveText('Keep this draft');
  await expect.poll(async () => (await readTask()).turns.map((turn: { status: string }) => turn.status),
    { timeout: 45000 }).toEqual(['complete', 'complete', 'complete', 'complete']);
  const detail = await readTask();
  expect(detail.requests.find((r: {id: string}) => r.id === id).answer.text).toBe('The public library');
  const prompts = (detail.messages as Message[]).filter(message => message.messageType === 'text');
  expect(prompts).toMatchObject([
    { turnId, content: 'Plan an afternoon walk.' },
    { turnId: detail.turns[1].id, codeAgentQueuedInput: { state: 'started', personalAgentContinuation: true } },
    { turnId: detail.turns[2].id, content: followUp },
    { turnId: detail.turns[3].id, content: later },
  ]);
  await expect(remove).toHaveCount(0);
  await expect(removeLater).toHaveCount(0);
  await expect(page.getByText(later, { exact: true })).toBeVisible();
  await expect(page.getByText(followUp, { exact: true })).toBeVisible();
  await expect(page.getByText(prompts[1].content, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Task details', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('summary').filter({ hasText: 'Saved answer' }).click();
  await expect(dialog.getByText(question, { exact: true })).toBeVisible();
  await expect(dialog.getByText('The public library', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(editor).toHaveText('Keep this draft');
});

const openReviewStore = () => {
  const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
  const { createPostgresPool } = requireServer('./dist/src/repositories/postgresPool.js');
  const { PostgresStore } = requireServer('./dist/src/repositories/postgresStore.js');
  const logger = {debug(){},info(){},warn(){},error(){}};
  const pool = createPostgresPool(process.env.E2E_DATABASE_URL!, logger);
  return {pool, store: new PostgresStore(pool, logger)};
};

const seedReview = async (clientId: string, source?: {sourceRoomId: string; sourceTurnId: string}) => {
  const {pool, store} = openReviewStore();
  const generation = randomUUID(), connectionId = randomUUID(), id = randomUUID();
  const title = 'Review lunch invitation';
  const now = new Date().toISOString();
  try {
    await store.rotatePersonalGoogleCredential(clientId, generation);
    expect(await store.savePersonalGoogleCredential({clientId, generation, connectionId}, generation)).toBe(true);
    await store.savePersonalGoogleRecord({
      clientId, kind: 'action', id, connectionId, updatedAt: now,
      data: {
        ...source, id, account: 'test@example.com', kind: 'email.send', title, connectionId, status: 'awaiting_review',
        data: {to: ['review@example.com'], subject: 'Lunch proposal', body: 'Private lunch details', attachmentIds: []},
        createdAt: now, expiresAt: new Date(Date.now() + 1800000).toISOString(),
      },
    });
  } finally { await pool.end(); }
  return {id, title};
};

test('reviews a standalone email from Updates without an implicit decision', async ({ page, context, request }) => {
  test.setTimeout(90000);
  const clientId = await seedClient(context, uniqueName('pending-review'));
  await openRoomsPage(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByLabel('User ID password', { exact: true }).first().fill('Pending-review-2026');
  await page.getByRole('button', { name: 'Set password', exact: true }).click();
  await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
  const headers = accountHeaders(clientId, (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!);
  await openPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const {id, title} = await seedReview(clientId);
  const list = await (await request.get(`${root}/pending`, {headers})).json();
  expect(list).toMatchObject({total: 1, items: [{id, kind: 'review', title}]});
  expect(JSON.stringify(list)).not.toMatch(/example\.com|Private lunch details/);
  await page.setViewportSize({width: 320, height: 640});
  await page.getByRole('button', { name: 'Updates for you', exact: true }).click();
  const item = page.getByTestId('personal-pending-item');
  await expect(item).toHaveAttribute('data-item-id', id);
  await expect(item).toHaveAttribute('data-kind', 'review');
  await expect(item).toContainText(title);
  await item.click();
  await expect(page.getByText('Private lunch details', {exact: true})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const status = async () => (await (await request.get(`${root}/actions/${id}`, {headers})).json()).action.status;
  expect(await status()).toBe('awaiting_review');
  await page.getByRole('button', {name: 'Decline', exact: true}).click();
  await expect(page.getByText('Declined; no changes made', {exact: true})).toBeVisible();
  expect(await status()).toBe('denied');
  await page.getByRole('dialog').getByRole('button', {name: 'Close', exact: true}).last().click();
  await expect(page.getByText("You're all caught up", {exact: true})).toBeVisible();
  await expect(item).toHaveCount(0);
});

test('recovers a late Google receipt after a conflicting decision and a timeline outage', async ({page,request}) => {
  test.setTimeout(60000);
  await page.setViewportSize({width:320,height:568});
  const headers = await signInToPersonalAgent(page);
  const clientId = headers['X-Client-Id'];
  const {id,title} = await seedReview(clientId);
  const endpoint = `${serverURL}/api/personal-agent/actions/${id}`;
  const read = async () => (await (await request.get(endpoint, {headers})).json()).action;
  const before = await read();
  let offline = true;
  await page.route('**/api/personal-agent/activity', route => offline
    ? route.fulfill({status:503,json:{error:'offline'}})
    : route.continue());
  const decisions: string[] = [];
  page.on('request',req => {
    if (req.url().endsWith('/actions/' + id + '/decide')) decisions.push(req.postDataJSON().decision);
  });
  await page.getByRole('button',{name:'Activity',exact:true}).click();
  await expect(page.getByText('Can’t update the timeline right now.')).toBeVisible();
  const needsReview = page.getByRole('button',{name:/^Needs review/});
  await expect(needsReview).toContainText('1');
  await needsReview.click();
  await page.getByRole('button').filter({hasText:title}).press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Private lunch details')).toBeVisible();
  const {pool,store} = openReviewStore();
  const receipt = 'Gmail sent message · ' + 'W'.repeat(155);
  try {
    // Advance the synthetic second device without calling Google or sending a message.
    const claim = await store.claimPersonalGoogleAction(clientId,id,before.updatedAt,'executing');
    expect(claim).toBeTruthy();
    const uncertain = await store.savePersonalGoogleRecord({...claim,data:{...claim.data,
      status:'outcome_unknown',error:'Synthetic timeout'}},claim.updatedAt);
    expect(uncertain).toBeTruthy();
    const conflict = page.waitForResponse(response => response.url().endsWith('/actions/' + id + '/decide'));
    await dialog.getByRole('button',{name:'Decline',exact:true}).click();
    expect((await conflict).status()).toBe(409);
    await expect(dialog.getByText('Synthetic timeout',{exact:true})).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Send email'})).toHaveCount(0);
    expect(await store.savePersonalGoogleRecord({...claim,data:{...claim.data,status:'succeeded',result:receipt}},
      uncertain.updatedAt)).toBeTruthy();
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(dialog.getByText(receipt,{exact:true})).toBeVisible({timeout:5000});
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    for (const [width,height] of [[320,568],[390,844],[1280,800]]) {
      await page.setViewportSize({width,height});
      await expect(dialog.getByText('test@example.com',{exact:false})).toBeVisible();
      await expect(dialog.getByText('review@example.com',{exact:true})).toBeVisible();
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(needsReview).toBeFocused();
    await expect(needsReview).not.toContainText('1');
    await expect(page.getByText('Nothing to review',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'All activity',exact:true}).click();
    await expect(page.getByRole('button').filter({hasText:title})).toContainText('Completed');
    await expect(page.getByText('Can’t update the timeline right now.')).toHaveCount(0);
    expect(decisions).toEqual(['deny']);
    expect((await read()).status).toBe('succeeded');
  } finally { await pool.end(); }
});

test('retries a manual plan with the full goal title after a service error on mobile', async ({page,request}) => {
  await page.setViewportSize({width:320,height:568});
  const headers = await signInToPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const title = 'W'.repeat(160);
  const created = await request.post(`${root}/goals`,{headers,data:{title,enabled:false}});
  expect(created.status()).toBe(201);
  const {goal} = await created.json();
  await page.reload();
  await page.getByRole('button',{name:'Goals',exact:true}).click();
  const row = page.getByRole('button',{name:'Open goal: '+title,exact:true});
  const summary = row.getByText(title,{exact:true});
  await expect(summary).toBeVisible();
  expect(await summary.evaluate(element => element.clientHeight <= 2 * parseFloat(getComputedStyle(element).lineHeight) + 1)).toBe(true);
  await row.press('Enter');
  const dialog = page.getByRole('dialog');
  const plan = dialog.getByRole('button',{name:'Plan next steps',exact:true});
  await page.setViewportSize({width:568,height:320});
  await plan.scrollIntoViewIfNeeded();
  await expect(plan).toBeInViewport({ratio:0.98});
  await page.route(`${root}/tasks`, route => route.fulfill({status:503,json:{error:'Planning unavailable'}}),{times:1});
  await plan.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Planning unavailable');
  await expect(dialog.getByRole('alert')).toBeInViewport({ratio:0.98});
  await expect(plan).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeFocused();
  await page.setViewportSize({width:320,height:568});
  await row.press('Enter');
  const [response] = await Promise.all([page.waitForResponse(`${root}/tasks`),plan.press('Enter')]);
  expect(response.status()).toBe(201);
  expect((await response.json()).room).toMatchObject({name:title,personalAgentGoalId:goal.id});
  await expect(dialog.getByRole('banner')).toHaveText(title);
  const snapshot = await (await request.get(root,{headers})).json();
  expect(snapshot.goals).toMatchObject([{id:goal.id,enabled:false}]);
});

test('keeps an outdated plan out of the queue when another device edits the goal', async ({page,request}) => {
  await page.setViewportSize({width:390,height:844});
  const headers = await signInToPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const created = await request.post(`${root}/goals`,{headers,data:{title:'Summer trip',prompt:'Compare flights'}});
  expect(created.status()).toBe(201);
  const {goal} = await created.json();
  await page.reload();
  await page.getByRole('button',{name:'Goals',exact:true}).click();
  await page.getByRole('button',{name:'Open goal: '+goal.title,exact:true}).click();
  const dialog = page.getByRole('dialog');
  const plan = dialog.getByRole('button',{name:'Plan next steps',exact:true});
  await expect(dialog.getByText(goal.prompt,{exact:true})).toBeVisible();

  // Commit the other device's edit after the click, before the API sees the plan.
  let submissions = 0;
  await page.route(`${root}/tasks`,async route => {
    if (++submissions === 1) {
      const edit = await request.patch(`${root}/goals/${goal.id}`,{headers,data:{
        prompt:'Compare trains',expectedUpdatedAt:goal.updatedAt,
      }});
      expect(edit.status()).toBe(200);
    }
    await route.continue();
  });
  const [response] = await Promise.all([page.waitForResponse(`${root}/tasks`),plan.press('Enter')]);
  expect(response.status()).toBe(409);
  expect(response.request().postDataJSON()).toMatchObject({goalId:goal.id,expectedGoalUpdatedAt:goal.updatedAt});
  await expect(dialog.getByRole('alert')).toContainText('The goal changed.');
  await expect(dialog.getByText('Compare trains',{exact:true})).toBeVisible();
  await expect(plan).toBeFocused();
  const {rooms} = await (await request.get(root,{headers})).json();
  expect(rooms.filter((room:Room)=>room.personalAgentGoalId===goal.id)).toHaveLength(0);
  expect(submissions).toBe(1);
});

test('rejects old confirmations when another device plans new work before the request arrives', async ({page,request}) => {
  await page.setViewportSize({width:390,height:844});
  const headers = await signInToPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const title = 'Summer trip';
  const created = await request.post(`${root}/goals`,{headers,data:{title,prompt:title}});
  expect(created.ok()).toBe(true);
  const {goal} = await created.json();
  await page.reload();
  await page.getByRole('button',{name:'Goals',exact:true}).click();
  await page.getByRole('button',{name:'Open goal: '+title,exact:true}).click();
  const dialog = page.getByRole('dialog');
  for (const [action,confirm,suffix,task] of [
    ['Pause','','','Find a hotel'],
    ['Cancel work','Confirm cancellation','/cancel','Check the train schedule'],
    ['Delete goal','Confirm deletion','','Plan walking routes'],
  ]) {
    const url = `${root}/goals/${goal.id}${suffix}`;
    if (confirm) await dialog.getByRole('button',{name:action,exact:true}).click();
    // Delay only the outgoing change. Both operations reach the real API.
    let roomId: string | undefined;
    await page.route(url,async route => {
      const response = await request.post(`${root}/tasks`,{headers,data:{
        kind:'plan',goalId:goal.id,prompt:task,title:task,input:{},
      }});
      if (response.status() === 201) roomId = (await response.json()).room.id;
      await route.continue();
    },{times:1});
    const [response] = await Promise.all([
      page.waitForResponse(url),dialog.getByRole('button',{name:confirm || action,exact:true}).click(),
    ]);
    expect(roomId).toBeTruthy();
    expect(response.status()).toBe(409);
    await expect(dialog.getByRole('alert')).toContainText('The goal changed.');
    if (confirm) await expect(dialog.getByRole('button',{name:confirm,exact:true})).toHaveCount(0);
    await expect(dialog.getByRole('button').filter({hasText:task})).toBeVisible();
    const {room} = await (await request.get(`${root}/tasks/${roomId}`,{headers})).json();
    expect(room.personalAgentGoalId).toBe(goal.id);
    expect(room.personalAgentTaskControl).toBeUndefined();
    const {goals} = await (await request.get(root,{headers})).json();
    expect(goals).toMatchObject([{id:goal.id,enabled:true}]);
  }
});

test('confirms goal cancellation and deletion and rejects a stale answer on mobile', async ({page, context, request}) => {
  test.setTimeout(90000);
  const clientId = await seedClient(context, uniqueName('cancel-goal'));
  await page.setViewportSize({width: 320, height: 640});
  await openRoomsPage(page);
  await page.getByRole('button', {name: 'Settings', exact: true}).first().click();
  await page.getByLabel('User ID password', {exact: true}).first().fill('Goal-cancel-2026');
  await page.getByRole('button', {name: 'Set password', exact: true}).click();
  await expect(page.getByText('User ID password saved.', {exact: true})).toBeVisible();
  const headers = accountHeaders(clientId, (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!);
  await openPersonalAgent(page);
  const root = `${serverURL}/api/personal-agent`;
  const title = 'Plan a walking trip';
  const {goal} = await (await request.post(`${root}/goals`, {headers, data: {title, prompt: title}})).json();
  const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
  const {createPostgresPool} = requireServer('./dist/src/repositories/postgresPool.js');
  const {PostgresStore} = requireServer('./dist/src/repositories/postgresStore.js');
  const logger = {debug(){},info(){},warn(){},error(){}};
  const pool = createPostgresPool(process.env.E2E_DATABASE_URL!, logger);
  const store = new PostgresStore(pool, logger);
  const questionId = randomUUID(), turnId = randomUUID();
  const now = new Date().toISOString();
  let roomId: string;
  try {
    const room = await store.createPersonalAgentThread(clientId, 'Trip planning');
    roomId = room.id;
    await pool.query('UPDATE rooms SET personal_agent_goal_id=$1 WHERE id=$2', [goal.id, roomId]);
    await store.upsertRoomAgentTurn({id: turnId, roomId, status: 'complete', startedAt: now,
      backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now});
    await pool.query(`INSERT INTO personal_agent_input_requests(id, client_id, room_id, turn_id, question, fields)
      VALUES($1,$2,$3,$4,'Which city?', '[]')`, [questionId, clientId, roomId, turnId]);
  } finally { await pool.end(); }
  const state = async () => (await (await request.get(root, {headers})).json()).goals;
  const pending = async () => (await (await request.get(`${root}/pending`, {headers})).json()).total;
  expect(await pending()).toBe(1);
  await page.reload();
  await page.getByRole('button', {name: 'Goals', exact: true}).click();
  const row = page.getByRole('button', {name: `Open goal: ${title}`, exact: true});
  await row.click();
  const dialog = page.getByRole('dialog');
  const select = (name: string) => dialog.getByRole('button', {name, exact: true}).click();
  await select('Cancel work');
  await select('Back');
  expect((await state())[0].enabled).toBe(true);
  expect(await pending()).toBe(1);
  await select('Cancel work');
  await select('Confirm cancellation');
  await expect(dialog.getByText('Paused', {exact: true})).toBeVisible();
  expect(await pending()).toBe(0);
  const submit = () => request.post(`${root}/tasks/${roomId}/inputs/${questionId}`, {headers, data: {text: 'Old answer'}});
  expect((await submit()).status()).toBe(409);
  await select('Delete goal');
  await select('Back');
  expect((await state())[0].enabled).toBe(false);
  await select('Delete goal');
  const deletions: string[] = [];
  page.on('request', req => {
    if (req.method() === 'DELETE' && req.url() === `${root}/goals/${goal.id}`) deletions.push(req.url());
  });
  const confirmDelete = dialog.getByRole('button', {name:'Confirm deletion', exact:true});
  await confirmDelete.focus();
  await page.keyboard.press('Escape');
  // Enter during the exit animation must not confirm the dismissed action.
  await page.keyboard.press('Enter');
  await expect(confirmDelete).toHaveCount(0);
  expect(deletions).toHaveLength(0);
  // When focus has already returned to the row, Enter opens its details again.
  if (!await dialog.isVisible()) await row.click();
  await select('Delete goal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await select('Confirm deletion');
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(deletions).toHaveLength(1);
  expect(await state()).toEqual([]);
  expect((await submit()).status()).toBe(409);
});

test.describe('personal updates across devices', () => {
  const root = `${serverURL}/api/personal-agent`;
  const question = 'Where should the journey start?';
  const title = 'Plan a train journey';
  test.setTimeout(75000);

  const prepare = async (page: Page, withQuestions = true, noticeTitle = 'Train planning question') => {
    const clientId = await seedClient(page.context(), uniqueName('personal-updates'));
    await openRoomsPage(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByLabel('User ID password', { exact: true }).first().fill('Personal-updates-2026');
    await page.getByRole('button', { name: 'Set password', exact: true }).click();
    await expect(page.getByText('User ID password saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Connect Codex', exact: true }).click();
    await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({timeout: 15000});
    const headers = accountHeaders(clientId, (await page.evaluate(() => localStorage.getItem('clientAuthToken')))!);
    await openPersonalAgent(page);
    const {pool, store} = openReviewStore();
    const turnId = randomUUID(), requestId = randomUUID(), noticeId = `task:${randomUUID()}`;
    const now = new Date().toISOString();
    try {
      const {id: roomId} = await store.createPersonalAgentThread(clientId, title);
      await store.upsertRoomAgentTurn({id: turnId, roomId, status: 'complete', startedAt: now,
        backend: 'codex-app-server', assistantName: 'Agent', updatedAt: now});
      if (!withQuestions) return {headers, roomId, turnId, requestId, noticeId};
      // Keep a sibling question open so a reply never starts a provider turn.
      await pool.query(`INSERT INTO personal_agent_input_requests(id,client_id,room_id,turn_id,question,fields)
        VALUES ($1,$2,$3,$4,$5,'[]'), ($6,$2,$3,$4,'What time?', '[]')`,
        [requestId, clientId, roomId, turnId, question, randomUUID()]);
      await store.savePersonalAgentNotification({id: noticeId, clientId, eventKey: noticeId, roomId,
        kind: 'task_input', title: noticeTitle, body: question, createdAt: now});
      return {headers, roomId, turnId, requestId, noticeId};
    } finally { await pool.end(); }
  };

  test('opens the exact notification on cold start and marks it read only after details load', async ({page, request}) => {
    const {headers, roomId, noticeId} = await prepare(page);
    const unread = async () => (await (await request.get(`${root}/notifications?unread=true`, {headers})).json()).unread;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const detail = `${root}/tasks/${roomId}`;
    await page.route(detail, async route => { await gate; await route.continue(); });
    const pendingDetail = page.waitForRequest(detail, {timeout: 10000});
    await page.goto(`/?personal=1&notification=${encodeURIComponent(noticeId)}&keep=1`);
    try {
      await pendingDetail;
      expect(await unread()).toBe(1);
    } finally { release(); }
    const dialog = page.getByRole('dialog', {name: title, exact: true});
    await expect(dialog.getByRole('heading', {name: question, exact: true})).toBeVisible();
    await expect.poll(unread).toBe(0);
    await expect.poll(() => new URL(page.url()).searchParams.has('notification')).toBe(false);
    expect(new URL(page.url()).searchParams.get('keep')).toBe('1');
    await dialog.getByRole('button', {name: 'Close', exact: true}).click();
    await page.reload();
    await expect(page.getByTestId('personal-agent-view')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goto(`/?personal=1&notification=${randomUUID()}`);
    await expect(page.getByText('This item is no longer available.', {exact: true})).toBeVisible();
    await expect(page.getByRole('heading', {name: question})).toHaveCount(0);
  });

  test('retries earlier task history in place and replaces the page after its boundary disappears', async ({page}) => {
    const {headers, roomId, turnId, noticeId} = await prepare(page, false);
    const clientId = headers['X-Client-Id'];
    const {pool, store} = openReviewStore();
    const taskUrl = `${root}/tasks/${roomId}`;
    const anchors: string[] = [];
    try {
      await pool.query(`INSERT INTO room_agent_turns (id,room_id,status,started_at,backend,assistant_name,updated_at)
        SELECT $1 || '-t-' || n, $1, 'complete', now() - (210-n)*interval '1 hour',
          'codex-app-server', 'Agent', now() FROM generate_series(1,200) n`, [roomId]);
      await pool.query(`INSERT INTO room_messages (id,room_id,client_id,content,timestamp,message_type,turn_id,position)
        SELECT $1 || '-m-' || n, $1, $2, 'Station ' || n, now() - (210-n)*interval '1 hour', 'ai',
          CASE WHEN n=201 THEN $3 ELSE $1 || '-t-' || n END, n FROM generate_series(1,201) n`,
        [roomId,clientId,turnId]);
      await store.savePersonalAgentNotification({id:noticeId, clientId, eventKey:noticeId, roomId,
        kind:'task_complete', title, body:'Stations ready', createdAt:new Date().toISOString()});
      await page.route(taskUrl+'?*', route => {
        const params = new URL(route.request().url()).searchParams;
        anchors.push(params.get('beforeMessageId')!);
        if (anchors.length === 1) return route.fulfill({status:503, json:{error:'Offline'}});
        return route.continue();
      });
      await page.setViewportSize({width:320, height:660});
      await page.goto(`/?personal=1&notification=${encodeURIComponent(noticeId)}`);
      const history = page.getByTestId('personal-task-timeline');
      const entries = history.locator('article');
      const earlier = history.getByRole('button', {name:'Load earlier task history'});
      await expect(entries).toHaveCount(100);
      await expect(entries.first()).toContainText('Station 102');
      await earlier.press('Enter');
      const retry = history.getByRole('button', {name:'Retry', exact:true});
      await expect(retry).toBeFocused();
      await expect(entries).toHaveCount(100);
      await retry.press('Enter');
      await expect(entries).toHaveCount(200);
      await expect(earlier).toBeFocused();
      await pool.query('DELETE FROM room_messages WHERE room_id=$1 AND id=$2', [roomId,roomId+'-m-2']);
      const conflict = page.waitForResponse(res => res.status()===409 && res.url().startsWith(taskUrl+'?') &&
        new URL(res.url()).searchParams.get('view')==='history');
      await earlier.press('Enter');
      await conflict;
      await expect(entries).toHaveCount(100);
      await expect(entries.first()).toContainText('Station 102');
      await earlier.press('Enter');
      await expect(earlier).toHaveCount(0);
      await expect(history.getByRole('heading')).toBeFocused();
      await expect(history.locator('article p')).toHaveText(
        Array.from({length:201}, (_,i)=>i+1).filter(n=>n!==2).map(n=>'Station '+n));
      expect(anchors).toEqual([102,102,2,102].map(n=>roomId+'-m-'+n));
    } finally { await pool.end(); }
  });

  test('shows newest task results first and retries the same older page after an insertion', async ({page}) => {
    const {headers, roomId, turnId, noticeId} = await prepare(page, false);
    const clientId = headers['X-Client-Id'];
    const {pool, store} = openReviewStore();
    const insert = (start: number, end: number) => pool.query(`
      INSERT INTO personal_agent_results
        (id,client_id,room_id,turn_id,kind,title,summary,filename,mime_type,byte_size,object_key,created_at)
      SELECT $1 || '-' || n, $2, $1, $3, 'plan', 'Route ' || n, '', 'plan.md', 'text/markdown', 16,
        $1 || '/' || n, '2026-12-01 12:00Z'::timestamptz + n * interval '1 second'
      FROM generate_series($4::int, $5::int) n`, [roomId,clientId,turnId,start,end]);
    try {
      await insert(1, 11);
      await store.savePersonalAgentNotification({id:noticeId, clientId, eventKey:noticeId, roomId,
        kind:'task_complete', title, body:'Routes ready', createdAt:new Date().toISOString()});
      await page.setViewportSize({width:320, height:660});
      await page.goto(`/?personal=1&notification=${encodeURIComponent(noticeId)}`);
      const dialog = page.getByRole('dialog', {name:title, exact:true});
      const cards = dialog.getByTestId('personal-result-card');
      await expect(cards).toHaveCount(10);
      await expect(cards.first().getByRole('heading')).toHaveText('Route 11');
      await insert(12, 12);
      const anchors: string[] = [];
      await page.route('**/api/personal-agent/results?*', route => {
        const anchor = new URL(route.request().url()).searchParams.get('beforeId');
        if (anchor) {
          anchors.push(anchor);
          if (anchors.length === 1) return route.fulfill({status:503, json:{error:'Offline'}});
        }
        return route.continue();
      });
      await dialog.getByRole('button', {name:'More results', exact:true}).press('Enter');
      const retry = dialog.getByRole('button', {name:'Retry', exact:true});
      await expect(retry).toBeFocused();
      await expect(cards).toHaveCount(10);
      await retry.press('Enter');
      await expect(cards).toHaveCount(11);
      await expect(cards.last().getByRole('button', {name:'Open', exact:true})).toBeFocused();
      await expect(cards.getByRole('heading')).toHaveText(Array.from({length:11}, (_, i) => 'Route ' + (11-i)));
      expect(anchors).toEqual([roomId+'-2', roomId+'-2']);
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    } finally { await pool.end(); }
  });

  test('opens a live service worker message once without replacing a mobile draft', async ({page, context}) => {
    const {noticeId} = await prepare(page);
    await page.setViewportSize({width: 390, height: 844});
    const editor = page.getByTestId('message-editor');
    await editor.fill('Keep this on the phone');
    await editor.focus();
    const before = page.url();
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    const worker = context.serviceWorkers().find(item => item.url().endsWith('/sw.js'))!;
    const deliver = (notification = noticeId) => worker.evaluate(async id => {
      const scope = self as unknown as ServiceWorkerGlobalScope;
      const [tab] = await scope.clients.matchAll({type: 'window', includeUncontrolled: true});
      const channel = new MessageChannel();
      const received = new Promise(resolve => {
        channel.port1.onmessage = event => resolve(event.data);
        setTimeout(() => resolve('no receiver'), 3000);
      });
      tab.postMessage({type: 'personal_agent_notification', notificationId: id}, [channel.port2]);
      return received;
    }, notification);
    expect(await deliver()).toBe('accepted');
    const dialog = page.getByRole('dialog', {name: title, exact: true});
    await expect(dialog.getByRole('heading', { name: question })).toBeVisible();
    await dialog.getByLabel('Your answer', {exact: true}).first().fill('Local answer');
    expect(await deliver()).toBe('accepted');
    const other = 'task:' + randomUUID();
    // A second click can finish focusing this tab after the first form opens.
    expect(await deliver(other)).toBe('busy');
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(dialog.getByLabel('Your answer', {exact: true}).first()).toHaveValue('Local answer');
    await dialog.getByRole('button', {name: 'Close', exact: true}).click();
    await expect(editor).toHaveText('Keep this on the phone');
    await expect(editor).toBeFocused();
    expect(page.url()).toBe(before);
    expect(await deliver(other)).toBe('accepted');
    await expect(page.getByText('This item is no longer available.', {exact:true})).toBeVisible();
  });

  test('opens a room notification elsewhere until the pending answer is closed', async ({page,context,request}) => {
    const {headers} = await prepare(page);
    const room = await request.post(`${serverURL}/api/clients/${headers['X-Client-Id']}/rooms`, {
      headers, data: {name:'Ride planning', type:'chat', description:''},
    });
    expect(room.ok()).toBe(true);
    const url = `/?room=${encodeURIComponent((await room.json()).id)}`;
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    await page.goto('/?personal=1');
    await page.getByRole('button',{name:'Updates for you',exact:true}).click();
    await page.getByTestId('personal-pending-item').filter({hasText:question}).click();
    const dialog = page.getByRole('dialog',{name:title,exact:true});
    const draft = dialog.getByRole('textbox');
    await draft.fill('Union Station');

    const worker = context.serviceWorkers().find(item => item.url().endsWith('/sw.js'))!;
    const clickRoom = () => worker.evaluate(async path => {
      // Emulate the OS click and window activation. Keep the real worker, ports and navigation.
      const scope = self as unknown as ServiceWorkerGlobalScope & {WindowClient:{prototype:WindowClient}};
      const opened: string[] = [];
      scope.WindowClient.prototype.focus = async function() { return this; };
      scope.clients.openWindow = async url => { opened.push(String(url)); return null; };
      let done: Promise<unknown> | undefined;
      scope.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification:{data:{url:path}, close() {}},
        waitUntil(promise: Promise<unknown>) { done = promise; },
      }));
      await done;
      return opened;
    }, url);
    expect(await clickRoom()).toEqual([new URL(url,page.url()).href]);
    await expect(draft).toHaveValue('Union Station');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    expect(await clickRoom()).toEqual([]);
    await expect(page.getByRole('dialog').filter({hasText:'Ride planning'}).getByRole('button',{name:'Join',exact:true})).toBeVisible();
  });

  test('keeps a long update actionable when the home snapshot is behind', async ({page,request}) => {
    const heading = 'TrainBookingReference'.repeat(5);
    const {roomId,headers,noticeId} = await prepare(page, true, heading);
    await page.setViewportSize({width:320,height:568});
    const snapshot = await (await request.get(root,{headers,params:{clientId:headers['X-Client-Id']}})).json();
    snapshot.rooms = snapshot.rooms.filter((room: Room) => room.id !== roomId);
    await page.route(url=>url.pathname==='/api/personal-agent', route=>route.fulfill({json:snapshot}));
    const reads: string[] = [];
    page.on('request',req=>{
      if(req.method()==='POST' && req.url().endsWith(`/notifications/${encodeURIComponent(noticeId)}/read`)) reads.push(req.url());
    });
    await page.goto('/?personal=1');
    const bell = page.getByRole('button',{name:'Updates for you',exact:true});
    await bell.press('Enter');
    const card = page.getByTestId('personal-update-card').filter({hasText:heading});
    const badge = card.getByText('New',{exact:true});
    await expect(badge).toBeVisible();
    expect(await card.evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true);
    const view = card.getByRole('button',{name:'View task',exact:true});
    await expect(view).toBeVisible();
    await expectTouchHeight(view);
    await view.press('Enter');
    const task = page.getByRole('dialog',{name:title,exact:true});
    await expect(task.getByRole('heading',{name:question})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(bell).toBeFocused();
    await bell.press('Enter');
    await expect(card).toBeVisible();
    await expect(badge).toHaveCount(0);
    await expect(page.getByTestId('personal-pending-item')).toHaveCount(2);
    await view.press('Enter');
    await expect(task.getByRole('heading',{name:question})).toBeVisible();
    expect(reads).toHaveLength(1);
  });

  test('does not open a task removed while marking the notification read', async ({page}) => {
    const {noticeId} = await prepare(page);
    await page.goto('/?personal=1');
    await page.getByRole('button',{name:'Updates for you',exact:true}).click();
    const card = page.getByTestId('personal-update-card');
    await page.route(`${root}/notifications/${encodeURIComponent(noticeId)}/read`, async route=>{
      const response = await route.fetch();
      const body = await response.json();
      delete body.notification.roomId;
      await route.fulfill({response,json:body});
    });
    await card.getByRole('button',{name:'View task',exact:true}).click();
    await expect(card.getByText('Read',{exact:true})).toBeVisible();
    await expect(card.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('dialog',{name:title,exact:true})).toHaveCount(0);
  });

  test('submits only the chosen question from a narrow notification form', async ({page,request}) => {
    const {noticeId,roomId,headers} = await prepare(page);
    await page.setViewportSize({width:320,height:568});
    await page.goto(`/?personal=1&notification=${encodeURIComponent(noticeId)}`);
    const dialog = page.getByRole('dialog', {name:title,exact:true});
    const station = dialog.getByRole('form', {name:question,exact:true});
    const time = dialog.getByRole('form', {name:'What time?',exact:true});
    const draft = station.getByRole('textbox');
    await draft.fill('Union Station');
    const answer = time.getByRole('textbox');
    await answer.fill('   ');
    const submit = time.getByRole('button', {name:'Continue task',exact:true});
    await expectTouchHeight(submit);
    await submit.click();
    await expect(answer).toBeFocused();
    await expect(answer).toHaveAccessibleDescription('What time? Enter a value.');
    await answer.fill('8:00 am');
    await expect(answer).toHaveAccessibleDescription('What time?');
    expect(await dialog.evaluate(node=>node.scrollWidth <= node.clientWidth)).toBe(true);
    // press() skips actionability checks. Revalidation can disable the button as the sheet opens.
    await submit.click({trial:true});
    const sent = page.waitForResponse(response=>response.request().method()==='POST' &&
      response.url().startsWith(`${root}/tasks/${roomId}/inputs/`));
    await submit.press('Enter');
    expect((await sent).status()).toBe(200);
    await expect(time).toHaveCount(0);
    const receipt = dialog.locator('summary').filter({hasText:'What time?'});
    await expectTouchHeight(receipt);
    await receipt.click();
    await expect(dialog.getByTestId('personal-saved-answer').getByText('8:00 am',{exact:true})).toBeVisible();
    await expect(draft).toHaveValue('Union Station');
    const detail = await (await request.get(`${root}/tasks/${roomId}`,{headers})).json();
    expect(detail.requests.filter((row:{answeredAt?:string})=>row.answeredAt)).toEqual([
      expect.objectContaining({question:'What time?',answer:{text:'8:00 am',fields:{}}}),
    ]);
  });

  test('opens the current review from chat and distinguishes an operation already in progress', async ({page, request}) => {
    await page.setViewportSize({width: 320, height: 568});
    const {headers, roomId, turnId} = await prepare(page, false);
    const clientId = headers['X-Client-Id'];
    const review = await seedReview(clientId, {sourceRoomId: roomId, sourceTurnId: turnId});
    await page.reload();
    const editor = page.getByTestId('message-editor');
    await editor.fill('Draft in my main chat');
    const status = page.locator('header').getByRole('button', {name: 'Review · ' + title, exact: true});
    await status.press('Space');
    const dialog = page.getByRole('dialog', {name: title, exact: true});
    const reviewButton = dialog.getByRole('button', {name:'Review action', exact:true});
    await expect(reviewButton).toBeVisible();
    const read = async () => (await (await request.get(`${root}/actions/${review.id}`, {headers})).json()).action;
    const before = await read();
    expect(before.status).toBe('awaiting_review');

    // Simulate the other device taking the claim. No provider call or decision request.
    const {pool, store} = openReviewStore();
    try {
      expect(await store.claimPersonalGoogleAction(clientId, review.id, before.updatedAt, 'executing')).toBeTruthy();
    } finally { await pool.end(); }
    await expect(reviewButton).toHaveCount(0, {timeout: 10000});
    await expect(dialog.getByText('Executing', {exact:true}).first()).toBeVisible();
    await page.keyboard.press('Escape');
    const executing = page.locator('header').getByRole('button', {name: 'Executing · ' + title, exact:true});
    await expect(executing).toBeFocused();
    await expect(editor).toHaveText('Draft in my main chat');
    await executing.press('Enter');
    await expect(dialog.getByText('Executing', {exact:true}).first()).toBeVisible();
    await expect(reviewButton).toHaveCount(0);
    expect((await read()).status).toBe('executing');
  });

  test('keeps a partially filled answer while reviewing another action in the same task', async ({page, request}) => {
    const {headers, roomId, turnId, noticeId} = await prepare(page);
    const review = await seedReview(headers['X-Client-Id'], {sourceRoomId: roomId, sourceTurnId: turnId});
    await page.goto(`/?personal=1&notification=${encodeURIComponent(noticeId)}`);
    const dialog = page.getByRole('dialog', {name: title, exact: true});
    const answer = dialog.getByLabel('Your answer', {exact: true}).first();
    await answer.fill('An unfinished answer');
    await dialog.getByRole('button', {name: 'Review action', exact: true}).click();
    await expect(page.getByText('Private lunch details', {exact: true})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Decline', exact: true})).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(answer).toHaveValue('An unfinished answer');
    const action = await (await request.get(`${root}/actions/${review.id}`, {headers})).json();
    expect(action.action.status).toBe('awaiting_review');
  });

  test('updates an open question after a second device replies and keeps the unsent answer', async ({page, browser, context, request}) => {
    const {headers, roomId, requestId} = await prepare(page);
    const state = await context.storageState();
    for (const origin of state.origins) origin.localStorage = origin.localStorage.filter(item => item.name !== 'browserInstanceId');
    const second = await browser.newContext({storageState: state});
    try {
      const other = await second.newPage();
      await other.goto(new URL('/?personal=1', page.url()).href);
      const edit = async (tab: Page, text: string) => {
        await tab.getByRole('button', {name: 'Updates for you', exact: true}).click();
        await tab.getByTestId('personal-pending-item').filter({hasText: question}).click();
        await tab.getByLabel('Your answer', {exact: true}).fill(text);
      };
      await edit(other, 'Station on the phone');
      await edit(page, 'Station on the laptop');
      const sent = other.waitForResponse(`${root}/tasks/${roomId}/inputs/${requestId}`);
      await other.getByRole('button', {name: 'Continue task', exact: true}).click();
      expect((await sent).status()).toBe(200);
      await expect(page.getByTestId('personal-saved-answer')).toContainText('Station on the phone', {timeout: 4000});
      await expect(page.getByTestId('personal-answer-draft')).toContainText('Station on the laptop');
      await expect(page.getByRole('button', {name: 'Continue task', exact: true})).toHaveCount(0);
      const detail = await (await request.get(`${root}/tasks/${roomId}`, {headers})).json();
      expect(detail.requests.find((item: {id: string}) => item.id === requestId).answer.text).toBe('Station on the phone');
    } finally { await second.close(); }
  });

  test('reconciles unread state on reconnect and replaces an open review decided elsewhere', async ({page, context, request}) => {
    const {headers, noticeId} = await prepare(page);
    const {id, title: subject} = await seedReview(headers['X-Client-Id']);
    await page.getByRole('button', {name: 'Updates for you', exact: true}).click();
    const card = page.getByTestId('personal-update-card').filter({hasText: 'Train planning question'});
    const badge = card.getByText('New', {exact: true});
    await expect(badge).toBeVisible();
    await context.setOffline(true);
    try {
      const read = await request.post(`${root}/notifications/${encodeURIComponent(noticeId)}/read`, {headers});
      expect(read.status()).toBe(200);
      await expect(badge).toBeVisible();
    } finally { await context.setOffline(false); }
    await expect(badge).toHaveCount(0, {timeout: 6000});
    await expect(card).toBeVisible();
    const review = page.getByTestId('personal-pending-item').filter({hasText: subject});
    await review.click();
    await expect(page.getByRole('button', {name: 'Decline', exact: true})).toBeVisible();
    const action = (await (await request.get(`${root}/actions/${id}`, {headers})).json()).action;
    const decision = await request.post(`${root}/actions/${id}/decide`, {
      headers, data: {expectedUpdatedAt: action.updatedAt, decision: 'deny'},
    });
    expect(decision.status()).toBe(200);
    await expect(page.getByText('Declined; no changes made', {exact: true})).toBeVisible({timeout: 4000});
    await expect(page.getByRole('button', {name: 'Decline', exact: true})).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', {name: 'Close', exact: true}).last().click();
    await expect(review).toHaveCount(0);
  });
});

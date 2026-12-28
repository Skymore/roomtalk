// @vitest-environment node

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const origin = 'https://chat.example';
const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const tab = (path: string) => ({
  url: origin + path,
  focus: vi.fn(),
  navigate: vi.fn(),
  postMessage: vi.fn(),
});

const workerWith = (tabs: ReturnType<typeof tab>[]) => {
  const listeners = new Map<string, (event: unknown) => void>();
  const clients = { matchAll: async () => tabs, openWindow: vi.fn() };
  const registration = { showNotification: vi.fn() };
  const self = { addEventListener: listeners.set.bind(listeners), clients, location: { origin }, registration };
  runInNewContext(worker, { self, URL, MessageChannel, setTimeout, clearTimeout });
  return { listeners, clients, registration };
};

const clickNotification = async (tabs: ReturnType<typeof tab>[], url: string) => {
  const { listeners, clients } = workerWith(tabs);
  const waitUntil = vi.fn();
  listeners.get('notificationclick')!({ notification: { close: vi.fn(), data: { url } }, waitUntil });
  await waitUntil.mock.calls[0][0];
  return clients;
};

describe('opening a push notification', () => {
  const notificationId = 'task:123';
  const target = '/?personal=1&notification=task%3A123';

  it('retains the notification id and keeps separate updates in the same room distinct', async () => {
    const { listeners, registration } = workerWith([]);
    const waitUntil = vi.fn();
    listeners.get('push')!({ data: { json: () => ({
      type: 'personal_agent_update', notificationId, roomId: 'private', title: 'Update', url: target,
    }) }, waitUntil });
    await waitUntil.mock.calls[0][0];
    const options = registration.showNotification.mock.calls[0][1];
    expect(options.data).toMatchObject({ notificationId, url: target });
    expect(options.tag).toContain(notificationId);
  });

  it('delivers the id to one ready root page without navigating or sending it to published sites', async () => {
    const legacy = tab('/'), ready = tab('/?room=in-progress'), published = tab('/p/site/'), other = tab('/');
    for (const page of [ready, other]) {
      page.postMessage.mockImplementation((message, ports) => {
        if (message.type === 'personal_agent_notification_ready') ports[0].postMessage('accepted');
      });
    }
    const clients = await clickNotification([legacy, published, ready, other], target);
    const selected = [ready, other].filter(page => page.focus.mock.calls.length);
    expect(selected).toHaveLength(1);
    expect(selected[0].postMessage).toHaveBeenCalledWith({ type: 'personal_agent_notification', notificationId });
    expect([legacy, ready, other].flatMap(page => page.postMessage.mock.calls)
      .filter(([message]) => message.notificationId)).toHaveLength(1);
    for (const page of [legacy, ready, other, published]) expect(page.navigate).not.toHaveBeenCalled();
    expect(published.postMessage).not.toHaveBeenCalled();
    expect(legacy.focus).not.toHaveBeenCalled();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('opens the deep link when there is no ready page, preserving an older tab', async () => {
    const old = tab('/');
    const clients = await clickNotification([old], target);
    expect(old.navigate).not.toHaveBeenCalled();
    expect(old.focus).not.toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledWith(origin + target);
    expect((await clickNotification([], target)).openWindow).toHaveBeenCalledWith(origin + target);
  });

  it('prefers the recently focused tab for repeated personal clicks', async () => {
    const recent = tab('/'), other = tab('/?room=second');
    recent.postMessage.mockImplementation((message, ports) => {
      if (message.type === 'personal_agent_notification_ready') ports[0].postMessage('accepted');
    });
    await clickNotification([recent, other], target);
    await clickNotification([recent, other], target);
    expect(recent.focus).toHaveBeenCalledTimes(2);
    expect(other.postMessage).not.toHaveBeenCalled();
  });

  it('reuses the same notification without replacing a different open task and its form', async () => {
    const page = tab('/');
    page.postMessage.mockImplementation((message, ports) => {
      if (message.type === 'personal_agent_notification_ready') ports[0].postMessage({ open: notificationId });
    });
    const repeated = await clickNotification([page], target);
    expect(repeated.openWindow).not.toHaveBeenCalled();
    const different = target.replace('123', '456');
    const another = await clickNotification([page], different);
    expect(another.openWindow).toHaveBeenCalledWith(origin + different);
    expect(page.focus).toHaveBeenCalledOnce();
  });

  it('focuses an exact target before replacing another chat tab', async () => {
    const current = tab('/');
    const target = tab('/?room=2');
    const clients = await clickNotification([current, target], '/?room=2');
    expect(target.focus).toHaveBeenCalledOnce();
    expect(current.navigate).not.toHaveBeenCalled();
    expect(target.navigate).not.toHaveBeenCalled();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('leaves a published site alone when no chat tab is open', async () => {
    const published = tab('/p/site/');
    const clients = await clickNotification([published], '/?room=2');
    expect(published.navigate).not.toHaveBeenCalled();
    expect(published.focus).not.toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledWith(origin + '/?room=2');
  });

  it('reuses a chat tab for a different destination', async () => {
    const current = tab('/');
    const clients = await clickNotification([current], '/?personal=1&tab=activity');
    expect(current.focus).toHaveBeenCalledOnce();
    expect(current.navigate).toHaveBeenCalledWith(origin + '/?personal=1&tab=activity');
    expect(clients.openWindow).not.toHaveBeenCalled();
  });
});

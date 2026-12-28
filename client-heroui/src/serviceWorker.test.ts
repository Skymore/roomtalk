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
const ready = { confirm: true, open: null };
const probe = 'personal_agent_notification_ready';
const roomProbe = { type: 'room_navigation_ready' };
const roomPage = (reply = 'ready') => {
  const page = tab('/');
  page.postMessage.mockImplementation((_message, ports) => ports[0].postMessage(reply));
  return page;
};
const respond = (page: ReturnType<typeof tab>, delivery = 'accepted') => {
  page.postMessage.mockImplementation((message, ports) => {
    ports[0].postMessage(message.type === probe ? ready : delivery);
  });
};

const workerWith = (tabs: ReturnType<typeof tab>[]) => {
  const listeners = new Map<string, (event: unknown) => void>();
  const clients = { matchAll: async () => tabs, openWindow: vi.fn() };
  const registration = { showNotification: vi.fn() };
  const self = { addEventListener: listeners.set.bind(listeners), clients, location: { origin }, registration };
  runInNewContext(worker, { self, URL, MessageChannel, setTimeout, clearTimeout });
  return { listeners, clients, registration };
};

const click = async ({ listeners, clients }: ReturnType<typeof workerWith>, url: string) => {
  const waitUntil = vi.fn();
  listeners.get('notificationclick')!({ notification: { close: vi.fn(), data: { url } }, waitUntil });
  await waitUntil.mock.calls[0][0];
  return clients;
};
const clickNotification = (tabs: ReturnType<typeof tab>[], url: string) => click(workerWith(tabs), url);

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
    const legacy = tab('/'), current = tab('/?room=in-progress'), published = tab('/p/site/'), other = tab('/');
    legacy.postMessage.mockImplementation((_message, ports) => ports[0].postMessage('accepted'));
    respond(current);
    respond(other);
    const clients = await clickNotification([legacy, published, current, other], target);
    const selected = [current, other].filter(page => page.focus.mock.calls.length);
    expect(selected).toHaveLength(1);
    expect(selected[0].postMessage).toHaveBeenCalledWith({ type: 'personal_agent_notification', notificationId }, [expect.any(MessagePort)]);
    expect([legacy, current, other].flatMap(page => page.postMessage.mock.calls)
      .filter(([message]) => message.notificationId)).toHaveLength(1);
    for (const page of [legacy, current, other, published]) expect(page.navigate).not.toHaveBeenCalled();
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
    respond(recent);
    const worker = workerWith([recent, other]);
    await Promise.all([click(worker, target), click(worker, target)]);
    expect(recent.focus).toHaveBeenCalledOnce();
    await click(worker, target);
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
    expect(page.postMessage.mock.calls.every(([message]) => message.type === probe)).toBe(true);
  });

  it.each(['accepted', { open: 'task:456' }])('checks again if an old page closed or switched tasks during focus (%j)', async reply => {
    const page = tab('/');
    page.postMessage.mockImplementationOnce((_message, ports) => ports[0].postMessage({ open: notificationId }))
      .mockImplementationOnce((_message, ports) => ports[0].postMessage(reply));
    const clients = await clickNotification([page], target);
    expect(page.focus).toHaveBeenCalledOnce();
    expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith(origin + target);
    expect(page.postMessage.mock.calls.map(([message]) => message.type)).toEqual([probe, probe]);
  });

  it('routes a second click elsewhere if the page claimed a different task during focus', async () => {
    const page = tab('/');
    const worker = workerWith([page]);
    let opened: string | undefined;
    page.postMessage.mockImplementation((message, ports) => {
      if (message.type === probe) {
        ports[0].postMessage({ confirm: true, open: opened });
        return;
      }
      opened ||= message.notificationId;
      ports[0].postMessage(opened === message.notificationId ? 'accepted' : 'busy');
    });
    let release!: () => void;
    page.focus.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const first = click(worker, target);
    await vi.waitFor(() => expect(page.focus).toHaveBeenCalledOnce());
    const different = target.replace('123', '456');
    await click(worker, different);
    release();
    await first;
    expect(opened).toBe('task:456');
    expect(worker.clients.openWindow).toHaveBeenCalledExactlyOnceWith(origin + target);
    expect(page.navigate).not.toHaveBeenCalled();
  });

  it('uses another available window after a focus failure or an explicit refusal', async () => {
    const closed = tab('/'), busy = tab('/'), other = tab('/');
    respond(closed);
    closed.focus.mockRejectedValue(new Error('closed'));
    respond(busy, 'busy');
    respond(other);
    const clients = await clickNotification([closed, busy, other], target);
    expect(closed.postMessage).toHaveBeenCalledOnce();
    expect(busy.focus).toHaveBeenCalledOnce();
    expect(other.postMessage).toHaveBeenCalledWith({ type: 'personal_agent_notification', notificationId }, [expect.any(MessagePort)]);
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('does not redeliver after a missing acknowledgement for an already sent target', async () => {
    const page = tab('/'), other = tab('/');
    respond(other);
    page.postMessage.mockImplementation((message, ports) => {
      if (message.type === probe) ports[0].postMessage(ready);
    });
    const clients = await clickNotification([page, other], target);
    expect(page.postMessage).toHaveBeenCalledTimes(2);
    expect(other.postMessage).not.toHaveBeenCalled();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('focuses an exact target before replacing another chat tab', async () => {
    const current = tab('/');
    const target = tab('/?room=2');
    const clients = await clickNotification([current, target], '/?room=2');
    expect(target.focus).toHaveBeenCalledOnce();
    expect(target.postMessage).not.toHaveBeenCalled();
    expect(current.postMessage).not.toHaveBeenCalled();
    expect(current.navigate).not.toHaveBeenCalled();
    expect(target.navigate).not.toHaveBeenCalled();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('checks the page again after focus and leaves a newly opened task alone', async () => {
    const first = roomPage(), other = roomPage();
    first.focus.mockImplementation(() => {
      first.postMessage.mockImplementation((_message, ports) => ports[0].postMessage('busy'));
    });
    const clients = await clickNotification([first, other], '/?room=2');
    for (const page of [first, other]) {
      expect(page.postMessage.mock.calls.map(([message]) => message)).toEqual([roomProbe, roomProbe]);
      expect(page.postMessage.mock.invocationCallOrder[0]).toBeLessThan(page.focus.mock.invocationCallOrder[0]);
      expect(page.postMessage.mock.invocationCallOrder[1]).toBeGreaterThan(page.focus.mock.invocationCallOrder[0]);
    }
    expect(first.navigate).not.toHaveBeenCalled();
    expect(other.navigate).toHaveBeenCalledExactlyOnceWith(origin + '/?room=2');
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it('opens the room separately when no page confirms, including an old or silent page', async () => {
    const pages = [roomPage('busy'), roomPage('accepted'), tab('/'), tab('/p/site/')];
    const clients = await clickNotification(pages, '/?room=2');
    for (const page of pages) {
      expect(page.navigate).not.toHaveBeenCalled();
      expect(page.focus).not.toHaveBeenCalled();
    }
    expect(pages.at(-1)!.postMessage).not.toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith(origin + '/?room=2');
  });

  it('skips closing windows without losing the original room link', async () => {
    const exact = tab('/?room=2'), closed = roomPage(), last = roomPage();
    exact.focus.mockRejectedValue(new Error('closed'));
    closed.navigate.mockRejectedValue(new Error('closed'));
    last.focus.mockRejectedValue(new Error('closed'));
    const clients = await clickNotification([closed, exact, last], '/?room=2');
    expect(exact.focus).toHaveBeenCalledOnce();
    expect(closed.navigate).toHaveBeenCalledExactlyOnceWith(origin + '/?room=2');
    expect(last.navigate).not.toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith(origin + '/?room=2');
  });

  it('does not navigate when focus succeeds but the second check times out', async () => {
    const page = tab('/');
    page.postMessage.mockImplementationOnce((_message, ports) => ports[0].postMessage('ready'));
    const clients = await clickNotification([page], '/?room=2');
    expect(page.focus).toHaveBeenCalledOnce();
    expect(page.navigate).not.toHaveBeenCalled();
    expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith(origin + '/?room=2');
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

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
});

const clickNotification = async (tabs: ReturnType<typeof tab>[], url: string) => {
  const listeners = new Map<string, (event: unknown) => void>();
  const clients = { matchAll: async () => tabs, openWindow: vi.fn() };
  const self = { addEventListener: listeners.set.bind(listeners), clients, location: { origin } };
  runInNewContext(worker, { self, URL });
  const waitUntil = vi.fn();
  listeners.get('notificationclick')!({ notification: { close: vi.fn(), data: { url } }, waitUntil });
  await waitUntil.mock.calls[0][0];
  return clients;
};

describe('opening a push notification', () => {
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

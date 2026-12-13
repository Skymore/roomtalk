// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./socket', () => ({
  apiPath: (path: string) => path,
  browserInstanceId: 'browser-1',
  getClientAuthToken: () => 'auth-token-1',
  getCurrentClientId: () => 'client-1',
  withClientAuthBody: (body: Record<string, unknown>) => ({ ...body, clientAuthToken: 'auth-token-1' }),
}));

const setNavigatorValue = (key: keyof Navigator, value: unknown) => {
  Object.defineProperty(navigator, key, {
    value,
    configurable: true,
  });
};

const setStandaloneMode = (matches: boolean) => {
  Object.defineProperty(window, 'matchMedia', {
    value: vi.fn(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    configurable: true,
  });
};

describe('push notification platform detection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setNavigatorValue('userAgent', 'Mozilla/5.0');
    setNavigatorValue('platform', 'MacIntel');
    setNavigatorValue('maxTouchPoints', 0);
    setStandaloneMode(false);
    delete (window as any).PushManager;
    delete (window as any).Notification;
  });

  it('requires iOS users to install the Home Screen web app before enabling push', async () => {
    setNavigatorValue('userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    setNavigatorValue('platform', 'iPhone');
    setNavigatorValue('maxTouchPoints', 5);

    const { getPushNotificationStatus } = await import('./pushNotifications');

    await expect(getPushNotificationStatus()).resolves.toBe('ios-install-required');
  });

  it('continues to run normal support detection once iOS is standalone', async () => {
    setNavigatorValue('userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
    setNavigatorValue('platform', 'iPhone');
    setNavigatorValue('maxTouchPoints', 5);
    setStandaloneMode(true);

    const { getPushNotificationStatus } = await import('./pushNotifications');

    await expect(getPushNotificationStatus()).resolves.toBe('unsupported');
  });

});

describe('browser push subscriptions', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const setup = (existing = false) => {
    let active = existing;
    const subscription = {
      endpoint: 'https://push.example/device',
      unsubscribe: vi.fn(async () => { active = false; return true; }),
    };
    const pushManager = {
      getSubscription: async () => active ? subscription : null,
      subscribe: vi.fn(async () => { active = true; return subscription; }),
    };
    const register = vi.fn();
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0',
      serviceWorker: { getRegistration: async () => ({ pushManager }), register },
    });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission });
    const save = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      if (url === '/api/push/vapid-public-key') {
        return { ok: true, json: async () => ({ enabled: true, publicKey: 'AQID' }) };
      }
      return save(url, options);
    }));
    return { save, pushManager, subscription, register, requestPermission };
  };

  it('asks for permission directly on the enable gesture, before waiting for the network', async () => {
    const { enablePushNotifications } = await import('./pushNotifications');
    const { requestPermission, save } = setup();
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    save.mockResolvedValueOnce({ ok: true });
    const pending = enablePushNotifications();
    const promptedBeforeYield = requestPermission.mock.calls.length;
    await pending;
    expect(promptedBeforeYield).toBe(1);
  });

  it('uses the existing browser grant without asking again', async () => {
    const { enablePushNotifications } = await import('./pushNotifications');
    const { save, requestPermission } = setup();
    save.mockResolvedValueOnce({ ok: true });
    await enablePushNotifications();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it.each([false, true])('removes a local subscription on a failed registration request (existing: %s)', async existing => {
    const { enablePushNotifications, getPushNotificationStatus } = await import('./pushNotifications');
    const { save, pushManager, subscription } = setup(existing);
    const offline = new TypeError('Failed to fetch');
    save.mockRejectedValue(offline);

    await expect(enablePushNotifications()).rejects.toBe(offline);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(existing ? 0 : 1);
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    await expect(getPushNotificationStatus()).resolves.toBe('unsubscribed');
  });

  it('removes a subscription if the server rejects registration', async () => {
    const { enablePushNotifications, getPushNotificationStatus } = await import('./pushNotifications');
    const { save } = setup();
    save.mockResolvedValue({ ok: false, status: 503 });

    await expect(enablePushNotifications()).rejects.toThrow('Failed to save push notification subscription');
    await expect(getPushNotificationStatus()).resolves.toBe('unsubscribed');
  });

  it('rebinds the existing endpoint to the signed-in client without prompting or loading a new key', async () => {
    const { rebindExistingPushSubscription, getPushNotificationStatus } = await import('./pushNotifications');
    const { save, pushManager, subscription, requestPermission } = setup(true);
    save.mockResolvedValue({ ok: true });

    await rebindExistingPushSubscription();
    expect(fetch).toHaveBeenCalledOnce();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(save.mock.calls[0][1].body)).toMatchObject({
      clientId: 'client-1', clientAuthToken: 'auth-token-1', browserInstanceId: 'browser-1',
      subscription: { endpoint: subscription.endpoint },
    });
    await expect(getPushNotificationStatus()).resolves.toBe('subscribed');
  });

  it.each([false, true])('does not enable push on login when no subscription exists (worker: %s)', async hasWorker => {
    const { rebindExistingPushSubscription } = await import('./pushNotifications');
    const { pushManager, requestPermission, register } = setup();
    if (!hasWorker) vi.spyOn(navigator.serviceWorker, 'getRegistration').mockResolvedValueOnce(undefined);

    await rebindExistingPushSubscription();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('unsubscribes the previous account if reassignment fails', async () => {
    const { rebindExistingPushSubscription, getPushNotificationStatus } = await import('./pushNotifications');
    const { save, subscription } = setup(true);
    const offline = new TypeError('Failed to fetch');
    save.mockRejectedValue(offline);

    await expect(rebindExistingPushSubscription()).rejects.toBe(offline);
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    await expect(getPushNotificationStatus()).resolves.toBe('unsubscribed');
  });

  it('unsubscribes locally even if the delete request fails', async () => {
    const { disablePushNotifications, getPushNotificationStatus } = await import('./pushNotifications');
    const { save } = setup(true);
    save.mockRejectedValue(new TypeError('Failed to fetch'));

    await disablePushNotifications();
    expect(save).toHaveBeenCalledWith('/api/push/subscriptions', expect.objectContaining({ method: 'DELETE' }));
    await expect(getPushNotificationStatus()).resolves.toBe('unsubscribed');
  });
});

describe('room notification preferences', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads the current room mute preference with client authentication headers', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ roomId: 'room/1', muted: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { getRoomNotificationsMuted } = await import('./pushNotifications');

    await expect(getRoomNotificationsMuted('room/1')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room%2F1/notification-preference', {
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Id': 'client-1',
        'X-Client-Auth-Token': 'auth-token-1',
      },
    });
  });

  it('persists a room mute preference for the current client', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ roomId: 'room-1', muted: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { setRoomNotificationsMuted } = await import('./pushNotifications');

    await expect(setRoomNotificationsMuted('room-1', true)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms/room-1/notification-preference', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Id': 'client-1',
        'X-Client-Auth-Token': 'auth-token-1',
      },
      body: JSON.stringify({ clientId: 'client-1', muted: true, clientAuthToken: 'auth-token-1' }),
    });
  });
});

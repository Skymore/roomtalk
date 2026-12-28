self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try {
      payload = event.data ? event.data.json() : {};
    } catch {
      payload = {};
    }

    const title = typeof payload.title === 'string' && payload.title
      ? payload.title
      : 'RoomTalk';
    const body = typeof payload.body === 'string'
      ? payload.body
      : 'New message';
    const roomId = typeof payload.roomId === 'string' ? payload.roomId : '';
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    const notificationId = payload.type === 'personal_agent_update' && typeof payload.notificationId === 'string'
      ? payload.notificationId : '';
    const url = typeof payload.url === 'string' && payload.url ? payload.url : '/';

    await self.registration.showNotification(title, {
      body,
      icon: '/roomtalk-logo.svg',
      badge: '/roomtalk-logo.svg',
      tag: notificationId ? `personal-agent-${notificationId}` : roomId ? `room-message-${roomId}` : undefined,
      renotify: Boolean(roomId),
      data: { url, roomId, messageId, ...(notificationId ? { notificationId } : {}) },
    });
  })());
});

const askPage = (client, message) => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel();
  const timer = setTimeout(() => finish(undefined), 500);
  function finish(reply) {
    clearTimeout(timer);
    port1.close();
    resolve(reply);
  }
  port1.onmessage = event => finish(event.data);
  try {
    client.postMessage(message, [port2]);
  } catch {
    finish('busy');
  }
});

// Probe without sending a target. Old pages cannot refuse a conflicting
// delivery after focus, so only reuse those already showing this notification.
const probePage = client => askPage(client, { type: 'personal_agent_notification_ready', confirm: true });
const deliver = async (client, reply, notificationId) => {
  const same = reply?.open === notificationId;
  const idle = reply?.confirm && !reply.open;
  if (!same && !idle) return false;
  try {
    await client.focus();
  } catch {
    return false;
  }
  if (!reply.confirm) {
    // The old page may have closed or changed dialogs while gaining focus.
    const current = await probePage(client);
    return current === undefined || current?.open === notificationId;
  }
  const result = await askPage(client, { type: 'personal_agent_notification', notificationId });
  // A timed-out acknowledgement may still mean the form is open. Only
  // dispatch elsewhere when we know the target was not accepted.
  return result !== 'busy';
};

const canNavigate = async page => (await askPage(page, { type: 'room_navigation_ready' })) === 'ready';

const openRoom = async (pages, href) => {
  for (const page of pages) {
    if (page.url !== href) continue;
    try {
      await page.focus();
      return;
    } catch {
      // The matching tab closed since matchAll.
    }
  }

  const candidates = pages.filter(page => page.url !== href && 'navigate' in page);
  const ready = await Promise.all(candidates.map(canNavigate));
  for (const [index, page] of candidates.entries()) {
    if (!ready[index]) continue;
    try {
      await page.focus();
      // A task may have opened while focus was pending. Navigation unloads
      // the whole page, so require a fresh confirmation even on the first tab.
      if (!await canNavigate(page)) continue;
      await page.navigate(href);
      return;
    } catch {
      // A closing tab may reject either focus or navigation.
    }
  }
  return self.clients.openWindow(href);
};

const openNotification = async (targetUrl, notificationId) => {
  const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  // Published sites also live on this origin. Only reuse RoomTalk tabs.
  const chatWindows = windowClients.filter(client => {
    const url = new URL(client.url);
    return url.origin === targetUrl.origin && url.pathname === '/' && 'focus' in client;
  });
  if (notificationId) {
    // Keep matchAll's focus order. Probe backups in parallel, but only send
    // the notification to one page at a time.
    const [recent, ...others] = chatWindows;
    if (recent && await deliver(recent, await probePage(recent), notificationId)) return;
    const replies = await Promise.all(others.map(probePage));
    for (const [index, page] of others.entries()) {
      if (await deliver(page, replies[index], notificationId)) return;
    }
    return self.clients.openWindow(targetUrl.href);
  }

  if (targetUrl.origin === self.location.origin && targetUrl.pathname === '/' && targetUrl.searchParams.get('room')) {
    return openRoom(chatWindows, targetUrl.href);
  }
  const client = chatWindows.find(tab => tab.url === targetUrl.href) || chatWindows[0];
  if (!client) return self.clients.openWindow(targetUrl.href);
  await client.focus();
  if ('navigate' in client && client.url !== targetUrl.href) await client.navigate(targetUrl.href);
};

const pendingClicks = new Map();
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  const id = url.origin === self.location.origin && url.pathname === '/' &&
    url.searchParams.get('personal') === '1' && url.searchParams.get('notification');
  if (!id) {
    event.waitUntil(openNotification(url));
    return;
  }
  if (!pendingClicks.has(id)) {
    pendingClicks.set(id, openNotification(url, id).finally(() => pendingClicks.delete(id)));
  }
  event.waitUntil(pendingClicks.get(id));
});

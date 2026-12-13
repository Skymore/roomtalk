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
    const url = typeof payload.url === 'string' && payload.url ? payload.url : '/';

    await self.registration.showNotification(title, {
      body,
      icon: '/roomtalk-logo.svg',
      badge: '/roomtalk-logo.svg',
      tag: roomId ? `room-message-${roomId}` : undefined,
      renotify: Boolean(roomId),
      data: { url, roomId, messageId },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const targetUrl = new URL(event.notification.data?.url || '/', self.location.origin);
    const windowClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    // Published sites also live on this origin. Only reuse RoomTalk tabs.
    const chatWindows = windowClients.filter(client => {
      const url = new URL(client.url);
      return url.origin === targetUrl.origin && url.pathname === '/' && 'focus' in client;
    });
    const client = chatWindows.find(tab => tab.url === targetUrl.href) || chatWindows[0];
    if (client) {
      await client.focus();
      if ('navigate' in client && client.url !== targetUrl.href) {
        await client.navigate(targetUrl.href);
      }
      return;
    }

    await self.clients.openWindow(targetUrl.href);
  })());
});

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

// A newly activated worker can control tabs running the old app. Probe without
// sending the target so that a late response cannot open a second dialog.
const readyPersonalPage = (client, notificationId) => new Promise((resolve, reject) => {
  const channel = new MessageChannel();
  const timer = setTimeout(() => {
    channel.port1.close();
    reject();
  }, 500);
  channel.port1.onmessage = event => {
    clearTimeout(timer);
    channel.port1.close();
    // A different notification may have a partially completed form.
    if (event.data === 'accepted' || event.data?.open === notificationId) resolve(client);
    else reject();
  };
  client.postMessage({ type: 'personal_agent_notification_ready' }, [channel.port2]);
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
    const notificationId = targetUrl.searchParams.get('notification');
    if (targetUrl.origin === self.location.origin && targetUrl.pathname === '/' &&
        targetUrl.searchParams.get('personal') === '1' && notificationId) {
      if (!chatWindows.length) return self.clients.openWindow(targetUrl.href);
      try {
        // matchAll lists the most recently focused tab first. Keep repeated
        // clicks on that tab when several RoomTalk pages are ready.
        const [recent, ...others] = chatWindows;
        const ready = await readyPersonalPage(recent, notificationId)
          .catch(() => Promise.any(others.map(page => readyPersonalPage(page, notificationId))));
        await ready.focus();
        ready.postMessage({ type: 'personal_agent_notification', notificationId });
      } catch {
        await self.clients.openWindow(targetUrl.href);
      }
      return;
    }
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

self.addEventListener('push', event => {
  const message = event.data?.json();
  if (!message) return;
  event.waitUntil(self.registration.showNotification('Everjoy Laundry', {
    body: 'You have a new laundry update.',
    tag: typeof message.id === 'string' ? message.id : 'laundry-update',
    icon: '/icons/icon-192.png',
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const destination = new URL('/#/inbox', self.location.origin).href;
  event.waitUntil((async () => {
    for (const window of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(window.url).origin !== self.location.origin) continue;
      await window.navigate(destination);
      return window.focus();
    }
    return self.clients.openWindow(destination);
  })());
});

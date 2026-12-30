// Shows an alert that arrives while the page is closed, and opens the page when it is tapped. Nothing else: no pages or data are stored.
const TEXTS = ['Something waits for you', 'Still waiting for you', 'This is a test alert'];
self.addEventListener('push', e => {
  let text = ''; try { text = e.data.text(); } catch { /* an empty message */ }
  e.waitUntil(self.registration.showNotification(TEXTS.includes(text) ? text : TEXTS[0], { tag: 'waiting', renotify: true, icon: '/icon-192.png' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(c => new URL(c.url).origin === self.location.origin), page = open.find(c => c.focused) ?? open[0];
    if (!page) return self.clients.openWindow('/');
    page.postMessage('waiting'); return page.focus();
  })());
});

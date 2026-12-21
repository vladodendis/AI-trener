// Upozornenia, ktoré prídu aj pri zatvorenej appke.
self.addEventListener('push', e => { const d = e.data?.json() ?? {}; e.waitUntil(self.registration.showNotification(d.title || 'AI tréner', { body: d.body, data: d.url, vibrate: [250, 100, 250, 100, 250] })); });
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(clients.matchAll({ type: 'window' }).then(w => (w[0] ? w[0].focus() : clients.openWindow(e.notification.data || '/')))); });

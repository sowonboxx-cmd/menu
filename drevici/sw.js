// Notifications de l'admin sur téléphone (Beltab, 11/12/2026) : réservations, messages, emails reçus.
// Pas de cache : ce fichier ne fait qu'afficher les notifications et ouvrir la bonne page au toucher.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data && e.data.text() }; }
  const icon = new URL('icon-512.png', self.registration.scope).href;
  // Pastille sur l'icône de l'app : nombre de nouveautés depuis la dernière ouverture de l'admin.
  if (d.badge && self.navigator && 'setAppBadge' in self.navigator) self.navigator.setAppBadge(d.badge).catch(() => {});
  e.waitUntil(self.registration.showNotification(d.title || 'Nouveau', {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon, badge: icon,
    data: { url: d.url || new URL('admin', self.registration.scope).href }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || new URL('admin', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if (/\/admin/.test(w.url)) { try { await w.focus(); await w.navigate(url); } catch (x) {} return; }
    await self.clients.openWindow(url);
  })());
});

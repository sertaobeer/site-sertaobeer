// v2027.01.01zb: notificações do aplicativo do cliente (/pedido). Separado dos avisos da loja (sw.js e sw-pedido.js). Não guarda nada em cache.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data.json(); } catch (_) { /* aviso sem texto */ }
  e.waitUntil(self.registration.showNotification(String(d.titulo || "Sertão Beer").slice(0, 80), { body: String(d.texto || "").slice(0, 300), icon: "/icones/icone-192.png", tag: d.tag || undefined }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => {
    const c = l.find((x) => new URL(x.url).pathname === "/pedido");
    return c ? c.focus() : self.clients.openWindow("/pedido");
  }));
});

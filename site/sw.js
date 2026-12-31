// Service worker mínimo: só para o navegador oferecer "Instalar aplicativo".
// Não guarda nada em cache: o site sempre usa os dados novos do servidor.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
// v2026.12.24a: notificação do "Pix a pagar" (enviada pelo _worker.js)
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) {}
  // site aberto: o quadro de "pago" aparece na hora, sem esperar a conferência de 3 em 3 minutos
  if (d.pago) e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => l.forEach((c) => c.postMessage({ pagoNovo: d.pago }))));
  e.waitUntil(self.registration.showNotification(d.titulo || "Contas a pagar", {
    body: d.texto || "Abra o painel para ver.",
    icon: d.pago ? "/icones/pago-192.png" : "/icones/icone-192.png",
    data: { url: d.url || "/#pix" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/#pix", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => {
    const c = l.find((x) => new URL(x.url).origin === self.location.origin);
    if (!c) return self.clients.openWindow(url);
    c.postMessage({ abrir: url.split("#")[1] || "pix" });
    return c.focus();
  }));
});

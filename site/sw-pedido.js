// v2026.12.31e: notificação do Windows quando chega pedido do QR Code, mesmo com o site atrás de outra janela ou fechado (Tálisson, 30/12).
// Separado do sw.js (Contas a pagar) para ligar um não mexer no outro. Não guarda nada em cache.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
const brl = (c) => "R$ " + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// janelas do painel (a página do cliente fica de fora), a que está na frente primeiro
async function janelas() {
  const l = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return l.filter((c) => !/^\/pedido/.test(new URL(c.url).pathname)).sort((a, b) => b.focused - a.focused);
}
// pergunta a uma janela aberta se ela tocou o toc-toc; sem resposta em 1,5 s, quem faz o som é o Windows
function tocou(c, p) {
  return new Promise((ok) => {
    const m = new MessageChannel();
    m.port1.onmessage = (e) => ok(e.data === true);
    setTimeout(() => ok(false), 1500);
    c.postMessage({ chegouPedido: p }, [m.port2]);
  });
}
self.addEventListener("push", (e) => {
  let p = null;
  try { p = e.data.json(); } catch (_) {}
  e.waitUntil((async () => {
    if (!p || (!p.pedido && !p.teste)) return self.registration.showNotification("Chegou um pedido", { body: "Abra o Vender para ver.", icon: "/icones/icone-192.png" });
    const l = await janelas();
    if (p.teste) {
      l.forEach((c) => c.postMessage({ testeChegou: p.teste }));
      return self.registration.showNotification("Teste do aviso de pedido", { body: "Deu certo. Os pedidos do QR Code aparecem aqui.", icon: "/icones/icone-192.png", tag: "qr-teste-" + p.teste, requireInteraction: true });
    }
    const som = l.length ? await tocou(l[0], p) : false;
    // aparece sempre, com o site na frente ou não (Tálisson, 30/12). Se a própria página já mostrou este pedido, não repete
    if ((await self.registration.getNotifications({ tag: "qr-" + p.pedido })).length) return;
    return self.registration.showNotification("Chegou um pedido: " + p.cliente, { body: p.un + (p.un === 1 ? " item, " : " itens, ") + brl(p.centavos) + ". Clique para abrir.", icon: "/icones/icone-192.png", tag: "qr-" + p.pedido, requireInteraction: true, silent: som, data: { id: p.pedido } });
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const id = (e.notification.data || {}).id;
  e.waitUntil((async () => {
    const c = (await janelas())[0];
    if (!c) return self.clients.openWindow("/#pedido-" + (id || 0));
    if (id) c.postMessage({ abrirPedido: id });
    return c.focus();
  })());
});

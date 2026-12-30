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
const texto = (p) => p.un + (p.un === 1 ? " item, " : " itens, ") + brl(p.centavos);
// o mesmo quadro amarelo do site, desenhado para caber na notificação do Windows (Tálisson, 30/12). Sem o desenho, o aviso sai só com o texto
async function quadro(p) {
  try {
    const c = new OffscreenCanvas(728, 360), x = c.getContext("2d"), f = '"Segoe UI", Inter, system-ui, sans-serif';
    x.fillStyle = "#ffcc00"; x.fillRect(0, 0, 728, 360);
    x.fillStyle = "#0e0e10"; x.textBaseline = "alphabetic";
    x.font = "600 34px " + f; x.fillText("Chegou um pedido", 44, 82);
    let t = 104, nome = String(p.cliente);
    do { x.font = "800 " + t + "px " + f; } while (x.measureText(nome).width > 640 && (t -= 6) > 50);
    while (x.measureText(nome).width > 640) nome = nome.slice(0, -2).trimEnd() + "…";
    x.fillText(nome, 42, 198);
    x.font = "600 44px " + f; x.fillText(texto(p), 44, 290);
    const b = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
    let s = "";
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
    return "data:image/png;base64," + btoa(s);
  } catch (_) { return undefined; }
}
// aparece com outra tela na frente ou o site fechado. O pedido chega pelo Google e pela conferência da página: só o primeiro mostra
const indo = new Set();
async function mostra(p, som) {
  const tag = "qr-" + p.pedido;
  if (indo.has(tag)) return;
  indo.add(tag);
  try {
    if ((await self.registration.getNotifications({ tag })).length) return;
    const o = { body: texto(p) + ". Clique para abrir.", icon: "/icones/icone-192.png", tag, requireInteraction: true, silent: som, data: { id: p.teste ? 0 : p.pedido, teste: !!p.teste }, actions: [{ action: "abrir", title: p.teste ? "Fechar o teste" : "Abrir pedido" }] };
    const image = await quadro(p);
    if (image) o.image = image;
    await self.registration.showNotification("Chegou um pedido: " + p.cliente, o);
  } finally { indo.delete(tag); }
}
self.addEventListener("push", (e) => {
  let p = null;
  try { p = e.data.json(); } catch (_) {}
  e.waitUntil((async () => {
    // o teste chega igual a um pedido de verdade
    if (p && p.teste) p = { teste: p.teste, pedido: "teste-" + p.teste, cliente: "Cliente teste", un: 3, centavos: 1250 };
    if (!p || !p.pedido) return self.registration.showNotification("Chegou um pedido", { body: "Abra o Vender para ver.", icon: "/icones/icone-192.png" });
    const l = await janelas();
    const som = l.length ? await tocou(l[0], p) : false;
    if (som && l[0].focused && !p.teste) return; // com o site na frente, o quadro amarelo dele já está na tela e tocou
    return mostra(p, som);
  })());
});
// a página aberta viu o pedido antes do Google: pede o mesmo aviso
self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.mostra) e.waitUntil(mostra(d.mostra, !!d.som));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { id, teste } = e.notification.data || {};
  if (teste) return;
  e.waitUntil((async () => {
    const c = (await janelas())[0];
    if (!c) return self.clients.openWindow("/#pedido-" + (id || 0));
    if (id) c.postMessage({ abrirPedido: id });
    return c.focus();
  })());
});

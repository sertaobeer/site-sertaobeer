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
const texto = (p) => p.un + (p.un === 1 ? " item, " : " itens, ") + brl(p.centavos) + (p.forma ? ", " + p.forma : "");
// v2027.01.01n: os produtos, resumidos
const produtos = (p) => (p.itens || []).slice(0, 3).map((i) => i[2] + "x " + i[1]).join("\n") + (p.tipos > 3 ? "\ne mais " + (p.tipos - 3) + (p.tipos === 4 ? " produto" : " produtos") : "");
// o mesmo quadro amarelo do site, desenhado para caber na notificação do Windows (Tálisson, 30/12). Sem o desenho, o aviso sai só com o texto
async function quadro(p) {
  try {
    const c = new OffscreenCanvas(728, 360), x = c.getContext("2d"), f = '"Segoe UI", Inter, system-ui, sans-serif';
    x.fillStyle = "#ffcc00"; x.fillRect(0, 0, 728, 360);
    x.fillStyle = "#0e0e10"; x.textBaseline = "alphabetic";
    x.font = "600 34px " + f; x.fillText(p.alterou ? "O cliente alterou o pedido" : "Chegou um pedido", 44, 82);
    let t = 104, nome = String(p.cliente);
    do { x.font = "800 " + t + "px " + f; } while (x.measureText(nome).width > 640 && (t -= 6) > 50);
    while (x.measureText(nome).width > 640) nome = nome.slice(0, -2).trimEnd() + "…";
    x.fillText(nome, 42, 198);
    x.font = "600 44px " + f; x.fillText(texto(p), 44, 290, 640);
    const b = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
    let s = "";
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
    return "data:image/png;base64," + btoa(s);
  } catch (_) { return undefined; }
}
/* v2026.12.31q: no Windows 10 do caixa o aviso completo (quadro, botão, sem o som do Windows, fixo na tela) foi direto para a lista e não apareceu
   no canto; o simples apareceu. Então o normal é o simples, e o teste, com 4 avisos numerados, descobre o que este computador mostra e guarda aqui. */
const MODO = "/aviso-pedido/modo";
async function modo() {
  try { const r = await (await caches.open("aviso-pedido")).match(MODO); return r ? await r.json() : {}; } catch (_) { return {}; }
}
async function avisa(titulo, p, m, som, data) {
  const o = { body: texto(p) + (p.itens && p.itens.length ? "\n" + produtos(p) : ". Clique para abrir."), icon: "/icones/icone-192.png", data };
  if (m.quadro) { const image = await quadro(p); if (image) o.image = image; }
  if (m.mudo && som) o.silent = true;
  if (m.fixo) { o.requireInteraction = true; o.actions = [{ action: "abrir", title: "Abrir pedido" }]; }
  return self.registration.showNotification(titulo, o);
}
// sai sempre. O pedido chega pelo Google e pela conferência da página: só o primeiro mostra
const foi = new Set();
async function mostra(p, som) {
  if (p.cancelou) {
    // v2027.01.02z: Zé, iFood e a nossa plataforma. Chega pelo Google e pela página: só o primeiro mostra
    if (foi.has("c" + p.pedido)) return;
    foi.add("c" + p.pedido);
    const l = await self.registration.getNotifications();
    l.forEach((n) => { if ((n.data || {}).id === p.pedido) n.close(); });
    if (l.some((n) => (n.data || {}).cancelado === p.pedido)) return;
    const m = await modo();
    return self.registration.showNotification("Pedido cancelado, " + (p.canal || "nosso app"), {
      body: (p.cliente ? p.cliente + ", pedido " : "Pedido ") + (p.n || p.pedido) + ", " + brl(p.centavos) + "\n" + (p.quem || "O cliente cancelou"),
      icon: "/icones/icone-192.png", data: { cancelado: p.pedido }, ...(m.mudo && som ? { silent: true } : {}), ...(m.fixo ? { requireInteraction: true } : {}),
    });
  }
  if (foi.has(p.pedido)) return;
  foi.add(p.pedido);
  if ((await self.registration.getNotifications()).some((n) => (n.data || {}).id === p.pedido)) return;
  return avisa((p.alterou ? "Pedido alterado: " : p.entrega ? "Chegou uma entrega: " : "Chegou um pedido: ") + p.cliente, p, await modo(), som, { id: p.pedido });
}
const TESTES = [{}, { quadro: true }, { quadro: true, mudo: true }, { quadro: true, fixo: true }];
async function testa(id) {
  for (let i = 0; i < TESTES.length; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 8000));
    await avisa("Aviso " + (i + 1) + " de 4", { cliente: "Aviso " + (i + 1), un: 3, centavos: 1250 }, TESTES[i], true, { teste: id });
  }
}
self.addEventListener("push", (e) => {
  let p = null;
  try { p = e.data.json(); } catch (_) {}
  e.waitUntil((async () => {
    // v2026.12.31zl: conta ou Pix que o administrador acabou de pagar
    if (p && p.pago) {
      (await janelas()).forEach((c) => c.postMessage({ pagoNovo: p.pago }));
      return self.registration.showNotification(p.titulo, { body: p.texto, icon: "/icones/pago-192.png", data: { pago: p.pago } });
    }
    if (!p || (!p.pedido && !p.teste)) return self.registration.showNotification("Chegou um pedido", { body: "Abra o Vender para ver.", icon: "/icones/icone-192.png" });
    const l = await janelas();
    if (p.teste) { l.forEach((c) => c.postMessage({ testeChegou: p.teste })); return testa(p.teste); }
    // mostra SEMPRE, mesmo com o site na frente: o caixa tem dois monitores (Tálisson, 30/12)
    return mostra(p, l.length ? await tocou(l[0], p) : false);
  })());
});
// a página aberta viu o pedido antes do Google: pede o mesmo aviso
self.addEventListener("message", (e) => {
  const d = e.data || {};
  if (d.mostra) e.waitUntil(mostra(d.mostra, !!d.som));
  if (d.modo) e.waitUntil(caches.open("aviso-pedido").then((c) => c.put(MODO, new Response(JSON.stringify(d.modo)))));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { id, teste, pago } = e.notification.data || {};
  if (teste) return;
  e.waitUntil((async () => {
    const c = (await janelas())[0];
    if (!c) return self.clients.openWindow(pago ? "/#pagos" : "/#pedido-" + (id || 0));
    if (pago) c.postMessage({ abrir: "pagos" });
    if (id) c.postMessage({ abrirPedido: id });
    return c.focus();
  })());
});

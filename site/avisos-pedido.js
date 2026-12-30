/* Aviso de pedido novo do QR Code (v2026.12.31d, pedido do Tálisson, 30/12): só no computador, para quem pode vender.
   Mostra um quadro com o nome do cliente, toca o som e, ao clicar, abre o pedido no Vender. Com a permissão do navegador,
   avisa também com o site atrás de outra janela. Quem abriu ou fechou o aviso fica guardado neste computador. */
(function () {
  "use strict";
  var temMouse = window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!temMouse && screen.width < 1001) return;
  var K = "qr-aviso", som = new Audio("/sons/pedido.mp3"), mudo = false, aviso = "", lista = [], caixa = null, desenho = "", ocupado = false;
  som.preload = "auto";
  function esc(t) { return String(t || "").replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function sessao() { try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? g : null; } catch (e) { return null; } }
  // ate = último pedido que já tocou o som neste computador (só uma aba toca); vistos = avisos abertos ou fechados
  function le() { try { return JSON.parse(localStorage.getItem(K) || "null"); } catch (e) { return null; } }
  function grava(g) { try { localStorage.setItem(K, JSON.stringify(g)); } catch (e) { /* sem espaço */ } }
  function permissao() { return "Notification" in window ? Notification.permission : "denied"; }
  function toca() {
    som.currentTime = 0;
    return som.play().then(function () { mudo = false; }, function () { mudo = true; });
  }
  function texto(p) { return p.un + (p.un === 1 ? " item" : " itens") + ", " + brl(p.centavos); }
  function visto(id) {
    var g = le() || { ate: 0, vistos: [] };
    if (g.vistos.indexOf(id) < 0) g.vistos.push(id);
    g.vistos = g.vistos.slice(-60); grava(g); pinta();
  }
  function abre(id) {
    if (!window.venderAbrePedido || window.venderAbrePedido(id) === false) { aviso = "Termine ou cancele a venda aberta e clique de novo."; return pinta(); }
    aviso = ""; visto(id);
  }
  function pinta() {
    var g = le() || { vistos: [] }, l = lista.filter(function (p) { return g.vistos.indexOf(p.id) < 0; }), h = "";
    if (l.length) {
      h = l.slice(0, 3).map(function (p) {
        return '<div class="qa-c"><button type="button" class="qa-a" data-qa="' + p.id + '"><small>Chegou um pedido</small><b>' + esc(p.cliente) + "</b><span>" + texto(p) + '</span><em>Abrir pedido</em></button><button type="button" class="qa-x" data-qa-x="' + p.id + '" aria-label="Fechar o aviso de ' + esc(p.cliente) + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>';
      }).join("") + (l.length > 3 ? '<p class="qa-m">Mais ' + (l.length - 3) + " esperando no Vender</p>" : "") +
        (aviso ? '<p class="qa-m">' + aviso + "</p>" : mudo ? '<p class="qa-m">O navegador segurou o som. Clique em qualquer lugar da página para ligar.</p>' : "");
    }
    if (h === desenho) return;
    desenho = h;
    if (!caixa) { caixa = document.createElement("div"); caixa.className = "qa"; caixa.setAttribute("role", "status"); document.documentElement.appendChild(caixa); caixa.addEventListener("click", clique); }
    caixa.innerHTML = h;
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.qa) abre(Number(b.dataset.qa)); else if (b.dataset.qaX) { aviso = ""; visto(Number(b.dataset.qaX)); }
  }
  function foraDoSite(p) {
    if (permissao() !== "granted" || (!document.hidden && document.hasFocus())) return;
    try {
      var n = new Notification("Chegou um pedido: " + p.cliente, { body: texto(p) + ". Clique para abrir.", icon: "/icones/icone-192.png", tag: "qr-" + p.id, requireInteraction: true, silent: true });
      n.onclick = function () { window.focus(); n.close(); abre(p.id); };
    } catch (e) { /* o navegador não deixou: fica o som e o quadro */ }
  }
  function confere() {
    var s = sessao();
    if (!s || !document.body.classList.contains("vd-pode")) { lista = []; return pinta(); }
    if (ocupado) return;
    ocupado = true;
    fetch("/api/vender/novos", { headers: { "X-Sessao": encodeURIComponent(s.t) } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (r) {
      ocupado = false;
      if (!r) return;
      lista = r.pedidos;
      var g = le(), maior = lista.reduce(function (m, p) { return Math.max(m, p.id); }, 0);
      // primeira vez neste computador: o que já estava esperando não é novidade
      if (!g) { grava({ ate: maior, vistos: lista.map(function (p) { return p.id; }) }); return pinta(); }
      var novos = lista.filter(function (p) { return p.id > g.ate; });
      if (novos.length) { g.ate = maior; grava(g); toca().then(function () { pinta(); }); novos.forEach(foraDoSite); }
      if (!lista.length) aviso = "";
      pinta();
    }, function () { ocupado = false; });
  }
  window.pedidoVisto = visto;
  // linha na entrada do Vender: liga o aviso fora do site e serve para testar o som
  window.pedidoAviso = function () {
    return '<button class="vd-link qa-l" type="button" data-qa-liga>' + (permissao() === "default" ? "Ligar o aviso de pedido novo neste computador" : "Ouvir o som do aviso de pedido") + "</button>";
  };
  document.addEventListener("click", function (ev) {
    var b = ev.target.closest && ev.target.closest("[data-qa-liga]");
    if (b) {
      toca();
      if (permissao() === "default") Notification.requestPermission().then(function (p) { b.textContent = p === "granted" ? "Aviso ligado. Clique para ouvir o som" : "O navegador não deixou avisar fora do site. O som e o quadro continuam"; });
    } else if (mudo) toca().then(pinta);
  });
  window.addEventListener("storage", function (e) { if (e.key === K) pinta(); });
  var css = document.createElement("style");
  css.textContent =
    ".qa{position:fixed;bottom:22px;right:22px;z-index:2147483000;display:grid;gap:10px;width:330px;font-family:Inter,system-ui,sans-serif;color:#0e0e10}.qa:empty{display:none}" +
    ".qa-c{position:relative;border-radius:14px;background:#ffcc00;box-shadow:0 14px 40px rgba(14,14,16,.32);animation:qa .28s ease-out}@keyframes qa{from{transform:translateX(40px);opacity:0}}" +
    "@media (prefers-reduced-motion:reduce){.qa-c{animation:none}}" +
    ".qa-a{display:grid;gap:2px;width:100%;padding:16px 56px 16px 18px;border:0;border-radius:14px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}" +
    ".qa-a small{font-size:14px;font-weight:600}.qa-a b{font-size:28px;font-weight:800;letter-spacing:-.04em;line-height:1.1;overflow-wrap:anywhere}.qa-a span{font-size:15px;font-variant-numeric:tabular-nums}" +
    ".qa-a em{justify-self:start;margin-top:10px;padding:9px 14px;border-radius:8px;background:#0e0e10;color:#fff;font-style:normal;font-size:14px;font-weight:700}.qa-a:hover em{background:#33333a}" +
    ".qa-x{position:absolute;top:8px;right:8px;width:40px;height:40px;padding:0;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer}.qa-x:hover{background:rgba(14,14,16,.12)}.qa-x svg{display:block;width:22px;margin:auto;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round}" +
    ".qa button:focus-visible{outline:3px solid #0e0e10;outline-offset:2px}.qa-m{margin:0;padding:10px 14px;border-radius:10px;background:#0e0e10;color:#fff;font-size:14px;line-height:1.35}";
  document.head.appendChild(css);
  // o relógio fica num worker: com o site atrás do Linx, o navegador deixaria o relógio comum correr só uma vez por minuto
  try {
    var w = new Worker(URL.createObjectURL(new Blob(["setInterval(function(){postMessage(0)},10000)"], { type: "text/javascript" })));
    w.onmessage = confere;
  } catch (e) { setInterval(confere, 10000); }
  setTimeout(confere, 3000);
})();

/* v2026.12.30zl: no celular, arrastar o dedo da borda esquerda para o lado volta para a página ANTERIOR
   (pedido do Tálisson, 30/12). A página acompanha o dedo; soltou antes da hora, ela volta ao lugar.
   Não tem lógica própria: aciona os botões de voltar/fechar que já existem no site. */
(function () {
  "use strict";
  var BORDA = 32, DISTANCIA = 90, RAPIDO = 0.5; // px da borda, px para valer, px/ms (arrasto rápido vale a partir de 40px)
  var st = null, ocupado = false;
  function $(s, d) { return (d || document).querySelector(s); }
  function vis(e) { return !!(e && !e.hidden && e.getClientRects().length); }
  function clica(e) { return function () { e.click(); }; }

  // de qual página esta janela foi aberta (ex.: Fechar o turno > Registrar sangria): guarda o botão que abriu cada uma
  var clique = null, atual = null;
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("button, a");
    if (!b || !e.isTrusted && !b.id || /^btn-menu/.test(b.id)) return;
    // botão de dentro da janela que aciona um botão do menu: continua valendo como "de dentro"
    var eco = !e.isTrusted && clique && clique.dentro && Date.now() - clique.em < 60;
    clique = { id: /^btn-/.test(b.id) ? b.id : "", dentro: eco || !!b.closest("#modal"), em: Date.now() };
  }, true);
  new MutationObserver(function (l) {
    l.forEach(function (r) {
      r.addedNodes.forEach(function (n) {
        if (n.id !== "modal" || n === (atual && atual.el)) return;
        var c = clique && Date.now() - clique.em < 8000 ? clique : { id: "", dentro: false };
        atual = { el: n, id: c.id, antes: c.dentro && atual ? atual.id : "" };
      });
    });
  }).observe(document.body, { childList: true });

  // o que está na frente agora: { el: o que desliza (ou nada), ir: como voltar }
  function alvo() {
    var e;
    if (vis(e = $(".px-ver"))) return { el: e, ir: clica($("[data-px-fecha]", e)) };
    if (vis(e = $("#foto-ver"))) return { el: e, ir: clica(e) };
    if ((e = $("#menu")) && e.classList.contains("aberto")) return { ir: clica($("#btn-menu-fechar")) };
    if (vis(e = $("#turnos.aberto"))) return { ir: clica(document.body) };
    var m = $("#modal");
    if (m) {
      if (vis(e = $("#ld-folha", m))) return { ir: clica(e) };
      // passo anterior dentro da própria página
      e = ['[data-fs="voltar"]', "[data-px-nao]", "[data-cp-nao]", "[data-cp-aj-nao]", '[data-nf="voltar"]', "[data-vd-volta]", "[data-vd-inicio]:not(.primary)", '[data-vd-certeza="0"]']
        .map(function (s) { return $(s, m); }).filter(function (b) { return vis(b) && !b.disabled; })[0];
      if (e) return { el: $(".modal-box", m), ir: clica(e) };
      var antes = atual && atual.el === m && atual.antes;
      return { el: m, ir: function () {
        m.click(); // o mesmo que o botão "← Voltar" (alguns passos redesenham a página sem ele)
        var b = antes && !$("#modal") && document.getElementById(antes);
        clique = null;
        if (b) b.click();
      } };
    }
    if (vis(e = $("#cfg"))) return { el: e, ir: function () {
      if (history.state && history.state.aj) history.back(); // volta para onde a pessoa estava, não para o início
      else { var b = $('[data-act="voltar-inicio"]', e); if (b && vis(e)) b.click(); }
    } };
    if (vis(e = $("[data-pn-fecha]"))) return { ir: clica(e) };
    if (vis(e = $("[data-pn-fx]"))) return { ir: clica(e) }; // pesquisa de produtos aberta
    if (vis($(".pn"))) return null; // já está no início
    e = $("#turnos [data-painel]");
    return e ? { el: $("#main"), ir: function () { e.click(); window.scrollTo(0, 0); } } : null;
  }
  // tabela ou lista que já foi rolada para o lado: o dedo continua rolando ela
  function rolando(n) {
    for (; n && n.nodeType === 1 && n !== document.body; n = n.parentNode)
      if (n.scrollLeft > 0 && n.scrollWidth > n.clientWidth + 1) return true;
    return false;
  }
  function limpa(el) { if (el) { el.style.transition = el.style.transform = el.style.boxShadow = ""; } }

  document.addEventListener("touchstart", function (e) {
    if (st) { limpa(st.a.el); st = null; }
    if (ocupado || e.touches.length !== 1 || !matchMedia("(max-width: 1000px)").matches) return;
    var t = e.touches[0];
    if (t.clientX > BORDA || rolando(e.target)) return;
    var a = alvo();
    if (a) st = { a: a, x: t.clientX, y: t.clientY, t0: Date.now(), dx: 0, vai: false };
  }, { passive: true });
  document.addEventListener("touchmove", function (e) {
    if (!st) return;
    var t = e.touches[0], dx = t.clientX - st.x, dy = t.clientY - st.y;
    if (!st.vai) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (dx < 0 || Math.abs(dy) > dx) { st = null; return; } // está rolando a página
      st.vai = true;
    }
    if (e.cancelable) e.preventDefault();
    st.dx = Math.max(0, dx);
    var el = st.a.el;
    if (el) { el.style.transition = "none"; el.style.boxShadow = "-12px 0 30px rgba(14,14,16,.16)"; el.style.transform = "translateX(" + st.dx + "px)"; }
  }, { passive: false });
  document.addEventListener("touchend", function () {
    var s = st; st = null;
    if (!s || !s.vai) return;
    var el = s.a.el, vale = s.dx > DISTANCIA || (s.dx > 40 && s.dx / Math.max(1, Date.now() - s.t0) > RAPIDO);
    if (!el) { if (vale) s.a.ir(); return; }
    ocupado = true;
    el.style.transition = "transform .2s ease-out";
    el.style.transform = vale ? "translateX(100vw)" : "translateX(0)";
    setTimeout(function () {
      try { if (vale) s.a.ir(); } finally { setTimeout(function () { limpa(el); ocupado = false; }, vale ? 60 : 0); }
    }, 210);
  }, { passive: true });
  document.addEventListener("touchcancel", function () { if (st) limpa(st.a.el); st = null; }, { passive: true });
})();

/* Menu que abre ao passar o mouse + aplicativo instalável (PWA).
   Só navegação/visual: usa os mesmos botões do app.js (#btn-menu / #btn-menu-fechar). */
(function () {
  "use strict";
  var temMouse = window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches;
  var timer = null;
  function $(s) { return document.querySelector(s); }
  function aberto() { var m = $("#menu"); return !!(m && m.classList.contains("aberto")); }
  function abre() {
    clearTimeout(timer);
    var b = $("#btn-menu");
    if (!aberto() && b && !b.hidden) b.click();
  }
  function fechaDepois() {
    clearTimeout(timer);
    timer = setTimeout(function () {
      var f = $("#btn-menu-fechar");
      if (aberto() && f) f.click();
      var b = $("#btn-menu");
      if (b) b.blur();
    }, 380);
  }
  function liga() {
    var b = $("#btn-menu"), m = $("#menu");
    if (!b || !m) return;
    if (temMouse) {
      b.addEventListener("mouseenter", abre);
      b.addEventListener("mouseleave", fechaDepois);
      m.addEventListener("mouseenter", function () { clearTimeout(timer); });
      m.addEventListener("mouseleave", fechaDepois);
    }
    // instalar o aplicativo
    var pe = m.querySelector(".menu-pe");
    var bi = document.createElement("button");
    bi.type = "button";
    bi.className = "mi instalar";
    bi.id = "btn-instalar";
    bi.hidden = true;
    bi.innerHTML = '<span class="mi-ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 20h14"/></svg></span><span class="mi-t"><b>Instalar aplicativo</b><small>Ícone na área de trabalho / celular</small></span>';
    if (pe) pe.insertBefore(bi, pe.firstChild);
    var pedido = null;
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      pedido = e;
      bi.hidden = false;
    });
    window.addEventListener("appinstalled", function () { bi.hidden = true; pedido = null; });
    bi.addEventListener("click", function () {
      if (!pedido) return;
      pedido.prompt();
      pedido.userChoice.finally(function () { pedido = null; bi.hidden = true; });
    });
  }
  // v2026.12.29r: no computador a lista de turnos fica escondida e abre ao passar o mouse na borda esquerda.
  // Também abre com clique, toque ou teclado; fecha ao sair com o mouse, escolher um turno, clicar fora ou Esc.
  function ligaTurnos() {
    var a = $("#aba-turnos"), n = $("#turnos"), t = null;
    if (!a || !n) return;
    function mostra(sim) {
      clearTimeout(t);
      n.classList.toggle("aberto", sim);
      a.setAttribute("aria-expanded", String(sim));
    }
    function depois(sim, ms) {
      clearTimeout(t);
      t = setTimeout(function () { mostra(sim); }, ms);
    }
    function mouse(el, ev, f) {
      el.addEventListener(ev, function (e) { if (e.pointerType === "mouse") f(); });
    }
    mouse(a, "pointerenter", function () { depois(true, 90); });
    mouse(a, "pointerleave", function () { depois(false, 300); });
    mouse(n, "pointerenter", function () { clearTimeout(t); });
    mouse(n, "pointerleave", function () { depois(false, 300); });
    a.addEventListener("click", function (e) {
      mostra(true);
      var b = !e.detail && n.querySelector('[aria-current="true"], button'); // teclado: já entra na lista
      if (b) b.focus();
    });
    document.addEventListener("click", function (e) {
      if (!n.classList.contains("aberto") || a.contains(e.target)) return;
      var dentro = n.contains(e.target);
      if (!dentro || e.target.closest(".tbtn")) mostra(false);
    }, true);
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || !n.classList.contains("aberto")) return;
      mostra(false);
      a.focus();
    });
  }
  ligaTurnos();
  // janelas viram páginas: botão "Voltar" no alto e fecha a página atual antes de abrir outra
  function fechaPagina() {
    var m = document.getElementById("modal");
    if (m) m.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  function alturaTopo() {
    var t = document.querySelector(".top");
    if (t) document.documentElement.style.setProperty("--topo-h", t.offsetHeight + "px");
  }
  // v2026.12.31z: no celular, ícone de atualizar no alto (pedido do Tálisson, 31/12). Cada página diz em
  // window.pgAtualiza como ler os dados de novo; a tela principal recarrega o aplicativo inteiro.
  var IC_AT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg>';
  function poeAtualizar(bar, m) {
    var l = window.pgAtualiza || {}, k = Object.keys(l).filter(function (s) { return m.querySelector(s); })[0];
    if (!k) return;
    var st = document.createElement("span"), b = document.createElement("button");
    st.className = "pg-at-st";
    st.setAttribute("role", "status");
    b.type = "button";
    b.className = "pg-at";
    b.setAttribute("aria-label", "Atualizar");
    b.innerHTML = IC_AT;
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      if (b.disabled) return;
      b.disabled = true;
      st.textContent = "";
      var gira = new Promise(function (ok) { setTimeout(ok, 600); }); // tempo de a pessoa ver que girou
      Promise.resolve().then(l[k]).catch(function () { return "Não atualizou"; }).then(function (r) {
        return gira.then(function () { b.disabled = false; if (typeof r === "string") st.textContent = r; });
      });
    });
    bar.appendChild(st);
    bar.appendChild(b);
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-recarrega]");
    if (b) { b.disabled = true; location.reload(); }
  });
  // v2027.01.01y: menu escondido no computador (inicio.css). A marca fica na página porque o menu é redesenhado ao abrir um grupo, e com :hover ele piscava
  var raiz = document.documentElement;
  document.addEventListener("pointerover", function (e) { if (e.pointerType === "mouse") raiz.classList.toggle("menu-ab", !!(e.target.closest && e.target.closest(".pn-lado"))); });
  raiz.addEventListener("mouseleave", function () { raiz.classList.remove("menu-ab"); });
  function preparaPagina(m) {
    var box = m.querySelector(".modal-box");
    if (!box || box.querySelector(".pg-topo")) return;
    var bar = document.createElement("div");
    bar.className = "pg-topo";
    bar.innerHTML = '<button type="button" class="pg-voltar">← Voltar</button>';
    bar.firstChild.addEventListener("click", function (e) { e.stopPropagation(); fechaPagina(); });
    box.insertBefore(bar, box.firstChild);
    poeAtualizar(bar, m);
    m.scrollTop = 0;
    alturaTopo();
  }
  new MutationObserver(function (lista) {
    lista.forEach(function (r) {
      r.addedNodes.forEach(function (n) { if (n.id === "modal") preparaPagina(n); });
    });
  }).observe(document.body || document.documentElement, { childList: true });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("button, a");
    if (!b || !document.getElementById("modal")) return;
    if (b.id === "btn-menu" || b.closest("#modal")) return;
    if (b.closest("#menu") || b.closest(".top")) fechaPagina();
  }, true);
  window.addEventListener("resize", alturaTopo);
  window.addEventListener("load", alturaTopo);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", liga);
  else liga();
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", function () { navigator.serviceWorker.register("/sw.js").catch(function () {}); });
  }
})();

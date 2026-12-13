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
  // janelas viram páginas: botão "Voltar" no alto e fecha a página atual antes de abrir outra
  function fechaPagina() {
    var m = document.getElementById("modal");
    if (m) m.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  function alturaTopo() {
    var t = document.querySelector(".top");
    if (t) document.documentElement.style.setProperty("--topo-h", t.offsetHeight + "px");
  }
  function preparaPagina(m) {
    var box = m.querySelector(".modal-box");
    if (!box || box.querySelector(".pg-topo")) return;
    var bar = document.createElement("div");
    bar.className = "pg-topo";
    bar.innerHTML = '<button type="button" class="pg-voltar">← Voltar</button>';
    bar.firstChild.addEventListener("click", function (e) { e.stopPropagation(); fechaPagina(); });
    box.insertBefore(bar, box.firstChild);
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

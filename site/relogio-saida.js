/* Relógio redondo da saída do motoqueiro (v2027.01.01zp; Tálisson, 01/01): 10 min desde que o pedido chegou. O círculo esvazia e vai de verde para amarelo (5 min) e vermelho (2 min); passou do prazo, fica cheio e pisca.
   Usado no Vender, na aba App e no celular do motoqueiro: relogioSaida.html(chegou, "g") e relogioSaida.acerta(hora do servidor). */
(function () {
  "use strict";
  var LIM = 600000, VOLTA = 2 * Math.PI * 44, skew = 0;
  function estado(chegou) {
    var f = LIM - (Date.now() + skew - chegou), s = f > 0 ? Math.ceil(f / 1000) : Math.floor(-f / 1000), m = Math.floor(s / 60);
    f = Math.min(f, LIM);
    return { tx: f <= 0 && m > 59 ? "+" + Math.floor(m / 60) + "h" + ("0" + (m % 60)).slice(-2) : (f > 0 ? "" : "+") + Math.min(m, f > 0 ? 10 : m) + ":" + ("0" + (s % 60)).slice(-2), cor: f <= 0 ? "fim" : f <= 120000 ? "r" : f <= 300000 ? "y" : "", off: f <= 0 ? 0 : VOLTA * (1 - f / LIM), pe: f > 0 ? "para sair" : "atrasado", fala: f > 0 ? "Faltam " + Math.ceil(f / 60000) + " minutos para sair" : "Atrasado " + m + " minutos" };
  }
  function html(chegou, tam) {
    var e = estado(chegou);
    return '<span class="rlg ' + (tam || "") + " " + e.cor + '" data-rlg="' + chegou + '" role="img" aria-label="' + e.fala + '"><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="f" cx="50" cy="50" r="44"/><circle class="a" cx="50" cy="50" r="44" stroke-dasharray="' + VOLTA.toFixed(2) + '" stroke-dashoffset="' + e.off.toFixed(2) + '"/></svg><b>' + e.tx + "</b><small>" + e.pe + "</small></span>";
  }
  setInterval(function () {
    if (document.hidden) return;
    document.querySelectorAll("[data-rlg]").forEach(function (x) {
      var e = estado(Number(x.dataset.rlg));
      x.querySelector("b").textContent = e.tx; x.querySelector("small").textContent = e.pe; x.querySelector(".a").setAttribute("stroke-dashoffset", e.off.toFixed(2));
      x.setAttribute("aria-label", e.fala);
      ["y", "r", "fim"].forEach(function (c) { x.classList.toggle(c, e.cor === c); });
    });
  }, 1000);
  window.relogioSaida = { html: html, acerta: function (t) { if (t) skew = t - Date.now(); } };
})();

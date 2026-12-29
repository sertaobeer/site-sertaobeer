/* Alertas da loja (pedido do Tálisson, 29/12): quadro vermelho em tela cheia, só no computador,
   repetido de tempos em tempos até alguém marcar "Já fiz". Horários de Fortaleza.
   Vale por computador e por dia (localStorage); não usa o banco. Aparece até na tela de entrada.
   Para criar outro alerta, basta acrescentar uma linha em ALERTAS. */
(function () {
  "use strict";
  // inicio e dura em minutos; cada = de quantos em quantos minutos; dia = 0 domingo … 6 sábado (sem dia = todos)
  var ALERTAS = [
    { id: "freezers-noite", inicio: 23 * 60 + 30, dura: 60, cada: 5, ok: "Já fiz tudo", itens: [
      ["Confira os freezers secos e desligue"],
      ["Abasteça todos os produtos"],
      ["Freezers em pé: não precisam ficar ligados", "Ligue só amanhã, quando a mercadoria chegar na loja e for abastecer"],
    ] },
    { id: "freezers-quarta", dia: 3, inicio: 18 * 60, dura: 330, cada: 20, ok: "Já fiz", itens: [
      ["Abasteça os freezers para o fim de semana"],
    ] },
  ];
  var temMouse = window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!temMouse && screen.width < 1001) return; // só no computador
  var caixa = null, naTela = "", vistas = {}, antes = null, feitos = {};
  /* Nota lançada no Linx com bebida gelada (pedido do Tálisson, 29/12): 4 avisos, de 10 em 10 minutos, para abastecer os
     freezers antes de o robô ativar. Vem do servidor (app.js chama window.alertaNota a cada 10 s). Só tem um X: fechar não cala,
     ele volta até completar as 4 vezes, mesmo que já tenham abastecido (pedido dele). */
  var nota = null, NOTA_CADA = 10, NOTA_VEZES = 4;
  function esc(t) { return String(t || "").replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  window.alertaNota = function (d) {
    var tinha = !!nota;
    if (!d) nota = null;
    else if (!nota || nota.dia !== d.em) {
      var bebida = d.cerveja ? "As cervejas" : "As bebidas geladas";
      var nfs = d.notas.map(function (n) { return Number(n.nf).toLocaleString("pt-BR"); });
      var forn = d.notas.map(function (n) { return n.fornecedor; }).filter(function (f, i, l) { return f && l.indexOf(f) === i; });
      nota = { dia: d.em, base: Date.now() - d.passou * 1000, a: { id: "nota", cada: NOTA_CADA, soX: true, itens: [
        [bebida + (d.quando ? " serão ativadas sozinhas " + esc(d.quando.replace(/(\d\d):(\d\d)/, "$1h$2")) : " vão ser ativadas agora"), (nfs.length > 1 ? "Notas " : "Nota ") + nfs.join(", ") + (forn.length ? ", " + esc(forn.join(", ")) : "")],
        ["Abasteça os freezers agora", "Pelo menos uma quantidade pequena de cada, para não dar problema"],
      ] } };
    }
    if (nota || tinha) confere();
  };
  function daNota() {
    if (!nota) return null;
    var v = Math.floor((Date.now() - nota.base) / (NOTA_CADA * 60000));
    if (v >= NOTA_VEZES) return null;
    return { a: nota.a, dia: nota.dia, qual: "nota/" + nota.dia, vez: "nota/" + nota.dia + "/" + v };
  }

  // Alerta que vale agora, com o dia em que começou e o número da repetição; null se nenhum.
  function agora() {
    var f = new Date(Date.now() - 3 * 3600000); // Fortaleza = UTC-3, sem horário de verão
    for (var i = 0; i < ALERTAS.length; i++) {
      var a = ALERTAS[i];
      var passou = (f.getUTCHours() * 60 + f.getUTCMinutes() - a.inicio + 1440) % 1440;
      if (passou >= a.dura) continue;
      var comeco = new Date(f.getTime() - passou * 60000);
      if (a.dia !== undefined && comeco.getUTCDay() !== a.dia) continue;
      var dia = comeco.toISOString().slice(0, 10);
      return { a: a, dia: dia, qual: a.id + "/" + dia, vez: a.id + "/" + dia + "/" + Math.floor(passou / a.cada) };
    }
    return null;
  }
  // o da nota passa na frente; já mostrado e fechado nesta vez, deixa aparecer o do horário
  function qualVale() {
    var n = daNota(), h = agora();
    return n && ((caixa && naTela === n.qual) || vistas.nota !== n.vez || !h || feito(h)) ? n : h;
  }
  function chave(x) { return "alerta-" + x.a.id; }
  function feito(x) {
    if (feitos[x.a.id] === x.dia) return true;
    try { return localStorage.getItem(chave(x)) === x.dia; } catch (e) { return false; }
  }
  function fecha() {
    if (!caixa) return;
    caixa.close();
    caixa.remove();
    caixa = null;
    naTela = "";
    if (antes && antes.isConnected) antes.focus();
    antes = null;
  }
  function mostra(x) {
    naTela = x.qual;
    antes = document.activeElement;
    caixa = document.createElement("dialog");
    caixa.className = "af";
    caixa.setAttribute("role", "alertdialog");
    caixa.setAttribute("aria-labelledby", "af-t");
    caixa.setAttribute("aria-describedby", "af-l");
    caixa.tabIndex = -1;
    caixa.innerHTML =
      '<div class="af-in"><h2 id="af-t">Atenção</h2>' +
      '<ol id="af-l"' + (x.a.itens.length === 1 ? ' class="so1"' : "") + ">" + x.a.itens.map(function (t) {
        return "<li><span>" + t[0] + (t[1] ? "<small>" + t[1] + "</small>" : "") + "</span></li>";
      }).join("") + "</ol>" +
      (x.a.soX ? '<button type="button" class="af-x" aria-label="Fechar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg></button></div>' :
      '<div class="af-b"><button type="button" class="af-ok">' + x.a.ok + "</button>" +
      '<button type="button" class="af-dep">' + "Lembrar em " + x.a.cada + " minutos</button></div></div>");
    if (x.a.soX) caixa.querySelector(".af-x").addEventListener("click", fecha);
    else caixa.querySelector(".af-ok").addEventListener("click", function () {
      feitos[x.a.id] = x.dia;
      try { localStorage.setItem(chave(x), x.dia); } catch (e) {}
      fecha();
    });
    if (!x.a.soX) caixa.querySelector(".af-dep").addEventListener("click", fecha);
    caixa.addEventListener("cancel", function (e) { e.preventDefault(); fecha(); }); // Esc = lembrar depois
    document.documentElement.appendChild(caixa); // fora do body: não encolhe com o zoom do compacto.css
    caixa.showModal();
    caixa.focus(); // foco no quadro, não no botão: quem estava digitando não marca "feito" com Enter
  }
  function confere() {
    var x = qualVale();
    if (!x || feito(x)) { fecha(); return; }
    if (caixa && naTela !== x.qual) fecha(); // ficou aberto um alerta de outro horário
    if (vistas[x.a.id] === x.vez) return;
    vistas[x.a.id] = x.vez;
    if (!caixa) mostra(x);
  }

  var css = document.createElement("style");
  css.textContent =
    ".af{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#c5160c;color:#fff;font-family:Inter,system-ui,sans-serif;outline:none;overflow:auto}" +
    ".af::backdrop{background:#c5160c}" +
    ".af-in{box-sizing:border-box;min-height:100%;display:flex;flex-direction:column;justify-content:center;gap:clamp(16px,3.5vh,44px);padding:4vh 7vw}" +
    ".af h2{margin:0;font-size:clamp(52px,min(9vw,15vh),170px);line-height:1;font-weight:800;letter-spacing:-.03em;color:#ffd52e}" +
    ".af ol{margin:0;padding:0;list-style:none;counter-reset:af}" +
    ".af li{counter-increment:af;display:flex;gap:.5em;align-items:baseline;padding:.4em 0;border-top:3px solid rgba(255,255,255,.35);font-size:clamp(28px,min(4vw,7vh),76px);line-height:1.1;font-weight:700;letter-spacing:-.02em}" +
    ".af li::before{content:counter(af);color:#ffd52e}" +
    ".af li small{display:block;margin-top:.3em;font-size:.62em;line-height:1.25;font-weight:600;letter-spacing:0}" +
    ".af ol.so1 li{font-size:clamp(38px,min(6.4vw,12vh),124px)}.af ol.so1 li::before{content:none}" +
    ".af-x{position:fixed;top:3vh;right:3vw;width:clamp(64px,7vw,110px);aspect-ratio:1;padding:0;border:3px solid #fff;border-radius:50%;background:transparent;color:#fff;cursor:pointer}" +
    ".af-x svg{display:block;width:56%;margin:auto;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round}.af-x:hover{background:#ffd52e;border-color:#ffd52e;color:#3c0d0a}.af-x:focus-visible{outline:4px solid #ffd52e;outline-offset:4px}" +
    ".af-b{display:flex;flex-wrap:wrap;gap:16px}" +
    ".af-b button{font-family:inherit;font-weight:700;font-size:clamp(18px,1.7vw,30px);line-height:1.2;padding:.8em 1.4em;border-radius:14px;cursor:pointer;border:3px solid #fff}" +
    ".af-ok{background:#fff;color:#a30f07}.af-dep{background:transparent;color:#fff}" +
    ".af-b button:hover{background:#ffd52e;border-color:#ffd52e;color:#3c0d0a}" +
    ".af-b button:focus-visible{outline:4px solid #ffd52e;outline-offset:4px}";
  document.head.appendChild(css);

  confere();
  setInterval(confere, 10000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) confere(); });
  window.addEventListener("storage", function (e) { if (/^alerta-/.test(e.key || "")) confere(); }); // marcou em outra aba
})();

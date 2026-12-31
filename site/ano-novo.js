/* Feliz ano novo para a equipe (pedido do Tálisson, 31/12): em 31/12 aparece a cada vez que a página abre ou é atualizada;
   depois da meia-noite, só para quem ainda não viu naquele aparelho, até o fim de 02/01/2027. Não usa o banco: o "já vi" fica no aparelho. Depois da data este arquivo pode ser apagado. */
(function () {
  "use strict";
  var FIM = Date.parse("2027-01-03T00:00:00-03:00");
  var SEMPRE_ATE = Date.parse("2027-01-01T00:00:00-03:00");
  if (Date.now() >= FIM) return;
  var CSS = `*{box-sizing:border-box;margin:0}.an{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;overflow:auto;overscroll-behavior:contain;background:rgba(0,0,0,.6);place-items:safe center;padding:calc(16px + env(safe-area-inset-top)) 16px calc(16px + env(safe-area-inset-bottom));font-family:Inter,system-ui,sans-serif;color:#000;-webkit-text-size-adjust:100%}
.an[open]{display:grid}.an{outline:0}.an::backdrop{background:none}button:focus-visible{outline:3px solid #fff;outline-offset:-6px}.x:focus-visible{outline-color:#000}
.c{position:relative;width:min(100%,420px);background:#ffcc00;border-radius:22px;padding:58px 24px 24px;text-align:center;overflow:hidden}
.c>*{position:relative}.raios{position:absolute;left:43%;top:105px;width:1500px;height:1500px;margin:-750px;background:repeating-conic-gradient(#ffdb4d 0 9deg,#ffcc00 9deg 18deg);animation:gira 60s linear infinite}
.ano{display:flex;justify-content:center;align-items:center;font-weight:850;font-size:min(118px,30vw);line-height:.8;letter-spacing:-.05em}
.ano span{animation:pula .7s cubic-bezier(.2,1.7,.4,1) both}.ano span:nth-of-type(2){animation-delay:.12s}.ano span:nth-of-type(3){animation-delay:.22s}
.tp{width:.76em;height:.76em;margin:0 .05em 0 .03em;flex:none;animation:tampa 1s cubic-bezier(.2,1.5,.4,1) .3s both}
h2{font-size:39px;font-weight:850;letter-spacing:-.045em;line-height:1;margin:26px 0 18px;animation:pula .6s cubic-bezier(.2,1.6,.4,1) .55s both}
.n{list-style:none;padding:0;display:flex;flex-wrap:wrap;justify-content:center;gap:9px 8px;max-width:320px;margin:0 auto}
.n li{background:#000;color:#fff;font-size:21px;font-weight:750;letter-spacing:-.02em;padding:8px 15px 9px;border-radius:9px;rotate:var(--r);animation:pula .5s cubic-bezier(.2,1.8,.4,1) var(--d) both}
p{font-size:17px;line-height:1.4;font-weight:500;margin:20px auto 0;text-wrap:balance}.v{display:inline-block;background:#fff;border-radius:12px;padding:9px 18px 10px;font-size:39px;font-weight:850;letter-spacing:-.03em;line-height:1;margin:12px 0 0;rotate:-2deg;animation:pula .6s cubic-bezier(.2,1.9,.4,1) 1.35s both}
button{font:700 17px Inter;border:0;cursor:pointer}.ok{width:100%;height:52px;border-radius:12px;background:#000;color:#fff;margin-top:18px}.x{position:absolute!important;top:8px;right:8px;width:44px;height:44px;background:none}.x svg{width:20px;stroke:#000;stroke-width:2.6;fill:none}
.cf{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}.cf i{position:absolute;left:var(--x);top:var(--y);width:var(--w);height:var(--h);background:var(--c);border-radius:var(--b);rotate:var(--g);animation:voa 1.1s cubic-bezier(.15,.9,.3,1.12) .5s both,balanca 2.4s ease-in-out var(--k) infinite alternate}
@keyframes voa{from{translate:var(--dx) var(--dy);scale:0}60%{scale:1.2}}
@keyframes balanca{from{transform:translateY(-3px) rotate(-14deg)}to{transform:translateY(4px) rotate(16deg)}}
@keyframes pula{from{transform:scale(0) translateY(30px)}}@keyframes tampa{from{transform:translateY(-190px) rotate(-420deg)}}@keyframes gira{to{transform:rotate(360deg)}}
@media(min-width:700px){.c{width:800px;padding:46px 44px 40px;display:grid;grid-template-columns:350px 1fr;column-gap:36px;align-items:center}.raios{left:178px;top:42%}.e,.d{min-width:0}.ano{font-size:150px}h2{font-size:44px;margin:32px 0 0}.n{margin-top:0}p{font-size:18px}.v{font-size:46px}}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}`;
  var HTML = `<dialog class="an" tabindex="-1" aria-label="Feliz ano novo"><div class="c"><div class="raios"></div><div class="cf"></div>
<div class="e"><div class="ano" role="img" aria-label="2027"><span>2</span><svg class="tp" viewBox="-1 -1 102 102"></svg><span>2</span><span>7</span></div><h2>Feliz ano novo!</h2></div>
<div class="d"><ul class="n"><li style="--r:-3deg;--d:.8s">Tallyson</li><li style="--r:2deg;--d:.92s">Juliana</li><li style="--r:2deg;--d:1.04s">Moacir</li><li style="--r:-3deg;--d:1.16s">Carlos</li></ul>
<p>Vocês fizeram o nosso 2026 acontecer! Tem presente para cada um:</p><div class="v">R$ 150,00</div><p style="margin-top:14px">Um abraço da Sertão Beer</p><button type="button" class="ok">Valeu! Feliz 2027</button></div>
<button type="button" class="x" aria-label="Fechar"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19"/></svg></button></div></dialog>`;
  var vistos = {}, aberto = false, relogio = 0;
  function quem() {
    try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? "ano-novo-2027/" + (g.u.id != null ? g.u.id : g.u.nome) : ""; } catch (e) { return ""; }
  }
  function viu(k) { if (vistos[k]) return true; if (Date.now() < SEMPRE_ATE) return false; try { return !!localStorage.getItem(k); } catch (e) { return false; } }
  function guarda(k) { vistos[k] = true; try { localStorage.setItem(k, "1"); } catch (e) {} }
  // só na tela inicial parada: nunca por cima de uma janela aberta ou de alguém digitando
  function livre() {
    var a = document.activeElement;
    return !document.hidden && document.querySelector(".pn") && !document.querySelector("#modal, dialog[open]") && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.value);
  }
  function enfeita(d) {
    var p = "", i;
    for (i = 0; i < 42; i++) { var a = i * Math.PI / 21, r = i % 2 ? 45 : 50; p += (i ? "L" : "M") + (50 + r * Math.cos(a)).toFixed(1) + " " + (50 + r * Math.sin(a)).toFixed(1); }
    d.querySelector(".tp").innerHTML = '<path d="' + p + 'Z" stroke="#000" stroke-width="3" stroke-linejoin="round"/><circle cx="50" cy="50" r="33" fill="none" stroke="#ffcc00" stroke-width="3.5"/><path d="M50 32l5.3 11.2 12.2 1.6-9 8.4 2.3 12.1L50 59.4l-10.8 5.9 2.3-12.1-9-8.4 12.2-1.6z" fill="#ffcc00"/>';
    // confete só nas bordas e nos vãos, nunca em cima do texto
    var c = d.querySelector(".c"), W = c.clientWidth, H = c.clientHeight, pc = W > 700, ox = pc ? 205 : W / 2, oy = pc ? H * 0.38 : 110;
    var cores = ["#000", "#fff", "#e5262b", "#0a7d3e", "#1d5fe0"], pos = [], s = 11;
    function R() { s = s * 16807 % 2147483647; return s / 2147483647; }
    var caixas = Array.from(d.querySelectorAll(".ano, h2, li, p, .v, .ok, .x")).map(function (e) {
      var x = 0, y = 0, q = e;
      while (q && q !== c) { x += q.offsetLeft; y += q.offsetTop; q = q.offsetParent; }
      return [x, y, x + e.offsetWidth, y + e.offsetHeight];
    });
    for (i = 0; i < 4000 && pos.length < (pc ? 70 : 52); i++) {
      var x = R() * W, y = R() * H;
      if (caixas.some(function (b) { return x > b[0] - 16 && x < b[2] + 10 && y > b[1] - 16 && y < b[3] + 10; }) || pos.some(function (o) { return Math.hypot(o[0] - x, o[1] - y) < 27; })) continue;
      pos.push([x, y]);
    }
    d.querySelector(".cf").innerHTML = pos.map(function (o, n) {
      var t = n % 3;
      return '<i style="--x:' + o[0] + "px;--y:" + o[1] + "px;--w:" + [9, 7, 10][t] + "px;--h:" + [9, 17, 6][t] + "px;--b:" + (t ? "2px" : "50%") + ";--c:" + cores[n % 5] + ";--g:" + Math.floor(R() * 180) + "deg;--k:" + -R() * 2.4 + "s;--dx:" + (ox - o[0]) + "px;--dy:" + (oy - o[1]) + 'px"></i>';
    }).join("");
  }
  function mostra(k) {
    aberto = true;
    var casa = document.createElement("div"), raiz = casa.attachShadow({ mode: "open" }), antes = document.activeElement; // separado do visual do site
    raiz.innerHTML = "<style>" + CSS + "</style>" + HTML;
    document.body.appendChild(casa);
    var d = raiz.querySelector("dialog");
    d.showModal();
    d.focus({ preventScroll: true });
    d.scrollTop = 0;
    enfeita(d);
    d.addEventListener("close", function () { guarda(k); casa.remove(); aberto = false; if (antes && antes.isConnected) antes.focus(); });
    raiz.querySelectorAll("button").forEach(function (b) { b.addEventListener("click", function () { d.close(); }); });
  }
  relogio = setInterval(function () {
    if (Date.now() >= FIM) { clearInterval(relogio); return; }
    if (aberto) return;
    var k = quem();
    if (k && !viu(k) && livre()) mostra(k);
  }, 1500);
})();

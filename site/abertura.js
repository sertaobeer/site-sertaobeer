/* Abertura do app do cliente (/pedido): o bonequinho bebe, trinca de gelado e sai andando; fica o caneco da logomarca (escolha do Tálisson, 01/01).
   Passa uma vez por visita, some sozinha em 6,6 s e pula no primeiro toque. A página carrega por baixo enquanto isso. */
(function () {
  "use strict";
  var QUAL = 5, escolha = window.ABERTURA_TESTE || 0;
  if (!escolha) {
    try {
      if (sessionStorage.getItem("abertura") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      sessionStorage.setItem("abertura", "1");
    } catch (e) { return; }
  }
  if (!document.body || !document.body.animate) return;
  var n = escolha || QUAL;
  var P = "#0E0E10", Y = "#FFCC00", B = "#FFFFFF", G = "#CFEFFF";
  var FONTE = "data:font/woff2;base64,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";

  var CORPO = "M48 84H144V182Q144 194 132 194H60Q48 194 48 182Z";
  var ESPUMA = "M44 72H148Q158 82 153 94Q146 104 135 98Q131 108 119 107Q109 105 106 97Q100 106 90 104Q84 112 73 110Q62 107 62 97Q48 101 42 92Q36 82 44 72Z";
  var ABA = "M2 80Q12 24 96 22Q180 24 190 80Q146 62 96 62Q46 62 2 80Z", COPA = "M60 30Q66 4 96 4Q126 4 132 30Z";
  var ALCA = "M140 122H156Q172 122 172 138V148Q172 164 156 164H140";
  function tr(d, mais) { return '<path fill="none" stroke="' + P + '" stroke-linecap="round" stroke-linejoin="round" stroke-width="7" d="' + d + '" ' + (mais || "") + "/>"; }

  // o caneco da logomarca, em partes que se mexem
  function caneco(antes, halo, depois) {
    var h = halo ? 'stroke="' + B + '" stroke-width="24" stroke-linejoin="round"' : "";
    return '<g class="m">' + (antes || "") +
      (halo ? '<g class="halo"><path ' + h + ' d="' + CORPO + '"/><path fill="none" stroke="' + B + '" stroke-width="41" d="' + ALCA + '"/><g class="espuma"><path ' + h + ' d="' + ESPUMA + '"/></g><g class="chapeu"><path ' + h + ' d="' + ABA + '"/><path ' + h + ' d="' + COPA + '"/></g></g>' : "") +
      '<path fill="none" stroke="' + P + '" stroke-width="25" stroke-linecap="round" d="M144 122H156Q172 122 172 138V148Q172 164 156 164H144"/><path fill="none" stroke="' + Y + '" stroke-width="10" class="alca" d="' + ALCA + '"/>' +
      '<path fill="' + B + '" d="' + CORPO + '"/><g clip-path="url(#abc)"><g class="cerveja"><path fill="' + Y + '" d="M-60 84Q-36 76 -12 84T36 84T84 84T132 84T180 84T228 84V210H-60Z"/></g></g>' +
      '<path fill="none" stroke="' + P + '" stroke-width="8" stroke-linejoin="round" d="' + CORPO + '"/>' +
      '<g class="espuma"><path fill="' + B + '" stroke="' + P + '" stroke-width="8" stroke-linejoin="round" d="' + ESPUMA + '"/></g>' +
      '<g class="rosto"><path fill="none" stroke="' + P + '" stroke-width="7" d="M88 134Q96 128 104 134"/><g fill="' + B + '" stroke="' + P + '" stroke-width="7"><circle cx="74" cy="137" r="15"/><circle cx="118" cy="137" r="15"/></g>' +
      '<g class="pe"><circle cx="76" cy="138" r="5" fill="' + P + '"/></g><g class="pd"><circle cx="116" cy="138" r="5" fill="' + P + '"/></g>' +
      '<g class="sono" fill="' + P + '"><path d="M59 137A15 15 0 0 1 89 137Z"/><path d="M103 137A15 15 0 0 1 133 137Z"/></g>' +
      '<g class="sorriso">' + tr("M82 168Q96 178 110 168") + '</g><g class="reta">' + tr("M84 171H108") + '</g><g class="treme">' + tr("M76 171L83 165L90 174L97 165L104 174L111 165L117 171") + "</g>" +
      '<g class="grito"><path fill="' + P + '" d="M78 163Q96 155 114 163Q118 186 96 187Q74 186 78 163Z"/><path fill="' + B + '" d="M84 163Q96 159 108 163L107 168H85Z"/></g></g>' +
      '<g class="chapeu"><g stroke="' + P + '" stroke-width="8" stroke-linejoin="round" fill="' + P + '"><path d="' + COPA + '"/><path d="' + ABA + '"/></g><path fill="none" stroke="' + Y + '" stroke-width="4" stroke-linecap="round" d="M62 25Q96 19 130 25"/>' +
      '<g fill="' + Y + '"><path d="M96 29L99.7 37.9L109.3 38.7L102 44.9L104.2 54.3L96 49.3L87.8 54.3L90 44.9L82.7 38.7L92.3 37.9Z"/><path d="M58 37L60.6 43.4L67.5 43.9L62.3 48.4L63.9 55.1L58 51.5L52.1 55.1L53.7 48.4L48.5 43.9L55.4 43.4Z"/><path d="M134 37L136.6 43.4L143.5 43.9L138.3 48.4L139.9 55.1L134 51.5L128.1 55.1L129.7 48.4L124.5 43.9L131.4 43.4Z"/></g></g>' + (depois || "") + "</g>";
  }
  var LUGAR = '<g transform="translate(112.45 188.3) scale(.85)">'; // mesmo lugar do caneco dentro do selo
  function frase(c1, c2) {
    return '<g text-anchor="middle" class="tx"><text class="l1" x="200" y="520" font-size="47" fill="' + c1 + '">BEBIDA RÁPIDA,</text><text class="l2" x="200" y="592" font-size="76" fill="' + c2 + '">GELADA</text><text class="l3" x="200" y="648" font-size="51" fill="' + c1 + '">E NO PREÇO!</text></g>';
  }
  function grita(c, x, y, tam, t, cor) { return '<g class="' + c + '"><text text-anchor="middle" x="' + x + '" y="' + y + '" font-size="' + tam + '" fill="' + cor + '" class="tx">' + t + "</text></g>"; }
  function gelo(c, x, y, r, s) { return '<g class="' + c + '"><g transform="translate(' + x + " " + y + ") rotate(" + r + ") scale(" + (s || 1) + ')"><rect x="-23" y="-23" width="46" height="46" rx="10" fill="' + G + '" stroke="' + P + '" stroke-width="7"/><path d="M-10 6V-10H6" fill="none" stroke="' + B + '" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g></g>'; }
  var T = 3500, SAI = 3060, caixa, svg, anim = [], fora = false;
  // a(parte, origem, [[ms, transform, opacidade, curva até o próximo]...])
  function a(sel, origem, q) {
    var alvos = caixa.querySelectorAll(sel), ks = [], i;
    for (i = 0; i < q.length; i++) {
      var k = { offset: Math.min(1, q[i][0] / T) };
      if (q[i][1] != null) k.transform = q[i][1];
      if (q[i][2] != null) k.opacity = q[i][2];
      k.easing = q[i][3] || "ease-in-out"; ks.push(k);
    }
    if (ks[0].offset > 0) ks.unshift(Object.assign({}, ks[0], { offset: 0, easing: "linear" }));
    if (ks[ks.length - 1].offset < 1) ks.push(Object.assign({}, ks[ks.length - 1], { offset: 1 }));
    for (i = 0; i < alvos.length; i++) { if (origem) alvos[i].style.transformOrigin = origem; anim.push(alvos[i].animate(ks, { duration: T, fill: "both" })); }
  }
  var IN = "cubic-bezier(.5,0,.9,.5)", OUT = "cubic-bezier(.1,.6,.3,1)", MOLA = "cubic-bezier(.2,1.9,.4,1)";
  function visto(sel, liga, desliga) { var q = [[0, null, liga || desliga === 1 ? 0 : 1, "step-end"]]; if (liga) q.push([liga, null, 1, "step-end"]); if (desliga) q.push([desliga, null, 0, "step-end"]); a(sel, 0, q); }
  function pula(sel, org, t, de, max) { a(sel, org, [[0, "scale(0) rotate(" + (de || 0) + "deg)"], [t, "scale(0) rotate(" + (de || 0) + "deg)", null, OUT], [t + 150, "scale(" + (max || 1.18) + ") rotate(" + -(de || 0) / 4 + "deg)"], [t + 260, "scale(.95) rotate(0deg)"], [t + 340, "scale(1) rotate(0deg)"]]); }
  function frases(t) { pula(".l1", "200px 505px", t, -12, 1.05); pula(".l2", "200px 565px", t + 170, 14); pula(".l3", "200px 632px", t + 340, -10); }
  var onda = function (cor, risco) { return "url(data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 44"><path d="M-4 48V26Q8 4 30 14Q42 0 60 12Q80 2 92 14Q112 8 124 26V48" fill="' + cor + '" stroke="' + risco + '" stroke-width="6"/></svg>') + ")"; };

  // o bonequinho: pés em 0,0, virado para a direita, com braço e perna que dobram
  function boneco(x, y, tam, naMao, porCima) {
    function perna(c, px) { return '<g class="' + c + '"><path fill="none" stroke="' + P + '" stroke-width="19" stroke-linecap="round" d="M' + px + ' -74V-10"/><path fill="none" stroke="' + B + '" stroke-width="7" d="M' + px + ' -50V-8"/><path fill="none" stroke="' + P + '" stroke-width="30" d="M' + px + ' -84V-46"/><path fill="' + B + '" stroke="' + P + '" stroke-width="6" stroke-linejoin="round" d="M' + (px - 9) + " -14H" + (px + 8) + "Q" + (px + 25) + " -12 " + (px + 26) + " -2H" + (px - 9) + 'Z"/><path stroke="' + Y + '" stroke-width="5" d="M' + (px + 5) + " -12V-4" + '"/></g>'; }
    function braco(c, mao) { return '<g class="' + c + '"><path stroke="' + P + '" stroke-width="20" stroke-linecap="round" d="M4 -160V-118"/><g class="' + c + 'f"><path stroke="' + P + '" stroke-width="20" stroke-linecap="round" d="M4 -118V-84"/><path stroke="' + B + '" stroke-width="8" stroke-linecap="round" d="M4 -118V-84"/>' + (mao || "") + '<circle cx="4" cy="-78" r="11" fill="' + B + '" stroke="' + P + '" stroke-width="6"/></g><path stroke="' + B + '" stroke-width="8" stroke-linecap="round" d="M4 -152V-118"/><path stroke="' + Y + '" stroke-width="9" stroke-linecap="round" d="M4 -160V-154"/></g>'; }
    var corpo = '<path d="M-24 -164Q-22 -174 -8 -175H10Q24 -174 26 -162L28 -76H-26Z"/>', pa = '<g class="pancha"><ellipse cx="12" cy="-108" rx="27" ry="27"/></g>';
    return '<g class="bo"><g transform="translate(' + x + " " + y + ") scale(" + tam + ')"><g class="bb">' + perna("pa", -12) + braco("ba") + perna("pb", 14) +
      '<g fill="' + P + '" stroke="' + P + '" stroke-width="14" stroke-linejoin="round">' + corpo + '<g stroke-width="8">' + pa + '</g></g><g fill="' + Y + '">' + corpo + pa + '</g><g class="umbigo"><path d="M30 -106q5 4 0 8" fill="none" stroke="' + P + '" stroke-width="4" stroke-linecap="round"/></g>' +
      '<g class="cabeca"><path stroke="' + P + '" stroke-width="22" d="M2 -172V-186"/><circle cx="4" cy="-212" r="35" fill="' + B + '" stroke="' + P + '" stroke-width="7"/><path fill="' + P + '" d="M-33 -208Q-38 -252 2 -251Q24 -250 34 -234Q4 -236 -12 -226Q-18 -216 -18 -204Z"/>' +
      '<circle cx="-16" cy="-205" r="8" fill="' + B + '" stroke="' + P + '" stroke-width="5"/><g class="olhos"><circle cx="12" cy="-219" r="4.5" fill="' + P + '"/><circle cx="29" cy="-219" r="4.5" fill="' + P + '"/></g><g class="olhosx">' + tr("M7 -224L16 -214M16 -224L7 -214M25 -224L34 -214M34 -224L25 -214", 'style="stroke-width:4"') + "</g>" +
      '<g class="tonto"><circle cx="9" cy="-220" r="12" fill="' + B + '" stroke="' + P + '" stroke-width="4"/><circle cx="33" cy="-221" r="10" fill="' + B + '" stroke="' + P + '" stroke-width="4"/><g class="g1e"><path transform="translate(9 -220) scale(.85)" fill="none" stroke="' + P + '" stroke-width="3.5" stroke-linecap="round" d="M0 0Q3 -4 5 0Q5 6 -1 6Q-8 5 -7 -2Q-5 -10 3 -9"/></g><g class="g2e"><path transform="translate(33 -221) scale(.7)" fill="none" stroke="' + P + '" stroke-width="4" stroke-linecap="round" d="M0 0Q3 -4 5 0Q5 6 -1 6Q-8 5 -7 -2Q-5 -10 3 -9"/></g><ellipse cx="0" cy="-199" rx="8" ry="5" fill="#F7A6A6"/></g>' +
      '<g class="lingua"><path fill="#F29AA0" stroke="' + P + '" stroke-width="4" d="M14 -192H28V-176Q21 -168 14 -176Z"/></g><g class="bocao"><ellipse cx="23" cy="-189" rx="11" ry="10" fill="' + P + '"/></g>' +
      '<circle cx="36" cy="-208" r="9" fill="' + B + '" stroke="' + P + '" stroke-width="5"/><g class="narigao"><circle cx="38" cy="-208" r="11" fill="#E5484D" stroke="' + P + '" stroke-width="5"/></g><path fill="' + P + '" d="M24 -203Q10 -206 3 -192Q14 -196 24 -193Q36 -192 44 -189Q40 -203 24 -203Z"/><g class="chapeu2"><g transform="translate(-45 -290) scale(.5)"><g stroke="' + P + '" stroke-width="8" stroke-linejoin="round" fill="' + P + '"><path d="' + COPA + '"/><path d="' + ABA + '"/></g><path fill="none" stroke="' + Y + '" stroke-width="5" stroke-linecap="round" d="M62 25Q96 19 130 25"/><g fill="' + Y + '"><path d="M96 29L99.7 37.9L109.3 38.7L102 44.9L104.2 54.3L96 49.3L87.8 54.3L90 44.9L82.7 38.7L92.3 37.9Z"/><path d="M58 37L60.6 43.4L67.5 43.9L62.3 48.4L63.9 55.1L58 51.5L52.1 55.1L53.7 48.4L48.5 43.9L55.4 43.4Z"/><path d="M134 37L136.6 43.4L143.5 43.9L138.3 48.4L139.9 55.1L134 51.5L128.1 55.1L129.7 48.4L124.5 43.9L131.4 43.4Z"/></g></g></g></g>' + braco("bf", naMao) + "</g>" + (porCima || "") + "</g></g>";
  }
  // passos: pernas trocando entre os tempos dados
  function anda(vezes, abre) {
    ["pa", "pb"].forEach(function (c, j) {
      var q = [[0, "rotate(0deg)", null, "linear"]];
      vezes.forEach(function (v) { q.push([v[0], "rotate(0deg)", null, "linear"]); for (var t = v[0] + 70, i = j; t < v[1] - 40; t += v[2] || 110, i++) q.push([t, "rotate(" + (i % 2 ? abre : -abre) + "deg)", null, "linear"]); q.push([v[1], "rotate(0deg)", null, "linear"]); });
      a("." + c, (j ? 14 : -12) + "px -78px", q);
    });
  }
  var CENAS = {
    /* 5. Trincando: o bonequinho bebe, vira cubo de gelo e sai andando congelado */
    5: { fundo: G, t: 6600, sai: 6140, monta: function () {
      function garrafinha(x, y) { return '<path fill="' + Y + '" stroke="' + P + '" stroke-width="4" d="M' + (x - 4) + " " + y + "h8v14q6 5 6 13v25h-20v-25q0 -8 6 -13Z" + '"/>'; }
      var dentro = ""; [[262, 372], [290, 372], [318, 372], [346, 372], [262, 450], [290, 450], [318, 450], [346, 450], [262, 528], [290, 528], [318, 528], [346, 528]].forEach(function (g) { dentro += garrafinha(g[0], g[1]); });
      var mao = '<g class="bot"><path fill="' + Y + '" stroke="' + P + '" stroke-width="6" stroke-linejoin="round" d="M-1 -128H9V-104Q20 -96 20 -82V-44H-12V-82Q-12 -96 -1 -104Z"/><path fill="' + B + '" d="M-9 -78H17V-60H-9Z"/></g>';
      var bloco = '<g class="bloco"><path fill="' + B + '" fill-opacity=".5" stroke="' + P + '" stroke-width="7" stroke-linejoin="round" d="M-50 -268Q-50 -280 -38 -280H74Q86 -280 86 -268V-44L76 -30L66 -42L54 -24L40 -42L26 -30L12 -42L-2 -26L-16 -42L-30 -30L-40 -42H-50Z"/><path fill="none" stroke="' + B + '" stroke-width="9" stroke-linecap="round" d="M-34 -222V-256Q-34 -264 -26 -264H4M70 -80V-62"/></g>';
      function po(c, x, y, r) { return '<g class="' + c + '"><circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + B + '"/><circle cx="' + (x + r) + '" cy="' + (y + 8) + '" r="' + r * .7 + '" fill="' + B + '"/></g>'; }
      return '<div class="geada"><i style="background-image:' + onda(G, P) + '"></i></div>|' + '<g class="piso"><path stroke="' + P + '" stroke-width="8" d="M-1500 604H1900"/></g>' +
        '<g class="freezer"><path fill="' + P + '" d="M228 290Q228 278 240 278H372Q384 278 384 290V606H228Z"/><text class="tx" text-anchor="middle" x="306" y="330" font-size="34" fill="' + Y + '">GELADA</text><path fill="' + B + '" d="M242 346H370V592H242Z"/>' + dentro + '<path stroke="' + P + '" stroke-width="6" d="M242 426H370M242 504H370"/>' +
        '<g class="porta"><path fill="' + G + '" fill-opacity=".55" stroke="' + P + '" stroke-width="10" d="M238 346H374V596H238Z"/><path stroke="' + B + '" stroke-width="9" stroke-linecap="round" d="M262 440L310 376M270 490L344 392"/></g></g>' +
        po("f1", 250, 430, 24) + po("f2", 262, 520, 28) + po("f3", 245, 370, 20) + boneco(125, 608, 1.25, mao, bloco) + LUGAR + caneco() + "</g>" +
        grita("gl1", 70, 170, 46, "GLUB", P) + grita("gl2", 312, 215, 56, "GLUB", P) + grita("gl3", 215, 115, 74, "GLUB", P) + grita("burp", 200, 170, 80, "TRINCOU!", P) + frase(P, B).replace('class="l2"', 'class="l2" stroke="' + P + '" stroke-width="12" stroke-linejoin="round" style="paint-order:stroke"');
    }, anima: function () {
      a(".m", "96px 194px", [[0, "translate(0px,-640px) scale(1,1)"], [3020, "translate(0px,-640px) scale(1,1)", null, IN], [3260, "translate(0px,52px) scale(1.55,1.55)", null, OUT], [3330, "translate(0px,52px) scale(1.80,1.30)"], [3440, "translate(0px,44px) scale(1.47,1.64)"], [3540, "translate(0px,52px) scale(1.55,1.55)"]]);
      a(".chapeu", "96px 60px", [[0, "translate(0px,-90px) rotate(-16deg)"], [3240, "translate(0px,-90px) rotate(-16deg)", null, IN], [3430, "translate(0px,6px) rotate(6deg)"], [3550, "translate(0px,0px) rotate(0deg)"]]);
      visto(".sono,.reta,.treme,.grito", 0, 1); visto(".lingua", 0, 560); visto(".bo", 0, 3490);
      var q = [[0, "translate(-250px,0px) rotate(0deg)", null, "linear"], [460, "translate(0px,0px) rotate(0deg)"], [1560, "translate(0px,0px) rotate(0deg)", null, "linear"]], t, i;
      for (t = 1600, i = 0; t < 2640; t += 40, i++) q.push([t, "translate(" + (i % 2 ? 4 : -4) + "px,0px) rotate(0deg)", null, "linear"]);
      q.push([2680, "translate(0px,0px) rotate(0deg)", null, "linear"]);
      for (t = 2770, i = 1; i < 9; t += 90, i++) q.push([t, "translate(" + i * 48 + "px," + (i % 2 ? -7 : 0) + "px) rotate(" + (i % 2 ? 7 : -7) + "deg)", null, "linear"]);
      a(".bo", "135px 604px", q);
      anda([[0, 460], [2680, 3480, 90]], 26);
      a(".pancha", "4px -106px", [[0, "scale(.9)"], [900, "scale(.9)"]]); visto(".tonto,.narigao,.chapeu2", 0, 1); visto(".umbigo", 0, 1);
      a(".cabeca", "0px -178px", [[0, "rotate(6deg)"], [460, "rotate(0deg)"], [700, "rotate(0deg)"], [860, "rotate(-26deg)"], [1330, "rotate(-32deg)"], [1450, "rotate(0deg)"]]);
      a(".bf", "4px -160px", [[0, "rotate(30deg)"], [120, "rotate(-30deg)"], [240, "rotate(30deg)"], [360, "rotate(-30deg)"], [460, "rotate(-20deg)"], [620, "rotate(-84deg)"], [700, "rotate(-84deg)"], [860, "rotate(-144deg)"], [1330, "rotate(-150deg)"], [1470, "rotate(-24deg)"]]);
      a(".bff", "4px -118px", [[0, "rotate(-25deg)"], [460, "rotate(-25deg)"], [620, "rotate(0deg)"], [1330, "rotate(0deg)"], [1470, "rotate(-40deg)"]]);
      a(".bot", "4px -78px", [[0, "rotate(84deg)", 0, "step-end"], [640, "rotate(84deg)", 1], [700, "rotate(84deg)", 1], [860, "rotate(22deg)", 1], [1330, "rotate(14deg)", 1], [1470, "rotate(60deg)", 1]]);
      a(".ba", "4px -160px", [[0, "rotate(-30deg)"], [120, "rotate(30deg)"], [240, "rotate(-30deg)"], [360, "rotate(30deg)"], [460, "rotate(10deg)"]]);
      visto(".bocao", 1480); visto(".olhosx", 1560, 2680); a(".olhos", 0, [[0, null, 1, "step-end"], [1560, null, 0, "step-end"], [2680, null, 1]]);
      a(".bloco", "18px -30px", [[0, "scale(1,0)", 0], [1420, "scale(1,0)", 0, "step-end"], [1430, "scale(1,0)", 1, OUT], [1620, "scale(1.05,1.06)", 1], [1700, "scale(1,1)", 1]]);
      a(".porta", "374px 470px", [[0, "scaleX(1) skewY(0deg)"], [440, "scaleX(1) skewY(0deg)", null, OUT], [600, "scaleX(.12) skewY(-12deg)"], [900, "scaleX(.12) skewY(-12deg)", null, IN], [1020, "scaleX(1) skewY(0deg)"]]);
      [["f1", 0], ["f2", 70], ["f3", 120]].forEach(function (f) { a("." + f[0], "250px 440px", [[0, "translate(0px,0px) scale(0)", 1], [500 + f[1], "translate(0px,0px) scale(0)", 1, OUT], [680 + f[1], "translate(-50px,-10px) scale(1.4)", 1], [940 + f[1], "translate(-100px,-40px) scale(1.9)", 0]]); });
      [[1, 900, "70px 155px", -10], [2, 1050, "312px 195px", 9], [3, 1200, "215px 90px", -5]].forEach(function (g) { a(".gl" + g[0], g[2], [[0, "scale(0) rotate(0deg)"], [g[1], "scale(0) rotate(0deg)", null, OUT], [g[1] + 90, "scale(1.2) rotate(" + g[3] * 1.6 + "deg)"], [g[1] + 160, "scale(1) rotate(" + g[3] + "deg)"], [1400, "scale(1) rotate(" + g[3] + "deg)", null, IN], [1490, "scale(0) rotate(0deg)"]]); });
      a(".burp", "200px 145px", [[0, "scale(0) rotate(8deg)"], [1560, "scale(0) rotate(8deg)", null, OUT], [1670, "scale(1.1) rotate(-5deg)"], [1750, "scale(1) rotate(-4deg)"], [2800, "scale(1) rotate(-4deg)", null, IN], [2900, "scale(0) rotate(0deg)"]]);
      a(".freezer", 0, [[0, "translate(0px,0px)"], [2750, "translate(0px,0px)", null, IN], [3080, "translate(0px,620px)"]]);
      a(".piso", 0, [[0, null, 1], [2750, null, 1], [3050, null, 0]]);
      frases(3300);
      a(".ab", 0, [[0, "translateY(0%)"], [SAI, "translateY(0%)", null, IN], [T, "translateY(-112%)"]]);
    } }
  };

  var cena = CENAS[n]; T = cena.t || T; SAI = cena.sai || SAI;
  var partes = cena.monta().split("|");
  caixa = document.createElement("div");
  caixa.id = "abertura"; caixa.setAttribute("aria-hidden", "true");
  caixa.innerHTML = "<style>@font-face{font-family:Abertura;src:url(" + FONTE + ") format('woff2')}" +
    "#abertura{position:fixed;inset:0;z-index:9999;overflow:hidden;cursor:pointer;touch-action:none;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}" +
    "#abertura .ab{position:absolute;inset:0;will-change:transform;background:" + cena.fundo + "}#abertura .ab::before{content:'';position:absolute;inset:0 -30%;background:inherit}#abertura svg{position:absolute;inset:0;width:100%;height:100%}#abertura .mal text{paint-order:stroke;stroke:#fff;stroke-width:16px;stroke-linejoin:round}#abertura .tx{font-family:Abertura,Impact,sans-serif}" +
    "#abertura .mar{position:absolute;left:0;right:0;top:0;height:112%;background:" + Y + "}#abertura .mar i{position:absolute;left:0;right:0;bottom:99.800%;height:44px;background-size:120px 44px;background-repeat:repeat-x}" +
    "#abertura .geada i{position:absolute;left:0;right:0;top:99.800%;height:44px;background-size:120px 44px;background-repeat:repeat-x;transform:scaleY(-1)}" +
    "</style><div class='ab'>" + partes[0] + '<svg viewBox="0 0 400 760" style="overflow:hidden"><defs><clipPath id="abc"><path d="' + CORPO + '"/></clipPath><clipPath id="abf"><path d="M-900 -900H1300V655H-900Z"/></clipPath></defs>' + partes[1] + "</svg></div>";
  document.body.appendChild(caixa);
  function acaba() { if (fora) return; fora = true; caixa.remove(); }
  try { cena.anima(); } catch (e) { acaba(); return; }
  if (escolha) { window.ABERTURA_ANIM = anim; window.ABERTURA_T = T; if (window.ABERTURA_PARADA) return; }
  // um toque pula: some em 0,15 s e o toque não vaza para a página
  caixa.addEventListener("click", function () { caixa.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: "forwards" }); setTimeout(acaba, 150); });
  setTimeout(acaba, T + 30);
})();

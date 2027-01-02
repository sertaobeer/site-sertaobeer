/* Contas a pagar: abas Contas a pagar (boleto com vencimento, v2026.12.28t), Pix (v2026.12.24a) e Pagos (os dois juntos)
   Arquivo separado do app.js. A equipe cadastra o pagamento; o administrador copia a chave e o valor, paga no banco,
   marca como pago e anexa o comprovante, que todos veem. Dados e avisos: /api/pix (_worker.js). */
(function () {
  "use strict";
  var CADA = 3 * 60000; // confere a contagem a cada 3 min
  var tipo = "conta", aba = "pendente", lista = null, resumo = null, avisos = null, ultima = 0, sessaoVista = "";
  var pagando = null; // { id, arquivos } do cartão aberto em "Já paguei"
  var form = null, rascunho = {}; // rascunho do cadastro (um por aba): não se perde se a página fechar sem querer
  var ocupado = false;
  var aberta = 0, fotos = {}; // linha aberta na lista e fotos do boleto já baixadas

  function $(s, el) { return (el || document).querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function sessao() {
    try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? g : null; } catch (e) { return null; }
  }
  function admin() { var s = sessao(); return !!(s && s.u.admin); }
  function num(c) { return (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function brl(c) { return "R$ " + num(c); }
  function dia(s) { return s ? s.slice(8, 10) + "/" + s.slice(5, 7) + " às " + s.slice(11, 16) : ""; }
  function api(met, url, body) {
    var s = sessao();
    return fetch(url, { method: met, headers: { "Content-Type": "application/json", "X-Sessao": encodeURIComponent(s ? s.t : "") }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok) return j;
          var e = new Error(j.erro || "erro " + r.status);
          e.status = r.status;
          throw e;
        });
      });
  }
  // mesma regra do servidor: aceita 1250 · 1250,5 · 1.250,00 · 1250.50
  function centavos(v) {
    var s = String(v || "").replace(/[R$\s]/g, ""), n = NaN;
    if (/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(s)) n = Number(s.replace(/\./g, "").replace(",", "."));
    else if (/^\d+\.\d{1,2}$/.test(s)) n = Number(s);
    return n > 0 ? Math.round(n * 100) : null;
  }
  function tipoChave(c) {
    if (/^000201/.test(c)) return "Pix copia e cola";
    if (/@/.test(c)) return "E-mail";
    if (/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(c)) return "Chave aleatória";
    var d = c.replace(/\D/g, "");
    if (/^[\d.\/-]+$/.test(c) && d.length === 14) return "CNPJ";
    if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(c)) return "CPF";
    if (/^\+?[\d\s()-]+$/.test(c) && (/^\+|\(/.test(c) || d.length === 10 || d.length === 13)) return "Telefone";
    return "Chave Pix";
  }

  /* ---------- boleto ---------- */
  function mod10(s) {
    for (var i = s.length - 1, p = 2, t = 0; i >= 0; i--, p = 3 - p) { var x = s[i] * p; t += x > 9 ? x - 9 : x; }
    return String((10 - t % 10) % 10);
  }
  function mod11(s) {
    for (var i = s.length - 1, p = 2, t = 0; i >= 0; i--, p = p === 9 ? 2 : p + 1) t += s[i] * p;
    var r = t % 11;
    return String(r < 2 ? 0 : 11 - r);
  }
  // confere os dígitos e devolve { linha, centavos, vence } ou { erro }; leitor de código de barras manda 44 números e vira a linha digitável
  function lerBoleto(v) {
    var d = String(v || "").replace(/[\s.\-]/g, ""), i, b;
    if (!d) return { linha: "" };
    if (/\D/.test(d) || d.length < 15) return { erro: "Isso não é código de barras. Se for chave Pix, toque em Chave Pix ali em cima." };
    var conv = d[0] === "8", dv = conv && (d[2] === "8" || d[2] === "9") ? mod11 : mod10;
    if (d.length === 44) {
      b = d;
      if (conv) for (d = "", i = 0; i < 44; i += 11) d += b.substr(i, 11) + dv(b.substr(i, 11));
      else {
        var c = [b.slice(0, 4) + b.slice(19, 24), b.slice(24, 34), b.slice(34)];
        d = c.map(function (x) { return x + mod10(x); }).join("") + b[4] + b.slice(5, 19);
      }
    }
    if (d.length !== (conv ? 48 : 47)) return { erro: "O código tem " + d.length + " números, e o certo são " + (conv ? 48 : 47) + ". Confira." };
    if (conv) {
      for (i = 0; i < 48; i += 12) if (dv(d.substr(i, 11)) !== d[i + 11]) return { erro: "Tem número errado na " + (i / 12 + 1) + "ª parte do código. Confira." };
      b = d.replace(/(\d{11})\d/g, "$1");
      if (dv(b.slice(0, 3) + b.slice(4)) !== b[3]) return { erro: "Tem número errado no código. Confira." };
      return { linha: d, centavos: d[2] === "6" || d[2] === "8" ? Number(b.slice(4, 15)) || null : null };
    }
    var f = [d.slice(0, 10), d.slice(10, 21), d.slice(21, 32)];
    for (i = 0; i < 3; i++) if (mod10(f[i].slice(0, -1)) !== f[i].slice(-1)) return { erro: "Tem número errado na " + (i + 1) + "ª parte do código. Confira." };
    // dígito geral: confere também o valor e o vencimento
    var g = mod11(d.slice(0, 4) + d.slice(33) + d.slice(4, 9) + d.slice(10, 20) + d.slice(21, 31));
    if ((g === "0" ? "1" : g) !== d[32]) return { erro: "Tem número errado no código. Confira." };
    var fator = Number(d.slice(33, 37)); // desde 22/02/2025 a contagem recomeçou em 1000
    return { linha: d, centavos: Number(d.slice(37)) || null, vence: fator >= 1000 ? new Date(Date.UTC(2025, 1, 22) + (fator - 1000) * 864e5).toISOString().slice(0, 10) : null };
  }
  function linhaBonita(d) {
    return d.length === 47 ? d.replace(/^(.{5})(.{5})(.{5})(.{6})(.{5})(.{6})(.)(.{14})$/, "$1.$2 $3.$4 $5.$6 $7 $8") : d.replace(/(.{11})(.)/g, "$1-$2 ").trim();
  }
  // conta paga por chave Pix: código de barras é sempre 47 ou 48 números, o resto é chave
  function contaPix(p) { return p.tipo === "conta" && !!p.chave && !/^\d{47,48}$/.test(p.chave); }
  function hoje() { return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Fortaleza" }); }
  function prazo(v) {
    var n = Math.round((Date.parse(v) - Date.parse(hoje())) / 864e5), dt = v.slice(8, 10) + "/" + v.slice(5, 7) + (v.slice(0, 4) === hoje().slice(0, 4) ? "" : "/" + v.slice(0, 4));
    if (n < 0) return { t: "Venceu em " + dt, c: "ruim" };
    if (n < 2) return { t: (n ? "Vence amanhã, " : "Vence hoje, ") + dt, c: "atencao" };
    return { t: "Vence em " + dt, c: "" };
  }

  /* ---------- arquivos (foto ou PDF) ---------- */
  function lerArquivo(f) {
    if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
      if (f.size > 1300000) return Promise.reject(new Error("O PDF " + f.name + " passa de 1,3 MB. Mande uma foto dele."));
      return new Promise(function (ok, erro) {
        var r = new FileReader();
        r.onload = function () { ok({ nome: f.name, dados: String(r.result).replace(/^data:[^;,]*/, "data:application/pdf") }); };
        r.onerror = function () { erro(new Error("Não consegui ler o PDF.")); };
        r.readAsDataURL(f);
      });
    }
    return new Promise(function (ok, erro) {
      var img = new Image(), url = URL.createObjectURL(f);
      img.onload = function () {
        var k = Math.min(1, 1600 / Math.max(img.width, img.height)), cv = document.createElement("canvas"), q = 0.75, d;
        cv.width = Math.round(img.width * k);
        cv.height = Math.round(img.height * k);
        var cx = cv.getContext("2d");
        cx.fillStyle = "#fff"; // print com fundo transparente não pode virar preto
        cx.fillRect(0, 0, cv.width, cv.height);
        cx.drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        d = cv.toDataURL("image/jpeg", q);
        while (d.length > 900000 && q > 0.35) d = cv.toDataURL("image/jpeg", (q -= 0.1));
        ok({ nome: f.name || "foto.jpg", dados: d });
      };
      img.onerror = function () { URL.revokeObjectURL(url); erro(new Error("Não consegui abrir " + (f.name || "a foto") + ". Use foto ou PDF.")); };
      img.src = url;
    });
  }
  /* ---------- código de barras na foto (zxing-wasm, só baixa quando alguém manda foto) ---------- */
  var leitor = null;
  function carregarLeitor() {
    leitor = leitor || new Promise(function (ok, erro) {
      var s = document.createElement("script");
      s.src = "/zxing/leitor.js?v=3.1.9";
      s.onload = function () { ok(window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: function () { return "/zxing/leitor.wasm?v=3.1.9"; } }, fireImmediately: true })); };
      s.onerror = function () { s.remove(); erro(new Error("leitor não baixou")); };
      document.head.appendChild(s);
    }).catch(function (e) { leitor = null; throw e; });
    return leitor;
  }
  // foto escura: tira o chuvisco (média de 9 linhas, no sentido das barras) e separa claro de escuro pela luz de cada trecho
  function clarear(px) {
    var w = px.width, h = px.height, d = px.data, R = 4, n = 2 * R + 1, col = new Float32Array(w), y, x, i, g = new Float32Array(w * h), ac = new Float32Array(w + 1), J = 40;
    var c = function (x, y) { return d[(y * w + x) * 4 + 1]; };
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) g[y * w + x] = c(x, y);
    for (y = R; y < h - R; y++) {
      for (x = 0; x < w; x++) { for (i = -R, col[x] = 0; i <= R; i++) col[x] += g[(y + i) * w + x]; ac[x + 1] = ac[x] + (col[x] /= n); }
      for (x = 0; x < w; x++) {
        var a = Math.max(0, x - J), b = Math.min(w, x + J + 1), m = (ac[b] - ac[a]) / (b - a), v = Math.max(0, Math.min(255, 128 + (col[x] - m * 0.97) * 600 / (m + 8)));
        i = (y * w + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
  }
  // devolve o boleto conferido (como lerBoleto) ou null; tenta a foto reta e depois girada, porque foto torta não lê de primeira
  function lerFoto(f) {
    if (!/^image\//.test(f.type || "image/")) return Promise.resolve(null);
    var tenta = [[0, 2400], [0, 1300], [6, 2000], [-6, 2000], [13, 2000], [-13, 2000], [20, 2000], [-20, 2000], [0, 2400, 1], [4, 2400, 1], [-4, 2400, 1]], url = URL.createObjectURL(f), img = new Image();
    return Promise.all([carregarLeitor(), new Promise(function (ok, erro) { img.onload = ok; img.onerror = function () { erro(new Error("foto não abriu")); }; img.src = url; })]).then(function () {
      var cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
      var passo = function (i) {
        if (i >= tenta.length) return null;
        var a = tenta[i][0] * Math.PI / 180, k = Math.min(1, tenta[i][1] / Math.max(img.width, img.height)), w = img.width * k, h = img.height * k;
        cv.width = Math.ceil(w * Math.cos(a) + h * Math.abs(Math.sin(a)));
        cv.height = Math.ceil(h * Math.cos(a) + w * Math.abs(Math.sin(a)));
        cx.fillStyle = "#fff";
        cx.fillRect(0, 0, cv.width, cv.height);
        cx.translate(cv.width / 2, cv.height / 2);
        cx.rotate(a);
        cx.drawImage(img, -w / 2, -h / 2, w, h);
        var px = cx.getImageData(0, 0, cv.width, cv.height);
        if (tenta[i][2]) clarear(px);
        return window.ZXingWASM.readBarcodes(px, { formats: ["ITF"], tryHarder: true, maxNumberOfSymbols: 4 }).then(function (l) {
          for (var j = 0; j < l.length; j++) {
            var t = l[j].text.replace(/\D/g, ""), b = t.length === 44 ? lerBoleto(t) : null;
            if (b && b.linha) return b;
          }
          return new Promise(function (ok) { setTimeout(ok, 0); }).then(function () { return passo(i + 1); });
        });
      };
      return passo(0);
    }).then(function (b) { URL.revokeObjectURL(url); return b; }, function (e) { URL.revokeObjectURL(url); throw e; });
  }
  function lerFotos(arqs) {
    var f = form, el = function () { return form === f && $("#px-leitura"); }, poe = function (t, c) { if (el()) { el().className = "px-dica " + (c || ""); el().textContent = t; } };
    var img = arqs.filter(function (a) { return a.type !== "application/pdf" && !/\.pdf$/i.test(a.name); });
    if (!img.length) return poe("PDF fica guardado, mas o código eu só leio de foto. Tire um print do código de barras ou cole os números.", "ruim");
    poe("Lendo o código de barras…");
    var falhou = false;
    var prox = function (i) { return i >= img.length ? null : lerFoto(img[i]).catch(function () { falhou = true; return null; }).then(function (b) { return b || prox(i + 1); }); };
    Promise.resolve(prox(0)).then(function (b) {
      if (!el()) return;
      if (!b) return poe(falhou ? "O leitor não abriu. A foto ficou guardada: confira a internet e tente de novo, ou digite os números." : "Não consegui ler o código nesta foto. Tire outra só do código de barras, de perto, reta e sem sombra. Ou digite os números.", "ruim");
      var novo = f.chave.replace(/\D/g, "") !== b.linha;
      f.chave = $("#px-chave").value = b.linha;
      if (novo && b.centavos) f.valor = $("#px-valor").value = "";
      if (novo && b.vence) f.vence = $("#px-vence").value = "";
      conferirCodigo();
      poe("Código lido e conferido. " + (b.centavos && b.vence ? "Confira o valor e o vencimento." : b.centavos ? "Falta colocar o vencimento: ele não vem neste código." : b.vence ? "Falta colocar o valor: ele não vem neste código." : "Falta colocar o valor e o vencimento: eles não vêm neste código."), "certo");
    });
  }
  // abre a câmera/galeria/arquivos; o seletor é criado na hora para o mesmo arquivo poder ser escolhido de novo
  function escolher(depois) {
    var i = document.createElement("input");
    i.type = "file";
    i.accept = "image/*,application/pdf";
    i.multiple = true;
    i.id = "px-arquivo";
    i.hidden = true;
    i.addEventListener("change", function () {
      var crus = [].slice.call(i.files, 0, 4);
      Promise.all(crus.map(lerArquivo)).then(function (l) { depois(l, crus); }).catch(function (e) { diz(e.message, "ruim"); }).then(function () { i.remove(); });
    });
    var velho = $("#px-arquivo");
    if (velho) velho.remove();
    document.body.appendChild(i);
    i.click();
  }
  function ver(id) {
    api("GET", "/api/pix/arquivo/" + id).then(function (a) {
      var bin = atob(a.dados.split(",")[1]), u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      var url = URL.createObjectURL(new Blob([u8], { type: a.mime })), pdf = a.mime === "application/pdf";
      var v = document.createElement("div");
      v.className = "px-ver";
      v.setAttribute("role", "dialog");
      v.setAttribute("aria-label", a.nome);
      v.innerHTML = '<div class="px-ver-topo"><span>' + esc(a.nome) + '</span><div>' +
        '<a class="btn small" href="' + url + '" target="_blank" rel="noopener">Abrir</a><a class="btn small" href="' + url + '" download="' + esc(a.nome) + '">Baixar</a>' +
        '<button class="btn small" type="button" data-px-fecha>Fechar</button></div></div>' +
        '<div class="px-ver-corpo">' + (pdf ? '<iframe title="' + esc(a.nome) + '" src="' + url + '"></iframe>' : '<img alt="' + esc(a.nome) + '" src="' + url + '">') + "</div>";
      v.addEventListener("click", function (ev) {
        if (!ev.target.closest("[data-px-fecha]") && !ev.target.classList.contains("px-ver-corpo")) return;
        v.remove();
        URL.revokeObjectURL(url);
      });
      document.body.appendChild(v);
      $("[data-px-fecha]", v).focus();
    }).catch(function (e) { diz("Não consegui abrir o arquivo: " + e.message, "ruim"); });
  }

  /* ---------- tela ---------- */
  function diz(t, cls, extra) {
    var el = $("#px-msg");
    if (!el) return;
    el.className = "px-msg " + (cls || "");
    el.textContent = t || "";
    if (extra) { el.appendChild(document.createElement("br")); el.appendChild(extra); }
    if (t && cls) el.scrollIntoView({ block: "nearest" });
  }
  function htmlArqs(arqs, oque) {
    return '<div class="px-arqs">' + arqs.map(function (a, i) {
      return '<span class="px-arq"><span>' + esc(a.nome) + '</span><button type="button" data-px-tira="' + i + '" aria-label="Tirar ' + esc(a.nome) + '">×</button></span>';
    }).join("") + '<button class="btn small" type="button" data-px-junta>' + (arqs.length ? (/^Tirar/.test(oque) ? "Tirar outra foto" : "Adicionar outro") : oque) + "</button></div>";
  }
  function htmlItem(p) {
    var adm = admin(), pago = p.status === "pago", conta = p.tipo === "conta", cpix = contaPix(p), t = conta && !cpix ? "Código de barras" : tipoChave(p.chave), aberto = pagando && pagando.id === p.id;
    var arqs = function (tipo, rot) {
      var l = p.arquivos.filter(function (a) { return a.tipo === tipo; });
      return l.map(function (a, i) { return '<button class="link" type="button" data-px-ver="' + a.id + '">Ver ' + rot + (l.length > 1 ? " " + (i + 1) : "") + "</button>"; }).join("");
    };
    var comp = arqs("comprovante", "comprovante"), nota = arqs("nota", "nota fiscal") + arqs("boleto", "boleto"), h = "", pz = conta && prazo(p.vence), ab = aberta === p.id;
    var lin = '<button class="px-linha" type="button" data-px-abre aria-expanded="' + ab + '"><span class="px-nome"><b>' + esc(p.empresa) + '</b><small class="' + (!pago && pz ? pz.c : "") + '">' +
      (pago ? (conta ? "Conta paga " : "Pix pago ") + dia(p.pago_em) : conta ? pz.t + (cpix ? " · Pix" : "") + (p.mensal ? " · mensal" : "") : (p.motoboy ? "Motoboy " + p.motoboy.slice(8, 10) + "/" + p.motoboy.slice(5, 7) + " · " : p.nota ? "Nota " + esc(p.nota) + " · " : "") + "por " + esc(p.por)) + '</small></span><span class="px-dir"><b class="px-v">' + brl(p.centavos) + "</b>" + (pago ? SELO : "") + "</span></button>";
    if (!ab) return '<article class="px-item" data-id="' + p.id + '">' + lin + "</article>";
    var bol = p.arquivos.filter(function (a) { return a.tipo === "boleto"; })[0];
    if (bol && fotos[bol.id] !== null) h += '<button class="px-foto" type="button" data-px-ver="' + bol.id + '" aria-label="Ver boleto em tela cheia">' + (fotos[bol.id] ? '<img alt="Boleto" src="' + fotos[bol.id] + '">' : "Abrindo o boleto…") + "</button>";
    if (conta) h += pago ? '<p class="px-sub">' + pz.t.replace(/^Vence (hoje, |amanhã, |em )/, "Vencimento ").replace("Venceu em", "Vencimento") + "</p>" : "";
    if (p.alterado_em) h += '<p class="px-alerta">Alterado por ' + esc(p.alterado_por) + ", " + dia(p.alterado_em) + "</p>";
    if (!pago && !p.chave) h += '<p class="px-sub">' + (bol ? "Sem código digitado. Use a foto do boleto." : "O boleto deste mês ainda não foi colocado. Se tiver, toque em " + (p.mensal ? "Colocar boleto ou mudar valor." : "Corrigir.")) + "</p>";
    else if (!pago) h += '<div class="px-chave ' + (p.chave.length > 60 ? "longa" : "") + '"><small>' + t + "</small><span>" + esc(conta && !cpix ? linhaBonita(p.chave) : p.chave) + "</span></div>";
    if (p.produtos) h += '<p class="px-prod"><span class="px-sub">' + (p.motoboy ? "Motoboy" : "Chegando") + '</span>' + esc(p.produtos) + "</p>";
    if (pago) h += '<p class="px-sub">' + (conta ? "Pago" : "Pix pago") + ' por ' + esc(p.pago_por) + ", " + dia(p.pago_em) + (comp ? "" : " · sem comprovante") + "</p>";
    if (!pago && adm && !aberto)
      h += '<div class="px-bts px-acoes">' + (conta && !cpix ? (p.chave ? '<button class="btn" type="button" data-px-copia="chave" style="grid-column:1/-1">Copiar código de barras</button>' : "") : '<button class="btn" type="button" data-px-copia="chave">Copiar chave</button><button class="btn" type="button" data-px-copia="valor">Copiar valor</button>') + '<button class="btn primary" type="button" data-px-pagar>Já paguei</button></div>';
    if (aberto)
      h += '<div class="px-pagar"><p>Anexe o comprovante. Se não estiver com ele agora, dá para anexar depois.</p>' + htmlArqs(pagando.arquivos, "Anexar comprovante") +
        '<div class="px-bts"><button class="btn" type="button" data-px-nao>Voltar</button><button class="btn primary" type="button" data-px-confirma>Marcar como pago</button></div></div>';
    if (!pago && !adm) h += '<p class="px-sub">Aguardando pagamento</p>';
    var links = comp + nota;
    if (pago && adm) links += '<button class="link" type="button" data-px-comp>Anexar comprovante</button><button class="link" type="button" data-px-desfaz>Não foi pago</button>';
    if (!pago && (adm || p.meu) && !aberto) links += (p.motoboy ? "" : '<button class="link" type="button" data-px-edita>' + (p.mensal && !p.chave && !bol ? "Colocar boleto ou mudar valor" : "Corrigir") + '</button>') + '<button class="link" type="button" data-px-cancela>Cancelar</button>';
    h += '<p class="px-sub">' + (p.nota ? "Nota " + esc(p.nota) + " · " : "") + (p.origem ? "Conta mensal, criada sozinha em " + dia(p.criado_em) : "Cadastrado por " + esc(p.por) + ", " + dia(p.criado_em)) + "</p>";
    if (links) h += '<div class="px-links">' + links + "</div>";
    return '<article class="px-item aberta" data-id="' + p.id + '">' + lin + '<div class="px-det">' + h + "</div></article>";
  }
  // a foto do boleto só é baixada quando a conta é aberta
  function buscarFoto(p) {
    var a = p.arquivos.filter(function (x) { return x.tipo === "boleto"; })[0];
    if (!a || a.id in fotos) return;
    api("GET", "/api/pix/arquivo/" + a.id).then(function (r) { fotos[a.id] = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(r.dados) ? r.dados : null; }, function () { return "erro"; }).then(function (e) {
      var b = $('.px-foto[data-px-ver="' + a.id + '"]');
      if (!b) return;
      if (e || fotos[a.id] === null) b.className = "btn", b.textContent = "Ver boleto";
      else b.innerHTML = '<img alt="Boleto" src="' + fotos[a.id] + '">';
    });
  }
  function htmlLista() {
    if (!lista) return '<p class="px-vazio">Carregando…</p>';
    if (!lista.length) return '<p class="px-vazio">' + (aba === "pago" ? "Nada pago ainda." : tipo === "conta" ? "Nenhuma conta a pagar." : "Nenhum Pix a pagar.") + "</p>";
    return '<div class="px-lista">' + lista.map(htmlItem).join("") + "</div>" + (aba === "pago" && lista.length >= 100 ? '<p class="px-sub">Mostrando os 100 pagamentos mais recentes.</p>' : "");
  }
  function pinta() {
    var c = $("#px-corpo");
    if (!c) return;
    var r = resumo && resumo[tipo], n = function (t) { return resumo && resumo[t].n ? '<span class="px-n">' + resumo[t].n + "</span>" : ""; };
    var bn = $("#modal [data-px-novo]");
    if (bn) bn.textContent = tipo === "conta" ? "Nova conta" : "Novo Pix";
    c.innerHTML =
      '<div class="px-abas" role="tablist">' + [["conta", "Contas a pagar"], ["pix", "Pix"], ["pago", "Pagos"]].map(function (x) {
        return '<button type="button" role="tab" data-px-aba="' + x[0] + '" aria-selected="' + (x[0] === (aba === "pago" ? "pago" : tipo)) + '">' + x[1] + (x[0] === "pago" ? "" : n(x[0])) + "</button>";
      }).join("") + "</div>" +
      (aba === "pendente" && r && r.n ? '<div class="px-total"><span>Total a pagar</span><b>' + brl(r.centavos) + "</b></div>" : "") + htmlLista();
  }
  function pagina(tit, corpo, novo) {
    var velho = $("#modal");
    if (velho) velho.remove();
    var div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="px-t"><div class="px-topo"><h3 id="px-t">' + tit + "</h3>" +
      (novo ? '<button class="btn primary" type="button" data-px-novo>Novo Pix</button>' : "") + '</div><div id="px-msg" class="px-msg" role="status"></div>' + corpo + "</div>";
    div.addEventListener("click", clique);
    window.scrollTo(0, 0); // no celular o topo rola junto: sem isto a tela inicial aparece por cima da página
    document.body.appendChild(div);
    return div;
  }
  function abrir(texto, cls) {
    if (!sessao()) return;
    pagando = null;
    aberta = 0;
    pagina("Contas a pagar", '<div id="px-avisos"></div>' + '<div id="px-corpo" style="display:grid;gap:14px"></div>', true);
    if (texto) diz(texto, cls);
    pinta();
    carregar();
    lerAvisos();
  }
  function carregar() {
    var qual = aba, qt = tipo;
    return api("GET", "/api/pix?tipo=" + qt + "&status=" + qual).then(function (r) {
      if (qual !== aba || qt !== tipo) return;
      lista = r.lista;
      contar(r.resumo);
      pinta();
    }).catch(function (e) { diz("Não consegui carregar: " + e.message, "ruim"); });
  }

  /* ---------- cadastro ---------- */
  function abrirForm(p) {
    var conta = (p ? p.tipo : tipo) === "conta";
    if (p && conta) form = { tipo: "conta", id: p.id, rev: p.rev, empresa: p.empresa, forma: contaPix(p) ? "pix" : "boleto", pix: contaPix(p) ? p.chave : "", chave: p.chave && !contaPix(p) ? linhaBonita(p.chave) : "", valor: num(p.centavos), vence: p.vence, mensal: !!p.mensal, arquivos: [], temFoto: p.arquivos.some(function (a) { return a.tipo === "boleto"; }) };
    else if (p) form = { tipo: "pix", id: p.id, rev: p.rev, empresa: p.empresa, chave: p.chave, valor: num(p.centavos), nota: p.nota || "", produtos: p.produtos || "", arquivos: [] };
    else form = rascunho[tipo] = rascunho[tipo] || { tipo: tipo, empresa: "", forma: "boleto", pix: "", chave: "", valor: "", vence: "", mensal: false, nota: "", produtos: "", arquivos: [] };
    var f = form;
    var campo = function (k, rot, dica, extra) { return '<div class="field"><label for="px-' + k + '">' + rot + '</label><input id="px-' + k + '" name="' + k + '" value="' + esc(f[k]) + '" placeholder="' + dica + '" ' + (extra || "") + "></div>"; };
    var pe = '<div class="actions"><button class="btn" type="button" data-px-sair>Voltar</button><button class="btn primary" type="submit" id="px-salvar">' + (f.id ? "Salvar" : "Cadastrar") + "</button></div></form>";
    var ini = '<form class="px-form" id="px-form" autocomplete="off" novalidate>';
    var div = conta ? pagina(f.id ? "Corrigir conta" : "Nova conta a pagar", ini +
      '<div class="px-forma" role="group" aria-label="Como vai pagar">' + [["boleto", "Boleto"], ["pix", "Chave Pix"]].map(function (x) { return '<button type="button" data-px-forma="' + x[0] + '" aria-pressed="' + (f.forma === x[0]) + '">' + x[1] + "</button>"; }).join("") + "</div>" +
      '<div class="field px-scan" data-so="boleto"><label>Foto do código de barras</label><div id="px-form-arqs">' + htmlArqs(f.arquivos, f.temFoto ? "Tirar outra foto" : "Tirar foto ou escolher") + '</div><small class="px-dica" id="px-leitura">' + LEITURA + "</small></div>" +
      campo("empresa", "Qual é a conta", "Toque abaixo ou escreva", 'maxlength="100"') +
      '<div class="px-sug">' + ["Energia", "Internet", "Água", "Aluguel"].map(function (x) { return '<button class="btn small" type="button" data-px-sug="' + x + '">' + x + "</button>"; }).join("") + "</div>" +
      '<div class="field" data-so="pix"><label for="px-pix">Chave Pix ou copia e cola</label><div class="px-lado"><input id="px-pix" name="pix" maxlength="600" value="' + esc(f.pix) + '" placeholder="Telefone, CNPJ, CPF, e-mail ou código" autocapitalize="off" spellcheck="false"><button class="btn" type="button" data-px-colar>Colar</button></div></div>' +
      '<div class="field" data-so="boleto"><label for="px-chave">Código de barras</label><div class="px-lado"><input id="px-chave" name="chave" maxlength="80" inputmode="numeric" value="' + esc(f.chave) + '" placeholder="Digite ou cole os números"><button class="btn" type="button" data-px-colar>Colar</button></div><small class="px-dica" id="px-dica">' + DICA + '</small></div>' +
      '<div class="px-dupla">' + campo("valor", "Valor (R$)", "0,00", 'inputmode="decimal"') + campo("vence", "Vencimento", "", 'type="date"') + "</div>" +
      '<label class="px-mensal"><input type="checkbox" id="px-mensal"' + (f.mensal ? " checked" : "") + '><span><b>Conta mensal</b><small>Quando for paga, a do mês seguinte aparece sozinha.</small></span></label>' + pe, false)
      : pagina(f.id ? "Corrigir Pix" : "Novo Pix a pagar", ini +
      campo("empresa", "Empresa ou pessoa", "Quem vai receber", 'maxlength="100"') +
      '<div class="field"><label for="px-chave">Chave Pix ou copia e cola</label><div class="px-lado"><input id="px-chave" name="chave" maxlength="600" value="' + esc(f.chave) + '" placeholder="CNPJ, telefone, e-mail ou código" autocapitalize="off" spellcheck="false"><button class="btn" type="button" data-px-colar>Colar</button></div></div>' +
      '<div class="px-dupla">' + campo("valor", "Valor (R$)", "0,00", 'inputmode="decimal"') + campo("nota", "Número da nota (opcional)", "Ex.: 12345", 'maxlength="60"') + "</div>" +
      '<div class="field"><label for="px-produtos">Produtos que estão chegando</label><textarea id="px-produtos" name="produtos" maxlength="1500" placeholder="Ex.: 20 caixas de Heineken 600 ml">' + esc(f.produtos) + "</textarea></div>" +
      '<div class="field"><label>Nota fiscal (foto ou PDF)</label><div id="px-form-arqs">' + htmlArqs(f.arquivos, "Anexar nota") + "</div></div>" + pe, false);
    if (conta) formaDaConta();
    if (conta) $("#px-chave", div).addEventListener("change", conferirCodigo);
    if (conta) $("#px-mensal", div).addEventListener("change", function (ev) { f.mensal = ev.target.checked; });
    $("#px-form", div).addEventListener("input", function (ev) { if (ev.target.name) f[ev.target.name] = ev.target.value; });
    $("#px-valor", div).addEventListener("blur", function (ev) { var c = centavos(ev.target.value); if (c) ev.target.value = f.valor = num(c); });
    $("#px-form", div).addEventListener("submit", function (ev) { ev.preventDefault(); salvar(false); });
  }
  function formaDaConta() {
    document.querySelectorAll("#px-form [data-so]").forEach(function (e) { e.hidden = e.dataset.so !== form.forma; });
    document.querySelectorAll("#px-form [data-px-forma]").forEach(function (e) { e.setAttribute("aria-pressed", e.dataset.pxForma === form.forma); });
  }
  // confere o código e aproveita o valor e o vencimento que vêm dentro dele
  var DICA = "Os números entram sozinhos pela foto. Dá para corrigir aqui.", LEITURA = "Os números, o valor e o vencimento entram sozinhos. Chegue perto e deixe o código reto.";
  function conferirCodigo() {
    var b = lerBoleto(form.chave), el = $("#px-dica"), veio = [];
    if (!el) return b;
    if (b.linha) form.chave = $("#px-chave").value = linhaBonita(b.linha);
    if (b.centavos && !centavos(form.valor)) { form.valor = $("#px-valor").value = num(b.centavos); veio.push("valor"); }
    if (b.vence && !form.vence) { form.vence = $("#px-vence").value = b.vence; veio.push("vencimento"); }
    el.className = "px-dica " + (b.erro ? "ruim" : b.linha ? "certo" : "");
    el.textContent = b.erro || (b.linha ? "Código conferido." + (veio.length ? " Preenchi o " + veio.join(" e o ") + ": confira com o boleto." : "") : DICA);
    return b;
  }
  function salvar(confirmar) {
    if (ocupado) return;
    var f = form, foca = function (id, t) { diz(t, "ruim"); $("#px-" + id).focus(); };
    var conta = f.tipo === "conta", cpix = conta && f.forma === "pix", bol = conta && !cpix ? conferirCodigo() : null;
    if (f.empresa.trim().length < 2) return foca("empresa", conta ? "Preencha qual é a conta." : "Preencha a empresa ou pessoa.");
    if (bol && bol.erro) return foca("chave", bol.erro);
    if (cpix && f.pix.trim().length < 5) return foca("pix", "Preencha a chave Pix.");
    if (!conta && f.chave.trim().length < 5) return foca("chave", "Preencha a chave Pix.");
    if (!centavos(f.valor)) return foca("valor", "Confira o valor. Exemplo: 1.250,00");
    if (conta && !f.vence) return foca("vence", "Preencha a data de vencimento.");
    if (bol && !bol.linha && !f.arquivos.length && !f.temFoto && !f.mensal) return foca("chave", "Coloque o código de barras ou a foto do boleto. Só a conta mensal pode ficar sem.");
    ocupado = true;
    var b = $("#px-salvar");
    b.disabled = true;
    b.textContent = "Salvando…";
    diz("");
    api(f.id ? "PATCH" : "POST", "/api/pix" + (f.id ? "/" + f.id : ""), { tipo: f.tipo, forma: f.forma, vence: f.vence, mensal: !!f.mensal, empresa: f.empresa, chave: cpix ? f.pix : conta ? bol.linha : f.chave, valor: f.valor, nota: f.nota, produtos: f.produtos, arquivos: cpix ? [] : f.arquivos, rev: f.rev, confirmar: confirmar }).then(function (r) {
      var a = r.aviso, saiu = a && (a.whats === "enviado" || a.aparelhos > 0);
      if (!f.id) delete rascunho[f.tipo];
      form = null;
      tipo = f.tipo;
      aba = "pendente";
      lista = null;
      abrir((conta ? (f.id ? "Conta corrigida." : "Conta cadastrada.") : f.id ? "Pix corrigido." : "Pix cadastrado.") + (!a ? "" : saiu ? " O aviso foi enviado para o administrador." : " O aviso automático não saiu: fale com o administrador."), a && !saiu ? "atencao" : "");
    }).catch(function (e) {
      if (!f.id && e.status === 409) {
        var bt = document.createElement("button");
        bt.className = "btn small";
        bt.type = "button";
        bt.textContent = "Cadastrar mesmo assim";
        bt.addEventListener("click", function (ev) { ev.stopPropagation(); salvar(true); });
        diz(e.message, "atencao", bt);
      } else diz("Não salvou: " + e.message, "ruim");
    }).then(function () {
      ocupado = false;
      if ($("#px-salvar")) { $("#px-salvar").disabled = false; $("#px-salvar").textContent = f.id ? "Salvar" : "Cadastrar"; }
    });
  }

  /* ---------- avisos do administrador ---------- */
  function podePush() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
  function inscricao() {
    if (!podePush()) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; }).catch(function () { return null; });
  }
  // v2026.12.31x: tela Notificações (menu Ajustes). Ligar e desligar vale só para o aparelho em que a pessoa está
  var EVENTOS = [["conta", "Conta a pagar nova", "Quando alguém cadastra ou muda uma conta"], ["pix", "Pix a pagar novo", "Quando alguém cadastra ou muda um Pix"], ["vence", "Conta vencendo hoje", "Um aviso por dia, de manhã, com as de hoje e as atrasadas"], ["pago", "Conta ou Pix pago", "Quando o administrador marca como pago"]];
  var EV_CAIXA = ["caixa", "Fechamento e abertura do caixa", "Resumo ao fechar o turno e se abriu com o mesmo valor"]; // v2027.01.02f: só Tálisson, Keoma e Moacir
  function eventos() { return (avisos && avisos.caixa ? [EV_CAIXA] : []).concat(admin() ? EVENTOS : EVENTOS.slice(3)); } // a equipe só recebe o de pagamento feito
  function naoSalvo() { try { return JSON.parse(localStorage.getItem("avisos-nao") || "[]"); } catch (e) { return []; } }
  function lerAvisos() {
    return Promise.all([api("GET", "/api/pix/avisos"), inscricao()]).then(function (r) {
      var s = r[1];
      return (s ? api("POST", "/api/pix/avisos/aparelho/este", { endpoint: s.endpoint }) : Promise.resolve({ ligado: false })).then(function (e) {
        avisos = r[0];
        avisos.aqui = e.ligado && Notification.permission === "granted";
        avisos.nao = e.ligado ? e.nao : naoSalvo();
        avisos.endpoint = s ? s.endpoint : "";
        pintaAvisos();
      });
    }).catch(function (e) { diz("Não consegui ler as notificações: " + e.message, "ruim"); });
  }
  function chavinha(on, attr, tit, sub, para) {
    return '<button class="av-lin" type="button" role="switch" aria-checked="' + !!on + '" ' + attr + (para ? " disabled" : "") + "><span><b>" + tit + "</b><small>" + sub + "</small></span><i></i></button>";
  }
  function pintaAvisos() {
    var at = $("#px-avisos"), el = $("#av-corpo"), on = avisos.aqui;
    if (at) at.innerHTML = '<button class="av-atalho" type="button" data-av-abre><span>' + (on ? "Notificações ligadas neste aparelho" : admin() ? "Receber notificação de conta e Pix" : "Receber aviso quando for pago") + "</span><b>" + (on ? "Ajustar" : "Ligar") + "</b></button>";
    if (!el) return;
    var ios = /iPhone|iPad/.test(navigator.userAgent), falta = "";
    if (!podePush()) falta = ios && !navigator.standalone ? "No iPhone só funciona pelo ícone do painel. No Safari, toque em Compartilhar e em Adicionar à Tela de Início. Depois abra por esse ícone e volte aqui." : "Este navegador não aceita notificações.";
    else if (Notification.permission === "denied") falta = ios ? "As notificações estão bloqueadas. No iPhone, abra Ajustes, Notificações, Sertão Beer e permita." : "As notificações estão bloqueadas neste navegador. Clique no ícone ao lado do endereço do site e permita as notificações.";
    var zap = avisos.whats && avisos.whatsLigado, za = $("#av-zap") && $("#av-zap").open;
    el.innerHTML = '<div class="av-cx">' + chavinha(on, "data-av-liga", "Notificações neste aparelho", on ? "Ligadas" : "Desligadas", !!falta) + "</div>" +
      (falta ? '<p class="px-msg atencao">' + falta + "</p>" : "") +
      '<div class="av-cx' + (on ? "" : " off") + '">' + eventos().map(function (e) { return chavinha(avisos.nao.indexOf(e[0]) < 0, 'data-av-ev="' + e[0] + '"', e[1], e[2], !on); }).join("") + "</div>" +
      (on ? '<div><button class="btn" type="button" data-px-testa="aparelho">Mandar um teste</button></div>' : "") +
      htmlAvCaixa() +
      (!admin() ? "" : '<details class="px-avisos" id="av-zap"' + (za ? " open" : "") + "><summary>Também por WhatsApp: " + (zap ? "ligado" : "desligado") + '</summary><div class="px-avisos-corpo"><div class="field"><label for="px-zap">Conta e Pix novos chegam neste número. Para desligar, apague e salve.</label>' +
      (avisos.whatsLigado ? "" : "<p>O WhatsApp do site ainda não está configurado no Cloudflare.</p>") +
      '<div class="px-lado"><input id="px-zap" type="tel" inputmode="tel" placeholder="DDD e número" value="' + esc(avisos.whats.replace(/^55/, "")) + '"><button class="btn small" type="button" data-px-zap>Salvar</button></div>' +
      (zap ? '<div class="px-bts"><button class="btn small" type="button" data-px-testa="whats">Testar</button></div>' : "") + "</div></div></details>");
  }
  // quem recebe o aviso do caixa: mostra se cada um já tem aparelho ligado e guarda o WhatsApp particular
  function htmlAvCaixa() {
    if (!avisos.caixa) return "";
    return '<div class="av-cx av-quem"><p><b>Quem recebe o aviso do caixa</b><small>Só estas pessoas. Com o número salvo, chega também no WhatsApp particular.</small></p>' + avisos.caixa.map(function (q) {
      return '<div class="av-q"><label for="av-q' + q.id + '"><b>' + esc(q.nome) + '</b><small class="' + (q.aparelhos || q.zap ? "" : "falta") + '">' + (q.aparelhos ? q.aparelhos + (q.aparelhos > 1 ? " aparelhos ligados" : " aparelho ligado") : q.zap ? "Só pelo WhatsApp" : "Ainda não recebe") + '</small></label><div class="px-lado"><input id="av-q' + q.id + '" type="tel" inputmode="tel" placeholder="DDD e número" value="' + esc(q.zap.replace(/^55/, "")) + '"><button class="btn small" type="button" data-av-q="' + q.id + '">Salvar</button></div></div>';
    }).join("") + (avisos.whatsLigado ? "" : '<p><small>O WhatsApp do site ainda não está configurado no Cloudflare.</small></p>') + "</div>";
  }
  function abrirAvisos() {
    if (!sessao()) return;
    form = null;
    pagina("Notificações", '<div id="av-corpo" class="av"><p class="px-vazio">Carregando…</p></div>');
    lerAvisos();
  }
  function ligarPush() {
    // a permissão precisa ser pedida direto no toque (exigência do iPhone)
    return Notification.requestPermission().then(function (p) {
      if (p !== "granted") throw new Error("a permissão não foi dada. Toque de novo e escolha Permitir");
      return navigator.serviceWorker.register("/sw.js").then(function () { return navigator.serviceWorker.ready; });
    }).then(function (reg) {
      var s = avisos.chave.replace(/-/g, "+").replace(/_/g, "/"), b = atob(s), k = new Uint8Array(b.length);
      for (var i = 0; i < b.length; i++) k[i] = b.charCodeAt(i);
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
    }).then(function (sub) { return api("POST", "/api/pix/avisos/aparelho", { inscricao: sub.toJSON(), nao: avisos.nao }); }).then(function () { marcaOff(false); });
  }
  // o computador do caixa também recebe pelo aviso de pedidos: avisa aquele lado que aqui ligou ou desligou
  function marcaOff(sim) {
    try { if (sim) localStorage.setItem("avisos-off", "1"); else localStorage.removeItem("avisos-off"); } catch (e) { /* sem espaço */ }
    if (window.pedidoRefaz) window.pedidoRefaz();
  }
  // sai primeiro do servidor: se a internet falhar no meio, a chavinha continua mostrando ligada
  function desligarPush() {
    return inscricao().then(function (s) {
      return s && api("POST", "/api/pix/avisos/aparelho/remover", { endpoint: s.endpoint }).then(function () { return s.unsubscribe().catch(function () {}); });
    }).then(function () { marcaOff(true); });
  }
  function mudarAviso(b, promessa, texto) {
    if (ocupado) return;
    ocupado = true;
    b.disabled = true;
    b.setAttribute("aria-checked", String(b.getAttribute("aria-checked") !== "true"));
    promessa().then(function () { diz(texto); }, function (e) { diz("Não mudou: " + e.message, "ruim"); }).then(lerAvisos).then(function () { ocupado = false; });
  }

  /* ---------- cliques ---------- */
  function copiar(b, texto) {
    var rot = b.textContent;
    var deu = function () { b.textContent = "Copiado"; setTimeout(function () { b.textContent = rot; }, 1800); };
    navigator.clipboard.writeText(texto).then(deu).catch(function () { diz("O aparelho não deixou copiar. Segure o dedo no texto para copiar: " + texto, "ruim"); });
  }
  function acao(b, promessa, texto) {
    if (ocupado) return;
    ocupado = true;
    b.disabled = true;
    promessa().then(function (r) { pagando = null; diz(typeof texto === "function" ? texto(r) : texto); return carregar(); })
      .catch(function (e) { diz(e.message, "ruim"); if (e.status === 409) { pagando = null; return carregar(); } })
      .then(function () { ocupado = false; b.disabled = false; });
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b) return;
    var d = b.dataset, art = b.closest(".px-item"), p = art && lista && lista.find(function (x) { return x.id === Number(art.dataset.id); });
    if ("avAbre" in d) return abrirAvisos();
    if ("avLiga" in d) return avisos.aqui ? mudarAviso(b, desligarPush, "Notificações desligadas neste aparelho.") : mudarAviso(b, ligarPush, "Notificações ligadas neste aparelho.");
    if (d.avEv) {
      var nao = avisos.nao.filter(function (x) { return x !== d.avEv; });
      if (nao.length === avisos.nao.length) nao.push(d.avEv);
      return mudarAviso(b, function () { return api("POST", "/api/pix/avisos/aparelho/escolher", { endpoint: avisos.endpoint, nao: nao }).then(function () { try { localStorage.setItem("avisos-nao", JSON.stringify(nao)); } catch (e) {} }); }, "");
    }
    if ("pxNovo" in d) return abrirForm(null);
    if (d.pxSug) { form.empresa = $("#px-empresa").value = d.pxSug; return; }
    if (d.pxForma) { form.forma = d.pxForma; diz(""); return formaDaConta(); }
    if ("pxSair" in d) { form = null; return abrir(); }
    if (d.pxAba) { if (d.pxAba !== (aba === "pago" ? "pago" : tipo)) { aba = d.pxAba === "pago" ? "pago" : "pendente"; if (d.pxAba !== "pago") tipo = d.pxAba; lista = null; pagando = null; aberta = 0; diz(""); pinta(); carregar(); } return; }
    if (d.pxVer) return ver(d.pxVer);
    if ("pxColar" in d) {
      return navigator.clipboard.readText().then(function (t) { if (form.forma === "pix") { form.pix = $("#px-pix").value = t.replace(/[\r\n\t]+/g, "").trim(); return; } form.chave = $("#px-chave").value = t.replace(/[\r\n\t]+/g, "").trim(); if (form.tipo === "conta") conferirCodigo(); })
        .catch(function () { $(form.forma === "pix" ? "#px-pix" : "#px-chave").focus(); diz("O navegador não deixou colar. Segure o dedo no campo e escolha Colar.", "atencao"); });
    }
    if ("pxJunta" in d || d.pxTira) {
      var dono = $("#px-form") ? form : pagando;
      var refaz = function () { if ($("#px-form")) $("#px-form-arqs").innerHTML = htmlArqs(form.arquivos, form.tipo === "conta" ? "Tirar foto ou escolher" : "Anexar nota"); else pinta(); };
      if (d.pxTira) { dono.arquivos.splice(Number(d.pxTira), 1); return refaz(); }
      return escolher(function (l, crus) { dono.arquivos = dono.arquivos.concat(l).slice(0, 4); refaz(); if (dono === form && form.tipo === "conta" && $("#px-form")) lerFotos(crus); });
    }
    if (d.avQ) return api("POST", "/api/pix/avisos/caixa", { id: Number(d.avQ), numero: $("#av-q" + d.avQ).value }).then(function (r) { diz(r.zap ? "Número salvo." : "Número apagado."); return lerAvisos(); }).catch(function (e) { diz(e.message, "ruim"); });
    if ("pxZap" in d) return api("POST", "/api/pix/avisos/whats", { numero: $("#px-zap").value }).then(function (r) { diz(r.whats ? "Número salvo. Toque em Testar para conferir." : "Aviso por WhatsApp desligado."); return lerAvisos(); }).catch(function (e) { diz(e.message, "ruim"); });
    if (d.pxTesta) {
      b.disabled = true;
      return api("POST", "/api/pix/avisos/teste", { onde: d.pxTesta, endpoint: avisos.endpoint }).then(function (r) {
        var ok = d.pxTesta === "whats" ? r.aviso.whats === "enviado" : r.aviso.aparelhos > 0;
        diz(ok ? "Teste enviado. Veja se chegou." : "O teste não saiu. " + (r.aviso.erro || "Desligue e ative de novo."), ok ? "" : "ruim");
      }).catch(function (e) { diz(e.message, "ruim"); }).then(function () { b.disabled = false; });
    }
    if (!p) return;
    if ("pxAbre" in d) {
      var ja = aberta === p.id;
      aberta = ja ? 0 : p.id;
      pagando = null;
      pinta();
      if (!ja) buscarFoto(p);
      var bt = $('.px-item[data-id="' + p.id + '"] [data-px-abre]');
      return bt && bt.focus({ preventScroll: true });
    }
    if (d.pxCopia) return copiar(b, d.pxCopia === "chave" ? p.chave : num(p.centavos).replace(/\./g, ""));
    if ("pxPagar" in d) { pagando = { id: p.id, arquivos: [] }; return pinta(); }
    if ("pxNao" in d) { pagando = null; return pinta(); }
    if ("pxConfirma" in d) return acao(b, function () { var arqs = pagando.arquivos; return inscricao().then(function (s) { return api("POST", "/api/pix/" + p.id + "/pagar", { rev: p.rev, arquivos: arqs, aparelho: s ? s.endpoint : "" }); }); }, function (r) { return (p.tipo === "conta" ? "Conta paga" : "Pix pago") + ". Já está em Pagos, e a equipe foi avisada." + (r.proxima ? " A do mês seguinte já está na lista: vence em " + r.proxima.slice(8) + "/" + r.proxima.slice(5, 7) + "." : ""); });
    if ("pxComp" in d) return escolher(function (l) { acao(b, function () { return api("POST", "/api/pix/" + p.id + "/arquivos", { tipo: "comprovante", arquivos: l }); }, "Comprovante anexado."); });
    if ("pxEdita" in d) return abrirForm(p);
    if ("pxCancela" in d || "pxDesfaz" in d) {
      // segundo toque confirma
      if (!d.certeza) { d.certeza = "1"; var rot = b.textContent; b.textContent = p.mensal && "pxCancela" in d ? "Cancela esta e as próximas. Toque de novo" : "Toque de novo para confirmar"; setTimeout(function () { delete d.certeza; b.textContent = rot; }, 4000); return; }
      if ("pxCancela" in d) return acao(b, function () { return api("DELETE", "/api/pix/" + p.id); }, p.tipo === "conta" ? "Conta cancelada." : "Pix cancelado.");
      return acao(b, function () { return api("POST", "/api/pix/" + p.id + "/desfazer", {}); }, p.tipo === "conta" ? "Voltou para Contas a pagar." : "Voltou para Pix.");
    }
  }
  // cartão da tela inicial e item do menu (os dois têm data-act="pix")
  document.addEventListener("click", function (ev) {
    var alvo = ev.target.closest && ev.target.closest('[data-act="pix"],[data-act="avisos"]');
    if (!alvo) return;
    var f = $("#btn-menu-fechar"), m = $("#menu");
    if (f && m && m.classList.contains("aberto")) f.click();
    if (alvo.dataset.act === "avisos") return abrirAvisos();
    irPara("conta");
  });
  function irPara(t) { if (t === "pagos") aba = "pago"; else { tipo = t; aba = "pendente"; } lista = null; abrir(); }

  /* ---------- contagem na tela inicial e no menu ---------- */
  window.pixCartao = function () {
    var n = resumo ? resumo.n : 0;
    var u = resumo && resumo.conta ? resumo.conta.urgentes : 0;
    if (u) return { sub: (u === 1 ? "1 conta vence" : u + " contas vencem") + " hoje ou já passou", cls: admin() ? "destaque" : "" };
    return { sub: n ? (n === 1 ? "1 pagamento" : n + " pagamentos") + " · " + brl(resumo.centavos) : resumo ? "Nada pendente" : "Cadastrar e ver comprovantes", cls: n && admin() ? "destaque" : "" };
  };
  window.pixResumo = function () { return resumo; };
  /* ---------- v2026.12.31zl: quadro amarelo quando uma conta ou Pix é pago (para todos, com o site aberto) ---------- */
  var OK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-8.5"/></svg>', SELO = '<em class="px-selo">' + OK + "Pago</em>";
  var KP = "pago-visto", caixaPago = null;
  function lePago() { try { return JSON.parse(localStorage.getItem(KP) || "null"); } catch (e) { return null; } }
  function gravaPago(g) { try { localStorage.setItem(KP, JSON.stringify(g)); } catch (e) { /* sem espaço */ } }
  // desde = quando este aparelho começou a olhar: o que foi pago antes não é novidade; ids = quadros já fechados
  function pintaPagos() {
    var g = lePago(), s = sessao(), l = [];
    if (resumo && resumo.pagos && s) {
      if (!g) gravaPago(g = { desde: resumo.agora, ids: [] });
      l = resumo.pagos.filter(function (p) { return p.pago_em > g.desde && p.pago_por !== s.u.nome && g.ids.indexOf(p.id + p.pago_em) < 0; });
    }
    if (!caixaPago) {
      if (!l.length) return;
      caixaPago = document.createElement("div");
      caixaPago.className = "pg-aviso";
      caixaPago.setAttribute("role", "status");
      document.documentElement.appendChild(caixaPago);
      caixaPago.addEventListener("click", function (ev) {
        var b = ev.target.closest("button");
        if (!b) return;
        var q = lePago() || { desde: "", ids: [] };
        q.ids = q.ids.concat(b.dataset.pago.split(",")).slice(-60);
        gravaPago(q);
        pintaPagos();
        if (b.dataset.ver) irPara("pagos");
      });
    }
    var X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>', k = function (p) { return esc(p.id + p.pago_em); };
    var h = l.slice(0, 2).map(function (p) {
      return '<div><button type="button" data-ver="1" data-pago="' + k(p) + '"><i>' + OK + '</i><span class="t"><b>' + esc(p.empresa) + "</b><small>" + (p.tipo === "conta" ? "Conta" : "Pix") + ", por " + esc(p.pago_por) + '</small></span><span class="v"><strong>' + brl(p.centavos) + '</strong><em>Pago</em></span></button><button type="button" class="x" data-pago="' + k(p) + '" aria-label="Fechar o aviso de ' + esc(p.empresa) + '">' + X + "</button></div>";
    }).join("") + (l.length > 2 ? '<div><button type="button" data-ver="1" data-pago="' + l.map(k).join(",") + '"><span class="t">Mais ' + (l.length - 2) + (l.length > 3 ? " pagos" : " pago") + ". Ver todos</span></button></div>" : "");
    if (caixaPago.innerHTML !== h) caixaPago.innerHTML = h;
  }
  window.addEventListener("storage", function (e) { if (e.key === KP) pintaPagos(); });
  function contar(r) {
    resumo = r;
    pintaPagos();
    document.dispatchEvent(new Event("pix-resumo")); // a tela inicial redesenha as contas de hoje
    var c = window.pixCartao();
    document.querySelectorAll('.sx-card[data-act="pix"]').forEach(function (el) {
      $("small", el).textContent = c.sub;
      el.classList.toggle("destaque", !!c.cls);
    });
    document.querySelectorAll("#btn-pix .px-n, .pg-gb .px-n").forEach(function (n) { n.hidden = !(r && r.n); n.textContent = r ? r.n : ""; });
  }
  // tocou no aviso do caixa: espera os turnos chegarem (o ciclo tenta de novo a cada 2 segundos)
  function doCaixa(h) {
    if (!/^(inicio|turno-\d{4}-\d{2}-\d{2})$/.test(h)) return;
    if (!(window.irDoAviso && window.irDoAviso(h.slice(6)))) return;
    if (location.hash.slice(1) === h) history.replaceState(null, "", location.pathname + location.search);
  }
  function ciclo() {
    var s = sessao(), b = $("#btn-pix");
    if (b) b.hidden = !s;
    if ($("#btn-avisos")) $("#btn-avisos").hidden = !s;
    if (!s) { sessaoVista = ""; resumo = null; pintaPagos(); form = null; rascunho = {}; fotos = {}; return; }
    if (location.hash === "#notificacoes") { history.replaceState(null, "", location.pathname + location.search); abrirAvisos(); }
    doCaixa(location.hash.slice(1));
    if (location.hash === "#pagos") { history.replaceState(null, "", location.pathname + location.search); irPara("pagos"); }
    if (location.hash === "#pix" || location.hash === "#contas") { var h = location.hash; history.replaceState(null, "", location.pathname + location.search); irPara(h === "#pix" ? "pix" : "conta"); }
    if (document.hidden || (s.t === sessaoVista && Date.now() - ultima < CADA)) return;
    sessaoVista = s.t;
    ultima = Date.now();
    api("GET", "/api/pix/resumo").then(contar).catch(function () {});
  }
  setInterval(ciclo, 2000);
  window.addEventListener("hashchange", ciclo);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) { ultima = 0; ciclo(); } });
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", function (e) { if (e.data && e.data.pagoNovo) { ultima = 0; ciclo(); } if (e.data && e.data.abrir === "pagos") irPara("pagos"); if (e.data && e.data.abrir) doCaixa(e.data.abrir); if (e.data && (e.data.abrir === "pix" || e.data.abrir === "contas")) irPara(e.data.abrir === "pix" ? "pix" : "conta"); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ciclo);
  else ciclo();
  // v2026.12.31z: ícone de atualizar no alto da página
  Object.assign(window.pgAtualiza = window.pgAtualiza || {}, { "#px-corpo": carregar, "#av-corpo": lerAvisos });
})();

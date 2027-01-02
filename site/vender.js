/* Vender (v2026.12.29zd), v2026.12.29zf manda ao Linx. Administrador e os caixas liberados em "Quem pode vender".
   Monta a venda de balcão ou do iFood com os produtos e preços lidos do Linx e guarda no site, esperando alguém lançar no caixa.
   O programinha do computador do caixa registra o pedido na aba Delivery do Linx. Nunca finaliza a venda. Dados: /api/vender (_worker.js). */
(function () {
  "use strict";
  var FORMAS = { balcao: ["Dinheiro", "Débito", "Crédito", "Pix"], ifood: ["Pago no app", "Dinheiro", "Débito", "Crédito", "Pix"] };
  var NOME = { balcao: "Venda balcão", ifood: "Pedido do iFood" };
  var d = null, porCod = {}, vista = "inicio", v = null, feita = null, resumo = "", certeza = 0, mais = 0, ocupado = false, sim = 0, nega = 0, simEm = 0, simAte = 0, voltas = 0, erro = "", leitura = "", pessoas = null, sessaoVista = "", relogio = 0, codigo = "", ajustes = false, vagas = [], olho = 0, larga = false, lista = false, todos = null, tipo = "", cesta = false, fim = null, F = window.PRODUTO_FOTO;
  var relanca = 0;
  var CURTO = { fila: "Indo para o caixa", montando: "Montando no Linx", bfila: "Dando baixa", bmontando: "Dando baixa", erro: "Não lançou no Linx" };

  function $(s) { return document.querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function sessao() { try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? g : null; } catch (e) { return null; } }
  function adm() { var s = sessao(); return !!(s && s.u.admin); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function cent(p) { return Math.round(p * 100); }
  function limpo(s) { return String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  function api(met, url, body) {
    var s = sessao();
    return fetch(url, { method: met, headers: { "Content-Type": "application/json", "X-Sessao": encodeURIComponent(s ? s.t : "") }, body: body === undefined ? undefined : JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.erro || "erro " + r.status); e.status = r.status; throw e; });
    });
  }
  function frase(e) { var t = String((e && e.message) || e); return t.charAt(0).toUpperCase() + t.slice(1) + "."; }
  function nova(tipo) {
    var a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return { tipo: tipo, passo: 1, itens: [], escolha: {}, novo: "", forma: "", duas: null, base: { i: 0, txt: "" }, deu: "", pedido: "", cliente: "", q: "", chave: Array.from(a, function (x) { return x.toString(16).padStart(2, "0"); }).join("") };
  }
  // v2026.12.31a: vagas no balcão (31d: dez). O pedido guardado fica aberto na vaga, em todos os aparelhos, até a baixa. O que ainda está sendo montado fica só neste aparelho (vagas)
  function chaveVagas() { var s = sessao(); return s ? "vd-vagas-" + s.u.id : ""; }
  function leVagas() {
    var l = [];
    try { l = JSON.parse(localStorage.getItem(chaveVagas()) || "[]"); } catch (e) { /* começa vazio */ }
    vagas = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(function (i) { var n = Array.isArray(l) ? l[i] : null; return n && Array.isArray(n.itens) && Date.now() - n.em < 12 * 3600000 ? n : null; });
  }
  function salvaVagas() {
    if (v && v.vaga !== undefined) { v.em = Date.now(); vagas[v.vaga] = v.cliente.trim() || v.itens.length ? v : null; }
    try { localStorage.setItem(chaveVagas(), JSON.stringify(vagas)); } catch (e) { /* sem espaço: vale só enquanto a tela está aberta */ }
  }
  function abreVaga(i) {
    if (vagas[i]) { v = vagas[i]; v.q = ""; v.itens = v.itens.filter(function (y) { return porCod[y.cod]; }); } else { v = nova("balcao"); v.passo = 0; }
    v.vaga = i; vista = "montar"; erro = ""; larga = false;
    pinta(v.passo ? "" : "#vd-cli");
    $("#modal").scrollTop = 0;
  }
  // v2027.01.01p: quadro do cliente igual ao aviso do canto: nome e valor em cima, produtos, pagamento e botões pequenos. Amarelo só no que pede atenção (Tálisson, 01/01)
  // v2027.01.01zc: pedidos de entrega (endereço, código e onde está), por número da venda
  var ENT = {}, QRS = {}, ONDE = { pegou: "Com o motoqueiro", rota: "Saiu para entrega", entregue: "Entregue", voltou: "Voltou para a loja" };
  function ent(x) { return ENT[x.id]; }
  // v2027.01.01zp: quem está com o pedido e há quanto tempo. A loja tem 10 min para o motoqueiro sair, contados da chegada do pedido (Tálisson, 01/01)
  function minTx(ms) { var m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? m + " min" : Math.floor(m / 60) + "h" + ("0" + m % 60).slice(-2); }
  function htmlRel(id) {
    var e = ENT[id], q = e && e.motoboy || "o motoqueiro";
    if (!e || !e.chegou || e.estado === "voltou" || e.estado === "entregue") return "";
    if (e.estado === "rota") return '<span class="vd-rel ' + (e.saiu && e.saiu - e.chegou > 600000 ? "r" : "g") + '">A caminho com ' + esc(q) + (e.saiu ? ", saiu em " + minTx(e.saiu - e.chegou) : "") + "</span>";
    if (e.saiu) return ""; // já saiu uma vez e voltou: o tempo da meta não muda mais
    return '<span class="vd-esp">' + window.relogioSaida.html(e.chegou) + "<span>" + (e.estado === "pegou" ? "<b>Com " + esc(q) + "</b>Ainda na loja" : "<b>Sem motoqueiro</b>Ninguém pegou ainda") + "</span></span>";
  }
  function ehTaxa(i) { return /\btaxa\b/i.test(i[1]); }
  function cascos(x) { return x.cascos.n + (x.cascos.n === 1 ? " casco" : " cascos") + ": " + x.cascos.txt; }
  function foneDe(f) { return f ? "(" + f.slice(0, 2) + ") " + f.slice(2, 7) + "-" + f.slice(7) : ""; }
  // celular do cliente em todo pedido do aplicativo (Tálisson, 01/01)
  function htmlFone(f) { return f ? '<p class="vd-fone"><b>' + foneDe(f) + '</b><a href="tel:+55' + esc(f) + '">Ligar</a><a href="https://wa.me/55' + esc(f) + '" target="_blank" rel="noopener">WhatsApp</a></p>' : ""; }
  function htmlEntrega(x) {
    var e = ent(x), a = e && e.endereco, q = QRS[x.id];
    if (!e) return "";
    if (q === undefined) { QRS[x.id] = null; api("GET", "/api/vender/" + x.id + "/qr").then(function (r) { QRS[x.id] = r.qr; if (vista === "feita" && feita && feita.id === x.id && $(".vd-qr")) $(".vd-qr").innerHTML = desenhaQr(r.qr); }, function () { delete QRS[x.id]; }); }
    return '<div class="vd-ent"><div><h4>Entrega' + (e.estado ? ' <em class="' + e.estado + '">' + ONDE[e.estado] + (e.motoboy ? ", " + esc(e.motoboy) : "") + "</em>" : "") + "</h4>" + htmlRel(x.id) + (a ? "<p><b>" + esc(a.rua + ", " + a.numero) + "</b><br>" + esc(a.bairro) + (a.complemento ? "<br>" + esc(a.complemento) : "") + (a.referencia ? "<br>" + esc(a.referencia) : "") + "</p>" : "<p>O cliente apagou o cadastro.</p>") +
      htmlFone(e.fone) + (e.obs ? "<p>Obs.: " + esc(e.obs) + "</p>" : "") + (e.troco ? "<p><b>Levar troco para " + brl(e.troco) + "</b></p>" : "") + '<p>Código do pedido<br><b class="vd-cod">' + esc(e.codigo) + '</b></p></div><div class="vd-qr">' + (q ? desenhaQr(q) : "") + "</div></div>";
  }
  function desenhaQr(l) { var p = ""; l.forEach(function (r, y) { for (var x = 0; x < r.length; x++) if (r[x] === "1") p += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z"; }); return '<svg viewBox="0 0 41 41" role="img" aria-label="QR Code do pedido" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h41v41H0z"/><path d="' + p + '"/></svg>'; }
  // v2027.01.02b (Tálisson): cada valor pago em uma linha e, no dinheiro, quanto o cliente deu e o troco. Uma forma só e sem valor informado: não repete nada
  function partesPg(x) {
    if (pagou(x)) return x.recebeu.length > 1 || !pago(x) || x.recebeu[0][2] ? x.recebeu : [];
    return x.pagos ? x.pagos.map(function (p) { return [p[0], p[1], p[0] === "Dinheiro" ? x.recebido : 0]; }) : x.recebido ? [[x.forma, x.centavos, x.recebido]] : [];
  }
  function htmlPg(x) {
    return partesPg(x).map(function (p) { return '<span class="g"><span>' + esc(p[0]) + "</span><b>" + brl(p[1]) + "</b></span>" + (p[2] ? '<span class="g t"><span>Deu ' + brl(p[2]) + "</span><b>" + (p[2] > p[1] ? "Troco " + brl(p[2] - p[1]) : "Sem troco") + "</b></span>" : ""); }).join("");
  }
  function htmlQuadro(attr, o) {
    var it = o.itens.slice(0, 3), resto = o.itens.length - it.length;
    return '<div class="vd-kc' + (o.pgc === "g" ? " pago" : "") + '"><button class="vd-kt" type="button" ' + attr + '><span class="n"><b>' + esc(o.nome) + "</b><strong>" + brl(o.c) + '</strong></span><span class="m"><small class="' + o.cor + '">' + o.selo + "</small>" + (o.pg ? "<em" + (o.pgc ? ' class="' + o.pgc + '"' : "") + ">" + esc(o.pg) + "</em>" : "") + "</span>" + (o.pgs ? '<span class="vd-pgs">' + o.pgs + "</span>" : "") + (o.rel || "") + (o.ende ? '<span class="e">' + esc(o.ende) + "</span>" : "") + (o.fone ? '<span class="e">' + foneDe(o.fone) + "</span>" : "") + (o.casco ? '<span class="e">Receber ' + o.casco + "</span>" : "") + (o.det ? '<span class="w">' + esc(acento(o.det)) + "</span>" : "") +
      '<span class="p">' + (it.length ? it.map(function (i) { return "<span><b>" + i[0] + "x</b> " + esc(i[1]) + "</span>"; }).join("") + (resto ? "<span>e mais " + resto + (resto === 1 ? " produto" : " produtos") + "</span>" : "") : "<span>Sem produtos</span>") + "</span></button>" + (o.pe || "") + "</div>";
  }
  function nomeCurto(cod, linx) { return F ? F.ficha(cod, linx).nome : linx; }
  // v2027.01.01j: lançar e dar baixa (ou só a baixa) direto no quadro do cliente. O 1º toque pergunta se recebeu, o 2º faz. Com aviso do Linx, precisa abrir o pedido
  // v2027.01.01r: os dois botões aparecem sempre, para todos (Tálisson, 01/01). Quando não dá para dar baixa, o toque diz o motivo no próprio quadro
  function podeRapido(x) { return podeJunto(x) || podeBaixar(x); }
  function porqueNao() {
    var s = sessao(), c = d.caixa;
    return d.velho ? "Ainda atualizando. Toque de novo em alguns segundos." : !d.pc ? "O programinha do caixa está desligado. Abra no computador do caixa e tente de novo." : !(d.versaoPc >= 9.7) ? "Abra a versão " + PC_NOVO.toFixed(1) + " do programinha no computador do caixa." :
      !c || !c.nome ? "Não consegui ver no Linx de quem é o caixa. Deixe o Linx em Caixa Livre e tente em 1 minuto." : !c.deles ? "O caixa do Linx está no nome de " + c.nome + ". Só dá baixa com o caixa de Juliana ou de Tallyson." : "Você entrou como " + (s ? s.u.nome : "outra pessoa") + ", e esse acesso não dá baixa. Entre como Juliana ou Tallyson.";
  }
  function htmlPe(x) {
    var reg = x.envio === "registrada", tem = reg ? !x.envio_det : x.tipo === "balcao" && (!x.envio || x.envio === "erro"), faz = tem && podeRapido(x);
    if (sim === -x.id) return '<div class="vd-kp s"><p>Recebeu ' + brl(x.centavos) + " em " + esc(x.forma) + '?</p><button type="button" data-vd-ver="' + x.id + '">Troco ou dividir</button><button class="k" type="button" data-vd-pagou="' + x.id + '">Sim, pagou</button></div>';
    if (faz && sim === x.id) return '<div class="vd-kp s">' + "<p>" + (pago(x) ? "Já está pago. Lançar e dar baixa?" : pagou(x) ? "Falta receber " + brl(x.centavos - pagou(x)) + ". Lançar assim mesmo?" : "Recebeu " + brl(x.centavos) + " em " + esc(x.forma) + "?") + '</p><button type="button" data-vd-nsim>Ainda não</button><button class="k" type="button" data-vd-rap="' + x.id + '">Confirmar</button></div>';
    return '<div class="vd-kp s">' + (tem && !faz && nega === x.id ? '<p class="w" role="alert">' + esc(porqueNao()) + "</p>" : "") + '<button type="button" data-vd-ver="' + x.id + '">Abrir pedido</button>' + (podePagar(x) && !pagou(x) ? '<button type="button" data-vd-pagou="' + x.id + '">Já pagou</button>' : "") + (tem ? '<button class="k" type="button" data-vd-rap="' + x.id + '">' + (reg ? "Recebi, dar baixa" : "Lançar e dar baixa") + "</button>" : sumida(x) ? '<button class="k" type="button" data-vd-relanca="' + x.id + '">Lançar de novo</button>' : "") + "</div>";
  }
  // v2027.01.01zu: marcar que o cliente já pagou, inteiro ou por partes, com o troco de cada um (Tálisson, 01/01)
  function pagou(x) { return (x.recebeu || []).reduce(function (s, p) { return s + p[1]; }, 0); }
  function pago(x) { return pagou(x) >= x.centavos; }
  function podePagar(x) { return x.tipo === "balcao" && /^(|erro|registrada)$/.test(x.envio || ""); }
  function pagouTudo(id, b) {
    if (sim !== -id) {
      sim = -id; nega = 0; simEm = Date.now(); pinta('.vd-vagas [data-vd-pagou="' + id + '"]');
      clearTimeout(simAte); simAte = setTimeout(function () { if (sim !== -id) return; sim = 0; if (vista === "inicio" && $("#vd-corpo")) pinta(); }, 8000);
      return;
    }
    if (Date.now() - simEm < 500) return;
    b.disabled = true;
    api("POST", "/api/vender/" + id + "/receber", { tudo: true, n: 0 }).then(function (r) {
      sim = 0; d.esperando = d.esperando.map(function (y) { return y.id === id ? r.venda : y; });
      if (vista === "inicio" && $("#vd-corpo")) pinta();
    }, function (e) { sim = 0; if (vista === "inicio" && $("#vd-corpo")) falha(frase(e)); });
  }
  // rc = o que está sendo digitado no pedido aberto
  var rc = null;
  function rcDe() {
    var n = (feita.recebeu || []).length, falta = feita.centavos - pagou(feita);
    if (!rc || rc.id !== feita.id || rc.n !== n || rc.falta !== falta) {
      var ja = (feita.recebeu || []).map(function (p) { return p[0]; }), f = (feita.pagos || []).find(function (p) { return ja.indexOf(p[0]) < 0 && p[1] <= falta; }), ult = ja[ja.length - 1];
      rc = { id: feita.id, n: n, falta: falta, forma: f ? f[0] : feita.pagos ? ult || feita.pagos[0][0] : ult || feita.forma, txt: num(f ? f[1] : falta), deu: !n && feita.recebido ? num(feita.recebido) : "" };
    }
    return rc;
  }
  // deu menos que a parte dele: vale o que deu, e o resto continua faltando
  function rcConta() {
    var p = valorC(rc.txt), deu = rc.forma === "Dinheiro" ? valorC(rc.deu) : 0, ruim = p <= 0 || p > rc.falta || deu < 0, v = deu > 0 ? Math.min(p, deu) : p;
    return { ruim: ruim, valor: v, deu: deu > v ? deu : 0, troco: deu > v ? deu - v : 0, falta: rc.falta - v };
  }
  function htmlRcConta() {
    var c = rcConta();
    return c.ruim ? '<div class="vd-troco r"><span>' + (valorC(rc.txt) > rc.falta ? "Só falta " + brl(rc.falta) : "Confira o valor") + "</span></div>" :
      (rc.forma === "Dinheiro" && valorC(rc.deu) ? '<div class="vd-troco"><span>Troco</span><b>' + brl(c.troco) + "</b></div>" : "") + (c.falta ? '<div class="vd-troco f"><span>Ainda vai faltar</span><b>' + brl(c.falta) + "</b></div>" : "");
  }
  function rcBotao() { var c = rcConta(); return c.ruim ? "Recebi" : "Recebi " + brl(c.valor); }
  function atualizaRc() {
    $("#vd-rc-c").innerHTML = htmlRcConta(); $("#vd-rc-b").textContent = rcBotao(); $("#vd-rc-b").disabled = rcConta().ruim;
    document.querySelectorAll("[data-vd-rcdeu]").forEach(function (b) { b.setAttribute("aria-pressed", String(valorC(rc.deu) === b.dataset.vdRcdeu * 100)); });
  }
  function htmlTot() {
    var p = pagou(feita), falta = feita.centavos - p;
    if (!p) return '<div class="vd-tot"><span>' + (feita.forma === "Pago no app" ? "Pago no app" : feita.pagos ? "Total" : "Cobrar: " + esc(feita.forma)) + "</span><b>" + brl(feita.centavos) + "</b></div>";
    return '<div class="vd-tot' + (falta <= 0 ? " ok" : "") + '" role="status"><span>' + (falta < 0 ? "Pagou a mais, devolva " + brl(-falta) : falta ? "Falta receber<small>de " + brl(feita.centavos) + "</small>" : "Pago") + "</span><b>" + brl(falta > 0 ? falta : feita.centavos) + "</b></div>";
  }
  function htmlReceber() {
    if (feita.tipo !== "balcao" || feita.envio === "baixada") return "";
    var l = feita.recebeu || [], pode = podePagar(feita), h = l.length ? '<ul class="vd-rcl">' + l.map(function (p, i) {
      return "<li><span><b>" + brl(p[1]) + " em " + esc(p[0]) + "</b><small>" + (p[2] ? "Deu " + brl(p[2]) + ", troco " + brl(p[2] - p[1]) + ". " : "") + "Recebido por " + esc(p[3]) + " às " + esc(String(p[4]).slice(11, 16)) + "</small></span>" + (pode ? '<button class="vd-link" type="button" data-vd-rctira="' + i + '">' + (tirar === i ? "Confirmar, tirar" : "Tirar") + "</button>" : "") + "</li>";
    }).join("") + "</ul>" : "";
    if (!pode || pago(feita)) return h && '<section class="vd-rc">' + h + "</section>";
    rcDe();
    var din = rc.forma === "Dinheiro", meio = Math.ceil(feita.centavos / 2);
    return '<section class="vd-rc">' + h + "<h4>" + (l.length ? "Receber de mais um" : "Receber") + '</h4><div class="vd-f" role="group" aria-label="Forma de pagamento">' + FORMAS.balcao.map(function (f) { return '<button type="button" data-vd-rcf="' + f + '" aria-pressed="' + (rc.forma === f) + '">' + f + "</button>"; }).join("") + "</div>" +
      '<div class="vd-rcv"><label>Vai pagar<input id="vd-rc-v" inputmode="decimal" autocomplete="off" maxlength="10" value="' + esc(rc.txt) + '"></label>' + (rc.falta > meio ? '<button type="button" data-vd-rcp="' + meio + '">Metade</button>' : "") + '<button type="button" data-vd-rcp="' + rc.falta + '">Tudo</button></div>' +
      (din ? '<div class="vd-rcv"><label>Deu em dinheiro<input id="vd-rc-d" inputmode="decimal" autocomplete="off" maxlength="10" placeholder="Ex.: 100" value="' + esc(rc.deu) + '"></label></div><div class="vd-f n">' + [10, 20, 50, 100, 200].map(function (n) { return '<button type="button" data-vd-rcdeu="' + n + '" aria-pressed="' + (valorC(rc.deu) === n * 100) + '">R$ ' + n + "</button>"; }).join("") + "</div>" : "") +
      '<div id="vd-rc-c" role="status">' + htmlRcConta() + '</div><button class="btn vd-rcb" id="vd-rc-b" type="button" data-vd-rcok' + (rcConta().ruim ? " disabled" : "") + ">" + rcBotao() + "</button></section>";
  }
  var tirar = -1, faltaOk = 0;
  function recebe(corpo, b) {
    b.disabled = true; corpo.n = (feita.recebeu || []).length; var id = feita.id;
    api("POST", "/api/vender/" + id + "/receber", corpo).then(function (r) {
      rc = null; tirar = -1; faltaOk = 0; erro = "";
      if (d) d.esperando = d.esperando.map(function (y) { return y.id === id ? r.venda : y; });
      if (vista === "feita" && feita && feita.id === id) { feita = r.venda; pinta(); }
    }, function (e) { b.disabled = false; if (vista === "feita") falha(frase(e)); });
  }
  function rapido(id, b) {
    var q = d.esperando.find(function (y) { return y.id === id; });
    if (q && !podeRapido(q)) { sim = 0; nega = id; voltas = 3; pinta('.vd-vagas [data-vd-rap="' + id + '"]'); return olhar(); }
    nega = 0;
    if (sim !== id) {
      sim = id; simEm = Date.now(); pinta(b.closest(".vd-esp") ? '.vd-esp [data-vd-rap="' + id + '"]' : "[data-vd-nsim]");
      clearTimeout(simAte); simAte = setTimeout(function () { if (sim !== id) return; sim = 0; if (vista === "inicio" && $("#vd-corpo")) pinta(); }, 6000);
      return;
    }
    if (Date.now() - simEm < 500) return; // clique duplo não lança sem querer
    var x = d.esperando.find(function (y) { return y.id === id; });
    sim = 0; if (!x) return pinta();
    b.disabled = true;
    api("POST", "/api/vender/" + id + (x.envio === "registrada" ? "/baixar" : "/enviar-e-baixar"), {}).then(function (r) {
      d.esperando = d.esperando.map(function (y) { return y.id === id ? r.venda : y; }); segueFora(r.venda);
      if (vista === "inicio" && $("#vd-corpo")) pinta();
    }, function (e) { if (vista === "inicio" && $("#vd-corpo")) falha(frase(e)); });
  }
  // v2027.01.01s: lançar e dar baixa em todos (Tálisson, 01/01). Abre a lista para conferir quem pagou; o servidor faz um por vez e para se algum der problema
  function paraTodos() { return d.esperando.filter(function (x) { return x.tipo === "balcao" && !x.envio && !ent(x); }).reverse(); }
  function nomeDe(x) { return x.cliente || "Venda " + x.id; }
  function lotando() { return d.lote && !d.lote.fim; }
  function htmlTodos() {
    var l = paraTodos(), g = d.lote, viu = 0;
    if (lotando()) {
      var a = d.esperando.find(function (x) { return x.lote === g.id && x.envio !== "fila"; }), n = g.total ? Math.round((g.feitas + (a ? (baixando(a) ? 0.6 : 0.3) : 0)) / g.total * 100) : 0;
      return '<div class="vd-td"><p class="t" role="status"><b>' + g.feitas + " de " + g.total + (g.total === 1 ? " pronto" : " prontos") + "</b><span>" + (a ? esc(nomeDe(a)) + ": " + (baixando(a) ? "dando baixa" : "lançando no Linx") : "Indo para o próximo") + '</span></p><div class="vd-barra" role="progressbar" aria-label="Lançando todos" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + n + '"><i style="width:' + n + '%"></i></div><p class="q">Não use o Linx até terminar.</p>' + (d.esperando.some(function (x) { return x.lote === g.id && x.envio === "fila"; }) ? '<div class="b"><button type="button" data-vd-tparar>' + (a ? "Parar depois deste" : "Parar") + "</button></div>" : '<p class="q">Este é o último.</p>') + "</div>";
    }
    try { viu = Number(localStorage.getItem("vd-lote")) || 0; } catch (e) { /* sem guardar: o aviso só aparece de novo */ }
    var aviso = !g || viu === g.id ? "" : '<div class="vd-td ' + (g.fim.ok ? "ok" : "r") + '"><p class="t" role="status"><b>' + (g.fim.ok ? (g.feitas === 1 ? "1 pedido lançado e com baixa" : g.feitas + " pedidos lançados e com baixa") : g.fim.det ? "Parou" + (g.fim.quem ? " no pedido de " + esc(g.fim.quem) : "") : "Parado. " + plural(g.feitas, "pronto") + ".") + "</b></p>" + (g.fim.det ? '<p class="w">' + esc(acento(g.fim.det)) + "</p>" : "") +
      (g.fim.ok ? "" : '<p class="q">' + (g.fim.det ? plural(g.feitas, "pronto") + ". " : "") + (g.fim.voltaram ? (g.fim.voltaram === 1 ? "1 pedido não foi lançado e continua aqui." : g.fim.voltaram + " pedidos não foram lançados e continuam aqui.") : "") + (g.fim.det ? " Resolva esse no Linx antes de lançar os outros." : "") + "</p>") + '<div class="b"><button type="button" data-vd-tviu>Entendi</button></div></div>';
    if (todos && l.length) {
      var m = l.filter(function (x) { return !todos[x.id]; }), s = m.reduce(function (t, x) { return t + x.centavos; }, 0);
      return aviso + '<div class="vd-td"><p class="t"><b>Quem já pagou?</b><span>Desmarque quem ainda não pagou. A nota é emitida na hora, sem imprimir.</span></p><div class="l">' + l.map(function (x) { return '<label><input type="checkbox" data-vd-tq="' + x.id + '"' + (todos[x.id] ? "" : " checked") + "><b>" + esc(nomeDe(x)) + "</b><span>" + (pago(x) ? "Pago, " : pagou(x) ? "Falta " + brl(x.centavos - pagou(x)) + ", " : "") + esc(x.forma) + "</span><strong>" + brl(x.centavos) + "</strong></label>"; }).join("") +
        '</div><div class="b"><button type="button" data-vd-tnao>Voltar</button><button class="k" type="button" data-vd-tvai' + (m.length ? "" : " disabled") + ">" + (m.length ? "Recebi, lançar " + m.length + " (" + brl(s) + ")" : "Nenhum marcado") + "</button></div></div>";
    }
    return aviso + (l.length > 1 && nega === -1 ? '<div class="vd-tb"><p class="w" role="alert">' + esc(porqueTodos()) + "</p></div>" : "");
  }
  // v2027.01.01y: título e botões na mesma fileira no computador; no celular iFood e finalizados descem para o fim
  // v2027.01.01zc: abre e fecha a loja no aplicativo do cliente (Tálisson, 01/01). Quem vende pode mexer
  function htmlLoja() { var on = d.qr !== false; return '<div class="vd-loja' + (on ? "" : " f") + '"><span><b>' + (on ? "Loja aberta" : "Loja fechada") + "</b><small>" + (on ? "O cliente consegue pedir pelo aplicativo" : "O cliente vê os produtos, mas não consegue pedir") + '</small></span><button type="button" data-vd-qr>' + (on ? "Fechar a loja" : "Abrir a loja") + "</button></div>"; }
  // cliente esqueceu a senha do aplicativo: confere que é ele e passa o código
  function htmlSenhaCli() { return '<details class="vd-quem"><summary>Cliente esqueceu a senha do aplicativo</summary><div class="vd-aj"><p class="vd-sub">Confira que é a própria pessoa, por exemplo ligando para este celular.</p><input class="vd-cs" type="tel" inputmode="numeric" maxlength="16" aria-label="Celular do cliente com DDD" placeholder="Celular do cliente com DDD"><button class="btn" type="button" data-vd-cs>Gerar código</button><p class="vd-teste" role="status" hidden></p></div></details>'; }
  // promoção para quem ligou as notificações no aplicativo. O texto fica guardado: pedido novo redesenha a tela
  var PR = { aberta: false, t: "", x: "", certeza: false, msg: "", indo: false, n: null, ult: null, chave: "" };
  function htmlPromo() {
    return '<details class="vd-quem" data-vd-pr' + (PR.aberta ? " open" : "") + '><summary>Mandar promoção para os clientes</summary><div class="vd-promo"><p class="vd-sub">' + (PR.n === null ? "Contando os celulares" : PR.n === 1 ? "1 celular vai receber." : PR.n + " celulares vão receber.") + (PR.ult ? " Última: " + esc(PR.ult.titulo) + ", " + PR.ult.em.slice(8, 10) + "/" + PR.ult.em.slice(5, 7) + " às " + PR.ult.em.slice(11, 16) + "." : "") + '</p><label>Título<input data-pr="t" maxlength="50" autocomplete="off" placeholder="Ex.: Skol lata em promoção" value="' + esc(PR.t) + '"></label><label>Mensagem<textarea data-pr="x" rows="3" maxlength="150" placeholder="Ex.: Só hoje, a partir das 18h. Peça pelo aplicativo.">' + esc(PR.x) + "</textarea></label>" +
      (PR.certeza ? '<p><b>Mandar agora para ' + PR.n + (PR.n === 1 ? " celular" : " celulares") + '?</b> Depois de enviar, não dá para apagar.</p><div class="vd-aj"><button class="btn" type="button" data-vd-prn>Ainda não</button><button class="btn forte" type="button" data-vd-prs>Mandar agora</button></div>' : '<button class="btn" type="button" data-vd-prq' + (PR.indo || !PR.n ? " disabled" : "") + ">" + (PR.indo ? "Enviando" : "Mandar promoção") + "</button>") + (PR.msg ? '<p class="vd-teste" role="status">' + esc(PR.msg) + "</p>" : "") + "</div></details>";
  }
  function pintaPromo() { var e = $("[data-vd-pr]"); if (e) e.outerHTML = htmlPromo(); }
  function lePromo() { return api("GET", "/api/vender/promocao").then(function (r) { PR.n = r.aparelhos; PR.ult = r.ultima; }, function (e) { PR.msg = frase(e); }).then(pintaPromo); }
  function mandaPromo(vez) {
    api("POST", "/api/vender/promocao", { chave: PR.chave, titulo: PR.t, texto: PR.x }).then(function (r) {
      if (!r.fim) { PR.msg = "Enviando, já foram " + r.enviados; pintaPromo(); return mandaPromo(0); }
      PR.indo = false; PR.chave = PR.t = PR.x = ""; PR.msg = r.enviados === 1 ? "Promoção enviada para 1 celular." : "Promoção enviada para " + r.enviados + " celulares."; lePromo();
    }, function (e) {
      if ((!e.status || e.status === 425) && vez < 20) return setTimeout(function () { mandaPromo(vez + 1); }, 2000);
      PR.indo = false; PR.msg = frase(e); pintaPromo();
    });
  }
  document.addEventListener("toggle", function (ev) { if (ev.target.matches && ev.target.matches("[data-vd-pr]")) { if (PR.aberta === ev.target.open) return; PR.aberta = ev.target.open; if (PR.aberta) lePromo(); } }, true);
  document.addEventListener("input", function (ev) { var k = ev.target.dataset && ev.target.dataset.pr; if (k) { PR[k] = ev.target.value; PR.chave = ""; PR.msg = ""; } });
  // v2027.01.01zw: botão Atualizar na lista (Tálisson, 01/01). Busca só os pedidos, sem esperar os 12 segundos, e diz se chegou algum
  var at = { indo: false, msg: "", fim: 0 };
  function atualizaLista() {
    if (at.indo) return;
    var antes = d.esperando.map(function (x) { return x.id; }), velho = d.velho, t0 = Date.now();
    var fim = function (msg, e) {
      setTimeout(function () {
        at.indo = false; at.msg = msg;
        if (!$("#vd-corpo") || vista !== "inicio" || !d) return;
        if (e) falha(frase(e)); else pintaLista();
        clearTimeout(at.fim);
        at.fim = setTimeout(function () { at.msg = ""; var m = $(".vd-atm"); if (m) m.textContent = ""; }, 8000);
      }, Math.max(0, 500 - (Date.now() - t0))); // tempo de ver que girou
    };
    at.indo = true; at.msg = ""; erro = ""; pintaLista();
    (velho ? buscar() : api("GET", "/api/vender/lista").then(poeLista)).then(function () {
      var n = d.esperando.filter(function (x) { return antes.indexOf(x.id) < 0; }).length;
      fim(velho ? "Atualizado" : n ? (n === 1 ? "Chegou 1 pedido" : "Chegaram " + n + " pedidos") : "Nenhum pedido novo");
    }).catch(function (e) { fim("", e); });
  }
  function htmlBarra() {
    var n = paraTodos().length, q = d.esperando.length;
    return htmlLoja() + '<div class="vd-bar"><div class="vd-bh"><h4>Pedidos abertos' + (q ? " <span>" + q + "</span>" : "") + '</h4><button class="vd-atz" type="button" data-vd-atz' + (at.indo ? " disabled" : "") + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg>' + (at.indo ? "Atualizando" : "Atualizar") + '</button><small class="vd-atm" role="status">' + at.msg + '</small></div><div class="vd-ifs"><button class="vd-if" type="button" data-vd-tipo="ifood">Pedido do iFood</button><button class="vd-if" type="button" data-vd-fins>Finalizados</button></div>' +
      (n > 1 && !todos && !lotando() ? '<button class="vd-tdb" type="button" data-vd-todos>Lançar e dar baixa em todos (' + n + ")</button>" : "") + "</div>";
  }
  function porqueTodos() { return d.pc && d.caixa && d.caixa.eu ? "Para lançar todos, abra a versão " + PC_NOVO.toFixed(1) + " do programinha no computador do caixa." : porqueNao(); }
  function vaiTodos(b) {
    var ids = paraTodos().filter(function (x) { return !todos[x.id]; }).map(function (x) { return x.id; });
    b.disabled = true;
    api("POST", "/api/vender/todos", { ids: ids }).then(function () { todos = null; carregar(); }, function (e) { todos = null; var t = frase(e); buscar().catch(function () {}).then(function () { if (vista === "inicio" && $("#vd-corpo")) falha(t); }); });
  }
  function htmlVagas() {
    var dl = [], l = [];
    d.esperando.slice().reverse().forEach(function (x) {
      var e = ent(x), a = e && e.endereco;
      var s = x.envio === "registrada" ? (sumida(x) ? ["Não achei no Linx", "r"] : semBaixa(x) ? ["Lançou, mas não deu baixa", "r"] : x.envio_det ? ["Veja o aviso", "r"] : ["No Linx, falta dar baixa", "g"]) : x.envio ? [x.envio === "fila" && x.lote ? "Esperando a vez" : CURTO[x.envio], x.envio === "erro" ? "r" : "g"] : [(x.mudou_loja ? "Loja mudou" : x.alterou ? "Cliente alterou" : x.por === "QR Code" ? "Pedido " + x.id : "Esperando no caixa") + ", " + esc((x.criado_em || "").slice(11, 16)), x.alterou ? "y" : ""];
      if (e && e.estado && !/^(erro|fila|montando|bfila|bmontando)$/.test(x.envio) && !semBaixa(x)) s = [ONDE[e.estado] + (x.envio === "registrada" ? ", falta a baixa" : ""), e.estado === "voltou" ? "r" : "g"];
      (e ? dl : l).push(htmlQuadro('data-vd-ver="' + x.id + '"', { nome: x.tipo === "ifood" ? "iFood " + x.pedido : x.cliente || "Venda " + x.id, c: x.centavos, selo: s[0], cor: s[1], pg: pago(x) ? (partesPg(x).length ? "Pago" : "Pago, " + x.forma) : pagou(x) ? "Falta " + brl(x.centavos - pagou(x)) : x.pagos ? "Em duas formas" : x.forma, pgs: htmlPg(x), pgc: pago(x) ? "g" : pagou(x) ? "r" : "", det: sumida(x) ? "Parece que não lançou. Confira no Linx." : x.envio === "erro" || semBaixa(x) ? x.envio_det : "", casco: x.cascos ? cascos(x) : "", rel: htmlRel(x.id), fone: x.fone, ende: a ? a.rua + ", " + a.numero + ", " + a.bairro : "", itens: x.itens.filter(function (i) { return !e || !ehTaxa(i); }).map(function (i) { return [i[2], nomeCurto(i[0], i[1])]; }), pe: htmlPe(x) }));
    });
    var livres = [], grupos = d.entrega || dl.length;
    vagas.forEach(function (n, i) {
      if (!n) return livres.push(i);
      var un = 0, c = n.itens.reduce(function (s, y) { if (!porCod[y.cod]) return s; un += y.q; return s + preco(y) * y.q; }, 0);
      l.push(htmlQuadro('data-vd-vaga="' + i + '"', { nome: n.cliente.trim() || "Sem nome", c: c, selo: !un || n.passo < 2 ? "Escolhendo produtos" : n.passo === 2 ? "Falta o pagamento" : "Falta guardar", cor: "y", itens: n.itens.filter(function (y) { return porCod[y.cod]; }).map(function (y) { return [y.q, nomeCurto(y.cod, porCod[y.cod][1])]; }), pe: '<div class="vd-kp"><p>Não guardado</p><button type="button" data-vd-vaga="' + i + '">Continuar</button></div>' }));
    });
    // v2027.01.01zz: um botão só, largo e preto, sempre em cima dos pedidos (Tálisson, 01/01); tocar abre a próxima livre, até dez ao mesmo tempo
    return (livres.length ? '<button class="vd-vaga" type="button" data-vd-vaga="' + livres[0] + '"><i aria-hidden="true">+</i><span>Fazer novo pedido</span></button>' : "") + (grupos ? '<h4 class="vd-gr">Retirada <span>' + l.length + "</span></h4>" : "") + (l.length ? "" : '<p class="vd-sub">' + (grupos ? "Nenhum pedido de retirada agora." : "Nenhum pedido aberto agora.") + "</p>") + '<div class="vd-vagas">' + l.join("") + "</div>" +
      (grupos ? '<h4 class="vd-gr">Delivery <span>' + dl.length + "</span></h4>" + (dl.length ? '<div class="vd-vagas">' + dl.join("") + "</div>" : '<p class="vd-sub">Nenhum pedido para entregar agora.</p>') : "");
  }
  // volta para a tela de montar com a venda pronta. No Linx ainda não: troca a venda. Já no Linx: abre outra só com o que o cliente pediu a mais
  function reabre(x) {
    var n = nova(x.tipo), falta = x.itens.find(function (i) { return !porCod[i[0]]; });
    n.cliente = x.cliente || "";
    if (x.envio === "registrada") n.junto = x;
    else {
      if (falta) return falha(falta[1] + " não está mais na lista do Linx. Cancele e monte de novo.");
      n.troca = x.id; n.pedido = x.pedido || "";
      n.itens = x.itens.map(function (i) { return { cod: i[0], q: i[2], aj: i[4] || 0 }; });
    }
    if (x.pagos && !n.junto) { n.duas = x.pagos.map(function (p) { return p[0]; }); n.base = { i: 0, txt: num(x.pagos[0][1]) }; } else if (!x.pagos) n.forma = x.forma;
    v = n; vista = "montar"; erro = ""; mais = 0; certeza = 0; pinta("#vd-q");
  }
  // venda já no Linx: muda só a forma de pagamento, com o total que foi para lá
  function trocaPg(x) {
    var n = nova(x.tipo);
    n.paga = x;
    if (x.pagos) { n.duas = x.pagos.map(function (p) { return p[0]; }); n.base = { i: 0, txt: num(x.pagos[0][1]) }; } else n.forma = x.forma;
    if (x.recebido) n.deu = num(x.recebido);
    v = n; vista = "montar"; erro = ""; mais = 0; certeza = 0; pinta('[data-vd-forma]');
  }
  function htmlPaga() {
    return '<div class="vd-cols"><section class="vd-a vd-pagar"><h4>Vai pagar com</h4>' + htmlForma() + '<div class="vd-linha"><div class="vd-soma"><span>Total</span><b id="vd-total">' + brl(total()) + '</b></div>' + quadro("volta", "Voltar", "data-vd-inicio") + quadro("certo", "Salvar", "data-vd-ok", "preto") + '</div></section><section class="vd-b"><h4>Produtos</h4><p class="vd-sub">' + htmlItensDe(v.paga) + '</p><p class="vd-sub">No Linx, a observação do pedido continua com a forma antiga. Na baixa, vale a forma nova.</p></section></div>';
  }
  // botão quadrado com desenho em cima e o nome embaixo
  var DES = {
    volta: "M19 12H5M12 19l-7-7 7-7", segue: "M5 12h14M12 5l7 7-7 7", cifrao: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    guarda: "M12 3v12M7 10l5 5 5-5M4 21h16", lanca: "M12 16V4M7 9l5-5 5 5M4 21h16", lapis: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4", relogio: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18", mais: "M12 5v14M5 12h14", certo: "M5 13l4 4L19 7", papel: "M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z", fecha: "M6 6l12 12M18 6L6 18"
  };
  function quadro(des, nome, attr, cor) {
    return '<button class="vd-tile' + (cor ? " " + cor : "") + '" type="button" ' + attr + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + DES[des] + '"/></svg><span>' + nome + "</span></button>";
  }
  function htmlJunto() { return v.junto ? '<p class="vd-teste">A venda ' + v.junto.id + " já está no Linx, com " + brl(v.junto.centavos) + '. Ponha aqui só o que o cliente pediu a mais.<br><b>As duas juntas: <span id="vd-junto">' + brl(v.junto.centavos + total()) + "</span></b></p>" : v.troca ? '<p class="vd-sub">Mude o que precisar e lance. Esta fica no lugar da venda ' + v.troca + ".</p>" : ""; }
  function total() { return v.paga ? v.paga.centavos : v.itens.reduce(function (s, i) { return s + preco(i) * i.q; }, 0); }
  // cada unidade pode sair até 70 centavos mais barata ou mais cara que no Linx; i.aj guarda a diferença em centavos
  var LIMITE = 70;
  function preco(i) { var p = porCod[i.cod][3]; return p ? cent(p) + (i.aj || 0) : 0; }
  function faixa(i) { var p = cent(porCod[i.cod][3]); var s = doSite(i.cod) || p; return [Math.max(1, Math.min(p, s) - LIMITE), Math.max(p, s) + LIMITE]; }
  // v2027.01.02l: preço do site, 10% acima do Zé (vem do servidor). Só no balcão
  function doSite(cod) { return v.tipo === "balcao" ? porCod[cod][4] || 0 : 0; }
  // sugestão de preço fechado na venda de balcão: sempre para cima, no máximo 30 centavos. Tenta o real cheio, depois ,50, depois a dezena de centavos. 0 = já está bom
  function sugestao(i) {
    var p = cent(porCod[i.cod][3] || 0), site = doSite(i.cod);
    if (p && site) return site === p ? 0 : site;
    if (v.tipo !== "balcao" || !p || p % 50 === 0) return 0;
    return [100, 50, 10].map(function (n) { return Math.ceil(p / n) * n; }).find(function (c) { return c > p && c - p <= 30; }) || 0;
  }
  // os dois preços lado a lado, com nome: primeiro o sugerido, que já vem marcado (pedido do Tálisson, 30/12), depois o da loja (Linx). ligado = 0 loja, 1 sugerido, -1 nenhum
  function htmlPrecos(cod, nome, ligado, onde) {
    var i = { cod: cod };
    return '<div class="vd-dois" role="group" aria-label="Preço de ' + esc(nome) + '">' + [["Sugerido", sugestao(i), 1], ["Loja", cent(porCod[cod][3]), 0]].map(function (p) {
      var n = p[2];
      return '<button type="button" data-vd-' + onde + '="' + n + '" data-cod="' + esc(cod) + '" aria-pressed="' + (ligado === n) + '"><small>' + p[0] + "</small>" + brl(p[1]) + "</button>";
    }).join("") + "</div>";
  }
  function num(c) { return (c / 100).toFixed(2).replace(".", ","); }
  function htmlAviso(i) {
    var f = faixa(i);
    return i.ruim ? '<span class="r">Só de ' + brl(f[0]) + " a " + brl(f[1]) + "</span>" : "<span>" + (i.aj ? "No Linx " + brl(cent(porCod[i.cod][3])) + ". " + (i.aj < 0 ? "Desconto" : "Acréscimo") + " de " + brl(Math.abs(i.aj)) + (i.q > 1 ? " em cada" : "") : "De " + brl(f[0]) + " a " + brl(f[1])) + "</span>";
  }
  function htmlPreco(i, nome) {
    var c = esc(i.cod);
    return '<div class="vd-pr"><label for="vd-p-' + c + '">Preço da unidade</label><div class="vd-q"><button type="button" data-vd-cent="-10" data-cod="' + c + '" aria-label="10 centavos a menos em ' + esc(nome) + '">−</button><input id="vd-p-' + c + '" inputmode="decimal" autocomplete="off" maxlength="7" data-vd-preco="' + c + '" value="' + (i.ruim ? esc(i.txt) : num(preco(i))) + '"><button type="button" data-vd-cent="10" data-cod="' + c + '" aria-label="10 centavos a mais em ' + esc(nome) + '">+</button></div><small data-vd-av="' + c + '" role="status">' + htmlAviso(i) + "</small>" + (sugestao(i) ? htmlPrecos(i.cod, nome, i.ruim ? -1 : !i.aj ? 0 : preco(i) === sugestao(i) ? 1 : -1, "usa") : i.aj ? '<button class="vd-link" type="button" data-vd-usa="0" data-cod="' + c + '">Voltar a ' + brl(cent(porCod[i.cod][3])) + "</button>" : "") + "</div>";
  }
  function ajuste(x) { return x[4] ? ", " + (x[4] < 0 ? "desconto" : "acréscimo") + " de " + brl(Math.abs(x[4])) + (x[2] > 1 ? " em cada" : "") : ""; }
  // "10", "10,5", "10.50" e "1.000,00" viram centavos; vazio = 0; texto que não é valor = -1
  // pagamento em duas formas: v.duas = [pagamento 1, pagamento 2] ("" = ainda não escolheu). A pessoa digita o valor do 1 e o 2 fica com o resto
  function partes() {
    if (!v.duas) return null;
    var c = valorC(v.base.txt), t = total(), p = [0, 0];
    if (!(c > 0 && c < t)) return null;
    p[v.base.i] = c; p[1 - v.base.i] = t - c;
    return p;
  }
  function emDinheiro() { if (!v.duas) return v.forma === "Dinheiro" ? total() : 0; var i = v.duas.indexOf("Dinheiro"), p = partes(); return i < 0 || !p ? 0 : p[i]; }
  function htmlFormas(n) {
    return '<div class="vd-f">' + FORMAS[v.tipo].map(function (f) {
      return '<button type="button" data-vd-forma="' + f + '" data-n="' + n + '" aria-pressed="' + (v.duas ? v.duas[n] === f : v.forma === f) + '"' + (n && v.duas[0] === f ? " disabled" : "") + ">" + f + "</button>";
    }).join("") + "</div>";
  }
  function htmlForma() {
    var modo = function (n, t) { return '<button type="button" data-vd-duas="' + n + '" aria-pressed="' + (!!v.duas === !!n) + '">' + t + "</button>"; };
    return (v.tipo === "balcao" ? '<div class="vd-modo" role="group" aria-label="Quantas formas de pagamento">' + modo(0, "Uma forma") + modo(1, "Dividir em duas") + "</div>" : "") +
      (!v.duas ? htmlFormas(0) :
        '<section class="vd-pg"><h5>Pagamento 1</h5>' + htmlFormas(0) + '<div class="vd-pv"><label for="vd-parte">Valor</label><input id="vd-parte" inputmode="decimal" autocomplete="off" maxlength="10" placeholder="Quanto?" value="' + esc(v.base.txt) + '"><button type="button" data-vd-metade>Metade</button></div><p class="vd-sub" id="vd-parte-av" role="status">' + avisoParte() + "</p></section>" +
        '<section class="vd-pg"><h5>Pagamento 2</h5>' + htmlFormas(1) + '<div class="vd-pv"><span>Valor</span><b id="vd-resto">' + resto() + "</b></div></section>") +
      '<div id="vd-din" class="vd-din">' + (emDinheiro() ? htmlDinheiro() : "") + "</div>";
  }
  function resto() { var p = partes(); return p ? brl(p[1]) : "O que faltar"; }
  function avisoParte() { return v.base.txt && !partes() ? '<span class="r">O valor tem que ser menor que ' + brl(total()) + ".</span>" : ""; }
  // muda total, resto e troco sem redesenhar a tela inteira (a pessoa está digitando)
  function atualiza() {
    $("#vd-total").textContent = brl(total());
    if ($("#vd-junto")) $("#vd-junto").textContent = brl(v.junto.centavos + total());
    if ($("#vd-resto")) { $("#vd-resto").textContent = resto(); $("#vd-parte-av").innerHTML = avisoParte(); }
    if ($("#vd-din")) $("#vd-din").innerHTML = emDinheiro() ? htmlDinheiro() : "";
  }
  // dinheiro que a venda leva: tudo, ou só a parte em dinheiro quando são duas formas
  function troco(x) { var d = (x.pagos || []).find(function (p) { return p[0] === "Dinheiro"; }); return x.recebido - (d ? d[1] : x.centavos); }
  function formas(x) { return x.pagos ? x.pagos.map(function (p) { return p[0] + " " + brl(p[1]); }).join(" + ") : x.forma; }
  function deuC() { return valorC(v.deu); }
  function valorC(s) {
    var t = s.replace(/[R$\s]/g, "");
    if (!t) return 0;
    if (t.indexOf(",") >= 0 || /^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    return /^\d{1,5}(\.\d{0,2})?$/.test(t) ? cent(Number(t)) : -1;
  }
  function htmlTroco() {
    var c = deuC(), t = emDinheiro();
    if (!c) return "<span>Sem valor, vai sem troco</span>";
    if (c < 0) return '<span class="r">Confira o valor</span>';
    return c < t ? '<span class="r">Faltam ' + brl(t - c) + "</span>" : "<span>Troco</span><b>" + brl(c - t) + "</b>";
  }
  function htmlDinheiro() {
    var t = emDinheiro();
    return '<label>' + (v.duas ? "O cliente deu em dinheiro" : "O cliente deu") + '<input id="vd-deu" inputmode="decimal" autocomplete="off" maxlength="10" placeholder="Ex.: 50" value="' + esc(v.deu) + '"></label><div class="vd-f">' +
      [10, 20, 50, 100, 200].filter(function (n) { return n * 100 >= t; }).map(function (n) { return '<button type="button" data-vd-deu="' + n + '" aria-pressed="' + (deuC() === n * 100) + '">R$ ' + n + "</button>"; }).join("") + '</div><div class="vd-troco" id="vd-troco" role="status">' + htmlTroco() + "</div>";
  }
  function achar(q) {
    var t = limpo(q).trim();
    if (!t) return [];
    if (/^\d{4,}$/.test(t)) { var c = d.produtos.filter(function (p) { return p[0].indexOf(t) === 0; }); if (c.length) return c.slice(0, 12); }
    var ps = t.split(/\s+/);
    return d.produtos.filter(function (p) { var n = p.f.acha; return ps.every(function (x) { return n.indexOf(x) >= 0; }); })
      .sort(function (a, b) { return (b[2] > 0) - (a[2] > 0) || a[1].localeCompare(b[1]); }).slice(0, 12);
  }

  /* ---------- telas ---------- */
  function lido() { var s = d.quando; return s ? s.slice(8, 10) + "/" + s.slice(5, 7) + " às " + s.slice(11, 16) : ""; }
  function htmlItensDe(x) { return x.itens.map(function (i) { return i[2] + " " + esc(i[1]) + ajuste(i); }).join(", "); }
  // o programinha manda os avisos sem acento
  function acento(t) { return t.replace(/\bJa\b/g, "Já").replace(/\bNao\b/g, "Não").replace(/\bnao\b/g, "não").replace(/\bja\b/g, "já").replace(/e diferente/g, "é diferente").replace(/esta (livre|na tela)/g, "está $1").replace(/de baixa a mao/g, "dê baixa à mão"); }
  function noLinx(x) { return x.envio === "registrada" || baixando(x); }
  function baixando(x) { return x.envio === "bfila" || x.envio === "bmontando"; }
  function podeBaixar(x) { return d.pc && d.versaoPc >= 9.7 && x.envio === "registrada" && !!d.caixa && d.caixa.eu; }
  // v2027.01.01i: lançar e já dar baixa, num toque só. Mesma regra de quem dá baixa; só balcão. 01j: para eles fica no lugar do "Lançar no Linx" (Tálisson, 01/01)
  function podeJunto(x) { return podeDois(x) && (!x.envio || x.envio === "erro"); }
  function podeDois(x) { return d.pc && d.versaoPc >= 9.7 && x.tipo === "balcao" && !!d.caixa && d.caixa.eu; }
  // versão do programinha que dá a baixa completa. Com uma mais velha no caixa, a tela avisa
  var PC_NOVO = 11.7, PC_TODOS = 10.8;
  function velho() { return d.pc && d.versaoPc && d.versaoPc < PC_NOVO ? '<p class="vd-teste"><b>Falta abrir a versão ' + PC_NOVO.toFixed(1) + " no computador do caixa.</b> Está ligada a " + Number(d.versaoPc).toFixed(1) + (d.versaoPc < 11.2 ? ", que não põe a taxa de entrega no Linx.</p>" : d.versaoPc < 11.5 ? ", que pode não achar o pedido nas outras páginas do Linx.</p>" : d.versaoPc < 11.6 ? ", que demora mais para dar baixa.</p>" : ", em que o papel espera o Linx para sair.</p>") : ""; }
  // baixa é só da Juliana e do Tallyson, no caixa de um ou do outro. Sem saber quem é, "Já dei baixa" fica para todos, como antes
  function podeJa() { return adm() || !d.caixa || !d.caixa.nome || d.caixa.eu; }
  function deQuem() { return !d.pc || !(d.versaoPc >= 9.7) || !d.caixa ? "" : d.caixa.nome ? "Caixa aberto no Linx: " + d.caixa.nome + "." + (d.caixa.eu ? "" : " Só Juliana e Tallyson dão baixa.") : "Não consegui ver no Linx de quem é o caixa. Deixe a tela em Caixa Livre."; }
  function htmlGrupo(t, l, nota) { return l.length ? "<h4>" + t + " (" + l.length + ")</h4>" + (nota ? '<p class="vd-sub vd-dono">' + esc(nota) + "</p>" : "") + '<ul class="vd-esp">' + l.map(htmlLinha).join("") + "</ul>" : ""; }
  // um pedido por linha: o essencial e um botão só; o resto abre em "Mais"
  // quem fez a venda, para a equipe saber de quem é
  function quem(x) { var t = (x.cliente ? "Venda " + x.id + (x.por ? ", " : "") : "") + (x.por || ""); return t ? ' <span class="vd-quemfez" title="Lançada por ' + esc(x.por) + '">' + esc(t) + "</span>" : ""; }
  function htmlLinha(x) {
    var id = x.id, reg = x.envio === "registrada", ab = mais === id || certeza === id;
    var b = function (t, a, c) { return '<button class="btn' + (c ? " vd-lanca" : "") + '" type="button" ' + a + ">" + t + "</button>"; };
    var ver = 'data-vd-ver="' + id + '"', ja = 'data-vd-fim="lancada" data-id="' + id + '"', lanca = d.pc && !reg && !indo(x);
    var alt = indo(x) ? "" : reg ? (pede(x) ? "Cliente quer mais" : "") : "Alterar";
    var bAlt = function (c) { return alt ? b(alt, 'data-vd-alt="' + id + '"').replace('class="btn', 'class="' + c + " btn") : ""; };
    return '<li class="' + (ab ? "ab" : "") + '"><b class="vd-n">' + (x.tipo === "ifood" ? "iFood " + esc(x.pedido) : esc(x.cliente || "Venda " + id)) + quem(x) + '</b><span class="vd-it">' + htmlItensDe(x) + '</span><small class="vd-fp">' + esc(x.criado_em.slice(11, 16)) + ", " + esc(formas(x)) + (x.recebido && troco(x) ? ", troco " + brl(troco(x)) : "") + (x.envio && (!reg || x.envio_det) ? ' <em class="' + (reg ? "erro" : x.envio) + '">' + (reg ? (/^Na baixa|some R|use .*trocou|aumento/.test(x.envio_det) ? esc(x.envio_det.replace(/Na baixa, use .*$/, "Pagamento trocado")) : sumida(x) ? "Não achei no Linx" : "Lançou, mas não deu baixa") : CURTO[x.envio]) + "</em>" : "") + '</small><b class="vd-vl">' + brl(x.centavos) + '</b><div class="vd-bt">' +
      bAlt("vd-pc") + (indo(x) ? b("Acompanhar", ver) : (podeJunto(x) ? b(sim === id ? "Recebeu? Confirmar" : "Lançar e dar baixa", 'data-vd-rap="' + id + '"', 1) : lanca ? b(x.envio ? "Lançar de novo" : "Lançar no Linx", 'data-vd-enviar="' + id + '"', 1) : podeBaixar(x) ? b("Recebi, dar baixa", 'data-vd-baixar="' + id + '"', 1) : reg ? (podeJa() ? b("Já dei baixa", ja) : "") : b("Ver códigos", ver)) + b(ab ? "Fechar" : "Mais", 'data-vd-mais-de="' + (ab ? 0 : id) + '" aria-expanded="' + ab + '"')) + "</div>" +
      (ab && !indo(x) ? '<div class="vd-ac">' + (x.envio_det ? '<small class="r">' + esc(acento(x.envio_det)) + "</small>" : "") +
        (certeza === id ? b("Sim, cancelar", 'data-vd-fim="cancelada" data-id="' + id + '"') + b("Voltar", 'data-vd-certeza="0"') : bAlt("vd-cel") + (pede(x) && !pagou(x) ? b("Mudar pagamento", 'data-vd-pg="' + id + '"') : "") + (lanca ? b("Ver códigos", ver) : "") + (podeBaixar(x) ? b("Já dei baixa", ja) : reg ? "" : b("Já lancei no caixa", ja)) + b("Cancelar venda", 'data-vd-certeza="' + id + '"')) + "</div>" : "") + "</li>";
  }
  function htmlInicio() {
    var temPreco = d.produtos.some(function (p) { return p[3]; });
    return velho() + (d.pc ? "" : '<p class="vd-sub">Confirme a venda e o site mostra os códigos para digitar no Linx.</p>') +
      (temPreco ? "" : '<p class="vd-teste"><b>Os preços do Linx ainda não chegaram.</b> ' + (adm() ? "Toque em Ler preços do Linx e espere uns 3 minutos." : "Peça ao administrador para ler os preços.") + "</p>") +
      '<div class="vd-ini"><section class="vd-a">' + htmlBarra() + htmlTodos() + htmlVagas() +
      (window.pedidoAviso ? window.pedidoAviso() : "") + '</section><section class="vd-b">' + (!d.esperando.length ? (d.velho ? '<p class="vd-sub">Atualizando</p>' : "") : (deQuem() ? '<p class="vd-sub">' + esc(deQuem()) + "</p>" : "") + '<details class="vd-quem" data-vd-lista' + (lista ? " open" : "") + "><summary>Ver em lista</summary>" +
      htmlGrupo("Na plataforma, falta lançar no Linx", d.esperando.filter(function (x) { return !noLinx(x); })) +
      htmlGrupo("No Linx, falta dar baixa", d.esperando.filter(noLinx)) + "</details>") + "</section></div>" +
      '<p class="vd-luz' + (d.pc ? " on" : "") + '"><i></i>' + (d.pc ? "Computador do caixa ligado" + (d.versaoPc ? ", versão " + Number(d.versaoPc).toFixed(1) : "") : "Computador do caixa desligado") + ". " + (d.quando ? "Preços do Linx lidos em " + lido() + "." : "A lista do Linx ainda não chegou.") + "</p>" + htmlSenhaCli() + (!adm() ? "" : htmlPromo() + '<details class="vd-quem" data-vd-aj' + (ajustes || codigo || leitura || !temPreco ? " open" : "") + '><summary>Ajustes</summary><div class="vd-aj"><button class="btn" type="button" data-vd-ler>' + (leitura || "Ler preços do Linx") + "</button>" + htmlPc() + "</div>" +
        (pessoas ? '<details class="vd-quem"' + (pessoas.aberta ? " open" : "") + "><summary>Quem pode vender</summary>" + pessoas.map(function (f) { return '<label><input type="checkbox" data-vd-pode="' + f.id + '"' + (f.pode ? " checked" : "") + ">" + esc(f.nome) + "</label>"; }).join("") + '<p class="vd-sub">Administrador sempre pode.</p></details>' : "") + "</details>");
  }
  // v2026.12.31y: pedidos finalizados (já baixados). 31za: um dia por vez, escolhido em cima; tocar no pedido abre os detalhes. O total do dia é só do administrador
  function nomeDia(k) {
    var n = Math.round((Date.parse(fim.hoje) - Date.parse(k)) / 86400000);
    return n === 0 ? "Hoje" : n === 1 ? "Ontem" : ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"][new Date(k + "T12:00:00Z").getUTCDay()];
  }
  function plural(n, t) { return n + " " + t + (n === 1 ? "" : "s"); }
  // a equipe escreve "balcao" de vários jeitos no nome do cliente
  function nomeFim(x) {
    if (x.tipo === "ifood") return "iFood " + x.pedido;
    var c = (x.cliente || "").trim();
    return !c ? "Venda " + x.id : /^balcao$/.test(limpo(c)) ? "Balcão" : c.charAt(0).toUpperCase() + c.slice(1);
  }
  function htmlFim(x) {
    var li = function (a, b) { return "<li><span>" + a + "</span><b>" + b + "</b></li>"; }, nome = function (i) { return i[2] + "x " + esc(F.ficha(i[0], i[1]).nome); }, n = x.itens.length, cabe = n > 3 ? 2 : n;
    return '<details class="vd-fin"><summary><span class="vd-hora">' + esc(x.mudou_em.slice(11, 16)) + "</span><b>" + esc(nomeFim(x)) + "</b><strong>" + brl(x.centavos) + '</strong><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg><span class="vd-its2">' + x.itens.slice(0, cabe).map(nome).join("<br>") + (n > cabe ? "<br>e mais " + (n - cabe) + " produtos" : "") + "</span><small>" + (x.pagos ? x.pagos.map(function (p) { return "<i>" + esc(p[0]) + " " + brl(p[1]) + "</i>"; }).join("") : "<i>" + esc(x.forma) + "</i>") + (x.recebido && troco(x) ? "<i>Troco " + brl(troco(x)) + "</i>" : "") + '</small></summary><div class="vd-find"><ul class="vd-res">' +
      x.itens.map(function (i) { return li(nome(i) + (i[2] > 1 ? "<small>" + brl(cent(i[3]) + (i[4] || 0)) + " cada</small>" : ""), brl((cent(i[3]) + (i[4] || 0)) * i[2])); }).join("") +
      (x.pagos ? x.pagos.map(function (p) { return li("Pago em " + esc(p[0]), brl(p[1])); }).join("") : "") + (x.recebido ? li("O cliente deu " + brl(x.recebido), "Troco " + brl(troco(x))) : "") +
      '</ul><p class="vd-sub">Venda ' + x.id + ", às " + esc(x.criado_em.slice(11, 16)) + (x.por ? ", por " + esc(x.por) : "") + (x.mudou_por ? "<br>Finalizada por " + esc(x.mudou_por) : "") + "</p>" + htmlTeste(x) + "</div></details>";
  }
  function htmlFins() {
    if (!fim) return '<p class="vd-sub">' + (erro ? '<button class="btn" type="button" data-vd-fins>Tentar de novo</button>' : "Carregando os pedidos") + "</p>";
    var dias = [fim.hoje], l = fim.vendas.filter(function (x) { var k = x.mudou_em.slice(0, 10); if (dias.indexOf(k) < 0) dias.push(k); return k === fim.dia; });
    return '<div class="vd-dias" role="group" aria-label="Dia">' + dias.map(function (k) { return '<button type="button" data-vd-dia="' + k + '" aria-pressed="' + (k === fim.dia) + '"><b>' + nomeDia(k) + "</b><small>" + k.slice(8, 10) + "/" + k.slice(5, 7) + "</small></button>"; }).join("") + (fim.antes ? '<button type="button" data-vd-antes><b>Mais</b><small>dias antes</small></button>' : "") + "</div>" +
      (l.length ? '<div class="vd-dtot"><span>' + plural(l.length, "pedido") + "</span>" + (adm() ? "<b>" + brl(l.reduce(function (s, x) { return s + x.centavos; }, 0)) + "</b>" : "") + '</div><div class="vd-fl">' + l.map(htmlFim).join("") + "</div>" : '<p class="vd-sub">Nenhum pedido finalizado ' + (fim.dia === fim.hoje ? "hoje ainda" : "nesse dia") + ".</p>");
  }
  function pintaFins() {
    var e = $(".vd-dias"), x = e ? e.scrollLeft : 0; pinta(); e = $(".vd-dias"); e.scrollLeft = x;
    var m = $('.vd-dias [aria-pressed="true"]'); if (m) { m.focus({ preventScroll: true }); m.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }
  function buscaFins(ate) {
    return api("GET", "/api/vender/finalizados/" + ate).then(function (r) {
      Object.assign(ENT, r.entregas || {});
      if (vista !== "fins") return;
      if (fim) { fim.vendas = fim.vendas.concat(r.vendas); fim.antes = r.antes; fim.dia = ate; } else { fim = r; fim.dia = r.hoje; }
      erro = ""; pintaFins();
    }).catch(function (e) { if (vista === "fins") falha(frase(e)); });
  }
  // retirada e delivery saem cada um na sua impressora; "não imprimir sozinho" vale para os dois
  function escolheImp(nome, qual, usa) {
    return "<label>" + nome + '<select data-vd-imp="' + qual + '">' + d.papel.l.map(function (n) { return '<option value="' + esc(n) + '"' + (n === usa ? " selected" : "") + ">Imprimir na " + esc(n) + "</option>"; }).join("") + (qual ? "" : '<option value="nao"' + (usa === "nao" ? " selected" : "") + ">Não imprimir sozinho</option>") + "</select></label>";
  }
  function abreFins() {
    vista = "fins"; fim = null; erro = ""; certeza = 0; pinta(); $("#modal").scrollTop = 0;
    return buscaFins(new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }));
  }
  function htmlPc() {
    return '<button class="btn" type="button" data-vd-rel>Copiar relatório do programinha</button><button class="btn" type="button" data-vd-pc>' + (d.temPc ? "Gerar outro código" : "Gerar código do computador") + '</button><button class="btn" type="button" data-vd-ent>' + (d.entrega ? "Desligar" : "Ligar") + " a entrega no aplicativo do cliente</button>" +
      (d.papel ? escolheImp("Papel da retirada", "", d.papel.usa) + (d.papel.usa === "nao" ? "" : escolheImp("Papel do delivery", "ent", d.papel.ent)) : "") +
      (codigo ? '<p class="vd-teste">Digite este código no programinha do caixa:<br><b class="vd-cod">' + codigo.replace(/(.{4})(?=.)/g, "$1 ") + "</b><br>Ele só aparece agora.</p>" : "");
  }
  function htmlAchados() {
    var l = achar(v.q);
    if (!v.q.trim()) return "";
    if (!l.length) return '<p class="vd-sub">Não achei esse produto no Linx.</p>';
    return '<ul class="vd-ach">' + l.map(function (p) {
      var c = esc(p[0]), ja = v.itens.find(function (i) { return i.cod === p[0]; }), s = sugestao({ cod: p[0] });
      return "<li>" + F.html(p[0], p.f) + '<span class="vd-nm">' + esc(p.f.nome) + "<small" + (p[2] > 0 ? "" : ' class="r"') + ">" + (p[2] > 0 ? "Estoque: " + String(p[2]).replace(".", ",") : "Sem estoque no Linx") + '</small></span><div class="vd-esc">' +
        (!p[3] ? '<small class="r">Sem preço no Linx</small>' : ja ? '<span class="vd-ja">Já na venda: ' + ja.q + " x " + brl(preco(ja)) + "</span>" : s ? htmlPrecos(p[0], p[1], v.escolha[p[0]] ? 0 : 1, "esc") : "<b>" + brl(cent(p[3])) + "</b>") +
        '<button class="vd-mais1" type="button" data-vd-add="' + c + '"' + (p[3] ? "" : " disabled") + ' aria-label="' + (ja ? "Mais 1 de " : "Adicionar ") + esc(p[1]) + '">' + (ja ? "Mais 1" : "Adicionar") + "</button></div></li>";
    }).join("") + "</ul>";
  }
  // v2026.12.30zs: um passo de cada vez (pedido do Tálisson, 30/12): produtos, pagamento e só então lançar, guardar ou voltar
  // v2026.12.31d: a mesma vitrine do cliente (tipos, foto e Adicionar), aqui com o estoque e os dois preços (Tálisson, 30/12)
  function htmlCartao(p) {
    var c = esc(p[0]), i = v.itens.find(function (y) { return y.cod === p[0]; }), s = sugestao({ cod: p[0] }), n = esc(p.f.nome);
    return '<li data-c="' + c + '">' + F.html(p[0], p.f) + '<span class="vd-nm">' + n + "<small" + (p[2] > 0 ? "" : ' class="r"') + ">" + (p[2] > 0 ? "Estoque: " + String(p[2]).replace(".", ",") : "Sem estoque no Linx") + (p.off ? "<br>Desativado na Loja" : "") + "</small></span>" +
      (!p[3] ? '<small class="r">Sem preço no Linx</small>' : i ? "<b>" + brl(preco(i)) + "</b>" : s ? htmlPrecos(p[0], p.f.nome, v.escolha[p[0]] ? 0 : 1, "esc") : "<b>" + brl(cent(p[3])) + "</b>") +
      (i ? '<div class="vd-q"><button type="button" data-vd-qm="-1" data-cod="' + c + '" aria-label="' + (i.q === 1 ? "Tirar " : "Um a menos de ") + n + '">−</button><output>' + i.q + '</output><button type="button" data-vd-qm="1" data-cod="' + c + '" aria-label="Um a mais de ' + n + '">+</button></div>' :
        '<button class="vd-poe" type="button" data-vd-qm="1" data-cod="' + c + '"' + (p[3] ? "" : " disabled") + ' aria-label="Adicionar ' + n + '">Adicionar</button>') + "</li>";
  }
  function htmlGrade() {
    var todos = d.produtos.map(function (p) { return { cod: p[0], tipo: p.f.tipo, foto: p.f.foto && p[2] > 0 }; });
    return '<div class="vd-tps">' + [["", "Todos"]].concat(F.TIPOS).map(function (t) { return '<button type="button" data-vd-tp="' + t[0] + '" aria-pressed="' + (tipo === t[0]) + '"><i>' + F.capa(t[0], todos) + "</i>" + t[1] + "</button>"; }).join("") + "</div>" +
      F.TIPOS.filter(function (t) { return !tipo || t[0] === tipo; }).map(function (t) {
        var l = d.produtos.filter(function (p) { return p.f.tipo === t[0]; }).sort(function (a, b) { return (b[2] > 0) - (a[2] > 0) || b.f.foto - a.f.foto || a.f.nome.localeCompare(b.f.nome, "pt-BR"); });
        return l.length ? "<h4>" + t[1] + '</h4><ul class="vd-gr">' + l.map(htmlCartao).join("") + "</ul>" : "";
      }).join("");
  }
  // mexeu num cartão: troca só ele, a lista da venda e o total, sem piscar a página nem perder o lugar
  function refaz(cod, foco) {
    var li = Array.prototype.find.call(document.querySelectorAll(".vd-gr li"), function (x) { return x.dataset.c === cod; });
    if (li) { var t = document.createElement("ul"); t.innerHTML = htmlCartao(porCod[cod]); li.replaceWith(t.firstChild); }
    $("#vd-cesta").innerHTML = htmlCesta();
    var pg = $('.vd-pe [data-vd-passo="2"]'); if (pg) pg.disabled = !v.itens.length;
    atualiza();
    if (v.vaga !== undefined) salvaVagas();
    var b = foco && $('.vd-gr ' + foco + '[data-cod="' + CSS.escape(cod) + '"]'); if (b) b.focus({ preventScroll: true });
  }
  // apagar da venda: o link à vista e o botão vermelho que aparece ao arrastar a linha para a esquerda
  function htmlTira(i, nome, c) { return '<button class="' + c + '" type="button" data-vd-tira="' + esc(i.cod) + '"' + (c === "vd-apaga" ? ' tabindex="-1" aria-hidden="true"' : ' aria-label="Apagar ' + esc(nome) + ' da venda"') + ">Apagar</button>"; }
  function tira(i) {
    v.itens = v.itens.filter(function (y) { return y !== i; });
    erro = ""; pinta();
  }
  function htmlCesta() {
    return (v.itens.length ? '<details' + (cesta || matchMedia("(min-width: 1001px)").matches ? " open" : "") + ' data-vd-cesta><summary>Na venda: ' + v.itens.length + (v.itens.length === 1 ? " produto" : " produtos") + '</summary><ul class="vd-its">' + v.itens.slice().reverse().map(function (i) {
        var p = porCod[i.cod];
        return (i.cod === v.novo ? '<li class="novo">' : "<li>") + "<span>" + esc(p.f.nome) + (p[3] ? '<button class="vd-mp" type="button" data-vd-mp="' + esc(i.cod) + '" aria-expanded="' + !!i.abre + '" aria-label="Mudar o preço de ' + esc(p.f.nome) + '">' + brl(preco(i)) + "<u>" + (i.abre ? "Fechar" : "Mudar") + "</u></button>" + htmlTira(i, p.f.nome, "vd-link") : '<small class="r">Sem preço no Linx</small>' + htmlTira(i, p.f.nome, "vd-link")) + '</span><div class="vd-q"><button type="button" data-vd-mais="-1" data-cod="' + esc(i.cod) + '" aria-label="' + (i.q === 1 ? "Tirar " : "Um a menos de ") + esc(p.f.nome) + '">−</button><input inputmode="numeric" maxlength="3" data-vd-qtd="' + esc(i.cod) + '" value="' + i.q + '" aria-label="Quantidade de ' + esc(p.f.nome) + '"><button type="button" data-vd-mais="1" data-cod="' + esc(i.cod) + '" aria-label="Um a mais de ' + esc(p.f.nome) + '">+</button></div>' + (i.abre && p[3] ? htmlPreco(i, p.f.nome) : "") + htmlTira(i, p.f.nome, "vd-apaga") + "</li>";
      }).join("") + "</ul></details>" : '<p class="vd-sub vd-vazio">Toque em Adicionar no produto, digite o nome ou passe o leitor de código de barras.</p>') + (v.vaga === undefined ? "" : '<div class="vd-larga"><button class="vd-link" type="button" data-vd-passo="0">Mudar o nome</button><button class="vd-link" type="button" data-vd-larga>' + (larga ? "Toque de novo para cancelar" : "Cancelar pedido") + "</button></div>");
  }
  function htmlProdutos() {
    return htmlJunto() + (v.tipo === "ifood" ? '<label>Número do pedido do iFood<input id="vd-ped" inputmode="numeric" autocomplete="off" maxlength="20" value="' + esc(v.pedido) + '"></label>' : "") +
      '<div class="vd-pq"><label class="vd-busca"><span>Adicionar produto</span><input id="vd-q" aria-label="Adicionar produto" type="search" autocomplete="off" enterkeyhint="search" placeholder="Digite o nome ou o código" value="' + esc(v.q) + '"></label><button class="vd-link" type="button" data-vd-limpa>Cancelar</button></div>';
  }
  function htmlCliente() {
    return '<label class="vd-cli">Qual é o primeiro nome do cliente?<input id="vd-cli" autocomplete="off" autocapitalize="words" enterkeyhint="next" maxlength="40" value="' + esc(v.cliente) + '"></label>';
  }
  function htmlPassos() {
    return '<ol class="vd-passos">' + ["Produtos", "Pagamento", "Finalizar"].map(function (t, i) {
      var n = i + 1;
      return '<li><button type="button" data-vd-passo="' + n + '"' + (n === v.passo ? ' aria-current="step"' : n < v.passo ? ' class="ok"' : "") + "><i>" + n + "</i>" + t + "</button></li>";
    }).join("") + "</ol>";
  }
  function htmlResumo(fixo) {
    var p = partes(), deu = emDinheiro() ? deuC() : 0, muda = function (n, t) { return fixo ? "" : '<button class="vd-link" type="button" data-vd-passo="' + n + '" aria-label="Mudar ' + t + '">Mudar</button>'; };
    var un = v.itens.reduce(function (s, i) { return s + i.q; }, 0);
    return (v.junto && !fixo ? htmlJunto() : "") + (v.tipo === "ifood" ? '<p class="vd-rt"><b>Pedido do iFood ' + esc(v.pedido) + "</b></p>" : "") +
      '<div class="vd-rt"><b>' + un + (un === 1 ? " unidade" : " unidades") + "</b>" + muda(1, "os produtos") + '</div><ul class="vd-res">' + v.itens.map(function (i) { return "<li><span>" + esc(porCod[i.cod][1]) + "<small>" + i.q + " x " + brl(preco(i)) + "</small></span><b>" + brl(preco(i) * i.q) + "</b></li>"; }).join("") + "</ul>" +
      '<div class="vd-rt"><b>Pagamento</b>' + muda(2, "o pagamento") + '</div><ul class="vd-res">' + (v.duas && p ? v.duas.map(function (f, i) { return "<li><span>" + f + "</span><b>" + brl(p[i]) + "</b></li>"; }).join("") : "<li><span>" + esc(v.forma) + "</span><b>" + brl(total()) + "</b></li>") +
      (deu > 0 ? '<li><span>O cliente deu ' + brl(deu) + "</span><b>Troco " + brl(deu - emDinheiro()) + "</b></li>" : "") + "</ul>";
  }
  function htmlMontar() {
    if (v.paga) return htmlPaga();
    var n = v.passo, trava = v.itens.length ? "" : " disabled";
    if (!n) return '<div class="vd-cols"><section class="vd-a">' + htmlCliente() + '</section><section class="vd-b vd-pe"><div class="vd-linha"><div class="vd-soma"></div>' + quadro("volta", "Voltar", "data-vd-inicio") + quadro("segue", "Continuar", 'data-vd-passo="1"', "preto") + "</div></section></div>";
    return htmlPassos() + '<div class="vd-cols' + (n === 1 ? " vd-p1" : "") + '"><section class="vd-a">' + (n === 1 ? htmlProdutos() + '</section><section class="vd-cesta" id="vd-cesta">' + htmlCesta() + '</section><section class="vd-a vd-vit"><div id="vd-ach">' + htmlAchados() + '</div><div id="vd-grade">' + htmlGrade() + "</div>" : n === 2 ? "<h4>Como o cliente vai pagar?</h4>" + htmlForma() : htmlResumo()) + '</section><section class="vd-b vd-pe"><div class="vd-linha"><div class="vd-soma"><span>Total</span><b id="vd-total">' + brl(total()) + "</b></div>" +
      (n === 1 ? quadro("volta", "Voltar", "data-vd-inicio") : quadro("volta", "Voltar", 'data-vd-volta data-vd-passo="' + (n - 1) + '"')) +
      (n === 1 ? quadro("cifrao", "Pagamento", 'data-vd-passo="2"' + trava, "preto") : n === 2 ? quadro("segue", "Continuar", 'data-vd-passo="3"' + trava, "preto") : quadro("guarda", "Guardar pedido", "data-vd-ok", "amarelo largo")) + "</div></section></div>";
  }
  // guardou: só o aviso com o resumo, e em 2 segundos volta sozinho para o Vender. Lançar no Linx fica na lista de lá
  function htmlOk() {
    return '<div class="vd-ok" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M7 12.5l3.5 3.5L17 9"/></svg><h4>Pedido guardado com sucesso</h4>' + (feita.cliente ? '<p class="vd-vai">Encaminhe <b>' + esc(feita.cliente) + "</b> ao caixa para efetuar o pagamento.</p>" : "") + '<p class="vd-sub">' + (feita.tipo === "ifood" ? "iFood " + esc(feita.pedido) : "Venda " + feita.id) + "</p>" + (d && d.pc && d.papel && noPapel(feita) ? '<p class="vd-sub"><b>O papel está saindo na impressora.</b></p>' : "") + "</div>" +
      '<div class="vd-okr">' + resumo + '<div class="vd-rt vd-okt"><b>Total</b><b>' + brl(feita.centavos) + "</b></div></div>";
  }
  function guardou(x, va, chave) {
    if (va !== undefined && vagas[va] && vagas[va].chave === chave) { vagas[va] = null; v = null; salvaVagas(); }
    feita = x; v = null; vista = "ok"; erro = ""; pinta();
    $("#modal").scrollTop = 0;
    buscar().catch(function () {}); // a lista já volta com a venda nova
    setTimeout(function () { if (vista === "ok" && feita === x && $("#vd-corpo")) { vista = "inicio"; feita = null; certeza = 0; carregar(); } }, 2000);
  }
  // v2027.01.01zj: faltou produto no pedido do cliente (Tálisson, 01/01). Escolhe quanto tem de cada um; o pedido muda, o cliente é avisado e o papel sai certo
  var falta = null, avisado = null;
  function bonito(i) { return window.PRODUTO_FOTO ? window.PRODUTO_FOTO.ficha(i[0], i[1]).nome : i[1]; }
  function semTaxa(x) { return x.itens.filter(function (i) { return !/\btaxa\b/i.test(i[1]); }); }
  function htmlFalta() {
    if (!falta || falta.id !== feita.id) return "";
    var n = 0, t = feita.centavos, sobra = 0;
    var l = semTaxa(feita).map(function (i) {
      var q = falta.tem[i[0]] === undefined ? i[2] : falta.tem[i[0]], b = function (d, s, r, off) { return '<button type="button" data-vd-tem="' + esc(i[0]) + '" data-n="' + d + '" aria-label="' + r + " " + esc(bonito(i)) + '"' + (off ? " disabled" : "") + ">" + s + "</button>"; };
      if (q < i[2]) { n++; t -= (Math.round(i[3] * 100) + (i[4] || 0)) * (i[2] - q); }
      sobra += q;
      return '<li class="' + (q < i[2] ? "f" : "") + '"><span>' + esc(bonito(i)) + "<small>" + (q === i[2] ? "pediu " + i[2] : q ? "pediu " + i[2] + ", só tem " + q : "não tem, sai do pedido") + "</small></span>" + b(-1, "−", "Um a menos de", !q) + "<b>" + q + "</b>" + b(1, "+", "Mais um de", q === i[2]) + "</li>";
    }).join("");
    return '<div class="vd-falta"><h4>O que faltou?</h4><p class="vd-sub">Deixe só a quantidade que tem na loja.</p><ul>' + l + "</ul>" + (n ? "<p>Novo total: <b>" + brl(t) + "</b></p>" : "") + (sobra ? "" : '<p class="vd-sub"><b>Não sobrou produto. Use Cancelar pedido: o cliente também é avisado.</b></p>') + '<div class="vd-fb"><button class="btn" type="button" data-vd-falta="0">Voltar</button><button class="btn primary" type="button" data-vd-mandafalta' + (n && sobra ? "" : " disabled") + ">Mudar e avisar o cliente</button></div></div>";
  }
  // depois de mudar: diz se o aviso foi para o celular; sem notificação ligada, abre o WhatsApp com a mensagem pronta
  function htmlMudou() {
    var m = feita.mudou_loja;
    if (!m) return "";
    var ditos = m.map(function (x) { return x[3] === 0 ? bonito(x) + ": não temos agora" : x[3] < x[2] ? bonito(x) + ": só temos " + x[3] + " de " + x[2] : bonito(x) + ": agora são " + x[3]; }), f = feita.fone || (ent(feita) || {}).fone, ok = avisado && avisado.id === feita.id && avisado.foi;
    return '<div class="vd-falta" role="status"><h4>Pedido mudado pela loja</h4><p>' + ditos.map(esc).join("<br>") + "</p>" + (ok ? "<p><b>O cliente recebe o aviso na notificação do celular.</b></p>" : avisado && avisado.id === feita.id ? "<p><b>O cliente não ligou as notificações. Avise pelo WhatsApp.</b></p>" : "") + (f ? '<a class="btn" target="_blank" rel="noopener" href="https://wa.me/55' + esc(f) + "?text=" + encodeURIComponent("Olá, " + String(feita.cliente || "").replace(/ \d+$/, "") + "! Aqui é da Sertão Beer. Sobre o seu pedido " + feita.id + ", " + ditos.join("; ") + ".\n\nNovo total: " + brl(feita.centavos) + ".\n\nPodemos seguir assim?") + '">Avisar no WhatsApp</a>' : "") + "</div>";
  }
  // pedido de teste do nosso app: o administrador apaga de todo lugar. O 1º toque pergunta, o 2º apaga
  function htmlTeste(x) { return adm() && x.por === "QR Code" ? '<button class="vd-link" type="button" data-vd-teste="' + x.id + '">Era teste, apagar pedido</button>' : ""; }
  function podeFalta(x) { return x.por === "QR Code" && !x.pagos && !/^(pegou|rota|entregue)$/.test((ent(x) || {}).estado || ""); }
  function pede(x) { return x.envio === "registrada" && x.tipo === "balcao"; }
  // v2027.01.02p (Tálisson, 02/01): a conta do pedido. Cada produto com foto, quantidade x preço do site e subtotal; embaixo, o total.
  // O preço do Linx não aparece aqui ("o do Linx a gente vê apenas no Linx"); a diferença fica só em Lançar à mão, para quem vai digitar
  function htmlConta(x) {
    var un = 0, soma = 0, taxa = 0;
    var l = x.itens.map(function (i) {
      var p = cent(i[3]) + (i[4] || 0), t = p * i[2];
      if (ehTaxa(i)) { taxa += t; return ""; }
      un += i[2]; soma += t;
      return "<li>" + F.html(i[0], F.ficha(i[0], i[1])) + "<span><b>" + esc(bonito(i)) + "</b><small>" + i[2] + " x " + brl(p) + "</small></span><b>" + brl(t) + "</b></li>";
    }).join(""), q = " (" + un + (un === 1 ? " unidade)" : " unidades)"), lin = function (n, c, t) { return "<div" + (t ? ' class="t"' : "") + "><dt>" + n + "</dt><dd>" + brl(c) + "</dd></div>"; };
    return '<ul class="vd-conta">' + l + '</ul><dl class="vd-soma">' + (taxa ? lin("Produtos" + q, soma) + lin("Taxa de entrega", taxa) : "") + lin("Total" + (taxa ? "" : q), x.centavos, 1) + "</dl>";
  }
  function htmlFeita() {
    var mao = !indo(feita) && feita.envio !== "registrada" && feita.envio !== "baixada";
    var itens = htmlConta(feita), codigos = "<h4>Lance no Linx como " + (feita.tipo === "ifood" ? "DELIVERY" : "BALCAO") + '</h4><p class="vd-sub">Toque no código para copiar.</p><ul class="vd-dig">' + feita.itens.filter(function (i) { return i[0] !== "TAXA"; }).map(function (i) {
        return '<li><button type="button" data-vd-copia="' + esc(i[0]) + '" aria-label="Copiar o código ' + esc(i[0]) + '">' + esc(i[0]) + "</button><b>" + i[2] + " un.</b><span>" + esc(i[1]) + (i[4] ? "<small><b>" + ajuste(i).slice(2) + "</b></small>" : "") + "</span></li>";
      }).join("") + "</ul>" + (feita.itens.some(function (i) { return i[0] === "TAXA"; }) ? '<p class="vd-teste"><b>Falta a taxa de entrega.</b> Em um dos produtos, escreva <b>-7,00</b> no campo Desconto $ do Linx. Com o menos na frente, ele soma os R$ 7,00.</p>' : "") + '<button class="btn primary g" type="button" data-vd-fim="lancada" data-id="' + feita.id + '">Já lancei no caixa</button>';
    return '<div class="vd-cols"><section class="vd-a">' + (feita.envio ? htmlEnvio() : "") + (feita.envio && feita.envio !== "baixada" ? velho() : "") + htmlTot() + (feita.pagos && !pagou(feita) ? '<ul class="vd-cobra">' + feita.pagos.map(function (p) { return "<li><span>Cobrar em " + esc(p[0]) + "</span><b>" + brl(p[1]) + "</b></li>"; }).join("") + "</ul>" : "") + (feita.recebido && !pagou(feita) ? '<div class="vd-troco"><span>Deu ' + brl(feita.recebido) + ", troco</span><b>" + brl(troco(feita)) + "</b></div>" : "") + htmlReceber() +
      (mao ? '<p class="vd-sub">' + (d.pc ? (podeJunto(feita) ? "Lance só depois de receber: a venda é finalizada no Linx, sem imprimir nada." : "Confira com o cliente e lance no Linx.") : "O computador do caixa está desligado. Lance depois ou digite os códigos no Linx.") + "</p>" : "") + (feita.envio === "registrada" && d.pc && d.caixa && d.caixa.nome && !d.caixa.eu ? '<p class="vd-quembaixa"><b>Quem dá a baixa: Juliana ou Tallyson</b>' + (d.caixa.deles ? "O botão Recebi, dar baixa aparece quando um dos dois entra no site com o próprio acesso." : "O caixa do Linx está no nome de " + esc(d.caixa.nome) + ". O botão só aparece com o caixa no nome de um dos dois.") + "</p>" : "") + '<div class="vd-tiles">' +
      (mao && d.pc && !podeJunto(feita) ? quadro("lanca", feita.envio ? "Lançar de novo" : "Lançar no Linx", 'data-vd-enviar="' + feita.id + '"', "verde") : "") +
      (podeJunto(feita) ? quadro("certo", "Lançar e dar baixa", 'data-vd-enviar="' + feita.id + '" data-junto="1"', "verde") : "") +
      (podeParar() ? '<div class="vd-parar">' + quadro("certo", "Já dei baixa no Linx", 'data-vd-parar="ja"') + quadro("fecha", "Parar a baixa", 'data-vd-parar="so"') + "</div>" : "") +
      (sumiu() ? (relanca === feita.id ? '<div class="vd-falta vd-rel" role="alert"><h4>A venda ' + feita.id + ' não está no Linx?</h4><p>Olhe na aba Delivery e nas vendas finalizadas. Se ela estiver lá e você lançar de novo, a venda sai em dobro.</p>' + (!d.pc ? "<p><b>O programinha do caixa está desligado. Abra no computador do caixa.</b></p>" : "") + '<div class="b"><button class="btn" type="button" data-vd-relanca="0">Voltar</button><button class="btn vd-lanca" type="button" data-vd-relsim="' + feita.id + '">' + (podeDois(feita) ? "Não está, lançar e dar baixa" : "Não está, lançar de novo") + "</button></div></div>" : quadro("lanca", "Lançar de novo", 'data-vd-relanca="' + feita.id + '"', "verde")) : "") +
      (sumiu() && podeJa() ? quadro("certo", "Já dei baixa no Linx", 'data-vd-fim="lancada" data-id="' + feita.id + '"') : "") +
      (podeBaixar(feita) ? quadro("certo", sumiu() ? "Procurar de novo" : semBaixa(feita) ? "Dar baixa de novo" : "Recebi, dar baixa", 'data-vd-baixar="' + feita.id + '"', sumiu() ? "" : "verde") : "") +
      (mao && podeFalta(feita) ? quadro("fecha", "Faltou produto", 'data-vd-falta="' + feita.id + '"') : "") +
      (mao || pede(feita) ? quadro(mao ? "lapis" : "mais", mao ? "Alterar a venda" : "Cliente quer mais", 'data-vd-alt="' + feita.id + '"') : "") +
      (pede(feita) && !pagou(feita) ? quadro("cifrao", "Mudar pagamento", 'data-vd-pg="' + feita.id + '"') : "") +
      (indo(feita) ? "" : quadro("papel", nomePapel(), 'data-vd-papel="' + feita.id + '"' + (noPapel(feita) ? " disabled" : ""))) +
      (mao || feita.envio === "registrada" ? quadro("volta", "Voltar", "data-vd-inicio") : quadro("mais", "Nova venda", "data-vd-inicio", "preto primary")) + "</div>" +
      (feita.papel === "erro" ? '<p class="vd-sub"><b>Não imprimiu.</b> ' + esc(acento(feita.papel_det || "")) + "</p>" : "") +
      (feita.envio === "registrada" && !(d.caixa && d.caixa.nome) && deQuem() ? '<p class="vd-sub">' + esc(deQuem()) + "</p>" : "") + (indo(feita) || feita.envio === "baixada" ? "" : '<div class="vd-larga">' + (certeza === feita.id ? '<button class="vd-link r" type="button" data-vd-fim="cancelada" data-id="' + feita.id + '">' + (pagou(feita) ? "Devolva " + brl(pagou(feita)) + " ao cliente. Cancelar o pedido" : "Sim, cancelar o pedido") + '</button><button class="vd-link" type="button" data-vd-certeza="0">Não cancelar</button>' :
        '<button class="vd-link" type="button" data-vd-certeza="' + feita.id + '">Cancelar pedido</button>' + (feita.envio === "registrada" && podeJa() && !sumiu() ? '<button class="vd-link" type="button" data-vd-fim="lancada" data-id="' + feita.id + '">Já dei baixa no Linx</button>' : "") + htmlTeste(feita)) + "</div>") + '</section><section class="vd-b">' + (mao && htmlFalta() || htmlMudou()) +
      (mao && !d.pc ? codigos : (htmlEntrega(feita) || (feita.fone ? "<h4>Celular do cliente</h4>" + htmlFone(feita.fone) : "")) + (feita.cascos ? '<p class="vd-casco"><b>Receber ' + esc(cascos(feita)) + "</b></p>" : "") + "<h4>Produtos</h4>" + itens + (feita.por ? '<p class="vd-sub">Lançada por ' + esc(feita.por) + (feita.criado_em ? " às " + esc(feita.criado_em.slice(11, 16)) : "") + ".</p>" : "") + (mao ? '<details class="vd-quem"><summary>Lançar à mão</summary>' + codigos + "</details>" : "")) + "</section></div>";
  }
  // v2027.01.01k: papel do pedido na impressora do caixa (sai sozinho ao guardar e quando o cliente pede)
  function noPapel(x) { return x.papel === "fila" || x.papel === "indo"; }
  function nomePapel() { return noPapel(feita) ? "Imprimindo" : feita.papel === "ok" ? "Imprimir de novo" : feita.papel === "erro" ? "Tentar imprimir" : "Imprimir pedido"; }
  function verPapel(id) {
    setTimeout(function () {
      if (vista !== "feita" || !feita || feita.id !== id || !noPapel(feita) || !$("#vd-corpo")) return;
      api("GET", "/api/vender/" + id).then(function (r) {
        if (vista !== "feita" || !feita || feita.id !== id) return;
        var era = feita.papel; feita.papel = r.venda.papel; feita.papel_det = r.venda.papel_det;
        if (feita.papel !== era && !noPapel(feita)) pinta();
        verPapel(id);
      }, function () { verPapel(id); });
    }, 1000);
  }
  function imprimir(id) {
    return api("POST", "/api/vender/" + id + "/imprimir", {}).then(function () { if (feita && feita.id === id) { feita.papel = "fila"; erro = ""; pinta(); verPapel(id); } });
  }
  function indo(x) { return x.envio === "fila" || x.envio === "montando" || baixando(x); }
  function andou() { return feita.envio === "registrada" || feita.envio === "baixada" ? 100 : /montando$/.test(feita.envio) ? Math.max(10, feita.envio_pct || 0) : 4; }
  function passo() { return /fila$/.test(feita.envio) ? "Chamando o computador do caixa" : /^Complete/.test(feita.envio_passo) ? "Agora, no Linx, complete os dados do cartão e finalize." : /^Escolha/.test(feita.envio_passo) ? "Agora, no Linx, escolha " + formas(feita) + " e finalize." : (feita.envio_passo || "Começando") + ". Não mexa no Linx agora."; }
  function htmlEnvio() {
    var falhou = feita.envio === "registrada" && (feita.baixou || feita.junto || semBaixa(feita)), e = falhou ? "erro" : feita.envio, n = andou();
    var t = sumiu() ? "Não achei no Linx" : falhou ? "Lançou no Linx, mas não deu baixa" : { fila: "Lançando no Linx", montando: "Lançando no Linx", bfila: "Dando baixa no Linx", bmontando: "Dando baixa no Linx", registrada: "Concluído", baixada: "Baixa feita", erro: /Veja na aba/.test(feita.envio_det || "") ? "Não sei se lançou no Linx" : "Não lançou no Linx" }[e];
    if (feita.junto && indo(feita)) t = (baixando(feita) ? "2 de 2: " : "1 de 2: ") + t;
    return '<div class="vd-env ' + (e === "baixada" ? "registrada" : e || "") + '"><div class="vd-env-t"><b role="status">' + t + "</b>" + (e === "erro" ? "" : '<b id="vd-pct">' + n + "%</b>") + "</div>" +
      (e === "erro" ? "" : '<div class="vd-barra" role="progressbar" aria-label="' + t + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + n + '"><i style="width:' + n + '%"></i></div>') +
      '<span id="vd-passo">' + esc(sumiu() ? "Procurei a venda " + feita.id + " na aba Delivery e ela não está lá. Parece que não lançou, ou alguém já deu baixa nela. Confira no Linx." : e === "erro" ? acento(feita.envio_det || "") : e === "baixada" ? "Venda finalizada no Linx, sem imprimir nada." + (noPapel(feita) ? "" : " Voltando para os pedidos.") : e === "registrada" ? "O pedido está na aba Delivery. Já pode mexer no computador." + (podeBaixar(feita) ? " Quando receber, toque em Recebi, dar baixa." : d.caixa && d.caixa.nome && !d.caixa.eu ? " Falta dar baixa." : " Falta dar baixa.") + (feita.envio_det ? " " + feita.envio_det : "") : passo()) + "</span></div>";
  }
  // enquanto procura o pedido dá para parar; depois que começou a cobrar no Linx (45%), não
  function podeParar() { return baixando(feita) && andou() < 45 && (podeJa() || feita.baixou || feita.junto); }
  function sumiu() { return sumida(feita); }
  // v2027.01.01zr: a baixa não achou o pedido no Linx / achou e não terminou. Recado para a hora da baixa não é erro
  function sumida(x) { return x.envio === "registrada" && /ja pode ter sido baixada|nao vi nenhum pedido nela/i.test(x.envio_det || ""); }
  function semBaixa(x) { return x.envio === "registrada" && !!x.envio_det && !/^Na baixa|some R|use .*trocou|aumento/.test(x.envio_det); }
  function segueFora(x) { if (window.pedidoSegue) window.pedidoSegue(x); }
  function andar() {
    var n = andou(), b = $(".vd-barra"), pr = $(".vd-parar");
    if (!b) return;
    if (pr && !podeParar()) pr.remove();
    b.setAttribute("aria-valuenow", n); b.firstChild.style.width = n + "%"; $("#vd-pct").textContent = n + "%"; $("#vd-passo").textContent = passo();
  }
  // v2027.01.01o: terminou a baixa, mostra "Baixa feita" por 2 segundos e volta para os pedidos (Tálisson, 01/01). Quem mandou imprimir nesse meio tempo fica
  function voltaSo(id) {
    relogio = setTimeout(function () {
      if (vista !== "feita" || !feita || feita.id !== id || !$("#vd-corpo") || noPapel(feita)) return;
      if (d) d.esperando = d.esperando.filter(function (y) { return y.id !== id; });
      vista = "inicio"; feita = null; certeza = 0; $("#modal").scrollTop = 0; carregar();
    }, 2000);
  }
  // acompanha o pedido até o programinha responder
  function seguir() {
    clearTimeout(relogio);
    if (vista === "feita" && feita && feita.envio === "baixada") return voltaSo(feita.id);
    if (vista !== "feita" || !feita || !indo(feita)) return;
    relogio = setTimeout(function () {
      if (vista !== "feita" || !feita || !$("#vd-corpo")) return;
      var id = feita.id;
      api("GET", "/api/vender/" + id).then(function (r) { if (vista !== "feita" || !feita || feita.id !== id) return; var mudou = r.venda.envio !== feita.envio, virou = baixando(r.venda) !== baixando(feita), bx = feita.baixou; feita = r.venda; feita.baixou = bx; if (virou || (mudou && !indo(feita))) pinta(); else andar(); seguir(); }, seguir);
    }, 500);
  }
  function enviar(id, junto) {
    return api("POST", "/api/vender/" + id + (junto ? "/enviar-e-baixar" : "/enviar"), {}).then(function (r) { segueFora(r.venda); feita = r.venda; vista = "feita"; v = null; erro = ""; pinta(); seguir(); });
  }
  function baixar(id) {
    return api("POST", "/api/vender/" + id + "/baixar", {}).then(function (r) { segueFora(r.venda); feita = r.venda; feita.baixou = true; vista = "feita"; v = null; erro = ""; pinta(); seguir(); });
  }
  function buscando() { $("#modal").classList.toggle("vd-buscando", vista === "montar" && !!v && v.passo === 1 && !!v.q.trim()); }
  // altura do teclado do celular, para dar para rolar até o último produto da pesquisa
  if (window.visualViewport) visualViewport.addEventListener("resize", function () { document.documentElement.style.setProperty("--tec", Math.max(0, Math.round(innerHeight - visualViewport.height)) + "px"); });
  function pinta(foco) {
    var c = $("#vd-corpo");
    if (!c) return;
    $("#modal").classList.toggle("vd-montando", !!d && vista === "montar" && !v.paga); // o Voltar de cima fecharia a venda; vale o de baixo, um passo por vez
    $("#modal").classList.toggle("vd-guardou", vista === "ok");
    $("#modal").classList.toggle("vd-lst", vista === "inicio" || vista === "feita" || vista === "fins");
    buscando();
    // o Voltar de cima só fecha na primeira tela; no pedido do cliente, no pagamento e nos finalizados ele volta para o Vender (o voltar.js usa a mesma marca no arrastar)
    var vt = $("#modal .pg-voltar"); if (vt) vt.toggleAttribute("data-vd-inicio", vista !== "inicio");
    $("#vd-t").textContent = vista === "fins" ? "Pedidos finalizados" : vista === "montar" ? (v.paga ? "Pagamento da venda " + v.paga.id : v.troca ? (v.cliente ? "Alterar pedido: " + v.cliente : "Alterar venda " + v.troca) : v.junto ? "Mais para a venda " + v.junto.id : v.vaga !== undefined ? (v.passo && v.cliente.trim()) || "Novo pedido" : NOME[v.tipo]) : vista === "feita" ? (feita.tipo === "ifood" ? "iFood " + feita.pedido : (feita.cliente ? feita.cliente + ", venda " : "Venda ") + feita.id) : "Vender";
    c.innerHTML = '<div id="vd-erro" class="px-msg ruim" role="alert"' + (erro ? "" : " hidden") + ">" + esc(erro) + "</div>" + (!d && vista !== "fins" ? (erro ? '<button class="btn" type="button" data-vd-denovo>Tentar de novo</button>' : '<p class="vd-sub">Carregando os produtos do Linx</p>') : vista === "montar" ? htmlMontar() : vista === "fins" ? htmlFins() : vista === "feita" ? htmlFeita() : vista === "ok" ? htmlOk() : htmlInicio());
    if (foco && $(foco)) $(foco).focus({ preventScroll: true });
    if (v && v.vaga !== undefined) salvaVagas();
  }
  function falha(t) { erro = t; pinta(); var e = $("#vd-erro"); if (e) e.scrollIntoView({ block: "nearest" }); }
  function poe(r) { d = r; window.relogioSaida.acerta(r.t); Object.assign(ENT, r.entregas || {}); porCod = {}; r.produtos.forEach(function (p) { p.f = F.ficha(p[0], p[1]); p.off = (r.fora || []).indexOf(p[0].replace(/\D/g, "").replace(/^0+/, "") || p[0]) >= 0; porCod[p[0]] = p; }); }
  // v2026.12.30q: abre na hora com a última lista do Linx guardada neste aparelho; a lista nova chega por trás. O servidor confere o preço de novo na hora da venda
  function guardada() {
    try { var g = JSON.parse(localStorage.getItem("vd-lista") || "null"), s = sessao(); if (g && s && g.u === s.u.id && g.produtos.length) { g.esperando = []; g.velho = true; poe(g); } } catch (e) { d = null; }
  }
  function buscar() {
    return api("GET", "/api/vender").then(function (r) {
      poe(r);
      var s = sessao();
      try { if (s) localStorage.setItem("vd-lista", JSON.stringify({ u: s.u.id, pc: r.pc, temPc: r.temPc, versaoPc: r.versaoPc, quando: r.quando, produtos: r.produtos })); } catch (e) { /* sem espaço: só não abre na hora */ }
      if (v) v.itens = v.itens.filter(function (i) { return porCod[i.cod]; });
    });
  }
  // o pedido guardado no celular aparece sozinho na tela do caixa: com a lista aberta, confere a cada 12 segundos
  function olhar() {
    if (!$("#vd-corpo")) return clearInterval(olho);
    if (vista !== "inicio" || !d || d.velho || certeza || sim || todos || erro || document.hidden || document.activeElement && document.activeElement.closest(".vd-promo")) return;
    if (++voltas % 4 && !d.esperando.some(indo)) return; // com pedido andando no Linx, olha a cada 3 segundos
    api("GET", "/api/vender/lista").then(function (r) {
      window.relogioSaida.acerta(r.t);
      if (vista !== "inicio" || !d || certeza || sim || todos || erro || JSON.stringify([d.pc, d.versaoPc, d.caixa, d.esperando, d.lote, d.entregas]) === JSON.stringify([r.pc, r.versaoPc, r.caixa, r.esperando, r.lote, r.entregas])) return;
      poeLista(r); pintaLista();
    }, function () {});
  }
  function poeLista(r) {
    window.relogioSaida.acerta(r.t);
    d.pc = r.pc; d.versaoPc = r.versaoPc; d.caixa = r.caixa; d.esperando = r.esperando; d.entregas = r.entregas; Object.assign(ENT, r.entregas || {}); d.lote = r.lote;
  }
  function pintaLista() { var m = $("#modal"), y = m && m.scrollTop; pinta(); if (m) m.scrollTop = y; }
  function carregar() {
    erro = ""; pinta();
    return buscar().then(function () {
      // quem já está montando a venda não perde o que está digitando: só redesenha se algum preço da venda mudou
      if (vista === "inicio") pinta();
      else if (vista === "montar" && $("#vd-total") && $("#vd-total").textContent !== brl(total())) pinta("#vd-q");
    }, function (e) { if (vista === "inicio" || !d) falha(frase(e)); });
  }
  // produto novo entra com o preço sugerido, a não ser que a pessoa tenha marcado o da loja; o que já está na venda mantém o preço
  function acrescenta(cod, loja) {
    var i = { cod: cod, q: 1 }, s = porCod[cod][3] && !loja ? sugestao(i) : 0;
    if (s) i.aj = s - cent(porCod[cod][3]);
    v.itens.push(i);
  }
  function por(cod, loja) {
    var i = v.itens.find(function (x) { return x.cod === cod; });
    if (i) i.q = Math.min(999, i.q + 1);
    else acrescenta(cod, loja);
    v.q = ""; v.escolha = {}; erro = ""; v.novo = cod; cesta = true;
    pinta("#vd-q");
    v.novo = "";
    var m = $("#modal"); if (m) m.scrollTop = 0;
  }
  function erroProdutos() {
    if (v.paga) return "";
    if (v.tipo === "ifood" && !v.pedido.replace(/\D/g, "")) return "Digite o número do pedido do iFood.";
    if (!v.itens.length) return "Coloque pelo menos um produto.";
    var sem = v.itens.find(function (i) { return !porCod[i.cod][3]; });
    if (sem) return porCod[sem.cod][1] + " está sem preço no Linx. Tire da venda ou leia os preços de novo.";
    var ruim = v.itens.find(function (i) { return i.ruim; });
    return ruim ? "Confira o preço de " + porCod[ruim.cod][1] + ". Só pode mudar até 70 centavos." : "";
  }
  function erroPagamento() {
    if (!v.duas && !v.forma) return "Escolha a forma de pagamento.";
    if (v.duas && !v.duas[0]) return "Escolha a forma do pagamento 1.";
    if (v.duas && !partes()) return "Digite quanto o cliente vai pagar em " + v.duas[0] + ". Tem que ser menos que o total.";
    if (v.duas && !v.duas[1]) return "Escolha a forma do pagamento 2.";
    var deu = emDinheiro() ? deuC() : 0;
    if (deu < 0) return "Confira quanto o cliente deu.";
    return deu && deu < emDinheiro() ? (v.duas ? "O cliente deu menos que a parte em dinheiro." : "O cliente deu menos que o total.") : "";
  }
  // vai para o passo pedido; se faltar algo antes dele, para no passo que falta e diz o quê
  function irPara(n) {
    var e = n && v.vaga !== undefined && !v.cliente.trim() ? "Digite o nome do cliente." : "", sem = !!e, era = v.passo;
    larga = false;
    if (sem) v.passo = 0; else if (n > 1 && (e = erroProdutos())) v.passo = 1; else if (n > 2 && (e = erroPagamento())) v.passo = 2; else v.passo = n;
    v.q = "";
    if (e) return falha(e);
    erro = ""; pinta(!n ? "#vd-cli" : !era && n === 1 ? "#vd-q" : ".vd-passos [aria-current]");
    var m = $("#modal"); if (m) m.scrollTop = 0;
  }
  function confirmar() {
    if (ocupado) return;
    var e = erroProdutos();
    if (e) { v.passo = 1; return falha(e); }
    e = erroPagamento();
    if (e) { v.passo = 2; return falha(e); }
    var p = partes(), deu = emDinheiro() ? deuC() : 0;
    ocupado = true;
    var pagando = !!v.paga, va = v.vaga, chave = v.chave;
    resumo = pagando ? "" : htmlResumo(true);
    document.querySelectorAll("[data-vd-ok]").forEach(function (b) { b.disabled = true; });
    var pg = { forma: v.duas ? "" : v.forma, pagos: v.duas ? v.duas.map(function (f, i) { return [f, p[i]]; }).sort(function (a, b) { return FORMAS[v.tipo].indexOf(a[0]) - FORMAS[v.tipo].indexOf(b[0]); }) : null, recebido: deu };
    (v.paga ? api("POST", "/api/vender/" + v.paga.id + "/pagamento", pg) : api("POST", "/api/vender", { chave: v.chave, troca: v.troca || 0, tipo: v.tipo, pedido: v.pedido, cliente: v.cliente.trim(), forma: pg.forma, pagos: pg.pagos, centavos: total(), recebido: deu, itens: v.itens.map(function (i) { return [i.cod, i.q, i.aj || 0]; }) }))
      .then(function (r) { if (!pagando) return guardou(r.venda, va, chave); feita = r.venda; v = null; vista = "feita"; erro = ""; pinta(); },
        function (e) { var t = frase(e); if (e.status === 409) return buscar().catch(function () {}).then(function () { falha(t); }); falha(t); })
      .then(function () { ocupado = false; });
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b || b.disabled) return;
    var x = b.dataset;
    if (x.vdRap) return rapido(Number(x.vdRap), b);
    if (x.vdPagou) return pagouTudo(Number(x.vdPagou), b);
    if (x.vdRcf) { rc.forma = x.vdRcf; erro = ""; return pinta('[data-vd-rcf="' + x.vdRcf + '"]'); }
    if (x.vdRcp) { rc.txt = num(Number(x.vdRcp)); $("#vd-rc-v").value = rc.txt; return atualizaRc(); }
    if (x.vdRcdeu) { rc.deu = x.vdRcdeu; $("#vd-rc-d").value = rc.deu; return atualizaRc(); }
    if (x.vdRcok !== undefined) { var cc = rcConta(); return cc.ruim ? undefined : recebe({ forma: rc.forma, valor: cc.valor, deu: cc.deu }, b); }
    if (x.vdRctira) { var ti = Number(x.vdRctira); if (tirar !== ti) { tirar = ti; return pinta('[data-vd-rctira="' + ti + '"]'); } return recebe({ tira: ti }, b); }
    if ((x.vdEnviar || x.vdBaixar) && vista === "feita" && feita && pagou(feita) && !pago(feita) && faltaOk !== feita.id) { faltaOk = feita.id; return falha("Falta receber " + brl(feita.centavos - pagou(feita)) + ". Se quiser lançar assim mesmo, toque de novo."); }
    if (x.vdNsim !== undefined) { sim = 0; return pinta(); }
    sim = 0; nega = 0;
    if (x.vdTodos !== undefined) {
      if (!(d.pc && d.versaoPc >= PC_TODOS && d.caixa && d.caixa.eu)) { nega = -1; voltas = 3; pinta("[data-vd-todos]"); return olhar(); }
      // quem só pagou uma parte já vem desmarcado
      todos = {}; paraTodos().forEach(function (y) { if (pagou(y) && !pago(y)) todos[y.id] = true; });
      erro = ""; return pinta("[data-vd-tnao]");
    }
    if (x.vdTnao !== undefined) { todos = null; return pinta("[data-vd-todos]"); }
    if (x.vdTvai !== undefined) return vaiTodos(b);
    if (x.vdTviu !== undefined) { try { localStorage.setItem("vd-lote", d.lote.id); } catch (e) { /* só não lembra */ } d.lote = null; return pinta(); }
    if (x.vdTparar !== undefined) { b.disabled = true; return api("POST", "/api/vender/todos/parar", {}).then(carregar, function (e) { falha(frase(e)); }); }
    todos = null;
    if (x.vdDenovo !== undefined) carregar();
    else if (x.vdTipo) { v = nova(x.vdTipo); vista = "montar"; erro = ""; pinta(x.vdTipo === "ifood" ? "#vd-ped" : "#vd-q"); }
    else if (x.vdFins !== undefined) abreFins();
    else if (x.vdDia) { fim.dia = x.vdDia; erro = ""; pintaFins(); }
    else if (x.vdAntes !== undefined) { b.disabled = true; buscaFins(fim.antes); }
    else if (x.vdVaga) abreVaga(Number(x.vdVaga));
    else if (x.vdLarga !== undefined) {
      if (!larga) { larga = true; pinta("[data-vd-larga]"); return; }
      var lg = v.vaga; v = null; larga = false; vagas[lg] = null; salvaVagas(); vista = "inicio"; carregar();
    }
    else if (x.vdInicio !== undefined) { if (v && v.vaga !== undefined) { v.q = ""; salvaVagas(); } vista = "inicio"; v = null; feita = null; certeza = 0; carregar(); }
    else if (x.vdRelsim) {
      b.disabled = true;
      api("POST", "/api/vender/" + x.vdRelsim + "/lancar-de-novo", { junto: !!podeDois(feita) }).then(function (r) { relanca = 0; erro = ""; segueFora(r.venda); feita = r.venda; pinta(); seguir(); }, function (e) { b.disabled = false; falha(frase(e)); });
    }
    else if (x.vdRelanca) {
      relanca = Number(x.vdRelanca); erro = "";
      if (vista !== "feita") { feita = d.esperando.find(function (y) { return y.id === relanca; }); vista = "feita"; certeza = 0; $("#modal").scrollTop = 0; }
      pinta(relanca ? "[data-vd-relsim]" : "[data-vd-relanca]");
    }
    else if (x.vdVer) { relanca = 0; rc = null; tirar = -1; faltaOk = 0; sim = 0; if (window.pedidoVisto) window.pedidoVisto(Number(x.vdVer)); feita = d.esperando.find(function (y) { return y.id === Number(x.vdVer); }); vista = "feita"; erro = ""; certeza = 0; pinta(); $("#modal").scrollTop = 0; seguir(); verPapel(feita.id); }
    else if (x.vdAtz !== undefined) atualizaLista();
    else if (x.vdPapel) { b.disabled = true; imprimir(Number(x.vdPapel)).catch(function (e) { falha(frase(e)); }); }
    else if (x.vdBaixar) { b.disabled = true; baixar(x.vdBaixar).catch(function (e) { falha(frase(e)); }); }
    else if (x.vdEnviar) { b.disabled = true; enviar(x.vdEnviar, !!x.junto).catch(function (e) { falha(frase(e)); }); }
    else if (x.vdPc !== undefined) {
      if (d.temPc && !b.dataset.certeza) { b.dataset.certeza = "1"; b.textContent = "Sim, gerar outro. O código antigo para de valer"; return; }
      b.disabled = true;
      api("POST", "/api/vender/ligar-pc", {}).then(function (r) { codigo = r.codigo; d.temPc = true; pinta(); }, function (e) { falha(frase(e)); });
    } else if (x.vdCs !== undefined) {
      var cs = b.parentNode, ct = cs.querySelector(".vd-teste");
      b.disabled = true;
      api("POST", "/api/vender/cliente-senha", { fone: cs.querySelector(".vd-cs").value }).then(function (r) { ct.innerHTML = "Código de " + esc(r.nome) + ':<br><b class="vd-cod">' + r.codigo + "</b><br>Vale por 1 hora, uma vez só."; }, function (e) { ct.textContent = frase(e); }).then(function () { ct.hidden = false; b.disabled = false; });
    } else if (x.vdPrq !== undefined) {
      PR.certeza = PR.t.trim().length > 2 && PR.x.trim().length > 2; PR.msg = PR.certeza ? "" : "Escreva o título e a mensagem."; pintaPromo();
    } else if (x.vdPrn !== undefined) {
      PR.certeza = false; pintaPromo();
    } else if (x.vdPrs !== undefined) {
      PR.certeza = false; PR.indo = true; PR.msg = ""; PR.chave = PR.chave || Array.from(crypto.getRandomValues(new Uint8Array(16)), function (y) { return y.toString(16).padStart(2, "0"); }).join(""); pintaPromo(); mandaPromo(0);
    } else if (x.vdEnt !== undefined) {
      b.disabled = true;
      api("POST", "/api/vender/entrega", { ligada: !d.entrega }).then(function (r) { d.entrega = r.ligada; ajustes = true; pinta(); }, function (e) { ajustes = true; falha(frase(e)); });
    } else if (x.vdQr !== undefined) {
      b.disabled = true;
      api("POST", "/api/vender/qr", { ligado: d.qr === false }).then(function (r) { d.qr = r.qr; pinta(); }, function (e) { falha(frase(e)); });
    } else if (x.vdRel !== undefined) api("GET", "/api/vender/relatorio").then(function (r) {
      if (!r.relatorio) return falha("O programinha ainda não mandou relatório.");
      navigator.clipboard.writeText("Venda " + r.relatorio.id + ", " + r.relatorio.em + "\n" + r.relatorio.texto + (r.baixa && (r.baixa.em !== r.relatorio.em || r.baixa.id !== r.relatorio.id) ? "\n\nÚltima baixa: venda " + r.baixa.id + ", " + r.baixa.em + "\n" + r.baixa.texto : "") + (r.sumiu ? "\n\nNão achei no Linx: venda " + r.sumiu.id + ", " + r.sumiu.em + "\nLançamento:\n" + r.sumiu.lanca + "\nBaixa:\n" + r.sumiu.baixa : "")).then(function () { b.textContent = "Copiado. Cole na conversa com o Claude"; });
    }).catch(function (e) { falha(frase(e)); });
    else if (x.vdCopia) navigator.clipboard.writeText(x.vdCopia).then(function () { b.classList.add("ok"); b.textContent = "Copiado"; setTimeout(function () { b.textContent = x.vdCopia; }, 1200); }, function () {});
    else if (x.vdTira) tira(v.itens.find(function (y) { return y.cod === x.vdTira; }));
    else if (x.vdLimpa !== undefined) { v.q = ""; v.escolha = {}; pinta(); }
    else if (x.vdAdd) por(x.vdAdd, v.escolha[x.vdAdd]);
    else if (x.vdQm) {
      var qi = v.itens.find(function (y) { return y.cod === x.cod; });
      if (!qi) acrescenta(x.cod, v.escolha[x.cod]);
      else if (qi.q + Number(x.vdQm) < 1) v.itens = v.itens.filter(function (y) { return y !== qi; });
      else qi.q = Math.min(999, qi.q + Number(x.vdQm));
      if (erro) { erro = ""; $("#vd-erro").hidden = true; }
      refaz(x.cod, '[data-vd-qm="' + x.vdQm + '"]');
    } else if (x.vdTp !== undefined) {
      tipo = x.vdTp;
      var tl = $(".vd-tps").scrollLeft; $("#vd-grade").innerHTML = htmlGrade(); $(".vd-tps").scrollLeft = tl;
      $('[data-vd-tp="' + tipo + '"]').focus({ preventScroll: true });
      var vt = $(".vd-vit").getBoundingClientRect().top; if (vt < 0) $("#modal").scrollTop += vt;
    }
    else if (x.vdEsc && b.closest(".vd-gr")) { v.escolha[x.cod] = x.vdEsc === "0"; refaz(x.cod, '[data-vd-esc="' + x.vdEsc + '"]'); }
    else if (x.vdEsc) { v.escolha[x.cod] = x.vdEsc === "0"; $("#vd-ach").innerHTML = htmlAchados(); var ec = $('[data-vd-esc="' + x.vdEsc + '"][data-cod="' + x.cod + '"]'); if (ec) ec.focus({ preventScroll: true }); }
    else if (x.vdMais) {
      var i = v.itens.find(function (y) { return y.cod === x.cod; });
      if (i.q + Number(x.vdMais) < 1) return tira(i);
      i.q = Math.min(999, i.q + Number(x.vdMais));
      erro = ""; pinta('[data-vd-mais="' + x.vdMais + '"][data-cod="' + x.cod + '"]');
    } else if (x.vdMp) { var m = v.itens.find(function (y) { return y.cod === x.vdMp; }); if (m.abre && m.ruim) { m.ruim = false; m.aj = 0; } m.abre = !m.abre; erro = ""; cesta = true; pinta(m.abre ? '[data-vd-preco="' + x.vdMp + '"]' : '[data-vd-mp="' + x.vdMp + '"]'); }
    else if (x.vdCent) {
      var u = v.itens.find(function (y) { return y.cod === x.cod; }), fx = faixa(u);
      u.aj = Math.min(fx[1], Math.max(fx[0], preco(u) + Number(x.vdCent))) - cent(porCod[u.cod][3]); u.ruim = false;
      erro = ""; pinta('[data-vd-cent="' + x.vdCent + '"][data-cod="' + x.cod + '"]');
    } else if (x.vdDuas !== undefined) {
      if ((x.vdDuas === "1") !== !!v.duas) {
        if (v.duas) { v.forma = v.duas[0]; v.duas = null; } else v.duas = [v.forma, ""];
        v.base = { i: 0, txt: "" }; v.deu = "";
      }
      erro = ""; pinta('[data-vd-duas="' + x.vdDuas + '"]');
    } else if (x.vdMetade !== undefined) { v.base.txt = num(Math.floor(total() / 2)); v.deu = ""; erro = ""; pinta("[data-vd-metade]");
    } else if (x.vdForma) {
      var pn = Number(x.n);
      if (!v.duas) v.forma = x.vdForma;
      else { v.duas[pn] = x.vdForma; if (v.duas[1 - pn] === x.vdForma) v.duas[1 - pn] = ""; if (v.duas.indexOf("Dinheiro") < 0) v.deu = ""; }
      erro = ""; pinta('[data-vd-forma="' + x.vdForma + '"][data-n="' + pn + '"]'); }
    else if (x.vdPasso) irPara(Number(x.vdPasso));
    else if (x.vdUsa) { var us = v.itens.find(function (y) { return y.cod === x.cod; }); us.aj = x.vdUsa === "1" ? sugestao(us) - cent(porCod[us.cod][3]) : 0; us.ruim = false; us.abre = false; erro = ""; pinta('[data-vd-mp="' + x.cod + '"]'); }
    else if (x.vdDeu) { v.deu = x.vdDeu; erro = ""; pinta('[data-vd-deu="' + x.vdDeu + '"]'); }
    else if (x.vdOk !== undefined) confirmar();
    else if (x.vdFalta !== undefined) { falta = x.vdFalta === "0" ? null : { id: feita.id, tem: {}, chave: Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)), function (n) { return n.toString(16).padStart(2, "0"); }).join("") }; erro = ""; pinta(); var cf = $(".vd-falta"); if (cf) cf.scrollIntoView({ block: "center" }); }
    else if (x.vdTem) { var it = feita.itens.find(function (i) { return i[0] === x.vdTem; }), at = falta.tem[x.vdTem] === undefined ? it[2] : falta.tem[x.vdTem]; falta.tem[x.vdTem] = Math.max(0, Math.min(it[2], at + Number(x.n))); pinta('[data-vd-tem="' + x.vdTem + '"][data-n="' + x.n + '"]'); }
    else if (x.vdMandafalta !== undefined) {
      b.disabled = true;
      api("POST", "/api/vender/" + feita.id + "/faltou", { chave: falta.chave, tem: falta.tem }).then(function (r) {
        if (ENT[feita.id]) ENT[r.venda.id] = ENT[feita.id];
        falta = null; erro = ""; feita = r.venda; avisado = { id: feita.id, foi: r.avisa }; pinta(); verPapel(feita.id); buscar().catch(function () {});
      }, function (e) { b.disabled = false; falha(frase(e)); });
    }
    else if (x.vdAlt || x.vdPg) { var n = Number(x.vdAlt || x.vdPg), alvo = feita && feita.id === n ? feita : d.esperando.find(function (y) { return y.id === n; }); if (alvo) (x.vdPg ? trocaPg : reabre)(alvo); }
    else if (x.vdMaisDe) { mais = Number(x.vdMaisDe); certeza = 0; pinta(); }
    else if (x.vdCerteza) { certeza = Number(x.vdCerteza); pinta(); }
    else if (x.vdParar) {
      b.disabled = true; var ja = x.vdParar === "ja";
      api("POST", "/api/vender/" + feita.id + "/parar-baixa", { ja: ja }).then(function (r) {
        clearTimeout(relogio); erro = "";
        if (ja) { vista = "inicio"; feita = null; return carregar(); }
        feita = r.venda; pinta();
      }).catch(function (e) { b.disabled = false; falha(frase(e)); });
    }
    else if (x.vdTeste) {
      if (!x.sim) { x.sim = "1"; b.classList.add("r"); b.textContent = "Apagar o pedido " + x.vdTeste + "? Sai do motoqueiro e do cliente. Se já entrou no Linx, cancele lá também. Toque de novo para apagar"; return; }
      b.disabled = true;
      api("POST", "/api/vender/" + x.vdTeste + "/teste", {}).then(function () { if (vista === "fins") return abreFins(); certeza = 0; vista = "inicio"; feita = null; return carregar(); }).catch(function (e) { b.disabled = false; falha(frase(e)); });
    }
    else if (x.vdFim) {
      b.disabled = true;
      api("POST", "/api/vender/" + x.id + "/" + x.vdFim, {}).then(function () { certeza = 0; vista = "inicio"; feita = null; return carregar(); }, function (e) { var t = frase(e); buscar().catch(function () {}).then(function () { falha(t); }); });
    } else if (x.vdLer !== undefined) {
      b.disabled = true;
      api("POST", "/api/estoque-valor/atualizar", {}).then(function () { leitura = "Lendo o Linx. Toque aqui em 3 minutos"; return carregar(); }, function (e) { falha(frase(e)); });
    }
  }
  // celular: arrastar o produto para a esquerda mostra Apagar; para a direita (ou tocar em outro lugar) esconde
  function arrastar(div) {
    var L = 88, a = null;
    function poe(li, x, solto) { li.classList.toggle("arr", x < 0 || !solto); li.classList.toggle("solto", !!solto); li.style.setProperty("--x", x + "px"); }
    function fecha(menos) { div.querySelectorAll(".vd-its li.arr").forEach(function (li) { if (li !== menos) poe(li, 0, true); }); }
    div.addEventListener("touchstart", function (e) {
      var t = e.touches[0], li = e.target.closest(".vd-its > li");
      a = null;
      if (!e.target.closest(".vd-apaga")) fecha(li);
      if (!li || e.touches.length !== 1 || e.target.closest(".vd-apaga, .vd-pr")) return;
      a = { li: li, x: t.clientX, y: t.clientY, de: li.classList.contains("arr") ? -L : 0, vai: false, dx: 0 };
    }, { passive: true });
    div.addEventListener("touchmove", function (e) {
      if (!a) return;
      var t = e.touches[0], dx = t.clientX - a.x, dy = t.clientY - a.y;
      if (!a.vai) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dy) > Math.abs(dx) || (dx > 0 && !a.de)) { a = null; return; }
        a.vai = true;
      }
      if (e.cancelable) e.preventDefault();
      a.dx = Math.max(-L - 24, Math.min(0, a.de + dx));
      poe(a.li, a.dx, false);
    }, { passive: false });
    function solta() { if (a && a.vai) poe(a.li, a.dx < -L / 2 ? -L : 0, true); a = null; }
    div.addEventListener("touchend", solta, { passive: true });
    div.addEventListener("touchcancel", solta, { passive: true });
  }
  function lerPessoas() { api("GET", "/api/vender/quem").then(function (r) { pessoas = r.pessoas; if (d && vista === "inicio" && !erro) pinta(); }, function () {}); }
  // mostra o botão da tela inicial só para quem pode vender; confere de novo quando troca a pessoa
  function posso() {
    var s = sessao(), t = s ? s.t : "";
    if (t === sessaoVista) return;
    sessaoVista = t;
    document.body.classList.remove("vd-pode");
    if (t) api("GET", "/api/vender/posso").then(function (r) { if (sessaoVista === t) document.body.classList.toggle("vd-pode", r.pode); }, function () { if (sessaoVista === t) setTimeout(function () { if (sessaoVista === t) sessaoVista = ""; }, 30000); });
  }
  setInterval(posso, 2000);
  posso();
  function abrir() {
    var s = sessao(), velho = $("#modal"), div = document.createElement("div");
    if (!s) return;
    if (velho) velho.remove();
    d = null; guardada(); v = null; feita = null; vista = "inicio"; erro = ""; leitura = ""; certeza = 0; sim = 0; nega = 0; todos = null; voltas = 0; ocupado = false; codigo = ""; ajustes = false; larga = false; tipo = ""; cesta = false; leVagas();
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = '<div class="modal-box vd-box" role="dialog" aria-modal="true" aria-labelledby="vd-t"><h3 id="vd-t">Vender</h3><div id="vd-corpo" class="vd"></div></div>';
    div.addEventListener("click", clique);
    div.addEventListener("click", function (ev) { if (vista !== "inicio" && ev.target.closest(".pg-voltar")) { ev.stopPropagation(); clique(ev); } }, true);
    div.addEventListener("toggle", function (ev) { if (!ev.target.isConnected) return; if (ev.target.dataset.vdAj !== undefined) ajustes = ev.target.open; else if (ev.target.dataset.vdLista !== undefined) lista = ev.target.open; else if (ev.target.dataset.vdCesta !== undefined) cesta = ev.target.open; }, true);
    div.addEventListener("input", function (ev) {
      var t = ev.target;
      if (erro) { erro = ""; $("#vd-erro").hidden = true; }
      if (t.id === "vd-rc-v" || t.id === "vd-rc-d") { rc[t.id === "vd-rc-v" ? "txt" : "deu"] = t.value; return atualizaRc(); }
      if (t.id === "vd-cli") v.cliente = t.value;
      else if (t.id === "vd-ped") v.pedido = t.value;
      else if (t.id === "vd-parte") { v.base = { i: 0, txt: t.value }; atualiza(); }
      else if (t.id === "vd-deu") { v.deu = t.value; $("#vd-troco").innerHTML = htmlTroco(); div.querySelectorAll("[data-vd-deu]").forEach(function (b) { b.setAttribute("aria-pressed", String(deuC() === b.dataset.vdDeu * 100)); }); }
      else if (t.id === "vd-q") { v.q = t.value; buscando(); $("#vd-ach").innerHTML = htmlAchados(); }
      else if (t.dataset.vdPreco) {
        var i = v.itens.find(function (y) { return y.cod === t.dataset.vdPreco; }), c = valorC(t.value), f = faixa(i);
        i.txt = t.value; i.ruim = !(c >= f[0] && c <= f[1]); i.aj = i.ruim ? 0 : c - cent(porCod[i.cod][3]);
        div.querySelector('[data-vd-av="' + i.cod + '"]').innerHTML = htmlAviso(i); div.querySelector('[data-vd-mp="' + i.cod + '"]').firstChild.textContent = brl(preco(i));
        atualiza();
      }
      else if (t.dataset.vdQtd) { var n = parseInt(t.value, 10); if (n > 0) { v.itens.find(function (y) { return y.cod === t.dataset.vdQtd; }).q = n; atualiza(); var o = document.querySelector(".vd-gr li[data-c=\"" + CSS.escape(t.dataset.vdQtd) + "\"] output"); if (o) o.textContent = n; } }
      if (v && v.vaga !== undefined) salvaVagas();
    });
    div.addEventListener("focusout", function (ev) { var c = ev.target.dataset && ev.target.dataset.vdQtd, i = c && v && v.itens.find(function (y) { return y.cod === c; }); if (!i) return; if (/^\s*0+\s*$/.test(ev.target.value)) setTimeout(function () { if (v && v.itens.indexOf(i) >= 0) tira(i); }, 0); else ev.target.value = i.q; });
    arrastar(div);
    // leitor de código de barras digita o número e manda Enter
    div.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && ev.target.id === "vd-cli") { ev.preventDefault(); return irPara(1); }
      if (ev.key !== "Enter" || ev.target.id !== "vd-q") return;
      ev.preventDefault();
      var t = v.q.trim(), l = achar(t);
      if (porCod[t]) por(t, v.escolha[t]); else if (l.length === 1 && l[0][3]) por(l[0][0], v.escolha[l[0][0]]);
    });
    div.addEventListener("change", function (ev) {
      var tq = ev.target.dataset.vdTq;
      if (tq && todos) {
        todos[tq] = !ev.target.checked;
        var l = $(".vd-td .l"), rola = l ? l.scrollTop : 0, m = $("#modal"), y = m.scrollTop;
        pinta('[data-vd-tq="' + tq + '"]'); l = $(".vd-td .l"); if (l) l.scrollTop = rola; m.scrollTop = y; return;
      }
      if (ev.target.dataset.vdImp !== undefined) {
        var imp = ev.target.value, ent = ev.target.dataset.vdImp === "ent";
        return api("POST", "/api/vender/impressora", { impressora: imp, entrega: ent }).then(function () { if (ent) d.papel.ent = imp; else { d.papel.usa = imp; ajustes = true; pinta(); } }, function (e) { ajustes = true; falha(frase(e)); });
      }
      var id = Number(ev.target.dataset.vdPode);
      if (!id) return;
      pessoas.aberta = true;
      pessoas.forEach(function (f) { if (f.id === id) f.pode = ev.target.checked; });
      api("POST", "/api/vender/quem", { ids: pessoas.filter(function (f) { return f.pode; }).map(function (f) { return f.id; }) }).catch(function (e) { pessoas = null; falha(frase(e)); lerPessoas(); });
    });
    document.body.appendChild(div);
    clearInterval(olho); olho = setInterval(olhar, 3000);
    var pronto = carregar();
    pessoas = null;
    if (s.u.admin) lerPessoas();
    return pronto;
  }
  // v2026.12.31d: clique no aviso de pedido novo. false = tem uma venda aberta que se perderia
  window.venderNovo = function () { voltas = 3; olhar(); }; // chegou pedido: a lista aberta se atualiza na hora
  window.venderAbrePedido = function (id) {
    if ($("#vd-corpo") && vista === "montar" && v && v.vaga === undefined && (v.itens.length || v.paga || v.troca || v.junto)) return false;
    if ($("#vd-corpo") && v && v.vaga !== undefined) salvaVagas();
    var p = abrir();
    if (p) p.then(function () {
      var x = d && vista === "inicio" && d.esperando.find(function (y) { return y.id === id; });
      if (x) { feita = x; vista = "feita"; pinta(); $("#modal").scrollTop = 0; seguir(); verPapel(x.id); }
    });
    return !!p;
  };
  document.addEventListener("click", function (ev) { if (ev.target.closest && ev.target.closest("[data-vender]")) abrir(); });
  // v2026.12.31z: ícone de atualizar. Com uma venda na tela, busca só ela; montando, o que foi digitado fica
  (window.pgAtualiza = window.pgAtualiza || {})["#vd-corpo"] = function () {
    if (vista === "fins") return abreFins();
    if (vista !== "feita" || !feita) return carregar();
    var id = feita.id;
    return api("GET", "/api/vender/" + id).then(function (r) {
      if (vista !== "feita" || !feita || feita.id !== id) return;
      var bx = feita.baixou; feita = r.venda; feita.baixou = bx; pinta(); seguir();
    }, function (e) { falha(frase(e)); });
  };
})();

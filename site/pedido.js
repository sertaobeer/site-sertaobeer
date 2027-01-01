/* Pedido do cliente pelo QR Code da loja (v2026.12.31b). Página pública, sem login: só mostra nome e preço e só GUARDA o pedido (POST /api/pedido).
   Quem lança no Linx e dá baixa é o caixa, na tela Vender. */
(function () {
  "use strict";
  var FORMAS = ["Dinheiro", "Débito", "Crédito", "Pix"], MAX = 99;
  var F = window.PRODUTO_FOTO, M = window.MARCAS;
  // v2027.01.01w: aqui "Destilados" vira Whisky, Vodka, Gin, Cachaça e o resto, como o cliente procura (no Vender continua junto)
  var DESTILADOS = [["whisky", "Whisky", /whisk|jack daniel|johnnie|chivas|ballantine|jim beam|old parr|buchanan/], ["vodka", "Vodka", /vodka|absolut|smirnoff|orloff|kriskof/], ["gin", "Gin", /\bgin\b|tanqueray|gordon|beefeater|bombay/], ["cachaca", "Cachaça", /cachaca|caninha|aguardente|ypioca|\bpitu\b/], ["licores", "Licores e outros", /./]];
  var TIPOS = F.TIPOS.reduce(function (l, t) { return l.concat(t[0] === "destilados" ? DESTILADOS : [t]); }, []);
  var DES = { mais: "M12 5v14M5 12h14", menos: "M5 12h14", volta: "M19 12H5M12 19l-7-7 7-7", cesta: "M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0", guarda: "M5 13l4 4L19 7", lapis: "M4 20l4.5-1L20 7.5 16.5 4 5 15.5 4 20z" };
  var produtos = [], porCod = {}, tipo = "", marca = "", busca = "", vista = "lista", erro = "", mandando = false, aviso = "", abrindo = false, rascunho = novo(), feito = null;
  var tela = document.getElementById("tela"), barra = document.getElementById("barra");

  function novo() { var a = new Uint8Array(16); crypto.getRandomValues(a); return { itens: {}, nome: "", forma: "", chave: Array.from(a, function (x) { return x.toString(16).padStart(2, "0"); }).join("") }; }
  function le(k, vale) { try { var g = JSON.parse(localStorage.getItem(k) || "null"); return g && Date.now() - g.em < vale ? g : null; } catch (e) { return null; } }
  function poe(k, o) { try { if (o) { o.em = Date.now(); localStorage.setItem(k, JSON.stringify(o)); } else localStorage.removeItem(k); } catch (e) { /* navegador sem memória: vale enquanto a página está aberta */ } }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function limpo(s) { return String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function svg(d) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + DES[d] + '"/></svg>'; }
  function quadro(d, nome, attr, cor) { return '<button class="quadro ' + (cor || "") + '" type="button" ' + attr + ">" + svg(d) + "<span>" + nome + "</span></button>"; }
  function noPedido() { return Object.keys(rascunho.itens).filter(function (c) { return porCod[c]; }).map(function (c) { return [porCod[c], rascunho.itens[c]]; }); }
  function total() { return noPedido().reduce(function (s, x) { return s + x[0].preco * x[1]; }, 0); }
  function unidades() { return noPedido().reduce(function (s, x) { return s + x[1]; }, 0); }
  function un(n) { return n + (n === 1 ? " item" : " itens"); }

  // uma forma só, à vista: o cliente entendia "Dividir em duas" como parcelar (Tálisson, 01/01/2027)
  function htmlPagar() {
    return '<h2>Como vai pagar no caixa?</h2><div class="formas" role="group" aria-label="Forma de pagamento">' + FORMAS.map(function (f) { return '<button type="button" data-forma="' + f + '" aria-pressed="' + (rascunho.forma === f) + '">' + f + "</button>"; }).join("") + "</div>";
  }
  function arruma(l) {
    porCod = {}; marca = "";
    produtos = l.map(function (x) {
      var f = F.ficha(x[0], x[1]);
      var t = f.tipo === "destilados" ? DESTILADOS.find(function (d) { return d[2].test(f.acha); })[0] : f.tipo;
      // a marca sai do nome; cigarro fica sem (propaganda de cigarro é proibida)
      var m = t === "tabacaria" ? "" : M.de(f.nome) || M.de(x[1]);
      return (porCod[x[0]] = { cod: x[0], nome: f.nome, preco: x[2], tipo: t, foto: f.foto, acha: f.acha + " " + limpo(m), marca: m });
    }).sort(function (a, b) { return b.foto - a.foto || a.nome.localeCompare(b.nome, "pt-BR"); });
  }
  function htmlQtd(p) {
    var q = rascunho.itens[p.cod] || 0, c = ' data-cod="' + esc(p.cod) + '"';
    return (q ? '<button type="button" data-mais="-1"' + c + ' aria-label="Um a menos de ' + esc(p.nome) + '">' + svg("menos") + "</button><output>" + q + "</output>" : "") + '<button type="button" data-mais="1"' + c + (q ? ' class="tem"' : ' class="poe"') + (q >= MAX ? " disabled" : "") + ' aria-label="' + (q ? "Mais um de " : "Adicionar ") + esc(p.nome) + '">' + (q || vista === "pedido" ? svg("mais") : "Adicionar") + "</button>";
  }
  // cartão da lista: foto, nome, preço e Adicionar
  function htmlCartao(p) {
    return "<li>" + F.html(p.cod, p) + '<span class="nome">' + esc(p.nome) + "</span><b>" + brl(p.preco) + '</b><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></li>";
  }
  function htmlLinha(p) {
    return "<li>" + F.html(p.cod, p) + '<span class="nome">' + esc(p.nome) + "<b>" + brl(p.preco) + '</b></span><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></li>";
  }
  // logomarcas da categoria aberta: da marca com mais produtos para a com menos. Um toque mostra só ela; outro toque volta
  function htmlMarcas() {
    var n = {};
    produtos.forEach(function (p) { if (p.tipo === tipo && p.marca) n[p.marca] = (n[p.marca] || 0) + 1; });
    var l = Object.keys(n).sort(function (a, b) { return n[b] - n[a] || M.ordem.indexOf(a) - M.ordem.indexOf(b); });
    return l.length < 2 ? "" : '<div class="marcas" role="group" aria-label="Marcas">' + l.map(function (m) { return '<button type="button" data-marca="' + esc(m) + '" aria-pressed="' + (marca === m) + '">' + M.html(m) + "</button>"; }).join("") + "</div>";
  }
  function htmlProdutos() {
    var ps = limpo(busca).trim().split(/\s+/).filter(Boolean);
    var l = produtos.filter(function (p) { return ps.length ? ps.every(function (x) { return p.acha.indexOf(x) >= 0; }) : !tipo || p.tipo === tipo && (!marca || p.marca === marca); });
    if (!l.length) return '<p class="aviso">Não achei esse produto. Pergunte no caixa.</p>';
    return TIPOS.map(function (t) {
      var d = l.filter(function (p) { return p.tipo === t[0]; });
      return d.length ? "<h2>" + t[1] + "</h2>" + (!ps.length && tipo === t[0] ? htmlMarcas() : "") + '<ul class="grade">' + d.map(htmlCartao).join("") + "</ul>" : "";
    }).join("") + '<p class="lei">Bebida alcoólica e cigarro: venda proibida para menores de 18 anos.</p>';
  }
  function htmlTipos() {
    return [["", "Todos"]].concat(TIPOS.filter(function (t) { return produtos.some(function (p) { return p.tipo === t[0]; }); })).map(function (t) { return '<button type="button" data-tipo="' + t[0] + '" aria-pressed="' + (!busca.trim() && tipo === t[0]) + '"><i>' + F.capa(t[0], produtos) + "</i>" + t[1] + "</button>"; }).join("");
  }
  function pintaBarra() {
    var n = unidades();
    barra.hidden = !n || vista === "feito";
    if (barra.hidden) return;
    barra.innerHTML = '<div><div class="soma"><span>' + un(n) + "</span><b>" + brl(total()) + "</b></div>" + (vista === "lista" ? quadro("cesta", "Ver pedido", "data-ver", "preto") : quadro("volta", "Voltar", "data-volta") + quadro("guarda", mandando ? "Enviando" : rascunho.antes ? "Enviar de novo" : "Enviar pedido", "data-manda" + (mandando ? " disabled" : ""), "amarelo")) + "</div>";
  }
  function pinta() {
    document.getElementById("sub").textContent = vista === "feito" ? (feito.mudou ? "pedido alterado" : "pedido enviado") : rascunho.antes ? "alterando o pedido" : vista === "pedido" ? "seu pedido" : "faça seu pedido";
    var e = erro ? '<p class="erro" role="alert">' + esc(erro) + "</p>" : "";
    // alterando: o pedido já enviado continua valendo até tocar em Enviar de novo
    var m = rascunho.antes && vista !== "feito" ? '<div class="altera"><p>' + (aviso ? "<b>" + esc(aviso) + "</b> " : "") + 'O pedido que você já enviou vale até você tocar em Enviar de novo.</p><button type="button" data-desiste>Não quero mais alterar</button></div>' : "";
    if (vista === "lista") tela.innerHTML = m + e + '<div class="acha"><div><input id="busca" type="search" autocomplete="off" enterkeyhint="search" aria-label="Procurar produto" placeholder="Procurar produto" value="' + esc(busca) + '"></div><div class="tipos">' + htmlTipos() + '</div></div><div id="produtos">' + htmlProdutos() + "</div>";
    else if (vista === "pedido") tela.innerHTML = '<h1>' + (rascunho.antes ? "Altere seu pedido" : "Confira seu pedido") + "</h1>" + m + '<ul class="lista">' + noPedido().map(function (x) { return htmlLinha(x[0]); }).join("") + "</ul>" + (rascunho.antes ? '<button class="outro" type="button" data-volta>Colocar outro produto</button>' : "") + '<label class="campo">Seu nome<input id="nome" autocomplete="given-name" autocapitalize="words" enterkeyhint="done" maxlength="24" placeholder="Ex.: João" value="' + esc(rascunho.nome) + '"></label>' + htmlPagar() + e + '<p class="lei">O caixa só recebe o seu pedido depois que você tocar em Enviar ' + (rascunho.antes ? "de novo" : "pedido") + ".</p>";
    else tela.innerHTML = '<section class="vai" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3L16.5 9"/></svg><h1>Dirija-se ao caixa</h1><p>Diga o seu nome:</p><strong>' + esc(feito.nome) + '</strong></section><h2>Seu pedido</h2><ul class="resumo">' + feito.itens.map(function (i) { return "<li><span>" + i[1] + " x " + esc(i[0]) + "</span><b>" + brl(i[2]) + "</b></li>"; }).join("") + '<li class="total"><span>Total, ' + esc(feito.forma) + "</span><b>" + brl(feito.centavos) + '</b></li></ul>' + e + (feito.chave ? '<button class="outro forte" type="button" data-altera' + (abrindo ? " disabled" : "") + ">" + svg("lapis") + (abrindo ? "Abrindo o pedido" : "Alterar pedido") + '</button><p class="lei">Faltou algum produto na loja ou mudou de ideia? Altere e envie de novo. O pagamento e a retirada são no caixa.</p>' : '<p class="lei">O pagamento e a retirada são no caixa. Quer mudar alguma coisa? Fale com o caixa.</p>') + '<button class="outro" type="button" data-outro>Fazer outro pedido</button>';
    pintaBarra();
  }
  function vai(v, semHistorico) {
    vista = v; erro = "";
    if (!semHistorico && v === "pedido") history.pushState({ v: v }, "", "");
    pinta(); scrollTo(0, 0);
  }
  function falha(t, foco) { erro = t; pinta(); var e = foco ? document.getElementById(foco) : null; if (e) e.focus(); var m = document.querySelector(".erro"); if (m) m.scrollIntoView({ block: "center" }); }
  function pede(met, corpo, altera) {
    return fetch("/api/pedido" + (altera ? "?altera=" + altera : ""), { method: met, headers: { "Content-Type": "application/json" }, body: corpo ? JSON.stringify(corpo) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.erro || ""); e.status = r.status; throw e; });
    });
  }
  function frase(e) { return e.status && e.status < 500 || e.status === 503 ? e.message.charAt(0).toUpperCase() + e.message.slice(1) + "." : "Sem internet ou o site não respondeu. Tente de novo ou vá ao caixa."; }
  function busque(altera) {
    return pede("GET", null, altera).then(function (r) {
      if (!r.aberto) { tela.innerHTML = '<p class="aviso">Os pedidos pelo celular estão fechados agora. Faça o seu pedido no caixa.</p>'; barra.hidden = true; return false; }
      arruma(r.produtos);
      trava = r.trava || "";
      Object.keys(rascunho.itens).forEach(function (c) { if (!porCod[c]) delete rascunho.itens[c]; });
      return true;
    });
  }
  // abre de novo o pedido enviado, com tudo marcado. O que acabou na loja já sai, com o nome no aviso
  var trava = "";
  function altera() {
    if (abrindo || !feito) return;
    var f = feito;
    abrindo = true; erro = ""; pinta();
    busque(f.chave).then(function (ok) {
      abrindo = false;
      if (!ok) return;
      if (trava) return falha(trava.charAt(0).toUpperCase() + trava.slice(1) + ".");
      var n = novo(), saiu = [];
      f.cods.forEach(function (c, i) { if (porCod[c]) n.itens[c] = f.itens[i][1]; else saiu.push(f.itens[i][0]); });
      n.nome = f.nome.replace(/ \d+$/, ""); n.forma = f.forma; n.antes = f;
      rascunho = n; feito = null; busca = ""; tipo = "";
      aviso = saiu.length ? "Acabou na loja e saiu do pedido: " + saiu.join(", ") + "." : "";
      poe("pedido-rascunho", rascunho);
      if (unidades()) vai("pedido"); else vai("lista", true);
    }, function (e) { abrindo = false; falha(frase(e)); });
  }
  function desiste() {
    feito = rascunho.antes; rascunho = novo(); aviso = "";
    poe("pedido-rascunho", null); poe("pedido-feito", feito);
    history.replaceState(null, "", ""); vai("feito", true);
  }
  function mesmo(l, forma) {
    var f = rascunho.antes;
    return f && f.forma === forma && f.nome.replace(/ \d+$/, "").toLowerCase() === rascunho.nome.toLowerCase() && l.length === f.cods.length && l.every(function (x) { var i = f.cods.indexOf(x[0].cod); return i >= 0 && f.itens[i][1] === x[1]; });
  }
  function manda() {
    if (mandando) return;
    rascunho.nome = document.getElementById("nome").value.trim();
    if (rascunho.nome.replace(/[^\p{L}]/gu, "").length < 2) return falha("Escreva o seu nome para o caixa achar o pedido.", "nome");
    var l = noPedido(), c = total(), forma = rascunho.forma;
    if (!forma) return falha("Escolha como vai pagar.");
    if (mesmo(l, forma)) return falha("Você ainda não mudou nada no pedido.");
    var antes = rascunho.antes;
    mandando = true; erro = ""; pinta();
    pede("POST", { chave: rascunho.chave, troca: antes ? antes.chave : undefined, nome: rascunho.nome, forma: forma, centavos: c, itens: l.map(function (x) { return [x[0].cod, x[1]]; }) }).then(function (r) {
      feito = { nome: r.nome, centavos: r.centavos, forma: forma, itens: l.map(function (x) { return [x[0].nome, x[1], x[0].preco * x[1]]; }), cods: l.map(function (x) { return x[0].cod; }), chave: rascunho.chave, mudou: !!antes };
      mandando = false; aviso = ""; rascunho = novo(); poe("pedido-rascunho", null); poe("pedido-feito", feito);
      history.replaceState(null, "", ""); vai("feito", true);
    }, function (e) {
      mandando = false;
      // preço ou produto mudou: busca a lista de novo e mostra o total certo antes de a pessoa confirmar
      if (e.status === 409) return busque().then(function (ok) { if (ok) { if (!noPedido().length) vista = "lista"; falha(frase(e)); } }, function () { falha(frase(e)); });
      falha(frase(e));
    });
  }
  function mudaPagar(foco) {
    var n = document.getElementById("nome"); if (n) rascunho.nome = n.value;
    erro = ""; poe("pedido-rascunho", rascunho); pinta();
    var f = document.querySelector(foco); if (f) f.focus({ preventScroll: true });
  }
  document.addEventListener("click", function (ev) {
    var b = ev.target.closest("button"), x = b && b.dataset;
    if (!b || b.disabled) return;
    if (x.mais) {
      var q = Math.min(MAX, (rascunho.itens[x.cod] || 0) + Number(x.mais));
      if (q > 0) rascunho.itens[x.cod] = q; else delete rascunho.itens[x.cod];
      poe("pedido-rascunho", rascunho);
      if (vista === "pedido" && q <= 0) { if (!unidades()) return history.back(); return pinta(); }
      var c = document.querySelector('[data-q="' + CSS.escape(x.cod) + '"]'); c.innerHTML = htmlQtd(porCod[x.cod]);
      var f = c.querySelector('[data-mais="' + x.mais + '"]') || c.querySelector("button"); if (f) f.focus({ preventScroll: true });
      pintaBarra();
    } else if (x.tipo !== undefined) {
      tipo = x.tipo; marca = ""; busca = ""; var s = document.querySelector(".tipos").scrollLeft, y = Math.min(scrollY, document.querySelector(".topo").offsetHeight);
      pinta(); document.querySelector(".tipos").scrollLeft = s; scrollTo(0, y);
    } else if (x.marca !== undefined) {
      marca = marca === x.marca ? "" : x.marca;
      document.getElementById("produtos").innerHTML = htmlProdutos();
      var k = document.querySelector('[data-marca="' + CSS.escape(x.marca) + '"]'), r = k.parentNode;
      k.focus({ preventScroll: true }); r.scrollLeft = k.offsetLeft - r.offsetLeft - (r.clientWidth - k.offsetWidth) / 2;
    } else if (x.ver !== undefined) vai("pedido");
    else if (x.volta !== undefined) history.back();
    else if (x.forma) {
      rascunho.forma = x.forma;
      mudaPagar('[data-forma="' + x.forma + '"]');
    } else if (x.manda !== undefined) manda();
    else if (x.altera !== undefined) altera();
    else if (x.desiste !== undefined) desiste();
    else if (x.outro !== undefined) { feito = null; poe("pedido-feito", null); vai("lista", true); }
    else if (x.denovo !== undefined) comeca();
  });
  document.addEventListener("input", function (ev) {
    if (ev.target.id === "busca") { busca = ev.target.value; document.getElementById("produtos").innerHTML = htmlProdutos(); document.querySelector(".tipos").innerHTML = htmlTipos(); if (scrollY > 60) scrollTo(0, document.querySelector(".topo").offsetHeight); }
    if (ev.target.id === "nome") { rascunho.nome = ev.target.value; poe("pedido-rascunho", rascunho); }
  });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Enter" && (ev.target.id === "nome" || ev.target.id === "busca")) ev.target.blur(); });
  addEventListener("popstate", function (ev) { if (vista === "pedido" || vista === "lista") vai(ev.state && ev.state.v === "pedido" && unidades() ? "pedido" : "lista", true); });
  function comeca() {
    var g = le("pedido-rascunho", 3 * 3600000);
    if (g && g.itens && g.chave) rascunho = { itens: g.itens, nome: g.nome || "", forma: g.forma || "", chave: g.chave, antes: g.antes };
    feito = rascunho.antes ? null : le("pedido-feito", 30 * 60000); // recarregou a página: continua mostrando para onde ir
    busque().then(function (ok) { if (ok) vai(feito ? "feito" : "lista", true); }, function (e) { tela.innerHTML = '<p class="aviso">' + esc(frase(e)) + '</p><button class="outro" type="button" data-denovo>Tentar de novo</button>'; });
  }
  comeca();
})();

/* Pedido do cliente pelo QR Code da loja (v2026.12.31b). Página pública, sem login: só mostra nome e preço e só GUARDA o pedido (POST /api/pedido).
   Quem lança no Linx e dá baixa é o caixa, na tela Vender. */
(function () {
  "use strict";
  var FORMAS = ["Dinheiro", "Débito", "Crédito", "Pix"], MAX = 99;
  var TIPOS = [["cervejas", "Cervejas"], ["drinks", "Ices e Beats"], ["destilados", "Destilados"], ["vinhos", "Vinhos"], ["refri", "Refrigerantes"], ["energeticos", "Energéticos"], ["agua", "Águas e sucos"], ["petiscos", "Petiscos"], ["outros", "Gelo e outros"]];
  // produto novo, que ainda não está na lista de nomes: o tipo sai das palavras do nome do Linx
  var PISTAS = [["energeticos", /energ|red bull|monster|\btnt\b/], ["agua", /\bagua\b(?!.*tonica)|suco|isot|gatorade|kapo|coco/], ["drinks", /\bice\b|beats|coquetel/], ["vinhos", /vinho|espumante|\bvh\b/], ["destilados", /vodka|whisk|\bgin\b|cachaca|\brum\b|licor|conhaque|tequila|aguardente|aperitivo/], ["refri", /refri|\bref\b|guarana|pepsi|coca|fanta|soda|tonica|sprite|h2oh/], ["petiscos", /salg|amend|batata|ruffles|doritos|cheetos|choc|bala|chiclet|biscoito|halls|trident/], ["cervejas", /cerv|chopp|brahma|skol|heineken|amstel|stella|corona|budweiser|spaten|original|bohemia|itaipava/]];
  var DES = { mais: "M12 5v14M5 12h14", menos: "M5 12h14", volta: "M19 12H5M12 19l-7-7 7-7", cesta: "M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0", guarda: "M5 13l4 4L19 7" };
  var produtos = [], porCod = {}, tipo = "", busca = "", vista = "lista", erro = "", mandando = false, rascunho = novo(), feito = null;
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

  function arruma(l) {
    var nomes = window.PEDIDO_NOMES || {};
    porCod = {};
    produtos = l.map(function (x) {
      var puro = limpo(x[1]), n = nomes[x[0]];
      // trava contra foto e nome trocados: o código tem de ser o mesmo e o nome do Linx tem de ter pelo menos uma palavra igual
      if (n && !limpo(n[0]).split(/[^a-z0-9]+/).some(function (w) { return w.length > 1 && !/^(\d+(ml|g|l)?|cerveja|lata|long|neck|vinho|de|do|da|com|sem)$/.test(w) && puro.indexOf(w) >= 0; })) n = null;
      var p = PISTAS.find(function (y) { return y[1].test(puro); });
      var nome = n ? n[0] : x[1].toLowerCase().replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); }).replace(/(\d)\s?(Ml|Lt?|G|Kg)\b/g, function (_, q, u) { return q + (/^l/i.test(u) ? " L" : u.toLowerCase()); });
      return (porCod[x[0]] = { cod: x[0], nome: nome, preco: x[2], tipo: n ? n[1] : p ? p[0] : "outros", foto: !!(n && n[2]), acha: limpo(nome) + " " + puro });
    }).sort(function (a, b) { return b.foto - a.foto || a.nome.localeCompare(b.nome, "pt-BR"); });
  }
  function htmlQtd(p) {
    var q = rascunho.itens[p.cod] || 0, c = ' data-cod="' + esc(p.cod) + '"';
    return (q ? '<button type="button" data-mais="-1"' + c + ' aria-label="Um a menos de ' + esc(p.nome) + '">' + svg("menos") + "</button><output>" + q + "</output>" : "") + '<button type="button" data-mais="1"' + c + (q ? ' class="tem"' : ' class="poe"') + (q >= MAX ? " disabled" : "") + ' aria-label="' + (q ? "Mais um de " : "Adicionar ") + esc(p.nome) + '">' + (q || vista === "pedido" ? svg("mais") : "Adicionar") + "</button>";
  }
  function htmlFoto(p) {
    return '<span class="foto">' + (p.foto ? '<img src="/pedido-fotos/' + encodeURIComponent(p.cod) + '.webp" alt="" width="56" height="56" loading="lazy">' : '<svg viewBox="0 0 26 40" aria-hidden="true"><path d="' + (/petiscos|outros/.test(p.tipo) ? "M5 8h16v26H5zM5 13h16M5 29h16" : "M10 2h6v9c0 3 5 4 5 9v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V20c0-5 5-6 5-9z") + '"/></svg>') + "</span>";
  }
  // cartão da lista: foto, nome, preço e Adicionar
  function htmlCartao(p) {
    return "<li>" + htmlFoto(p) + '<span class="nome">' + esc(p.nome) + "</span><b>" + brl(p.preco) + '</b><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></li>";
  }
  function htmlLinha(p) {
    return "<li>" + htmlFoto(p) + '<span class="nome">' + esc(p.nome) + "<b>" + brl(p.preco) + '</b></span><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></li>";
  }
  function htmlProdutos() {
    var ps = limpo(busca).trim().split(/\s+/).filter(Boolean);
    var l = produtos.filter(function (p) { return ps.length ? ps.every(function (x) { return p.acha.indexOf(x) >= 0; }) : !tipo || p.tipo === tipo; });
    if (!l.length) return '<p class="aviso">Não achei esse produto. Pergunte no caixa.</p>';
    return TIPOS.map(function (t) {
      var d = l.filter(function (p) { return p.tipo === t[0]; });
      return d.length ? "<h2>" + t[1] + '</h2><ul class="grade">' + d.map(htmlCartao).join("") + "</ul>" : "";
    }).join("") + '<p class="lei">Bebida alcoólica: venda proibida para menores de 18 anos.</p>';
  }
  // desenho de cada tipo: a foto de um produto dele que está à venda agora
  function capa(t) {
    var p = produtos.find(function (y) { return y.foto && (t ? y.tipo === t : y.tipo === "cervejas"); });
    return t && p ? '<img src="/pedido-fotos/' + encodeURIComponent(p.cod) + '.webp" alt="">' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/></svg>';
  }
  function htmlTipos() {
    return [["", "Todos"]].concat(TIPOS.filter(function (t) { return produtos.some(function (p) { return p.tipo === t[0]; }); })).map(function (t) { return '<button type="button" data-tipo="' + t[0] + '" aria-pressed="' + (!busca.trim() && tipo === t[0]) + '"><i>' + capa(t[0]) + "</i>" + t[1] + "</button>"; }).join("");
  }
  function pintaBarra() {
    var n = unidades();
    barra.hidden = !n || vista === "feito";
    if (barra.hidden) return;
    barra.innerHTML = '<div><div class="soma"><span>' + un(n) + "</span><b>" + brl(total()) + "</b></div>" + (vista === "lista" ? quadro("cesta", "Ver pedido", "data-ver", "preto") : quadro("volta", "Voltar", "data-volta") + quadro("guarda", mandando ? "Enviando" : "Enviar pedido", "data-manda" + (mandando ? " disabled" : ""), "amarelo")) + "</div>";
  }
  function pinta() {
    document.getElementById("sub").textContent = vista === "feito" ? "pedido enviado" : vista === "pedido" ? "seu pedido" : "faça seu pedido";
    var e = erro ? '<p class="erro" role="alert">' + esc(erro) + "</p>" : "";
    if (vista === "lista") tela.innerHTML = e + '<div class="acha"><div><input id="busca" type="search" autocomplete="off" enterkeyhint="search" aria-label="Procurar produto" placeholder="Procurar produto" value="' + esc(busca) + '"></div><div class="tipos">' + htmlTipos() + '</div></div><div id="produtos">' + htmlProdutos() + "</div>";
    else if (vista === "pedido") tela.innerHTML = '<h1>Confira seu pedido</h1><ul class="lista">' + noPedido().map(function (x) { return htmlLinha(x[0]); }).join("") + '</ul><label class="campo">Seu nome<input id="nome" autocomplete="given-name" autocapitalize="words" enterkeyhint="done" maxlength="24" placeholder="Ex.: João" value="' + esc(rascunho.nome) + '"></label><h2>Como vai pagar no caixa?</h2><div class="formas" role="group" aria-label="Forma de pagamento">' + FORMAS.map(function (f) { return '<button type="button" data-forma="' + f + '" aria-pressed="' + (rascunho.forma === f) + '">' + f + "</button>"; }).join("") + "</div>" + e + '<p class="lei">O caixa só recebe o seu pedido depois que você tocar em Enviar pedido.</p>';
    else tela.innerHTML = '<section class="vai" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3L16.5 9"/></svg><h1>Dirija-se ao caixa</h1><p>Diga o seu nome:</p><strong>' + esc(feito.nome) + '</strong></section><h2>Seu pedido</h2><ul class="resumo">' + feito.itens.map(function (i) { return "<li><span>" + i[1] + " x " + esc(i[0]) + "</span><b>" + brl(i[2]) + "</b></li>"; }).join("") + '<li class="total"><span>Total, ' + esc(feito.forma) + "</span><b>" + brl(feito.centavos) + '</b></li></ul><p class="lei">O pagamento e a retirada são no caixa. Quer mudar alguma coisa? Fale com o caixa.</p><button class="outro" type="button" data-outro>Fazer outro pedido</button>';
    pintaBarra();
  }
  function vai(v, semHistorico) {
    vista = v; erro = "";
    if (!semHistorico && v === "pedido") history.pushState({ v: v }, "", "");
    pinta(); scrollTo(0, 0);
  }
  function falha(t, foco) { erro = t; pinta(); var e = foco ? document.getElementById(foco) : null; if (e) e.focus(); var m = document.querySelector(".erro"); if (m) m.scrollIntoView({ block: "center" }); }
  function pede(met, corpo) {
    return fetch("/api/pedido", { method: met, headers: { "Content-Type": "application/json" }, body: corpo ? JSON.stringify(corpo) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.erro || ""); e.status = r.status; throw e; });
    });
  }
  function frase(e) { return e.status && e.status < 500 || e.status === 503 ? e.message.charAt(0).toUpperCase() + e.message.slice(1) + "." : "Sem internet ou o site não respondeu. Tente de novo ou vá ao caixa."; }
  function busque() {
    return pede("GET").then(function (r) {
      if (!r.aberto) { tela.innerHTML = '<p class="aviso">Os pedidos pelo celular estão fechados agora. Faça o seu pedido no caixa.</p>'; barra.hidden = true; return false; }
      arruma(r.produtos);
      Object.keys(rascunho.itens).forEach(function (c) { if (!porCod[c]) delete rascunho.itens[c]; });
      return true;
    });
  }
  function manda() {
    if (mandando) return;
    rascunho.nome = document.getElementById("nome").value.trim();
    if (rascunho.nome.replace(/[^\p{L}]/gu, "").length < 2) return falha("Escreva o seu nome para o caixa achar o pedido.", "nome");
    if (!rascunho.forma) return falha("Escolha como vai pagar.");
    var l = noPedido(), c = total();
    mandando = true; erro = ""; pinta();
    pede("POST", { chave: rascunho.chave, nome: rascunho.nome, forma: rascunho.forma, centavos: c, itens: l.map(function (x) { return [x[0].cod, x[1]]; }) }).then(function (r) {
      feito = { nome: r.nome, centavos: r.centavos, forma: rascunho.forma, itens: l.map(function (x) { return [x[0].nome, x[1], x[0].preco * x[1]]; }) };
      mandando = false; rascunho = novo(); poe("pedido-rascunho", null); poe("pedido-feito", feito);
      history.replaceState(null, "", ""); vai("feito", true);
    }, function (e) {
      mandando = false;
      // preço ou produto mudou: busca a lista de novo e mostra o total certo antes de a pessoa confirmar
      if (e.status === 409) return busque().then(function (ok) { if (ok) { if (!noPedido().length) vista = "lista"; falha(frase(e)); } }, function () { falha(frase(e)); });
      falha(frase(e));
    });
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
      tipo = x.tipo; busca = ""; var s = document.querySelector(".tipos").scrollLeft, y = Math.min(scrollY, document.querySelector(".topo").offsetHeight);
      pinta(); document.querySelector(".tipos").scrollLeft = s; scrollTo(0, y);
    } else if (x.ver !== undefined) vai("pedido");
    else if (x.volta !== undefined) history.back();
    else if (x.forma) {
      rascunho.forma = x.forma; poe("pedido-rascunho", rascunho);
      document.querySelectorAll("[data-forma]").forEach(function (o) { o.setAttribute("aria-pressed", o === b); });
    } else if (x.manda !== undefined) manda();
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
    if (g && g.itens && g.chave) rascunho = { itens: g.itens, nome: g.nome || "", forma: g.forma || "", chave: g.chave };
    feito = le("pedido-feito", 30 * 60000); // recarregou a página: continua mostrando para onde ir
    busque().then(function (ok) { if (ok) vai(feito ? "feito" : "lista", true); }, function (e) { tela.innerHTML = '<p class="aviso">' + esc(frase(e)) + '</p><button class="outro" type="button" data-denovo>Tentar de novo</button>'; });
  }
  comeca();
})();

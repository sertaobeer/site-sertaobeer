/* Aplicativo do cliente, aberto pelo QR Code da loja (v2027.01.01zc). Só mostra nome e preço e só GUARDA o pedido (POST /api/pedido).
   Retirada não exige cadastro; entrega exige (celular e senha, /api/pedido/conta).
   Quem lança no Linx e dá baixa é o caixa, na tela Vender. */
(function () {
  "use strict";
  var FORMAS = ["Dinheiro", "Débito", "Crédito", "Pix"], MAX = 99;
  var F = window.PRODUTO_FOTO, M = window.MARCAS;
  // v2027.01.01w: aqui "Destilados" vira Whisky, Vodka, Gin, Cachaça e o resto, como o cliente procura (no Vender continua junto)
  var TIPOS = F.TIPOS_M;
  var DES = { fecha: "M6 6l12 12M18 6L6 18", troca: "M4.5 11a7.7 7.7 0 0 1 13.4-4.2L20 9M20 4v5h-5M19.5 13a7.7 7.7 0 0 1-13.4 4.2L4 15M4 20v-5h5", zap: "M4 20l1.3-4.1A8 8 0 1 1 8.2 18.8zM9 8.3c-.2 3.6 3.1 6.9 6.7 6.7l.8-1.9-2.1-1-1 1c-1.1-.5-2-1.4-2.5-2.5l1-1-1-2.1z", lixo: "M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.5 10.5v5.5M13.5 10.5v5.5", gelo: "M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2L3.8 16.8M9.5 4L12 6.5 14.5 4M9.5 20l2.5-2.5 2.5 2.5M3.6 10.8l3.4-.9-.9-3.4M20.4 13.2l-3.4.9.9 3.4M20.4 10.8l-3.4-.9.9-3.4M3.6 13.2l3.4.9-.9 3.4", mais: "M12 5v14M5 12h14", menos: "M5 12h14", volta: "M19 12H5M12 19l-7-7 7-7", cesta: "M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0", guarda: "M5 13l4 4L19 7", lapis: "M4 20l4.5-1L20 7.5 16.5 4 5 15.5 4 20z", casa: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", papel: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6", pessoa: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-6 8-6s8 2 8 6", moto: "M5.5 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18.5 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.5 17h5l3-7M13 6h3l2.5 8M4 10h7v4", loja: "M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zM10 20v-5h4v5", lugar: "M12 21s7-6.5 7-11.5A7 7 0 0 0 5 9.5C5 14.5 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", seta: "M9 5l7 7-7 7", sino: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4", sai: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9" };
  var produtos = [], porCod = {}, tipo = "", marca = "", busca = "", vista = "lista", erro = "", mandando = false, aviso = "", abrindo = false, rascunho = novo(), feito = null, conta = null, entrega = null, loja = true, depois = "", meus = null;
  var tela = document.getElementById("tela"), barra = document.getElementById("barra"), nav = document.getElementById("nav");

  function novo() { var a = new Uint8Array(16); crypto.getRandomValues(a); return { itens: {}, nome: "", fone: "", forma: "", modo: "retirada", obs: "", troco: "", tem: 0, chave: Array.from(a, function (x) { return x.toString(16).padStart(2, "0"); }).join("") }; }
  function le(k, vale) { try { var g = JSON.parse(localStorage.getItem(k) || "null"); return g && Date.now() - g.em < vale ? g : null; } catch (e) { return null; } }
  function poe(k, o) { try { if (o) { o.em = Date.now(); localStorage.setItem(k, JSON.stringify(o)); } else localStorage.removeItem(k); } catch (e) { /* navegador sem memória: vale enquanto a página está aberta */ } }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function limpo(s) { return String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function svg(d) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + DES[d] + '"/></svg>'; }
  function noPedido() { return Object.keys(rascunho.itens).filter(function (c) { return porCod[c]; }).map(function (c) { return [porCod[c], rascunho.itens[c]]; }); }
  function total() { return noPedido().reduce(function (s, x) { return s + x[0].preco * x[1]; }, 0); }
  function levar() { return !!entrega && rascunho.modo === "entrega"; }
  function taxa() { return levar() ? entrega.taxa : 0; }
  function unidades() { return noPedido().reduce(function (s, x) { return s + x[1]; }, 0); }
  function un(n) { return n + (n === 1 ? " item" : " itens"); }

  // uma forma só, à vista: o cliente entendia "Dividir em duas" como parcelar (Tálisson, 01/01/2027)
  function htmlPagar() {
    return '<h2>' + (levar() ? "Como vai pagar na entrega?" : "Como vai pagar no caixa?") + '</h2><div class="formas" role="group" aria-label="Forma de pagamento">' + FORMAS.map(function (f) { return '<button type="button" data-forma="' + f + '" aria-pressed="' + (rascunho.forma === f) + '">' + f + "</button>"; }).join("") + "</div>" +
      (!levar() || !rascunho.forma ? "" : rascunho.forma === "Dinheiro" ? '<label class="campo">Troco para quanto?<input id="troco" inputmode="decimal" autocomplete="off" maxlength="9" placeholder="Deixe vazio se não precisa" value="' + esc(rascunho.troco) + '"></label>' : '<p class="dica">O motoqueiro leva a maquininha.</p>');
  }
  function foneBonito(f) { return "(" + f.slice(0, 2) + ") " + f.slice(2, 7) + "-" + f.slice(7); }
  function ruaDe(e) { return e.rua + ", " + e.numero; }
  function restoDe(e) { return e.bairro + ", " + e.cidade + (e.complemento ? ". " + e.complemento : "") + (e.referencia ? ". " + e.referencia : ""); }
  function opcao(m, d, nome, sub, preco) { return '<button type="button" class="op" data-modo="' + m + '" aria-pressed="' + (m === (levar() ? "entrega" : "retirada")) + '">' + svg(d) + "<span><b>" + nome + "</b><small>" + sub + "</small></span><em>" + preco + "</em><i></i></button>"; }
  // endereço da loja (Tálisson, 01/01): aparece na retirada, antes e depois de enviar. O toque abre o mapa do celular
  function htmlLoja() { return '<a class="ende" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&amp;query=' + encodeURIComponent("Avenida Sargento Hermínio, 1714, São Vicente, Crateús, CE") + '">' + svg("lugar") + "<span><b>Av. Sargento Hermínio, 1714</b><small>São Vicente, Crateús</small></span><u>Ver no mapa</u></a>"; }
  // WhatsApp da loja (Tálisson, 01/01): a conversa abre já escrita, com o número, os produtos e o total. O número é o mesmo "Venda" do Vender
  function zap(t) { return 'target="_blank" rel="noopener" href="https://wa.me/5588993633521?text=' + encodeURIComponent(t) + '"'; }
  // p = { numero, nome, entrega, itens: [[nome, quantidade]], centavos, forma }
  function zapFeito() { return zapPedido({ numero: feito.numero, nome: feito.nome, entrega: feito.entrega, itens: feito.itens, centavos: feito.centavos, forma: feito.forma }, "outro zap"); }
  function zapPedido(p, classe) {
    var l = p.itens.slice(0, 15).map(function (i) { return i[1] + " x " + i[0]; }); if (p.itens.length > 15) l.push("e mais " + (p.itens.length - 15) + " produtos");
    return '<a class="' + classe + '" ' + zap("Olá! Sou " + p.nome + " e quero tirar uma dúvida sobre o meu pedido" + (p.numero ? " " + p.numero : "") + ".\n\n" + (p.entrega ? "Entrega" : "Retirada na loja") + "\n" + l.join("\n") + "\nTotal: " + brl(p.centavos) + ", " + p.forma + "\n\nMinha dúvida: ") + ">" + svg("zap") + "Dúvida? Fale no WhatsApp</a>";
  }
  function htmlReceber() {
    var e = conta && conta.endereco;
    return '<h2>Como quer receber?</h2><div class="ops" role="group" aria-label="Como quer receber">' + opcao("retirada", "loja", "Retirada na loja", "Você busca no balcão", "Grátis") + (entrega ? opcao("entrega", "moto", "Entrega", "Em " + esc(entrega.cidade) + ", qualquer bairro", brl(entrega.taxa)) : opcao("entrega", "moto", "Entrega, em breve", "Por enquanto, só retirada na loja", brl(700)).replace("<button", "<button disabled")) + "</div>" +
      (!levar() ? "<h2>Endereço da loja</h2>" + htmlLoja() : !conta ? '<button type="button" class="ende" data-conta="criar">' + svg("pessoa") + "<span><b>Entre para pedir entrega</b><small>É rápido, e o endereço fica salvo</small></span>" + svg("seta") + "</button>" : '<h2>Endereço de entrega</h2><button type="button" class="ende" data-vista="endereco">' + svg("lugar") + "<span><b>" + (e ? esc(ruaDe(e)) : "Colocar o endereço") + "</b><small>" + (e ? esc(restoDe(e)) : "Rua, número e bairro") + "</small></span>" + svg(e ? "lapis" : "seta") + "</button>");
  }
  // v2027.01.01zc: garrafa retornável. Pergunta ao escolher a primeira e, na sacola, a pessoa marca a quantidade certa de cascos. Mudou a quantidade, marca de novo
  function cascos() { var t = {}, n = 0; noPedido().forEach(function (x) { var c = x[0].casco; if (c) { t[c] = (t[c] || 0) + x[1]; n += x[1]; } }); return n ? { n: n, txt: Object.keys(t).map(function (c) { return t[c] + " de " + c; }).join(" e ") } : null; }
  function qtosCascos(n) { return n === 1 ? "1 casco vazio" : n + " cascos vazios"; }
  function htmlCascos() {
    var k = cascos();
    return k ? '<section class="casco marca"><label class="aceite"><input type="checkbox" id="casco"' + (rascunho.tem === k.n ? " checked" : "") + "><span><b>Tenho " + qtosCascos(k.n) + "</b><small>" + esc(k.txt) + (levar() ? ". Sem eles, o motoqueiro volta com o pedido." : ". Traga e troque no caixa.") + '</small></span></label><button class="apaga" type="button" data-semcasco aria-label="Não tenho os cascos, tirar do pedido">Não tenho</button></section>' : "";
  }
  function perguntaCasco(p, sim) {
    var d = document.createElement("dialog"); d.className = "pergunta"; d.setAttribute("aria-labelledby", "pergunta-t");
    d.innerHTML = '<h2 id="pergunta-t">Você tem o casco?</h2><p><b>' + esc(p.nome) + "</b> é de garrafa retornável. Para levar, você entrega um casco vazio" + (p.casco === "garrafa retornável" ? "" : " de " + esc(p.casco)) + ' para cada garrafa.</p><button class="outro forte am" type="button" data-r="sim">Tenho os cascos</button><button class="outro" type="button" data-r="nao">Não tenho</button>';
    d.addEventListener("click", function (ev) { var b = ev.target.closest("[data-r]"); if (!b) return; ev.stopPropagation(); d.close(); if (b.dataset.r === "sim") sim(); });
    d.addEventListener("close", function () { d.remove(); });
    document.body.append(d); d.showModal();
  }
  // v2027.01.01zj: tocou na bebida, abre ela grande, com a quantidade para digitar (Tálisson, 01/01). Entra no histórico: voltar do celular ou arrastar fecha
  var grande = null;
  function abre(p) {
    if (grande) return;
    var d = grande = document.createElement("dialog"), tem = rascunho.itens[p.cod] || 0, q = tem || 1, sai = null;
    d.className = "grande"; d.setAttribute("aria-labelledby", "grande-t");
    d.innerHTML = '<button class="fecha" type="button" data-g="fecha" aria-label="Fechar">' + svg("fecha") + "</button>" + F.html(p.cod, p).replace("/pedido-fotos/", p.grande ? "/pedido-fotos/g/" : "/pedido-fotos/").replace('class="foto"', 'class="foto' + (p.grande ? "" : " m") + '"') +
      '<h2 id="grande-t">' + esc(p.nome) + '</h2><p class="nome">' + gelada(p) + retorna(p) + '</p><p class="pr">' + brl(p.preco) + '</p><div class="quanto"><span>Quantidade</span><div><button type="button" data-g="-1" aria-label="Um a menos">' + svg("menos") + '</button><input inputmode="numeric" maxlength="2" autocomplete="off" aria-label="Quantidade"><button type="button" data-g="1" aria-label="Mais um">' + svg("mais") + '</button></div></div><button class="poe-sacola" type="button" data-g="sim"></button>' + (tem ? '<button class="outro" type="button" data-g="tira">Tirar da sacola</button>' : "");
    var c = d.querySelector("input"), sim = d.querySelector('[data-g="sim"]');
    function mostra(escreve) {
      if (escreve) c.value = q;
      sim.disabled = !q; sim.innerHTML = "<span>" + (tem ? "Mudar na sacola" : "Colocar na sacola") + "</span><b>" + brl(p.preco * (q || 0)) + "</b>";
      d.querySelector('[data-g="-1"]').disabled = q < 2; d.querySelector('[data-g="1"]').disabled = q >= MAX;
    }
    function grava(n) {
      if (n) rascunho.itens[p.cod] = n; else delete rascunho.itens[p.cod];
      poe("pedido-rascunho", rascunho); erro = "";
      if (vista === "pedido") { if (!unidades()) { sai = function () { history.back(); }; } else { guardaNome(); var y = scrollY; pinta(); scrollTo(0, y); } }
      else { document.querySelectorAll('[data-q="' + CSS.escape(p.cod) + '"]').forEach(function (e) { e.innerHTML = htmlQtd(p); }); pintaBarra(); }
      history.back();
    }
    c.addEventListener("focus", function () { c.select(); });
    c.addEventListener("input", function () { var n = c.value.replace(/\D/g, ""); if (n !== c.value) c.value = n; q = Math.min(MAX, Number(n) || 0); mostra(); });
    c.addEventListener("keydown", function (ev) { if (ev.key === "Enter") c.blur(); });
    d.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (ev.target === d) return history.back();
      var b = ev.target.closest("[data-g]"), g = b && b.dataset.g;
      if (!b || b.disabled) return;
      if (g === "fecha") history.back();
      else if (g === "tira") grava(0);
      else if (g === "sim") { if (p.casco && !tem && !cascos()) perguntaCasco(p, function () { grava(q); }); else grava(q); }
      else { q = Math.max(1, Math.min(MAX, q + Number(g))); mostra(true); }
    });
    d.addEventListener("cancel", function (ev) { ev.preventDefault(); history.back(); });
    d.addEventListener("close", function () { d.remove(); grande = null; if (sai) sai(); });
    mostra(true); document.body.append(d); d.showModal(); d.querySelector(".fecha").focus({ preventScroll: true });
    history.pushState({ v: vista, g: 1 }, "", "");
  }
  document.addEventListener("click", function (ev) { var e = !ev.target.closest("button, a") && ev.target.closest("[data-abre]"); if (e && porCod[e.dataset.abre]) abre(porCod[e.dataset.abre]); });
  document.addEventListener("keydown", function (ev) { if ((ev.key === "Enter" || ev.key === " ") && ev.target.dataset && ev.target.dataset.abre) { ev.preventDefault(); abre(porCod[ev.target.dataset.abre]); } });
  // arrastar o dedo para a direita volta à página anterior, de qualquer ponto da tela. Se o próprio celular fizer o gesto dele, este não vale
  var puxa = null;
  function rola(n) { for (; n && n.nodeType === 1 && n !== document.body; n = n.parentNode) if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true; return false; }
  function podeVoltar() { return grande || vista !== "lista" && vista !== "feito" && history.state && history.state.v; }
  function solta(el, x, depois) { el.style.transition = "transform .2s ease-out"; el.style.transform = x; setTimeout(function () { if (depois) depois(); el.style.transition = el.style.transform = ""; }, 200); }
  document.addEventListener("touchstart", function (ev) {
    puxa = null;
    if (ev.touches.length !== 1 || !podeVoltar() || document.querySelector("dialog.pergunta") || ev.target.closest("input, textarea") || rola(ev.target)) return;
    var t = ev.touches[0]; puxa = { el: grande || tela, x: t.clientX, y: t.clientY, em: Date.now(), dx: 0, vai: false };
  }, { passive: true });
  document.addEventListener("touchmove", function (ev) {
    if (!puxa) return;
    var t = ev.touches[0], dx = t.clientX - puxa.x, dy = t.clientY - puxa.y;
    if (!puxa.vai) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      if (dx < 0 || Math.abs(dy) * 1.3 > dx) { puxa = null; return; }
      puxa.vai = true; puxa.el.style.transition = "none";
    }
    puxa.dx = Math.max(0, dx);
    if (ev.cancelable) ev.preventDefault();
    puxa.el.style.transform = "translateX(" + puxa.dx + "px)";
  }, { passive: false });
  document.addEventListener("touchend", function () {
    var p = puxa; puxa = null;
    if (!p || !p.vai) return;
    if (p.dx > 90 || p.dx > 35 && p.dx / Math.max(1, Date.now() - p.em) > 0.5) solta(p.el, "translateX(100%)", function () { history.back(); });
    else solta(p.el, "translateX(0)");
  }, { passive: true });
  document.addEventListener("touchcancel", function () { if (puxa && puxa.vai) { puxa.el.style.transition = puxa.el.style.transform = ""; } puxa = null; }, { passive: true });
  // "Vai mais alguma coisa?": um de cada tipo, sorteado a cada vez que a sacola abre (Tálisson, 01/01). Cigarro fica de fora: a lei não deixa oferecer
  var CADA = [/torcida|doritos|cheetos|cebolitos|salgadinho|amendoim|ovinhos/, /\bhalls\b/, /\btrident\b/, /^(?!.*(tonica|coco|15 ?l|20 ?l)).*\bagua\b/, /\bbis\b|chocolate|sonho de valsa|ouro branco/, /\bgelo\b/, /red bull|monster|\btnt\b|energetico/, /coca|guarana|pepsi|fanta|sprite|sukita/], sorte = null;
  function htmlMais() {
    if (!sorte) {
      var usado = {};
      sorte = CADA.map(function (re, n) {
        var g = produtos.filter(function (p) { return re.test(p.acha) && /^(petiscos|agua|outros|energeticos|refri)$/.test(p.tipo) && !p.casco && !usado[p.cod] && !rascunho.itens[p.cod]; }), f = g.filter(function (p) { return p.foto; });
        if (f.length) g = f;
        var p = g[Math.floor(Math.random() * g.length)]; if (p) usado[p.cod] = 1;
        return p && p.cod;
      }).filter(Boolean);
    }
    var l = sorte.filter(function (c) { return porCod[c] && !rascunho.itens[c]; });
    return l.length ? '<h2>Vai mais alguma coisa?</h2><ul class="grade mais">' + l.map(function (c) { return htmlCartao(porCod[c]); }).join("") + "</ul>" : "";
  }
  function htmlObs() { return levar() ? '<label class="campo">Observações<textarea id="obs" rows="3" maxlength="150" placeholder="Ex.: o interfone não funciona, ligue quando chegar">' + esc(rascunho.obs) + "</textarea></label>" : ""; }
  function htmlTotal() { return '<dl class="conta"><div><dt>' + un(unidades()) + "</dt><dd>" + brl(total()) + "</dd></div><div><dt>" + (levar() ? "Entrega" : "Retirada na loja") + "</dt><dd>" + (levar() ? brl(taxa()) : "Grátis") + '</dd></div><div class="t"><dt>Total a pagar</dt><dd>' + brl(total() + taxa()) + "</dd></div></dl>"; }
  // cadastro: celular e senha. O erro entra no próprio formulário, sem apagar o que a pessoa escreveu
  function campo(nome, rotulo, attr, dica) { return '<label class="campo">' + rotulo + '<input name="' + nome + '" ' + attr + ">" + (dica ? "<small>" + dica + "</small>" : "") + "</label>"; }
  var FONE = 'type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="16" placeholder="(88) 99999-9999" required', formConta = "criar";
  function form(tipo, dentro, botao) { return '<form class="fm" data-form="' + tipo + '" novalidate>' + dentro + '<p class="erro" role="alert" hidden></p><button class="outro forte am" type="submit">' + botao + "</button></form>"; }
  function htmlConta() {
    if (conta) {
      var e = conta.endereco;
      return '<h1>Meu perfil</h1><section class="eu"><b>' + esc(conta.nome) + "</b><span>" + foneBonito(conta.fone) + '</span></section><div class="menu">' +
        linha("lugar", "Endereço de entrega", e ? ruaDe(e) + ", " + e.bairro : "Ainda não colocou", 'data-vista="endereco"') + linha("papel", "Meus pedidos", "", 'data-vista="meus"') + linha("lapis", "Mudar o nome", "", 'data-vista="nome"') + linha("sino", "Promoções no celular", avisoLigado ? "Ligadas neste celular" : "Desligadas", 'data-vista="avisos"') + "</div>" + htmlRegras() +
        '<div class="menu">' + linha("sai", "Sair deste celular", "", "data-sair") + '</div><button class="apaga" type="button" data-vista="excluir">Excluir o meu cadastro</button>';
    }
    var abas = '<div class="abas" role="group" aria-label="Cadastro"><button type="button" data-aba="criar" aria-pressed="' + (formConta === "criar") + '">Criar cadastro</button><button type="button" data-aba="entrar" aria-pressed="' + (formConta !== "criar") + '">Já tenho cadastro</button></div>';
    if (formConta === "nova-senha") return "<h1>Nova senha</h1><p class=\"dica\">Peça um código na loja. Ele tem 6 números e vale por 1 hora.</p>" + form("nova-senha", campo("fone", "Celular com DDD", FONE) + campo("codigo", "Código que a loja passou", 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" required') + campo("senha", "Nova senha", 'type="password" autocomplete="new-password" maxlength="60" required', "Pelo menos 6 letras ou números"), "Salvar e entrar") + '<button class="apaga" type="button" data-aba="entrar">Voltar</button>';
    if (formConta === "entrar") return "<h1>Entrar</h1>" + abas + form("entrar", campo("fone", "Celular com DDD", FONE) + campo("senha", "Senha", 'type="password" autocomplete="current-password" maxlength="60" required'), "Entrar") + '<button class="apaga" type="button" data-aba="nova-senha">Esqueci a senha</button>' + htmlRegras();
    return "<h1>Crie o seu cadastro</h1>" + abas + form("criar", campo("nome", "Nome e sobrenome", 'autocomplete="name" autocapitalize="words" maxlength="60" required') + campo("fone", "Celular com DDD", FONE) + campo("nasc", "Data de nascimento", 'type="date" autocomplete="bday" min="1900-01-01" required', "Só para maiores de 18 anos. O documento com foto é conferido na entrega") + campo("senha", "Crie uma senha", 'type="password" autocomplete="new-password" maxlength="60" required', "Pelo menos 6 letras ou números") +
      '<label class="aceite"><input type="checkbox" name="termos"><span>Li e aceito os <a href="/termos">Termos de Uso</a> e a <a href="/privacidade">Política de Privacidade</a></span></label>', "Criar cadastro");
  }
  function linha(d, nome, sub, attr) { return '<button type="button" ' + attr + ">" + svg(d) + "<span><b>" + nome + "</b>" + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</span>" + svg("seta") + "</button>"; }
  function htmlRegras() { return '<p class="regras"><a href="/termos">Termos de Uso</a><a href="/privacidade">Política de Privacidade</a><a ' + zap("Olá! Quero tirar uma dúvida.") + ">WhatsApp da loja</a></p>"; }
  // notificações: no iPhone o navegador só deixa depois de pôr o aplicativo na Tela de Início
  var IPHONE = /iPhone|iPad|iPod/.test(navigator.userAgent), avisoLigado = false;
  function podeAvisar() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
  function htmlAvisos() {
    var t = '<section class="vai sino">' + svg("sino") + "<h1>Receba as promoções</h1><p>Avisamos neste celular quando tiver oferta na Sertão Beer. Você desliga quando quiser.</p></section>", nao = '<button class="apaga" type="button" data-pula>' + (depois ? "Agora não" : "Voltar") + "</button>";
    if (avisoLigado) return t + '<p class="dica c">As promoções estão ligadas neste celular.</p><button class="outro" type="button" data-avisa="nao">Desligar as promoções</button>' + nao;
    if (!podeAvisar()) return t + (IPHONE ? '<h2>No iPhone, primeiro ponha o aplicativo na tela</h2><ol class="passos"><li>Abra esta página no Safari e toque em <b>Compartilhar</b></li><li>Toque em <b>Adicionar à Tela de Início</b></li><li>Abra o aplicativo pelo ícone novo, entre com o seu celular e senha e ative as promoções no Perfil</li></ol>' : '<p class="dica c">Este navegador não aceita notificações. No Android, abra pelo Chrome.</p>') + nao;
    if (Notification.permission === "denied") return t + '<p class="dica c">As notificações estão bloqueadas neste celular. Libere nos ajustes do navegador e volte aqui.</p>' + nao;
    return t + '<button class="outro forte am" type="button" data-avisa="sim">Ativar notificações</button>' + nao;
  }
  function inscricao() { return navigator.serviceWorker.getRegistration("/pedido").then(function (g) { return g && /sw-cliente/.test((g.active || g.waiting || g.installing || {}).scriptURL || "") ? g.pushManager.getSubscription() : null; }); }
  function bytes(k) { return Uint8Array.from(atob(k.replace(/-/g, "+").replace(/_/g, "/")), function (c) { return c.charCodeAt(0); }); }
  function ligaAvisos(b) {
    b.disabled = true; b.textContent = "Ativando";
    // a permissão é pedida já no toque: o iPhone recusa se vier depois de esperar a internet
    Promise.resolve(Notification.requestPermission()).then(function (p) {
      if (p !== "granted") return pinta();
      return Promise.all([navigator.serviceWorker.register("/sw-cliente.js", { scope: "/pedido" }), conversa("POST", "conta", { acao: "avisos" })]).then(function (x) {
        return pronto(x[0]).then(function () { return x[0].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(x[1].chave) }); });
      }).then(function (s) { return conversa("POST", "conta", { acao: "avisos", inscricao: s.toJSON() }); }).then(function () { avisoLigado = true; segue(); });
    }).catch(function (e) { pinta(); alerta(e.status ? frase(e) : "Não consegui ativar as notificações. Tente de novo mais tarde no Perfil."); });
  }
  function pronto(g) { return new Promise(function (ok) { var w = g.installing || g.waiting; if (g.active || !w) return ok(); w.addEventListener("statechange", function () { if (g.active) ok(); }); }); }
  function desligaAvisos(b) {
    b.disabled = true;
    inscricao().then(function (s) { return s && conversa("POST", "conta", { acao: "avisos-nao", endpoint: s.endpoint }).then(function () { return s.unsubscribe(); }); }).then(function () { avisoLigado = false; pinta(); }, function (e) { pinta(); alerta(frase(e)); });
  }
  // para onde ir depois do cadastro e da tela de promoções
  function segue() {
    var p = depois === "pedido" && unidades() ? (levar() && !conta.endereco ? "endereco" : "pedido") : depois === "novo" ? "lista" : "conta";
    if (p !== "endereco") depois = "";
    history.replaceState({ v: p }, "", ""); vai(p, true);
  }
  function htmlEndereco() {
    var e = conta.endereco || {}, v = function (c) { return 'value="' + esc(e[c] || "") + '" '; };
    return "<h1>Endereço de entrega</h1>" + form("endereco", campo("rua", "Rua", v("rua") + 'autocomplete="address-line1" autocapitalize="words" maxlength="90" required') + '<div class="dois">' + campo("numero", "Número", v("numero") + 'autocomplete="off" maxlength="12" placeholder="Ou S/N" required') + campo("bairro", "Bairro", v("bairro") + 'autocomplete="address-level3" autocapitalize="words" maxlength="50" required') + "</div>" +
      campo("complemento", "Complemento", v("complemento") + 'autocomplete="address-line2" maxlength="60" placeholder="Apartamento, bloco, casa dos fundos"') + campo("referencia", "Ponto de referência", v("referencia") + 'autocomplete="off" maxlength="90" placeholder="Ex.: em frente à farmácia"') + '<p class="dica">Entregamos em ' + esc(entrega ? entrega.cidade : "Crateús") + ", em todos os bairros.</p>", "Salvar endereço");
  }
  // linha do tempo do pedido: onde está agora fica em destaque
  function hora(ms) { return ms ? new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Fortaleza" }) : ""; }
  // v2027.01.01zu: a loja confirmou o pagamento, inteiro ou uma parte
  function htmlPago(p) {
    return p.pago ? '<p class="pago" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg><b>Pagamento confirmado</b></p>' : p.pagou ? '<p class="pago p" role="status"><span><b>Recebemos ' + brl(p.pagou) + "</b>Falta " + brl(p.centavos - p.pagou) + "</span></p>" : "";
  }
  function htmlPassos(p) {
    if (p.estado === "cancelado" || p.estado === "voltou") return '<p class="est cancelado">' + (p.euCancelei ? "Cancelado por você" : ESTADO[p.estado]) + "</p>";
    var l = p.entrega ? [["Pedido aceito", "A loja está separando", p.em.slice(11, 16)], ["Com o motoqueiro", (p.moto || "O motoqueiro") + " está com o seu pedido", ""], ["Motoqueiro em rota", (p.moto || "O motoqueiro") + " está indo até você", hora(p.saiu)], ["Entregue", "", hora(p.chegou)]] : [["Pedido aceito", p.pago ? "Retire no caixa" : "Dirija-se ao caixa para pagar e retirar", p.em.slice(11, 16)], ["Finalizado", "", ""]], fim = p.passo === l.length - 1;
    return htmlPago(p) + '<ol class="anda">' + l.map(function (x, n) { var c = n < p.passo || fim ? "ok" : n === p.passo ? "ja" : ""; return '<li class="' + c + '"' + (n === p.passo ? ' aria-current="step"' : "") + "><i></i><span><b>" + x[0] + "</b>" + (n === p.passo && x[1] ? "<small>" + esc(x[1]) + "</small>" : "") + "</span>" + (n <= p.passo && x[2] ? "<time>" + x[2] + "</time>" : "") + "</li>"; }).join("") + "</ol>";
  }
  function htmlMudou(p) {
    if (!p.mudou || p.estado === "cancelado") return "";
    return '<div class="mudou" role="status"><b>A loja mudou o seu pedido</b>' + p.mudou.map(function (x) { var n = esc(nomeDe(x)); return "<p>" + (x[3] === 0 ? n + ": não tem agora e saiu do pedido" : x[3] < x[2] ? n + ": você pediu " + x[2] + ", só tem " + x[3] : x[2] ? n + ": agora são " + x[3] : n + ": entrou no pedido, " + x[3]) + ".</p>"; }).join("") + "<p><b>Novo total: " + brl(p.centavos) + "</b></p></div>";
  }
  // enquanto o pedido está andando e a tela está aberta, pergunta de 20 em 20 segundos
  function acompanha() {
    if (document.hidden) return;
    if (vista === "feito" && feito && feito.chave) {
      var f = feito;
      return conversa("GET", "andamento?chave=" + f.chave).then(function (r) {
        var p = r.pedido, igual = JSON.stringify(p);
        if (feito !== f || igual === f.visto) return;
        f.visto = igual; f.p = p; f.numero = p.numero; f.centavos = p.centavos; f.chave = p.chave; f.pode = p.pode;
        f.itens = p.itens.map(function (i, n) { return [nomeDe(i), i[2], r.pedido.valores[n]]; }); f.cods = p.itens.map(function (i) { return i[0]; });
        if (f.cascos && !p.cascos) f.cascos = null; else if (p.cascos) f.cascos = { n: p.cascos.split(" e ").reduce(function (s, x) { return s + parseInt(x, 10); }, 0), txt: p.cascos };
        poe("pedido-feito", f);
        if (vista === "feito") { var y = scrollY; pinta(); scrollTo(0, y); }
      }, function () {});
    }
    if (vista === "meus" && conta && meus && meus.some(function (p) { return /^(preparo|rota)$/.test(p.estado); })) return conversa("GET", "meus").then(function (r) {
      if (vista !== "meus" || JSON.stringify(r.pedidos) === JSON.stringify(meus)) return;
      meus = r.pedidos; var y = scrollY; pinta(); scrollTo(0, y);
    }, function () {});
  }
  setInterval(acompanha, 20000);
  document.addEventListener("visibilitychange", acompanha);
  var ESTADO = { recebido: "Recebido pela loja", preparo: "Em preparo", fim: "Finalizado", rota: "Saiu para entrega", entregue: "Entregue", voltou: "Voltou para a loja", cancelado: "Cancelado" };
  function nomeDe(i) { return porCod[i[0]] ? porCod[i[0]].nome : F.ficha(i[0], i[1]).nome; }
  // v2027.01.02e: cancelar o próprio pedido, enquanto a loja não começou a atender. O 1º toque só pergunta
  var cancela = 0, cancelando = false;
  function htmlCancela(n) {
    return cancela !== n ? '<button class="apaga" type="button" data-cancela="' + n + '">Cancelar pedido</button>' : '<div class="mudou cancela" role="alert"><b>Cancelar o pedido ' + n + '?</b><p>A loja é avisada na hora.</p><div><button type="button" data-cancela="0">Não cancelar</button><button type="button" class="p" data-cancelasim="' + n + '"' + (cancelando ? " disabled" : "") + ">" + (cancelando ? "Cancelando" : "Sim, cancelar") + "</button></div></div>";
  }
  function mandaCancelar(n) {
    if (cancelando) return;
    var f = vista === "feito" ? feito : null, v = vista;
    cancelando = true; erro = ""; pinta();
    conversa("POST", "cancelar", f ? { chave: f.chave } : { numero: n }).then(function () {
      cancelando = false; cancela = 0;
      if (feito && feito.numero === n) { feito.pode = false; feito.p = Object.assign({}, feito.p, { estado: "cancelado", euCancelei: true }); feito.visto = ""; poe("pedido-feito", f ? feito : null); if (!f) feito = null; }
      if (meus) meus.forEach(function (p) { if (p.numero === n) { p.estado = "cancelado"; p.euCancelei = true; p.pode = false; delete p.confirma; delete p.cascos; } });
      if (vista === v) { pinta(); if (f) scrollTo(0, 0); }
    }, function (e) { cancelando = false; cancela = 0; falha(frase(e)); if (v === "feito") acompanha(); });
  }
  function htmlMeus() {
    if (!conta) return '<h1>Meus pedidos</h1><p class="aviso">Entre para ver os seus pedidos.</p><button class="outro forte am" type="button" data-conta="entrar">Entrar ou criar cadastro</button>';
    if (!meus) return '<h1>Meus pedidos</h1><p class="aviso">Carregando</p>';
    if (!meus.length) return '<h1>Meus pedidos</h1><p class="aviso">Você ainda não fez nenhum pedido com este cadastro.</p>';
    return "<h1>Meus pedidos</h1>" + (erro ? '<p class="erro" role="alert">' + esc(erro) + "</p>" : "") + meus.map(function (p, n) {
      var q = p.em.slice(8, 10) + "/" + p.em.slice(5, 7) + ", " + p.em.slice(11, 16);
      return '<article class="ped"><header><b>' + "Pedido " + p.numero + (p.entrega ? ", entrega" : ", retirada") + "</b><span>" + q + '</span></header>' + htmlPassos(p) + htmlMudou(p) + (p.confirma ? '<p class="cod">Código de entrega <strong>' + p.confirma + "</strong><br>Dia e ano do seu nascimento</p>" : "") + (p.cascos ? "<p><b>Separe os cascos:</b> " + esc(p.cascos) + "</p>" : "") + "<p>" + p.itens.map(function (i) { return i[2] + " x " + esc(nomeDe(i)); }).join("<br>") + "</p><footer><b>" + brl(p.centavos) + "</b><span>" + esc(p.forma) + '</span><button type="button" data-denovo-ped="' + n + '">Pedir de novo</button></footer>' + zapPedido({ numero: p.numero, nome: conta.nome, entrega: p.entrega, itens: p.itens.map(function (i) { return [nomeDe(i), i[2]]; }), centavos: p.centavos, forma: p.forma }, "zap") + (p.pode ? htmlCancela(p.numero) : "") + "</article>";
    }).join("");
  }
  function arruma(l) {
    porCod = {}; marca = "";
    produtos = l.map(function (x) {
      var f = F.ficha(x[0], x[1]);
      var t = F.tipoM(f);
      // a marca sai do nome; cigarro fica sem (propaganda de cigarro é proibida)
      var m = t === "tabacaria" ? "" : M.de(f.nome) || M.de(x[1]);
      return (porCod[x[0]] = { cod: x[0], nome: f.nome, preco: x[2], casco: x[3] || "", tipo: t, foto: f.foto, grande: f.grande, acha: f.acha + " " + limpo(m), marca: m });
    }).sort(function (a, b) { return b.foto - a.foto || a.nome.localeCompare(b.nome, "pt-BR"); });
  }
  // v2027.01.01ze: só o "+" sobre a foto; com quantidade vira "menos, número, mais" numa peça só. Na sacola, o último vira lixeira
  function htmlQtd(p) {
    var q = rascunho.itens[p.cod] || 0, c = ' data-cod="' + esc(p.cod) + '"', tira = q === 1 && vista === "pedido";
    return (q ? '<button type="button" data-mais="-1"' + c + ' aria-label="' + (tira ? "Tirar " : "Um a menos de ") + esc(p.nome) + '">' + svg(tira ? "lixo" : "menos") + "</button><output>" + q + "</output>" : "") + '<button type="button" data-mais="1"' + c + ' class="' + (q ? "tem" : "poe") + '"' + (q >= MAX ? " disabled" : "") + ' aria-label="' + (q ? "Mais um de " : "Adicionar ") + esc(p.nome) + '">' + svg("mais") + "</button>";
  }
  // cartão da lista: foto, nome, preço e Adicionar
  // floquinho: toda cerveja da loja sai gelada (Tálisson, 01/01)
  // selo das garrafas retornáveis (Tálisson, 01/01), a mesma marca que pede o casco
  function retorna(p) { return p.casco ? '<span class="volta">' + svg("troca") + "Retornável</span>" : ""; }
  function gelada(p) { return p.tipo === "cervejas" ? '<small class="gelo">' + svg("gelo") + "Cerveja gelada</small>" : ""; }
  function abreGrande(p) { return F.html(p.cod, p).replace('<span class="foto"', '<span class="foto" role="button" tabindex="0" data-abre="' + esc(p.cod) + '" aria-label="Ver ' + esc(p.nome) + ' maior"'); }
  function htmlCartao(p) {
    return "<li>" + abreGrande(p) + '<span class="nome" data-abre="' + esc(p.cod) + '">' + esc(p.nome) + gelada(p) + retorna(p) + "</span><span class=\"pe\"><b>" + brl(p.preco) + '</b><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></span></li>";
  }
  // v2027.01.02r: lista em dupla (2A, escolhida pelo Tálisson em 02/01): foto à esquerda, nome em destaque e o tamanho na linha de baixo
  function htmlItem(p) {
    var h = abreGrande(p), t = /^(.*\S)\s+(\d[\d.,]*)\s?(ml|l|kg|g)$/i.exec(p.nome);
    return "<li>" + (p.grande ? h.replace("/pedido-fotos/", "/pedido-fotos/g/") : h) + '<span class="nome" data-abre="' + esc(p.cod) + '"><span class="n">' + esc(t ? t[1] : p.nome) + "</span>" + (t ? '<span class="ml"> ' + t[2] + " " + t[3] + "</span>" : "") + gelada(p).replace("Cerveja gelada", "Gelada") + retorna(p) +
      '</span><span class="pe"><b>' + brl(p.preco) + '</b><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></span></li>";
  }
  function htmlLinha(p) {
    return "<li>" + abreGrande(p) + '<span class="nome" data-abre="' + esc(p.cod) + '">' + esc(p.nome) + gelada(p) + retorna(p) + "<b>" + brl(p.preco) + '</b></span><span class="qtd" data-q="' + esc(p.cod) + '">' + htmlQtd(p) + "</span></li>";
  }
  // logomarcas da categoria aberta: da marca com mais produtos para a com menos, e as sem logomarca no fim. Um toque mostra só ela; outro toque volta
  function htmlMarcas() {
    var n = {};
    produtos.forEach(function (p) { if (p.tipo === tipo && p.marca) n[p.marca] = (n[p.marca] || 0) + 1; });
    var l = Object.keys(n).sort(function (a, b) { return M.logo(b) - M.logo(a) || n[b] - n[a] || M.ordem.indexOf(a) - M.ordem.indexOf(b); });
    return l.length < 2 ? "" : '<div class="marcas" role="group" aria-label="Marcas">' + l.map(function (m) { return '<button type="button" data-marca="' + esc(m) + '" aria-pressed="' + (marca === m) + '">' + M.html(m) + "</button>"; }).join("") + "</div>";
  }
  function htmlProdutos() {
    var ps = limpo(busca).trim().split(/\s+/).filter(Boolean);
    var l = produtos.filter(function (p) { return ps.length ? ps.every(function (x) { return p.acha.indexOf(x) >= 0; }) : !tipo || p.tipo === tipo && (!marca || p.marca === marca); });
    if (!l.length) return '<p class="aviso">Não achei esse produto. Pergunte no caixa.</p>';
    return TIPOS.map(function (t) {
      var d = l.filter(function (p) { return p.tipo === t[0]; });
      return d.length ? "<h2>" + t[1] + "</h2>" + (!ps.length && tipo === t[0] ? htmlMarcas() : "") + '<ul class="grade linhas">' + d.map(htmlItem).join("") + "</ul>" : "";
    }).join("") + '<p class="lei">Bebida alcoólica e cigarro: venda proibida para menores de 18 anos.</p>';
  }
  function htmlTipos() {
    return [["", "Todos"]].concat(TIPOS.filter(function (t) { return produtos.some(function (p) { return p.tipo === t[0]; }); })).map(function (t) { return '<button type="button" data-tipo="' + t[0] + '" aria-pressed="' + (!busca.trim() && tipo === t[0]) + '"><img src="/pedido-fotos/cat/' + (t[0] || "todos") + '.webp" alt="" width="150" height="120"><span>' + t[1] + "</span></button>"; }).join("");
  }
  function pintaBarra() {
    var n = unidades();
    barra.hidden = !(n && /^(lista|pedido|meus)$/.test(vista) || vista === "conta" && conta && n);
    nav.hidden = vista === "pedido" || vista === "endereco" || vista === "nome" || vista === "excluir" || vista === "avisos" || vista === "conta" && !conta && !!depois;
    nav.innerHTML = "<div>" + [["lista", "casa", "Início"], ["meus", "papel", "Pedidos"], ["conta", "pessoa", conta ? "Perfil" : "Entrar"]].map(function (x) { return '<button type="button" data-vista="' + x[0] + '"' + (vista === x[0] || vista === "feito" && x[0] === "lista" ? ' aria-current="page"' : "") + ">" + svg(x[1]) + "<span>" + x[2] + "</span></button>"; }).join("") + "</div>";
    document.body.dataset.pe = (barra.hidden ? "" : "b") + (nav.hidden ? "" : "n");
    if (barra.hidden) return;
    if (vista !== "pedido") { barra.innerHTML = '<div><button class="sacola" type="button" data-ver><i>' + n + "</i><span>Ver sacola</span><b>" + brl(total()) + "</b></button></div>"; return; }
    barra.innerHTML = '<div><div class="soma"><span>Total' + (levar() ? " com entrega" : "") + "</span><b>" + brl(total() + taxa()) + "</b></div>" + '<button class="envia" type="button" data-manda' + (mandando || !loja ? " disabled" : "") + ">" + (mandando ? "Enviando" : rascunho.antes ? "Enviar de novo" : "Enviar pedido") + "</button>" + "</div>";
  }
  function pinta() {
    var lj = document.getElementById("loja"); lj.hidden = false; lj.textContent = loja ? "Loja aberta" : "Loja fechada"; lj.className = loja ? "" : "f";
    // telas sem o menu de baixo ganham a seta de voltar no alto, sempre à vista
    var so = /^(pedido|endereco|nome|excluir)$/.test(vista) || vista === "conta" && !conta && !!depois;
    document.getElementById("volta").hidden = !so; document.body.classList.toggle("so", so); document.body.classList.toggle("vitrine", vista === "lista");
    var fe = loja ? "" : '<p class="fechada"><b>A loja está fechada agora.</b> ' + (vista === "pedido" ? "A sacola fica guardada por 3 horas neste celular." : "Você pode olhar os produtos e os preços.") + "</p>";
    document.getElementById("sub").textContent = vista === "feito" ? (feito.mudou ? "pedido alterado" : "pedido enviado") : rascunho.antes ? "alterando o pedido" : vista === "pedido" ? "sua sacola" : conta ? "olá, " + conta.nome.split(" ")[0] : "faça seu pedido";
    var e = erro ? '<p class="erro" role="alert">' + esc(erro) + "</p>" : "";
    // alterando: o pedido já enviado continua valendo até tocar em Enviar de novo
    var m = rascunho.antes && vista !== "feito" ? '<div class="altera"><p>' + (aviso ? "<b>" + esc(aviso) + "</b> " : "") + 'O pedido que você já enviou vale até você tocar em Enviar de novo.</p><button type="button" data-desiste>Não quero mais alterar</button></div>' : "";
    if (vista === "lista") tela.innerHTML = '<div class="acha"><div><span class="selo" role="img" aria-label="Sertão Beer"></span><input id="busca" type="search" autocomplete="off" enterkeyhint="search" aria-label="Procurar produto" placeholder="Procurar produto" value="' + esc(busca) + '"><i class="lj' + (loja ? "" : " f") + '">' + (loja ? "Loja aberta" : "Loja fechada") + '</i></div><div class="tipos">' + htmlTipos() + "</div></div>" + m + e + fe + '<div id="produtos">' + htmlProdutos() + "</div>";
    else if (vista === "pedido") tela.innerHTML = '<h1>' + (rascunho.antes ? "Altere seu pedido" : "Sua sacola") + "</h1>" + fe + m + '<ul class="lista">' + noPedido().map(function (x) { return htmlLinha(x[0]); }).join("") + "</ul>" + '<button class="maisum" type="button" data-volta>' + svg("mais") + 'Colocar outro produto</button>' + htmlMais() + htmlCascos() + htmlReceber() + (conta || levar() ? "" : '<label class="campo">Seu nome<input id="nome" autocomplete="given-name" autocapitalize="words" enterkeyhint="done" maxlength="24" placeholder="Ex.: João" value="' + esc(rascunho.nome) + '"></label><label class="campo">Seu celular com DDD<input id="fone" ' + FONE + ' enterkeyhint="done" value="' + esc(rascunho.fone) + '"><small>A loja só usa para falar com você sobre o pedido.</small></label><button class="apaga" type="button" data-conta="criar">Criar cadastro e salvar os meus dados</button>') + htmlPagar() + htmlObs() + htmlTotal() + e + '<p class="lei">Venda proibida para menores de 18 anos. Apresente um documento com foto na ' + (levar() ? "entrega" : "retirada") + '.</p><p class="lei">A loja só recebe o seu pedido depois que você tocar em Enviar ' + (rascunho.antes ? "de novo" : "pedido") + ".</p>";
    else if (vista === "conta") tela.innerHTML = htmlConta();
    else if (vista === "endereco") tela.innerHTML = htmlEndereco();
    else if (vista === "nome") tela.innerHTML = "<h1>Mudar o nome</h1>" + form("nome", campo("nome", "Nome e sobrenome", 'value="' + esc(conta.nome) + '" autocomplete="name" autocapitalize="words" maxlength="60" required'), "Salvar");
    else if (vista === "excluir") tela.innerHTML = '<h1>Excluir o meu cadastro</h1><p>O seu nome, celular, data de nascimento e endereço são apagados agora e não voltam. Os pedidos antigos ficam sem o seu nome.</p>' + form("excluir", campo("senha", "Confirme com a sua senha", 'type="password" autocomplete="current-password" maxlength="60" required'), "Excluir o cadastro");
    else if (vista === "avisos") tela.innerHTML = htmlAvisos();
    else if (vista === "meus") tela.innerHTML = htmlMeus();
    else tela.innerHTML = feito.p && feito.p.estado === "cancelado" ? '<section class="vai canc" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7"/></svg><h1>Pedido cancelado</h1><p>' + (feito.p.euCancelei ? "A loja já foi avisada. Você não paga nada." : "Fale com a loja para saber o motivo.") + "</p></section>" + zapFeito() + "<h2>" + (feito.numero ? "Pedido " + feito.numero : "Seu pedido") + '</h2><ul class="resumo">' + feito.itens.map(function (i) { return "<li><span>" + i[1] + " x " + esc(i[0]) + "</span><b>" + brl(i[2]) + "</b></li>"; }).join("") + '</ul><button class="outro forte" type="button" data-outro>Fazer outro pedido</button>' : (feito.entrega ? '<section class="vai" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3L16.5 9"/></svg><h1>Pedido aceito</h1><p>Vamos levar em</p><strong class="m">' + esc(ruaDe(feito.entrega)) + "</strong><p>" + esc(restoDe(feito.entrega)) + '</p></section><section class="confirma"><p><b>Código de entrega</b>É o dia e o ano do seu nascimento. Diga ao motoqueiro quando ele chegar.</p><div>' + String(feito.confirma || "").split("").map(function (x) { return "<i>" + x + "</i>"; }).join("") + "</div></section>" + zapFeito() : '<section class="vai" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3L16.5 9"/></svg><h1>Dirija-se ao caixa</h1><p>Diga o seu nome:</p><strong>' + esc(feito.nome) + "</strong></section>" + zapFeito() + "<h2>Endereço da loja</h2>" + htmlLoja()) + (feito.cascos ? '<section class="casco"><h2>Separe ' + qtosCascos(feito.cascos.n) + "</h2><p>" + esc(feito.cascos.txt) + ". " + (feito.entrega ? "Entregue ao motoqueiro quando ele chegar." : "Entregue no caixa.") + "</p></section>" : "") + '<h2>' + (feito.numero ? "Pedido " + feito.numero : "Seu pedido") + "</h2>" + (feito.p ? htmlPassos(feito.p) + htmlMudou(feito.p) : "") + '<ul class="resumo">' + feito.itens.map(function (i) { return "<li><span>" + i[1] + " x " + esc(i[0]) + "</span><b>" + brl(i[2]) + "</b></li>"; }).join("") + (feito.entrega ? "<li><span>Entrega</span><b>" + brl(feito.taxa) + "</b></li>" : "") + '<li class="total"><span>Total, ' + esc(feito.forma) + "</span><b>" + brl(feito.centavos) + '</b></li></ul>' + e + (feito.chave && feito.pode !== false ? '<button class="outro forte" type="button" data-altera' + (abrindo ? " disabled" : "") + ">" + svg("lapis") + (abrindo ? "Abrindo o pedido" : "Alterar pedido") + '</button><p class="lei">Faltou algum produto na loja ou mudou de ideia? Altere e envie de novo.' + (feito.entrega || feito.p && feito.p.pago ? "" : " O pagamento e a retirada são no caixa.") + "</p>" + (feito.numero ? htmlCancela(feito.numero) : "") : '<p class="lei">' + (feito.entrega ? "" : feito.p && feito.p.pago ? "A retirada é no caixa. " : "O pagamento e a retirada são no caixa. ") + 'Quer mudar alguma coisa? Fale com a loja.</p>') + '<button class="outro" type="button" data-outro>Fazer outro pedido</button>';
    pintaBarra();
  }
  function vai(v, semHistorico) {
    if (v === "pedido" && vista === "lista") sorte = null;
    vista = v; erro = ""; if (v === "feito") setTimeout(acompanha, 400);
    if (v === "meus" && conta) { meus = null; conversa("GET", "meus").then(function (r) { meus = r.pedidos; if (vista === "meus") pinta(); }, function (e) { if (e.status === 401) { conta = null; meus = null; } if (vista === "meus") { if (e.status === 401) pinta(); else tela.innerHTML = '<h1>Meus pedidos</h1><p class="aviso">' + esc(frase(e)) + "</p>"; } }); }
    if (!semHistorico && v !== "lista" && v !== "feito") history.pushState({ v: v }, "", "");
    pinta(); scrollTo(0, 0);
  }
  function falha(t, foco) { erro = t; pinta(); var e = foco ? document.getElementById(foco) : null; if (e) e.focus(); var m = document.querySelector(".erro"); if (m) m.scrollIntoView({ block: "center" }); }
  function conversa(met, qual, corpo) { return pede(met, corpo, null, "/" + qual); }
  function pede(met, corpo, altera, sub) {
    return fetch("/api/pedido" + (sub || "") + (altera ? "?altera=" + altera : ""), { method: met, headers: { "Content-Type": "application/json" }, body: corpo ? JSON.stringify(corpo) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; var e = new Error(j.erro || ""); e.status = r.status; throw e; });
    });
  }
  function frase(e) { return e.status && e.status < 500 || e.status === 503 ? e.message.charAt(0).toUpperCase() + e.message.slice(1) + "." : "Sem internet ou o site não respondeu. Tente de novo ou vá ao caixa."; }
  function busque(altera) {
    return pede("GET", null, altera).then(function (r) {
      arruma(r.produtos);
      entrega = r.entrega || null; loja = r.loja !== false;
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
      n.nome = f.nome.replace(/ \d+$/, ""); n.fone = f.fone || ""; n.forma = f.forma; n.antes = f; if (f.entrega) { n.modo = "entrega"; n.obs = f.obs || ""; n.troco = f.troco || ""; }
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
    return f && f.forma === forma && !!f.entrega === levar() && (!levar() || JSON.stringify(f.entrega) === JSON.stringify(conta && conta.endereco) && (f.obs || "") === rascunho.obs.trim() && (f.troco || "") === rascunho.troco) && f.nome.replace(/ \d+$/, "").toLowerCase() === rascunho.nome.toLowerCase() && l.length === f.cods.length && l.every(function (x) { var i = f.cods.indexOf(x[0].cod); return i >= 0 && f.itens[i][1] === x[1]; });
  }
  var FUMO = /\b(cigarros?|palheiros?|charutos?|tabaco|fumo)\b/;
  function manda() {
    if (mandando) return;
    var cn = document.getElementById("nome");
    rascunho.nome = cn ? cn.value.trim() : conta ? conta.nome.slice(0, 24).trim() : rascunho.nome;
    if (levar() && !conta) { formConta = "criar"; depois = "pedido"; return vai("conta"); }
    if (levar() && !conta.endereco) { depois = "pedido"; return vai("endereco"); }
    if (rascunho.nome.replace(/[^\p{L}]/gu, "").length < 2) return falha("Escreva o seu nome para o caixa achar o pedido.", "nome");
    var cf = document.getElementById("fone"), fone = conta ? conta.fone : (rascunho.fone = cf ? cf.value.trim() : rascunho.fone).replace(/\D/g, "").replace(/^55(?=\d{11}$)/, "");
    if (!/^[1-9][1-9]9\d{8}$/.test(fone)) return falha("Escreva o seu celular com o DDD, para a loja poder falar com você.", "fone");
    var l = noPedido(), c = total() + taxa(), forma = rascunho.forma, ent = levar() ? conta.endereco : null, tr = ent && forma === "Dinheiro" ? Math.round(Number(rascunho.troco.replace(/[^\d,.]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", ".")) * 100) || 0 : 0;
    if (!forma) return falha("Escolha como vai pagar.");
    var k = cascos();
    if (k && rascunho.tem !== k.n) return falha("Marque que você tem " + qtosCascos(k.n) + ", ou tire a cerveja retornável do pedido.", "casco");
    if (ent && l.some(function (x) { return FUMO.test(x[0].acha); })) return falha("Cigarro é só para retirada na loja. Tire do pedido ou escolha retirada.");
    if (tr && tr < c) return falha("O valor para o troco é menor que o total.", "troco");
    if (mesmo(l, forma) && (conta || (rascunho.antes.fone || "") === fone)) return falha("Você ainda não mudou nada no pedido.");
    var antes = rascunho.antes;
    mandando = true; erro = ""; pinta();
    pede("POST", { chave: rascunho.chave, troca: antes ? antes.chave : undefined, nome: rascunho.nome, fone: conta ? undefined : fone, forma: forma, centavos: c, entrega: !!ent, obs: ent ? rascunho.obs : undefined, troco: tr || undefined, cascos: k ? k.n : undefined, itens: l.map(function (x) { return [x[0].cod, x[1]]; }) }).then(function (r) {
      feito = { fone: fone, numero: r.numero, nome: r.nome, centavos: r.centavos, forma: forma, itens: l.map(function (x) { return [x[0].nome, x[1], x[0].preco * x[1]]; }), cods: l.map(function (x) { return x[0].cod; }), chave: rascunho.chave, mudou: !!antes, entrega: ent, taxa: ent ? entrega.taxa : 0, confirma: r.confirma, obs: rascunho.obs.trim(), troco: rascunho.troco, cascos: k };
      mandando = false; aviso = ""; rascunho = novo(); poe("pedido-rascunho", null); poe("pedido-feito", feito);
      history.replaceState(null, "", ""); vai("feito", true);
    }, function (e) {
      mandando = false;
      if (e.status === 401) { conta = null; formConta = "entrar"; depois = "pedido"; return vai("conta"); }
      // preço ou produto mudou, ou a loja fechou: busca a lista de novo e mostra o total certo antes de a pessoa confirmar
      if (e.status === 409 || e.status === 423) return busque().then(function (ok) { if (ok) { if (!noPedido().length) vista = "lista"; falha(frase(e)); } }, function () { falha(frase(e)); });
      falha(frase(e));
    });
  }
  function guardaNome() { ["nome", "fone"].forEach(function (k) { var n = document.getElementById(k); if (n) rascunho[k] = n.value; }); }
  function mudaPagar(foco) {
    guardaNome();
    erro = ""; poe("pedido-rascunho", rascunho); pinta();
    var f = document.querySelector(foco); if (f) f.focus({ preventScroll: true });
  }
  function soma(x) {
    var novo = !rascunho.itens[x.cod], q = Math.min(MAX, (rascunho.itens[x.cod] || 0) + Number(x.mais));
    if (q > 0) rascunho.itens[x.cod] = q; else delete rascunho.itens[x.cod];
    poe("pedido-rascunho", rascunho);
    if (vista === "pedido" && q <= 0) { if (!unidades()) return history.back(); return pinta(); }
    // sugestão escolhida na sacola: sobe para a lista do pedido
    if (vista === "pedido" && novo) { guardaNome(); var ul = document.querySelector(".grade.mais"), sl = ul && ul.scrollLeft, sy = scrollY; pinta(); ul = document.querySelector(".grade.mais"); if (ul) ul.scrollLeft = sl; scrollTo(0, sy + document.querySelector(".lista").lastChild.offsetHeight); return; }
    var c = document.querySelector('[data-q="' + CSS.escape(x.cod) + '"]'); c.innerHTML = htmlQtd(porCod[x.cod]);
    var f = c.querySelector('[data-mais="' + x.mais + '"]') || c.querySelector("button"); if (f) f.focus({ preventScroll: true });
    pintaBarra();
    // na sacola, o total de cascos acompanha a quantidade
    if (vista === "pedido" && porCod[x.cod].casco) { guardaNome(); document.querySelector(".casco").outerHTML = htmlCascos(); }
  }
  document.addEventListener("change", function (ev) { if (ev.target.id === "casco") { rascunho.tem = ev.target.checked ? cascos().n : 0; poe("pedido-rascunho", rascunho); if (ev.target.checked && /cascos? vazi/.test(erro)) { erro = ""; var v = document.querySelector(".erro"); if (v) v.remove(); } } });
  document.addEventListener("click", function (ev) {
    var b = ev.target.closest("button"), x = b && b.dataset;
    if (!b || b.disabled) return;
    if (x.vista) { depois = vista === "pedido" ? "pedido" : ""; if (x.vista === "conta") formConta = "entrar"; if (x.vista === vista) return scrollTo(0, 0); if (x.vista === "lista" && feito) { if (vista !== "feito") return vai("feito", true); feito = null; poe("pedido-feito", null); } return vai(x.vista); }
    if (x.conta) { formConta = x.conta; depois = vista === "pedido" ? "pedido" : ""; return vai("conta"); }
    if (x.avisa === "sim") return ligaAvisos(b);
    if (x.avisa === "nao") return desligaAvisos(b);
    if (x.pula !== undefined) return depois ? segue() : history.back();
    if (x.aba) { formConta = x.aba; return pinta(); }
    if (x.modo) { rascunho.modo = x.modo; return mudaPagar('[data-modo="' + x.modo + '"]'); }
    if (x.sair !== undefined) { b.disabled = true; return void (avisoLigado ? inscricao().then(function (s) { return s && conversa("POST", "conta", { acao: "avisos-nao", endpoint: s.endpoint }).then(function () { return s.unsubscribe(); }); }).catch(function () {}) : Promise.resolve()).then(function () { avisoLigado = false; return conversa("POST", "conta", { acao: "sair" }); }).then(function () { conta = null; meus = null; formConta = "entrar"; rascunho.modo = "retirada"; pinta(); }, function (e) { b.disabled = false; alerta(frase(e)); }); }
    if (x.denovoPed) { var pd = meus[Number(x.denovoPed)], fal = []; rascunho = novo(); feito = null; poe("pedido-feito", null); pd.itens.forEach(function (i) { if (porCod[i[0]]) rascunho.itens[i[0]] = i[2]; else fal.push(nomeDe(i)); }); rascunho.forma = pd.forma; if (pd.entrega && entrega) rascunho.modo = "entrega"; poe("pedido-rascunho", rascunho); if (!unidades()) return alerta("Esses produtos não estão à venda agora."); vai("pedido"); if (fal.length) falha("Não tem agora: " + fal.join(", ") + "."); return; }
    if (x.semcasco !== undefined) { noPedido().forEach(function (i) { if (i[0].casco) delete rascunho.itens[i[0].cod]; }); rascunho.tem = 0; erro = ""; poe("pedido-rascunho", rascunho); return unidades() ? pinta() : history.back(); }
    if (x.mais === "1" && porCod[x.cod].casco && !cascos()) return perguntaCasco(porCod[x.cod], function () { soma(x); });
    if (x.mais) return soma(x);
    if (x.tipo !== undefined) {
      tipo = x.tipo; marca = ""; busca = ""; var s = document.querySelector(".tipos").scrollLeft, y = Math.min(scrollY, tela.offsetTop);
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
    else if (x.cancela !== undefined) { cancela = Number(x.cancela); erro = ""; pinta(); var qc = document.querySelector(".cancela"); if (qc) qc.scrollIntoView({ block: "nearest" }); }
    else if (x.cancelasim) mandaCancelar(Number(x.cancelasim));
    else if (x.altera !== undefined) altera();
    else if (x.desiste !== undefined) desiste();
    else if (x.outro !== undefined) { feito = null; poe("pedido-feito", null); vai("lista", true); }
    else if (x.denovo !== undefined) comeca();
  });
  function alerta(t) { var v = document.querySelector(".solto") || document.createElement("p"); v.className = "erro solto"; v.setAttribute("role", "alert"); v.textContent = t; tela.prepend(v); scrollTo(0, 0); }
  document.addEventListener("submit", function (ev) {
    var f = ev.target, t = f.dataset.form, d = {}, er = f.querySelector(".erro"), bt = f.querySelector("[type=submit]");
    ev.preventDefault();
    if (!t || bt.disabled) return;
    Array.prototype.forEach.call(f.elements, function (c) { if (c.name) d[c.name] = c.type === "checkbox" ? c.checked : c.value; });
    var q = t === "endereco" ? { acao: "salvar", endereco: d } : t === "nome" ? { acao: "salvar", nome: d.nome } : Object.assign({ acao: t }, d);
    if (t === "criar") q.termos = d.termos ? TERMOS : "";
    bt.disabled = true; er.hidden = true;
    conversa("POST", "conta", q).then(function (r) {
      conta = r.conta;
      if (t === "excluir") { meus = null; feito = null; rascunho = novo(); poe("pedido-feito", null); poe("pedido-rascunho", null); formConta = "criar"; }
      if (t === "criar" && !avisoLigado) { depois = depois || "novo"; history.replaceState({ v: "avisos" }, "", ""); return vai("avisos", true); }
      segue();
    }, function (e) { bt.disabled = false; er.textContent = frase(e); er.hidden = false; er.scrollIntoView({ block: "center" }); });
  });
  var TERMOS = "2027-01-01";
  document.addEventListener("input", function (ev) {
    if (ev.target.name === "fone") { var n = ev.target.value.replace(/\D/g, "").slice(0, 11); if (ev.inputType !== "deleteContentBackward") ev.target.value = n.length > 7 ? "(" + n.slice(0, 2) + ") " + n.slice(2, 7) + "-" + n.slice(7) : n.length > 2 ? "(" + n.slice(0, 2) + ") " + n.slice(2) : n; }
    if (ev.target.id === "obs" || ev.target.id === "troco") { rascunho[ev.target.id] = ev.target.value; poe("pedido-rascunho", rascunho); }
    if (ev.target.id === "busca") { busca = ev.target.value; document.getElementById("produtos").innerHTML = htmlProdutos(); document.querySelector(".tipos").innerHTML = htmlTipos(); if (scrollY > 60) scrollTo(0, tela.offsetTop); }
    if (ev.target.id === "nome" || ev.target.id === "fone") { rascunho[ev.target.id] = ev.target.value; poe("pedido-rascunho", rascunho); }
  });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Enter" && (ev.target.id === "nome" || ev.target.id === "busca")) ev.target.blur(); });
  addEventListener("popstate", function (ev) { puxa = null; if (grande) return grande.close(); if (ev.state && ev.state.g) return history.back(); var v = (ev.state && ev.state.v) || "lista"; if (v === "pedido" && !unidades() || !conta && /^(endereco|nome|excluir|avisos)$/.test(v)) v = "lista"; if (v === "lista" && feito) v = "feito"; vai(v, true); });
  function comeca() {
    var g = le("pedido-rascunho", 3 * 3600000);
    if (g && g.itens && g.chave) rascunho = { itens: g.itens, nome: g.nome || "", fone: g.fone || "", forma: g.forma || "", modo: g.modo || "retirada", obs: g.obs || "", troco: g.troco || "", tem: g.tem || 0, chave: g.chave, antes: g.antes };
    feito = rascunho.antes ? null : le("pedido-feito", 30 * 60000); // recarregou a página: continua mostrando para onde ir
    // sem resposta do cadastro, a pessoa ainda compra para retirar
    Promise.all([busque(), conversa("GET", "conta").then(function (r) { conta = r.conta; if (conta && podeAvisar() && Notification.permission === "granted") return inscricao().then(function (s) { avisoLigado = !!s; }); }).catch(function () {})]).then(function (l) { if (l[0]) vai(feito ? "feito" : "lista", true); }, function (e) { tela.innerHTML = '<p class="aviso">' + esc(frase(e)) + '</p><button class="outro" type="button" data-denovo>Tentar de novo</button>'; });
  }
  comeca();
  // v2027.01.01zk: quem veio do Menu do painel da loja volta por aqui. O cliente nunca vê esta faixa
  try {
    if (sessionStorage.getItem("do-painel") && localStorage.getItem("conf-sessao")) {
      document.body.classList.add("do-painel");
      document.body.insertAdjacentHTML("afterbegin", '<div class="faixa-painel"><span>App do cliente</span><a href="/">Voltar ao painel</a></div>');
    }
  } catch (e) { /* sem memória do navegador: fica sem a faixa */ }
})();

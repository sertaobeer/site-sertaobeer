/* Aviso de pedido novo do QR Code (v2026.12.31d, pedido do Tálisson, 30/12): só no computador, para quem pode vender.
   Mostra um quadro com o nome do cliente, toca o som e, ao clicar, abre o pedido no Vender. Com a permissão do navegador,
   o Windows também avisa, com o site atrás de outra janela ou fechado (v2026.12.31e: sw-pedido.js, enviado pelo _worker.js). Quem abriu ou fechou o aviso fica guardado neste computador. */
(function () {
  "use strict";
  var temMouse = window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!temMouse && screen.width < 1001) return;
  // v2026.12.31zn: o arquivo começa com 1 s quase mudo, para a caixa de som acordar e não engolir o primeiro dos 3 toques
  var K = "qr-aviso", som = new Audio("/sons/pedido-3x.mp3?v=zn"), mudo = false, aviso = "", lista = [], caixa = null, reg = null, inscrito = false, desenho = "", ocupado = false;
  som.preload = "auto";
  function esc(t) { return String(t || "").replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function sessao() { try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? g : null; } catch (e) { return null; } }
  // ate = último pedido que já tocou o som neste computador (só uma aba toca); vistos = avisos abertos ou fechados
  function le() { try { return JSON.parse(localStorage.getItem(K) || "null"); } catch (e) { return null; } }
  function grava(g) { try { localStorage.setItem(K, JSON.stringify(g)); } catch (e) { /* sem espaço */ } }
  function permissao() { return "Notification" in window ? Notification.permission : "denied"; }
  function toca() {
    som.currentTime = 0;
    return som.play().then(function () { mudo = false; }, function () { mudo = true; });
  }
  /* v2027.01.01n (Tálisson, 01/01): o aviso mostra os produtos e o pagamento, e Juliana e Tallyson lançam e dão baixa ali mesmo (a mesma regra e a mesma
     pergunta do Vender). Depois do toque, o quadro acompanha até o fim; indo = os pedidos em andamento, guardados na aba para não sumirem se a página atualizar */
  var junto = false, porque = "", mostrados = [], sim = 0, simEm = 0, simFim = 0, foco = 0, indo = leIndo(), volta = 0;
  function leIndo() { try { return JSON.parse(sessionStorage.getItem("qr-indo") || "[]"); } catch (e) { return []; } }
  function gravaIndo() { try { sessionStorage.setItem("qr-indo", JSON.stringify(indo)); } catch (e) { /* sem espaço */ } }
  function tiraIndo(id) { indo = indo.filter(function (p) { return p.id !== id; }); gravaIndo(); pinta(); }
  function texto(p) { return p.un + (p.un === 1 ? " item" : " itens") + ", " + brl(p.centavos); }
  function visto(id) {
    var g = le() || { ate: 0, vistos: [] };
    if (g.vistos.indexOf(id) < 0) g.vistos.push(id);
    g.vistos = g.vistos.slice(-60); grava(g); pinta();
  }
  function acento(t) { return String(t || "").replace(/\bJa\b/g, "Já").replace(/\bNao\b/g, "Não").replace(/\bnao\b/g, "não").replace(/\bja\b/g, "já"); }
  function nomeDe(i) { return window.PRODUTO_FOTO ? window.PRODUTO_FOTO.ficha(i[0], i[1]).nome : i[1]; }
  var XIS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  function fecha(id, nome, attr) { return '<button type="button" class="qa-x" ' + (attr || "data-qa-x") + '="' + id + '" aria-label="Fechar o aviso de ' + esc(nome) + '">' + XIS + "</button>"; }
  // produtos, pagamento e botões: no quadro de um pedido só ou dentro da lista
  function htmlMeio(p) {
    var it = p.itens || [], resto = (p.tipos || 0) - it.length, pergunta = junto && sim === p.id;
    return (it.length ? "<ul>" + it.map(function (i) { return "<li><b>" + i[2] + "x</b><span>" + esc(nomeDe(i)) + "</span></li>"; }).join("") + (resto > 0 ? "<li><b></b><span>e mais " + resto + (resto === 1 ? " produto" : " produtos") + "</span></li>" : "") + "</ul>" : "") +
      (p.entrega ? '<p class="qa-n2 m"><b>Entrega:</b> ' + esc(p.entrega) + "</p>" : "") + (p.fone ? '<p class="qa-n2 m"><b>Celular:</b> (' + p.fone.slice(0, 2) + ") " + p.fone.slice(2, 7) + "-" + p.fone.slice(7) + "</p>" : "") + '<dl><div><dt>Pagamento</dt><dd>' + esc(p.forma || "Veja no pedido") + "</dd></div><div><dt>" + p.un + (p.un === 1 ? " item" : " itens") + "</dt><dd>" + brl(p.centavos) + "</dd></div></dl>" + (p.deu ? '<p class="qa-n2 m"><b>Troco para ' + brl(p.deu) + ":</b> levar " + brl(p.deu - p.centavos) + "</p>" : "") +
      (p.erro ? '<p class="qa-e">' + esc(p.erro) + "</p>" : "") +
      (pergunta ? '<p class="qa-s">Recebeu ' + brl(p.centavos) + " em " + esc(p.forma) + '? A nota é emitida na hora, sem imprimir.</p><div class="qa-f"><button type="button" data-qa-nsim>Ainda não</button><button type="button" class="p" data-qa-sim="' + p.id + '">Confirmar</button></div>'
        : '<div class="qa-f"><button type="button" class="' + (junto ? "" : "p") + '" data-qa="' + p.id + '">Abrir pedido</button>' + (junto ? '<button type="button" class="p" data-qa-junto="' + p.id + '">Lançar e dar baixa</button>' : "") + "</div>" + (porque ? '<p class="qa-n2">' + esc(porque) + "</p>" : ""));
  }
  function htmlPedido(p) { return '<div class="qa-c qa-q"><div class="qa-h"><small>' + (p.alterou ? "Pedido alterado" : p.entrega ? "Chegou entrega" : "Chegou pedido") + '</small><b>' + esc(p.cliente) + "</b></div>" + fecha(p.id, p.cliente) + htmlMeio(p) + "</div>"; }
  // v2027.01.01p: dois ou mais juntos viram uma lista só, com nome e valor. Clicar no nome abre aquele pedido ali mesmo (Tálisson, 01/01)
  function htmlLista(l) {
    var ve = l.slice(0, 5), f = l.find(function (p) { return p.id === foco; });
    if (f && ve.indexOf(f) < 0) ve[4] = f;
    return '<div class="qa-c qa-q qa-g"><div class="qa-h"><small>Chegaram</small><b>' + l.length + ' pedidos</b></div><button type="button" class="qa-x" data-qa-xs="' + l.map(function (p) { return p.id; }).join() + '" aria-label="Fechar o aviso dos ' + l.length + ' pedidos">' + XIS + "</button><ol>" +
      ve.map(function (p) {
        var ab = p === f;
        return '<li class="' + (ab ? "ab" : "") + '"><button type="button" data-qa-foco="' + p.id + '" aria-expanded="' + ab + '"><b>' + esc(p.cliente) + "</b><span>" + (p.alterou ? "Alterado, " : p.entrega ? "Entrega, " : "") + brl(p.centavos) + '</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>' + (ab ? htmlMeio(p) : "") + "</li>";
      }).join("") + "</ol>" + (l.length > ve.length ? '<p class="qa-n2 m">Mais ' + (l.length - ve.length) + " esperando no Vender</p>" : "") + "</div>";
  }
  // v2027.01.02t (Tálisson, 02/01): todo pedido cancelado, do Zé, do iFood e da nossa plataforma. k = o nosso número, ou z/i + número do Zé e do iFood.
  // Fechado neste computador fica guardado: o nosso com o número negativo, os outros com a própria chave
  var cancelados = [], CANC_COR = { "iFood": "i", "Zé Delivery": "z" };
  function chaveCanc(p) { return typeof p.k === "number" ? -p.k : p.k; }
  function htmlCanc(p) {
    return '<div class="qa-c qa-k"><div class="qa-kh"><small>Pedido cancelado</small><em class="' + (CANC_COR[p.canal] || "") + '">' + esc(p.canal) + '</em></div><div class="qa-kb"><div><b>' + esc(p.cliente || "Pedido " + p.n) + "</b><strong>" + brl(p.centavos) + "</strong></div>" +
      "<span>" + esc(p.quem) + "</span>" + (p.cliente ? "<small>Pedido " + esc(p.n) + "</small>" : "") + "<small>" + (p.papel ? "Jogue fora o papel e guarde os produtos." : "Se já separou, guarde os produtos.") + "</small></div>" + fecha(chaveCanc(p), p.cliente || "pedido " + p.n) + "</div>";
  }
  function chegaCanc(l) {
    var g = le();
    if (!g) return false;
    var novo = l.filter(function (p) { return (g.canc || []).indexOf(p.k) < 0; });
    if (!novo.length) return false;
    g.canc = (g.canc || []).concat(novo.map(function (p) { return p.k; })).slice(-60); grava(g);
    novo.slice(0, 5).forEach(foraCanc);
    if (window.venderNovo) window.venderNovo();
    return true;
  }
  function ruimDe(p) { return p.envio === "erro" || (p.envio === "registrada" && p.bx); }
  function htmlIndo(p) {
    if (p.so && !ruimDe(p)) return ""; // lançado pelo Vender: só aparece se der problema
    var e = p.envio, ruim = e === "erro" || e === "registrada", fim = e === "baixada", dois = e === "bfila" || e === "bmontando";
    return '<div class="qa-c qa-i' + (ruim ? " r" : fim ? " g" : "") + '"><div><b>' + esc(p.cliente) + ", " + brl(p.centavos) + "</b><span>" +
      (fim ? "Pronto, venda finalizada no Linx" : e === "erro" ? (/Veja na aba/.test(p.det) ? "Não sei se lançou no Linx" : "Não lançou no Linx") : e === "registrada" ? (/ja pode ter sido baixada|nao vi nenhum pedido nela/i.test(p.det) ? "Não achei no Linx, parece que não lançou" : "Lançou no Linx, mas não deu baixa") : dois ? "2 de 2: dando baixa" : "1 de 2: lançando no Linx") + "</span>" +
      (ruim && p.det ? "<span>" + esc(acento(p.det)) + "</span>" : "") + (ruim || fim ? "" : '<i><u style="width:' + Math.round((dois ? 50 : 0) + (p.pct || 0) / 2) + '%"></u></i>') +
      (ruim ? '<button type="button" data-qa-ver="' + p.id + '">Abrir pedido</button>' : "") + "</div>" + fecha(p.id, p.cliente, "data-qa-tira") + "</div>";
  }
  // 1º toque pergunta se recebeu. A resposta só vale depois de meio segundo, para um clique duplo não lançar sem querer
  function arma(id) {
    sim = foco = id; simEm = Date.now(); clearTimeout(simFim); simFim = setTimeout(function () { sim = 0; pinta(); }, 12000);
    lista.forEach(function (p) { delete p.erro; }); pinta();
  }
  function lanca(id) {
    var s = sessao(), p = lista.find(function (x) { return x.id === id; });
    if (!s || !p || sim !== id || Date.now() - simEm < 500) return;
    clearTimeout(simFim); sim = 0;
    var eu = { id: id, cliente: p.cliente, centavos: p.centavos, envio: "fila" };
    indo = indo.concat([eu]); gravaIndo(); pinta();
    fetch("/api/vender/" + id + "/enviar-e-baixar", { method: "POST", headers: { "X-Sessao": encodeURIComponent(s.t), "Content-Type": "application/json" }, body: "{}" }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.erro || "o site respondeu " + r.status); return j; });
    }).then(function () { visto(id); segue(); }, function (e) {
      // sem resposta: pode ter chegado ao servidor. Confere antes de oferecer o botão de novo
      var volta1 = function () { var t = String(e.message); p = lista.find(function (x) { return x.id === id; }) || p; p.erro = /fetch|network/i.test(t) ? "Sem internet. Tente de novo." : t.charAt(0).toUpperCase() + t.slice(1) + "."; tiraIndo(id); };
      busca(id, s).then(function (v) { if (!v || !v.envio) return volta1(); visto(id); segue(); }, volta1);
    });
  }
  function busca(id, s) { return fetch("/api/vender/" + id, { headers: { "X-Sessao": encodeURIComponent(s.t) } }).then(function (r) { if (!r.ok) throw new Error("o site respondeu " + r.status); return r.json(); }).then(function (r) { return r.venda; }); }
  function parou(p) { return /^(erro|registrada|baixada)$/.test(p.envio); }
  function segue(todos) {
    clearTimeout(volta);
    var s = sessao(), l = indo.filter(function (p) { return !parou(p) || (todos && p.envio !== "baixada"); });
    if (!s || !l.length) return;
    Promise.all(l.map(function (p) {
      return busca(p.id, s).then(function (v) {
        if (v.status === "cancelada") return tiraIndo(p.id);
        p.envio = v.status === "lancada" ? "baixada" : v.envio || "erro"; p.det = v.envio_det || ""; p.pct = v.envio_pct || 0;
        if (p.so && parou(p) && !ruimDe(p)) return tiraIndo(p.id);
        if (p.envio === "baixada") setTimeout(tiraIndo, 8000, p.id);
      }, function () { /* sem internet: tenta na próxima volta */ });
    })).then(function () { gravaIndo(); pinta(); if (indo.some(function (p) { return !parou(p); })) volta = setTimeout(segue, 1500); });
  }
  function abre(id) {
    if (!window.venderAbrePedido || window.venderAbrePedido(id) === false) { aviso = "Termine ou cancele a venda aberta e clique de novo."; return pinta(); }
    aviso = ""; indo = indo.filter(function (p) { return p.id !== id; }); gravaIndo(); visto(id);
  }
  function jaDisseNao() { try { return Date.now() - Number(localStorage.getItem("qr-aviso-nao") || 0) < 86400000; } catch (e) { return false; } }
  function pinta() {
    var g = le() || { vistos: [] }, l = lista.filter(function (p) { return g.vistos.indexOf(p.id) < 0 && !indo.some(function (x) { return x.id === p.id; }); }), h = "";
    if (l.length) {
      h = (l.length > 1 ? htmlLista(l) : htmlPedido(l[0])) +
        (aviso ? '<p class="qa-m">' + aviso + "</p>" : mudo ? '<p class="qa-m">O navegador segurou o som. Clique em qualquer lugar da página para ligar.</p>' : "");
    }
    var ct = cancelados.filter(function (p) { return g.vistos.indexOf(chaveCanc(p)) < 0; }), cl = ct.slice(0, 3);
    h = cl.map(htmlCanc).join("") + (ct.length > 3 ? '<button type="button" class="qa-m qa-kt" data-qa-xs="' + ct.map(chaveCanc).join() + '">Mais ' + (ct.length - 3) + (ct.length === 4 ? " cancelado" : " cancelados") + ". Fechar todos</button>" : "") + indo.map(htmlIndo).join("") + h;
    if (!h && permissao() === "default" && document.body.classList.contains("vd-pode") && !jaDisseNao())
      h = '<div class="qa-c qa-p"><button type="button" class="qa-a" data-qa-liga><b>Avisar pedido novo no Windows</b><span>Aparece mesmo com você em outra página.</span><em>Ligar o aviso</em></button><button type="button" class="qa-x" data-qa-nao aria-label="Agora não"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>';
    if (!h && permissao() === "granted" && document.body.classList.contains("vd-pode") && !teste && !jaTestou())
      h = quadro("Testar o aviso do Windows", "Confira se ele aparece com você em outra tela.", "Testar agora");
    if (teste) h = '<div class="qa-c qa-p"><div class="qa-a"><b>' + teste.t + "</b>" + teste.h + '</div><button type="button" class="qa-x" data-qa-fim aria-label="Fechar o teste"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' + h;
    if (h === desenho) return;
    desenho = h;
    if (!caixa) { caixa = document.createElement("div"); caixa.className = "qa"; caixa.setAttribute("role", "status"); document.documentElement.appendChild(caixa); caixa.addEventListener("click", clique);
      // o aviso de conta paga usa o mesmo canto e fica em cima deste (pix.css)
      if (window.ResizeObserver) new ResizeObserver(function () { document.documentElement.style.setProperty("--qa-h", caixa.offsetHeight ? caixa.offsetHeight + 10 + "px" : "0px"); }).observe(caixa); }
    // só entra deslizando quando chega pedido; abrir, fechar ou confirmar troca o quadro no lugar
    var ids = l.concat(indo).map(function (p) { return p.id; }).concat(cl.map(chaveCanc));
    caixa.classList.toggle("qa-ja", ids.length > 0 && ids.every(function (i) { return mostrados.indexOf(i) >= 0; }));
    mostrados = ids;
    caixa.innerHTML = h;
    // quem está no teclado continua no quadro depois do 1º toque
    if (sim && sim !== focado) { var c = caixa.querySelector("[data-qa-nsim]"); if (c) c.focus({ preventScroll: true }); }
    focado = sim;
  }
  function quadro(t, s, b) { return '<div class="qa-c qa-p"><button type="button" class="qa-a" data-qa-teste><b>' + t + "</b><span>" + s + "</span><em>" + b + '</em></button><button type="button" class="qa-x" data-qa-fim aria-label="Agora não"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>'; }
  // teste de verdade: o pedido sai do servidor, passa pelo Google e volta para este computador. Assim dá para saber onde parou
  var teste = null, relogio = 0, focado = 0;
  var WINDOWS = "<span>Para liberar:</span><ol><li>Aperte as teclas <b>Windows</b> e <b>I</b>.</li><li>Entre em <b>Sistema</b> e depois em <b>Notificações</b>.</li><li>Ligue <b>Notificações</b> e, na lista de baixo, <b>Google Chrome</b>.</li><li>Desligue <b>Não incomodar</b> e, em <b>Ativar não incomodar automaticamente</b>, desmarque tudo.</li></ol>";
  function jaTestou() { try { return !!localStorage.getItem("qr-teste-4"); } catch (e) { return true; } }
  function marcaTeste() { try { localStorage.setItem("qr-teste-4", "1"); } catch (e) { /* sem espaço */ } }
  function mostra(t, h) { teste = { t: t, h: h, id: teste && teste.id }; pinta(); }
  // os avisos vêm numerados: a pessoa marca os que viu e este computador passa a usar o mais completo deles
  var viu = {};
  function pergunta() {
    mostra("Quais apareceram no canto?", "<span>São 4 avisos, um a cada 8 segundos. Espere todos e marque os que você viu.</span><div class=\"qa-n\">" + [1, 2, 3, 4].map(function (n) { return '<button type="button" data-qa-viu="' + n + '" aria-pressed="' + !!viu[n] + '">' + n + "</button>"; }).join("") + '</div><button type="button" class="qa-b" data-qa-salva>' + (viu[1] || viu[2] || viu[3] || viu[4] ? "Salvar" : "Nenhum apareceu") + "</button>");
    teste.chegou = true;
  }
  function salva() {
    if (!(viu[1] || viu[2] || viu[3] || viu[4])) return mostra("O Windows está segurando", WINDOWS + repete());
    if (reg && reg.active) reg.active.postMessage({ modo: { quadro: !!(viu[2] || viu[3] || viu[4]), mudo: !!viu[3], fixo: !!viu[4] } });
    mostra("Pronto, guardado", "<span>Os próximos pedidos chegam do jeito que apareceu neste computador.</span>");
  }
  function repete() { return '<button type="button" class="qa-b" data-qa-teste>Testar de novo</button>'; }
  function testar() {
    clearTimeout(relogio);
    marcaTeste();
    teste = { id: Date.now() }; viu = {};
    mostra("Vá para outra tela agora", "<span>Vão sair 4 avisos no canto, com os números 1, 2, 3 e 4. Veja quais aparecem e volte aqui.</span>");
    relogio = setTimeout(function () {
      var s = sessao(), id = teste && teste.id;
      if (!s || !id) return;
      inscrito = false;
      try { localStorage.removeItem("qr-push"); } catch (e) { /* sem espaço */ }
      inscreve().then(function (ok) {
        if (!ok || !reg) throw new Error("este computador não conseguiu se ligar ao aviso");
        return reg.pushManager.getSubscription();
      }).then(function (sub) { return pede("POST", { teste: id, endpoint: sub.endpoint }, s); }).then(function (r) {
        if (!teste || teste.id !== id || teste.chegou) return;
        if (!(r.status >= 200 && r.status < 300)) throw new Error("o Google recusou o envio, código " + r.status);
        mostra("Enviado, esperando chegar", "<span>Leva poucos segundos.</span>");
        relogio = setTimeout(function () { if (teste && teste.id === id && !teste.chegou) mostra("O aviso não chegou no Chrome", "<span>Ele saiu do site, mas não chegou neste computador em 30 segundos. Feche o Chrome por completo, abra de novo e teste outra vez.</span>" + repete()); }, 30000);
      }).catch(function (e) { if (teste && teste.id === id) mostra("O teste não funcionou", "<span>Motivo: " + esc(e.message) + ". Mande um print desta mensagem.</span>" + repete()); });
    }, 5000);
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b) return;
    var x = b.dataset;
    if (x.qaJunto) return arma(Number(x.qaJunto));
    if (x.qaSim) return lanca(Number(x.qaSim));
    if (x.qaNsim !== undefined) { clearTimeout(simFim); sim = 0; return pinta(); }
    if (x.qaFoco) {
      foco = foco === Number(x.qaFoco) ? 0 : Number(x.qaFoco); sim = 0; pinta();
      var de = caixa.querySelector('[data-qa-foco="' + x.qaFoco + '"]');
      if (de) { de.focus({ preventScroll: true }); if (foco) de.parentNode.scrollIntoView({ block: "nearest" }); }
      return;
    }
    if (x.qaXs) { aviso = ""; return x.qaXs.split(",").forEach(function (i) { visto(numOu(i)); }); }
    if (x.qaTira) return tiraIndo(Number(x.qaTira));
    if (x.qaVer) return abre(Number(x.qaVer));
    if (b.dataset.qaTeste !== undefined) testar();
    else if (b.dataset.qaViu) { viu[b.dataset.qaViu] = !viu[b.dataset.qaViu]; pergunta(); }
    else if (b.dataset.qaSalva !== undefined) salva();
    else if (b.dataset.qaFim !== undefined) { clearTimeout(relogio); marcaTeste(); teste = null; pinta(); }
    else if (b.dataset.qaNao !== undefined) { try { localStorage.setItem("qr-aviso-nao", Date.now()); } catch (e) { /* sem espaço */ } pinta(); }
    else if (b.dataset.qa) abre(Number(b.dataset.qa)); else if (b.dataset.qaX) { aviso = ""; visto(numOu(b.dataset.qaX)); }
  }
  function numOu(i) { return /^-?\d+$/.test(i) ? Number(i) : i; }
  // a mesma notificação que chega pelo servidor: a etiqueta igual faz uma ficar no lugar da outra
  function foraDoSite(p) {
    if (permissao() !== "granted") return; // sempre, mesmo com o site na frente (dois monitores)
    var t = (p.alterou ? "Pedido alterado: " : "Chegou um pedido: ") + p.cliente, o = { body: texto(p) + (p.forma ? ", " + p.forma : "") + ". Clique para abrir.", icon: "/icones/icone-192.png" };
    function direto() { try { var n = new Notification(t, o); n.onclick = function () { n.close(); window.focus(); abre(p.id); }; } catch (e) { /* sem notificação neste navegador */ } }
    if (!reg || !reg.active) return direto();
    reg.active.postMessage({ mostra: { pedido: p.id, cliente: p.cliente, un: p.un, centavos: p.centavos, forma: p.forma, alterou: p.alterou, tipos: p.tipos, itens: (p.itens || []).map(function (i) { return [i[0], nomeDe(i), i[2]]; }) }, som: !mudo });
  }
  function foraCanc(p) {
    if (permissao() !== "granted") return;
    var m = { pedido: p.k, cancelou: 1, canal: p.canal, n: p.n, cliente: p.cliente, centavos: p.centavos, quem: p.quem };
    if (reg && reg.active) return reg.active.postMessage({ mostra: m, som: !mudo });
    try { new Notification("Pedido cancelado, " + p.canal, { body: (p.cliente || "Pedido " + p.n) + ", " + brl(p.centavos) + "\n" + p.quem, icon: "/icones/icone-192.png" }); } catch (e) { /* sem notificação neste navegador */ }
  }
  // fecha as notificações de pedido que alguém já abriu
  function limpa() {
    if (!reg || !reg.getNotifications) return;
    var g = le() || { vistos: [] };
    reg.getNotifications().then(function (l) {
      l.forEach(function (n) { var id = (n.data || {}).id; if (id && (g.vistos.indexOf(id) >= 0 || (id <= g.ate && Date.now() - n.timestamp > 60000 && !lista.some(function (p) { return p.id === id; })))) n.close(); });
    }).catch(function () {});
  }
  function pede(met, corpo, s) {
    return fetch("/api/vender/avisos", { method: met, headers: { "X-Sessao": encodeURIComponent(s.t), "Content-Type": "application/json" }, body: corpo ? JSON.stringify(corpo) : undefined }).then(function (r) { if (!r.ok) throw new Error("o site respondeu " + r.status); return r.json(); });
  }
  // inscreve este computador; o servidor confere de novo uma vez por dia
  function inscreve() {
    var s = sessao(), dia = new Date().toDateString();
    if (inscrito || !s || permissao() !== "granted" || !("serviceWorker" in navigator) || !("PushManager" in window) || !document.body.classList.contains("vd-pode")) return Promise.resolve(inscrito);
    inscrito = true;
    return navigator.serviceWorker.register("/sw-pedido.js", { scope: "/aviso-pedido/" }).then(function (r) {
      reg = r;
      // o Chrome demora a trocar o arquivo do aviso pelo novo: pede agora e espera a troca
      return r.update().catch(function () {}).then(function () { return espera(r); }).then(function () { return r.pushManager.getSubscription(); });
    }).then(function (sub) {
      if (sub) return sub;
      return pede("GET", null, s).then(function (r) {
        var b = atob(r.chave.replace(/-/g, "+").replace(/_/g, "/")), k = new Uint8Array(b.length);
        for (var i = 0; i < b.length; i++) k[i] = b.charCodeAt(i);
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
      });
    }).then(function (sub) {
      // v2026.12.31zl: conta e Pix pagos chegam por aqui também, menos se este computador já recebe por Notificações ou se alguém desligou lá
      return navigator.serviceWorker.getRegistration("/").then(function (r) { return r && r.scope === location.origin + "/" ? r.pushManager.getSubscription() : null; }).catch(function () { return null; }).then(function (x) { return { sub: sub, pago: !x && !localStorage.getItem("avisos-off") }; });
    }).then(function (x) {
      var sub = x.sub, marca = [sub.endpoint, s.u.nome, dia, x.pago ? "pago" : ""].join("|");
      if (localStorage.getItem("qr-push") === marca) return true;
      return pede("POST", { inscricao: sub.toJSON(), pago: x.pago }, s).then(function () { localStorage.setItem("qr-push", marca); return true; });
    }).catch(function () { setTimeout(function () { inscrito = false; }, 5 * 60000); return false; }); // sem internet: tenta de novo em 5 min; enquanto isso vale a conferência de 10 s
  }
  function espera(r) {
    var w = r.installing || r.waiting || r.active;
    return !w || w.state === "activated" ? Promise.resolve() : new Promise(function (ok) { setTimeout(ok, 8000); w.addEventListener("statechange", function () { if (w.state === "activated" || w.state === "redundant") ok(); }); });
  }
  // chegou pela notificação: toca já, sem esperar a conferência. Uma aba só toca, porque o último pedido tocado fica guardado
  function chegou(p) {
    var s = sessao(), g = le();
    if (!s || !g || !document.body.classList.contains("vd-pode")) return Promise.resolve(false);
    if (p.cancelou) {
      lista = lista.filter(function (y) { return y.id !== p.pedido; });
      if (!cancelados.some(function (y) { return y.k === p.pedido; })) cancelados = [{ k: p.pedido, n: p.n || String(p.pedido), canal: p.canal || "nosso app", cliente: p.cliente, centavos: p.centavos, quem: p.quem || "O cliente cancelou", papel: p.papel }].concat(cancelados);
      var soa = chegaCanc(cancelados); pinta();
      return soa ? toca().then(function () { pinta(); return !mudo; }) : Promise.resolve(!mudo);
    }
    var x = { id: p.pedido, cliente: p.cliente, un: p.un, centavos: p.centavos, forma: p.forma, alterou: p.alterou, itens: p.itens, tipos: p.tipos };
    if (x.alterou) lista = lista.filter(function (y) { return y.id !== x.alterou; }); // o antigo sai na hora
    if (!lista.some(function (y) { return y.id === x.id; })) lista = lista.concat([x]);
    if (x.id <= g.ate) { pinta(); return Promise.resolve(!mudo); }
    g.ate = x.id; grava(g); pinta();
    return toca().then(function () { pinta(); return !mudo; });
  }
  // v2027.01.01p: o servidor segura a resposta até chegar pedido, então o aviso aparece em 1 ou 2 segundos. Resposta que não volta em 20 s é largada: antes, uma travada parava o aviso
  var max = null, pausa = 0;
  function confere() {
    var s = sessao();
    if (!s || !document.body.classList.contains("vd-pode")) { lista = []; cancelados = []; junto = false; porque = ""; sim = 0; return pinta(); }
    if (ocupado || Date.now() < pausa) return;
    ocupado = true; pausa = Date.now() + 1000;
    inscreve();
    if (indo.some(parou)) segue(true); // alguém pode ter resolvido pelo Vender
    fetch("/api/vender/novos" + (max === null ? "" : "/" + max), { headers: { "X-Sessao": encodeURIComponent(s.t) }, signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined }).then(function (r) { return r.ok ? r.json() : null; }).then(function (r) {
      ocupado = false;
      if (!r || typeof r.max !== "number") pausa = Date.now() + 10000;
      if (!r) return;
      max = typeof r.max === "number" ? r.max : null;
      // o recado de erro de um pedido fica até a próxima tentativa
      lista = r.pedidos.map(function (p) { var a = lista.find(function (x) { return x.id === p.id; }); if (a && a.erro) p.erro = a.erro; return p; });
      junto = !!r.junto; porque = r.porque || ""; cancelados = r.caiu || [];
      var g = le(), maior = lista.reduce(function (m, p) { return Math.max(m, p.id); }, 0);
      // primeira vez neste computador: o que já estava esperando não é novidade
      if (!g) { grava({ ate: maior, vistos: lista.map(function (p) { return p.id; }).concat(cancelados.map(chaveCanc)), canc: cancelados.map(function (p) { return p.k; }) }); return pinta(); }
      if (chegaCanc(cancelados)) toca().then(function () { pinta(); });
      var novos = lista.filter(function (p) { return p.id > g.ate; });
      if (novos.length) { g = le() || g; g.ate = maior; grava(g); toca().then(function () { pinta(); }); novos.forEach(foraDoSite); if (window.venderNovo) window.venderNovo(); }
      if (!lista.length) aviso = "";
      pinta(); limpa();
      if (abrirAoChegar) { var q = abrirAoChegar; abrirAoChegar = 0; abre(q); }
    }, function () { ocupado = false; pausa = Date.now() + 5000; });
  }
  // clicou na notificação com o site fechado: ele abre em /#pedido-123 e vai direto ao pedido
  var m = /^#pedido-(\d+)$/.exec(location.hash), abrirAoChegar = m ? Number(m[1]) : 0;
  if (m) history.replaceState(history.state, "", location.pathname + location.search);
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.abrirPedido) { window.focus(); abre(d.abrirPedido); }
    if (d.testeChegou && teste && teste.id === d.testeChegou && !teste.chegou) { clearTimeout(relogio); toca(); pergunta(); }
    if (d.chegouPedido) chegou(d.chegouPedido).then(function (ok) { if (e.ports[0]) e.ports[0].postMessage(ok); });
  });
  window.pedidoVisto = visto;
  // v2027.01.01zr: o Vender avisa o que mandou para o Linx. Se der problema, o aviso vermelho aparece em qualquer tela do site (Tálisson, 01/01)
  window.pedidoSegue = function (v) {
    indo = indo.filter(function (p) { return p.id !== v.id; }).concat([{ id: v.id, cliente: v.cliente || (v.pedido ? "iFood " + v.pedido : "Venda " + v.id), centavos: v.centavos, envio: v.envio, so: 1, bx: !!v.junto || v.envio === "bfila" }]);
    gravaIndo(); pinta(); segue();
  };
  window.pedidoRefaz = function () { inscrito = false; inscreve(); }; // ligou ou desligou em Notificações
  // linha na entrada do Vender: liga o aviso fora do site e serve para testar o som
  window.pedidoAviso = function () {
var p = permissao();
    return p === "denied" ? '<p class="vd-link qa-l">O Chrome está bloqueando o aviso no Windows. Clique no cadeado ao lado do endereço do site, em Notificações, e escolha Permitir.</p>'
      : '<button class="vd-link qa-l" type="button" data-qa-liga>' + (p === "default" ? "Ligar o aviso de pedido novo neste computador" : "Ouvir o som do aviso de pedido") + "</button>" + (p === "granted" ? '<button class="vd-link qa-l" type="button" data-qa-testa>Testar o aviso do Windows</button>' : "");
  };
  document.addEventListener("click", function (ev) {
    if (ev.target.closest && ev.target.closest("[data-qa-testa]")) return testar();
    var b = ev.target.closest && ev.target.closest("[data-qa-liga]");
    if (b) {
      toca();
      if (permissao() === "default") Notification.requestPermission().then(function (p) {
        if (b.classList.contains("qa-l")) b.textContent = p === "granted" ? "Aviso ligado. Clique para ouvir o som" : "O Chrome não deixou avisar no Windows. O som e o quadro continuam";
        pinta();
        if (p === "granted") inscreve().then(function () { if (reg) reg.showNotification("Aviso ligado neste computador", { body: "Quando chegar um pedido do QR Code, ele aparece aqui.", icon: "/icones/icone-192.png", tag: "qr-teste", silent: true }).catch(function () {}); });
      });
    } else if (mudo) toca().then(pinta);
  });
  window.addEventListener("storage", function (e) { if (e.key === K) pinta(); });
  var css = document.createElement("style");
  css.textContent =
    ".qa{position:fixed;bottom:22px;right:22px;z-index:2147483000;display:flex;flex-direction:column;gap:10px;width:320px;max-height:calc(100vh - 44px);font-family:Inter,system-ui,sans-serif;color:#0e0e10}.qa:empty{display:none}" +
    ".qa-c{position:relative;border-radius:14px;background:#ffcc00;box-shadow:0 14px 40px rgba(14,14,16,.32);animation:qa .28s ease-out}@keyframes qa{from{transform:translateX(40px);opacity:0}}" +
    "@media (prefers-reduced-motion:reduce){.qa-c{animation:none}}" +
    ".qa-a{display:grid;gap:2px;width:100%;padding:16px 56px 16px 18px;border:0;border-radius:14px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}" +
    ".qa-a small{font-size:14px;font-weight:600}.qa-a b{font-size:28px;font-weight:800;letter-spacing:-.04em;line-height:1.1;overflow-wrap:anywhere}.qa-a span{font-size:15px;font-variant-numeric:tabular-nums}" +
    ".qa-a em{justify-self:start;margin-top:10px;padding:9px 14px;border-radius:8px;background:#0e0e10;color:#fff;font-style:normal;font-size:14px;font-weight:700}.qa-a:hover em{background:#33333a}" +
    ".qa-p .qa-a b{font-size:19px;letter-spacing:-.02em;line-height:1.2}div.qa-a{cursor:default;gap:6px}.qa-a ol{margin:0;padding-left:20px;font-size:14px;line-height:1.45}.qa-a ol b,.qa-p .qa-a ol b{font-size:14px;font-weight:700;letter-spacing:0}.qa-b{justify-self:start;margin-top:6px;padding:9px 14px;border:0;border-radius:8px;background:#0e0e10;color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer}.qa-n{display:flex;gap:8px;margin-top:4px}.qa-n button{width:48px;height:48px;border:2px solid #0e0e10;border-radius:8px;background:none;color:inherit;font:inherit;font-size:20px;font-weight:800;cursor:pointer}.qa-n button[aria-pressed=true]{background:#0e0e10;color:#fff}p.qa-l{margin:0;text-align:left;text-decoration:none;cursor:default}" +
    ".qa-x{position:absolute;top:8px;right:8px;width:40px;height:40px;padding:0;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer}.qa-x:hover{background:rgba(14,14,16,.12)}.qa-x svg{display:block;width:22px;margin:auto;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round}" +
    ".qa-ja .qa-c{animation:none}.qa-q,.qa-i{overflow:hidden;background:#fff}.qa-h{display:flex;align-items:baseline;gap:7px;padding:9px 46px 9px 14px;background:#ffcc00}.qa-h small{flex:none;font-size:13.5px;font-weight:500}.qa-h b{font-size:17px;font-weight:800;letter-spacing:-.02em;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qa-q>.qa-x{top:4px;right:6px;width:32px;height:32px}.qa-q>.qa-x svg{width:18px}" +
    ".qa-q ul{display:grid;gap:5px;margin:0;padding:10px 14px 0;list-style:none;font-size:14px;line-height:1.3}.qa-q ul li{display:grid;grid-template-columns:30px 1fr;gap:6px}.qa-q ul li b{font-weight:800;font-variant-numeric:tabular-nums}.qa-q ul li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".qa-q dl{display:flex;justify-content:space-between;gap:12px;margin:9px 14px 0;padding:8px 0 0;border-top:1px solid #e4e4e8}.qa-q dl div:last-child{text-align:right}.qa-q dt{font-size:12px;color:#5c5c66}.qa-q dd{margin:0;font-size:17px;font-weight:800;letter-spacing:-.03em;line-height:1.2;font-variant-numeric:tabular-nums}" +
    ".qa-f{display:flex;gap:6px;padding:10px 14px 12px}.qa-f button,.qa-i div button{flex:1 1 auto;min-height:34px;padding:0 10px;border:1px solid #0e0e10;border-radius:8px;background:#fff;color:#0e0e10;font:inherit;font-size:13px;font-weight:700;white-space:nowrap;cursor:pointer}.qa-f button:hover{background:#f1f1f3}.qa-f .p{background:#0e0e10;color:#fff}.qa-f .p:hover{background:#33333a}" +
    ".qa-s,.qa-e{margin:9px 14px 0;font-size:13.5px;font-weight:700;line-height:1.35}.qa-e{color:#b42318}" +
    ".qa-n2{margin:-4px 14px 11px;font-size:13px;line-height:1.35;color:#5c5c66}.qa-n2.m{margin:0;padding:8px 14px;border-top:1px solid #e4e4e8}" +
    ".qa>*{flex:none}.qa>.qa-g{display:flex;flex:0 1 auto;flex-direction:column;min-height:110px}.qa-g .m{flex:none}.qa-g .qa-h{flex:none}.qa-g ol{margin:0;padding:0;list-style:none;overflow-y:auto}.qa-g ol>li+li{border-top:1px solid #e4e4e8}" +
    ".qa-g li>button{display:flex;align-items:center;gap:10px;width:100%;min-height:42px;padding:4px 12px 4px 14px;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}.qa-g li>button:hover{background:#fff6d1}.qa-g li>button:focus-visible{outline-offset:-3px}.qa-g li>button b{flex:1;font-size:15px;font-weight:800;letter-spacing:-.02em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qa-g li>button span{font-size:14.5px;font-weight:700;font-variant-numeric:tabular-nums}.qa-g li>button svg{flex:none;width:18px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}.qa-g .ab>button svg{transform:rotate(180deg)}" +
    ".qa-g .ab{background:#fffbea}.qa-g .ab ul{padding-top:2px}" +
    ".qa-i>div{display:grid;gap:4px;padding:13px 54px 14px 16px;border-left:6px solid #ffcc00}.qa-i.g>div{border-color:#15803d}.qa-i.r>div{border-color:#b42318}.qa-i b{font-size:16px;font-weight:800;letter-spacing:-.02em;overflow-wrap:anywhere}.qa-i span{font-size:14px;line-height:1.35}.qa-i.g span{color:#12703a;font-weight:700}.qa-i.r b+span{color:#b42318;font-weight:700}.qa-i i{display:block;height:5px;margin-top:5px;border-radius:3px;background:#e4e4e8;overflow:hidden}.qa-i u{display:block;height:100%;border-radius:3px;background:#0e0e10;transition:width .4s}.qa-i div button{justify-self:start;margin-top:6px}" +
    // cancelado: faixa vermelha, para não confundir com pedido novo (amarelo)
    ".qa-k{overflow:hidden;background:#fff}.qa-kh{display:flex;align-items:center;gap:8px;padding:9px 46px 9px 14px;background:#b42318;color:#fff}.qa-kh small{font-size:14.5px;font-weight:700}.qa-kh em{padding:2px 8px;border-radius:6px;background:#fff;color:#0e0e10;font-style:normal;font-size:12.5px;font-weight:800;white-space:nowrap}.qa-kh em.z{background:#ffcc00}.qa-kh em.i{color:#c4121f}" +
    ".qa-k>.qa-x{top:3px;right:6px;width:32px;height:32px;color:#fff}.qa-k>.qa-x:hover{background:rgba(255,255,255,.18)}.qa-k>.qa-x svg{width:18px}.qa-kb{display:grid;gap:3px;padding:10px 14px 12px}.qa-kb div{display:flex;align-items:baseline;justify-content:space-between;gap:10px}.qa-kb b{min-width:0;font-size:16px;font-weight:800;letter-spacing:-.02em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.qa-kb strong{flex:none;font-size:16px;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.qa-kb span{color:#b42318;font-size:14px;font-weight:700;line-height:1.35}.qa-kb small{color:#5c5c66;font-size:13px;line-height:1.35}.qa-kt{border:0;font-family:inherit;text-align:left;cursor:pointer}" +
    ".qa button:focus-visible{outline:3px solid #0e0e10;outline-offset:2px}.qa-m{margin:0;padding:10px 14px;border-radius:10px;background:#0e0e10;color:#fff;font-size:14px;line-height:1.35}";
  document.head.appendChild(css);
  // o relógio fica num worker: com o site atrás do Linx, o navegador deixaria o relógio comum correr só uma vez por minuto
  try {
    var w = new Worker(URL.createObjectURL(new Blob(["setInterval(function(){postMessage(0)},1000)"], { type: "text/javascript" })));
    w.onmessage = confere;
  } catch (e) { setInterval(confere, 1000); }
  setTimeout(confere, 3000);
  if (indo.length) { indo.forEach(function (p) { if (p.envio === "baixada") setTimeout(tiraIndo, 3000, p.id); }); pinta(); segue(); }
})();

/* Fazer compras (v2026.12.28a), só administrador.
   O botão chama o robô na nuvem: Linx, planilha, carrinho do BEES e auditor. O pedido nunca é fechado por aqui.
   A aba Fornecedores guarda o que o BEES não tem, com a mensagem de orçamento pronta para o WhatsApp. Dados: /api/compras (_worker.js). */
(function () {
  "use strict";
  var BEES = "https://mybees.com.br/truck";
  var GRUPOS = ["Cervejas", "Refrigerantes e sucos", "Água e gelo", "Vinhos e destilados", "Energéticos e ices", "Salgadinhos e doces", "Outros"];
  var PASSOS = [
    ["Chamar o robô", ["fila", "preparo"]],
    ["Ler o Linx e atualizar a planilha", ["linx"]],
    ["Entrar no BEES e procurar os produtos", ["entrando", "codigo", "procurando"]],
    ["Pôr a sugestão no carrinho", ["carrinho"]],
    ["Robô auditor confere tudo", ["conferindo", "auditor"]],
  ];
  var d = null, aba = "compra", vista = "pedir", certeza = false, ocupado = false, relogio = null;
  var escolha = null, sel = {}, qtd = {}, ultimo = null, codigo = "", listaDe = "";

  function $(s, el) { return (el || document).querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function sessao() { try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u ? g : null; } catch (e) { return null; } }
  function admin() { var s = sessao(); return !!(s && s.u.admin); }
  function quando(s) { return s ? s.slice(8, 10) + "/" + s.slice(5, 7) + " às " + s.slice(11, 16) : ""; }
  function diaMes(s) { return s ? s.slice(8, 10) + "/" + s.slice(5, 7) : ""; }
  function plural(n, um, varios) { return n + " " + (n === 1 ? um : varios); }
  function api(met, url, body) {
    var s = sessao();
    return fetch(url, { method: met, headers: { "Content-Type": "application/json", "X-Sessao": encodeURIComponent(s ? s.t : "") }, body: body === undefined ? undefined : JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (r.ok) return j; throw new Error(j.erro || "erro " + r.status); });
    });
  }
  function diz(t, cls) { var m = $("#cp-msg"); if (m) { m.className = "px-msg " + (cls || ""); m.textContent = t || ""; } }
  function aberta() { return !!$("#cp-corpo"); }

  /* ---------- aba Compra ---------- */
  // escolha = { tipo, de, ate }; começa na compra da vez, com as datas da rotina
  function padrao(tipo) { return { tipo: tipo, de: d.rotina[tipo].de, ate: d.rotina[tipo].ate }; }
  function htmlEscolha() {
    if (!escolha) escolha = padrao(d.rotina.vez);
    var rot = d.rotina[escolha.tipo], mudou = escolha.de !== rot.de || escolha.ate !== rot.ate;
    var bt = function (n) { return '<button type="button" data-cp-tipo="' + n + '" aria-pressed="' + (escolha.tipo === n) + '">Compra ' + n + "<small>" + diaMes(d.rotina[n].de) + " a " + diaMes(d.rotina[n].ate) + "</small></button>"; };
    var campo = function (k, rotulo) { return '<label>' + rotulo + '<input type="date" data-cp-data="' + k + '" value="' + esc(escolha[k]) + '" max="' + d.agora.slice(0, 10) + '"></label>'; };
    return '<div class="cp-escolha"><div class="cp-vistas">' + bt(1) + bt(2) + '</div><div class="cp-datas">' + campo("de", "Vendas de") + campo("ate", "até") + "</div>" +
      (mudou ? '<button class="link" type="button" data-cp-rotina>Voltar às datas da rotina</button>' : '<p class="cp-sub">Datas da rotina. Troque se precisar de outras, até 7 dias.</p>') + "</div>";
  }
  function htmlPassos(p) {
    var em = PASSOS.findIndex(function (x) { return x[1].indexOf(p.etapa) >= 0; });
    return '<ol class="cp-passos">' + PASSOS.map(function (x, i) {
      var conta = i === em && p.de && (p.etapa === "procurando" || p.etapa === "carrinho") ? " (" + p.n + " de " + p.de + ")" : "";
      return '<li class="' + (i < em ? "foi" : i === em ? "agora" : "") + '"' + (i === em ? ' aria-current="step"' : "") + "><i></i><span>" + x[0] + conta + "</span></li>";
    }).join("") + "</ol>";
  }
  function linhas(l, valor, extra) {
    return '<ul class="cp-lin">' + l.map(function (i) { return "<li><span>" + esc(i.nome) + (extra && extra(i) ? "<small>" + esc(extra(i)) + "</small>" : "") + "</span><span>" + esc(valor(i)) + "</span></li>"; }).join("") + "</ul>";
  }
  function bloco(tit, l, valor, extra, sub) {
    return l.length ? "<section><h4>" + tit + " (" + l.length + ")</h4>" + (sub ? '<p class="cp-sub">' + sub + "</p>" : "") + linhas(l, valor, extra) + "</section>" : "";
  }
  function htmlResultado(r, velho) {
    var de = function () { var s = [].slice.call(arguments); return r.itens.filter(function (i) { return s.indexOf(i.situacao) >= 0; }); };
    var no = r.itens.filter(function (i) { return i.ficou > 0; }), quer = function (i) { return i.cx + " " + i.unid; }, abertos = d.lista.itens.filter(function (i) { return i.estado === "aberto"; }).length;
    var ruins = r.auditoria.filter(function (a) { return /CONFER/.test(a[1]); });
    return '<div class="cp-pronto' + (velho ? " velho" : "") + '"><b>' + (velho ? "Compra anterior, a última que terminou" : no.length ? "Carrinho pronto, falta você finalizar" : "Nada entrou no carrinho") + "</b><p>" + plural(no.length, "produto", "produtos") + " no carrinho do BEES · Compra " + r.tipo + (r.de ? ", vendas de " + diaMes(r.de) + " a " + diaMes(r.ate) : "") + "</p><p class=\"cp-sub\">Feita em " + quando(r.em) + "</p>" +
      (no.length ? '<a class="btn primary cp-abre" href="' + BEES + '" target="_blank" rel="noopener">Abrir o carrinho do BEES</a>' : "") + "</div>" +
      (ruins.length
        ? '<section class="cp-aud ruim"><h4>O robô auditor achou ' + plural(ruins.length, "ponto", "pontos") + " para conferir</h4>" + '<ul class="cp-lin">' + ruins.map(function (a) { return "<li><span>" + esc(a[0]) + "<small>" + esc(a[2]) + "</small></span></li>"; }).join("") + "</ul></section>"
        : "<p><b>Robô auditor: tudo certo.</b> Planilha, estoque, vendas e carrinho conferidos.</p>") +
      bloco("Não consegui pôr", de("erro"), quer, null, "O BEES tem, mas não aceitou. Ponha à mão no carrinho.") +
      bloco("Entrou menos", de("parcial"), function (i) { return i.ficou + " de " + i.pediu; }, null, "O BEES limitou a quantidade.") +
      bloco("Entrou mais", de("minimo"), function (i) { return i.ficou + " em vez de " + i.pediu; }, null, "Só vende em múltiplos.") +
      bloco("Confira a quantidade", no.filter(function (i) { return i.negativo; }), function (i) { return i.ficou + " " + i.unid; }, null, "O estoque está negativo no Linx, e isso aumenta a compra.") +
      bloco("Em falta no BEES", de("falta"), quer) +
      bloco("Você escolhe o tamanho", de("duvida"), quer, function (i) { return i.bees; }) +
      (abertos ? '<p><button class="btn" type="button" data-cp-aba="lista">Pedir ' + plural(abertos, "produto", "produtos") + " a fornecedores</button></p>" : "") +
      "<details><summary>Ver tudo que está no carrinho (" + no.length + ")</summary>" + linhas(no, function (i) { return String(i.ficou); }, function (i) { return i.bees; }) + "</details>";
  }
  function htmlCompra() {
    var p = d.pedido, r = d.resultado;
    if (d.andando) {
      return "<div>" + (p.de ? "<p><b>Compra " + p.tipo + ", vendas de " + diaMes(p.de) + " a " + diaMes(p.ate) + "</b></p>" : "") + '<p class="cp-sub">Pedido por ' + esc(p.por) + ", " + quando(p.em) + ". Leva de 10 a 20 minutos, e você pode fechar esta tela.</p></div>" + htmlPassos(p) +
        (p.etapa !== "codigo" ? "" : p.codigoEm ? '<div class="cp-codigo"><p><b>Código enviado.</b> O robô está entrando no BEES.</p></div>'
          : '<div class="cp-codigo"><p><b>O BEES pediu um código.</b> Digite aqui o que chegou para você. O robô espera 8 minutos.</p><form id="cp-codigo"><input id="cp-cod" inputmode="numeric" autocomplete="one-time-code" maxlength="12" aria-label="Código do BEES" value="' + esc(codigo) + '"><button class="btn primary" type="submit">Enviar</button></form></div>');
    }
    var parou = p && !p.fim, erro = p && p.erro;
    return (erro || parou ? '<div class="px-msg ruim"><b>A última compra não terminou.</b> ' + esc(erro ? erro.charAt(0).toUpperCase() + erro.slice(1) : "O robô não respondeu") + "." + (p.planilha ? " A planilha foi atualizada." : "") + " " + quando(p.fim || p.em) + "</div>" : "") +
      '<div class="cp-fazer">' + (certeza
        ? '<div class="cp-certeza"><p><b>Já há uma compra feita hoje.</b> Você vai fazer a Compra ' + escolha.tipo + ", vendas de " + diaMes(escolha.de) + " a " + diaMes(escolha.ate) + '. Se continuar, as quantidades da sugestão voltam para o carrinho, mesmo as que você mudou. Se já finalizou o pedido, os produtos entram de novo.</p><div class="px-bts"><button class="btn" type="button" data-cp-nao>Voltar</button><button class="btn primary" type="button" data-cp-fazer>Fazer de novo</button></div></div>'
        : htmlEscolha() + '<button class="btn primary" type="button" data-cp-fazer>Fazer compras</button><p class="cp-sub">Lê o Linx, atualiza a planilha e põe a sugestão no carrinho do BEES. Quem finaliza o pedido é você.</p>') + "</div>" + (r ? htmlResultado(r, erro || parou) : "");
  }

  /* ---------- aba Fornecedores ---------- */
  function q(i) { return qtd[i.id] || i.qtd; }
  function mensagem(l) {
    return "Oi, tudo bem? Me manda o orçamento desses produtos, por favor:\n\n" + l.map(function (i) { return "• " + q(i) + " " + i.unid + " " + i.nome; }).join("\n") +
      "\n\n*🔥 Se tiver alguma promoção, me avisa! Dependendo do preço, eu compro mais.*\n\nObrigado!";
  }
  function abertosDo(g) {
    return d.lista.itens.filter(function (i) { return i.estado === "aberto" && (!g || (GRUPOS.indexOf(i.grupo) >= 0 ? i.grupo : "Outros") === g); }).sort(function (a, b) { return a.nome.localeCompare(b.nome, "pt"); });
  }
  function htmlLista() {
    var ab = abertosDo(), ja = d.lista.itens.filter(function (i) { return i.estado === "enviado"; });
    if (!ab.length && !ja.length) return '<p class="px-vazio">A lista aparece aqui depois da primeira compra feita pelo site.</p>';
    var bt = function (v, t, n) { return '<button type="button" data-cp-vista="' + v + '" aria-pressed="' + (vista === v) + '">' + t + " (" + n + ")</button>"; };
    return '<div class="cp-vistas">' + bt("pedir", "Para pedir", ab.length) + bt("copiados", "Já copiados", ja.length) + "</div>" + (vista === "pedir" ? htmlPedir(ab) : htmlCopiados(ja));
  }
  function htmlPedir(ab) {
    var n = ab.filter(function (i) { return sel[i.id]; }).length;
    return (ab.length ? '<p class="cp-sub">Toque nos produtos do mesmo fornecedor e copie. A mensagem já sai pronta, e os copiados vão para a outra lista.</p>' : '<p class="px-vazio">Tudo já foi copiado. A lista enche de novo na próxima compra.</p>') +
      "<div>" + GRUPOS.map(function (g) {
        var l = abertosDo(g);
        return !l.length ? "" : '<div class="cp-g"><h4>' + g + '</h4><button class="link" type="button" data-cp-grupo="' + g + '">' + (l.every(function (i) { return sel[i.id]; }) ? "Limpar" : "Marcar todos") + "</button></div>" + l.map(function (i) {
          return '<div class="cp-i' + (sel[i.id] ? " on" : "") + '" data-id="' + esc(i.id) + '"><button class="cp-m" type="button" data-cp-sel aria-pressed="' + !!sel[i.id] + '"><i></i><span><b>' + esc(i.nome) + "</b><small>" + esc(i.motivo) + (i.negativo ? (i.motivo ? " · " : "") + "<em>estoque negativo, confira</em>" : "") + "</small></span></button>" +
            '<span class="cp-q"><button type="button" data-cp-menos aria-label="Menos ' + esc(i.nome) + '">−</button><span>' + q(i) + " " + i.unid + '</span><button type="button" data-cp-mais aria-label="Mais ' + esc(i.nome) + '">+</button></span></div>';
        }).join("");
      }).join("") + "</div>" +
      (ab.length || ultimo ? '<div class="cp-pe">' + (ultimo ? '<div class="cp-copiou" role="status"><span>' + (ultimo.foi ? "Mensagem copiada. Cole no WhatsApp." : "Segure o dedo no texto para copiar.") + '</span><button class="link" type="button" data-cp-desfaz>Desfazer</button></div>' + (ultimo.foi ? "" : '<textarea readonly aria-label="Mensagem para copiar">' + esc(ultimo.texto) + "</textarea>") + '<a class="btn cp-abre" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(ultimo.texto) + '">Abrir no WhatsApp</a>' : "") +
        (ab.length ? '<button class="btn primary" type="button" data-cp-copia' + (n ? "" : " disabled") + ">" + (n ? "Copiar para fornecedor (" + n + ")" : "Toque nos produtos") + "</button>" : "") + "</div>" : "");
  }
  // cada mensagem copiada é um bloco (mesma hora), a mais nova em cima
  function htmlCopiados(ja) {
    if (!ja.length) return '<p class="px-vazio">Nada copiado ainda.</p>';
    var horas = ja.map(function (i) { return i.em || ""; }).filter(function (h, k, l) { return l.indexOf(h) === k; }).sort().reverse();
    return '<p class="cp-sub">O fornecedor não tem? Toque em Voltar, e o produto vai de novo para a lista de pedir.</p>' + horas.map(function (h) {
      var l = ja.filter(function (i) { return (i.em || "") === h; });
      return '<section><div class="cp-g"><h4>Copiado ' + esc(quando(h)) + '</h4><button class="link" type="button" data-cp-volta-todos="' + esc(h) + '">Voltar todos</button></div><ul class="cp-lin cp-ja">' + l.map(function (i) {
        return "<li><span>" + esc(i.nome) + "<small>" + esc(i.qtd + " " + i.unid) + '</small></span><span><button class="btn small" type="button" data-cp-volta="' + esc(i.id) + '" aria-label="Voltar ' + esc(i.nome) + '">Voltar</button></span></li>';
      }).join("") + "</ul></section>";
    }).join("");
  }
  function marcar(ids, estado) {
    var mudou = {};
    ids.forEach(function (id) { if (qtd[id]) mudou[id] = qtd[id]; });
    return api("POST", "/api/compras/lista", { compra: d.lista.compra, ids: ids, estado: estado, qtd: mudou }).then(function (l) { d.lista = l; });
  }
  function copiarTexto(t) {
    var velho = function () {
      var a = document.createElement("textarea"), ok = false;
      a.value = t; a.style.cssText = "position:fixed;top:0;opacity:0"; document.body.appendChild(a); a.select();
      try { ok = document.execCommand("copy"); } catch (e) {}
      a.remove();
      return ok;
    };
    if (!navigator.clipboard) return Promise.resolve(velho());
    return navigator.clipboard.writeText(t).then(function () { return true; }, velho);
  }

  /* ---------- tela ---------- */
  function pinta() {
    var c = $("#cp-corpo");
    if (!c) return;
    if (!d) { c.innerHTML = '<p class="px-vazio">Carregando…</p>'; return; }
    var foco = document.activeElement && document.activeElement.id === "cp-cod", dets = [].map.call(c.querySelectorAll("details"), function (x) { return x.open; });
    var n = d.lista.itens.filter(function (i) { return i.estado === "aberto"; }).length;
    c.innerHTML = '<div class="px-abas" role="tablist"><button type="button" role="tab" data-cp-aba="compra" aria-selected="' + (aba === "compra") + '">Compra</button><button type="button" role="tab" data-cp-aba="lista" aria-selected="' + (aba === "lista") + '">Fornecedores' + (n ? " (" + n + ")" : "") + "</button></div>" + (aba === "compra" ? htmlCompra() : htmlLista());
    if (dets.length) c.querySelectorAll("details").forEach(function (x, i) { if (dets[i]) x.open = true; });
    if (foco && $("#cp-cod")) { $("#cp-cod").focus(); $("#cp-cod").setSelectionRange(99, 99); }
  }
  function recebe(r) {
    // compra nova: a seleção e as quantidades mexidas da antiga não valem mais
    var chave = r.lista.compra + "|" + (r.lista.em || "");
    if (chave !== listaDe) { sel = {}; qtd = {}; ultimo = null; listaDe = chave; }
    var igual = d && JSON.stringify([d.pedido, d.andando, d.resultado, d.lista]) === JSON.stringify([r.pedido, r.andando, r.resultado, r.lista]);
    d = r;
    if (!igual) pinta();
  }
  function carregar() {
    clearTimeout(relogio);
    if (!aberta() || !admin()) return;
    api("GET", "/api/compras").then(function (r) { if (aberta() && !ocupado) recebe(r); }).catch(function (e) { diz("Não consegui carregar: " + e.message, "ruim"); }).then(function () {
      if (aberta() && !document.hidden) relogio = setTimeout(carregar, d && d.andando ? 6000 : 60000);
    });
  }
  function abrir() {
    if (!admin()) return;
    var velho = $("#modal"), div = document.createElement("div");
    if (velho) velho.remove();
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="cp-t"><h3 id="cp-t">Fazer compras</h3><div id="cp-msg" class="px-msg" role="status"></div><div id="cp-corpo" class="cp"></div></div>';
    div.addEventListener("click", clique);
    div.addEventListener("input", function (ev) { if (ev.target.id === "cp-cod") codigo = ev.target.value; });
    div.addEventListener("change", function (ev) { var k = ev.target.dataset.cpData; if (k) { escolha[k] = ev.target.value; diz(""); pinta(); } });
    div.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (!codigo.trim()) return $("#cp-cod").focus();
      faz(api("POST", "/api/compras/codigo", { codigo: codigo }).then(function (r) { codigo = ""; recebe(r); }));
    });
    window.scrollTo(0, 0);
    document.body.appendChild(div);
    certeza = false;
    escolha = null;
    pinta();
    carregar();
  }
  function faz(promessa) {
    ocupado = true;
    diz("");
    return promessa.catch(function (e) { diz(e.message.charAt(0).toUpperCase() + e.message.slice(1), "ruim"); }).then(function () { ocupado = false; pinta(); carregar(); });
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b || ocupado) return;
    var x = b.dataset, linha = b.closest(".cp-i"), i = linha && d.lista.itens.find(function (y) { return y.id === linha.dataset.id; });
    if (x.cpAba) { aba = x.cpAba; certeza = false; diz(""); pinta(); $("#modal").scrollTop = 0; return; }
    if (x.cpVista) { vista = x.cpVista; pinta(); $("#modal").scrollTop = 0; return; }
    if (x.cpTipo) { escolha = padrao(Number(x.cpTipo)); diz(""); return pinta(); }
    if ("cpRotina" in x) { escolha = padrao(escolha.tipo); diz(""); return pinta(); }
    if ("cpNao" in x) { certeza = false; return pinta(); }
    if ("cpFazer" in x) {
      var erro = !escolha.de || !escolha.ate ? "Preencha as duas datas das vendas." : escolha.de > escolha.ate ? "A primeira data tem de vir antes da segunda."
        : escolha.ate > d.agora.slice(0, 10) ? "A segunda data não pode passar de hoje." : (Date.parse(escolha.ate) - Date.parse(escolha.de)) / 86400000 > 6 ? "O período pode ter no máximo 7 dias." : "";
      if (erro) return diz(erro, "ruim");
      diz("");
      if (!certeza && d.resultado && d.resultado.em.slice(0, 10) === d.agora.slice(0, 10)) { certeza = true; return pinta(); }
      certeza = false;
      b.disabled = true;
      b.textContent = "Chamando o robô…";
      return faz(api("POST", "/api/compras/fazer", { compra: escolha.tipo, de: escolha.de, ate: escolha.ate }).then(recebe));
    }
    if (i && "cpSel" in x) { if (sel[i.id]) delete sel[i.id]; else sel[i.id] = true; ultimo = null; return pinta(); }
    if (i && ("cpMais" in x || "cpMenos" in x)) { qtd[i.id] = Math.max(1, q(i) + ("cpMais" in x ? 1 : -1)); return pinta(); }
    if (x.cpGrupo) {
      var l = abertosDo(x.cpGrupo), todos = l.every(function (y) { return sel[y.id]; });
      l.forEach(function (y) { if (todos) delete sel[y.id]; else sel[y.id] = true; });
      ultimo = null;
      return pinta();
    }
    if (x.cpVolta || "cpVoltaTodos" in x) {
      var volta = x.cpVolta ? [x.cpVolta] : d.lista.itens.filter(function (y) { return y.estado === "enviado" && (y.em || "") === x.cpVoltaTodos; }).map(function (y) { return y.id; });
      return faz(marcar(volta, "aberto").then(function () { ultimo = null; return volta.length; })).then(function () { if (!$("#cp-msg").textContent) diz(volta.length === 1 ? "Voltou para a lista de pedir." : "Voltaram para a lista de pedir."); });
    }
    if ("cpDesfaz" in x) { var u = ultimo; return faz(marcar(u.ids, "aberto").then(function () { ultimo = null; u.ids.forEach(function (id) { sel[id] = true; }); })); }
    if ("cpCopia" in x) {
      var vai = abertosDo().filter(function (y) { return sel[y.id]; }), t = mensagem(vai), ids = vai.map(function (y) { return y.id; });
      return faz(copiarTexto(t).then(function (foi) { return marcar(ids, "enviado").then(function () { ultimo = { ids: ids, texto: t, foi: foi }; sel = {}; }); }));
    }
  }
  // cartão da tela inicial e item do menu (os dois têm data-act="compras")
  document.addEventListener("click", function (ev) {
    if (!ev.target.closest || !ev.target.closest('[data-act="compras"]')) return;
    var f = $("#btn-menu-fechar"), m = $("#menu");
    if (f && m && m.classList.contains("aberto")) f.click();
    aba = "compra";
    abrir();
  });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && aberta()) carregar(); });
})();

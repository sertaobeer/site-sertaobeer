/* Pix a pagar (v2026.12.24a)
   Arquivo separado do app.js. A equipe cadastra o pagamento; o administrador copia a chave e o valor, paga no banco,
   marca como pago e anexa o comprovante, que todos veem. Dados e avisos: /api/pix (_worker.js). */
(function () {
  "use strict";
  var CADA = 3 * 60000; // confere a contagem a cada 3 min
  var aba = "pendente", lista = null, resumo = null, avisos = null, ultima = 0, sessaoVista = "";
  var pagando = null; // { id, arquivos } do cartão aberto em "Já paguei"
  var form = null; // rascunho do cadastro: não se perde se a página fechar sem querer
  var ocupado = false;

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
  // abre a câmera/galeria/arquivos; o seletor é criado na hora para o mesmo arquivo poder ser escolhido de novo
  function escolher(depois) {
    var i = document.createElement("input");
    i.type = "file";
    i.accept = "image/*,application/pdf";
    i.multiple = true;
    i.id = "px-arquivo";
    i.hidden = true;
    i.addEventListener("change", function () {
      Promise.all([].slice.call(i.files, 0, 4).map(lerArquivo)).then(depois).catch(function (e) { diz(e.message, "ruim"); }).then(function () { i.remove(); });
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
    }).join("") + '<button class="btn small" type="button" data-px-junta>' + (arqs.length ? "Adicionar outro" : oque) + "</button></div>";
  }
  function htmlItem(p) {
    var adm = admin(), pago = p.status === "pago", t = tipoChave(p.chave), aberto = pagando && pagando.id === p.id;
    var arqs = function (tipo, rot) {
      var l = p.arquivos.filter(function (a) { return a.tipo === tipo; });
      return l.map(function (a, i) { return '<button class="link" type="button" data-px-ver="' + a.id + '">Ver ' + rot + (l.length > 1 ? " " + (i + 1) : "") + "</button>"; }).join("");
    };
    var comp = arqs("comprovante", "comprovante"), nota = arqs("nota", "nota fiscal"), h = "";
    h += '<div class="px-cab"><b>' + esc(p.empresa) + '</b><b class="px-v">' + brl(p.centavos) + "</b></div>";
    h += '<p class="px-sub">' + (p.nota ? "Nota " + esc(p.nota) + " · " : "") + "Cadastrado por " + esc(p.por) + ", " + dia(p.criado_em) + "</p>";
    if (p.alterado_em) h += '<p class="px-alerta">Alterado por ' + esc(p.alterado_por) + ", " + dia(p.alterado_em) + "</p>";
    if (!pago) h += '<div class="px-chave ' + (p.chave.length > 60 ? "longa" : "") + '"><small>' + t + "</small><span>" + esc(p.chave) + "</span></div>";
    if (p.produtos) h += '<p class="px-prod"><span class="px-sub">Chegando</span>' + esc(p.produtos) + "</p>";
    if (pago) h += '<p class="px-sub">Pago por ' + esc(p.pago_por) + ", " + dia(p.pago_em) + (comp ? "" : " · sem comprovante") + "</p>";
    if (!pago && adm && !aberto)
      h += '<div class="px-bts px-acoes"><button class="btn" type="button" data-px-copia="chave">Copiar chave</button><button class="btn" type="button" data-px-copia="valor">Copiar valor</button><button class="btn primary" type="button" data-px-pagar>Já paguei</button></div>';
    if (aberto)
      h += '<div class="px-pagar"><p>Anexe o comprovante. Se não estiver com ele agora, dá para anexar depois.</p>' + htmlArqs(pagando.arquivos, "Anexar comprovante") +
        '<div class="px-bts"><button class="btn" type="button" data-px-nao>Voltar</button><button class="btn primary" type="button" data-px-confirma>Marcar como pago</button></div></div>';
    if (!pago && !adm) h += '<p class="px-sub">Aguardando pagamento</p>';
    var links = comp + nota;
    if (pago && adm) links += '<button class="link" type="button" data-px-comp>Anexar comprovante</button><button class="link" type="button" data-px-desfaz>Não foi pago</button>';
    if (!pago && (adm || p.meu) && !aberto) links += '<button class="link" type="button" data-px-edita>Corrigir</button><button class="link" type="button" data-px-cancela>Cancelar</button>';
    if (links) h += '<div class="px-links">' + links + "</div>";
    return '<article class="px-item" data-id="' + p.id + '">' + h + "</article>";
  }
  function htmlLista() {
    if (!lista) return '<p class="px-vazio">Carregando…</p>';
    if (!lista.length) return '<p class="px-vazio">' + (aba === "pago" ? "Nenhum Pix pago ainda." : "Nenhum Pix a pagar.") + "</p>";
    return '<div class="px-lista">' + lista.map(htmlItem).join("") + "</div>" + (aba === "pago" && lista.length >= 100 ? '<p class="px-sub">Mostrando os 100 pagamentos mais recentes.</p>' : "");
  }
  function pinta() {
    var c = $("#px-corpo");
    if (!c) return;
    c.innerHTML =
      '<div class="px-abas" role="tablist"><button type="button" role="tab" data-px-aba="pendente" aria-selected="' + (aba === "pendente") + '">A pagar' + (resumo && resumo.n ? " (" + resumo.n + ")" : "") + '</button>' +
      '<button type="button" role="tab" data-px-aba="pago" aria-selected="' + (aba === "pago") + '">Pagos</button></div>' +
      (aba === "pendente" && resumo && resumo.n ? '<div class="px-total"><span>Total a pagar</span><b>' + brl(resumo.centavos) + "</b></div>" : "") + htmlLista();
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
    pagina("Pix a pagar", (admin() ? '<div id="px-avisos"></div>' : "") + '<div id="px-corpo" style="display:grid;gap:14px"></div>', true);
    if (texto) diz(texto, cls);
    pinta();
    carregar();
    if (admin()) lerAvisos();
  }
  function carregar() {
    var qual = aba;
    return api("GET", "/api/pix?status=" + qual).then(function (r) {
      if (qual !== aba) return;
      lista = r.lista;
      contar(r.resumo);
      pinta();
    }).catch(function (e) { diz("Não consegui carregar: " + e.message, "ruim"); });
  }

  /* ---------- cadastro ---------- */
  function abrirForm(p) {
    if (p) form = { id: p.id, rev: p.rev, empresa: p.empresa, chave: p.chave, valor: num(p.centavos), nota: p.nota || "", produtos: p.produtos || "", arquivos: [] };
    else if (!form || form.id) form = { empresa: "", chave: "", valor: "", nota: "", produtos: "", arquivos: [] };
    var f = form;
    var campo = function (k, rot, dica, extra) { return '<div class="field"><label for="px-' + k + '">' + rot + '</label><input id="px-' + k + '" name="' + k + '" value="' + esc(f[k]) + '" placeholder="' + dica + '" ' + (extra || "") + "></div>"; };
    var div = pagina(f.id ? "Corrigir Pix" : "Novo Pix a pagar",
      '<form class="px-form" id="px-form" autocomplete="off" novalidate>' +
      campo("empresa", "Empresa ou pessoa", "Quem vai receber", 'maxlength="100"') +
      '<div class="field"><label for="px-chave">Chave Pix ou copia e cola</label><div class="px-lado"><input id="px-chave" name="chave" maxlength="600" value="' + esc(f.chave) + '" placeholder="CNPJ, telefone, e-mail ou código" autocapitalize="off" spellcheck="false"><button class="btn" type="button" data-px-colar>Colar</button></div></div>' +
      '<div class="px-dupla">' + campo("valor", "Valor (R$)", "0,00", 'inputmode="decimal"') + campo("nota", "Número da nota (opcional)", "Ex.: 12345", 'maxlength="60"') + "</div>" +
      '<div class="field"><label for="px-produtos">Produtos que estão chegando</label><textarea id="px-produtos" name="produtos" maxlength="1500" placeholder="Ex.: 20 caixas de Heineken 600 ml">' + esc(f.produtos) + "</textarea></div>" +
      '<div class="field"><label>Nota fiscal (foto ou PDF)</label><div id="px-form-arqs">' + htmlArqs(f.arquivos, "Anexar nota") + "</div></div>" +
      '<div class="actions"><button class="btn" type="button" data-px-sair>Voltar</button><button class="btn primary" type="submit" id="px-salvar">' + (f.id ? "Salvar" : "Cadastrar") + "</button></div></form>", false);
    $("#px-form", div).addEventListener("input", function (ev) { if (ev.target.name) f[ev.target.name] = ev.target.value; });
    $("#px-valor", div).addEventListener("blur", function (ev) { var c = centavos(ev.target.value); if (c) ev.target.value = f.valor = num(c); });
    $("#px-form", div).addEventListener("submit", function (ev) { ev.preventDefault(); salvar(false); });
  }
  function salvar(confirmar) {
    if (ocupado) return;
    var f = form, foca = function (id, t) { diz(t, "ruim"); $("#px-" + id).focus(); };
    if (f.empresa.trim().length < 2) return foca("empresa", "Preencha a empresa ou pessoa.");
    if (f.chave.trim().length < 5) return foca("chave", "Preencha a chave Pix.");
    if (!centavos(f.valor)) return foca("valor", "Confira o valor. Exemplo: 1.250,00");
    ocupado = true;
    var b = $("#px-salvar");
    b.disabled = true;
    b.textContent = "Salvando…";
    diz("");
    api(f.id ? "PATCH" : "POST", "/api/pix" + (f.id ? "/" + f.id : ""), { empresa: f.empresa, chave: f.chave, valor: f.valor, nota: f.nota, produtos: f.produtos, arquivos: f.arquivos, rev: f.rev, confirmar: confirmar }).then(function (r) {
      var a = r.aviso, saiu = a && (a.whats === "enviado" || a.aparelhos > 0);
      form = null;
      aba = "pendente";
      lista = null;
      abrir((f.id ? "Pix corrigido." : "Pix cadastrado.") + (!a ? "" : saiu ? " O aviso foi enviado para o administrador." : " O aviso automático não saiu: fale com o administrador."), a && !saiu ? "atencao" : "");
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
  function lerAvisos() {
    return Promise.all([api("GET", "/api/pix/avisos"), inscricao()]).then(function (r) {
      var abertoAntes = $("#px-avisos details") && $("#px-avisos details").open;
      avisos = r[0];
      avisos.aqui = !!r[1];
      var el = $("#px-avisos");
      if (!el) return;
      var zap = avisos.whats && avisos.whatsLigado, tem = zap || avisos.aparelhos > 0;
      var iphone = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
      var push = avisos.aqui
        ? '<p>Ligada neste aparelho.</p><div class="px-bts"><button class="btn small" type="button" data-px-testa="aparelho">Testar</button><button class="btn small" type="button" data-px-desliga>Desligar</button></div>'
        : podePush() ? '<p>Aparece na tela mesmo com o painel fechado.</p><div class="px-bts"><button class="btn small" type="button" data-px-liga>Ativar neste aparelho</button></div>'
        : "<p>" + (iphone ? "No iPhone, primeiro instale o painel: no Safari, toque em Compartilhar e em Adicionar à Tela de Início. Depois abra por lá e volte aqui." : "Este navegador não aceita notificações.") + "</p>";
      el.innerHTML = '<details class="px-avisos ' + (tem ? "" : "falta") + '"' + (abertoAntes || !tem ? " open" : "") + "><summary>" +
        (tem ? "Avisos ligados: " + [zap ? "WhatsApp" : "", avisos.aparelhos ? "notificação" : ""].filter(Boolean).join(" e ") : "Escolha onde receber o aviso de Pix novo") + "</summary>" +
        '<div class="px-avisos-corpo"><div class="field"><label for="px-zap">WhatsApp</label>' +
        (avisos.whatsLigado ? "" : "<p>O WhatsApp do site ainda não está configurado no Cloudflare.</p>") +
        '<div class="px-lado"><input id="px-zap" type="tel" inputmode="tel" placeholder="DDD e número" value="' + esc(avisos.whats.replace(/^55/, "")) + '"><button class="btn small" type="button" data-px-zap>Salvar</button></div>' +
        (zap ? '<div class="px-bts"><button class="btn small" type="button" data-px-testa="whats">Testar</button></div>' : "") +
        '</div><div class="field"><label>Notificação</label>' + push + "</div></div></details>";
    }).catch(function (e) { diz("Não consegui ler os avisos: " + e.message, "ruim"); });
  }
  function ligarPush() {
    // a permissão precisa ser pedida direto no toque (exigência do iPhone)
    Notification.requestPermission().then(function (p) {
      if (p !== "granted") throw new Error("a permissão foi negada. Libere as notificações deste site nas configurações do aparelho");
      return navigator.serviceWorker.register("/sw.js").then(function () { return navigator.serviceWorker.ready; });
    }).then(function (reg) {
      var s = avisos.chave.replace(/-/g, "+").replace(/_/g, "/"), b = atob(s), k = new Uint8Array(b.length);
      for (var i = 0; i < b.length; i++) k[i] = b.charCodeAt(i);
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
    }).then(function (sub) { return api("POST", "/api/pix/avisos/aparelho", { inscricao: sub.toJSON() }); })
      .then(function () { diz("Notificação ativada neste aparelho."); return lerAvisos(); })
      .catch(function (e) { diz("Não ativou: " + e.message, "ruim"); });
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
    promessa().then(function () { pagando = null; diz(texto); return carregar(); })
      .catch(function (e) { diz(e.message, "ruim"); if (e.status === 409) { pagando = null; return carregar(); } })
      .then(function () { ocupado = false; b.disabled = false; });
  }
  function clique(ev) {
    var b = ev.target.closest("button");
    if (!b) return;
    var d = b.dataset, art = b.closest(".px-item"), p = art && lista && lista.find(function (x) { return x.id === Number(art.dataset.id); });
    if ("pxNovo" in d) return abrirForm(null);
    if ("pxSair" in d) { if (form && form.id) form = null; return abrir(); }
    if (d.pxAba) { if (d.pxAba !== aba) { aba = d.pxAba; lista = null; pagando = null; diz(""); pinta(); carregar(); } return; }
    if (d.pxVer) return ver(d.pxVer);
    if ("pxColar" in d) {
      return navigator.clipboard.readText().then(function (t) { form.chave = $("#px-chave").value = t.replace(/[\r\n\t]+/g, "").trim(); })
        .catch(function () { $("#px-chave").focus(); diz("O navegador não deixou colar. Segure o dedo no campo e escolha Colar.", "atencao"); });
    }
    if ("pxJunta" in d || d.pxTira) {
      var dono = $("#px-form") ? form : pagando;
      var refaz = function () { if ($("#px-form")) $("#px-form-arqs").innerHTML = htmlArqs(form.arquivos, "Anexar nota"); else pinta(); };
      if (d.pxTira) { dono.arquivos.splice(Number(d.pxTira), 1); return refaz(); }
      return escolher(function (l) { dono.arquivos = dono.arquivos.concat(l).slice(0, 4); refaz(); });
    }
    if ("pxZap" in d) return api("POST", "/api/pix/avisos/whats", { numero: $("#px-zap").value }).then(function (r) { diz(r.whats ? "Número salvo. Toque em Testar para conferir." : "Aviso por WhatsApp desligado."); return lerAvisos(); }).catch(function (e) { diz(e.message, "ruim"); });
    if (d.pxTesta) {
      b.disabled = true;
      return api("POST", "/api/pix/avisos/teste", { onde: d.pxTesta }).then(function (r) {
        var ok = d.pxTesta === "whats" ? r.aviso.whats === "enviado" : r.aviso.aparelhos > 0;
        diz(ok ? "Teste enviado. Veja se chegou." : "O teste não saiu. " + (r.aviso.erro || "Desligue e ative de novo."), ok ? "" : "ruim");
      }).catch(function (e) { diz(e.message, "ruim"); }).then(function () { b.disabled = false; });
    }
    if ("pxLiga" in d) return ligarPush();
    if ("pxDesliga" in d) return inscricao().then(function (s) { return s && api("POST", "/api/pix/avisos/aparelho/remover", { endpoint: s.endpoint }).then(function () { return s.unsubscribe(); }); }).then(function () { diz("Notificação desligada neste aparelho."); return lerAvisos(); }).catch(function (e) { diz(e.message, "ruim"); });
    if (!p) return;
    if (d.pxCopia) return copiar(b, d.pxCopia === "chave" ? p.chave : num(p.centavos).replace(/\./g, ""));
    if ("pxPagar" in d) { pagando = { id: p.id, arquivos: [] }; return pinta(); }
    if ("pxNao" in d) { pagando = null; return pinta(); }
    if ("pxConfirma" in d) return acao(b, function () { return api("POST", "/api/pix/" + p.id + "/pagar", { rev: p.rev, arquivos: pagando.arquivos }); }, "Marcado como pago. A equipe já consegue ver.");
    if ("pxComp" in d) return escolher(function (l) { acao(b, function () { return api("POST", "/api/pix/" + p.id + "/arquivos", { tipo: "comprovante", arquivos: l }); }, "Comprovante anexado."); });
    if ("pxEdita" in d) return abrirForm(p);
    if ("pxCancela" in d || "pxDesfaz" in d) {
      // segundo toque confirma
      if (!d.certeza) { d.certeza = "1"; var rot = b.textContent; b.textContent = "Toque de novo para confirmar"; setTimeout(function () { delete d.certeza; b.textContent = rot; }, 4000); return; }
      if ("pxCancela" in d) return acao(b, function () { return api("DELETE", "/api/pix/" + p.id); }, "Pix cancelado.");
      return acao(b, function () { return api("POST", "/api/pix/" + p.id + "/desfazer", {}); }, "Voltou para A pagar.");
    }
  }
  // cartão da tela inicial e item do menu (os dois têm data-act="pix")
  document.addEventListener("click", function (ev) {
    if (!ev.target.closest || !ev.target.closest('[data-act="pix"]')) return;
    var f = $("#btn-menu-fechar"), m = $("#menu");
    if (f && m && m.classList.contains("aberto")) f.click();
    aba = "pendente";
    lista = null;
    abrir();
  });

  /* ---------- contagem na tela inicial e no menu ---------- */
  window.pixCartao = function () {
    var n = resumo ? resumo.n : 0;
    return { sub: n ? (n === 1 ? "1 pagamento" : n + " pagamentos") + " · " + brl(resumo.centavos) : resumo ? "Nada pendente" : "Cadastrar e ver comprovantes", cls: n && admin() ? "destaque" : "" };
  };
  function contar(r) {
    resumo = r;
    var c = window.pixCartao();
    document.querySelectorAll('.sx-card[data-act="pix"]').forEach(function (el) {
      $("small", el).textContent = c.sub;
      el.classList.toggle("destaque", !!c.cls);
    });
    document.querySelectorAll("#btn-pix .px-n, .pg-gb .px-n").forEach(function (n) { n.hidden = !(r && r.n); n.textContent = r ? r.n : ""; });
  }
  function ciclo() {
    var s = sessao(), b = $("#btn-pix");
    if (b) b.hidden = !s;
    if (!s) { sessaoVista = ""; resumo = null; form = null; return; }
    if (location.hash === "#pix") { history.replaceState(null, "", location.pathname + location.search); aba = "pendente"; lista = null; abrir(); }
    if (document.hidden || (s.t === sessaoVista && Date.now() - ultima < CADA)) return;
    sessaoVista = s.t;
    ultima = Date.now();
    api("GET", "/api/pix/resumo").then(contar).catch(function () {});
  }
  setInterval(ciclo, 2000);
  window.addEventListener("hashchange", ciclo);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) { ultima = 0; ciclo(); } });
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", function (e) { if (e.data && e.data.abrir === "pix") { aba = "pendente"; lista = null; abrir(); } });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ciclo);
  else ciclo();
})();

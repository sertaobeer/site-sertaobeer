/* Entregas Motoboy > App (v2027.01.01zb): quem entra no app dos motoqueiros (/entrega) e onde está cada pedido. Quem chama é o app.js: entregadoresTela(el, { api, esc }). */
(function () {
  "use strict";
  window.entregadoresTela = function (el, op) {
    var esc = op.esc, d = null, msg = "", ruim = false, link = null, pede = "", ocupado = false;
    var brl = function (c) { return "R$ " + (c / 100).toFixed(2).replace(".", ","); };
    var hora = function (ms) { return ms ? new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }) : ""; };
    var fone = function (f) { return f.replace(/^(\d\d)(\d{5})(\d{4})$/, "($1) $2-$3"); };
    var skew = 0, LIM = 600000, pct = function (v) { return String(v).replace(".", ",") + "%"; };
    var minTx = function (ms) { var m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? m + " min" : Math.floor(m / 60) + "h" + ("0" + m % 60).slice(-2); };
    // v2027.01.01zp: tempo desde que o pedido chegou até a 1ª saída. Meta: 10 minutos
    function rel(x) {
      if (!x.chegou || (x.saiu && x.estado === "pegou") || (!x.saiu && /^(voltou|entregue)$/.test(x.estado || ""))) return "";
      var ms = (x.saiu || Date.now() + skew) - x.chegou, c = ms > LIM ? "r" : x.saiu ? "g" : ms >= LIM * 0.7 ? "y" : "";
      return '<em class="eg-t ' + c + '">' + (x.saiu ? "saiu em " : "") + minTx(ms) + "</em>";
    }
    function onde(x) {
      if (x.estado === "rota") return "saiu às " + hora(x.saiu_em);
      if (x.estado === "pegou") return "pegou às " + hora(x.pegou_em) + ", ainda na loja";
      if (x.estado === "voltou") return x.motivo === "a loja tirou do motoqueiro" ? "a loja tirou dele, está livre para outro" : "não entregou: " + (x.motivo || "");
      return "entregue às " + hora(x.entregue_em) + (x.sem_codigo ? ", sem os números do cliente" : "");
    }
    function htmlMeta() {
      var l = d.lib, k = Object.keys(l.por), nome = function (m) { var g = d.lista.filter(function (q) { return q.motoboy === m; })[0]; return g && (g.nome || g.login) || m.split("@")[0]; };
      if (l.valor === null) return '<h4>Saída em até 10 minutos</h4><p class="foot">Nenhum pedido de entrega nesta semana. A meta é ' + pct(l.meta) + ".</p>";
      return '<div class="mb-st ' + (l.valor >= l.meta ? "ok" : "nao") + '"><span><b>' + (l.valor >= l.meta ? "Batendo a meta da loja" : "Abaixo da meta da loja") + "</b><small>" + l.bom + " de " + l.n + " pedidos da semana saíram em até 10 min (meta " + pct(l.meta) + ')</small></span><span class="mb-st-v"><b>' + pct(l.valor) + "</b></span></div>" +
        (k.length ? '<p class="foot">' + k.sort(function (a, b) { return l.por[b].n - l.por[a].n; }).map(function (m) { return "<b>" + esc(nome(m)) + "</b> " + l.por[m].bom + " de " + l.por[m].n; }).join(" · ") + "</p>" : "");
    }
    function chegou(r) { d = r; skew = r.t - Date.now(); LIM = r.limite; }
    function pinta() {
      if (!el.isConnected || !el.querySelector("#eg")) return;
      var r = d.rota, aberto = d.loja.concat(r.filter(function (x) { return x.estado !== "entregue"; })), feito = r.filter(function (x) { return x.estado === "entregue"; });
      var linha = function (x) {
        return '<li><span><b>' + esc(x.cliente || "Pedido " + x.id) + "</b> " + brl(x.centavos) + "<small>" + (x.estado ? esc(x.nome) + ", " + esc(onde(x)) : "nenhum motoqueiro pegou ainda") + "</small></span>" + rel(x) + (x.estado === "rota" || x.estado === "pegou" ? '<button class="link" type="button" data-eg-solta="' + x.id + '">' + (pede === "s" + x.id ? "Confirmar" : "Tirar dele") + "</button>" : "") + "</li>";
      };
      var gente = d.lista.slice().sort(function (a, b) { return (b.acesso > a.acesso) - (b.acesso < a.acesso) || (a.nome || a.login || a.motoboy).localeCompare(b.nome || b.login || b.motoboy, "pt-BR"); });
      el.querySelector("#eg").innerHTML =
        (msg ? '<p class="foot ' + (ruim ? "d-bad" : "d-ok") + '"><b>' + esc(msg) + "</b></p>" : "") +
        (link ? '<div class="eg-link"><b>Link de ' + esc(link.nome) + '</b><p>Mande só para ' + esc(link.nome) + ". Vale por 48 horas e funciona uma vez.</p><input readonly aria-label=\"Link de acesso\" value=\"" + esc(link.url) + '"><div><button class="btn small primary" type="button" data-eg-copia>Copiar</button><a class="btn small" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent("Oi, " + link.nome + ". Este é o seu acesso ao app de entregas da Sertão Beer. Abra e crie a sua senha: " + link.url) + '">Mandar no WhatsApp</a></div></div>' : "") +
        htmlMeta() + "<h4>Entregas do nosso app</h4>" + (aberto.length ? '<ul class="eg-l">' + aberto.map(linha).join("") + "</ul>" : '<p class="foot">Nenhum pedido de entrega agora.</p>') +
        (feito.length ? '<details class="if-lista"><summary>Entregues hoje: ' + feito.length + '</summary><ul class="eg-l">' + feito.map(linha).join("") + "</ul></details>" : "") +
        "<h4>Acesso dos motoqueiros</h4>" + (gente.length ? '<ul class="eg-l">' + gente.map(function (g) {
          var nome = g.nome || g.login || g.motoboy, k = esc(g.motoboy), c = pede === "c" + g.motoboy, t = pede === "t" + g.motoboy;
          return '<li><span><b>' + esc(nome) + "</b><small>" + (g.acesso === "sim" ? "entra com " + esc(g.email || fone(g.fone)) : g.acesso === "convite" ? "link enviado, falta criar a senha" : "sem acesso") + "</small></span>" + (d.admin ? "<span class=\"eg-b\">" + (g.acesso ? '<button class="link" type="button" data-eg-tira="' + k + '">' + (t ? "Confirmar" : "Tirar") + "</button>" : "") + '<button class="btn small' + (g.acesso ? "" : " primary") + '" type="button" data-eg-cria="' + k + '">' + (c ? "Confirmar" : g.acesso ? "Link novo" : "Criar acesso") + "</button></span>" : "") + "</li>";
        }).join("") + "</ul>" : '<p class="foot">Nenhum motoqueiro cadastrado.</p>') +
        (d.admin ? '<div class="toolbar"><input id="eg-novo" maxlength="60" placeholder="Nome de outro motoqueiro" aria-label="Nome de outro motoqueiro" autocomplete="off"><button class="btn" type="button" data-eg-novo>Criar acesso</button></div>' : "") +
        '<p class="foot">O motoqueiro entra em ' + esc(location.host) + "/entrega e vê só os pedidos que estão com ele.</p>";
    }
    function envia(corpo, certo) {
      if (ocupado) return;
      ocupado = true; pede = "";
      el.querySelectorAll("#eg button").forEach(function (b) { b.disabled = true; });
      return op.api("POST", "/api/entregadores", corpo).then(function (r) { chegou(r); ruim = false; msg = certo || ""; link = r.link ? { nome: corpo.nome, url: location.origin + "/entrega#convite=" + r.link } : null; }, function (e) { ruim = true; msg = e.message; }).then(function () { ocupado = false; pinta(); var l = el.querySelector(".eg-link"); if (l) l.scrollIntoView({ block: "nearest" }); });
    }
    el.innerHTML = '<div id="eg"><p class="foot">Carregando…</p></div>';
    el.querySelector("#eg").addEventListener("click", function (e) {
      var b = e.target.closest("button"), x = b && b.dataset;
      if (!b) return;
      if (x.egCopia !== undefined) {
        var i = el.querySelector(".eg-link input"); i.select();
        return (navigator.clipboard ? navigator.clipboard.writeText(i.value) : Promise.reject()).catch(function () { document.execCommand("copy"); }).then(function () { b.textContent = "Copiado"; });
      }
      if (x.egSolta) { if (pede !== "s" + x.egSolta) { pede = "s" + x.egSolta; return pinta(); } return envia({ acao: "soltar", id: Number(x.egSolta) }, "Pedido liberado. Outro motoqueiro já pode ler o QR Code."); }
      if (x.egTira) { if (pede !== "t" + x.egTira) { pede = "t" + x.egTira; return pinta(); } return envia({ acao: "tirar", motoboy: x.egTira }, "Acesso retirado."); }
      if (x.egCria) {
        var g = d.lista.filter(function (q) { return q.motoboy === x.egCria; })[0];
        // link novo apaga a senha atual: pede confirmação
        if (g.acesso && pede !== "c" + x.egCria) { pede = "c" + x.egCria; return pinta(); }
        return envia({ acao: "convite", motoboy: g.motoboy, nome: g.nome || g.login || g.motoboy });
      }
      if (x.egNovo !== undefined) {
        var n = el.querySelector("#eg-novo").value.replace(/\s+/g, " ").trim();
        if (n.length < 2) { ruim = true; msg = "Escreva o nome do motoqueiro."; return pinta(); }
        var ja = d.lista.filter(function (q) { return q.nome.toLowerCase() === n.toLowerCase() || q.motoboy === n.toLowerCase(); })[0];
        if (ja) { ruim = true; msg = ja.nome + " já está na lista. Use o botão ao lado do nome."; return pinta(); }
        envia({ acao: "convite", motoboy: n, nome: n });
      }
    });
    op.api("GET", "/api/entregadores").then(function (r) { chegou(r); pinta(); }, function (e) { var q = el.querySelector("#eg"); if (q) q.innerHTML = '<p class="d-bad">Não consegui carregar: ' + esc(e.message) + "</p>"; });
    // com a tela aberta, atualiza sozinha; não mexe enquanto alguém digita, confirma ou copia o link
    var gira = setInterval(function () {
      var q = el.querySelector("#eg"), n = el.querySelector("#eg-novo");
      if (!el.isConnected || !q) return clearInterval(gira);
      if (document.hidden || !d || ocupado || pede || link || (n && (n.value || n === document.activeElement))) return;
      op.api("GET", "/api/entregadores").then(function (r) {
        if (ocupado || pede || link || (n && n.value)) return;
        var aberta = q.querySelector("details[open]");
        chegou(r); pinta();
        if (aberta && q.querySelector("details")) q.querySelector("details").open = true;
      }, function () {});
    }, 15000);
  };
})();

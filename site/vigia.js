/* v2026.12.14v (+14h) · Vigia dos robôs
   Arquivo separado do app.js: luz verde/vermelha de cada robô (menu › Robôs) e faixa vermelha no topo
   quando algum robô parou. Só para administradores. Os dados vêm de GET /api/vigia (_worker.js). */
(function () {
  "use strict";
  var CADA = 5 * 60000; // busca o estado a cada 5 min
  var estado = null, ultimaBusca = 0, sessaoVista = "";
  function $(s) { return document.querySelector(s); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function sessao() {
    try { var g = JSON.parse(localStorage.getItem("conf-sessao") || "null"); return g && g.t && g.u && g.u.admin ? g.t : ""; } catch (e) { return ""; }
  }
  function api(met, url, body) {
    return fetch(url, { method: met, headers: { "Content-Type": "application/json", "X-Sessao": encodeURIComponent(sessao()) }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.erro || "erro " + r.status); return j; }); });
  }
  function quando(iso) {
    if (!iso) return "nunca";
    var hoje = new Date(), d = iso.slice(0, 10);
    var ymd = function (x) { return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0"); };
    var ontem = new Date(hoje.getTime() - 86400000);
    var h = iso.slice(11, 16);
    if (d === ymd(hoje)) return "hoje às " + h;
    if (d === ymd(ontem)) return "ontem às " + h;
    return d.slice(8, 10) + "/" + d.slice(5, 7) + " às " + h;
  }
  function vermelhos() { return estado ? estado.robos.filter(function (r) { return r.cor === "vermelho"; }) : []; }

  /* ---------- estilo (fica aqui para não mexer no estilo.css) ---------- */
  var css = document.createElement("style");
  css.textContent =
    ".vg-faixa{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;background:var(--bad-bg);color:var(--bad);border-radius:14px;padding:12px 18px;margin:0 0 12px;font-size:14px}" +
    ".vg-pt{flex:none;width:9px;height:9px;border-radius:50%;background:var(--bad)}.vg-tx{flex:1;min-width:0}.vg-faixa b{font-weight:700}.vg-faixa .btn{margin-left:auto}.vg-faixa .vg-x{background:none;border:0;color:inherit;font-size:20px;line-height:1;cursor:pointer;padding:0 4px}" +
    ".vg-lista{display:flex;flex-direction:column;gap:8px}" +
    ".vg-item{display:grid;grid-template-columns:18px 1fr auto;gap:4px 12px;align-items:start;border:1px solid var(--line);border-radius:14px;padding:12px 14px}" +
    ".vg-item.vermelho{border-color:var(--bad);background:var(--bad-bg)}" +
    ".vg-luz{width:14px;height:14px;border-radius:50%;margin-top:3px;background:var(--line-strong)}" +
    ".vg-luz.verde{background:#1fa463;box-shadow:0 0 0 3px rgba(31,164,99,.18)}.vg-luz.vermelho{background:var(--bad);box-shadow:0 0 0 3px rgba(192,54,44,.2)}" +
    ".vg-nome{font-weight:700}.vg-sub{color:var(--muted);font-size:12.5px}.vg-quando{font-size:13px;text-align:right;white-space:nowrap}" +
    ".vg-motivo{grid-column:2/4;font-size:13.5px;color:var(--bad)}.vg-item:not(.vermelho) .vg-motivo{color:var(--muted)}.vg-fazer{grid-column:2/4;font-size:13.5px}" +
    ".vg-acoes{grid-column:2/4;display:flex;gap:8px;align-items:center}.vg-acoes .link{font-size:12px;color:var(--muted)}" +
    ".vg-cod{grid-column:2/4;background:#fff;color:#151515;border:1px solid var(--line-strong);border-radius:12px;padding:12px 14px;font-size:14px}.vg-cod p{margin:0 0 10px}.vg-cod p:last-child{margin:0}.vg-cod label{display:block;font-weight:600;margin:0 0 10px}.vg-cod label span{display:flex;gap:8px;margin-top:4px}.vg-cod input{flex:1;min-width:0;font:13px monospace;padding:8px}" +
    ".vg-whats{border-top:1px solid var(--line);padding-top:12px;font-size:14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}" +
    "@media(max-width:700px){.vg-faixa{flex-wrap:nowrap;padding:6px 6px 6px 14px;font-size:13.5px;margin-bottom:8px}.vg-tx{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.vg-faixa .btn{flex:none;min-height:36px;padding:6px 14px}.vg-faixa .vg-x{flex:none;width:40px;height:40px;padding:0}}" +
    ".vg-ponto{display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--bad);margin-left:6px;vertical-align:middle}";
  document.head.appendChild(css);

  /* ---------- botão no menu (Ajustes) ---------- */
  function botaoMenu() {
    var b = $("#btn-vigia");
    if (b) return b;
    var antes = $("#btn-config");
    if (!antes || !antes.parentNode) return null;
    b = document.createElement("button");
    b.className = "mi";
    b.id = "btn-vigia";
    b.type = "button";
    b.hidden = true;
    b.innerHTML = '<span class="mi-ic"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="8" width="14" height="11" rx="3" /><path d="M12 4v4M9 13h.01M15 13h.01M9.5 16.5h5M3 12v3M21 12v3" /></svg></span>' +
      '<span class="mi-t"><b>Robôs<span id="vg-ponto"></span></b><small>Verde = funcionando · vermelho = parou</small></span>';
    antes.parentNode.insertBefore(b, antes);
    b.addEventListener("click", function () {
      var f = $("#btn-menu-fechar");
      if (f) f.click();
      abrir();
    });
    return b;
  }

  /* ---------- faixa vermelha no topo ---------- */
  function faixa() {
    var msg = $("#msg");
    if (!msg) return;
    var el = $("#vigia-faixa");
    var vs = sessao() ? vermelhos() : [];
    var chave = vs.map(function (r) { return r.id; }).join(",");
    if (!vs.length || sessionStorage.getItem("vigia-x") === chave) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "vigia-faixa";
      msg.parentNode.insertBefore(el, msg);
    }
    var nomes = vs.map(function (r) { return r.nome; });
    el.innerHTML = '<div class="vg-faixa" role="alert"><span class="vg-pt" aria-hidden="true"></span><span class="vg-tx"><b>' + (vs.length === 1 ? "Robô parado: " : vs.length + " robôs parados: ") + "</b>" + esc(nomes.join(", ")) +
      (vs.length === 1 && vs[0].motivo ? " · " + esc(vs[0].motivo) : "") + '</span><button class="btn small" type="button" id="vg-ver">Ver robôs</button><button class="vg-x" type="button" id="vg-x" title="Esconder até mudar" aria-label="Esconder aviso">×</button></div>';
    $("#vg-ver").onclick = abrir;
    $("#vg-x").onclick = function () { sessionStorage.setItem("vigia-x", chave); faixa(); };
  }

  /* ---------- janela "Robôs" ---------- */
  function htmlLista() {
    if (!estado) return '<p class="foot">Carregando…</p>';
    var itens = estado.robos.map(function (r) {
      var acao = r.silenciado
        ? '<button class="link" type="button" data-vg-sil="' + r.id + '" data-v="0">Voltar a vigiar</button><span class="vg-sub">Não está sendo vigiado</span>'
        : '<button class="link" type="button" data-vg-sil="' + r.id + '" data-v="1">Não vigiar este robô</button>';
      return '<div class="vg-item ' + r.cor + '">' +
        '<span class="vg-luz ' + r.cor + '" aria-label="' + r.cor + '"></span>' +
        '<div><div class="vg-nome">' + esc(r.nome) + '</div><div class="vg-sub">' + esc(r.onde) + "</div></div>" +
        '<div class="vg-quando"><span class="vg-sub">Última notícia</span><br><b>' + esc(quando(r.ultimo)) + "</b></div>" +
        (r.motivo ? '<div class="vg-motivo">' + esc(r.motivo) + "</div>" : "") +
        (r.fazer ? '<div class="vg-fazer"><b>O que fazer:</b> ' + esc(r.fazer) + "</div>" : "") +
        (r.info ? '<div class="vg-fazer vg-sub">' + esc(r.info) + "</div>" : "") +
        (r.id === "ifood" ? '<div class="vg-acoes"><button class="btn small" type="button" data-vg-cod="1">Ligar em um computador</button></div><div class="vg-cod" id="vg-cod" hidden></div>' : "") +
        '<div class="vg-acoes">' + acao + "</div></div>";
    }).join("");
    var w = estado.whats || {};
    var whats = w.ligado
      ? "📲 <b>Aviso no WhatsApp: ligado.</b> Quando um robô fica vermelho, chega mensagem (das 7h às 22h; repete a cada 6 h se continuar parado)." +
        (w.ultimoEnvio ? " Último aviso: " + esc(quando(w.ultimoEnvio)) + "." : "") +
        (w.erro ? ' <span style="color:var(--bad)">Falhou ' + esc(quando(w.erroEm)) + ": " + esc(w.erro) + "</span>" : "") +
        ' <button class="btn small" type="button" id="vg-teste">Mandar teste</button>'
      : "📲 <b>Aviso no WhatsApp: desligado.</b> Falta configurar no Cloudflare (GREEN_ID_INSTANCE, GREEN_TOKEN e VIGIA_WHATS). Enquanto isso, o aviso aparece só aqui no site.";
    return '<div class="vg-lista">' + itens + '</div><div class="vg-whats">' + whats + '</div><p class="foot" id="vg-st"></p>';
  }
  function abrir() {
    var velho = $("#modal");
    if (velho) velho.remove();
    codIfood = "";
    var div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="vg-t" style="max-width:720px">' +
      '<h3 id="vg-t">Robôs</h3><p class="foot">🟢 em dia · 🔴 parado ou com erro · ⚪ sem vigiar ou sem notícia. Atualiza sozinho a cada 5 minutos.</p>' +
      '<div id="vg-corpo">' + htmlLista() + "</div>" +
      '<div class="actions"><button class="btn" type="button" id="vg-atualizar">Atualizar</button><button class="btn primary" type="button" data-act="fechar-modal">Fechar</button></div></div>';
    document.body.appendChild(div);
    div.addEventListener("click", function (ev) {
      if (ev.target === div) div.remove();
      var b = ev.target.closest && ev.target.closest("button");
      if (!b) return;
      if (b.id === "vg-atualizar") buscar(true);
      if (b.id === "vg-teste") {
        b.disabled = true;
        api("POST", "/api/vigia/teste", {}).then(function () { st("✓ Mensagem de teste enviada. Confira no WhatsApp."); }).catch(function (e) { st(e.message, true); }).then(function () { b.disabled = false; });
      }
      // v2026.12.29j: código só da extensão do iFood, para colar em Configurar
      if (b.dataset.vgCod === "1") {
        codIfood = '<p><b>Gerar um código novo?</b> Se a extensão do iFood já estiver ligada com um código gerado aqui, ela para até receber o novo.</p><button class="btn small primary" type="button" data-vg-cod="2">Gerar código</button>';
        mostrarCod();
      }
      if (b.dataset.vgCod === "2") {
        b.disabled = true;
        api("POST", "/api/vigia/codigo-ifood", {}).then(function (j) {
          codIfood = '<p>A extensão 3.7 se liga sozinha quando um administrador abre o site neste Chrome. Só se precisar: em chrome://extensions, abra <b>Detalhes › Opções da extensão</b> e cole:</p>' +
            '<label>Endereço do site<span><input readonly value="' + esc(location.origin) + '" /><button class="btn small" type="button" data-vg-copia="1">Copiar</button></span></label>' +
            '<label>Código do robô<span><input readonly value="' + esc(j.codigo) + '" /><button class="btn small" type="button" data-vg-copia="1">Copiar</button></span></label>' +
            "<p>Depois clique em <b>Salvar</b>. O código só aparece agora. Se perder, gere outro.</p>";
          mostrarCod();
        }).catch(function (e) { b.disabled = false; st(e.message, true); });
      }
      if (b.dataset.vgCopia) {
        var inp = b.parentNode.querySelector("input");
        var ok = function () { b.textContent = "Copiado"; setTimeout(function () { b.textContent = "Copiar"; }, 2000); };
        inp.select();
        if (navigator.clipboard) navigator.clipboard.writeText(inp.value).then(ok, function () { if (document.execCommand("copy")) ok(); });
        else if (document.execCommand("copy")) ok();
      }
      if (b.dataset.vgSil) {
        api("POST", "/api/vigia/silenciar", { id: b.dataset.vgSil, silenciar: b.dataset.v === "1" }).then(function () { buscar(true); }).catch(function (e) { st(e.message, true); });
      }
    });
    buscar(true);
  }
  var codIfood = ""; // fica só na memória enquanto a janela está aberta
  function mostrarCod() { var el = $("#vg-cod"); if (el) { el.innerHTML = codIfood; el.hidden = !codIfood; } }
  function st(t, ruim) { var el = $("#vg-st"); if (el) { el.textContent = t; el.style.color = ruim ? "var(--bad)" : "var(--ok)"; } }
  function desenhar() {
    // v2026.12.14h: avisa o "O que falta hoje" (app.js) quando o estado dos robôs muda
    window.vigiaEstado = estado;
    try { document.dispatchEvent(new Event("vigia:estado")); } catch (e) {}
    var c = $("#vg-corpo");
    if (c) { c.innerHTML = htmlLista(); mostrarCod(); }
    var p = $("#vg-ponto");
    if (p) p.className = vermelhos().length ? "vg-ponto" : "";
    faixa();
  }

  /* ---------- busca ---------- */
  function buscar(forcar) {
    var s = sessao();
    var b = botaoMenu();
    if (b) b.hidden = !s;
    if (!s) { estado = null; desenhar(); return; }
    if (!forcar && Date.now() - ultimaBusca < CADA && s === sessaoVista) return;
    ultimaBusca = Date.now();
    sessaoVista = s;
    return api("GET", "/api/vigia").then(function (j) { estado = j; desenhar(); }).catch(function (e) { if ($("#vg-corpo")) st("Não consegui ler os robôs: " + e.message, true); });
  }
  function ciclo() { buscar(false); }
  setInterval(ciclo, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) ciclo(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(ciclo, 1500); });
  else setTimeout(ciclo, 1500);
  (window.pgAtualiza = window.pgAtualiza || {})["#vg-corpo"] = function () { return buscar(true); }; // v2026.12.31z: ícone de atualizar
})();

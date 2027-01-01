/* App do motoqueiro (v2027.01.01zb; Tálisson, 01/01). Entra com celular e senha, lê o QR do pedido de entrega e vê só os pedidos que estão com ele.
   Quem cria o acesso é o administrador, em Entregas Motoboy > App. O servidor é o entregaApi, no _worker.js. */
(function () {
  "use strict";
  var DES = {
    qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18v2M18 18h2v2h-2z", mapa: "M12 21s7-6.3 7-12a7 7 0 1 0-14 0c0 5.7 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    fone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z", volta: "M19 12H5M12 19l-7-7 7-7", conversa: "M4 5h16v11H9l-5 4z"
  };
  var tela = document.getElementById("tela"), barra = document.getElementById("barra"), sub = document.getElementById("sub"), cam = document.getElementById("camera");
  var token = null, dados = null, vista = "lista", qual = 0, erro = "", ocupado = false, convite = "", quem = "", pendente = "", rasc = {};
  try { token = localStorage.getItem("entrega_sessao"); } catch (e) { /* sem memória: vale até fechar */ }

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function brl(c) { return "R$\u00a0" + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function svg(d) { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + DES[d] + '"/></svg>'; }
  function hora(ms) { return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }); }
  function guarda(t) { token = t; try { if (t) localStorage.setItem("entrega_sessao", t); else localStorage.removeItem("entrega_sessao"); } catch (e) { /* segue */ } }
  function codigoDe(t) { var m = /[?&]c=([A-Za-z0-9]{6})(?![A-Za-z0-9])/.exec(t) || /^\s*([A-Za-z0-9]{6})\s*$/.exec(t); return m ? m[1].toUpperCase() : ""; }
  function achar(id) { return ((dados && dados.pedidos) || []).filter(function (p) { return p.id === id; })[0]; }

  function api(metodo, caminho, corpo) {
    return fetch("/api/entrega/" + caminho, { method: metodo, headers: Object.assign({ "content-type": "application/json" }, token ? { "x-entrega": token } : {}), body: corpo ? JSON.stringify(corpo) : undefined, cache: "no-store" })
      .catch(function () { throw new Error("Sem internet. Tente de novo."); })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok) return d;
          if (r.status === 401) { guarda(null); dados = null; vista = "lista"; }
          var t = d.erro || "não deu certo, tente de novo";
          throw new Error(t.charAt(0).toUpperCase() + t.slice(1) + ".");
        });
      });
  }
  // um envio por vez; o botão fica apagado enquanto espera
  function faz(metodo, caminho, corpo, depois) {
    if (ocupado) return;
    ocupado = true; erro = "";
    document.querySelectorAll("button").forEach(function (b) { b.disabled = true; });
    return api(metodo, caminho, corpo).then(function (d) { ocupado = false; depois(d); }, function (e) { ocupado = false; erro = e.message; }).then(function () { pinta(); document.querySelectorAll(".camera button").forEach(function (b) { b.disabled = false; }); });
  }
  function recebe(d) { dados = d; if (d.t) d.skew = d.t - Date.now(); if (d.abre) { qual = d.abre; vista = "pedido"; } }
  function entrou(d) { guarda(d.token); quem = d.nome; convite = ""; rasc = {}; history.replaceState(null, "", "/entrega"); dados = null; carrega(); }
  function carrega() {
    return api("GET", "eu").then(function (d) {
      recebe(d); erro = "";
      if (!pendente) return;
      var c = pendente; pendente = "";
      history.replaceState(null, "", "/entrega");
      return api("POST", "ler", { codigo: c }).then(recebe);
    }).catch(function (e) { erro = token ? e.message : ""; }).then(pinta);
  }

  // v2027.01.01zp: quanto falta para sair, 10 min desde que o pedido chegou na loja
  function prazo(ms) { var f = dados.limite - (Date.now() + (dados.skew || 0) - ms), m = Math.ceil(Math.abs(f) / 60000); return f > 0 ? ["Saia em até " + m + " min", f < dados.limite * 0.3 ? "y" : ""] : ["Passou dos 10 min, saia agora", "r"]; }
  function htmlPrazo(p) { if (p.estado !== "pegou" || !p.chegou || p.cancelado) return ""; var t = prazo(p.chegou); return '<em class="prazo ' + t[1] + '" data-chegou="' + p.chegou + '">' + t[0] + "</em>"; }
  setInterval(function () { if (dados) document.querySelectorAll("[data-chegou]").forEach(function (x) { var t = prazo(Number(x.dataset.chegou)); x.textContent = t[0]; x.className = "prazo " + t[1]; }); }, 5000);

  function htmlErro() { return erro ? '<p class="erro" role="alert">' + esc(erro) + "</p>" : ""; }
  function campo(nome, rotulo, attrs, dica) { return '<label class="campo">' + rotulo + '<input name="' + nome + '" ' + attrs + ' value="' + esc(rasc[nome] || "") + '">' + (dica ? "<small>" + dica + "</small>" : "") + "</label>"; }
  function htmlEntrar() {
    return "<h1>Entrar</h1>" + (pendente ? '<p class="fraco">Entre para abrir o pedido ' + esc(pendente) + ".</p>" : "") + '<form data-f="entrar">' +
      campo("login", "E-mail", 'type="text" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="120" required') +
      campo("senha", "Senha", 'type="password" autocomplete="current-password" maxlength="60" required') + htmlErro() +
      '<button class="bt sim">Entrar</button></form><p class="fraco" style="margin-top:18px">Não tem acesso ou esqueceu a senha? Peça um link novo na loja.</p>';
  }
  function htmlCadastro() {
    if (!quem) return htmlErro() + (erro ? '<button class="liga" type="button" data-a="entrar">Já tenho senha, entrar</button>' : '<p class="aviso">Conferindo o link</p>');
    return "<h1>Oi, " + esc(quem) + '</h1><p class="fraco">Crie a sua senha para receber as entregas.</p><form data-f="cadastrar">' +
      campo("email", "Seu e-mail", 'type="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="120" required', "Use o mesmo e-mail do Zé Entregador, se tiver.") +
      campo("senha", "Crie uma senha", 'type="password" autocomplete="new-password" maxlength="60" required', "Pelo menos 6 caracteres, com letras e números.") + htmlErro() +
      '<button class="bt sim">Criar senha e entrar</button></form>';
  }
  function resumo(p) {
    var end = [p.rua && p.rua + (p.numero ? ", " + p.numero : ""), p.bairro].filter(Boolean).join(", ");
    return '<li><button type="button" data-abre="' + p.id + '"><b>' + esc(p.cliente) + "</b><b>" + brl(p.total) + "</b><small>" + esc(p.cancelado ? "Cancelado, devolva no caixa" : end) + "</small><small>" + esc(p.codigo) + "</small>" + htmlPrazo(p) + "</button></li>";
  }
  function htmlLista() {
    var l = dados.pedidos, loja = l.filter(function (p) { return p.estado === "pegou"; }), rua = l.filter(function (p) { return p.estado === "rota"; }), f = dados.entregues;
    return '<section class="ler"><button class="bt sim" type="button" data-a="camera">' + svg("qr") + 'Ler o QR Code do pedido</button><form class="codigo" data-f="codigo"><input name="codigo" aria-label="Código do pedido" placeholder="Ou digite o código" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false"><button class="bt">Abrir</button></form></section>' + htmlErro() +
      (rua.length ? "<h2>Na rua</h2><ul class=\"peds\">" + rua.map(resumo).join("") + "</ul>" : "") +
      (loja.length ? "<h2>Para levar</h2><ul class=\"peds\">" + loja.map(resumo).join("") + "</ul>" : "") +
      (l.length ? "" : '<p class="aviso">Nenhum pedido com você. Leia o QR Code do papel para pegar uma entrega.</p>') +
      (f.length ? "<h2>Entregues hoje: " + f.length + '</h2><ul class="feitas">' + f.map(function (p) { return "<li><span>" + esc(p.cliente) + (p.bairro ? ", " + esc(p.bairro) : "") + "</span><span>" + hora(p.entregue) + "</span></li>"; }).join("") + "</ul>" : "") +
      htmlSemana() + '<div class="fim"><button class="liga" type="button" data-a="atualiza">Atualizar</button><button class="liga" type="button" data-a="sair">Sair da conta</button></div>';
  }
  // dia a dia, como no Zé Entregador. São duas metas de saída em 10 minutos: a dos pedidos da loja e a do Zé
  function htmlSemana() {
    var s = dados.semana, u = dados.passada, soma = function (x) { return x.dias.reduce(function (n, d) { return n + d.app + (d.ze || 0) + d.ifood; }, 0); }, pct = function (v) { return String(v).replace(".", ",") + "%"; };
    var nome = function (d) { return d === s.hoje ? "Hoje" : ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"][new Date(d + "T12:00:00Z").getUTCDay()]; }, dm = function (d) { return d.slice(8) + "/" + d.slice(5, 7); };
    var dias = s.dias.filter(function (d) { return d.dia <= s.hoje; }), falta = dias.some(function (d) { return d.ze === null; });
    return '<h2>Sua semana</h2><div class="semana"><b>' + soma(s) + "</b><span>" + (soma(s) === 1 ? "entrega" : "entregas") + " desde " + dm(s.dias[0].dia) + "</span></div>" + htmlMetas(s, pct) +
      '<table class="dias"><thead><tr><th>Dia</th><th>Loja</th><th>Zé</th><th>iFood</th></tr></thead><tbody>' + dias.map(function (d) { return "<tr><td>" + nome(d.dia) + " <small>" + dm(d.dia) + "</small></td><td>" + d.app + "</td><td>" + (d.ze === null ? "–" : d.ze) + "</td><td>" + d.ifood + "</td></tr>"; }).join("") + "</tbody></table>" +
      '<p class="fraco" style="margin-top:8px">' + (falta ? "Traço: a loja ainda não conferiu o Zé desse dia. " : "") + "Semana passada: " + soma(u) + (soma(u) === 1 ? " entrega" : " entregas") + (u.loja && u.loja.valor !== null ? (u.loja.valor >= u.loja.meta ? ", bateu a meta da loja" : ", não bateu a meta da loja") : "") + (u.meta ? (u.meta.valor >= u.meta.meta ? ", bateu a meta do Zé" : ", não bateu a meta do Zé") : "") + ".</p>";
  }
  function htmlMetas(s, pct) {
    var l = s.loja, linha = function (nome, v, m, mais) { return "<li><span><b>" + nome + "</b><small>" + (v >= m ? "Batendo a meta de " : "Abaixo da meta de ") + pct(m) + (mais || "") + '</small></span><strong class="' + (v >= m ? "g" : "r") + '">' + pct(v) + "</strong></li>"; };
    var h = (l && l.valor !== null ? linha("Pedidos da loja", l.valor, l.meta, l.eu ? ". Você: " + l.eu.bom + " de " + l.eu.n : "") : "") + (s.meta ? linha("Zé", s.meta.valor, s.meta.meta) : "");
    return h ? '<h2>Saída em até 10 minutos</h2><ul class="metas">' + h + "</ul>" : "";
  }
  function htmlCobra(p) {
    var det;
    if (p.pagos) det = p.pagos.map(function (x) { return esc(x[0]) + " " + brl(x[1]); }).join(" e ");
    else if (p.forma === "Dinheiro") det = "em <strong>dinheiro</strong>" + (p.recebe ? ". O cliente dá " + brl(p.recebe) + ", leve <strong>" + brl(p.recebe - p.total) + " de troco</strong>" : ", sem troco");
    else if (/^(D[ée]bito|Cr[ée]dito)$/.test(p.forma)) det = "no <strong>" + esc(p.forma.toLowerCase()) + "</strong>, leve a maquininha";
    else det = "no <strong>" + esc(p.forma) + "</strong>, leve a maquininha";
    return '<div class="cobra"><span>Cobrar do cliente</span><b>' + brl(p.total) + "</b><span>" + det + "</span></div>";
  }
  // cerveja retornável: sem os cascos, não entrega
  function htmlCascos(p) { return p.cascos ? '<p class="nota"><b>Receber ' + p.cascos.n + (p.cascos.n === 1 ? " casco" : " cascos") + "</b><br>" + esc(p.cascos.txt) + ". Se o cliente não tiver, não entregue e volte com o pedido.</p>" : ""; }
  function htmlPedido(p) {
    if (p.cancelado) return cab(p) + '<p class="erro">Esse pedido foi cancelado. Devolva os produtos no caixa.</p>';
    var alvo = encodeURIComponent([p.rua + (p.numero ? ", " + p.numero : ""), p.bairro, p.cidade && p.cidade + ", CE", p.cep].filter(Boolean).join(", ")), n = p.itens.reduce(function (s, x) { return s + x[1]; }, 0);
    return cab(p) + htmlErro() + htmlPrazo(p) + htmlCobra(p) + htmlCascos(p) +
      "<h2>Endereço</h2><p class=\"onde\">" + esc(p.rua) + (p.numero ? ", " + esc(p.numero) : "") + '</p><p class="fraco">' + esc([p.bairro, p.cidade, p.cep && "CEP " + p.cep].filter(Boolean).join(", ")) + "</p>" +
      [p.complemento && "Complemento: " + p.complemento, p.referencia && "Referência: " + p.referencia, p.obs && "Recado do cliente: " + p.obs].filter(Boolean).map(function (t) { return '<p class="nota">' + esc(t) + "</p>"; }).join("") +
      '<div class="dois"><a class="bt" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + alvo + '">' + svg("mapa") + 'Google Maps</a><a class="bt" target="_blank" rel="noopener" href="https://waze.com/ul?navigate=yes&q=' + alvo + '">' + svg("mapa") + "Waze</a></div>" +
      "<h2>Cliente</h2><p class=\"onde\">" + esc(p.cliente) + "</p>" + (p.fone ? '<div class="dois"><a class="bt" href="tel:+55' + esc(p.fone) + '">' + svg("fone") + 'Ligar</a><a class="bt" target="_blank" rel="noopener" href="https://wa.me/55' + esc(p.fone) + '">' + svg("conversa") + "WhatsApp</a></div>" : "") +
      "<h2>Produtos: " + n + (n === 1 ? " unidade" : " unidades") + '</h2><ul class="prods">' + p.itens.map(function (x) { return "<li><b>" + x[1] + "x</b><span>" + esc(x[0]) + "</span></li>"; }).join("") + "</ul>" +
      '<p class="nota">Bebida alcoólica só para maior de 18 anos. Na dúvida, peça documento com foto.</p>' +
      '<p style="margin-top:8px"><button class="liga" type="button" data-a="' + (p.estado === "pegou" ? "devolver" : "naodeu") + '">' + (p.estado === "pegou" ? "Não vou levar este pedido" : "Não consegui entregar") + "</button></p>";
  }
  function cab(p) { return '<div class="cab"><button class="liga" type="button" data-a="lista">Voltar</button><b>' + esc(p.codigo) + "</b></div>"; }
  function htmlEntregar(p) {
    return '<div class="cab"><button class="liga" type="button" data-a="pedido">Voltar</button><b>' + esc(p.codigo) + "</b></div>" + htmlCobra(p) + htmlCascos(p) +
      '<h1>Peça os 4 números ao cliente</h1><p class="fraco">São o dia e o ano em que ele nasceu. Quem nasceu em 01/05/1993 diz 0193. Também aparecem no celular dele. Receba o pagamento antes de finalizar.</p><form data-f="entregue"><input class="nums" name="confirma" aria-label="4 números do cliente" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off">' + htmlErro() +
      '<button class="bt sim">Finalizar entrega</button></form><button class="liga" type="button" data-a="semcodigo">O cliente não tem os números</button>';
  }
  function htmlSem(p) {
    return '<div class="cab"><button class="liga" type="button" data-a="entregar">Voltar</button><b>' + esc(p.codigo) + "</b></div><h1>Finalizar sem os números?</h1><p class=\"fraco\">A loja vai ver que esta entrega foi finalizada sem a confirmação do cliente.</p>" + htmlErro() + '<p style="margin-top:18px"><button class="bt" type="button" data-a="semcodigo-sim">Entreguei, finalizar assim mesmo</button></p>';
  }
  function htmlNaoDeu(p) {
    return '<div class="cab"><button class="liga" type="button" data-a="pedido">Voltar</button><b>' + esc(p.codigo) + "</b></div><h1>O que aconteceu?</h1><p class=\"fraco\">Ligue para o cliente antes. Depois, leve os produtos de volta para a loja.</p>" + htmlErro() + '<div class="motivos">' +
      ["Ninguém atendeu", "Não achei o endereço", "O cliente desistiu", "O cliente não tem os cascos", "O cliente é menor de idade", "Problema com o produto", "Problema com a moto"].map(function (t) { return '<button class="bt" type="button" data-motivo="' + t + '">' + t + "</button>"; }).join("") + "</div>";
  }
  var pintou = "";
  function pinta() {
    var p = achar(qual), b = "", h;
    if (convite) h = htmlCadastro();
    else if (!token) h = htmlEntrar();
    else if (!dados) h = erro ? htmlErro() + '<p style="margin-top:16px"><button class="bt" type="button" data-a="atualiza">Tentar de novo</button></p>' : '<p class="aviso">Carregando</p>';
    else {
      if (vista !== "lista" && !p) vista = "lista";
      if (/entregar|sem|naodeu/.test(vista) && (p.estado !== "rota" || p.cancelado)) vista = "pedido";
      h = vista === "lista" ? htmlLista() : vista === "pedido" ? htmlPedido(p) : vista === "entregar" ? htmlEntregar(p) : vista === "sem" ? htmlSem(p) : htmlNaoDeu(p);
      var levar = dados.pedidos.filter(function (x) { return x.estado === "pegou" && !x.cancelado; }).length;
      if (vista === "pedido" && p.estado === "rota" && !p.cancelado) b = '<button class="bt sim" type="button" data-a="entregar">Cheguei, entregar</button>';
      else if ((vista === "lista" && levar) || (vista === "pedido" && p.estado === "pegou" && !p.cancelado)) b = '<button class="bt sim" type="button" data-a="saiu">' + (levar > 1 ? "Saí com " + levar + " entregas" : "Saí para entrega") + "</button>";
    }
    sub.textContent = token && dados ? dados.nome : "entregas";
    tela.innerHTML = h;
    barra.hidden = !b;
    barra.innerHTML = b ? "<div>" + b + "</div>" : "";
    var agora = (convite ? "c" : token ? "t" : "e") + vista + qual;
    if (agora !== pintou) window.scrollTo(0, 0);
    pintou = agora;
    var er = tela.querySelector(".erro"), n = tela.querySelector(".nums");
    if (n) n.focus();
    else if (er && er.scrollIntoView) er.scrollIntoView({ block: "nearest" });
  }
  function vai(v) { vista = v; erro = ""; pinta(); }
  function ler(c) { return faz("POST", "ler", { codigo: c }, recebe); }

  document.addEventListener("input", function (e) { if (e.target.name && e.target.name !== "confirma") rasc[e.target.name] = e.target.value; });
  document.addEventListener("submit", function (e) {
    e.preventDefault();
    var f = e.target, t = f.dataset.f, v = function (n) { return f.elements[n].value.trim(); };
    if (t === "entrar") faz("POST", "entrar", { login: v("login"), senha: v("senha") }, entrou);
    else if (t === "cadastrar") faz("POST", "cadastrar", { convite: convite, email: v("email"), senha: v("senha") }, entrou);
    else if (t === "codigo") { var c = codigoDe(v("codigo")); if (c) { rasc.codigo = ""; ler(c); } else { erro = "O código tem 6 letras e números e fica no papel do pedido."; pinta(); } }
    else if (t === "entregue") {
      if (!/^\d{4}$/.test(v("confirma"))) { erro = "Digite os 4 números que o cliente falar."; return pinta(); }
      faz("POST", qual + "/entregue", { confirma: v("confirma") }, function (d) { recebe(d); vista = "lista"; });
    }
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b || ocupado) return;
    if (b.dataset.abre) { qual = Number(b.dataset.abre); return vai("pedido"); }
    if (b.hasAttribute("data-cam-fecha")) return fecha();
    if (b.dataset.motivo) return faz("POST", qual + "/voltou", { motivo: b.dataset.motivo }, function (d) { recebe(d); vista = "lista"; });
    var a = b.dataset.a;
    if (!a) return;
    if (a === "camera") abre();
    else if (a === "lista" || a === "pedido" || a === "entregar" || a === "naodeu") vai(a);
    else if (a === "semcodigo") vai("sem");
    else if (a === "semcodigo-sim") faz("POST", qual + "/entregue", { semCodigo: true }, function (d) { recebe(d); vista = "lista"; });
    else if (a === "devolver") faz("POST", qual + "/devolver", {}, function (d) { recebe(d); vista = "lista"; });
    else if (a === "saiu") faz("POST", "saiu", {}, recebe);
    else if (a === "atualiza") faz("GET", "eu", null, recebe);
    else if (a === "entrar") { convite = ""; erro = ""; history.replaceState(null, "", "/entrega"); pinta(); if (token) carrega(); }
    else if (a === "sair") faz("POST", "sair", {}, function () { guarda(null); dados = null; rasc = {}; });
  });
  // voltou do mapa ou do telefone: confere se a loja mudou alguma coisa, sem apagar o que ele digita
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return fecha();
    if (token && dados && !ocupado && (vista === "lista" || vista === "pedido") && !(document.activeElement && document.activeElement.tagName === "INPUT")) api("GET", "eu").then(function (d) { if (!ocupado) { recebe(d); pinta(); } }, function () { if (!token) pinta(); });
  });

  /* ---------- câmera: o mesmo leitor que o site já usa nas notas ---------- */
  var leitor = null, fluxo = null, vez = 0, video = cam.querySelector("video"), st = document.getElementById("cam-st");
  function carregarLeitor() {
    leitor = leitor || new Promise(function (ok, ruim) {
      var s = document.createElement("script");
      s.src = "/zxing/leitor.js?v=3.1.9"; s.onload = ok; s.onerror = function () { s.remove(); ruim(new Error("leitor")); };
      document.head.appendChild(s);
    }).then(function () { return window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: function () { return "/zxing/leitor.wasm?v=3.1.9"; } }, fireImmediately: true }); }).catch(function (e) { leitor = null; throw e; });
    return leitor;
  }
  function solta() { if (fluxo) fluxo.getTracks().forEach(function (t) { t.stop(); }); fluxo = null; video.srcObject = null; }
  function fecha() { vez++; solta(); cam.hidden = true; }
  function abre() {
    var semCamera = "Não consegui abrir a câmera. Digite o código do papel.";
    erro = "";
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { erro = semCamera; return pinta(); }
    var minha = ++vez;
    cam.hidden = false; st.textContent = "Abrindo a câmera";
    Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } }).then(function (f) {
      if (minha !== vez) return f.getTracks().forEach(function (t) { t.stop(); });
      fluxo = f; video.srcObject = f;
      return video.play();
    }), carregarLeitor()]).then(function () { if (minha === vez) { st.textContent = "Aponte para o QR Code do papel"; olha(minha); } }).catch(function (e) {
      if (minha !== vez) return;
      fecha();
      erro = e && e.name === "NotAllowedError" ? "A câmera está bloqueada. Libere a câmera para este site ou digite o código do papel." : semCamera;
      pinta();
    });
  }
  var cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
  function olha(minha) {
    if (minha !== vez) return;
    var w = video.videoWidth, h = video.videoHeight;
    if (!w) return setTimeout(olha, 200, minha);
    cv.width = w; cv.height = h; cx.drawImage(video, 0, 0);
    window.ZXingWASM.readBarcodes(cx.getImageData(0, 0, w, h), { formats: ["QRCode"], tryHarder: true, maxNumberOfSymbols: 4 }).catch(function () { return []; }).then(function (l) {
      if (minha !== vez) return;
      for (var i = 0; i < l.length; i++) {
        var c = codigoDe(l[i].text);
        if (c) { if (navigator.vibrate) navigator.vibrate(80); fecha(); return ler(c); }
      }
      if (l.length) st.textContent = "Esse QR Code não é de pedido de entrega";
      setTimeout(olha, 150, minha);
    });
  }

  // o convite vem depois do #, para não ficar guardado em registro nenhum do servidor
  var m = /^#convite=([0-9a-f]{32})$/.exec(location.hash);
  pendente = codigoDe(location.search);
  if (m) {
    convite = m[1]; pinta();
    api("POST", "convite", { convite: convite }).then(function (d) { quem = d.nome; if (d.email && !rasc.email) rasc.email = d.email; }, function (e) { erro = e.message; }).then(pinta);
  } else { pinta(); if (token) carrega(); }
})();

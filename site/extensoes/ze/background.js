// Extensão do Zé (PC da loja). Liga e desliga no Seu Zé os produtos que o site pedir, usando a sessão já aberta no Chrome.
// NUNCA mexe na aba de Pedidos: usa uma aba própria do estoque.
// v1.1: começa na hora (o site avisa, sem esperar 30 s) e procura o produto pelo nome, em vez de ler a lista inteira do Zé.
// As esperas ficam aqui e não na página: em aba de fundo o Chrome segura os relógios da página em até 1 minuto.
const PADRAO = { site: "https://sertaobeer.pages.dev", token: "" };
const cfg = async () => { const g = await chrome.storage.local.get(["site", "token"]); return { site: g.site || PADRAO.site, token: g.token || "" }; };
const estado = async (patch) => { const g = (await chrome.storage.local.get("estado")).estado || {}; const n = { ...g, ...patch }; await chrome.storage.local.set({ estado: n }); return n; };
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const POR = 50;
const ABAS = 3; // no máximo 3 produtos ao mesmo tempo
const versao = "ze-" + chrome.runtime.getManifest().version;

chrome.runtime.onInstalled.addListener(comecar);
chrome.runtime.onStartup.addListener(comecar);
async function agendar() { await chrome.alarms.create("ligarZe", { periodInMinutes: 0.5, delayInMinutes: 0.2 }); }
async function comecar() { await agendar(); if ((await cfg()).token) abaPropria().catch(() => {}); }
agendar();
const tentar = () => rodar().catch((e) => estado({ erro: String((e && e.message) || e).slice(0, 160), em: Date.now() }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ligarZe") { tentar(); vigiar(); } });

chrome.runtime.onMessage.addListener((m, _s, responder) => {
  if (m && m.tipo === "tem-codigo") { chrome.storage.local.get(["token", "codigoRuim"]).then((g) => responder({ tem: !!g.token && !g.codigoRuim })); return true; }
  if (m && m.tipo === "codigo-do-site") { chrome.storage.local.set({ token: String(m.codigo || ""), codigoRuim: false }).then(() => { responder({ ok: true }); tentar(); vigiar(); }); return true; }
  if (m && m.tipo === "estado") { chrome.storage.local.get(["estado", "token", "codigoRuim"]).then((g) => responder(g)); return true; }
  if (m && m.tipo === "recarregar") return void chrome.runtime.reload(); // o site trocou os arquivos da pasta
  if (m && m.tipo === "agora") { tentar(); vigiar(); }
});

// fica com uma pergunta aberta no site, que só responde quando alguém pede para ligar ou desligar (ou depois de 20 s)
let vigiando = false;
async function vigiar() {
  if (vigiando) return;
  vigiando = true;
  try {
    for (;;) {
      const { ultimo = 0 } = await chrome.storage.session.get("ultimo"); // chamar o Chrome aqui também mantém a extensão acordada
      const c = await cfg();
      if (!c.token) return;
      const r = await fetch(c.site + "/api/robo/ligar/espera?app=ze&desde=" + ultimo, { headers: { "x-robo-token": c.token }, signal: AbortSignal.timeout(28000) });
      if (!r.ok) return; // o alarme de 30 s continua valendo
      const { id } = await r.json();
      if (id > ultimo) { await chrome.storage.session.set({ ultimo: id }); await tentar(); }
    }
  } catch (_) { /* sem internet: o alarme chama de novo */ } finally { vigiando = false; }
}

let rodando = false, denovo = false;
async function rodar() {
  if (rodando) { denovo = true; return; }
  rodando = true;
  try {
    const feitos = new Set();
    do {
      denovo = false;
      const c = await cfg();
      if (!c.token) { await estado({ msg: "falta ligar ao site: abra o site com um administrador logado", em: Date.now() }); return; }
      const r = await fetch(c.site + "/api/robo/ligar?desliga=1", { headers: { "x-robo-token": c.token, "x-extensao": versao } });
      if (r.status === 401) { await chrome.storage.local.set({ codigoRuim: true }); await estado({ msg: "o código não vale mais: abra o site com um administrador", em: Date.now() }); return; }
      if (!r.ok) throw new Error("o site respondeu " + r.status);
      await chrome.storage.local.set({ codigoRuim: false });
      const pedidos = ((await r.json()).pedidos || []).filter((p) => !feitos.has(p.id));
      if (!pedidos.length) { if (!feitos.size) await estado({ msg: "sem pedidos; tudo em dia", erro: "", em: Date.now() }); break; }
      await estado({ msg: pedidos.length + " produto(s) para mexer no Zé", erro: "", em: Date.now() });
      pedidos.forEach((p) => feitos.add(p.id));
      // cada produto é contado ao site assim que termina, sem esperar os outros
      await mexer(pedidos, (item) => contar(c, item));
      await estado({ msg: "mexi em " + pedidos.length + " produto(s)", em: Date.now() });
      denovo = true; // chegou mais algum enquanto trabalhava?
    } while (denovo);
  } finally { rodando = false; }
}
async function contar(c, item) {
  for (let v = 0; v < 3; v++) {
    try {
      const r = await fetch(c.site + "/api/robo/ligar", { method: "POST", headers: { "Content-Type": "application/json", "x-robo-token": c.token, "x-extensao": versao }, body: JSON.stringify({ itens: [item] }) });
      if (r.ok) return;
    } catch (_) {}
    await dorme(1500);
  }
}

// ---- abas
const endereco = (nome) => "https://seu.ze.delivery/inventory?page=1&perPage=" + POR + (nome ? "&productName=" + encodeURIComponent(nome) : "");
async function novaAba(url) {
  const t = await chrome.tabs.create({ url, active: false });
  chrome.tabs.update(t.id, { autoDiscardable: false }).catch(() => {});
  return t.id;
}
let abrindo = null; // dois chamados juntos não abrem duas abas
const abaPropria = () => abrindo || (abrindo = (async () => {
  const { aba } = await chrome.storage.session.get("aba");
  const t = aba && (await chrome.tabs.get(aba).catch(() => null));
  // a aba guardada só vale se continua no estoque: nunca toma uma aba que a equipe passou a usar em outra tela
  if (t && /^https:\/\/seu\.ze\.delivery\/inventory/.test(t.url || t.pendingUrl || "")) return aba;
  const id = await novaAba(endereco(""));
  await chrome.storage.session.set({ aba: id });
  return id;
})().finally(() => { abrindo = null; }));
const naPagina = async (id, func, args = []) => {
  const r = await Promise.race([chrome.scripting.executeScript({ target: { tabId: id }, func, args, injectImmediately: true }).catch(() => null), dorme(15000)]);
  return r && r[0] ? r[0].result : null;
};

// ---- dentro da página do Zé
// escreve o nome na busca e aperta Filtrar. As linhas que já estavam na tela ficam marcadas, para não confundir com as novas
function pgBuscar(nome) {
  const inp = document.querySelector("input[name=search-product-input]") || [...document.querySelectorAll("input")].find((i) => /busca de produtos/i.test(i.placeholder || ""));
  const bt = [...document.querySelectorAll("button")].find((b) => /^filtrar$/i.test((b.innerText || b.textContent || "").trim()));
  if (!inp || !bt || inp.value === nome) return false;
  document.querySelectorAll('[data-testid^="product-availability-toggle-"]').forEach((t) => t.setAttribute("data-sb-velho", "1"));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(inp, nome);
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  inp.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}
function pgFiltrar() {
  const bt = [...document.querySelectorAll("button")].find((b) => /^filtrar$/i.test((b.innerText || b.textContent || "").trim()));
  if (bt) bt.click();
  return !!bt;
}
function pgVer(pid) {
  const t = document.querySelector('[data-testid="product-availability-toggle-' + pid + '"]');
  const s = t && t.shadowRoot && t.shadowRoot.querySelector("[role=switch],[aria-checked]");
  const v = s && s.getAttribute("aria-checked");
  return {
    login: /\/login/.test(location.pathname),
    velho: !!document.querySelector("[data-sb-velho]"),
    tem: !!t && !t.hasAttribute("data-sb-velho") && !!s,
    ligado: v === "true" ? true : v === "false" ? false : null,
  };
}
function pgClicar(pid) {
  const t = document.querySelector('[data-testid="product-availability-toggle-' + pid + '"]');
  const alvo = t && ((t.shadowRoot && (t.shadowRoot.querySelector("[role=switch]") || t.shadowRoot.querySelector("input,button,label"))) || t);
  if (!alvo) return false;
  t.scrollIntoView({ block: "center" });
  const q = alvo.getBoundingClientRect(), cx = q.left + q.width / 2, cy = q.top + q.height / 2;
  const ev = (tipo, Cls) => alvo.dispatchEvent(new Cls(tipo, { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, button: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
  try { alvo.focus(); } catch (_) {}
  ev("pointerover", PointerEvent); ev("pointerenter", PointerEvent); ev("pointerdown", PointerEvent); ev("mousedown", MouseEvent);
  ev("pointerup", PointerEvent); ev("mouseup", MouseEvent); ev("click", MouseEvent);
  return true;
}
function pgConfirmar() {
  const b = [...document.querySelectorAll("[role=dialog] button, hexa-v2-dialog button, [data-testid*=modal] button")]
    .find((x) => x.getBoundingClientRect().height > 0 && /confirmar|ativar|desativar|ligar|desligar|pausar|continuar|\bsim\b|\bok\b/i.test(x.innerText || "") && !/cancelar|voltar|n[aã]o/i.test(x.innerText || ""));
  if (b) b.click();
  return !!b;
}
// pergunta ao próprio Zé (sessão já aberta). Com nome: só os produtos com aquele nome. Sem nome: a página pedida da lista inteira
async function pgLer(nome, paginas, POR) {
  const Q = "query q($f: ProductInventoryFiltersInput! $p: PaginationInput!){productInventory(filters:$f,pagination:$p){items{productVariantId name isAvailable} paginationInfo{total}}}";
  try {
    const l = await Promise.all(paginas.map((page) => fetch("https://seller-api.ze.delivery/graphql", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include", body: JSON.stringify({ query: Q, variables: { f: nome ? { productName: nome } : {}, p: { page, perPage: POR } } }) }).then((r) => r.json())));
    const inv = l.map((d) => d && d.data && d.data.productInventory);
    if (inv.some((x) => !x)) return null;
    return { total: (inv[0].paginationInfo || {}).total || 0, itens: inv.flatMap((x) => (x.items || []).map((y) => ({ id: String(y.productVariantId), nome: String(y.name || ""), ativo: y.isAvailable === true }))) };
  } catch (e) { return null; }
}

// ---- um produto
const palavra = (q) => (q ? "ligado" : "desligado");
const igual = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const SAIU = "o Zé saiu da conta neste computador. Entre no Seu Zé e tente de novo";
const lerNome = (aba, nome) => naPagina(aba, pgLer, [nome, [1], POR]);

// deixa o produto na tela, pronto para clicar. Devolve o que a página mostra, ou null
async function porNaTela(aba, nome, pid) {
  let v = await naPagina(aba, pgVer, [pid]);
  if (v && v.login) throw new Error(SAIU);
  if (await naPagina(aba, pgBuscar, [nome])) {
    await dorme(60); // a página guarda o texto antes do Filtrar
    await naPagina(aba, pgFiltrar);
    for (const ini = Date.now(); Date.now() - ini < 5000; ) {
      v = await naPagina(aba, pgVer, [pid]);
      if (v && v.tem) return v;
      if (v && v.velho && Date.now() - ini > 1500) break; // a lista não mudou: abre pelo endereço
      await dorme(80);
    }
    const r = await lerNome(aba, nome);
    if (r && !r.itens.some((x) => x.id === pid)) return null; // o Zé respondeu que não tem produto com esse nome
  }
  // a página ainda não abriu, ou a busca é a mesma de antes: abre já com o nome no endereço
  await naPagina(aba, () => { document.documentElement.setAttribute("data-sb-saindo", "1"); });
  const t = await chrome.tabs.get(aba);
  if (t.url === endereco(nome)) await chrome.tabs.reload(aba);
  else await chrome.tabs.update(aba, { url: endereco(nome) });
  for (const ini = Date.now(); Date.now() - ini < 30000; ) {
    await dorme(120);
    if (await naPagina(aba, () => document.documentElement.hasAttribute("data-sb-saindo"))) continue;
    v = await naPagina(aba, pgVer, [pid]);
    if (v && v.login) throw new Error(SAIU);
    if (v && v.tem) return v;
    if (Date.now() - ini > 12000) { const r = await lerNome(aba, nome); if (r && !r.itens.some((x) => x.id === pid)) return null; }
  }
  return null;
}
// o nome mudou no Zé desde a última leitura: acha o nome de agora pelo código (lê a lista inteira, só neste caso)
let nomesVez = null;
const nomeDeAgora = async (aba, pid) => {
  nomesVez = nomesVez || (async () => {
    const m = new Map(), p1 = await naPagina(aba, pgLer, ["", [1], POR]);
    if (!p1) return m;
    const pags = Array.from({ length: Math.ceil(p1.total / POR) }, (_, i) => i + 1).slice(1);
    p1.itens.forEach((x) => m.set(x.id, x.nome));
    for (let i = 0; i < pags.length; i += 16) ((await naPagina(aba, pgLer, ["", pags.slice(i, i + 16), POR])) || { itens: [] }).itens.forEach((x) => m.set(x.id, x.nome));
    return m;
  })();
  return (await nomesVez).get(pid) || "";
};
async function umProduto(aba, a, quer) {
  let nome = String(a.nome || "").replace(/\s+/g, " ").trim(), pid = String(a.id || ""), achou = null;
  if (a.porNome && !pid) {
    await abriu(aba);
    const r = await lerNome(aba, nome);
    if (!r) throw new Error("não li os produtos do Zé");
    const l = r.itens.filter((x) => igual(x.nome) === igual(nome));
    if (l.length !== 1) return { r: l.length ? "erro: tem mais de um produto com esse nome no Zé" : "erro: não encontrei o produto no Zé" };
    pid = l[0].id; nome = l[0].nome; achou = { id: pid, nome };
  }
  let v = await porNaTela(aba, nome, pid);
  if (!v) {
    const n = await nomeDeAgora(aba, pid);
    if (n && n !== nome) v = await porNaTela(aba, (nome = n), pid);
  }
  if (!v) return { r: "erro: não encontrei o produto no Zé", achou };
  if (v.ligado === null) return { r: "erro: não consegui ler se está ligado (não cliquei)", achou }; // nunca clica no escuro
  if (v.ligado === quer) return { r: "já estava " + palavra(quer), achou };
  if (!(await naPagina(aba, pgClicar, [pid]))) return { r: "erro: não achei o botão no Zé", achou };
  // o botão muda na tela; quem dá a palavra final é o próprio Zé
  for (const ini = Date.now(); Date.now() - ini < 3000; ) {
    await dorme(100);
    if (await naPagina(aba, pgConfirmar)) await dorme(300);
    const w = await naPagina(aba, pgVer, [pid]);
    if (!w || w.ligado === quer || !w.tem) break;
  }
  for (const ini = Date.now(); Date.now() - ini < 12000; await dorme(300)) {
    const r = await lerNome(aba, nome), x = r && r.itens.find((y) => y.id === pid);
    if (x && x.ativo === quer) return { r: palavra(quer) + " " + new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }), achou };
    await naPagina(aba, pgConfirmar); // a pergunta pode aparecer só depois
  }
  return { r: "erro: cliquei, mas o Zé não mostrou " + palavra(quer), achou };
}
async function abriu(aba) {
  for (const ini = Date.now(); Date.now() - ini < 30000; await dorme(150)) {
    const u = await naPagina(aba, () => location.pathname + (document.body ? "" : "!"));
    if (u && /\/login/.test(u)) throw new Error(SAIU);
    if (u && /^\/inventory/.test(u) && !u.endsWith("!")) return;
  }
}

async function mexer(pedidos, conta) {
  nomesVez = null;
  const fila = [...pedidos], minha = await abaPropria();
  const trabalhar = async (aba) => {
    for (let p; (p = fila.shift()); ) {
      const quer = p.acao !== "desligar", rs = [], achou = [];
      for (const a of p.alvos) {
        let x;
        try { x = await umProduto(aba, a, quer); } catch (e) { x = { r: "erro: " + String((e && e.message) || e).slice(0, 160) }; }
        rs.push({ nome: a.nome, r: x.r });
        if (x.achou) achou.push(x.achou);
      }
      const ruins = rs.filter((x) => /^erro/.test(x.r));
      await conta({ id: p.id, ...(achou.length ? { achou } : {}), ok: !!rs.length && !ruins.length, res: !rs.length ? "erro: não tentei" : ruins.length ? (rs.length > 1 ? "erro: " + ruins.map((x) => x.nome + ": " + x.r.replace(/^erro: /, "")).join("; ") : ruins[0].r) : (rs.find((x) => /^(des)?ligado/.test(x.r)) || rs[0]).r });
    }
  };
  // muitos de uma vez: abre mais 1 ou 2 abas próprias e fecha no fim
  const extras = [];
  for (let i = 1; i < ABAS && pedidos.length > i * 2; i++) extras.push(await novaAba(endereco("")));
  try { await Promise.all([minha, ...extras].map(trabalhar)); }
  finally { extras.forEach((id) => chrome.tabs.remove(id).catch(() => {})); }
}
vigiar();

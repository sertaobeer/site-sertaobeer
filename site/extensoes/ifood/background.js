// Trabalho automático da extensão: a cada X minutos (no horário da loja) abre o Catálogo do iFood numa aba
// em segundo plano, lê os produtos Em venda e manda para o site. 1 vez por dia lê também o catálogo inteiro.
// v2.1: a leitura "Em venda" (rápida) tem prioridade e nunca fica esperando a leitura do catálogo inteiro (longa):
// as duas podem rodar ao mesmo tempo, cada uma na sua aba.
// v2.2: "Bebidas gelando" – de 5 em 5 min pergunta ao site se tem produto para LIGAR (chegou na nota há 8 h e está
// desligado) e liga no Catálogo, numa aba própria. Só liga o que o site pedir; o que já está ligado não é mexido.
// v3.1: a mesma fila também DESLIGA produto (tela "Ativar/desativar produtos" do site), e o site avisa na pergunta de
// 30 em 30 s que tem pedido, então começa logo em vez de esperar os 5 min.
// v3.7: se o iFood cair na tela do botão "Acessar", espera o botão aparecer e clica (antes olhava uma vez só, cedo demais), também
// nas chavinhas; e não precisa mais configurar: o endereço do site já vem pronto e o código chega do próprio site.
// v4.3: a página Pedidos também fica aberta entre uma leitura e outra (pegarPronta): o caixa lê em 2 a 3 s em vez de quase 1 min.
// v4.2: deixa o Catálogo pronto antes do primeiro pedido (deixarPronto) e muda vários produtos da mesma marca de uma vez.
// v4.0: o site avisa na hora que alguém pediu para ligar/desligar (vigiar), e o Catálogo fica aberto esperando o próximo.
// v3.6: ligar/desligar mais rápido: um pedido novo entra na fila que já está andando, a página do Catálogo fica aberta uns 5 min
// esperando o próximo, e a leitura dos pedidos do caixa não segura mais as chavinhas.
// v3.5: 1 vez por dia lê também os produtos do filtro "Portfólio ideal" do Catálogo (poucas páginas), para o grifo vermelho do site.
import { coletarIfood } from "./coletor.js";
import { ligarIfood } from "./ligar.js";
import { lerPedidosIfood } from "./pedidos.js";
// v2.3: botão "Buscar pedidos agora" do site – de 1 em 1 min pergunta ao site se alguém pediu os pedidos do iFood;
// se pediu, abre a página Pedidos do portal numa aba em segundo plano, copia a lista e manda ao site. Só lê.

const URL_CATALOGO = "https://portal.ifood.com.br/catalog/items/active";
const PADRAO = { site: "https://sertaobeer.pages.dev", token: "", intervalo: 60, horaIni: 8, horaFim: 23, completoHora: 7 };
const LIMITE_MS = { ideal: 20 * 60 * 1000, ativos: 15 * 60 * 1000, todos: 75 * 60 * 1000 }; // depois disso a leitura é dada como travada
const cfg = async () => { const g = await chrome.storage.local.get(Object.keys(PADRAO)); return { ...PADRAO, ...g, site: g.site || PADRAO.site }; };
// o site recusou o código: marca, para o próprio site mandar outro quando um administrador abrir
const viuResposta = async (r) => { const { codigoRuim = false } = await chrome.storage.local.get("codigoRuim"); if ((r.status === 401) !== codigoRuim) await chrome.storage.local.set({ codigoRuim: r.status === 401 }); };
const lerEstado = async () => (await chrome.storage.local.get("estado")).estado || {};
const estado = async (patch) => { const n = { ...(await lerEstado()), ...patch }; await chrome.storage.local.set({ estado: n }); return n; };
const horaLocal = () => new Date().getHours();

async function agendar() {
  const c = await cfg();
  await chrome.alarms.clear("ler");
  await chrome.alarms.create("ler", { periodInMinutes: Math.max(10, Number(c.intervalo) || 60), delayInMinutes: 1 });
  await chrome.alarms.clear("gelar");
  await chrome.alarms.create("gelar", { periodInMinutes: 5, delayInMinutes: 2 });
  await chrome.alarms.clear("pedidos");
  // v2.9: pergunta ao site a cada 30 s (o menor intervalo que o Chrome deixa), antes era 1 min
  await chrome.alarms.create("pedidos", { periodInMinutes: 0.5, delayInMinutes: 0.5 });
}
chrome.runtime.onInstalled.addListener(async () => {
  estado({ rodando: {} });
  // v3.3: produtos de 1 em 1 hora (pedido do Tálisson, para não abrir o iFood à toa). Quem tinha 30 min guardado passa para 60.
  if ((Number((await cfg()).intervalo) || 0) < 60) await chrome.storage.local.set({ intervalo: 60 });
  agendar();
});
chrome.runtime.onStartup.addListener(() => { estado({ rodando: {} }); agendar(); }); // navegador reaberto: nada está rodando
chrome.storage.onChanged.addListener((m) => { if (m.intervalo) agendar(); });

// ---- leituras em andamento (guardadas: o navegador pode "adormecer" esta parte da extensão no meio de uma leitura)
const lerRodando = async () => (await chrome.storage.session.get("rodando")).rodando || {};
async function gravarRodando(modo, r) { const t = await lerRodando(); if (r) t[modo] = r; else delete t[modo]; await chrome.storage.session.set({ rodando: t }); await estado({ rodando: t }); }
async function emAndamento(modo) {
  const r = (await lerRodando())[modo];
  if (!r) return null;
  if (Date.now() - r.inicio > LIMITE_MS[modo]) { await terminar(r.execId, { erro: `a leitura ${modo === "todos" ? "do catálogo inteiro" : modo === "ideal" ? "do portfólio ideal" : "Em venda"} travou e foi cancelada` }); return null; }
  return r;
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === "gelar") { await gelarVerificar(); return deixarPronto(); }
  if (a.name === "pedidos") {
    vigiar();
    soltarPresas().catch(() => {});
    // v3.7: o Chrome só acorda a extensão de 30 em 30 s; pergunta de novo no meio, para a chavinha começar antes
    await pedidosVerificar();
    await esperar(15000);
    await pedidosVerificar();
    const ho = horaLocal(), co = await cfg();
    if (ho >= co.horaIni && ho <= co.horaFim) await deixarPedidosPronto().catch(() => {});
    return;
  }
  if (a.name !== "ler") return;
  const c = await cfg();
  const h = horaLocal();
  if (h < c.horaIni || h > c.horaFim) return;
  const e = await lerEstado();
  // 1) Em venda: sempre (é o que o robô usa para comparar)
  // se o botão do site acabou de ler, não abre o iFood de novo
  const lidoAgora = e.ativos?.quando && Date.now() - Date.parse(e.ativos.quando) < 20 * 60000;
  if (!lidoAgora && !(await emAndamento("ativos"))) await iniciar("ativos", "automático");
  // 2) catálogo inteiro: 1 vez por dia, a partir da hora escolhida, só depois de já ter uma leitura Em venda de hoje
  const ultimoCompleto = e.todos?.quando ? Date.parse(e.todos.quando) : 0;
  const temAtivosHoje = e.ativos?.quando && new Date(e.ativos.quando).toDateString() === new Date().toDateString();
  if (h >= c.completoHora && temAtivosHoje && Date.now() - ultimoCompleto > 20 * 3600 * 1000 && !(await emAndamento("todos"))) await iniciar("todos", "automático");
  // 3) portfólio ideal: 1 vez por dia; se der errado, tenta de novo só depois de 3 horas
  const ultimoIdeal = e.ideal?.quando ? Date.parse(e.ideal.quando) : 0;
  if (temAtivosHoje && Date.now() - ultimoIdeal > 20 * 3600 * 1000 && Date.now() - (e.idealTentou || 0) > 3 * 3600 * 1000 && !(await emAndamento("ideal"))) { await estado({ idealTentou: Date.now() }); await iniciar("ideal", "automático"); }
});

// v3.3: a página do iFood às vezes fica "carregando" para sempre por causa de um arquivo que não termina (propaganda, chat,
// medidor), mesmo já pronta para usar. Antes a leitura esperava o carregamento TOTAL e desistia em 90 s. Agora começa assim que a
// página pode ser lida; se nem isso acontecer em 40 s, recarrega uma vez e espera mais 50 s. Devolve "ok", "fechada" ou "nao".
const comPrazo = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
async function paginaLegivel(tabId) {
  const r = await comPrazo(chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, func: () => document.readyState !== "loading" && !!document.body }).catch(() => null), 3000);
  return !!(r && r[0] && r[0].result);
}
async function esperarPagina(tabId, prazos = [40000, 50000]) {
  for (let v = 0; v < prazos.length; v++) {
    if (v) await chrome.tabs.reload(tabId).catch(() => {});
    const inicio = Date.now();
    while (Date.now() - inicio < prazos[v]) {
      await new Promise((r) => setTimeout(r, 200));
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) return "fechada";
      if (t.status === "complete") return "ok";
      const u = t.url || "";
      if (u.startsWith("https://portal.ifood.com.br/")) { if (await paginaLegivel(tabId)) return "ok"; }
      else if (/^https?:/.test(u) && Date.now() - inicio > 15000) return "ok"; // foi para a tela de entrar: quem chamou resolve
    }
  }
  return "nao";
}
const NAO_ABRIU = "o site do iFood não abriu neste computador (tentei 2 vezes)";
// a página abriu mas não mostrou a lista: recarrega e tenta mais uma vez antes de dar erro
const VAZIA = /não mostrou a lista|não abriu em 90 s/;

// v3.4: o iFood troca de página no meio do carregamento (confere a conta e abre de novo), e o leitor que já estava dentro da página
// some junto, sem avisar. Toda vez que a aba de uma leitura termina de carregar, o leitor é posto de novo. Se ele ainda está lá,
// percebe e não começa outra vez (as marcas __sbColetando, __sbLigando e __sbPedidos).
async function porLeitor(tabId, func, args) {
  const r = await comPrazo(chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, func, args }).then(() => "ok"), 20000);
  if (r !== "ok") throw new Error("a página do iFood não respondeu");
}
chrome.tabs.onUpdated.addListener(async (tabId, m) => {
  if (m.status !== "complete") return;
  await esperar(300);
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || !String(t.url || "").startsWith("https://portal.ifood.com.br/")) return;
  const r = Object.values(await lerRodando()).find((x) => x.tabId === tabId);
  if (r && r.entrando) return;
  if (!r) voltouAConta(t).catch(() => {});
  if (r) return porLeitor(tabId, coletarIfood, [r.modo, r.execId]).catch(() => {});
  const g = (await chrome.storage.session.get("gelar")).gelar;
  if (g && g.tabId === tabId && g.entrando) return;
  if (g && g.tabId === tabId) return porLeitor(tabId, ligarIfood, [faltam(g), g.execId]).catch(() => {});
  const p = await lerPed();
  if (p && p.tabId === tabId && !p.login && !p.entrando) return porLeitor(tabId, lerPedidosIfood, [p.execId, p.dia]).catch(() => {});
});
// a leitura parou porque o iFood saiu da conta e agora alguém entrou em outra aba: lê de novo na hora, sem esperar a próxima vez
async function voltouAConta(t) {
  if (!dentroDoPortal(t) || !(await lerEstado()).deslogado) return;
  await esperar(4000);
  const n = await chrome.tabs.get(t.id).catch(() => null);
  if (!n || !dentroDoPortal(n) || !(await lerEstado()).deslogado) return;
  await estado({ deslogado: false });
  await chrome.storage.local.set({ acessarOk: true });
  const { abaEntrar } = await chrome.storage.session.get("abaEntrar");
  if (abaEntrar === t.id) { await chrome.storage.session.remove("abaEntrar"); chrome.tabs.remove(t.id).catch(() => {}); }
  if (!(await emAndamento("ativos"))) iniciar("ativos", "entrou no iFood");
}
// leitura de produtos que não saiu do começo em 7 min: encerra com o motivo, em vez de ficar "lendo" sem fim
async function soltarPresas() {
  for (const r of Object.values(await lerRodando())) if (/^(abrindo|recarregando|entrando)/.test(r.texto || "") && Date.now() - r.inicio > 7 * 60000) await terminar(r.execId, { erro: "o Catálogo do iFood não respondeu em 7 min" });
}

// v3.4: o iFood saiu da conta e mostra só o botão "Acessar". A conta costuma continuar guardada no Chrome, então clica nele e vê se
// entra direto. No máximo 1 vez por hora, e só esse botão: se aparecer senha ou código, para e avisa (não lê, não digita, não guarda).
let entrando = null; // pedidos e produtos podem cair na tela de entrar juntos: um clique só serve aos dois
const entrarSozinho = (tabId) => entrando || (entrando = clicarAcessar(tabId).catch(() => false).finally(() => { entrando = null; }));
async function clicarAcessar(tabId) {
  const { acessarEm = 0, acessarOk = true } = await chrome.storage.local.get(["acessarEm", "acessarOk"]);
  if (Date.now() - acessarEm < (acessarOk ? 3 : 30) * 60000) return false; // não deu certo: só tenta de novo daqui a meia hora
  // a tela de entrar aparece antes do botão: olha várias vezes, por até 25 s. Se o iFood voltar para dentro sozinho, melhor ainda
  let clicou = false;
  for (let i = 0, fora = 0, outro = 0; i < 25 && !clicou; i++) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    fora = dentroDoPortal(t) ? fora + 1 : 0;
    if (fora >= 4) return true;
    outro = String(t.url || "").startsWith("https://portal.ifood.com.br/") ? 0 : outro + 1;
    if (outro >= 6) return false; // está na página de e-mail e senha: só a pessoa entra
    if (!fora && String(t.url || "").startsWith("https://portal.ifood.com.br/")) clicou = await clicarBotaoAcessar(tabId);
    if (!clicou) await esperar(1000);
  }
  if (!clicou) return false;
  let email = false;
  await chrome.storage.local.set({ acessarEm: Date.now(), acessarOk: false });
  let dentro = 0;
  for (let i = 0; i < 45; i++) {
    await esperar(1000);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    if (!email && naEntrada(t)) email = await porEmail(tabId);
    else if (email && i > 25) return false; // parou na senha ou no código: só a pessoa termina
    dentro = dentroDoPortal(t) ? dentro + 1 : 0;
    if (dentro >= 3) { await chrome.storage.local.set({ acessarOk: true }); return true; }
  }
  return false;
}
const dentroDoPortal = (t) => t.status === "complete" && String(t.url || "").startsWith("https://portal.ifood.com.br/") && !TELA_LOGIN.test(new URL(t.url).pathname);
const naEntrada = (t) => String((t && t.url) || "").startsWith("https://partners-auth.ifood.com.br/");
// v3.7: na tela "Entre na sua conta", põe só o e-mail da loja e continua. O Chrome preenche a senha salva, mas não deixa nenhum
// programa usá-la: o último clique e o código são da pessoa. A extensão não lê, não digita e não guarda senha nem código.
const CONTA = "";
async function porEmail(tabId) {
  const r = await comPrazo(chrome.scripting.executeScript({ target: { tabId }, args: [CONTA], func: (conta) => {
    const i = document.querySelector("input[name=username]"), b = [...document.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === "Continuar");
    if (!i || !b || document.querySelector("input[type=password]") || i.value) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, conta);
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
    setTimeout(() => b.click(), 200);
    return true;
  } }).catch(() => null), 10000);
  return !!(r && r[0] && r[0].result);
}
// parou na senha ou no código: deixa essa aba aberta (uma só, sem trazer para a frente) para a pessoa terminar de entrar
async function fecharAba(tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return;
  if (naEntrada(t)) {
    const { abaEntrar } = await chrome.storage.session.get("abaEntrar");
    const outra = abaEntrar && abaEntrar !== tabId && naEntrada(await chrome.tabs.get(abaEntrar).catch(() => null));
    if (!outra) return void (await chrome.storage.session.set({ abaEntrar: tabId }));
  }
  chrome.tabs.remove(tabId).catch(() => {});
}
async function clicarBotaoAcessar(tabId) {
  const r = await comPrazo(chrome.scripting.executeScript({ target: { tabId }, func: () => {
    if (document.querySelector("input[type=password], input[type=email], input[autocomplete=one-time-code]")) return false;
    const b = [...document.querySelectorAll("button, a, [role=button]")].find((x) => (x.innerText || "").trim() === "Acessar");
    if (b) b.click();
    return !!b;
  } }).catch(() => null), 10000);
  return !!(r && r[0] && r[0].result);
}

async function iniciar(modo, origem) {
  const execId = Math.random().toString(36).slice(2);
  // abre uma aba própria, em segundo plano, para não mexer na aba que a equipe está usando
  const aba = await chrome.tabs.create({ url: URL_CATALOGO, active: false });
  // não deixa o navegador "congelar" a aba para economizar memória no meio da leitura
  chrome.tabs.update(aba.id, { autoDiscardable: false }).catch(() => {});
  await gravarRodando(modo, { execId, tabId: aba.id, modo, inicio: Date.now(), origem, texto: "abrindo o Catálogo" });
  return lerCatalogo(modo, execId, aba.id);
}
async function lerCatalogo(modo, execId, tabId) {
  const p = await esperarPagina(tabId);
  if (p === "fechada") return terminar(execId, { erro: "a aba do iFood foi fechada antes da leitura" });
  if (p === "nao") return terminar(execId, { erro: NAO_ABRIU });
  try {
    await porLeitor(tabId, coletarIfood, [modo, execId]);
  } catch (e) { return terminar(execId, { erro: "não consegui ler a aba do iFood: " + e.message }); }
}

// v2.8: no máximo 3 tentativas (pausa de 5 s entre elas); depois disso desiste e o erro aparece no popup (sem loop infinito)
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function comTentativas(fn, max = 3, pausaMs = 5000) {
  let ultimo;
  for (let i = 1; i <= max; i++) {
    try { return await fn(); } catch (e) { ultimo = e; if (i < max) await esperar(pausaMs); }
  }
  throw new Error(`${ultimo && ultimo.message ? ultimo.message : ultimo} (após ${max} tentativas)`);
}
const registrarErro = (texto) => estado({ ultimoErro: { quando: new Date().toISOString(), texto } });

async function enviarSite(corpo) {
  const c = await cfg();
  if (!c.site || !c.token) throw new Error("falta ligar ao site: abra o site neste Chrome com a conta de administrador");
  const r = await fetch(c.site.replace(/\/+$/, "") + "/api/robo/ifood", {
    method: "POST", headers: { "Content-Type": "application/json", "x-robo-token": c.token }, body: JSON.stringify(corpo),
  });
  viuResposta(r).catch(() => {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
  return j;
}

async function terminar(execId, msg) {
  const todos = await lerRodando();
  const r = Object.values(todos).find((x) => x.execId === execId);
  if (!r) return;
  const { tabId, modo } = r;
  if (r.entrando && !/fechada|não respondeu em 7/.test(msg.erro || "")) return;
  if (msg.erro && /saiu da conta/.test(msg.erro) && !r.entrou) {
    await gravarRodando(modo, { ...r, entrando: true, texto: "entrando no iFood" });
    const foi = await entrarSozinho(tabId);
    const a = Object.values(await lerRodando()).find((x) => x.execId === execId);
    if (!a) return;
    await gravarRodando(modo, { ...a, entrando: false, entrou: true, texto: "abrindo o Catálogo" });
    if (!foi) return terminar(execId, msg);
    await chrome.tabs.update(tabId, { url: URL_CATALOGO }).catch(() => {});
    await esperar(1000);
    return lerCatalogo(modo, execId, tabId);
  }
  if (msg.erro && VAZIA.test(msg.erro) && !r.repetiu) {
    await gravarRodando(modo, { ...r, repetiu: true, texto: "recarregando o Catálogo" });
    await chrome.tabs.reload(tabId).catch(() => {});
    await esperar(1000);
    return lerCatalogo(modo, execId, tabId);
  }
  await gravarRodando(modo, null);
  await fecharAba(tabId);
  const quando = new Date().toISOString();
  const nomeModo = modo === "todos" ? "Catálogo inteiro" : modo === "ideal" ? "Portfólio ideal" : "Em venda";
  if (msg.erro) {
    await estado({ ultimoErro: { quando, texto: `${nomeModo}: ${msg.erro}` }, ...(/saiu da conta/.test(msg.erro) ? { deslogado: true } : {}) });
    if (modo !== "ideal") await enviarSite({ erro: `${nomeModo}: ${msg.erro}` }).catch(() => {});
    return;
  }
  try {
    const s = await comTentativas(() => enviarSite(msg.saida));
    await estado({ ultimoErro: null, deslogado: false, [modo]: { quando, total: s.total, ativos: s.ativos, completo: msg.saida.completo } });
  } catch (e) {
    await estado({ ultimoErro: { quando, texto: `${nomeModo}: li o iFood mas não consegui mandar ao site: ${e.message}` } });
  }
}

// se alguém fechar a aba da leitura, encerra (para não ficar "lendo" para sempre)
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const r = Object.values(await lerRodando()).find((x) => x.tabId === tabId);
  if (r) terminar(r.execId, { erro: "a aba da leitura do iFood foi fechada no meio" });
  const g = (await chrome.storage.session.get("gelar")).gelar;
  if (g && g.tabId === tabId) gelarTerminar(g.execId, { erro: "a aba do iFood foi fechada" });
});

// ---- bebidas gelando: ligar no iFood o que o site pedir
async function siteGelar(metodo, corpo, busca = "") {
  const c = await cfg();
  if (!c.site || !c.token) throw new Error("falta ligar ao site: abra o site neste Chrome com a conta de administrador");
  // v3.8: avisa o site se o iFood saiu da conta, para ele mostrar "Conecte o iFood" e guardar a fila sem vencer
  const q = busca + (busca.includes("?") ? "&" : "?") + "deslogado=" + ((await lerEstado()).deslogado ? 1 : 0);
  const r = await fetch(c.site.replace(/\/+$/, "") + "/api/robo/gelar/ifood" + q, {
    method: metodo, headers: { "Content-Type": "application/json", "x-robo-token": c.token, "x-extensao": chrome.runtime.getManifest().version }, body: corpo ? JSON.stringify(corpo) : undefined,
  });
  viuResposta(r).catch(() => {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
  return j;
}
// v4.0: uma pergunta fica aberta no site e só volta quando alguém pede para ligar/desligar (ou depois de 20 s)
let vigiando = false;
async function vigiar() {
  if (vigiando) return;
  vigiando = true;
  try {
    for (;;) {
      const { ultimoLigar = 0, ultimoPed = "" } = await chrome.storage.session.get(["ultimoLigar", "ultimoPed"]); // chamar o Chrome aqui também mantém a extensão acordada
      const c = await cfg();
      if (!c.token) return;
      const r = await fetch(c.site.replace(/\/+$/, "") + "/api/robo/ligar/espera?app=ifood&desde=" + ultimoLigar + "&ped=" + encodeURIComponent(ultimoPed), { headers: { "x-robo-token": c.token }, signal: AbortSignal.timeout(28000) });
      if (!r.ok) return; // o alarme de 30 s continua valendo
      const { id, ped } = await r.json();
      if (ped) { await chrome.storage.session.set({ ultimoPed: ped }); pedidosVerificar().catch(() => {}); } // v4.3: apertaram Puxar, mesmo do celular
      if (id > ultimoLigar) { await chrome.storage.session.set({ ultimoLigar: id }); gelarVerificar().catch(() => {}); }
    }
  } catch (_) { /* sem internet: o alarme chama de novo */ } finally { vigiando = false; }
}
vigiar();
let gelarVendo = false; // os dois alarmes podem chegar juntos
async function gelarVerificar() {
  if (gelarVendo) return;
  gelarVendo = true;
  try { await gelarComecar(); } finally { gelarVendo = false; }
}
const alvosDe = (pedidos) => pedidos.flatMap((p) => (p.alvos || []).map((a) => ({ pedido: p.id, id: a.porNome ? "" : a.id, nome: a.nome, ean: a.ean || "", acao: p.acao === "desligar" ? "desligar" : "ligar" })));
const quantosDe = (pedidos) => Object.fromEntries(pedidos.map((p) => [p.id, (p.alvos || []).length]));
const chaveAlvo = (x) => `${x.pedido}|${x.nome}`;
const faltam = (g) => { const f = new Set((g.feitos || []).map(chaveAlvo)); return g.alvos.filter((a) => !f.has(chaveAlvo(a))); };
// v3.6: a página terminou a fila e pergunta se pediram mais algum produto
const gelarMais = (execId) => (parcialVez = parcialVez.then(async () => {
  let g = (await chrome.storage.session.get("gelar")).gelar;
  if (!g || g.execId !== execId) return { fim: true };
  const tem = new Set(g.pedidos);
  const novos = ((await siteGelar("GET")).pedidos || []).filter((p) => !tem.has(p.id) && (p.alvos || []).length);
  g = (await chrome.storage.session.get("gelar")).gelar;
  if (!g || g.execId !== execId) return { fim: true };
  const alvos = alvosDe(novos);
  await chrome.storage.session.set({ gelar: { ...g, vivo: Date.now(), alvos: [...g.alvos, ...alvos], pedidos: [...g.pedidos, ...novos.map((p) => p.id)], quantos: { ...g.quantos, ...quantosDe(novos) } } });
  return { alvos };
}).catch(() => ({ alvos: [] })));
async function gelarComecar() {
  const g = (await chrome.storage.session.get("gelar")).gelar;
  if (g && Date.now() - (g.vivo || g.inicio) < 7 * 60000) return void chrome.tabs.sendMessage(g.tabId, { tipo: "acorda" }).catch(() => {}); // já está com o Catálogo aberto: acorda
  if (g) { chrome.tabs.remove(g.tabId).catch(() => {}); await chrome.storage.session.remove("gelar"); }
  let pedidos;
  try { pedidos = (await comTentativas(() => siteGelar("GET"))).pedidos || []; } catch (e) { await registrarErro(`Bebidas gelando: não foi possível obter os pedidos do site: ${e.message}`); return; }
  const alvos = alvosDe(pedidos);
  if (!alvos.length) return;
  const execId = Math.random().toString(36).slice(2);
  const aba = await chrome.tabs.create({ url: URL_CATALOGO, active: false });
  chrome.tabs.update(aba.id, { autoDiscardable: false }).catch(() => {});
  await chrome.storage.session.set({ gelar: { execId, tabId: aba.id, inicio: Date.now(), alvos, pedidos: pedidos.map((p) => p.id), quantos: quantosDe(pedidos) } });
  return gelarLer(execId, aba.id, alvos);
}
// v4.2: deixa o Catálogo aberto esperando, mesmo sem pedido: assim o primeiro produto do dia não paga os ~13 s de abrir o iFood.
// Só com o iFood na conta, sem outra leitura andando, e no máximo 1 vez a cada 30 min (quem fechar a aba não a vê voltar na hora)
async function deixarPronto() {
  const c = await cfg(), { gelar, prontoEm = 0 } = await chrome.storage.session.get(["gelar", "prontoEm"]);
  if (gelar || gelarVendo || !c.token || Date.now() - prontoEm < 30 * 60000 || (await lerEstado()).deslogado || Object.keys(await lerRodando()).length || (await lerPed())) return;
  gelarVendo = true;
  try {
    await chrome.storage.session.set({ prontoEm: Date.now() });
    const execId = Math.random().toString(36).slice(2);
    const aba = await chrome.tabs.create({ url: URL_CATALOGO, active: false });
    chrome.tabs.update(aba.id, { autoDiscardable: false }).catch(() => {});
    await chrome.storage.session.set({ gelar: { execId, tabId: aba.id, inicio: Date.now(), alvos: [], pedidos: [], quantos: {} } });
    gelarLer(execId, aba.id, []).catch(() => {});
  } finally { gelarVendo = false; }
}
async function gelarLer(execId, tabId, alvos, prazos) {
  const pg = await esperarPagina(tabId, prazos);
  if (pg === "fechada") return gelarTerminar(execId, { erro: "a aba do iFood foi fechada" });
  if (pg === "nao") return gelarTerminar(execId, { erro: NAO_ABRIU });
  try { await porLeitor(tabId, ligarIfood, [alvos, execId]); }
  catch (e) { return gelarTerminar(execId, { erro: "não consegui usar a aba do iFood: " + e.message }); }
}
// v3.2: conta ao site cada pedido assim que os produtos dele terminam (a fila pode ter até 10)
let parcialVez = Promise.resolve();
const gelarParcial = (execId, item) => (parcialVez = parcialVez.then(async () => {
  const g = (await chrome.storage.session.get("gelar")).gelar;
  if (!g || g.execId !== execId) return;
  g.feitos = [...(g.feitos || []), item];
  g.vivo = Date.now();
  await chrome.storage.session.set({ gelar: g });
  const l = g.feitos.filter((r) => r.pedido === item.pedido);
  if (l.length >= ((g.quantos || {})[item.pedido] || 1)) {
    await siteGelar("POST", { itens: [resumoPedido(item.pedido, l)] });
    const d = (await chrome.storage.session.get("gelar")).gelar;
    if (d && d.execId === execId) await chrome.storage.session.set({ gelar: { ...d, enviados: [...(d.enviados || []), item.pedido] } });
  }
}).catch(() => {})); // se não chegar agora, vai junto no fim
function resumoPedido(id, l, erro) {
  if (!l.length) return { id, ok: false, detalhe: erro || "não tentei" };
  const ruins = l.filter((r) => !r.ok), achou = l.map((r) => r.achou).filter(Boolean);
  return { id, ok: !ruins.length, jaEstava: l.every((r) => /^já estava (des)?ligado$/.test(r.detalhe)), detalhe: ruins.map((r) => (l.length > 1 ? `${r.nome}: ` : "") + r.detalhe).join("; "), ...(achou.length ? { achou } : {}) };
}
async function gelarTerminar(execId, m) {
  await parcialVez;
  const g = (await chrome.storage.session.get("gelar")).gelar;
  if (!g || g.execId !== execId) return;
  if (g.entrando && !/fechada/.test(m.erro || "")) return;
  if (m.erro && /saiu da conta/.test(m.erro) && !g.entrou) {
    await chrome.storage.session.set({ gelar: { ...g, entrando: true } });
    const foi = await entrarSozinho(g.tabId);
    const a = (await chrome.storage.session.get("gelar")).gelar;
    if (!a || a.execId !== execId) return;
    await chrome.storage.session.set({ gelar: { ...a, entrando: false, entrou: true, vivo: Date.now() } });
    if (!foi) { await estado({ deslogado: true }); return gelarTerminar(execId, m); }
    await chrome.tabs.update(g.tabId, { url: URL_CATALOGO }).catch(() => {});
    await esperar(1000);
    return gelarLer(execId, g.tabId, faltam(a));
  }
  // ainda dá tempo (o site espera notícia por 4 min): recarrega e tenta mais uma vez
  if (m.erro && VAZIA.test(m.erro) && !g.repetiu && Date.now() - g.inicio < 110000) {
    await chrome.storage.session.set({ gelar: { ...g, repetiu: true } });
    await chrome.tabs.reload(g.tabId).catch(() => {});
    await esperar(1000);
    return gelarLer(execId, g.tabId, g.alvos, [40000]);
  }
  await chrome.storage.session.remove("gelar");
  await fecharAba(g.tabId);
  // junta o resultado por item da nota: ok se todos os produtos dele ficaram ligados
  const ja = new Set(g.enviados || []), feitos = g.feitos || [], tem = new Set(feitos.map(chaveAlvo));
  const porPedido = new Map(g.pedidos.filter((id) => !ja.has(id)).map((id) => [id, []]));
  for (const r of [...feitos, ...(m.itens || []).filter((x) => !tem.has(chaveAlvo(x)))]) if (porPedido.has(r.pedido)) porPedido.get(r.pedido).push(r);
  const itens = [...porPedido].map(([id, l]) => resumoPedido(id, l, m.erro));
  if (itens.length) await comTentativas(() => siteGelar("POST", { itens })).catch((e) => registrarErro(`Bebidas gelando: não foi possível confirmar o resultado ao site: ${e.message}`));
  await estado({ gelar: { quando: new Date().toISOString(), itens: (m.itens || []).length, erro: m.erro || null } });
}

// ---- pedidos do iFood para o caixa (botão "Buscar pedidos agora" do site)
const URL_PEDIDOS = "https://portal.ifood.com.br/orders";
async function sitePedidos(metodo, corpo) {
  const c = await cfg();
  if (!c.site || !c.token) throw new Error("falta ligar ao site: abra o site neste Chrome com a conta de administrador");
  const r = await fetch(c.site.replace(/\/+$/, "") + "/api/robo/ifood-pedidos", {
    method: metodo, headers: { "Content-Type": "application/json", "x-robo-token": c.token, "x-extensao": chrome.runtime.getManifest().version }, body: corpo ? JSON.stringify(corpo) : undefined,
  });
  viuResposta(r).catch(() => {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`o site respondeu ${r.status}: ${j.erro || ""}`);
  return j;
}
const lerPed = async () => (await chrome.storage.session.get("pedidos")).pedidos;
const gravarPed = (p) => chrome.storage.session.set({ pedidos: p });
// v4.3: a aba de Pedidos que ficou aberta da última leitura. Devolve { id, pronta } ou null
async function pegarPronta() {
  const { pedPronta } = await chrome.storage.session.get("pedPronta");
  if (!pedPronta) return null;
  const t = await chrome.tabs.get(pedPronta.tabId).catch(() => null);
  const url = String((t && (t.url || t.pendingUrl)) || "");
  // a pessoa levou a aba para outra página do iFood: é dela agora
  if (!t || !url.startsWith(URL_PEDIDOS)) { await chrome.storage.session.remove("pedPronta"); return null; }
  return { id: t.id, pronta: t.status === "complete" };
}
// guarda a aba para a próxima vez; de 2 em 2 horas recarrega por trás, para não envelhecer
async function guardarPronta(tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || !String(t.url || "").startsWith(URL_PEDIDOS)) return false;
  const { pedPronta } = await chrome.storage.session.get("pedPronta");
  if (pedPronta && pedPronta.tabId !== tabId) chrome.tabs.remove(pedPronta.tabId).catch(() => {});
  let desde = pedPronta && pedPronta.tabId === tabId ? pedPronta.desde : Date.now();
  if (Date.now() - desde > 2 * 3600000 && !t.active) { desde = Date.now(); chrome.tabs.reload(tabId).catch(() => {}); }
  await chrome.storage.session.set({ pedPronta: { tabId, desde } });
  return true;
}
// abre a aba antes do primeiro pedido do dia, sem outra leitura andando. No máximo 1 vez a cada 30 min (quem fechar não a vê voltar na hora)
async function deixarPedidosPronto() {
  const c = await cfg(), { pedPronta, pedProntoEm = 0, gelar } = await chrome.storage.session.get(["pedPronta", "pedProntoEm", "gelar"]);
  const abrindoCatalogo = gelar && Date.now() - gelar.inicio < 60000; // um de cada vez: os dois juntos deixam o computador lento
  if (pedPronta || abrindoCatalogo || !c.token || Date.now() - pedProntoEm < 30 * 60000 || (await lerEstado()).deslogado || Object.keys(await lerRodando()).length || (await lerPed())) return;
  await chrome.storage.session.set({ pedProntoEm: Date.now() });
  const aba = await chrome.tabs.create({ url: URL_PEDIDOS, active: false });
  chrome.tabs.update(aba.id, { autoDiscardable: false }).catch(() => {});
  await chrome.storage.session.set({ pedPronta: { tabId: aba.id, desde: Date.now() } });
}
const LIMITE_PED = (p) => (p.login ? 15 : 8) * 60000;
let verificando = false; // o alarme e o botão podem chegar juntos
async function pedidosVerificar() {
  if (verificando) return;
  verificando = true;
  try {
    const p0 = await lerPed();
    if (p0 && !p0.auto) {
      if (Date.now() - p0.inicio < LIMITE_PED(p0)) {
        if (p0.login) await pedidosDepoisDoLogin(p0); // reserva, caso o aviso de troca de página se perca
        gelarVerificar().catch(() => {}); // a leitura dos pedidos não segura as chavinhas
        return; // já está lendo para o botão
      }
      await pedidosTerminar(p0.execId, { erro: p0.login ? "ninguém entrou no iFood a tempo" : "a leitura do iFood passou de 8 minutos e foi cancelada" });
    }
    let pedido;
    try {
      const r = await comTentativas(() => sitePedidos("GET"), 3, 1500);
      pedido = r.pedido;
      if (r.ligar) gelarVerificar().catch(() => {});
      // v3.3: alguém apertou "Atualizar agora" no site (o site só repete isto de 10 em 10 min)
      if (r.produtos && !(await emAndamento("ativos"))) iniciar("ativos", "botão do site");
    } catch (e) { await registrarErro(`Pedidos: não foi possível obter os pedidos do site: ${e.message}`); return; }
    const p1 = await lerPed();
    if (p1) {
      const travou = Date.now() - p1.inicio > LIMITE_PED(p1);
      // v3.0: a leitura do painel (automática) sai da frente quando alguém aperta o botão
      if (!travou && !(pedido && !pedido.auto && pedido.em !== p1.pedidoEm)) return;
      // v4.3: a leitura do painel já está no meio e serve: passa a valer para quem apertou o botão, sem começar outra
      if (!travou && pedido.dia && p1.dia && p1.dia <= pedido.dia) {
        await gravarPed({ ...p1, pedidoEm: pedido.em, auto: false, inicio: Date.now() });
        recado({ pedidoEm: pedido.em, andamento: "lendo os pedidos" });
        return;
      }
      // v4.3: pediram outro dia com a leitura do painel no meio: ela acaba em segundos e deixa a página pronta (pedidosTerminar chama de novo)
      if (!travou && Date.now() - p1.inicio < 90000) { await chrome.storage.session.set({ pedEspera: true }); return; }
      await chrome.storage.session.remove("pedidos");
      chrome.tabs.remove(p1.tabId).catch(() => {});
    }
    if (!pedido) return;
    const execId = Math.random().toString(36).slice(2);
    const aberta = await pegarPronta();
    recado({ pedidoEm: pedido.em, andamento: aberta && aberta.pronta ? "lendo os pedidos" : "abrindo a página Pedidos do iFood" });
    const aba = aberta || (await chrome.tabs.create({ url: URL_PEDIDOS, active: false }));
    chrome.tabs.update(aba.id, { autoDiscardable: false }).catch(() => {});
    await gravarPed({ execId, tabId: aba.id, inicio: Date.now(), pedidoEm: pedido.em, auto: !!pedido.auto, dia: pedido.dia || "", ...(aberta && aberta.pronta ? { pronta: true } : {}) });
    pedidosLer(execId); // segue sozinho; a trava de cima já pode soltar
  } finally { verificando = false; }
}
// a aba que estava pronta não serviu (saiu da conta, menu mudou...): abre a página do zero, como sempre foi
async function pedidosDoZero(execId) {
  const p = await lerPed();
  if (!p || p.execId !== execId || !p.pronta) return;
  await gravarPed({ ...p, pronta: false });
  await chrome.storage.session.remove("pedPronta");
  if (!(await chrome.tabs.update(p.tabId, { url: URL_PEDIDOS }).catch(() => null))) return pedidosTerminar(execId, { erro: "a aba do iFood foi fechada antes de terminar" });
  await esperar(1000);
  return pedidosLer(execId);
}
async function pedidosLer(execId) {
  const p = await lerPed();
  if (!p || p.execId !== execId) return;
  if (p.pronta) {
    const foi = await porLeitor(p.tabId, lerPedidosIfood, [execId, p.dia, true]).then(() => true, () => false);
    for (let i = 0; foi && i < 20; i++) { // o relógio fica aqui: o Chrome segura os relógios das abas de trás
      await esperar(1000);
      const a = await lerPed();
      if (!a || a.execId !== execId || a.viva || !a.pronta) return;
    }
    return pedidosDoZero(execId);
  }
  // tudo junto precisa caber em menos de 5 min: depois disso o site já fez outro pedido
  const pg = await esperarPagina(p.tabId, p.repetiu ? [40000] : [40000, 50000]);
  if (pg === "fechada") return pedidosTerminar(execId, { erro: "a aba do iFood foi fechada antes de terminar" });
  if (pg === "nao") return pedidosTerminar(execId, { erro: NAO_ABRIU });
  const aba = await chrome.tabs.get(p.tabId).catch(() => null);
  // foi parar fora do portal (tela de entrar): nem tenta ler
  if (aba && aba.url && !aba.url.startsWith("https://portal.ifood.com.br/")) return pedidosLogin(execId);
  try { await porLeitor(p.tabId, lerPedidosIfood, [execId, p.dia]); }
  catch (e) { return pedidosTerminar(execId, { erro: "não consegui ler a aba do iFood: " + e.message }); }
}
// v3.0: o iFood pediu para entrar de novo. Traz a página para a frente (o Chrome já preenche a senha salva), avisa no site
// e continua sozinho quando a pessoa terminar de entrar. A extensão não lê, não digita e não guarda senha nem código.
let recadoVez = Promise.resolve(); // um recado por vez: "abrindo a página" não pode chegar depois de "falta entrar"
const recado = (corpo) => (recadoVez = recadoVez.then(() => comPrazo(sitePedidos("POST", corpo), 10000)).catch(() => {}));
async function pedidosLogin(execId) {
  const p = await lerPed();
  if (!p || p.execId !== execId || p.login || p.entrando) return;
  if (!p.entrou) {
    await gravarPed({ ...p, entrando: true });
    const foi = await entrarSozinho(p.tabId);
    const a = await lerPed();
    if (!a || a.execId !== execId) return;
    await gravarPed({ ...a, entrando: false, entrou: true });
    if (!foi) return pedidosLogin(execId);
    await chrome.tabs.update(p.tabId, { url: URL_PEDIDOS }).catch(() => {});
    await esperar(1000);
    return pedidosLer(execId);
  }
  // leitura do painel (sem ninguém esperando) não abre janela na frente de quem está trabalhando
  await estado({ deslogado: true });
  if (p.auto) return pedidosTerminar(execId, { erro: "o iFood pediu para entrar de novo neste computador" });
  await gravarPed({ ...p, login: true, inicio: Date.now() });
  await recado({ pedidoEm: p.pedidoEm, andamento: "esperando entrar no iFood e digitar o código", login: true });
  const aba = await chrome.tabs.update(p.tabId, { active: true }).catch(() => null);
  if (aba) chrome.windows.update(aba.windowId, { focused: true, drawAttention: true }).catch(() => {});
}
const TELA_LOGIN = /login|entrar|auth|sign-?in/i;
async function pedidosDepoisDoLogin(p) {
  const t = await chrome.tabs.get(p.tabId).catch(() => null);
  if (!t) return pedidosTerminar(p.execId, { erro: "a página do iFood foi fechada antes de entrar" });
  if (t.status !== "complete" || !t.url || !t.url.startsWith("https://portal.ifood.com.br/")) return;
  const u = new URL(t.url);
  if (TELA_LOGIN.test(u.pathname)) return;
  // a tela de entrar pode não mudar o endereço: confere se ainda tem o campo de senha ou de código
  const r = await chrome.scripting.executeScript({ target: { tabId: p.tabId }, func: () => !!document.querySelector("input[type=password], input[autocomplete=one-time-code], input[type=email]") }).catch(() => null);
  if (!r || r[0].result) return;
  const agora = await lerPed();
  if (!agora || agora.execId !== p.execId || !agora.login) return; // outro aviso já continuou
  await gravarPed({ ...agora, login: false, inicio: Date.now() });
  await recado({ pedidoEm: p.pedidoEm, andamento: "entrou no iFood, lendo os pedidos" });
  await chrome.tabs.update(p.tabId, { url: URL_PEDIDOS }).catch(() => {});
  await esperar(500);
  pedidosLer(p.execId);
}
chrome.tabs.onUpdated.addListener(async (tabId, m) => {
  if (m.status !== "complete" && !m.url) return;
  const p = await lerPed();
  if (p && p.login && p.tabId === tabId) { await esperar(800); pedidosDepoisDoLogin((await lerPed()) || {}).catch(() => {}); }
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const p = await lerPed();
  if (p && p.tabId === tabId) pedidosTerminar(p.execId, { erro: "a aba do iFood foi fechada antes de terminar" });
  const { pedPronta } = await chrome.storage.session.get("pedPronta");
  if (pedPronta && pedPronta.tabId === tabId) chrome.storage.session.remove("pedPronta");
});
async function pedidosTerminar(execId, m) {
  const p = (await chrome.storage.session.get("pedidos")).pedidos;
  if (!p || p.execId !== execId) return;
  if (m.erro && p.pronta && !/fechada/.test(m.erro)) return pedidosDoZero(execId);
  if (m.erro && VAZIA.test(m.erro) && !p.repetiu) {
    await gravarPed({ ...p, repetiu: true });
    await chrome.tabs.reload(p.tabId).catch(() => {});
    await esperar(1000);
    return pedidosLer(execId);
  }
  await chrome.storage.session.remove("pedidos");
  if (m.erro || !(await guardarPronta(p.tabId))) await fecharAba(p.tabId);
  const corpo = m.erro ? { pedidoEm: p.pedidoEm, erro: m.erro } : { pedidoEm: p.pedidoEm, texto: m.texto, url: m.url, paginas: m.paginas || 1, diag: m.diag || "" };
  let erroEnvio = null;
  await comTentativas(() => sitePedidos("POST", corpo)).catch((e) => { erroEnvio = e.message; });
  await estado({ pedidos: { quando: new Date().toISOString(), erro: m.erro || (erroEnvio ? "li a página mas não consegui mandar ao site: " + erroEnvio : null), chars: m.texto ? m.texto.length : 0, paginas: m.paginas || 0, diag: m.diag || "" } });
  const { pedEspera } = await chrome.storage.session.get("pedEspera");
  if (pedEspera) { await chrome.storage.session.remove("pedEspera"); return pedidosVerificar(); }
}

chrome.runtime.onMessage.addListener((m, _s, responder) => {
  if (m.tipo === "pedidos-resultado") { pedidosTerminar(m.execId, m); return; }
  if (m.tipo === "pedidos-viva") { lerPed().then((p) => { if (p && p.execId === m.execId) gravarPed({ ...p, viva: true }); }); return; }
  if (m.tipo === "pedidos-login") { pedidosLogin(m.execId); return; }
  if (m.tipo === "pedidos-agora") { pedidosVerificar().finally(() => responder({ ok: true })); return true; }
  if (m.tipo === "pedidos-andamento") { chrome.storage.session.get("pedidos").then(({ pedidos: p }) => { if (p && p.execId === m.execId && !p.login) recado({ pedidoEm: p.pedidoEm, andamento: m.texto }); }); return; }
  if (m.tipo === "tem-codigo") { chrome.storage.local.get(["token", "codigoRuim"]).then((g) => responder({ tem: !!g.token && !g.codigoRuim })); return true; }
  if (m.tipo === "codigo-do-site") {
    (async () => {
      const g = await chrome.storage.local.get(["token", "codigoRuim"]);
      // só do nosso site, só no formato certo e só quando falta: um código que funciona nunca é trocado
      if (!_s.tab || new URL(_s.url || "http://x").origin !== PADRAO.site || !/^if-[A-Za-z0-9_-]{40,60}$/.test(m.codigo) || (g.token && !g.codigoRuim)) return responder({ ok: false });
      await chrome.storage.local.set({ site: PADRAO.site, token: m.codigo, codigoRuim: false });
      await estado({ ultimoErro: null });
      responder({ ok: true });
      pedidosVerificar().catch(() => {});
      if (!(await emAndamento("ativos"))) iniciar("ativos", "ligou ao site");
    })();
    return true;
  }
  if (m.tipo === "recarregar") return void chrome.runtime.reload(); // o site trocou os arquivos da pasta
  if (m.tipo === "espera") { setTimeout(() => responder(true), Math.min(Number(m.ms) || 0, 25000)); return true; }
  if (m.tipo === "gelar-mais") { gelarMais(m.execId).then(responder, () => responder({ alvos: [] })); return true; }
  if (m.tipo === "gelar-pode") { siteGelar("GET", null, "?confere=" + encodeURIComponent(m.pedido)).then((r) => responder({ pode: r.pode !== false }), () => responder({ pode: true })); return true; }
  if (m.tipo === "gelar-parcial") { gelarParcial(m.execId, m.item); return; }
  if (m.tipo === "gelar-resultado") gelarTerminar(m.execId, m);
  else if (m.tipo === "ifood-resultado") terminar(m.execId, m);
  else if (m.tipo === "ifood-progresso") lerRodando().then((t) => { const r = Object.values(t).find((x) => x.execId === m.execId); if (r) gravarRodando(r.modo, { ...r, texto: m.texto }); });
  else if (m.tipo === "ler-agora") {
    const modo = m.modo === "todos" ? "todos" : "ativos";
    (async () => {
      if (await emAndamento(modo)) return responder({ ok: false, msg: "Essa leitura já está rodando numa aba do iFood. Espere terminar (não feche a aba)." });
      // pediu o catálogo inteiro: lê também os Em venda, para o robô já ter uma lista nova em poucos minutos
      if (modo === "todos" && !(await emAndamento("ativos"))) iniciar("ativos", "manual");
      iniciar(modo, "manual");
      responder({ ok: true, msg: modo === "todos" ? "Abri o Catálogo em abas novas: primeiro chegam os Em venda (1 a 3 min) e depois o catálogo inteiro (~20 a 30 min). Não feche essas abas." : "Abri o Catálogo numa aba nova para ler os Em venda (1 a 3 min). Não feche essa aba." });
    })();
    return true;
  }
  else if (m.tipo === "reagendar") { agendar().then(() => responder({ ok: true })); return true; }
});

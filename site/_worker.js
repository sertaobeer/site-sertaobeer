// Conferência de Caixa · Sertão Beer — versão para Cloudflare Pages (modo avançado, arquivo _worker.js)
//
// - Os dados ficam num banco Cloudflare D1, ligado ao projeto com o nome de variável DB.
// - O PIN do "Administrador" principal fica no segredo CONFERENCIA_PIN (Configurações > Variáveis e segredos).
// - As tabelas são criadas sozinhas na primeira vez que o site é aberto.
// - Mesma API da versão Python (conferencia.py), então a tela (index.html, app.js, estilo.css) é a mesma.

const ID_TURNO = /^t-\d{4}-\d{2}-\d{2}$/;
// fica conectado até clicar em Sair/Trocar usuário: 90 dias, renovados sozinhos a cada dia de uso
const DURACAO_SESSAO_MS = 90 * 24 * 3600 * 1000;
const ITERACOES = 20000; // PBKDF2; menor que na versão Python para caber no limite de CPU do plano gratuito

const FORMAS_PADRAO = [
  { id: "din", nome: "Dinheiro", tipo: "dinheiro", ativo: true },
  { id: "deb", nome: "Débito", tipo: "maquininha", ativo: true },
  { id: "cre", nome: "Crédito", tipo: "maquininha", ativo: true },
  { id: "pix", nome: "Pix", tipo: "maquininha", ativo: true },
  { id: "vale", nome: "Vale-refeição / alimentação", tipo: "maquininha", ativo: true },
  { id: "pixconta", nome: "Pix direto na conta", tipo: "outro", ativo: true },
  { id: "fiado", nome: "Fiado / a receber", tipo: "outro", ativo: true },
  { id: "app", nome: "Pago no app (online)", tipo: "online", ativo: true },
];
const TIPOS_FORMA = ["dinheiro", "maquininha", "online", "outro"];
const MAQS_PADRAO = [1, 2, 3, 4].map((i) => ({ id: "m" + i, nome: "Maquininha " + i, ativo: true }));

class Erro extends Error {
  constructor(status, texto) {
    super(texto);
    this.status = status;
    this.texto = texto;
  }
}

// ------------------------------------------------------------ utilidades
function agora() {
  // data e hora de Brasília, no mesmo formato da versão Python (AAAA-MM-DDTHH:MM:SS)
  return new Date().toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
}
function depoisDe(ms) {
  return new Date(Date.now() + ms).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const deHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
function aleatorioHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return hex(a);
}
function tokenNovo() {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function hashPin(pin, sal, iter = ITERACOES) {
  const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: deHex(sal), iterations: iter }, chave, 256);
  return `p2$${iter}$${hex(bits)}`;
}
async function confereHash(pin, sal, guardado) {
  const m = /^p2\$(\d+)\$/.exec(guardado || "");
  if (!m) return false;
  return iguais(await hashPin(pin, sal, Number(m[1])), guardado);
}
function iguais(a, b) {
  const x = new TextEncoder().encode(String(a)),
    y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}
function mesclar(base, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) mesclar(base[k], v);
    else base[k] = v;
  }
  return base;
}
const r2 = (v) => Math.round(Number(v) * 100) / 100;

// ------------------------------------------------------------ banco
let iniciado = false;
// número do "esquema" do banco: as tabelas e índices só são (re)criados quando este número muda
// (antes eram ~30 comandos CREATE toda vez que o servidor acordava)
const ESQUEMA = "2026.12.10e";
async function iniciarBanco(db) {
  if (iniciado) return;
  try {
    const r = await db.prepare("SELECT valor FROM meta WHERE chave='esquema'").first();
    if (r && r.valor === ESQUEMA) {
      iniciado = true;
      return;
    }
  } catch (_) {} // banco novo: a tabela meta ainda não existe
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS turnos (id TEXT PRIMARY KEY, doc TEXT NOT NULL, atualizado_em TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)"),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS historico (id INTEGER PRIMARY KEY AUTOINCREMENT, quando TEXT, usuario TEXT, turno TEXT, acao TEXT, detalhe TEXT)",
    ),
    db.prepare("CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY, valor TEXT)"),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS funcionarios (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT UNIQUE NOT NULL, pin_hash TEXT NOT NULL, sal TEXT NOT NULL, ativo INTEGER DEFAULT 1, criado_em TEXT, ultimo_acesso TEXT, admin INTEGER DEFAULT 0)",
    ),
    db.prepare("CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, func_id INTEGER, nome TEXT, admin INTEGER, criado_em TEXT, expira_em TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS falhas (id INTEGER PRIMARY KEY, n INTEGER, ate INTEGER)"),
    db.prepare("CREATE TABLE IF NOT EXISTS fotos (id TEXT PRIMARY KEY, turno TEXT, dados TEXT NOT NULL, por TEXT, criado_em TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS notas_fotos (id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT, por TEXT, dados TEXT, chave TEXT, status TEXT, detalhe TEXT, atualizado_em TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS robo_fila (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT, dia TEXT, texto TEXT, recebido_em TEXT, aplicado INTEGER DEFAULT 0)"),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS devolucoes (id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT, por TEXT, produto TEXT NOT NULL, fornecedor TEXT, motivo TEXT, qtd REAL, nota TEXT, obs TEXT, status TEXT DEFAULT 'pendente', atualizado_em TEXT, atualizado_por TEXT, devolvido_em TEXT)",
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS vasilhames (id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT, por TEXT, lado TEXT, quem TEXT NOT NULL, item TEXT NOT NULL, qtd REAL, obs TEXT, status TEXT DEFAULT 'devendo', quitado_em TEXT, atualizado_em TEXT, atualizado_por TEXT)",
    ),
    db.prepare("CREATE INDEX IF NOT EXISTS vas_status ON vasilhames(status)"),
    ...sqlGelarTabelas(db),
    db.prepare("CREATE INDEX IF NOT EXISTS hist_turno ON historico(turno)"),
    db.prepare("CREATE INDEX IF NOT EXISTS hist_usuario ON historico(usuario)"),
    // índices para não ler a tabela inteira (só aceleram: o resultado das consultas é o mesmo)
    db.prepare("CREATE INDEX IF NOT EXISTS turnos_atualizado ON turnos(atualizado_em)"),
    db.prepare("CREATE INDEX IF NOT EXISTS fila_aplicado ON robo_fila(aplicado, dia)"),
    db.prepare("CREATE INDEX IF NOT EXISTS notas_status ON notas_fotos(status)"),
    db.prepare("CREATE INDEX IF NOT EXISTS notas_chave ON notas_fotos(chave)"),
    db.prepare("CREATE INDEX IF NOT EXISTS gelar_ifood ON gelar(ifood_res)"),
    db.prepare("CREATE INDEX IF NOT EXISTS dev_status ON devolucoes(status)"),
    db.prepare("INSERT OR IGNORE INTO meta VALUES ('versao','0')"),
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('esquema', ?)").bind(ESQUEMA),
  ]);
  iniciado = true;
}
const sqlVersao = (db) => db.prepare("UPDATE meta SET valor = CAST(valor AS INTEGER) + 1 WHERE chave='versao'");
async function versaoAtual(db) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave='versao'").first();
  return Number(r ? r.valor : 0);
}
function sqlRegistro(db, usuario, turno, acao, detalhe) {
  return db
    .prepare("INSERT INTO historico (quando, usuario, turno, acao, detalhe) VALUES (?,?,?,?,?)")
    .bind(agora(), usuario || "sem nome", turno ?? null, acao, detalhe == null ? null : JSON.stringify(detalhe).slice(0, 2000));
}
// grava tudo de uma vez (atômico), sobe a versão e devolve {ok, versao}
async function gravar(db, comandos) {
  await db.batch([...comandos, sqlVersao(db)]);
  return { ok: true, versao: await versaoAtual(db) };
}

// ------------------------------------------------------------ validações
function validarFormas(lista) {
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 40) throw new Erro(400, "lista de formas de pagamento inválida");
  const vistos = new Set();
  return lista.map((f) => {
    if (!f || typeof f !== "object") throw new Erro(400, "forma de pagamento inválida");
    const id = String(f.id ?? ""),
      nome = String(f.nome ?? "").trim();
    if (!/^[a-z0-9_]{1,30}$/.test(id) || vistos.has(id)) throw new Erro(400, "código de forma de pagamento inválido");
    if (nome.length < 1 || nome.length > 40) throw new Erro(400, "o nome da forma de pagamento deve ter de 1 a 40 caracteres");
    if (!TIPOS_FORMA.includes(f.tipo)) throw new Erro(400, "tipo de forma de pagamento inválido");
    vistos.add(id);
    return { id, nome, tipo: f.tipo, ativo: f.ativo !== false };
  });
}
function validarMaqs(lista) {
  if (!Array.isArray(lista) || lista.length < 1 || lista.length > 20) throw new Erro(400, "lista de maquininhas inválida");
  const vistos = new Set();
  return lista.map((m) => {
    if (!m || typeof m !== "object") throw new Erro(400, "maquininha inválida");
    const id = String(m.id ?? ""),
      nome = String(m.nome ?? "").trim();
    if (!/^[a-z0-9_]{1,30}$/.test(id) || vistos.has(id)) throw new Erro(400, "código de maquininha inválido");
    if (nome.length < 1 || nome.length > 40) throw new Erro(400, "o nome da maquininha deve ter de 1 a 40 caracteres");
    vistos.add(id);
    return { id, nome, ativo: m.ativo !== false };
  });
}
function validarRepasses(lista) {
  if (!Array.isArray(lista) || lista.length > 1000) throw new Erro(400, "lista de conferências do online inválida");
  const data = /^\d{4}-\d{2}-\d{2}$/;
  return lista.map((r) => {
    if (!r || typeof r !== "object") throw new Erro(400, "conferência do online inválida");
    const de = String(r.de ?? ""),
      ate = String(r.ate ?? "");
    if (!data.test(de) || !data.test(ate) || ate < de) throw new Erro(400, "período da conferência do online inválido");
    if (!["ze", "ifood"].includes(r.plataforma)) throw new Erro(400, "plataforma inválida");
    const num = (v) => (v == null || v === "" ? null : r2(v));
    return {
      id: String(r.id ?? "").slice(0, 40),
      plataforma: r.plataforma,
      de,
      ate,
      vendas: num(r.vendas),
      taxas: num(r.taxas),
      recebido: num(r.recebido),
      obs: String(r.obs ?? "").slice(0, 300),
      por: String(r.por ?? "").slice(0, 60),
      em: String(r.em ?? "").slice(0, 30),
    };
  });
}
function validarResultado(o) {
  if (!o || typeof o !== "object") throw new Erro(400, "custos inválidos");
  const out = {};
  for (const k of ["cmvZe", "freteZe", "cmvIfood", "taxaZe", "motoboy", "entregaIfood", "repasseIfood", "imposto"]) {
    const v = o[k];
    if (v == null || v === "") {
      out[k] = null;
      continue;
    }
    const n = Number(v);
    if (!isFinite(n) || n < 0 || n > 10000 || (["cmvZe", "cmvIfood", "taxaZe", "imposto"].includes(k) && n > 100) || (k === "repasseIfood" && n > 300)) throw new Erro(400, "custo inválido: " + k);
    out[k] = r2(n);
  }
  return out;
}
function validarPinNovo(pin) {
  pin = String(pin ?? "").trim();
  if (pin.length < 4 || pin.length > 20) throw new Erro(400, "o PIN precisa ter de 4 a 20 caracteres");
  return pin;
}

// ------------------------------------------------------------ sessões e equipe
async function sessaoAtual(db, req) {
  const token = decodeURIComponent(req.headers.get("x-sessao") || "");
  if (!token) throw new Erro(401, "faça login");
  const s = await db.prepare("SELECT func_id, nome, admin, expira_em FROM sessoes WHERE token=?").bind(token).first();
  if (!s || s.expira_em < agora()) {
    if (s) await db.prepare("DELETE FROM sessoes WHERE token=?").bind(token).run();
    throw new Erro(401, "sessão expirada");
  }
  // renova no máximo 1 vez por dia (só grava se faltar menos de 89 dias)
  if (s.expira_em < depoisDe(DURACAO_SESSAO_MS - 24 * 3600 * 1000)) {
    await db.prepare("UPDATE sessoes SET expira_em=? WHERE token=?").bind(depoisDe(DURACAO_SESSAO_MS), token).run();
  }
  let admin = !!s.admin;
  if (s.func_id) {
    const f = await db.prepare("SELECT ativo, admin FROM funcionarios WHERE id=?").bind(s.func_id).first();
    if (!f || !f.ativo) {
      await db.prepare("DELETE FROM sessoes WHERE token=?").bind(token).run();
      throw new Erro(401, "usuário desativado");
    }
    admin = !!f.admin;
  }
  return { token, id: s.func_id, nome: s.nome, admin };
}
function exigirAdmin(s) {
  if (!s.admin) throw new Erro(403, "só o administrador pode fazer isso");
}
async function lancouAlgo(db, nome) {
  return !!(await db.prepare("SELECT 1 AS x FROM historico WHERE usuario=? AND turno IS NOT NULL LIMIT 1").bind(nome).first());
}
async function equipe(db, todos) {
  const { results } = await db
    .prepare(
      "SELECT id, nome, ativo, criado_em, ultimo_acesso, admin FROM funcionarios" + (todos ? "" : " WHERE ativo=1") + " ORDER BY nome COLLATE NOCASE",
    )
    .all();
  const lista = results.map((f) => ({ ...f, ativo: f.ativo, admin: !!f.admin }));
  if (todos) for (const f of lista) f.lancou = await lancouAlgo(db, f.nome);
  return lista;
}
async function login(db, env, dados) {
  const fid = Number.parseInt(dados.id, 10);
  if (!Number.isFinite(fid)) throw new Erro(400, "escolha o seu nome");
  const pin = String(dados.pin ?? "");
  const nowS = Math.floor(Date.now() / 1000);
  const falha = (await db.prepare("SELECT n, ate FROM falhas WHERE id=?").bind(fid).first()) || { n: 0, ate: 0 };
  if (falha.ate > nowS) throw new Erro(429, "muitas tentativas erradas; espere 5 minutos");
  let ok = false,
    nome = "",
    admin = false;
  if (fid === 0) {
    const alvo = String(env.CONFERENCIA_PIN || "").trim();
    ok = !!alvo && iguais(pin, alvo);
    nome = "Administrador";
    admin = true;
  } else {
    const f = await db.prepare("SELECT nome, pin_hash, sal, ativo, admin FROM funcionarios WHERE id=?").bind(fid).first();
    if (f && f.ativo) {
      ok = await confereHash(pin, f.sal, f.pin_hash);
      nome = f.nome;
      admin = !!f.admin;
    }
  }
  if (!ok) {
    const n = (falha.n || 0) + 1;
    await db
      .prepare("INSERT OR REPLACE INTO falhas VALUES (?,?,?)")
      .bind(fid, n >= 5 ? 0 : n, n >= 5 ? nowS + 300 : 0)
      .run();
    throw new Erro(401, "PIN incorreto");
  }
  const token = tokenNovo();
  const cmds = [
    db.prepare("DELETE FROM falhas WHERE id=?").bind(fid),
    db.prepare("DELETE FROM sessoes WHERE expira_em < ?").bind(agora()),
    db.prepare("INSERT INTO sessoes VALUES (?,?,?,?,?,?)").bind(token, fid, nome, admin ? 1 : 0, agora(), depoisDe(DURACAO_SESSAO_MS)),
    sqlRegistro(db, nome, null, "entrou", null),
  ];
  if (fid) cmds.push(db.prepare("UPDATE funcionarios SET ultimo_acesso=? WHERE id=?").bind(agora(), fid));
  await db.batch(cmds);
  return { token, nome, admin };
}

// ------------------------------------------------------------ estado, backup
// ?desde=<marca>: a aba já tem os turnos e só quer os que mudaram depois da marca (com 2 min de folga).
// Se algum turno foi apagado/restaurado depois disso, devolve tudo (como antes).
const MARCA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const fmtBrasilia = (ms) => new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
async function estado(db, desde) {
  let parcial = false,
    corte = null;
  if (desde && MARCA.test(desde)) {
    corte = fmtBrasilia(msDe(desde) - 2 * 60000);
    const ap = await lerMeta(db, "turnos_apagou");
    parcial = !(ap && ap.em && ap.em >= corte);
  }
  const t = parcial
    ? await db.prepare("SELECT id, doc, atualizado_em FROM turnos WHERE atualizado_em >= ?").bind(corte).all()
    : await db.prepare("SELECT id, doc, atualizado_em FROM turnos").all();
  const c = await db.prepare("SELECT chave, valor FROM config").all();
  const turnos = {},
    cfg = {};
  let marca = parcial ? desde : "";
  for (const r of t.results) {
    turnos[r.id] = JSON.parse(r.doc);
    if (r.atualizado_em && r.atualizado_em > marca) marca = r.atualizado_em;
  }
  for (const r of c.results) cfg[r.chave] = JSON.parse(r.valor);
  return {
    turnos,
    config: {
      corte: cfg.corte ?? 6,
      tol: cfg.tol ?? 0.5,
      formas: cfg.formas && cfg.formas.length ? cfg.formas : FORMAS_PADRAO,
      maquininhas: cfg.maquininhas && cfg.maquininhas.length ? cfg.maquininhas : MAQS_PADRAO,
      repasses: cfg.repasses || [],
      resultado: cfg.resultado || null,
    },
    roboStone: await lerMeta(db, "stone_robo").catch(() => null),
    versao: await versaoAtual(db),
    parcial,
    marca: marca || null,
  };
}
const sqlTurnosApagou = (db) => sqlMeta(db, "turnos_apagou", { em: agora() });
async function restaurar(db, dados, usuario) {
  const cmds = [db.prepare("DELETE FROM turnos"), sqlTurnosApagou(db)];
  for (const [tid, doc] of Object.entries(dados.turnos || {}))
    if (ID_TURNO.test(tid)) cmds.push(db.prepare("INSERT INTO turnos VALUES (?,?,?)").bind(tid, JSON.stringify(doc), agora()));
  for (const [k, v] of Object.entries(dados.config || {})) {
    try {
      if (k === "corte" || k === "tol") cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(v)));
      else if (k === "formas") cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(validarFormas(v))));
      else if (k === "maquininhas") cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(validarMaqs(v))));
      else if (k === "repasses") cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(validarRepasses(v))));
      else if (k === "resultado" && v) cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(validarResultado(v))));
    } catch (e) {
      if (!(e instanceof Erro)) throw e;
    }
  }
  cmds.push(sqlRegistro(db, usuario, null, "restaurar", { turnos: Object.keys(dados.turnos || {}).length }));
  return gravar(db, cmds);
}

// ------------------------------------------------------------ robô do Linx (entrada sem PIN, protegida pelo segredo ROBO_TOKEN)
// O robô (GitHub) lê no Linx o fechamento do turno (Movimentação do Turno) e as sangrias e manda para cá.
// Regra: o robô só PREENCHE campos vazios; o que a equipe já digitou nunca é trocado. Tudo fica também em entradas.linx.
function exigirRobo(env, req) {
  const alvo = String(env.ROBO_TOKEN || "").trim();
  const veio = String(req.headers.get("x-robo-token") || "").trim();
  if (!alvo || alvo.length < 20 || !iguais(veio, alvo)) throw new Erro(401, "token do robô inválido");
}
// pedidos do Zé lidos pelo robô no portal: ficam numa fila até alguém abrir o site e clicar em Importar
// (a leitura usa a mesma conferência do favorito "Enviar ao caixa")
async function roboZe(db, env, req, dados) {
  exigirRobo(env, req);
  const dia = String(dados.dia || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
  const texto = String(dados.texto || "");
  if (texto.length < 20 || texto.length > 3000000) throw new Erro(400, "texto dos pedidos inválido");
  const limiteFila = agora().slice(0, 10);
  const r = await gravar(db, [
    // limpeza: o que já foi importado ou descartado há mais de 30 dias não é mais usado (o registro fica no histórico)
    db.prepare("DELETE FROM robo_fila WHERE aplicado IN (1,2) AND dia < date(?, '-30 days')").bind(limiteFila),
    db.prepare("UPDATE robo_fila SET aplicado=2 WHERE tipo='ze' AND dia=? AND aplicado=0").bind(dia),
    db.prepare("INSERT INTO robo_fila (tipo, dia, texto, recebido_em, aplicado) VALUES ('ze',?,?,?,0)").bind(dia, texto, agora()),
    sqlRegistro(db, "Robô do Zé", "t-" + dia, "robô do Zé", { pedidos: Number(dados.pedidos) || null }),
  ]);
  return { ...r, dia };
}
async function roboLinx(db, env, req, dados) {
  exigirRobo(env, req);
  const dia = String(dados.dia || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
  const tid = "t-" + dia;
  const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : r2(v));
  const mov = dados.movimento && typeof dados.movimento === "object" ? dados.movimento : {};
  const formasIn = mov.formas && typeof mov.formas === "object" ? mov.formas : {};
  const formas = {};
  for (const k of ["din", "deb", "cre", "pix", "vale", "pixconta", "fiado"]) if (num(formasIn[k]) != null) formas[k] = num(formasIn[k]);
  const limpaLista = (l) =>
    (Array.isArray(l) ? l : []).slice(0, 200).map((x) => ({
      quando: String(x.quando || "").slice(0, 25),
      operador: String(x.operador || "").slice(0, 60),
      doc: String(x.doc || "").slice(0, 30),
      maquina: String(x.maquina || "").slice(0, 40),
      valor: num(x.valor),
      obs: String(x.obs || "").slice(0, 300), // "Observações" da sangria no Linx (robô v43)
    }));
  const linx = {
    lidoEm: agora(),
    recebido: num(mov.recebido),
    suprimento: num(mov.suprimento),
    sangria: num(mov.sangria) != null ? Math.abs(num(mov.sangria)) : null,
    formas,
    ze: num(mov.ze),
    pixCalculado: !!mov.pixCalculado,
    outras: mov.outras && typeof mov.outras === "object" ? Object.fromEntries(Object.entries(mov.outras).slice(0, 20).map(([k, v]) => [String(k).slice(0, 30), num(v)])) : {},
    operadores: (Array.isArray(mov.operadores) ? mov.operadores : []).slice(0, 10).map((o) => ({ operador: String(o.operador || "").slice(0, 60), entrada: String(o.entrada || "").slice(0, 25), saida: String(o.saida || "").slice(0, 25) })),
    sangrias: limpaLista(dados.sangrias),
    suprimentos: limpaLista(dados.suprimentos),
    alteracoes: (Array.isArray(dados.alteracoes) ? dados.alteracoes : []).slice(0, 50).map((a) => String(a).slice(0, 200)),
    // tudo que o relatório do Linx trouxe (coluna → valor), para o site e para nós enxergarmos o que mais dá para aproveitar
    colunas: Array.isArray(mov.colunas) ? mov.colunas.slice(0, 80).map((c) => ({ nome: String(c.nome || "").slice(0, 40), valor: String(c.valor == null ? "" : c.valor).slice(0, 40) })) : [],
    descontos: num(mov.descontos) != null ? Math.abs(num(mov.descontos)) : null,
    zeQtd: mov.zeQtd == null || !Number.isFinite(Number(mov.zeQtd)) ? null : Math.round(Number(mov.zeQtd)),
    // (cortar o texto do JSON no meio quebrava a leitura e o robô levava erro 500: se for grande demais, não guarda)
    extras: dados.extras && typeof dados.extras === "object" && JSON.stringify(dados.extras).length <= 20000 ? dados.extras : null,
    // v2026.12.10f (robô v44): cada venda do turno no Linx (Relatório Vendas Dinâmico), para o site cruzar com os pedidos do Zé
    vendas: Array.isArray(dados.vendas)
      ? dados.vendas.slice(0, 600).map((x) => ({
          dt: String(x.dt || "").slice(0, 19),
          o: String(x.o || "").slice(0, 20),
          v: num(x.v),
          n: Math.max(0, Math.round(Number(x.n) || 0)),
          it: (Array.isArray(x.it) ? x.it : []).slice(0, 12).map((i) => [String((i && i[0]) || "").slice(0, 40), num(i && i[1])]),
        })).filter((x) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x.dt) && x.v != null)
      : null,
    // v2026.12.14e: relatório "Vendas por Formas de Pagamento" (cada venda: nota, forma, valor, cliente, dia do turno)
    pagamentos: dados.pagamentos && Array.isArray(dados.pagamentos.vendas)
      ? {
          filtro: String(dados.pagamentos.filtro || "").slice(0, 120),
          vendas: dados.pagamentos.vendas.slice(0, 1500).map((x) => ({
            d: String(x.d || "").slice(0, 12),
            f: String(x.f || "").slice(0, 20),
            v: num(x.v),
            em: String(x.em || "").slice(0, 10),
            ve: String(x.ve || "").slice(0, 10),
            cl: String(x.cl || "").slice(0, 50),
            cpf: String(x.cpf || "").slice(0, 20),
          })).filter((x) => x.v != null && (!x.ve || x.ve === dia)),
        }
      : null,
  };
  const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
  const doc = linha ? JSON.parse(linha.doc) : { data: dia, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
  const e = (doc.entradas = doc.entradas || {});
  const bal = (e.balcao = e.balcao || {});
  const vendas = (bal.vendas = bal.vendas || {});
  const g = (e.gaveta = e.gaveta || {});
  const preenchidos = [];
  if (doc.status !== "fechado") {
    // "meu" = campo vazio OU campo cujo valor é exatamente o que o robô gravou na leitura anterior (ninguém mexeu).
    // Assim, apertar o botão de novo atualiza o que veio do Linx, mas nunca troca o que a equipe digitou.
    const ant = e.linx || {};
    const meu = (atual, antes) => atual == null || (antes != null && Number(atual) === Number(antes));
    for (const [k, v] of Object.entries(formas)) if (meu(vendas[k], (ant.formas || {})[k])) { if (vendas[k] !== v) preenchidos.push(k); vendas[k] = v; }
    if (linx.ze != null && meu(bal.ze, ant.ze)) { if (bal.ze !== linx.ze) preenchidos.push("ze"); bal.ze = linx.ze; }
    if (linx.suprimento != null && meu(g.saldoInicial, ant.suprimento)) { if (g.saldoInicial !== linx.suprimento) preenchidos.push("saldoInicial"); g.saldoInicial = linx.suprimento; }
    if (linx.sangria != null && meu(g.sangria, ant.sangria)) { if (g.sangria !== linx.sangria) preenchidos.push("sangria"); g.sangria = linx.sangria; }
    if (linx.descontos != null && meu(bal.descontos, ant.descontos)) { if (bal.descontos !== linx.descontos) preenchidos.push("descontos"); bal.descontos = linx.descontos; }
    if (linx.zeQtd != null && meu(bal.zeQtd, ant.zeQtd)) { if (bal.zeQtd !== linx.zeQtd) preenchidos.push("zeQtd"); bal.zeQtd = linx.zeQtd; }
  }
  linx.preenchidos = preenchidos;
  e.linx = linx;
  const cmds = [
    linha
      ? db.prepare("UPDATE turnos SET doc=?, atualizado_em=? WHERE id=?").bind(JSON.stringify(doc), agora(), tid)
      : db.prepare("INSERT INTO turnos VALUES (?,?,?)").bind(tid, JSON.stringify(doc), agora()),
    sqlRegistro(db, "Robô do Linx", tid, "robô do Linx", { preenchidos, recebido: linx.recebido, sangrias: linx.sangrias.length }),
  ];
  const r = await gravar(db, cmds);
  return { ...r, turno: tid, preenchidos, fechado: doc.status === "fechado" };
}

// ------------------------------------------------------------ botão "Puxar do Linx"
// A equipe aperta o botão ao fechar o caixa no Linx; o site pede ao GitHub para rodar o robô (workflow caixa.yml).
// Variáveis do Cloudflare: GITHUB_TOKEN_DISPARO (token com permissão Actions: Read and write só neste repositório),
// GITHUB_REPO ("dono/repositório") e, se precisar, GITHUB_REF (padrão "main").
// O robô avisa o andamento em /api/robo/status; a tela consulta /api/robo/estado.
const msDe = (s) => Date.parse(String(s) + "-03:00"); // horário de Brasília (sem horário de verão desde 2019)
async function lerDisparo(db) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave='robo_disparo'").first();
  try {
    return r ? JSON.parse(r.valor) : null;
  } catch {
    return null;
  }
}
const sqlSalvarDisparo = (db, d) => db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('robo_disparo', ?)").bind(JSON.stringify(d));
const LIMITE_MIN = 20; // depois disso o pedido é considerado perdido e dá para pedir de novo

async function roboDisparar(db, env, usuario, dados) {
  const token = String(env.GITHUB_TOKEN_DISPARO || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Erro(500, "o botão ainda não foi ligado ao GitHub: faltam as variáveis GITHUB_TOKEN_DISPARO e GITHUB_REPO no Cloudflare");
  const dia = String(dados.dia || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
  const hoje = agora().slice(0, 10);
  const dif = (msDe(hoje + "T12:00:00") - msDe(dia + "T12:00:00")) / 86400000;
  if (!(dif >= 0 && dif <= 30)) throw new Erro(400, "só dá para puxar o Linx de hoje ou dos últimos 30 dias");

  const atual = await lerDisparo(db);
  if (atual && !atual.fim && (Date.now() - msDe(atual.em)) / 60000 < LIMITE_MIN)
    return { ok: true, jaRodando: true, disparo: atual }; // já tem um robô a caminho: a tela só acompanha

  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/caixa.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "conferencia-sertao-beer",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: String(env.GITHUB_REF || "main").trim(), inputs: { dia } }),
  });
  if (r.status !== 204) {
    const t = (await r.text().catch(() => "")).slice(0, 200);
    if (r.status === 401) throw new Erro(502, "o GitHub recusou o token do botão (venceu ou foi apagado). Avise o administrador.");
    if (r.status === 403) throw new Erro(502, "o token do botão não tem permissão de Actions neste repositório. Avise o administrador.");
    if (r.status === 404) throw new Erro(502, "não achei o repositório ou o arquivo caixa.yml no GitHub. Avise o administrador.");
    throw new Erro(502, `o GitHub não aceitou o pedido (${r.status}): ${t}`);
  }
  const d = { dia, em: agora(), por: usuario, linx: null, ze: null, fim: null };
  await db.batch([sqlSalvarDisparo(db, d), sqlRegistro(db, usuario, "t-" + dia, "puxar do Linx", { dia })]);
  return { ok: true, jaRodando: false, disparo: d };
}

// o robô conta como foi cada etapa ("linx" e "ze"); quando as duas terminam, o pedido fecha
async function roboStatus(db, env, req, dados) {
  exigirRobo(env, req);
  const dia = String(dados.dia || "");
  const etapa = String(dados.etapa || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
  if (!["linx", "ze"].includes(etapa)) throw new Erro(400, "etapa inválida");
  let d = await lerDisparo(db);
  if (!d || d.dia !== dia || d.fim) d = { dia, em: agora(), por: "automático", linx: null, ze: null, fim: null }; // rodada agendada
  d[etapa] = { ok: !!dados.ok, msg: String(dados.mensagem || "").slice(0, 300), em: agora() };
  if (d.linx && d.ze) d.fim = agora();
  await db.batch([sqlSalvarDisparo(db, d)]);
  return { ok: true };
}

// ------------------------------------------------------------ vendas das maquininhas Stone (vêm da extensão do navegador)
// A extensão "Sertão Beer - Vendas da Stone" abre a tela Vendas do portal da Stone (navegador já logado da loja),
// lê cada venda (data/hora, número de série da maquininha, situação, valor) e manda para cá (mesmo ROBO_TOKEN).
// Aqui as vendas aprovadas são somadas por turno (corte da madrugada) e por maquininha (série → nome do campo).
// Regra igual à do Linx: só PREENCHE campo vazio, ou campo com o mesmo valor que o robô gravou antes (ninguém mexeu).
const normNome = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
const soSerie = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
async function lerMeta(db, chave) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(chave).first();
  try {
    return r ? JSON.parse(r.valor) : null;
  } catch {
    return null;
  }
}
const sqlMeta = (db, chave, v) => db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(chave, JSON.stringify(v));
// o pedido do botão "Puxar da Stone" foi atendido (com vendas ou com erro)
async function sqlAtender(db) {
  const p = await lerMeta(db, "stone_pedido");
  return p && !p.atendidoEm ? [sqlMeta(db, "stone_pedido", { ...p, atendidoEm: agora() })] : [];
}
// "2026-12-07T23:46" → turno do dia (com o corte da madrugada): antes do corte conta para a noite anterior
function turnoDaVenda(dt, corte) {
  const ms = msDe(dt.length === 16 ? dt + ":00" : dt);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - 3 * 3600000 - corte * 3600000).toISOString().slice(0, 10);
}
async function roboStone(db, env, req, dados) {
  exigirRobo(env, req);
  // andamento da leitura (a tela do botão mostra), sem mexer em turno nenhum
  if (dados && dados.andamento) {
    await db.batch([sqlMeta(db, "stone_andamento", { em: agora(), texto: String(dados.andamento).slice(0, 200) })]);
    return { ok: true };
  }
  if (dados && dados.erro) {
    const ant = (await lerMeta(db, "stone_robo")) || {};
    await db.batch([sqlMeta(db, "stone_robo", { ...ant, erro: String(dados.erro).slice(0, 300), erroEm: agora() }), ...(await sqlAtender(db))]);
    return { ok: true };
  }
  const corteRow = await db.prepare("SELECT valor FROM config WHERE chave='corte'").first();
  const corte = corteRow ? Number(JSON.parse(corteRow.valor)) || 0 : 6;
  const maqRow = await db.prepare("SELECT valor FROM config WHERE chave='maquininhas'").first();
  const lista = maqRow ? JSON.parse(maqRow.valor) : MAQS_PADRAO;
  const porNome = new Map(lista.map((m) => [normNome(m.nome), m.id]));
  // mapa vindo da extensão: série → nome do campo no site ("Maquininha 1")
  const mapa = (Array.isArray(dados.mapa) ? dados.mapa : []).slice(0, 30).map((x) => ({ serie: soSerie(x.serie), nome: String(x.nome || "").slice(0, 40) })).filter((x) => x.serie.length >= 4);
  const naoAchei = [...new Set(mapa.filter((x) => !porNome.has(normNome(x.nome))).map((x) => x.nome))];
  const idDaSerie = (s) => {
    const S2 = soSerie(s);
    if (!S2) return null;
    const m = mapa.find((x) => S2 === x.serie || S2.endsWith(x.serie) || x.serie.endsWith(S2));
    return m ? porNome.get(normNome(m.nome)) || null : null;
  };
  const vendas = (Array.isArray(dados.vendas) ? dados.vendas : []).slice(0, 5000);
  const completoDesde = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(dados.completoDesde || "")) ? String(dados.completoDesde) : null;
  const hoje = agora().slice(0, 10);
  const limite = new Date(msDe(hoje + "T12:00:00") - 3 * 86400000).toISOString().slice(0, 10); // só mexe nos últimos 3 dias
  const grupos = {}; // dia → { tot: {id: R$}, n: {id: qtd} }
  const semMapa = {};
  for (const v of vendas) {
    const dt = String((v && v.dt) || "");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(dt)) continue;
    if (!/aprovad/i.test(String(v.situacao || ""))) continue;
    const valor = Number(v.v);
    if (!Number.isFinite(valor) || valor <= 0) continue;
    const dia = turnoDaVenda(dt.slice(0, 16), corte);
    if (!dia || dia < limite) continue;
    const id = idDaSerie(v.serie);
    if (!id) {
      const s = soSerie(v.serie) || "sem série";
      semMapa[s] = r2((semMapa[s] || 0) + valor);
      continue;
    }
    const gr = (grupos[dia] = grupos[dia] || { tot: {}, n: {} });
    gr.tot[id] = r2((gr.tot[id] || 0) + valor);
    gr.n[id] = (gr.n[id] || 0) + 1;
  }
  const pad = (n) => String(n).padStart(2, "0");
  // turno só é mexido se a leitura pegou ele inteiro (desde o corte do começo dele)
  const dias = Object.keys(grupos).filter((d) => !completoDesde || d + "T" + pad(corte) + ":00" >= completoDesde).sort();
  const cmds = [];
  const resumo = [];
  for (const dia of dias) {
    const tid = "t-" + dia;
    const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
    const doc = linha ? JSON.parse(linha.doc) : { data: dia, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
    const e = (doc.entradas = doc.entradas || {});
    if (doc.status === "fechado") {
      // turno fechado: os campos não mudam, mas guarda o que a Stone deu, para conferir com o que foi digitado
      resumo.push({ turno: tid, fechado: true, preenchidos: [] });
      if (e.stoneRobo && JSON.stringify(e.stoneRobo.tot) === JSON.stringify(grupos[dia].tot)) continue;
      e.stoneRobo = { lidoEm: agora(), tot: grupos[dia].tot, n: grupos[dia].n, gravou: (e.stoneRobo && e.stoneRobo.gravou) || {}, vendas: Object.values(grupos[dia].n).reduce((a, b) => a + b, 0), depoisDeFechado: true };
      cmds.push(db.prepare("UPDATE turnos SET doc=?, atualizado_em=? WHERE id=?").bind(JSON.stringify(doc), agora(), tid));
      continue;
    }
    const bal = (e.balcao = e.balcao || {});
    const mq = (bal.maqs = bal.maqs || {});
    const ant = (e.stoneRobo && e.stoneRobo.gravou) || {};
    const novo = grupos[dia];
    const gravou = {};
    const preenchidos = [];
    const meu = (atual, antes) => atual == null || (antes != null && Number(atual) === Number(antes));
    for (const id of new Set([...Object.keys(novo.tot), ...Object.keys(ant)])) {
      const v = novo.tot[id] ?? null;
      if (meu(mq[id], ant[id])) {
        if (mq[id] !== v) preenchidos.push(id);
        if (v == null) delete mq[id];
        else {
          mq[id] = v;
          gravou[id] = v;
        }
      }
    }
    const igual = linha && e.stoneRobo && JSON.stringify(e.stoneRobo.tot) === JSON.stringify(novo.tot) && JSON.stringify(e.stoneRobo.gravou) === JSON.stringify(gravou) && !preenchidos.length;
    resumo.push({ turno: tid, fechado: false, preenchidos });
    if (igual) continue; // nada mudou desde a última leitura: não mexe no turno (nem faz as telas recarregarem)
    e.stoneRobo = { lidoEm: agora(), tot: novo.tot, n: novo.n, gravou, vendas: Object.values(novo.n).reduce((a, b) => a + b, 0) };
    cmds.push(
      linha
        ? db.prepare("UPDATE turnos SET doc=?, atualizado_em=? WHERE id=?").bind(JSON.stringify(doc), agora(), tid)
        : db.prepare("INSERT INTO turnos VALUES (?,?,?)").bind(tid, JSON.stringify(doc), agora()),
    );
    if (preenchidos.length) cmds.push(sqlRegistro(db, "Robô da Stone", tid, "robô da Stone", { preenchidos, tot: novo.tot }));
  }
  const st = { ok: true, em: agora(), vendas: vendas.length, turnos: dias, semMapa, naoAchei, erro: null, erroEm: null };
  const at = await sqlAtender(db);
  const soMeta = !cmds.length;
  cmds.push(sqlMeta(db, "stone_robo", st), ...at);
  if (soMeta) {
    await db.batch(cmds);
    return { ok: true, turnos: resumo, semMapa, naoAchei };
  }
  const r = await gravar(db, cmds);
  return { ...r, turnos: resumo, semMapa, naoAchei };
}

// ------------------------------------------------------------ produtos do iFood (vêm da extensão do navegador)
// A extensão "Sertão Beer - Ler produtos do iFood" lê o Catálogo no navegador já logado da loja e manda para cá
// (protegido pelo mesmo ROBO_TOKEN). O robô dos produtos (GitHub) busca daqui e compara com o Zé.
// modo "ativos" = só os produtos Em venda (leitura rápida, várias vezes ao dia)
// modo "todos"  = o catálogo inteiro (leitura longa, 1 vez por dia) – serve para saber o EAN de quem está desligado
const IFOOD_PEDACO = 1000; // itens por linha do banco (o D1 limita o tamanho de cada valor)
async function roboIfoodReceber(db, env, req, dados) {
  exigirRobo(env, req);
  if (dados.erro) {
    // a extensão não conseguiu ler (ex.: o iFood saiu da conta no computador da loja): o robô avisa no WhatsApp
    const e = { quando: agora(), texto: String(dados.erro).slice(0, 300) };
    await db.batch([db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('ifood_erro', ?)").bind(JSON.stringify(e))]);
    return { ok: true, erro: e };
  }
  const modo = dados.modo === "todos" ? "todos" : dados.modo === "ativos" ? "ativos" : "";
  if (!modo) throw new Erro(400, "modo inválido");
  const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 20000).map((x) => [
    String(x.id || "").slice(0, 60),
    String(x.nome || "").slice(0, 160),
    String(x.ean || "").slice(0, 20),
    x.ativo === true ? 1 : x.ativo === false ? 0 : null,
    String(x.preco || "").slice(0, 12),
  ]);
  if (!itens.length) throw new Erro(400, "lista vazia (o Catálogo do iFood não carregou?)");
  const pedacos = [];
  for (let i = 0; i < itens.length; i += IFOOD_PEDACO) pedacos.push(itens.slice(i, i + IFOOD_PEDACO));
  const info = { modo, quando: String(dados.quando || "").slice(0, 30) || new Date().toISOString(), recebido: agora(), total: itens.length, ativos: itens.filter((x) => x[3] === 1).length, pedacos: pedacos.length, completo: dados.completo !== false };
  const cmds = [db.prepare("DELETE FROM meta WHERE chave LIKE ?").bind(`ifood_${modo}_%`)];
  pedacos.forEach((p, i) => cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}_${i}`, JSON.stringify(p))));
  cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}`, JSON.stringify(info)));
  cmds.push(db.prepare("DELETE FROM meta WHERE chave='ifood_erro'"));
  await db.batch(cmds);
  return { ok: true, ...info };
}
async function lerIfood(db, modo) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(`ifood_${modo}`).first();
  if (!r) return null;
  const info = JSON.parse(r.valor);
  const itens = [];
  for (let i = 0; i < info.pedacos; i++) {
    const p = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(`ifood_${modo}_${i}`).first();
    if (p) for (const x of JSON.parse(p.valor)) itens.push({ id: x[0], nome: x[1], ean: x[2], ativo: x[3] === 1 ? true : x[3] === 0 ? false : null, preco: x[4] });
  }
  return { ...info, itens };
}
async function roboIfoodEntregar(db, env, req) {
  exigirRobo(env, req);
  const e = await db.prepare("SELECT valor FROM meta WHERE chave='ifood_erro'").first();
  return { agora: agora(), ativos: await lerIfood(db, "ativos"), todos: await lerIfood(db, "todos"), erro: e ? JSON.parse(e.valor) : null };
}

// ------------------------------------------------------------ status dos produtos Zé × iFood
// O robô dos produtos (GitHub, de hora em hora) manda a planilha pronta (.xlsx, comparação lado a lado);
// o botão "Status dos produtos" do menu baixa a última. Qualquer pessoa logada pode baixar.
async function roboProdutosReceber(db, env, req, dados) {
  exigirRobo(env, req);
  const b64 = String(dados.base64 || "");
  if (b64.length < 100 || b64.length > 1500000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) throw new Erro(400, "planilha inválida");
  const info = {
    quando: String(dados.quando || "").slice(0, 30) || new Date().toISOString(),
    quandoIfood: String(dados.quandoIfood || "").slice(0, 30) || null,
    recebido: agora(),
    diferencas: Number(dados.diferencas) || 0,
    ligadoZe: Number(dados.ligadoZe) || 0,
    ligadoIfood: Number(dados.ligadoIfood) || 0,
  };
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('produtos_info', ?)").bind(JSON.stringify(info)),
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('produtos_planilha', ?)").bind(b64),
  ]);
  return { ok: true, ...info };
}
async function produtosPlanilha(db) {
  const i = await db.prepare("SELECT valor FROM meta WHERE chave='produtos_info'").first();
  if (!i) return { info: null };
  const p = await db.prepare("SELECT valor FROM meta WHERE chave='produtos_planilha'").first();
  return { info: JSON.parse(i.valor), base64: p ? p.valor : null };
}

// ------------------------------------------------------------ botão "Lançar notas (robô)"
// Dispara o workflow fotos.yml (modo=auto, gravar=sim) no mesmo repositório do robô do caixa.
// O fotos.yml avisa o resultado só pelo WhatsApp (não chama o site de volta), então o site
// acompanha consultando as execuções do GitHub Actions até achar a rodada que acabou de pedir.
const sqlSalvarNotas = (db, d) => db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('notas_disparo', ?)").bind(JSON.stringify(d));
async function lerNotasDisparo(db) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave='notas_disparo'").first();
  try {
    return r ? JSON.parse(r.valor) : null;
  } catch {
    return null;
  }
}
async function notasDisparar(db, env, sessao) {
  exigirAdmin(sessao);
  return dispararNotasGithub(db, env, sessao.nome, "lançar notas (robô)");
}
async function dispararNotasGithub(db, env, por, acao, forcar = false) {
  const token = String(env.GITHUB_TOKEN_DISPARO || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Erro(500, "o botão ainda não foi ligado ao GitHub: faltam as variáveis GITHUB_TOKEN_DISPARO e GITHUB_REPO no Cloudflare");
  const atual = await lerNotasDisparo(db);
  if (!forcar && atual && !atual.fim && (Date.now() - msDe(atual.em)) / 60000 < LIMITE_MIN)
    return { ok: true, jaRodando: true, disparo: atual }; // já tem um robô a caminho: a tela só acompanha
  const pedidoEm = agora();
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/fotos.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "conferencia-sertao-beer",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: String(env.GITHUB_REF || "main").trim(), inputs: { modo: "auto", gravar: "sim" } }),
  });
  if (r.status !== 204) {
    const t = (await r.text().catch(() => "")).slice(0, 200);
    if (r.status === 401) throw new Erro(502, "o GitHub recusou o token do botão (venceu ou foi apagado). Avise o administrador.");
    if (r.status === 403) throw new Erro(502, "o token do botão não tem permissão de Actions neste repositório. Avise o administrador.");
    if (r.status === 404) throw new Erro(502, "não achei o repositório ou o arquivo fotos.yml no GitHub. Avise o administrador.");
    throw new Erro(502, `o GitHub não aceitou o pedido (${r.status}): ${t}`);
  }
  const d = { em: pedidoEm, por, status: "queued", concluido: null, fim: null };
  await db.batch([sqlSalvarNotas(db, d), sqlRegistro(db, por, null, acao, null)]);
  return { ok: true, jaRodando: false, disparo: d };
}
async function notasEstado(db, env) {
  let d = await lerNotasDisparo(db);
  if (!d || d.fim) return { disparo: d };
  const token = String(env.GITHUB_TOKEN_DISPARO || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim();
  if (!token || !repo) return { disparo: d };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/fotos.yml/runs?event=workflow_dispatch&per_page=5`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "conferencia-sertao-beer" },
    });
    if (r.ok) {
      const j = await r.json();
      const corrida = (j.workflow_runs || []).find((x) => Date.parse(x.created_at) >= msDe(d.em) - 60000);
      if (corrida) {
        d.status = corrida.status; // queued | in_progress | completed
        d.concluido = corrida.conclusion; // só quando status=completed: success | failure | ...
        d.runUrl = corrida.html_url;
        if (corrida.status === "completed") d.fim = agora();
        await db.batch([sqlSalvarNotas(db, d)]);
        // chegou foto de nota pelo site enquanto o robô já rodava: aciona de novo para ela não esperar o horário
        if (d.fim && (await lerMeta(db, "notas_redisparar"))) {
          await db.batch([db.prepare("DELETE FROM meta WHERE chave='notas_redisparar'")]);
          const nova = await db.prepare("SELECT 1 AS x FROM notas_fotos WHERE status='nova' LIMIT 1").first();
          if (nova) {
            try {
              const r2d = await dispararNotasGithub(db, env, "site (nota enviada durante a rodada)", "lançar nota (foto pelo site)");
              return { disparo: r2d.disparo };
            } catch (_) {}
          }
        }
      }
    }
  } catch (_) {}
  return { disparo: d };
}

// ------------------------------------------------------------ "Lançar nota fiscal": foto da nota tirada pelo site
// Qualquer pessoa da equipe tira a foto da DANFE no celular; a foto fica aqui (tabela notas_fotos) e o robô
// de notas (fotos.yml) é acionado na hora. O robô busca as fotos em /api/robo/notas-fotos, lê o código de
// barras, lança no Linx e devolve o andamento de cada uma (lida, lançada, esperando o XML, ilegível...).
function chaveValida(c) {
  if (!/^\d{44}$/.test(c)) return false;
  const pesos = [2, 3, 4, 5, 6, 7, 8, 9];
  let soma = 0;
  for (let i = 0; i < 43; i++) soma += Number(c[42 - i]) * pesos[i % 8];
  const resto = soma % 11;
  return (resto < 2 ? 0 : 11 - resto) === Number(c[43]);
}
const STATUS_NOTA = ["nova", "lida", "ilegivel", "esperando", "lancada", "ensaio", "erro", "descartada", "manual"];
async function notaFotoEnviar(db, env, sessao, dados) {
  const img = String(dados.dados || "");
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length < 2000 || img.length > 1600000)
    throw new Erro(400, "foto inválida: tire a foto de novo");
  let chave = String(dados.chave || "").replace(/\D/g, "");
  if (chave && !chaveValida(chave)) throw new Erro(400, "a chave de acesso digitada não confere (são 44 números): confira ou deixe em branco");
  if (chave) {
    const ja = await db.prepare("SELECT id, status FROM notas_fotos WHERE chave=? AND status NOT IN ('erro','ilegivel','descartada') LIMIT 1").bind(chave).first();
    if (ja) throw new Erro(400, ja.status === "lancada" ? "essa nota já foi lançada pelo robô" : "essa nota já foi enviada e está com o robô");
  }
  const em = agora();
  await db.batch([
    db.prepare("INSERT INTO notas_fotos (criado_em, por, dados, chave, status, detalhe, atualizado_em) VALUES (?,?,?,?,?,?,?)").bind(em, sessao.nome, img, chave || null, "nova", null, em),
    sqlRegistro(db, sessao.nome, null, "foto de nota fiscal", chave ? { chave } : null),
  ]);
  const novo = await db.prepare("SELECT id FROM notas_fotos WHERE criado_em=? AND por=? ORDER BY id DESC LIMIT 1").bind(em, sessao.nome).first();
  // aciona o robô agora; se já houver uma rodada a caminho, ela ou a próxima pegam esta foto
  let disparo = null,
    aviso = "";
  try {
    const r = await dispararNotasGithub(db, env, sessao.nome, "lançar nota (foto pelo site)");
    disparo = r.disparo;
    if (r.jaRodando) await db.batch([sqlMeta(db, "notas_redisparar", { em })]);
  } catch (e) {
    aviso = "A foto ficou guardada, mas não consegui acionar o robô agora (" + (e.message || e) + "). Ele pega a foto no próximo horário automático.";
  }
  return { ok: true, id: novo ? novo.id : null, disparo, aviso };
}
async function notasFotosLista(db) {
  const r = await db
    .prepare("SELECT id, criado_em AS criadoEm, por, chave, status, detalhe, atualizado_em AS atualizadoEm FROM notas_fotos WHERE status<>'descartada' ORDER BY id DESC LIMIT 15")
    .all();
  return { itens: r.results || [], disparo: await lerNotasDisparo(db), grupo: await lerMeta(db, "notas_grupo"), agora: agora() };
}
async function roboNotasFotos(db, env, req) {
  exigirRobo(env, req);
  const limite = new Date(Date.now() - 15 * 86400000).toISOString();
  const r = await db
    .prepare("SELECT id, criado_em AS criadoEm, por, chave, status, CASE WHEN chave IS NULL AND status='nova' THEN dados ELSE NULL END AS dados FROM notas_fotos WHERE status IN ('nova','lida','esperando','ensaio','ilegivel') AND criado_em >= ? ORDER BY id LIMIT 40")
    .bind(limite)
    .all();
  // notas que a equipe marcou como "já lançada" / tirou da lista / de consumidor: o robô não tenta mais
  const m = await db
    .prepare("SELECT DISTINCT chave FROM notas_fotos WHERE chave IS NOT NULL AND (status IN ('descartada','manual') OR (status='lancada' AND detalhe LIKE 'Marcada%')) AND criado_em >= ?")
    .bind(new Date(Date.now() - 90 * 86400000).toISOString())
    .all();
  return { itens: r.results || [], marcadas: (m.results || []).map((x) => x.chave) };
}
async function roboNotasResultado(db, env, req, dados) {
  exigirRobo(env, req);
  const itens = Array.isArray(dados.itens) ? dados.itens.slice(0, 60) : [];
  const cmds = [];
  // saúde da leitura do grupo do WhatsApp (o site avisa a equipe quando o robô parou de receber o grupo)
  if (dados.grupo && typeof dados.grupo === "object")
    cmds.push(sqlMeta(db, "notas_grupo", { ultima: String(dados.grupo.ultima || "").slice(0, 30) || null, avisos: (Array.isArray(dados.grupo.avisos) ? dados.grupo.avisos : []).slice(0, 5).map((a) => String(a).slice(0, 400)), em: agora() }));
  for (const x of itens) {
    let id = Number(x.id) || 0;
    const st = String(x.status || "");
    if (!STATUS_NOTA.includes(st)) continue;
    const ch = String(x.chave || "").replace(/\D/g, "");
    if (!id) {
      // nota que chegou pela foto no GRUPO: aparece na mesma lista do site (uma linha por chave)
      if (!ch || !chaveValida(ch)) continue;
      const ja = await db.prepare("SELECT id FROM notas_fotos WHERE chave=? ORDER BY id DESC LIMIT 1").bind(ch).first();
      if (!ja) {
        cmds.push(
          db
            .prepare("INSERT INTO notas_fotos (criado_em, por, dados, chave, status, detalhe, atualizado_em) VALUES (?,?,NULL,?,?,?,?)")
            .bind(String(x.quando || "").slice(0, 19) || agora(), (String(x.quem || "grupo").slice(0, 50) + " (grupo)").trim(), ch, st, String(x.detalhe || "").slice(0, 400) || null, agora()),
        );
        continue;
      }
      id = ja.id;
    }
    cmds.push(
      db
        .prepare("UPDATE notas_fotos SET status=?, detalhe=?, chave=COALESCE(?, chave), atualizado_em=? WHERE id=? AND status NOT IN ('lancada','descartada')")
        .bind(st, String(x.detalhe || "").slice(0, 400) || null, ch && chaveValida(ch) ? ch : null, agora(), id),
    );
  }
  if (cmds.length) await db.batch(cmds);
  // fim da rodada: se chegou foto nova enquanto o robô trabalhava, chama a próxima rodada na hora
  // (o GitHub enfileira: ela começa assim que esta terminar)
  let redisparou = false;
  if (dados.fim && (await lerMeta(db, "notas_redisparar"))) {
    await db.batch([db.prepare("DELETE FROM meta WHERE chave='notas_redisparar'")]);
    if (await db.prepare("SELECT 1 AS x FROM notas_fotos WHERE status='nova' LIMIT 1").first()) {
      try {
        await dispararNotasGithub(db, env, "robô (fotos que chegaram durante a rodada)", "lançar nota (foto pelo site)", true);
        redisparou = true;
      } catch (_) {}
    }
  }
  return { ok: true, atualizadas: cmds.length, redisparou };
}

// ------------------------------------------------------------ bebidas gelando (reativar 8 h depois da nota)
// Quando chega nota fiscal, cada item fica "gelando" até (hora da foto da nota + 8 h). Na hora, o robô dos produtos
// (GitHub, de hora em hora) liga no Zé o que estiver DESLIGADO e pede à extensão do iFood (notebook) para ligar lá.
// O que já estava ligado não é mexido. A equipe pode apertar "Não ligar" (chegou quebrado/errado).
// Modo: meta gelar_modo = "teste" (só avisa o que ligaria) ou "ligar" (liga de verdade). Começa em teste.
const GELAR_HORAS = 8;
const sqlGelarTabelas = (db) => [
  db.prepare(
    "CREATE TABLE IF NOT EXISTS gelar (id INTEGER PRIMARY KEY AUTOINCREMENT, chave TEXT, nitem INTEGER, fornecedor TEXT, nome TEXT, ean TEXT, qtd TEXT, vkey TEXT, chegou_em TEXT, liga_em TEXT, status TEXT, ze TEXT, ifood TEXT, cand TEXT, ze_res TEXT, ifood_res TEXT, detalhe TEXT, atualizado_em TEXT, por TEXT, UNIQUE(chave, nitem))",
  ),
  db.prepare("CREATE INDEX IF NOT EXISTS gelar_status ON gelar(status)"),
  db.prepare("CREATE TABLE IF NOT EXISTS gelar_vinculos (vkey TEXT PRIMARY KEY, nome TEXT, ze TEXT, ifood TEXT, por TEXT, em TEXT)"),
];
const somaHoras = (s, h) => new Date(msDe(s) + h * 3600000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
const jsonOu = (s, p) => {
  try {
    return s ? JSON.parse(s) : p;
  } catch {
    return p;
  }
};
const listaAlvos = (v) =>
  (Array.isArray(v) ? v : [])
    .slice(0, 8)
    .map((x) => ({ id: String(x.id || "").slice(0, 60), nome: String(x.nome || "").slice(0, 160), certeza: x.certeza ? String(x.certeza).slice(0, 20) : undefined }))
    .filter((x) => x.id);
async function gelarModo(db) {
  return (await lerMeta(db, "gelar_modo")) === "ligar" ? "ligar" : "teste";
}
function linhaGelar(r) {
  return { ...r, ze: jsonOu(r.ze, null), ifood: jsonOu(r.ifood, null), cand: jsonOu(r.cand, null) };
}
// robô de notas: manda os itens de cada nota que chegou (do XML ou da tela do Linx)
async function roboGelarChegadas(db, env, req, dados) {
  exigirRobo(env, req);
  const notas = (Array.isArray(dados.notas) ? dados.notas : []).slice(0, 30);
  const cmds = [];
  const resumo = [];
  for (const n of notas) {
    const ch = String(n.chave || "").replace(/\D/g, "");
    if (!chaveValida(ch)) continue;
    if (await db.prepare("SELECT 1 AS x FROM gelar WHERE chave=? LIMIT 1").bind(ch).first()) continue; // já recebida
    // hora da chegada = hora da foto da nota (no grupo ou no site); se não achar, a hora que o robô mandou
    const f = await db.prepare("SELECT MIN(criado_em) AS c FROM notas_fotos WHERE chave=?").bind(ch).first();
    let chegou = (f && f.c) || String(n.quando || "").slice(0, 19) || agora();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(chegou)) chegou = agora();
    if (chegou.length === 16) chegou += ":00";
    // nota velha (mais de 3 dias): não agenda nada
    if (Date.now() - msDe(chegou) > 3 * 86400000) {
      resumo.push({ chave: ch, itens: 0, velha: true });
      continue;
    }
    const liga = somaHoras(chegou, GELAR_HORAS);
    const itens = (Array.isArray(n.itens) ? n.itens : []).slice(0, 200);
    itens.forEach((it, i) => {
      const nome = String(it.nome || "").slice(0, 160).trim();
      if (!nome) return;
      const ean = String(it.ean || "").replace(/\D/g, "").replace(/^0+/, "").slice(0, 14);
      const vkey = ean.length >= 8 ? "ean:" + ean : "nome:" + nome.toLowerCase().replace(/\s+/g, " ");
      cmds.push(
        db
          .prepare("INSERT OR IGNORE INTO gelar (chave, nitem, fornecedor, nome, ean, qtd, vkey, chegou_em, liga_em, status, atualizado_em) VALUES (?,?,?,?,?,?,?,?,?, 'gelando', ?)")
          .bind(ch, Number(it.n) || i + 1, String(n.fornecedor || "").slice(0, 80) || null, nome, ean || null, String(it.qtd ?? "").slice(0, 20), vkey, chegou, liga, agora()),
      );
    });
    resumo.push({ chave: ch, itens: itens.length, ligaEm: liga });
  }
  if (cmds.length) await db.batch(cmds);
  return { ok: true, notas: resumo };
}
// robô dos produtos: pega o que está gelando (para achar o par e, na hora, ligar)
async function roboGelarLer(db, env, req) {
  exigirRobo(env, req);
  const limite = new Date(Date.now() - 4 * 86400000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
  const r = await db.prepare("SELECT * FROM gelar WHERE status IN ('gelando','sem_par') AND chegou_em >= ? ORDER BY liga_em LIMIT 400").bind(limite).all();
  const v = await db.prepare("SELECT * FROM gelar_vinculos").all();
  const vinculos = {};
  for (const x of v.results || []) vinculos[x.vkey] = { ze: jsonOu(x.ze, []), ifood: jsonOu(x.ifood, []) };
  return { agora: agora(), modo: await gelarModo(db), itens: (r.results || []).map(linhaGelar), vinculos };
}
// robô dos produtos: devolve o par achado e o que fez
// cada item: {id, ze, ifood, cand, status, zeRes, ifoodRes, detalhe}
const GELAR_ST = ["gelando", "sem_par", "feito", "teste", "erro", "vencido"];
async function roboGelarGravar(db, env, req, dados) {
  exigirRobo(env, req);
  const cmds = [];
  for (const x of (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 400)) {
    const id = Number(x.id) || 0;
    if (!id) continue;
    const st = GELAR_ST.includes(x.status) ? x.status : null;
    cmds.push(
      db
        .prepare(
          "UPDATE gelar SET status=COALESCE(?, status), ze=COALESCE(?, ze), ifood=COALESCE(?, ifood), cand=COALESCE(?, cand), ze_res=COALESCE(?, ze_res), ifood_res=COALESCE(?, ifood_res), detalhe=COALESCE(?, detalhe), atualizado_em=? WHERE id=? AND status NOT IN ('nao_ligar')",
        )
        .bind(
          st,
          x.ze ? JSON.stringify(listaAlvos(x.ze)) : null,
          x.ifood ? JSON.stringify(listaAlvos(x.ifood)) : null,
          x.cand ? JSON.stringify({ ze: listaAlvos((x.cand || {}).ze), ifood: listaAlvos((x.cand || {}).ifood) }) : null,
          x.zeRes ? String(x.zeRes).slice(0, 300) : null,
          x.ifoodRes ? String(x.ifoodRes).slice(0, 300) : null,
          x.detalhe ? String(x.detalhe).slice(0, 400) : null,
          agora(),
          id,
        ),
    );
  }
  if (dados.ze && typeof dados.ze === "object") cmds.push(sqlMeta(db, "gelar_robo", { em: agora(), ...dados.ze }));
  if (cmds.length) await db.batch(cmds);
  return { ok: true, atualizados: cmds.length };
}
// extensão do iFood (notebook): pergunta o que ligar e conta o resultado
async function roboGelarIfoodPedidos(db, env, req) {
  exigirRobo(env, req);
  const r = await db.prepare("SELECT id, nome, ifood FROM gelar WHERE ifood_res='ligar' AND status<>'nao_ligar' ORDER BY liga_em LIMIT 30").all();
  await db.batch([sqlMeta(db, "gelar_ifood_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) })]);
  return { ok: true, pedidos: (r.results || []).map((x) => ({ id: x.id, nome: x.nome, alvos: jsonOu(x.ifood, []) })) };
}
async function roboGelarIfoodResultado(db, env, req, dados) {
  exigirRobo(env, req);
  const cmds = [];
  for (const x of (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 30)) {
    const id = Number(x.id) || 0;
    if (!id) continue;
    const res = x.ok ? (x.jaEstava ? "já estava ligado" : "ligado " + agora().slice(11, 16)) : "erro: " + String(x.detalhe || "não consegui ligar").slice(0, 250);
    cmds.push(db.prepare("UPDATE gelar SET ifood_res=?, atualizado_em=? WHERE id=? AND ifood_res='ligar'").bind(res, agora(), id));
  }
  if (cmds.length) await db.batch(cmds);
  return { ok: true };
}
// tela "Bebidas gelando" (qualquer pessoa logada vê e pode apertar "Não ligar"; par e modo só administrador)
async function gelar(db, sessao, metodo, caminho, corpo) {
  const usuario = sessao.nome;
  if (metodo === "GET" && caminho === "/api/gelar") {
    const limite = new Date(Date.now() - 3 * 86400000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
    const r = await db.prepare("SELECT * FROM gelar WHERE chegou_em >= ? OR status IN ('gelando','sem_par') ORDER BY liga_em DESC, nitem LIMIT 500").bind(limite).all();
    return { agora: agora(), modo: await gelarModo(db), robo: await lerMeta(db, "gelar_robo"), ifoodVisto: await lerMeta(db, "gelar_ifood_visto"), itens: (r.results || []).map(linhaGelar) };
  }
  if (metodo === "POST" && caminho === "/api/gelar/modo") {
    exigirAdmin(sessao);
    const d = await corpo();
    const modo = d.modo === "ligar" ? "ligar" : "teste";
    await db.batch([sqlMeta(db, "gelar_modo", modo), sqlRegistro(db, usuario, null, "bebidas gelando: modo", { modo })]);
    return { ok: true, modo };
  }
  const m = caminho.match(/^\/api\/gelar\/(\d+)\/(nao-ligar|ligar-de-novo|par)$/);
  if (!m || metodo !== "POST") throw new Erro(404, "rota não encontrada");
  const id = Number(m[1]);
  const it = await db.prepare("SELECT * FROM gelar WHERE id=?").bind(id).first();
  if (!it) throw new Erro(404, "item não encontrado");
  if (m[2] === "nao-ligar") {
    await db.batch([
      db.prepare("UPDATE gelar SET status='nao_ligar', ifood_res=CASE WHEN ifood_res='ligar' THEN NULL ELSE ifood_res END, detalhe=?, por=?, atualizado_em=? WHERE id=?").bind("Não ligar (pedido por " + usuario + ")", usuario, agora(), id),
      sqlRegistro(db, usuario, null, "bebidas gelando: não ligar", { id, nome: it.nome }),
    ]);
    return { ok: true };
  }
  if (m[2] === "ligar-de-novo") {
    await db.batch([db.prepare("UPDATE gelar SET status='gelando', detalhe=NULL, por=?, atualizado_em=? WHERE id=? AND status='nao_ligar'").bind(usuario, agora(), id)]);
    return { ok: true };
  }
  // par: o administrador escolhe qual produto do Zé / do iFood é este item (vale para as próximas notas também)
  exigirAdmin(sessao);
  const d = await corpo();
  const ze = listaAlvos(d.ze);
  const ifood = listaAlvos(d.ifood);
  const nada = d.nenhum === true; // "não vende no Zé nem no iFood"
  if (!nada && !ze.length && !ifood.length) throw new Erro(400, "marque pelo menos um produto (ou 'não vende no app')");
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO gelar_vinculos (vkey, nome, ze, ifood, por, em) VALUES (?,?,?,?,?,?)").bind(it.vkey, it.nome, JSON.stringify(ze), JSON.stringify(ifood), usuario, agora()),
    db
      .prepare("UPDATE gelar SET ze=?, ifood=?, status=CASE WHEN ?=1 THEN 'feito' ELSE 'gelando' END, detalhe=CASE WHEN ?=1 THEN 'Não vende no Zé/iFood' ELSE NULL END, por=?, atualizado_em=? WHERE vkey=? AND status IN ('gelando','sem_par')")
      .bind(JSON.stringify(ze), JSON.stringify(ifood), nada ? 1 : 0, nada ? 1 : 0, usuario, agora(), it.vkey),
    sqlRegistro(db, usuario, null, "bebidas gelando: par", { nome: it.nome, ze: ze.map((x) => x.nome), ifood: ifood.map((x) => x.nome) }),
  ]);
  return { ok: true };
}


// ------------------------------------------------------------ v2026.12.12a: API de Conciliação da Stone (D+1)
// Arquivo oficial da Stone com cada venda de cartão (valor, taxa, líquido, maquininha) e o que caiu na conta.
// A chave fica só no Cloudflare (segredo STONE_CHAVE_CONCILIACAO). Stonecode da loja: 780818408 (ou segredo/variável STONE_CODE).
// O arquivo de um dia sai a partir das 5h do dia seguinte. Turno = corte da madrugada: o turno D usa os arquivos D e D+1.
const STONE_CODES = ["780818408", "159638513", "232411462", "180571238"]; // Sertao Beer, Zé Delivery Crateús (TEF), links de pagamento
// série da maquininha → nome do campo no site (mesma ordem da tela Maquininhas da Stone)
const STONE_SERIES = [
  ["6801042643082099", "Maquininha 1"],
  ["6801042643082107", "Maquininha 2"],
  ["6801042642114537", "Maquininha 3"],
  ["6801042643073148", "Maquininha 4"],
  ["6801072645047486", "Maquininha 5"],
  ["PB0921B473890", "Maquininha 6"],
  ["6801042643082303", "Maquininha 7"],
];
const STONE_TIPO = { 1: "Débito", 2: "Crédito", 3: "Débito (pré-pago)", 4: "Crédito (pré-pago)", 5: "Voucher", 10: "Boleto" };
const STONE_BANDEIRA = { 1: "Visa", 2: "MasterCard", 3: "Amex", 4: "Cabal", 5: "UnionPay", 9: "Hipercard", 171: "Elo" };
function xmlTag(bloco, tag) {
  const m = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">").exec(bloco);
  return m ? m[1].trim() : "";
}
function xmlTodos(bloco, tag) {
  const out = [];
  const re = new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "g");
  let m;
  while ((m = re.exec(bloco))) out.push(m[1]);
  return out;
}
const stNum = (s) => {
  const t = String(s || "").trim();
  if (!t) return 0;
  const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : 0;
};
// "20261212165400" ou "2026-12-12T16:54:00" → "2026-12-12T16:54"
function stData(s) {
  const t = String(s || "").trim();
  let m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : "";
}
const stDia = (s) => {
  const t = String(s || "").trim();
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
};
// lê o XML (layout 2.2) e devolve só o necessário (cabe no banco)
function stoneLerArquivo(xml) {
  const secao = (nome) => {
    const m = new RegExp("<" + nome + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + nome + ">").exec(xml);
    return m ? m[1] : "";
  };
  const vendas = [];
  for (const t of xmlTodos(secao("FinancialTransactions"), "Transaction")) {
    const poi = xmlTag(t, "Poi");
    const parc = xmlTodos(xmlTag(t, "Installments"), "Installment");
    const bruto = parc.reduce((a, p) => a + stNum(xmlTag(p, "GrossAmount")), 0);
    const liquido = parc.reduce((a, p) => a + stNum(xmlTag(p, "NetAmount")), 0);
    const prev = parc.map((p) => stDia(xmlTag(p, "PrevisionPaymentDate"))).filter(Boolean).sort()[0] || "";
    const capt = stNum(xmlTag(t, "CapturedAmount"));
    const canc = stNum(xmlTag(t, "CanceledAmount"));
    vendas.push([
      stData(xmlTag(t, "CaptureLocalDateTime")), // 0 data/hora
      soSerie(xmlTag(poi, "SerialNumber")), // 1 série
      r2(capt), // 2 valor capturado
      r2(canc), // 3 cancelado
      r2(bruto), // 4 bruto das parcelas
      r2(liquido), // 5 líquido (o que cai na conta)
      Number(xmlTag(t, "AccountType")) || 0, // 6 tipo
      Number(xmlTag(t, "BrandId")) || 0, // 7 bandeira
      Number(xmlTag(t, "NumberOfInstallments")) || 1, // 8 parcelas
      prev, // 9 previsão de pagamento
      String(xmlTag(t, "AcquirerTransactionKey")).slice(0, 40), // 10 chave
    ]);
  }
  // o que foi PAGO na conta neste dia (parcelas com PaymentDate)
  const pagos = [];
  for (const t of xmlTodos(secao("FinancialTransactionsAccounts"), "Transaction"))
    for (const p of xmlTodos(xmlTag(t, "Installments"), "Installment"))
      pagos.push([stDia(xmlTag(p, "PaymentDate")), r2(stNum(xmlTag(p, "GrossAmount"))), r2(stNum(xmlTag(p, "NetAmount"))), stData(xmlTag(t, "CaptureLocalDateTime"))]);
  return { vendas, pagos, ref: stDia(xmlTag(xml, "ReferenceDate")) };
}
async function stoneBaixar(env, code, ref) {
  const chave = String(env.STONE_CHAVE_CONCILIACAO || "").trim();
  if (!chave) throw new Erro(400, "falta a chave da Stone no Cloudflare (segredo STONE_CHAVE_CONCILIACAO) — envie o site de novo depois de salvar o segredo");
  const url = `https://conciliation.stone.com.br/v2/merchant/${encodeURIComponent(code)}/conciliation-file/${ref.replace(/-/g, "")}`;
  const r = await fetch(url, {
    headers: { Authorization: "Basic " + btoa(chave + ":"), "x-user-type": "client", accept: "application/xml", "Accept-Encoding": "gzip" },
    redirect: "follow",
  });
  if (r.status === 401) throw new Erro(502, "a Stone recusou a chave (401). Confira se o segredo STONE_CHAVE_CONCILIACAO é a chave criada no portal");
  if (r.status === 403) {
    const e = new Erro(502, `a chave não tem acesso ao Stonecode ${code} (403): ${(await r.text().catch(() => "")).slice(0, 160)}`);
    e.proibido = true;
    throw e;
  }
  if (r.status === 404) return null; // arquivo ainda não existe
  if (!r.ok) throw new Erro(502, `a Stone respondeu ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
  let buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const txt = new TextDecoder().decode(buf);
  if (!/<Conciliation|<FinancialTransactions/i.test(txt)) throw new Erro(502, "a Stone devolveu um arquivo que não reconheci: " + txt.slice(0, 150));
  return stoneLerArquivo(txt);
}
// arquivo de um dia: só o que o robô do GitHub mandou (a Stone bloqueia pedidos vindos do Cloudflare)
async function stoneArquivo(db, env, code, ref) {
  const g = await lerMeta(db, `stone_conc_${code}_${ref}`);
  return g || { pendente: true, ref };
}
// robô do GitHub (stone.yml) manda o XML de um dia
async function roboStoneConc(db, env, req, d) {
  exigirRobo(env, req);
  const code = String((d && d.code) || "").replace(/\D/g, "").slice(0, 15);
  const ref = String((d && d.dia) || "");
  if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(ref)) throw new Erro(400, "faltam code e dia");
  const a = stoneLerArquivo(String((d && d.xml) || ""));
  const v = { ...a, ref, baixadoEm: agora() };
  await db.batch([sqlMeta(db, `stone_conc_${code}_${ref}`, v), sqlMeta(db, "stone_code_ok", { code, em: agora() })]);
  return { ok: true, vendas: a.vendas.length, pagos: a.pagos.length };
}
// botão "Baixar da Stone agora": chama o robô stone.yml no GitHub
async function stoneDisparar(db, env, dia) {
  const token = String(env.GITHUB_TOKEN_DISPARO || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Erro(500, "faltam GITHUB_TOKEN_DISPARO e GITHUB_REPO no Cloudflare");
  const dias = [dia, new Date(msDe(dia + "T12:00:00") + 86400000).toISOString().slice(0, 10)].join(",");
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/stone.yml/dispatches`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "conferencia-sertao-beer", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: String(env.GITHUB_REF || "main").trim(), inputs: { dias } }),
  });
  if (r.status === 404) throw new Erro(502, "não achei o arquivo stone.yml no GitHub (falta subir o robô da Stone)");
  if (r.status !== 204) throw new Erro(502, `o GitHub não aceitou (${r.status}): ${(await r.text().catch(() => "")).slice(0, 150)}`);
  return { ok: true, disparado: true };
}
const diaMais = (d, n) => new Date(msDe(d + "T12:00:00") + n * 86400000).toISOString().slice(0, 10);
async function stoneConciliacao(db, env, url) {
  const dia = String(url.searchParams.get("dia") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
  const deNovo = url.searchParams.get("denovo") === "1";
  // Stonecode: o que já funcionou; senão tenta os da loja (a chave pode estar ligada a outro Stonecode do mesmo CNPJ)
  const ok = await lerMeta(db, "stone_code_ok");
  const candidatos = [...new Set([env.STONE_CODE, ok && ok.code, ...STONE_CODES].map((x) => String(x || "").trim()).filter(Boolean))];
  let code = candidatos[0];
  const corteRow = await db.prepare("SELECT valor FROM config WHERE chave='corte'").first();
  const corte = corteRow ? Number(JSON.parse(corteRow.valor)) || 0 : 6;
  const maqRow = await db.prepare("SELECT valor FROM config WHERE chave='maquininhas'").first();
  const lista = maqRow ? JSON.parse(maqRow.valor) : MAQS_PADRAO;
  const porNome = new Map(lista.map((m) => [normNome(m.nome), m]));
  const daSerie = (s) => {
    if (!s) return null;
    const x = STONE_SERIES.find(([se]) => s === se || s.endsWith(se) || se.endsWith(s));
    const m = x && porNome.get(normNome(x[1]));
    return m ? m.id : null;
  };
  // turno D: vendas do arquivo D (depois do corte) + arquivo D+1 (antes do corte)
  if (deNovo) return stoneDisparar(db, env, dia);
  // usa o Stonecode que tem arquivo guardado
  for (const c of candidatos) if (await lerMeta(db, `stone_conc_${c}_${dia}`)) { code = c; break; }
  const arqs = [await stoneArquivo(db, env, code, dia), await stoneArquivo(db, env, code, diaMais(dia, 1))];
  const vendas = [];
  for (const a of arqs) for (const v of a.vendas || []) if (v[0] && turnoDaVenda(v[0], corte) === dia) vendas.push(v);
  const porMaq = {};
  const porTipo = {};
  const semSerie = {};
  let bruto = 0, liquido = 0, cancelado = 0;
  for (const v of vendas) {
    const val = r2(v[2] - v[3]);
    if (val <= 0) {
      cancelado += v[3];
      continue;
    }
    cancelado += v[3];
    bruto += val;
    liquido += v[5];
    const id = daSerie(v[1]);
    if (id) {
      const p = (porMaq[id] = porMaq[id] || { v: 0, n: 0, liq: 0 });
      p.v = r2(p.v + val);
      p.liq = r2(p.liq + v[5]);
      p.n++;
    } else semSerie[v[1] || "sem série"] = r2((semSerie[v[1] || "sem série"] || 0) + val);
    const tp = STONE_TIPO[v[6]] || "Outro";
    const t = (porTipo[tp] = porTipo[tp] || { v: 0, n: 0, liq: 0 });
    t.v = r2(t.v + val);
    t.liq = r2(t.liq + v[5]);
    t.n++;
  }
  // o que caiu na conta no próprio dia D (arquivo D)
  const pagos = (arqs[0].pagos || []).filter((p) => p[0] === dia);
  const recebido = { bruto: r2(pagos.reduce((a, p) => a + p[1], 0)), liquido: r2(pagos.reduce((a, p) => a + p[2], 0)), n: pagos.length };
  // o que foi digitado / lido no fechamento do turno
  const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind("t-" + dia).first();
  const doc = linha ? JSON.parse(linha.doc) : null;
  const e = (doc && doc.entradas) || {};
  const digitado = (e.balcao && e.balcao.maqs) || {};
  return {
    dia,
    code,
    pendente: arqs.some((a) => a.pendente),
    baixadoEm: arqs.map((a) => a.baixadoEm || null),
    maquininhas: lista.filter((m) => m.ativo !== false).map((m) => ({ id: m.id, nome: m.nome })),
    vendas: vendas.length,
    bruto: r2(bruto),
    liquido: r2(liquido),
    taxas: r2(bruto - liquido),
    cancelado: r2(cancelado),
    porMaq,
    porTipo,
    semSerie,
    recebido,
    turno: doc ? { status: doc.status || "aberto", digitado, stoneRobo: (e.stoneRobo && e.stoneRobo.tot) || null } : null,
    lista: vendas.map((v) => [v[0].slice(11), daSerie(v[1]) || v[1], r2(v[2] - v[3]), v[5], STONE_TIPO[v[6]] || "", STONE_BANDEIRA[v[7]] || "", v[8], v[9]]),
  };
}

// ------------------------------------------------------------ v2026.12.14p: botão "Buscar pedidos agora"
// Zé: o site busca direto no Seu Zé, pela mesma "porta" que a página Histórico de pedidos usa
// (seller-api.ze.delivery/graphql), com o login guardado como SEGREDO no Cloudflare (ZE_USUARIO e ZE_SENHA).
// A senha nunca vai para o navegador de ninguém nem aparece no site. Só LÊ: não aceita, não cancela, não muda nada.
// iFood: o login pede código, então quem lê é a extensão do iFood (navegador já logado): o site deixa um pedido,
// a extensão vê em até 1 minuto, abre a página Pedidos do portal, copia a lista e manda para cá.
const ZE_API = "https://seller-api.ze.delivery/graphql";
const ZE_LOGIN = "mutation sellerLogin($username: String!, $password: String!) { login(username: $username, password: $password) { accessToken } }";
const ZE_HIST = `query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) {
  orderHistory(pagination: $pagination period: $period) {
    id number date customer { name } delivery { type } payment { type } charging { discount total } status courierEmail } }`;
// mesmos nomes que o portal do Zé mostra na tela (assim o site trata igual ao "Enviar ao caixa")
const ZE_SITUACAO = {
  DELIVERED: "Entregue", POC_ACCEPTED: "Aceito", USER_CANCELLED: "Cancelado pelo usuário", POC_REJECT: "Rejeitado",
  POC_PICKED_UP: "Retirado", SUSPECT: "Desconsiderado", DM_ACCEPTED: "Entregador Aceitou", DM_PICKED_UP: "Entregador Retirou",
  DM_EN_ROUTE: "Entregador a caminho", DM_CANCELLATION_REQUEST: "Cancelado pelo Entregador", POC_ABANDONED: "Cancelado pelo PDV",
  POC_EXPIRED: "Expirado", PENDING: "Pedido colocado", TRANSFERED: "Transferido", POC_SCHEDULED: "Programado",
  CS_CANCELLEDOC: "Cancelado", DM_REJECT: "Rejeitado", DM_EXPIRED: "Expirado",
};
const ZE_PAGAMENTO = {
  DEBIT_CARD: "cartao", CREDIT_CARD: "cartao", CASH: "dinheiro", ONLINE_PAYMENT: "credito_online", PIX: "pix",
  NUPAY: "nubank", NUPAY_CREDIT: "nubank", NUPAY_DEBIT: "nubank", EXTERNAL_PAYMENT: "outro",
};
const ZE_ENTREGA = { RECEIVE: "Comum", SCHEDULED: "Programado", PICKUP: "Retirada", TURBO: "Turbo", ECONOMY: "Econômico" };

async function zeChamar(query, variables, token, cookies) {
  const cab = { "Content-Type": "application/json", Accept: "application/json" };
  if (token) cab.Authorization = "Bearer " + token;
  // o login do Zé também devolve "cookies" de sessão; o robô dos motoboys (que funciona) manda eles de volta
  if (cookies && cookies.length) cab.Cookie = cookies.join("; ");
  let r;
  try {
    r = await fetch(ZE_API, { method: "POST", headers: cab, body: JSON.stringify({ query, variables }) });
  } catch (e) {
    throw new Erro(502, "não consegui falar com o Seu Zé (" + (e.message || e) + ")");
  }
  const j = await r.json().catch(() => null);
  if (!j) throw new Erro(502, `o Seu Zé respondeu ${r.status} sem dados (pode ter bloqueado o acesso automático)`);
  if (j.errors && j.errors.length) throw new Erro(502, "o Seu Zé recusou: " + j.errors.map((e) => e.message || "?").join("; ").slice(0, 200));
  if (cookies) {
    const novos = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : [r.headers.get("set-cookie")].filter(Boolean);
    for (const c of novos) {
      const par = String(c).split(";")[0].trim();
      const nome = par.split("=")[0];
      const i = cookies.findIndex((x) => x.split("=")[0] === nome);
      if (i >= 0) cookies[i] = par;
      else if (par) cookies.push(par);
    }
  }
  return j.data || {};
}
// hora do Zé (UTC) → hora de Brasília no formato do site (AAAA-MM-DDTHH:MM:00)
function zeHoraLocal(iso) {
  // o Zé pode mandar a hora como texto ISO ("2026-12-13T21:15:00Z") ou como número (milissegundos/segundos)
  let ms = typeof iso === "number" || /^\d{10,13}$/.test(String(iso || "")) ? Number(iso) : Date.parse(iso);
  if (Number.isFinite(ms) && ms < 1e11) ms *= 1000;
  if (Number.isFinite(ms) && typeof iso === "string" && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) && /T\d{2}:/.test(iso)) ms = Date.parse(iso + "Z"); // sem fuso = UTC
  if (!Number.isFinite(ms)) return null;
  return new Date(ms - 3 * 3600000).toISOString().slice(0, 16) + ":00";
}
function zeParaSite(o) {
  const n = String(o.number || "").replace(/\D/g, "");
  const dt = zeHoraLocal(o.date);
  const total = Number(o.charging && o.charging.total);
  if (!n || !dt || !Number.isFinite(total)) return null;
  const v = Math.round(total * 100) / 100;
  return {
    n, dt,
    e: String(o.courierEmail || "").trim(),
    p: ZE_PAGAMENTO[o.payment && o.payment.type] || "outro",
    s: v, d: 0, f: 0, t: v,
    st: ZE_SITUACAO[o.status] || String(o.status || "Sem situação (confira no portal)"),
    en: ZE_ENTREGA[o.delivery && o.delivery.type] || "",
    cl: String((o.customer && o.customer.name) || "").slice(0, 60),
  };
}
// todos os pedidos do turno (dia D 06:00 até D+1 05:59, horário de Brasília)
async function zeBuscarPedidos(env, dia) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ""))) throw new Erro(400, "dia inválido");
  const usuario = String(env.ZE_USUARIO || "").trim();
  const senha = String(env.ZE_SENHA || "").trim();
  if (!usuario || !senha) throw new Erro(400, "falta guardar o login do Seu Zé no Cloudflare (segredos ZE_USUARIO e ZE_SENHA). Peça ao administrador.");
  const cookies = [];
  const login = await zeChamar(ZE_LOGIN, { username: usuario, password: senha }, null, cookies);
  const token = login.login && login.login.accessToken;
  if (!token) throw new Erro(502, "o Seu Zé não aceitou o login guardado no Cloudflare (confira ZE_USUARIO e ZE_SENHA)");
  const ini = Date.parse(`${dia}T06:00:00-03:00`);
  // período no mesmo formato do robô dos motoboys, que funciona: data e hora com o fuso de Brasília (-03:00)
  const diaSeg = new Date(ini + 24 * 3600000).toISOString().slice(0, 10);
  const period = { start: `${dia}T06:00:00-03:00`, end: `${diaSeg}T05:59:59.999000-03:00` };
  const POR = 50;
  // lê todas as páginas de um período; se o Zé não mandar nada com datas, tenta com data+hora (como a página do portal)
  const lerPeriodo = async (periodo) => {
    const vistos = new Map();
    let lidos = 0, exemploData = null;
    for (let pagina = 1; pagina <= 40; pagina++) {
      const lote = (await zeChamar(ZE_HIST, { pagination: { page: pagina, perPage: POR }, period: periodo }, token, cookies)).orderHistory || [];
      const antes = vistos.size;
      lidos += lote.length;
      if (lote[0] && exemploData == null) exemploData = String(lote[0].date).slice(0, 40);
      for (const o of lote) {
        const p = zeParaSite(o);
        if (p) vistos.set(p.n, p);
      }
      if (lote.length < POR || vistos.size === antes) break; // última página (ou o Zé repetiu a mesma página)
    }
    return { vistos, lidos, exemploData };
  };
  let lido = await lerPeriodo(period);
  // nada? tenta os outros formatos de período (UTC e só a data)
  for (const outro of [{ start: new Date(ini).toISOString(), end: new Date(ini + 24 * 3600000 - 1000).toISOString() }, { start: dia, end: new Date(ini + 48 * 3600000).toISOString().slice(0, 10) }]) {
    if (lido.lidos) break;
    const l2 = await lerPeriodo(outro).catch(() => null);
    if (l2 && l2.lidos) { lido = l2; period.start = outro.start; period.end = outro.end; }
  }
  const { vistos, lidos, exemploData } = lido;
  // nada em nenhum formato: diagnóstico curto para o Claude (a loja tem pedidos abertos agora? e nos últimos 7 dias?)
  let diag = null;
  if (!lidos) {
    diag = {};
    try {
      const a = await zeChamar("query { activeOrders { number date status } }", {}, token, cookies);
      diag.abertosAgora = (a.activeOrders || []).length;
    } catch (e) { diag.abertosAgora = "erro: " + String(e.message || e).slice(0, 120); }
    try {
      const fim7 = new Date(), ini7 = new Date(Date.now() - 7 * 864e5);
      const h = await zeChamar(ZE_HIST, { pagination: { page: 1, perPage: 10 }, period: { start: ini7.toISOString(), end: fim7.toISOString() } }, token, cookies);
      const l = h.orderHistory || [];
      diag.ultimos7dias = l.length;
      if (l[0]) diag.exemplo = String(l[0].date).slice(0, 40) + " " + String(l[0].status);
    } catch (e) { diag.ultimos7dias = "erro: " + String(e.message || e).slice(0, 120); }
  }
  const fim = new Date(ini + 24 * 3600000 - 3 * 3600000).toISOString().slice(0, 19);
  const comeco = `${dia}T06:00:00`;
  const pedidos = [...vistos.values()].filter((p) => p.dt >= comeco && p.dt < fim).sort((a, b) => (a.dt < b.dt ? -1 : 1));
  return { dia, lidos, exemploData, periodo: period, cookies: cookies.length, diag, pedidos, total: pedidos.length, entregues: pedidos.filter((p) => p.st === "Entregue").length, buscadoEm: agora() };
}

// ---- iFood: pedido para a extensão (mesmo jeito do "Puxar da Stone")
async function ifoodPedidosPedir(db, usuario, dados) {
  const p = { em: agora(), por: usuario };
  if (dados && /^\d{4}-\d{2}-\d{2}$/.test(String(dados.dia || ""))) p.dia = dados.dia; // a extensão para de passar páginas quando chega antes desse dia
  await db.batch([sqlMeta(db, "ifoodped_pedido", p)]);
  return { ok: true, pedido: p };
}
async function ifoodPedidosCancelar(db, usuario) {
  const p = await lerMeta(db, "ifoodped_pedido");
  if (p && !p.cancelado) await db.batch([sqlMeta(db, "ifoodped_pedido", { ...p, atendidoEm: p.atendidoEm || agora(), cancelado: agora(), canceladoPor: usuario })]);
  return { ok: true };
}
async function ifoodPedidosEstado(db, url) {
  const [pedido, estado, visto, andamento] = await Promise.all([lerMeta(db, "ifoodped_pedido"), lerMeta(db, "ifoodped_estado"), lerMeta(db, "ifoodped_visto"), lerMeta(db, "ifoodped_andamento")]);
  const out = { pedido, estado, visto, andamento, agora: agora() };
  // quando a lista já chegou, devolve o texto junto (só para quem pediu este pedido)
  const pid = String(url.searchParams.get("pedido") || "");
  if (estado && estado.filaId && pedido && pid === pedido.em && estado.pedidoEm === pedido.em) {
    const f = await db.prepare("SELECT id, dia, texto FROM robo_fila WHERE id=?").bind(estado.filaId).first();
    if (f) out.fila = f;
  }
  return out;
}
async function roboIfoodPedidosVer(db, env, req) {
  exigirRobo(env, req);
  const pedido = await lerMeta(db, "ifoodped_pedido");
  // a extensão está viva? (no máximo 1 gravação a cada 5 min)
  const visto = await lerMeta(db, "ifoodped_visto");
  if (!visto || Date.now() - msDe(visto.em) > 5 * 60000) await db.batch([sqlMeta(db, "ifoodped_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) })]);
  return { ok: true, pedido: pedido && !pedido.atendidoEm && (Date.now() - msDe(pedido.em)) / 60000 < 10 ? pedido : null };
}
async function roboIfoodPedidosReceber(db, env, req, dados) {
  exigirRobo(env, req);
  const pedido = await lerMeta(db, "ifoodped_pedido");
  const pedidoEm = String(dados.pedidoEm || "").slice(0, 30);
  const marca = pedido && pedido.em === pedidoEm && !pedido.atendidoEm ? [sqlMeta(db, "ifoodped_pedido", { ...pedido, atendidoEm: agora() })] : [];
  if (dados.andamento) {
    await db.batch([...marca, sqlMeta(db, "ifoodped_andamento", { em: agora(), pedidoEm, texto: String(dados.andamento).slice(0, 200) })]);
    return { ok: true };
  }
  if (dados.erro) {
    await db.batch([...marca, sqlMeta(db, "ifoodped_estado", { em: agora(), pedidoEm, erro: String(dados.erro).slice(0, 300) })]);
    return { ok: true };
  }
  // cancelado no site ("Cancelar"): a extensão terminou depois, mas a lista não é usada
  if (pedido && pedido.em === pedidoEm && pedido.cancelado) return { ok: true, cancelado: true };
  const texto = String(dados.texto || "");
  if (texto.length < 20 || texto.length > 3000000) throw new Erro(400, "texto dos pedidos do iFood inválido");
  const dia = agora().slice(0, 10);
  const r = await db.prepare("INSERT INTO robo_fila (tipo, dia, texto, recebido_em, aplicado) VALUES ('ifood',?,?,?,3)").bind(dia, texto, agora()).run(); // 3 = fica fora da fila do Zé (o site abre direto)
  const filaId = r && r.meta ? r.meta.last_row_id : null;
  await db.batch([
    ...marca,
    sqlMeta(db, "ifoodped_estado", { em: agora(), pedidoEm, filaId, chars: texto.length, paginas: Number(dados.paginas) || 1, diag: String(dados.diag || "").slice(0, 600), url: String(dados.url || "").slice(0, 200) }),
    db.prepare("DELETE FROM robo_fila WHERE tipo='ifood' AND aplicado IN (1,2,3) AND dia < date(?, '-30 days')").bind(dia),
  ]);
  return { ok: true, filaId };
}

// ------------------------------------------------------------ rotas /api
async function api(req, env, url) {
  const db = env.DB;
  if (!db) throw new Erro(500, "o banco D1 não está ligado ao projeto (variável DB)");
  await iniciarBanco(db);
  const metodo = req.method.toUpperCase();
  const caminho = url.pathname;
  const corpo = async () => {
    try {
      const t = await req.text();
      return (t ? JSON.parse(t) : null) || {};
    } catch {
      throw new Erro(400, "conteúdo inválido");
    }
  };

  if (metodo === "GET" && caminho === "/api/equipe-publica")
    return (await equipe(db, false)).map((f) => ({ id: f.id, nome: f.nome, admin: f.admin }));
  if (metodo === "POST" && caminho === "/api/login") return login(db, env, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/linx") return roboLinx(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/ze") return roboZe(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/status") return roboStatus(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/stone") return roboStone(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/stone") {
    exigirRobo(env, req);
    const pedido = await lerMeta(db, "stone_pedido");
    // marca que a extensão está viva (no máximo 1 gravação a cada 2 min)
    const visto = await lerMeta(db, "stone_visto");
    if (!visto || Date.now() - msDe(visto.em) > 2 * 60000) await db.batch([sqlMeta(db, "stone_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) })]);
    return { ok: true, pedido: pedido && !pedido.atendidoEm && (Date.now() - msDe(pedido.em)) / 60000 < 15 ? pedido : null };
  }
  if (metodo === "POST" && caminho === "/api/robo/stone-conc") return roboStoneConc(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/ifood") return roboIfoodReceber(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/ifood") return roboIfoodEntregar(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/produtos") return roboProdutosReceber(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/notas-fotos") return roboNotasFotos(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/notas-fotos") return roboNotasResultado(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/gelar/chegadas") return roboGelarChegadas(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/gelar") return roboGelarLer(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/gelar") return roboGelarGravar(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/gelar/ifood") return roboGelarIfoodPedidos(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/gelar/ifood") return roboGelarIfoodResultado(db, env, req, await corpo());
  if (caminho === "/api/robo/motoboys" && (metodo === "GET" || metodo === "POST")) return roboMotoboys(db, env, req, metodo, url, corpo);
  // v2026.12.14p: extensão do iFood pergunta se tem pedido de "Buscar pedidos agora" e manda a lista
  if (metodo === "GET" && caminho === "/api/robo/ifood-pedidos") return roboIfoodPedidosVer(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/ifood-pedidos") return roboIfoodPedidosReceber(db, env, req, await corpo());

  const sessao = await sessaoAtual(db, req);
  const usuario = sessao.nome;

  if (caminho === "/api/eu") return { nome: sessao.nome, admin: sessao.admin };
  if (metodo === "GET" && caminho === "/api/produtos/planilha") return produtosPlanilha(db);
  // margem dos produtos do iFood: catálogo do iFood (da extensão) + custos do Linx (Posição de Estoque importada no site)
  if (metodo === "GET" && caminho === "/api/margem") {
    exigirAdmin(sessao);
    const so = (l) => (l ? { quando: l.quando, total: l.total, ativos: l.ativos, itens: l.itens.map((x) => [x.id, x.nome, x.ean, x.ativo, x.preco]) } : null);
    return { custos: await lerMeta(db, "custos_linx"), ifoodTodos: so(await lerIfood(db, "todos")), ifoodAtivos: so(await lerIfood(db, "ativos")) };
  }
  // itens vendidos no iFood (relatório "Itens por pedido" do portal), guardados por mês: meta ifood_itens_AAAA-MM
  if (metodo === "POST" && caminho === "/api/ifood/itens") {
    exigirAdmin(sessao);
    const d = await corpo();
    const dataOk = /^\d{4}-\d{2}-\d{2}$/;
    const novos = (Array.isArray(d && d.itens) ? d.itens : []).slice(0, 30000).map((x) => [
      String(x[0] ?? "").slice(0, 10),
      String(x[1] ?? "").slice(0, 30),
      String(x[2] ?? "").slice(0, 120),
      r2(Number(x[3]) || 0),
      r2(Number(x[4]) || 0),
    ]).filter((x) => dataOk.test(x[0]) && x[3] > 0);
    if (!novos.length) throw new Erro(400, "a planilha não tem itens vendidos");
    const meses = {};
    for (const x of novos) (meses[x[0].slice(0, 7)] = meses[x[0].slice(0, 7)] || []).push(x);
    const cmds = [];
    for (const [m, l] of Object.entries(meses)) {
      const dias = new Set(l.map((x) => x[0]));
      const antes = ((await lerMeta(db, "ifood_itens_" + m)) || []).filter((x) => !dias.has(x[0]));
      cmds.push(sqlMeta(db, "ifood_itens_" + m, antes.concat(l)));
    }
    cmds.push(sqlRegistro(db, usuario, null, "itens do iFood", { itens: novos.length, meses: Object.keys(meses) }));
    await db.batch(cmds);
    return { ok: true, itens: novos.length, meses: Object.keys(meses) };
  }
  if (metodo === "GET" && caminho === "/api/ifood/itens") {
    exigirAdmin(sessao);
    const de = String(url.searchParams.get("de") || ""),
      ate = String(url.searchParams.get("ate") || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || ate < de) throw new Erro(400, "período inválido");
    const out = [];
    const dias = new Set();
    let m = de.slice(0, 7);
    for (let i = 0; i < 24 && m <= ate.slice(0, 7); i++) {
      for (const x of (await lerMeta(db, "ifood_itens_" + m)) || [])
        if (x[0] >= de && x[0] <= ate) {
          out.push(x);
          dias.add(x[0]);
        }
      const [y, mm] = m.split("-").map(Number);
      m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
    }
    return { itens: out, dias: dias.size };
  }
  if (metodo === "POST" && caminho === "/api/custos") {
    exigirAdmin(sessao);
    const d = await corpo();
    const itens = (Array.isArray(d && d.itens) ? d.itens : []).slice(0, 8000).map((x) => [
      String(x[0] ?? "").slice(0, 30),
      String(x[1] ?? "").slice(0, 120),
      r2(Number(x[2]) || 0),
      r2(Number(x[3]) || 0),
    ]).filter((x) => x[0]);
    if (!itens.length) throw new Erro(400, "a planilha não tem produtos com código");
    const v = { em: agora(), por: usuario, arquivo: String((d && d.arquivo) || "").slice(0, 120), itens };
    await db.batch([sqlMeta(db, "custos_linx", v), sqlRegistro(db, usuario, null, "custos do Linx", { produtos: itens.length })]);
    return { ok: true, produtos: itens.length, em: v.em };
  }
  if (metodo === "POST" && caminho === "/api/robo/disparar") return roboDisparar(db, env, usuario, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/estado") return { disparo: await lerDisparo(db), agora: agora() };
  // botão "Puxar da Stone": deixa um pedido que a extensão do computador da loja vê em até 1 minuto
  if (metodo === "POST" && caminho === "/api/stone/pedir") {
    const p = { em: agora(), por: usuario, atendidoEm: null };
    await db.batch([sqlMeta(db, "stone_pedido", p)]);
    return { ok: true, pedido: p, agora: agora() };
  }
  // v2026.12.12a: conciliação oficial da Stone (D+1), só administrador
  if (metodo === "GET" && caminho === "/api/stone/conciliacao") {
    exigirAdmin(sessao);
    return stoneConciliacao(db, env, url);
  }
  // v2026.12.14p: botão "Buscar pedidos agora" (qualquer pessoa logada; só lê)
  if (metodo === "POST" && caminho === "/api/ze/buscar") return zeBuscarPedidos(env, (await corpo()).dia);
  if (metodo === "POST" && caminho === "/api/ifood/buscar") return ifoodPedidosPedir(db, usuario, await corpo());
  if (metodo === "GET" && caminho === "/api/ifood/buscar") return ifoodPedidosEstado(db, url);
  if (metodo === "POST" && caminho === "/api/ifood/cancelar") return ifoodPedidosCancelar(db, usuario);
  if (metodo === "GET" && caminho === "/api/stone/estado") return { pedido: await lerMeta(db, "stone_pedido"), estado: await lerMeta(db, "stone_robo"), visto: await lerMeta(db, "stone_visto"), andamento: await lerMeta(db, "stone_andamento"), agora: agora() };
  if (metodo === "GET" && caminho === "/api/robo/pendentes")
    return (await db.prepare("SELECT id, tipo, dia, texto, recebido_em AS recebidoEm FROM robo_fila WHERE aplicado=0 ORDER BY dia DESC LIMIT 5").all()).results;
  if (metodo === "POST" && caminho === "/api/robo/descartar") {
    const d = await corpo();
    return gravar(db, [db.prepare("UPDATE robo_fila SET aplicado=2 WHERE id=?").bind(Number(d.id) || 0)]);
  }
  if (metodo === "POST" && caminho === "/api/notas/disparar") return notasDisparar(db, env, sessao);
  if (metodo === "GET" && caminho === "/api/notas/estado") return notasEstado(db, env);
  if (metodo === "POST" && caminho === "/api/notas/foto") return notaFotoEnviar(db, env, sessao, await corpo());
  // "Lançar agora": qualquer pessoa da equipe pode chamar o robô (ele lê o grupo e as fotos do site na hora)
  if (metodo === "POST" && caminho === "/api/notas/agora") return dispararNotasGithub(db, env, usuario, "lançar notas agora");
  if (metodo === "GET" && caminho === "/api/notas/fotos") {
    await notasEstado(db, env).catch(() => null); // atualiza a rodada do GitHub (e aciona de novo se precisar)
    return notasFotosLista(db);
  }
  // "Já foi lançada": a nota foi lançada à mão no Linx – sai da fila e fica verde (qualquer pessoa da equipe)
  if (metodo === "POST" && caminho === "/api/notas/foto/ja-lancada") {
    const d = await corpo();
    const id = Number(d.id) || 0;
    const n = await db.prepare("SELECT status FROM notas_fotos WHERE id=?").bind(id).first();
    if (!n) throw new Erro(404, "nota não encontrada");
    await db.batch([
      db.prepare("UPDATE notas_fotos SET status='lancada', detalhe=?, dados=NULL, atualizado_em=? WHERE id=?").bind("Marcada como lançada por " + usuario, agora(), id),
      sqlRegistro(db, usuario, null, "marcou nota como lançada", { id }),
    ]);
    return { ok: true };
  }
  if (metodo === "POST" && caminho === "/api/notas/foto/descartar") {
    const d = await corpo();
    const id = Number(d.id) || 0;
    const n = await db.prepare("SELECT por, status FROM notas_fotos WHERE id=?").bind(id).first();
    if (!n) throw new Erro(404, "foto não encontrada");
    if (!sessao.admin && n.por !== usuario) throw new Erro(403, "só quem enviou (ou o administrador) pode tirar esta foto da fila");
    if (n.status === "lancada") throw new Erro(400, "essa nota já foi lançada");
    await db.batch([db.prepare("UPDATE notas_fotos SET status='descartada', dados=NULL, atualizado_em=? WHERE id=?").bind(agora(), id), sqlRegistro(db, usuario, null, "descartou foto de nota", { id })]);
    return { ok: true };
  }
  if (metodo === "POST" && caminho === "/api/logout") {
    await db.batch([db.prepare("DELETE FROM sessoes WHERE token=?").bind(sessao.token), sqlRegistro(db, usuario, null, "saiu", null)]);
    return { ok: true };
  }

  if (caminho === "/api/gelar" || caminho.startsWith("/api/gelar/")) return gelar(db, sessao, metodo, caminho, corpo);
  if (caminho === "/api/devolucoes" || caminho.startsWith("/api/devolucoes/")) return devolucoes(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/vasilhames" || caminho.startsWith("/api/vasilhames/")) return vasilhames(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/motoboys" || caminho.startsWith("/api/motoboys/")) return motoboys(db, sessao, metodo, caminho, corpo);

  // equipe (só administrador)
  if (caminho === "/api/equipe" && metodo === "GET") {
    exigirAdmin(sessao);
    return equipe(db, true);
  }
  if (caminho === "/api/equipe" && metodo === "POST") {
    exigirAdmin(sessao);
    const dados = await corpo();
    const nome = String(dados.nome ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, 60);
    if (nome.length < 2) throw new Erro(400, "digite o nome do funcionário");
    const pin = validarPinNovo(dados.pin);
    if (await db.prepare("SELECT 1 AS x FROM funcionarios WHERE nome=? COLLATE NOCASE").bind(nome).first())
      throw new Erro(400, "já existe um funcionário com esse nome");
    const sal = aleatorioHex(16);
    const adm = dados.admin ? 1 : 0;
    return gravar(db, [
      db
        .prepare("INSERT INTO funcionarios (nome, pin_hash, sal, ativo, criado_em, admin) VALUES (?,?,?,1,?,?)")
        .bind(nome, await hashPin(pin, sal), sal, agora(), adm),
      sqlRegistro(db, usuario, null, "cadastrou funcionário", { nome, admin: !!adm }),
    ]);
  }
  const mEq = /^\/api\/equipe\/(\d+)$/.exec(caminho);
  if (mEq && metodo === "PATCH") {
    exigirAdmin(sessao);
    const dados = await corpo();
    const fid = Number(mEq[1]);
    const f = await db.prepare("SELECT nome FROM funcionarios WHERE id=?").bind(fid).first();
    if (!f) throw new Erro(404, "funcionário não encontrado");
    const cmds = [],
      mudou = {};
    if ("ativo" in dados) {
      cmds.push(db.prepare("UPDATE funcionarios SET ativo=? WHERE id=?").bind(dados.ativo ? 1 : 0, fid));
      mudou.ativo = !!dados.ativo;
      if (!dados.ativo) cmds.push(db.prepare("DELETE FROM sessoes WHERE func_id=?").bind(fid));
    }
    if ("admin" in dados) {
      if (fid === sessao.id && !dados.admin) throw new Erro(400, "você não pode tirar o seu próprio acesso de administrador");
      cmds.push(db.prepare("UPDATE funcionarios SET admin=? WHERE id=?").bind(dados.admin ? 1 : 0, fid));
      mudou.admin = !!dados.admin;
    }
    if (dados.pin) {
      const sal = aleatorioHex(16);
      cmds.push(db.prepare("UPDATE funcionarios SET pin_hash=?, sal=? WHERE id=?").bind(await hashPin(validarPinNovo(dados.pin), sal), sal, fid));
      cmds.push(db.prepare("DELETE FROM sessoes WHERE func_id=?").bind(fid));
      mudou.pin = "trocado";
    }
    cmds.push(sqlRegistro(db, usuario, null, "alterou funcionário", { ...mudou, nome: f.nome }));
    return gravar(db, cmds);
  }
  if (mEq && metodo === "DELETE") {
    exigirAdmin(sessao);
    const fid = Number(mEq[1]);
    const f = await db.prepare("SELECT nome FROM funcionarios WHERE id=?").bind(fid).first();
    if (!f) throw new Erro(404, "funcionário não encontrado");
    if (await lancouAlgo(db, f.nome))
      throw new Erro(409, "esse funcionário já lançou valores nos turnos. Para não perder o registro de quem fez o quê, use Desativar");
    return gravar(db, [
      db.prepare("DELETE FROM sessoes WHERE func_id=?").bind(fid),
      db.prepare("DELETE FROM funcionarios WHERE id=?").bind(fid),
      sqlRegistro(db, usuario, null, "excluiu funcionário", { nome: f.nome }),
    ]);
  }

  // fotos dos comprovantes de sangria (JPEG reduzido no navegador)
  const mF = /^\/api\/fotos(?:\/([a-f0-9]{32}))?$/.exec(caminho);
  if (mF) {
    if (metodo === "POST" && !mF[1]) {
      const d = await corpo();
      if (typeof d.dados !== "string" || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d.dados) || d.dados.length > 1500000) throw new Erro(400, "foto inválida ou grande demais");
      if (d.turno != null && !ID_TURNO.test(d.turno)) throw new Erro(400, "turno inválido");
      const id = crypto.randomUUID().replace(/-/g, "");
      await gravar(db, [db.prepare("INSERT INTO fotos VALUES (?,?,?,?,?)").bind(id, d.turno || null, d.dados, usuario, agora()), sqlRegistro(db, usuario, d.turno || null, "foto de comprovante", null)]);
      return { id };
    }
    if (metodo === "GET" && mF[1]) {
      const f = await db.prepare("SELECT dados FROM fotos WHERE id=?").bind(mF[1]).first();
      if (!f) throw new Erro(404, "foto não encontrada");
      return { dados: f.dados };
    }
    throw new Erro(404, "não encontrado");
  }

  if (metodo === "GET") {
    if (caminho === "/api/estado") return estado(db, String(url.searchParams.get("desde") || ""));
    if (caminho === "/api/versao") return { versao: await versaoAtual(db) };
    if (caminho === "/api/historico") {
      const turno = url.searchParams.get("turno"),
        pessoa = url.searchParams.get("pessoa");
      const filtros = [],
        args = [];
      if (turno) {
        filtros.push("turno=?");
        args.push(turno);
      }
      if (pessoa) {
        filtros.push("usuario=?");
        args.push(pessoa);
      }
      const sql =
        "SELECT quando, usuario, turno, acao, detalhe FROM historico " + (filtros.length ? "WHERE " + filtros.join(" AND ") + " " : "") + "ORDER BY id DESC LIMIT 300";
      return (await db.prepare(sql).bind(...args).all()).results;
    }
    throw new Erro(404, "não encontrado");
  }

  if (metodo === "POST" && caminho === "/api/restaurar") {
    exigirAdmin(sessao);
    const dados = await corpo();
    if (!dados || typeof dados !== "object" || !("turnos" in dados)) throw new Erro(400, "arquivo de backup inválido");
    return restaurar(db, dados, usuario);
  }

  if (metodo === "PUT" && caminho === "/api/config") {
    exigirAdmin(sessao);
    const dados = await corpo();
    if (!dados || typeof dados !== "object") throw new Erro(400, "conteúdo inválido");
    if ("formas" in dados) dados.formas = validarFormas(dados.formas);
    if ("maquininhas" in dados) dados.maquininhas = validarMaqs(dados.maquininhas);
    if ("resultado" in dados) dados.resultado = validarResultado(dados.resultado);
    if ("repasses" in dados) {
      dados.repasses = validarRepasses(dados.repasses);
      for (const r of dados.repasses) if (!r.por) r.por = usuario;
    }
    const cmds = [];
    for (const k of ["corte", "tol", "formas", "maquininhas", "repasses", "resultado"])
      if (k in dados) cmds.push(db.prepare("INSERT OR REPLACE INTO config VALUES (?,?)").bind(k, JSON.stringify(dados[k])));
    cmds.push(
      "repasses" in dados
        ? sqlRegistro(db, usuario, null, "conferência do online", { quantidade: dados.repasses.length })
        : sqlRegistro(db, usuario, null, "ajustes", dados),
    );
    return gravar(db, cmds);
  }

  const mT = /^\/api\/turnos\/([^/]+)$/.exec(caminho);
  if (!mT || !ID_TURNO.test(mT[1]) || !["PUT", "PATCH", "DELETE"].includes(metodo)) throw new Erro(404, "não encontrado");
  const tid = mT[1];
  const dados = metodo !== "DELETE" ? await corpo() : null;
  let manual = null;
  if (dados && typeof dados === "object" && "manual" in dados) {
    manual = dados.manual;
    delete dados.manual;
  }
  if (metodo === "DELETE") {
    exigirAdmin(sessao);
    return gravar(db, [db.prepare("DELETE FROM turnos WHERE id=?").bind(tid), sqlTurnosApagou(db), sqlRegistro(db, usuario, tid, "excluir turno", null)]);
  }
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) throw new Erro(400, "conteúdo inválido");
  if ("status" in dados) {
    // quem e quando fecha vem do login, não da tela
    if (dados.status === "fechado") {
      dados.fechadoPor = usuario;
      dados.fechadoEm = agora();
    } else {
      dados.status = "aberto";
      dados.fechadoPor = null;
      dados.fechadoEm = null;
    }
  }
  const filaZe = Array.isArray(dados.pedidos) && dados.pedidos.length ? [db.prepare("UPDATE robo_fila SET aplicado=1 WHERE aplicado=0 AND dia=? AND tipo='ze'").bind(tid.slice(2))] : [];
  if (metodo === "PUT") {
    return gravar(db, [
      ...filaZe,
      db.prepare("INSERT OR REPLACE INTO turnos VALUES (?,?,?)").bind(tid, JSON.stringify(dados), agora()),
      manual && manual.acao === "abriu turno"
        ? sqlRegistro(db, usuario, tid, "abriu turno", null)
        : Array.isArray(dados.ifoodPedidos) && !(dados.pedidos || []).length
          ? sqlRegistro(db, usuario, tid, "importar ifood", { pedidos: dados.ifoodPedidos.length })
          : sqlRegistro(db, usuario, tid, "importar", { pedidos: (dados.pedidos || []).length, arquivo: dados.arquivo ?? null }),
    ]);
  }
  // PATCH
  const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
  if (!linha) throw new Erro(404, "turno não existe");
  if (manual && typeof manual === "object" && Array.isArray(dados.pedidos)) {
    for (const p of dados.pedidos) if (p && typeof p === "object" && p.m && String(p.n) === String(manual.n)) p.por = usuario;
  }
  const doc = mesclar(JSON.parse(linha.doc), dados);
  let reg;
  if (manual && typeof manual === "object") {
    const d = {};
    for (const k of ["acao", "n", "t", "cl", "p", "e"]) if (k in manual) d[k] = manual[k];
    reg = sqlRegistro(db, usuario, tid, "pedido manual", d);
  } else if (Array.isArray(dados.ifoodPedidos)) reg = sqlRegistro(db, usuario, tid, "importar ifood", { pedidos: dados.ifoodPedidos.length });
  else if ("pedidos" in dados) reg = sqlRegistro(db, usuario, tid, "importar", { pedidos: dados.pedidos.length, arquivo: dados.arquivo ?? null });
  else if ("status" in dados) reg = sqlRegistro(db, usuario, tid, dados.status === "fechado" ? "fechar turno" : "reabrir turno", null);
  else reg = sqlRegistro(db, usuario, tid, "lançamento", dados);
  return gravar(db, [...filaZe, db.prepare("UPDATE turnos SET doc=?, atualizado_em=? WHERE id=?").bind(JSON.stringify(doc), agora(), tid), reg]);
}

// ------------------------------------------------------------ devoluções (só administrador)
// Produtos que chegaram quebrados, errados, vencidos etc. e vão voltar para o fornecedor.
// ---------- vasilhames: caixas de bebida e cascos que a loja deve (ou que devem à loja) ----------
// Qualquer pessoa da equipe registra e marca como quitado; apagar (registro por engano) só administrador.
const VAS_LADOS = ["loja_deve", "devem_loja"];
const VAS_STATUS = ["devendo", "quitado"];
function vasCampos(d, parcial) {
  const out = {};
  const txt = (k, max, obrig, rot) => {
    if (parcial && !(k in d)) return;
    const v = String(d[k] ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, max);
    if (obrig && !v) throw new Erro(400, "preencha " + rot);
    out[k] = v || null;
  };
  txt("quem", 80, true, "com quem é (loja, fornecedor ou pessoa)");
  txt("item", 120, true, "o que é (ex.: caixa de Heineken 600 ml)");
  if (!parcial || "obs" in d) out.obs = String(d.obs ?? "").trim().slice(0, 500) || null;
  if (!parcial || "lado" in d) {
    if (!VAS_LADOS.includes(d.lado)) throw new Erro(400, "escolha quem deve");
    out.lado = d.lado;
  }
  if (!parcial || "qtd" in d) {
    const q = Number(String(d.qtd ?? "").replace(",", "."));
    if (!isFinite(q) || q <= 0 || q > 100000) throw new Erro(400, "quantidade inválida");
    out.qtd = q;
  }
  if (!parcial || "status" in d) {
    const st = d.status || "devendo";
    if (!VAS_STATUS.includes(st)) throw new Erro(400, "situação inválida");
    out.status = st;
  }
  return out;
}
async function vasilhames(db, sessao, metodo, caminho, url, corpo) {
  const usuario = sessao.nome;
  if (metodo === "GET" && caminho === "/api/vasilhames") {
    const st = url.searchParams.has("status") ? String(url.searchParams.get("status")) : "devendo";
    let sql = "SELECT * FROM vasilhames";
    const args = [];
    if (VAS_STATUS.includes(st)) {
      sql += " WHERE status=?";
      args.push(st);
    }
    sql += " ORDER BY (status='quitado'), quem COLLATE NOCASE, criado_em DESC LIMIT 1000";
    const [rl, rq, ri] = await db.batch([
      db.prepare(sql).bind(...args),
      db.prepare("SELECT DISTINCT quem FROM vasilhames ORDER BY quem COLLATE NOCASE LIMIT 300"),
      db.prepare("SELECT DISTINCT item FROM vasilhames ORDER BY item COLLATE NOCASE LIMIT 300"),
    ]);
    return { lista: rl.results, quem: rq.results.map((r) => r.quem), itens: ri.results.map((r) => r.item) };
  }
  if (metodo === "POST" && caminho === "/api/vasilhames") {
    const c = vasCampos(await corpo(), false);
    const quando = agora();
    const r = await db
      .prepare("INSERT INTO vasilhames (criado_em, por, lado, quem, item, qtd, obs, status, quitado_em, atualizado_em, atualizado_por) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(quando, usuario, c.lado, c.quem, c.item, c.qtd, c.obs, c.status, c.status === "quitado" ? quando : null, quando, usuario)
      .run();
    await db.batch([sqlRegistro(db, usuario, null, "registrou vasilhame", { lado: c.lado, quem: c.quem, item: c.item, qtd: c.qtd })]);
    return { ok: true, id: r.meta && r.meta.last_row_id };
  }
  const m = caminho.match(/^\/api\/vasilhames\/(\d+)$/);
  if (m && (metodo === "PATCH" || metodo === "DELETE")) {
    const id = Number(m[1]);
    const atual = await db.prepare("SELECT * FROM vasilhames WHERE id=?").bind(id).first();
    if (!atual) throw new Erro(404, "registro não encontrado");
    if (metodo === "DELETE") {
      exigirAdmin(sessao);
      await db.batch([db.prepare("DELETE FROM vasilhames WHERE id=?").bind(id), sqlRegistro(db, usuario, null, "apagou vasilhame", { id, quem: atual.quem, item: atual.item })]);
      return { ok: true };
    }
    const c = vasCampos(await corpo(), true);
    const ks = Object.keys(c);
    if (!ks.length) throw new Erro(400, "nada para mudar");
    const quando = agora();
    if ("status" in c && c.status !== atual.status) {
      ks.push("quitado_em");
      c.quitado_em = c.status === "quitado" ? quando : null;
    }
    const sets = ks.map((k) => k + "=?").join(", ");
    await db.batch([
      db.prepare(`UPDATE vasilhames SET ${sets}, atualizado_em=?, atualizado_por=? WHERE id=?`).bind(...ks.map((k) => c[k]), quando, usuario, id),
      sqlRegistro(db, usuario, null, "status" in c && c.status !== atual.status ? "vasilhame " + c.status : "editou vasilhame", { id, quem: atual.quem, item: atual.item }),
    ]);
    return { ok: true };
  }
  throw new Erro(404, "endereço não encontrado");
}

const DEV_MOTIVOS = ["quebrado", "errado", "vencido", "outro"];
const DEV_STATUS = ["pendente", "andamento", "devolvido"];
function devCampos(d, parcial) {
  const out = {};
  const txt = (k, max, obrig, rot) => {
    if (parcial && !(k in d)) return;
    const v = String(d[k] ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, max);
    if (obrig && !v) throw new Erro(400, "preencha " + rot);
    out[k] = v || null;
  };
  txt("produto", 120, true, "o produto");
  txt("fornecedor", 80, true, "o fornecedor");
  txt("nota", 60, false);
  if (!parcial || "obs" in d) out.obs = String(d.obs ?? "").trim().slice(0, 500) || null;
  if (!parcial || "motivo" in d) {
    if (!DEV_MOTIVOS.includes(d.motivo)) throw new Erro(400, "escolha o motivo");
    out.motivo = d.motivo;
  }
  if (!parcial || "qtd" in d) {
    const q = Number(String(d.qtd ?? "").replace(",", "."));
    if (!(q > 0) || q > 100000) throw new Erro(400, "a quantidade deve ser maior que zero");
    out.qtd = Math.round(q * 1000) / 1000;
  }
  if (!parcial || "status" in d) {
    const st = d.status == null && !parcial ? "pendente" : d.status;
    if (!DEV_STATUS.includes(st)) throw new Erro(400, "situação inválida");
    out.status = st;
  }
  return out;
}
async function devolucoes(db, sessao, metodo, caminho, url, corpo) {
  exigirAdmin(sessao);
  const usuario = sessao.nome;
  if (metodo === "GET" && caminho === "/api/devolucoes") {
    const st = String(url.searchParams.get("status") || ""),
      forn = String(url.searchParams.get("fornecedor") || "");
    let sql = "SELECT * FROM devolucoes WHERE 1=1";
    const args = [];
    if (DEV_STATUS.includes(st)) {
      sql += " AND status=?";
      args.push(st);
    } else if (st === "abertas") sql += " AND status<>'devolvido'";
    if (forn) {
      sql += " AND fornecedor=?";
      args.push(forn);
    }
    sql += " ORDER BY (status='devolvido'), criado_em DESC LIMIT 1000";
    const [rl, rf, rp, rc] = await db.batch([
      db.prepare(sql).bind(...args),
      db.prepare("SELECT DISTINCT fornecedor FROM devolucoes WHERE fornecedor IS NOT NULL ORDER BY fornecedor COLLATE NOCASE"),
      db.prepare("SELECT DISTINCT produto FROM devolucoes ORDER BY produto COLLATE NOCASE LIMIT 500"),
      db.prepare("SELECT status, COUNT(*) AS n FROM devolucoes GROUP BY status"),
    ]);
    const lista = rl.results;
    const forns = rf.results.map((r) => r.fornecedor);
    const prods = rp.results.map((r) => r.produto);
    const cont = {};
    for (const r of rc.results) cont[r.status] = r.n;
    return { lista, fornecedores: forns, produtos: prods, contagem: cont };
  }
  if (metodo === "POST" && caminho === "/api/devolucoes") {
    const c = devCampos(await corpo(), false);
    const quando = agora();
    const r = await db
      .prepare("INSERT INTO devolucoes (criado_em, por, produto, fornecedor, motivo, qtd, nota, obs, status, atualizado_em, atualizado_por, devolvido_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(quando, usuario, c.produto, c.fornecedor, c.motivo, c.qtd, c.nota, c.obs, c.status, quando, usuario, c.status === "devolvido" ? quando : null)
      .run();
    await db.batch([sqlRegistro(db, usuario, null, "registrou devolução", { produto: c.produto, fornecedor: c.fornecedor, qtd: c.qtd, motivo: c.motivo })]);
    return { ok: true, id: r.meta && r.meta.last_row_id };
  }
  const m = caminho.match(/^\/api\/devolucoes\/(\d+)$/);
  if (m && (metodo === "PATCH" || metodo === "DELETE")) {
    const id = Number(m[1]);
    const atual = await db.prepare("SELECT * FROM devolucoes WHERE id=?").bind(id).first();
    if (!atual) throw new Erro(404, "devolução não encontrada");
    if (metodo === "DELETE") {
      await db.batch([db.prepare("DELETE FROM devolucoes WHERE id=?").bind(id), sqlRegistro(db, usuario, null, "apagou devolução", { id, produto: atual.produto, fornecedor: atual.fornecedor })]);
      return { ok: true };
    }
    const c = devCampos(await corpo(), true);
    const ks = Object.keys(c);
    if (!ks.length) throw new Erro(400, "nada para mudar");
    const quando = agora();
    if ("status" in c && c.status !== atual.status) {
      ks.push("devolvido_em");
      c.devolvido_em = c.status === "devolvido" ? quando : null;
    }
    const sets = ks.map((k) => k + "=?").join(", ");
    await db.batch([
      db.prepare(`UPDATE devolucoes SET ${sets}, atualizado_em=?, atualizado_por=? WHERE id=?`).bind(...ks.map((k) => c[k]), quando, usuario, id),
      sqlRegistro(db, usuario, null, "status" in c && c.status !== atual.status ? "mudou devolução para " + c.status : "editou devolução", { id, produto: atual.produto }),
    ]);
    return { ok: true };
  }
  throw new Erro(404, "endereço não encontrado");
}

// ------------------------------------------------------------ entregas motoboy (complemento semanal da meta do Zé)
// Semana = segunda 00:00 a domingo 23:59. Entregas do Zé por motoboy vêm do api.py (pasta pagamento-motoboy, mesmo
// ROBO_TOKEN) ou do arquivo semanas/AAAA-semana-NN.json importado na tela. iFood é digitado à mão pelo administrador.
// Valor: bateu a meta da Liberação em 10min → (Zé + iFood) × R$ 2,00; não bateu → zero. Os R$ 5,50 do dia não entram.
const MB_EXTRA = 2;
const mbChave = (seg) => "motoboys_" + seg;
function mbSegunda(s) {
  const v = String(s || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Erro(400, "semana inválida");
  const d = new Date(v + "T12:00:00Z");
  if (isNaN(d) || d.getUTCDay() !== 1) throw new Erro(400, "a semana precisa começar numa segunda-feira");
  return v;
}
function mbContagem(o, rotulo) {
  const out = {};
  for (const [k0, v] of Object.entries(o && typeof o === "object" ? o : {}).slice(0, 60)) {
    const k = String(k0).trim().toLowerCase().slice(0, 120);
    const n = Number(v);
    if (!k) continue;
    if (!Number.isInteger(n) || n < 0 || n > 5000) throw new Erro(400, `número de entregas inválido (${rotulo}: ${k})`);
    if (n > 0) out[k] = n;
  }
  return out;
}
function mbPct(v, rot) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Erro(400, rot + " inválida");
  return Math.round(n * 10) / 10;
}
// grava (ou atualiza) a parte do Zé, sem apagar o iFood já digitado
async function mbGravarZe(db, d, origem, usuario) {
  const seg = mbSegunda(d.segunda);
  const ze = mbContagem(d.motoboys, "Zé");
  if (!Object.keys(ze).length) throw new Erro(400, "nenhuma entrega do Zé na semana");
  const ant = (await lerMeta(db, mbChave(seg))) || {};
  const doc = {
    ...ant,
    segunda: seg,
    numero: Number(d.numero) || ant.numero || null,
    liberacao: mbPct(d.liberacao, "liberação em 10min"),
    meta: mbPct(d.meta ?? 82, "meta"),
    ze,
    ifood: ant.ifood || {},
    origem,
    recebidoEm: agora(),
  };
  await db.batch([sqlMeta(db, mbChave(seg), doc), sqlRegistro(db, usuario, null, "entregas motoboy: semana do Zé", { segunda: seg, origem, entregas: Object.values(ze).reduce((a, b) => a + b, 0) })]);
  return doc;
}
async function roboMotoboys(db, env, req, metodo, url, corpo) {
  exigirRobo(env, req);
  if (metodo === "GET") return { semana: await lerMeta(db, mbChave(mbSegunda(url.searchParams.get("segunda")))), extra: MB_EXTRA };
  const doc = await mbGravarZe(db, await corpo(), "robô (api.py)", "robô");
  return { ok: true, ifood: doc.ifood };
}
async function motoboys(db, sessao, metodo, caminho, corpo) {
  exigirAdmin(sessao);
  if (metodo === "GET" && caminho === "/api/motoboys") {
    const r = await db.prepare("SELECT valor FROM meta WHERE chave LIKE 'motoboys_%' ORDER BY chave DESC LIMIT 26").all();
    const semanas = r.results.map((x) => { try { return JSON.parse(x.valor); } catch { return null; } }).filter(Boolean);
    return { semanas, extra: MB_EXTRA };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/importar") {
    const doc = await mbGravarZe(db, await corpo(), "arquivo importado", sessao.nome);
    return { ok: true, semana: doc };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/ifood") {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const ant = await lerMeta(db, mbChave(seg));
    if (!ant) throw new Erro(404, "semana não encontrada");
    const ifood = mbContagem(d.ifood, "iFood");
    const doc = { ...ant, ifood, ifoodPor: sessao.nome, ifoodEm: agora() };
    await db.batch([sqlMeta(db, mbChave(seg), doc), sqlRegistro(db, sessao.nome, null, "entregas motoboy: iFood digitado", { segunda: seg, ifood })]);
    return { ok: true, semana: doc };
  }
  throw new Erro(404, "endereço não encontrado");
}

// ------------------------------------------------------------ entrada
const SEGURANCA = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) {
      if (url.pathname === "/_worker.js") return new Response("não encontrado", { status: 404 });
      const r = await env.ASSETS.fetch(req);
      const h = new Headers(r.headers);
      h.set("Cache-Control", "no-cache");
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    }
    try {
      const len = Number(req.headers.get("content-length") || 0);
      if (len > 50 * 1024 * 1024) throw new Erro(413, "arquivo grande demais");
      const r = await api(req, env, url);
      return new Response(JSON.stringify(r), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SEGURANCA },
      });
    } catch (e) {
      const status = e instanceof Erro ? e.status : 500;
      const texto = e instanceof Erro ? e.texto : "erro interno: " + (e && e.message ? e.message : e);
      return new Response(JSON.stringify({ erro: texto }), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", ...SEGURANCA },
      });
    }
  },
};

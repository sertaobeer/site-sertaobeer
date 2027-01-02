// Conferência de Caixa · Sertão Beer — versão para Cloudflare Pages (modo avançado, arquivo _worker.js)
//
// - Os dados ficam num banco Cloudflare D1, ligado ao projeto com o nome de variável DB.
// - Cada pessoa entra com a senha que ela mesma cadastra. A chave do acesso de emergência fica no segredo CONFERENCIA_PIN (Configurações > Variáveis e segredos).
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
const ESQUEMA = "2026.12.31zl";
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
    ...sqlPixTabelas(db),
    ...sqlLigarTabelas(db),
    sqlAtivadoTabela(db),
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
    // v2026.12.29m: Bebidas gelando sai do teste (pedido do Tálisson em 28/12). Uma vez só: depois vale o botão da tela.
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) SELECT 'gelar_modo', '\"ligar\"' WHERE NOT EXISTS (SELECT 1 FROM meta WHERE chave='gelar_saiu_teste')"),
    db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('gelar_saiu_teste', '\"2026-12-29\"')"),
  ]);
  // v2026.12.28t: contas a pagar usam a mesma tabela do Pix, com mais duas colunas
  // v2026.12.29u: a fila do Ligar também desliga
  for (const col of ["pix_pagar ADD COLUMN tipo TEXT NOT NULL DEFAULT 'pix'", "pix_pagar ADD COLUMN vence TEXT", "pix_pagar ADD COLUMN mensal INTEGER", "pix_pagar ADD COLUMN origem INTEGER", "pix_pagar ADD COLUMN motoboy TEXT", "ligar ADD COLUMN acao TEXT NOT NULL DEFAULT 'ligar'", "ligar ADD COLUMN conferido TEXT", "pix_push ADD COLUMN nao TEXT NOT NULL DEFAULT ''"]) {
    try {
      await db.prepare("ALTER TABLE " + col).run();
    } catch (e) {
      if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; // já existe: tudo certo
    }
  }
  // v2026.12.31zf: Pix lançado pela tela Entregas Motoboy ("dia|motoboy"). Só um pendente por motoboy em cada dia.
  await db.prepare("CREATE INDEX IF NOT EXISTS pix_motoboy ON pix_pagar(motoboy) WHERE motoboy IS NOT NULL").run();
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS pix_motoboy_um ON pix_pagar(motoboy) WHERE motoboy IS NOT NULL AND status='pendente'").run();
  // por último: se algo acima falhar, a próxima visita tenta de novo
  await db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('esquema', ?)").bind(ESQUEMA).run();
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

// v2026.12.29i: o Linx, o Zé e o iFood agora chegam ao mesmo tempo no mesmo turno. Cada um lê o turno, muda a sua parte e grava;
// sem esta trava, quem gravasse por último apagava o que o outro tinha acabado de pôr. Só grava se ninguém mexeu desde a leitura;
// se mexeu, lê de novo e refaz a mudança por cima do que está lá.
const MUDOU_NO_MEIO = Symbol("turno mudou no meio");
async function gravarTurno(db, tid, linha, doc, comandos) {
  const novo = JSON.stringify(doc);
  const r = linha
    ? await db.prepare("UPDATE turnos SET doc=?, atualizado_em=? WHERE id=? AND doc=?").bind(novo, agora(), tid, linha.doc).run()
    : await db.prepare("INSERT OR IGNORE INTO turnos VALUES (?,?,?)").bind(tid, novo, agora()).run();
  if (!(r && r.meta && r.meta.changes)) throw MUDOU_NO_MEIO;
  return gravar(db, comandos);
}
async function semAtropelar(fn) {
  for (let i = 0; i < 8; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e !== MUDOU_NO_MEIO) throw e;
      await new Promise((ok) => setTimeout(ok, 20 + Math.random() * 60 * (i + 1)));
    }
  }
  throw new Erro(409, "muita gente gravando neste turno ao mesmo tempo; tente de novo");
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
// v2026.12.29a: senha própria no lugar do PIN. Fica na mesma coluna (pin_hash), em 3 formatos:
//   "s1:p2$..."     senha criada pela própria pessoa (a única que entra)
//   "livre:<ms>"    liberada pelo administrador: a pessoa pode cadastrar a senha até essa hora
//   "p2$..."        PIN antigo: não entra mais; o administrador usa uma última vez, só para provar que é ele
const SENHA_PROPRIA = "s1:";
const senhaLivreAte = (h) => (/^livre:\d+$/.test(h || "") ? Number(h.slice(6)) : 0);
// administrador tem prazo menor, porque a conta dele mexe em tudo
const senhaLivre = (admin) => "livre:" + (Date.now() + (admin ? 2 : 48) * 3600 * 1000);
function situacaoSenha(f) {
  const h = f.pin_hash || "";
  if (h.startsWith(SENHA_PROPRIA)) return "ok";
  if (h.startsWith("livre:")) return senhaLivreAte(h) > Date.now() ? "cadastrar" : "pedir";
  return f.admin ? "confirmar" : "cadastrar";
}
const confereSenha = (senha, f) => confereHash(senha, f.sal, String(f.pin_hash || "").slice(SENHA_PROPRIA.length));
function validarSenhaNova(senha) {
  senha = String(senha ?? "").trim();
  if (senha.length < 6 || senha.length > 60) throw new Erro(400, "a senha precisa ter pelo menos 6 caracteres");
  if (!/\p{L}/u.test(senha) || !/\d/.test(senha)) throw new Erro(400, "a senha precisa ter letras e números");
  return senha;
}

// ------------------------------------------------------------ sessões e equipe
async function sessaoAtual(db, req) {
  const token = decodeURIComponent(req.headers.get("x-sessao") || "");
  if (!token) throw new Erro(401, "faça login");
  // v2027.01.02a: sessão e pessoa na mesma pergunta. O banco fica longe do Brasil e cada pergunta a mais atrasa todo toque no site
  const s = await db.prepare("SELECT s.func_id, s.nome, s.admin, s.expira_em, f.id AS f_id, f.ativo AS f_ativo, f.admin AS f_admin, f.pin_hash AS f_pin FROM sessoes s LEFT JOIN funcionarios f ON f.id = s.func_id WHERE s.token=?").bind(token).first();
  if (!s || s.expira_em < agora()) {
    if (s) await db.prepare("DELETE FROM sessoes WHERE token=?").bind(token).run();
    throw new Erro(401, "sessão expirada");
  }
  // renova no máximo 1 vez por dia (só grava se faltar menos de 89 dias)
  if (s.expira_em < depoisDe(DURACAO_SESSAO_MS - 24 * 3600 * 1000)) {
    await db.prepare("UPDATE sessoes SET expira_em=? WHERE token=?").bind(depoisDe(DURACAO_SESSAO_MS), token).run();
  }
  let admin = !!s.admin,
    semSenha = false;
  if (s.func_id) {
    const f = s.f_id == null ? null : { ativo: s.f_ativo, admin: s.f_admin, pin_hash: s.f_pin };
    if (!f || !f.ativo) {
      await db.prepare("DELETE FROM sessoes WHERE token=?").bind(token).run();
      throw new Erro(401, "usuário desativado");
    }
    admin = !!f.admin;
    semSenha = situacaoSenha(f) !== "ok"; // entrou no tempo do PIN: o site pede para cadastrar a senha
  }
  return { token, id: s.func_id, nome: s.nome, admin, semSenha };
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
      "SELECT id, nome, ativo, criado_em, ultimo_acesso, admin, pin_hash FROM funcionarios" + (todos ? "" : " WHERE ativo=1") + " ORDER BY nome COLLATE NOCASE",
    )
    .all();
  const lista = results.map(({ pin_hash, ...f }) => ({ ...f, admin: !!f.admin, senha: situacaoSenha({ pin_hash, admin: f.admin }), livreAte: senhaLivreAte(pin_hash) || null }));
  if (todos) {
    const pedidos = (await lerMeta(db, "senha_pedidos")) || {};
    for (const f of lista) {
      f.lancou = await lancouAlgo(db, f.nome);
      f.pediuSenha = (pedidos[f.id] && pedidos[f.id].em) || null;
    }
  }
  return lista;
}
async function tentativas(db, fid) {
  const nowS = Math.floor(Date.now() / 1000);
  const f = (await db.prepare("SELECT n, ate FROM falhas WHERE id=?").bind(fid).first()) || { n: 0, ate: 0 };
  if (f.ate > nowS) throw new Erro(429, "muitas tentativas erradas; espere 5 minutos");
  return f;
}
async function errou(db, fid, falha, texto) {
  const n = (falha.n || 0) + 1;
  await db
    .prepare("INSERT OR REPLACE INTO falhas VALUES (?,?,?)")
    .bind(fid, n >= 5 ? 0 : n, n >= 5 ? Math.floor(Date.now() / 1000) + 300 : 0)
    .run();
  throw new Erro(401, texto);
}
const idPessoa = (v) => {
  const fid = Number.parseInt(v, 10);
  if (!Number.isFinite(fid)) throw new Erro(400, "escolha o seu nome");
  return fid;
};
// v2027.01.01a: administrador que vê tudo, menos o faturamento do mês e do mês passado (meta "sem_mes", lista de ids).
// Na primeira vez a lista nasce com o Moacir, que vira administrador (Tálisson, 01/01); nome repetido não entra sozinho.
let semMesPronto = false;
async function semMesInicio(db) {
  if (semMesPronto) return;
  if (!Array.isArray(await lerMeta(db, "sem_mes"))) {
    const x = ((await db.prepare("SELECT id, nome FROM funcionarios WHERE ativo=1").all()).results || []).filter((f) => /^moacir\b/i.test(String(f.nome || "").trim()));
    const f = x.length === 1 ? x[0] : null;
    await db.batch([
      sqlMeta(db, "sem_mes", f ? [f.id] : []),
      ...(f ? [db.prepare("UPDATE funcionarios SET admin=1 WHERE id=?").bind(f.id), sqlRegistro(db, "site", null, "alterou funcionário", { admin: true, semMes: true, nome: f.nome }), sqlVersao(db)] : []),
    ]);
  }
  semMesPronto = true;
}
const SEM_MES_NAO = "seu acesso não muda administradores. Peça ao Tálisson";
const semMesQuem = async (db) => (await lerMeta(db, "sem_mes")) || [];
const lerPessoa = (db, fid) => db.prepare("SELECT id, nome, pin_hash, sal, ativo, admin FROM funcionarios WHERE id=?").bind(fid).first();
async function abrirSessao(db, fid, nome, admin, acao) {
  const token = tokenNovo();
  const cmds = [
    db.prepare("DELETE FROM falhas WHERE id=?").bind(fid),
    db.prepare("DELETE FROM sessoes WHERE expira_em < ?").bind(agora()),
    db.prepare("INSERT INTO sessoes VALUES (?,?,?,?,?,?)").bind(token, fid, nome, admin ? 1 : 0, agora(), depoisDe(DURACAO_SESSAO_MS)),
    sqlRegistro(db, nome, null, acao, null),
  ];
  if (fid) cmds.push(db.prepare("UPDATE funcionarios SET ultimo_acesso=? WHERE id=?").bind(agora(), fid));
  await db.batch(cmds);
  return { token, nome, admin, semMes: !!admin && (await semMesQuem(db)).includes(fid) };
}
async function login(db, env, dados) {
  const fid = idPessoa(dados.id);
  const senha = String(dados.senha ?? dados.pin ?? "");
  const falha = await tentativas(db, fid);
  if (fid === 0) {
    // acesso de emergência: a chave fica só no Cloudflare
    const alvo = String(env.CONFERENCIA_PIN || "").trim();
    if (!alvo || !iguais(senha, alvo)) await errou(db, fid, falha, "Chave incorreta");
    return abrirSessao(db, 0, "Administrador", true, "entrou");
  }
  const f = await lerPessoa(db, fid);
  if (f && f.ativo && situacaoSenha(f) !== "ok") throw new Erro(409, "o PIN não vale mais. Atualize a página e cadastre a sua senha");
  if (!f || !f.ativo || !(await confereSenha(senha, f))) await errou(db, fid, falha, "Senha incorreta");
  return abrirSessao(db, fid, f.nome, !!f.admin, "entrou");
}
// a própria pessoa cria a senha: no primeiro acesso ou depois de o administrador liberar
async function senhaCadastrar(db, req, dados) {
  const fid = idPessoa(dados.id);
  const f = fid ? await lerPessoa(db, fid) : null;
  if (!f || !f.ativo) throw new Erro(404, "pessoa não encontrada");
  const sit = situacaoSenha(f);
  if (sit === "ok") throw new Erro(409, "esta pessoa já tem senha. Entre com ela ou use Esqueci a senha");
  const nova = validarSenhaNova(dados.senha);
  // quem ainda está conectado do tempo do PIN já provou quem é
  const conectado = req.headers.get("x-sessao") ? await sessaoAtual(db, req).catch(() => null) : null;
  if (!conectado || conectado.id !== fid) {
    if (sit === "pedir") throw new Erro(403, "peça ao administrador para liberar uma senha nova");
    if (sit === "confirmar") {
      const falha = await tentativas(db, fid);
      if (!(await confereHash(String(dados.atual ?? "").trim(), f.sal, f.pin_hash))) await errou(db, fid, falha, "PIN antigo incorreto");
    }
  }
  const sal = aleatorioHex(16);
  const guardar = SENHA_PROPRIA + (await hashPin(nova, sal));
  // só grava se ninguém cadastrou nesse meio tempo
  await db.prepare("UPDATE funcionarios SET pin_hash=?, sal=? WHERE id=? AND pin_hash=?").bind(guardar, sal, fid, f.pin_hash).run();
  if ((await lerPessoa(db, fid)).pin_hash !== guardar) throw new Erro(409, "a senha desta pessoa acabou de ser cadastrada em outro aparelho");
  await db.batch([db.prepare("DELETE FROM sessoes WHERE func_id=?").bind(fid), ...(await senhaPedidoTirar(db, fid)), sqlVersao(db)]);
  return abrirSessao(db, fid, f.nome, !!f.admin, "cadastrou a própria senha");
}
async function senhaPedidoTirar(db, fid) {
  const p = (await lerMeta(db, "senha_pedidos")) || {};
  if (!p[fid]) return [];
  delete p[fid];
  return [sqlMeta(db, "senha_pedidos", p)];
}
// "Esqueci a senha": só avisa os administradores; nada muda até um deles liberar
async function senhaEsqueci(db, dados) {
  const fid = idPessoa(dados.id);
  const f = fid ? await lerPessoa(db, fid) : null;
  if (!f || !f.ativo) throw new Erro(404, "pessoa não encontrada");
  if (situacaoSenha(f) === "cadastrar") return { ok: true };
  const p = (await lerMeta(db, "senha_pedidos")) || {};
  if (p[fid]) return { ok: true };
  p[fid] = { nome: f.nome, em: agora() };
  await gravar(db, [sqlMeta(db, "senha_pedidos", p), sqlRegistro(db, f.nome, null, "esqueceu a senha", null)]);
  return { ok: true };
}
async function senhaTrocar(db, sessao, dados) {
  if (!sessao.id) throw new Erro(400, "a chave de emergência só muda no Cloudflare");
  const f = await lerPessoa(db, sessao.id);
  const nova = validarSenhaNova(dados.senha);
  const falha = await tentativas(db, f.id);
  if (situacaoSenha(f) !== "ok") throw new Erro(409, "atualize a página e cadastre a sua senha");
  // 400 e não 401: 401 derruba a sessão na tela
  if (!(await confereSenha(String(dados.atual ?? "").trim(), f))) await errou(db, f.id, falha, "").catch(() => { throw new Erro(400, "a senha atual está incorreta"); });
  const sal = aleatorioHex(16);
  await db.batch([
    db.prepare("UPDATE funcionarios SET pin_hash=?, sal=? WHERE id=?").bind(SENHA_PROPRIA + (await hashPin(nova, sal)), sal, f.id),
    db.prepare("DELETE FROM falhas WHERE id=?").bind(f.id),
    db.prepare("DELETE FROM sessoes WHERE func_id=? AND token<>?").bind(f.id, sessao.token),
    sqlRegistro(db, f.nome, null, "trocou a própria senha", null),
  ]);
  return { ok: true };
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
  // a versão vem antes: se alguém gravar no meio, a próxima conferência percebe
  const [versao, t, c, roboStone] = await Promise.all([
    versaoAtual(db),
    parcial ? db.prepare("SELECT id, doc, atualizado_em FROM turnos WHERE atualizado_em >= ?").bind(corte).all() : db.prepare("SELECT id, doc, atualizado_em FROM turnos").all(),
    db.prepare("SELECT chave, valor FROM config").all(),
    lerMeta(db, "stone_robo").catch(() => null),
  ]);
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
    roboStone,
    versao,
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
// v2026.12.29j: código só da extensão do iFood (Robôs › Ligar em um computador). Vale apenas nas rotas do iFood; o ROBO_TOKEN
// continua valendo. No banco fica só o resumo (SHA-256): o código aparece uma vez, para copiar. Gerar outro desliga o anterior.
const resumoCodigo = async (c) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c)));
async function exigirRoboIfood(db, env, req) {
  const veio = String(req.headers.get("x-robo-token") || "").trim();
  if (/^if-[A-Za-z0-9_-]{40,60}$/.test(veio)) {
    const g = await lerMeta(db, "ext_ifood_codigo");
    const r = g ? await resumoCodigo(veio) : "";
    // v2026.12.30r: a extensão 3.7 se liga sozinha quando um administrador abre o site; esses códigos ficam em "auto" (os 5 últimos)
    if (g && [g.resumo, ...(g.auto || []).map((x) => x.resumo)].some((x) => x && iguais(r, x))) return true;
  }
  exigirRobo(env, req);
  return false;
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
    pixDireto: num(mov.pixDireto),
    outras: mov.outras && typeof mov.outras === "object" ? Object.fromEntries(Object.entries(mov.outras).slice(0, 20).map(([k, v]) => [String(k).slice(0, 30), num(v)])) : {},
    // v2026.12.21a (robô v46k): o Linx não tem caixa deste dia (ficou aberto e juntou com outro dia)
    semTurno: !!dados.semTurno,
    turnosLinx: (Array.isArray(dados.turnosLinx) ? dados.turnosLinx : []).slice(0, 5).map((x) => String(x).slice(0, 10)),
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
          // v46: bruto, cancelado, desconto, margem do grupo
          br: num(x.br), ca: num(x.ca), de: num(x.de), mg: num(x.mg),
          it: (Array.isArray(x.it) ? x.it : []).slice(0, 12).map((i) => [String((i && i[0]) || "").slice(0, 40), num(i && i[1]), String((i && i[2]) || "").slice(0, 20), num(i && i[3])]),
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
          // v21f: guarda TODAS as vendas do horário (antes jogava fora as de outro caixa do Linx e o site não conseguia separar o dia)
          })).filter((x) => x.v != null),
        }
      : null,
  };
  // v2026.12.29g: leitura com o caixa ainda aberto serve só para saber com quanto ele abriu
  const abriu = cxAbriuLinx(linx, dia);
  const cedo = cxLeituraCedo(linx.lidoEm, dia);
  if (cedo) {
    const dp = await lerDisparo(db);
    if (dp && dp.abertura && dp.dia === dia && !dp.fim) {
      // pedida pelo próprio site: guarda só a abertura, sem encostar nos campos do fechamento
      if (abriu) await cxGuardarAbriu(db, dia, abriu);
      return { ok: true, turno: tid, preenchidos: [], fechado: false, abertura: abriu ? abriu.contado : null };
    }
    linx.semTurno = true; // o caixa ainda vai vender: não vale como leitura do fechamento
  }
  return semAtropelar(async () => {
  const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
  const doc = linha ? JSON.parse(linha.doc) : { data: dia, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
  const e = (doc.entradas = doc.entradas || {});
  if (abriu && (!e.abertura || e.abertura.fonte === "linx")) e.abertura = abriu;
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
  const r = await gravarTurno(db, tid, linha, doc, [
    sqlRegistro(db, "Robô do Linx", tid, "robô do Linx", { preenchidos, recebido: linx.recebido, sangrias: linx.sangrias.length }),
  ]);
  return { ...r, turno: tid, preenchidos, fechado: doc.status === "fechado" };
  });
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

async function roboDisparar(db, env, usuario, dados, abertura) {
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
  // (se o que está rodando é só a leitura da abertura, o botão pede outra: ela entra na fila do GitHub)
  if (atual && !atual.fim && (abertura || !atual.abertura) && (Date.now() - msDe(atual.em)) / 60000 < LIMITE_MIN)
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
  if (abertura) d.abertura = true;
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
// v2026.12.31e: lista guardada em pedaços, lidos todos juntos (um por vez, a tela esperava cada um)
const lerPedacos = async (db, prefixo, n) => (await Promise.all(Array.from({ length: n || 0 }, (_, i) => lerMeta(db, prefixo + i)))).flatMap((x) => x || []);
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
    const gr = (grupos[dia] = grupos[dia] || { tot: {}, n: {}, trans: [] });
    gr.tot[id] = r2((gr.tot[id] || 0) + valor);
    // v21c: guarda cada venda (hora, valor, forma, maquininha) para o site achar o motivo da sobra/falta das maquininhas
    if (gr.trans.length < 800) gr.trans.push({ dt: dt.slice(0, 16), v: r2(valor), tp: String(v.forma || "").slice(0, 20), m: id });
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
      if (e.stoneRobo && e.stoneRobo.trans && JSON.stringify(e.stoneRobo.tot) === JSON.stringify(grupos[dia].tot)) continue;
      e.stoneRobo = { lidoEm: agora(), tot: grupos[dia].tot, n: grupos[dia].n, trans: grupos[dia].trans, gravou: (e.stoneRobo && e.stoneRobo.gravou) || {}, vendas: Object.values(grupos[dia].n).reduce((a, b) => a + b, 0), depoisDeFechado: true };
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
    const igual = linha && e.stoneRobo && e.stoneRobo.trans && JSON.stringify(e.stoneRobo.tot) === JSON.stringify(novo.tot) && JSON.stringify(e.stoneRobo.gravou) === JSON.stringify(gravou) && !preenchidos.length;
    resumo.push({ turno: tid, fechado: false, preenchidos });
    if (igual) continue; // nada mudou desde a última leitura: não mexe no turno (nem faz as telas recarregarem)
    e.stoneRobo = { lidoEm: agora(), tot: novo.tot, n: novo.n, trans: novo.trans, gravou, vendas: Object.values(novo.n).reduce((a, b) => a + b, 0) };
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
// modo "ideal"  = só os do filtro "Portfólio ideal" do Catálogo (extensão 3.5, 1 vez por dia), para o grifo vermelho da tela
const IFOOD_IDEAL = "ifood_portfolio";
// lista lida no Catálogo em 29/12/2026 (164 produtos): vale até a extensão 3.5 mandar a primeira
const IFOOD_IDEAL_INICIAL = `
03975d88-11b5-4a07-8dfa-4b76b7c5ea77|7896045506934|Cerveja Amstel Lata Sleek 350ml
04a09fb5-ecef-4730-b9bc-ad7a410544ee|7891991010832|Budweiser 330ml
0602dc4a-98d5-424f-a148-8c143c201906|7896065870510|Água Mineral Com Gás Minalba 1,5l
065d7e86-00f2-4458-8c9b-c6f9a787c9fe|7896010006315|Campari 998 Ml
08b006a5-ac98-454f-a52e-2392b13f3dae|7896445490550|Água Mineral com Gás Indaiá 500ml
0ab82ce6-8964-4119-98d5-c1c69a9da4cc|7892840825133|Salgadinho Batata Frita Lisa Clássica Lays Pacote 62g
0b358b2e-715d-436c-9420-e5b5fa5474ef|7896062800022|Água Mineral Sem Gás Petrópolis Garrafa 510ml
0c2d8c60-2744-434b-a134-57e894f7a58e|SM00201072063|Gelo Filtrado Em Cubos 3kg
0e58ec0b-dfe6-4082-930d-bd8f2022364b|7622210575999|Chocolate Bis Stacko Branco Laka 100,8g
12618b20-71f6-488f-a963-6ca87774acdb|7891149104482|Brahma Chopp 350ml
163b0020-20f4-4c06-a02d-371fa97a1734|7897395001735|Energético Tnt Energy Original Zero Açúcares 473ml
184fa197-1f4f-4479-8f4e-99b41d82ec25|SM00201072055|Gelo Filtrado Em Cubos 2kg
18ea4cf4-2f03-41c9-828b-b0e6f8a00a90|7893218002798|Smirnoff Ice Lata 269ml
1c01dafb-e3c4-4907-9155-494901ec4946|80660954097|Coronita 210ml
1ce4ae5d-b961-46b7-8d69-aeac80d1589c|7898290855034|Cerveja Long Neck Spaten 355ml
1d9b65dc-78d3-420b-a5ee-c2247aa0a403|9002490250454|Red Bull Zero 250ml
20822a09-a27a-4b23-96a2-46021ca436d8|7896806400112|Água Mineral Sem Gás Imperatriz 1,5l
231ff917-7e17-4bfa-adad-b20a744bd5a4|7892840813505|Refrigerante Pepsi Black Lata 350ml
24fe8ac7-ae6e-4d9a-bff0-17b2d984a410|7892840822460|Salgadinho Cebola Torcida 35g
2771adb5-530e-4f35-88f6-15835fc15730|7894900556063|Suco Del Valle Frut Laranja 1,5l
2947aebf-2db4-4508-a8bd-7fc4865686b7|7896062800015|Água Mineral Sem Gás Petrópolis Garrafa 1,5l
3159b97e-2242-4852-bdeb-081b54fe258b|53904218|Coca Cola Original 200ml
32a9f7ce-8612-45f3-b7b2-2532cbe8bab6|7898014855081|Água Mineral com Gás Sferrie 510ml
33586d81-8595-4bb4-8dfe-72fffddb59bc|7894900061512|Refrigerante de Limão Sem Açúcar Sprite 2l
339a6336-1acb-430e-9003-8b60acc74bcc|7622210673831|Chocolate Ao Leite Lacta 80g
35a248aa-6ccb-4ed5-b689-fa7570b23388|7891991306164|Beats Tropical Lata 269ml
381263a9-16e7-4b8c-8d69-b797885dae93|SM00201072050|Gelo Filtrado Em Cubos 10kg
39d05919-c9ee-4d67-8875-c2416978297d|7804320116816|Vinho Branco Chileno Concha Y Toro Reservado Sauvignon Blanc Garrafa 750ml
3a1b28b2-9019-40d9-8bc1-c4bfe15cb757|7894900060010|Refrigerante Sprite Zero Lata 350ml
3c5f7b6a-0f3c-4e1b-852c-d6ccb116cac4|7896045506590|Cerveja Heineken 269ml
3dc6c226-c34c-4ff0-9550-55d34035e4ae|7891991304887|Stella Artois Pure Gold 330ml
3e594ffe-6167-473e-be2c-51f36c8705e5|7898341430098|Néctar Uva Del Valle Caixa 1l
3f3f4d63-e1a9-405c-91b6-30b61ee7a4db|7898367983790|Eisenbahn Pilsen Puro Malte 350ml
4042b65e-e5cc-46ab-a4b2-e660e5a32152|9002490247386|Red Bull Melancia 250ml
40fcb34f-b1e7-47b2-bc36-1d9291ad72a3|7622210674050|Chocolate Ao Leite Lacta Diamante Negro 80g
44fa96d1-fd49-4c7c-9fd1-f4fba7b966cb|7897395001681|Energético Mango Summer Tnt 473ml
480c1d9b-c8c6-408f-b399-c3aa15c5cf1e|7898938890076|Energético Monster Zero Sugar 473ml
49b9a0e8-2379-442b-b820-5430e58bad25|SM00201071930|Carvão Vegetal 10kg
4af8cc0c-7484-4908-9750-9f501efc3e53|70847022015|Energético Monster Original 473ml
4bc0e26f-c83b-4bb1-9794-432ab192d08c|7897395031626|Energético Tnt Energy Original 473ml
4beb5f09-d70e-4580-8781-8938fedf2597|7896037913146|Vinho Tinto Suave Quinta Do Morgado Garrafa 750ml
4efe66ae-4109-45c3-8151-058da7b72a3f|7897395020101|Cerveja Pilsen Itaipava 350ml
50bf71af-cdb2-4632-a5c0-07c2d3771496|7891991011211|Cerveja Budweiser Lata 269ml
521c9927-36e0-476b-bc96-5694614a8daa|78938816|Bala Halls Extra Forte 27,5g
550209de-4ca8-48cd-bc43-c1d36d273b16|7896855901417|Vinho Pérgola Tinto Suave 1l.
562c15f0-939f-491d-8e27-aafdecd8b3c1|3000051108745|Heineken 330ml
56faa6af-07fa-4c68-9c95-b3cf3adfbdb8|99958853|Bebida Mista Fruit Mix 51 Ice 275ml
5a634dde-3efc-4638-81fe-c29f4b7e73ab|7898694892031|Mansão Maromba Whisky + Combo 1l
5ceb9017-1d3c-4be4-bc35-507df5069bd4|7892840823054|Batata Frita Ondulada Original Elma Chips Ruffles 68g
5e7267eb-ae15-4443-95ce-edc1c8ee3bc7|7892840822477|Salgadinho Churrasco Torcida 35g
5f0fc83e-4af2-4464-9755-818bf133efe4|7896341130291|Salgadinho Pimenta Mexicana Torcida 100g
60a7d304-a83e-43ca-af8a-17b53f52527a|70847022206|Energético Monster Ultra Zero Açúcar 473ml
61075700-099b-4d24-9674-7574ebdeb78d|7892840822668|Salgadinho de Milho Sabor Churrasco Torcida 120g
61416f1a-ee28-4711-a1f2-27b5b11b0459|7890000251440|Salgadinho de Churrasco Torcida 70g
62082804-2422-4deb-bd8b-c22e15eda099|7891149101689|Skol 350ml
6234c1cb-9826-43f0-94f2-167eb823f315|7894900027013|Refrigerante Coca-Cola Original 2l
626e324e-7c8b-4608-bde7-5e9df349d766|7891050005519|Whisky 12 Anos Chivas Regal 1l
62fce32b-e4e1-4cd1-a2c5-4a5e0af42f56|5000291020720|Tanqueray 750ml
65080f33-df6e-4a1b-8608-48057bc88592|7898228200073|Água Mineral Sem Gás Santa Rita 1,5l
65933c5f-c1e1-466f-8ba0-fb98fc9a8335|7898149108718|Cerveja Corona 330ml
65f47abd-0a52-4beb-925f-72bc2b9cdc96|7892840813444|Refrigerante Pepsi Black Sem Açúcar 2l
6646e2fa-0a78-4045-88ef-607bdc364902|7894900550061|Bebida Mista Uva Del Valle Frut 1,5l
66a7e070-ac12-4591-84cf-313f69595562|7892840820299|Salgadinho Sabor Churrasco Torcida Jr. 38g
67d68282-412c-4c22-a2f9-755c834e9553|SM00201071999|Carvão Vegetal 1kg
68948e2d-23dc-4d0b-a606-8629d45c7add|7891991016223|Stella Artois 350ml
697f2871-acdd-460d-9f68-45579536d2d7|27891149106639|Beats Gt Lata 269ml
69918fd7-e60d-4e34-968b-acc2ffaa7e8d|7896445490116|Agua Mineral Sem Gás Indaiá 1,5l
6a605e4e-15d7-483d-9d43-60ce9d4988cb|7898441300833|Refrigerante Sprite Lata 350ml
6b88f972-07bb-4b86-8245-b73452c2e4bc|7898962676288|Salgadinho Cheetos Onda Requeijão 90g
6cbcd3a3-8f72-4107-8380-18c11bda5e81|7896004041094|Isotônico Laranja Gatorade 500ml
6e4ceddb-0804-440e-866a-aa6198048cf8|7897395001032|Cerveja Puro Malte Petra Origem Garrafa 330ml
6f6cd6f5-eb8e-4309-9648-b0795587fed3|7896445472174|Água Mineral com Gás Indaiá Garrafa 1,5 Litro
747c17bd-ea5b-43af-b0c7-0bc10cc761e8|7312040014040|Vodka Absolut 1 L
74d64cd1-6b3d-4366-804b-b144a18482d0|SM00201072000|Carvão Vegetal 2kg
769737e4-aca3-4768-acc2-4dbb8a38deec|7891991295055|Corona 350ml
77942687-dd24-4fd3-a0ed-77c64b66e13b|7622210575630|Barra de Chocolate Branco e Ao Leite Lacta Diamante Negro e Laka 80g
79a07b1b-cdf9-4cbd-b9ae-601c04b11958|7896341130260|Salgadinho de Trigo Sabor Cebola Torcida 120g
7a480af0-543e-4222-b99a-c238c137cd01|7892840822590|Salgadinho de Trigo Churrasco Torcida Pacote 60g
7b299a2e-8c02-4b84-bb49-17ab96419f7f|4673210001028|Guaraná Antárctica Zero 2l
7fb0b94b-3337-4cac-b592-1368a863a06e|7892840822507|Salgadinho Pimenta Mexicana Torcida 35g
81a98030-24f2-47a6-aa57-f4128441ee63|7891991015493|Cerveja Pilsen Original Lata 350ml
838850fd-e844-4658-b328-18710fd70470|53904225|Coca-Cola Zero 200ml
84a108eb-c359-41e6-93be-2e72dc019253|7897569700013|Água Mineral Sem Gás Lind'Água Garrafa 500ml
850aa118-b8c4-42f4-82f0-e8c68c0a3004|7804320116846|Vinho Chileno Tinto Meio Seco Reservado Cabernet Sauvignon Concha Y Toro 750ml
87d08e08-b72e-4364-836d-7be7d83ee322|7892840820275|Salgadinho Sabor Cebola Torcida Jr. 38g
8f938795-0cbc-4e77-b709-c37778565120|7897520812823|Água Mineral Com Gás Lebrinha 500ml
900af6f4-bd61-4410-b012-23735f8ed1a7|5000196001640|Whisky Black & White 1l
90ac1a42-2c78-4a0d-8e17-d9212a67cada|7896371002094|Refrigerante Zero Coca Cola 250ml
9309522a-279b-4c6f-8c6e-b4199447cb3f|7891991306485|Cerveja Stella Artois Pure Gold 350ml Lata Sleek
93fcfd82-ae79-4a72-9971-12f835e316ac|7890261005776|Bebida Smirnoff Ice 275ml
985802e4-7606-4671-9434-602fac5587b0|7896537500235|Água Mineral Sem Gás Pedra Azul 510ml
98f4c39c-00e3-4178-975a-5f37374a5ab8|7892840822576|Salgadinho de Trigo Cebola Torcida Pacote 60g
9ce9f58e-2152-4698-9f43-cb3582af2761|7777716458267|Água Mineral sem Gás Crystal 1,5l
9d0ff14b-dfc7-49fd-9404-f06c2a12cf8b|SM00201072034|Carvão Vegetal 3kg
a13b1bd3-3d63-444d-8697-6c208754c058|406460037233|Cachaça 51 Tradicional 965ml
a1d0bab5-aae9-45e8-a887-449f2134c643|500329002537|Gin Beefeater 750ml
a1eb9b51-cc1d-449d-a487-438f0f6cfe8d|7892840822446|Salgadinho Queijo Nacho Doritos 120g
a2c794f2-fb8b-4701-b413-3eb7e675fce9|7891991010481|Cerveja Budweiser American Lager 350ml
a354e806-2775-4a5e-9651-b7a86e47cc07|7896537500037|Água Mineral Sem Gás Pedra Azul 1,5l
a4df44ea-fc61-4eb2-954b-cc72c8d374cd|7896045506415|Cerveja Ultra Amstel Puro Malte Sem Glúten Lata 269ml
a5944ee4-f253-4432-9f6a-3ea7cb822be1|7892840816858|Salgadinho Pimenta Mexicana Torcida 70g
a6038ada-01d3-4018-be3c-ae7fae833254|7894900531008|Água Mineral com Gás 500ml
ab1c585d-b9d7-4009-a49a-23b8c19df23f|5000267105161|Johnnie Walker Red Label 1L
ac546c92-4d68-4566-92f9-684306d1e54f|7891991000826|Refrigerante Guaraná Antarctica Lata 350ml
acf4dcfb-2612-4b0c-b290-67a51913329b|7891991307185|Beats Red Mix Lata 269ml
ad45e3b2-e094-4590-82fa-0e69aea4f562|7892840814724|Amendoim Japonês Elma Chips 145g
ae0fe71a-58ce-477e-bb8b-b73163332482|7896445490086|Água Mineral Sem Gás Indaiá 500ml
ae588159-ab59-4cd5-85f3-5e3ae6322df9|7804320116921|Vinho Tinto Chileno Carmenere Concha Y Toro 750ml
ae9e6fc8-6240-403e-95dd-44141b6c71cd|7898904771606|Devassa Puro Malte Lata 350ml
b087aec8-7109-422f-bcd9-d0bd9462d9b3|7892840143022|Amendoim sem Pele Elma Chips 100g
b544a93c-b77f-4b12-b3ab-22c6c287c738|7804300003227|Vinho Santa Helena Reservado Sauvignon Blanc 750ml
b62a21f3-888a-4c38-8dac-453e3901210e|7893218000343|White Horse 1l
ba3ca1a7-5c4c-4a86-9e44-d71b5ae5fe3e|7891149105564|Beats Senses Lata 269ml
ba3e4e5f-17a9-45d9-9600-07e3d2afe5ef|620213190000|Gin Bombay Sapphire London Dry 750ml
bc137c19-c779-4153-822b-e2a2ea874eb9|78935495|Cerveja Heineken L.Neck 250ml
bdf6a4da-e094-45a5-a390-f6bd84ad0300|7896045506040|Cerveja Heineken 0.0% Álcool Lager Puro Malte Long Neck 330 Ml
bf10a252-bfe8-47f9-83c8-5f3bd1e4c160|7892840142124|Amendoim Frito e Salgado Elma Chips 40g
c2b43aad-89ea-463a-bf71-0a3bdb9773fc|82184200698|Jack Daniels 1l
c480a9ac-471c-4786-8c0c-842d9e350f40
c4c09e29-0299-4dd7-bc74-79814e309907|7894900010015|Refrigerante Coca-Cola Original Lata 350ml
c4d5ce59-d378-4f9e-8a2e-8a5ca4da9169|7898341430036|Suco Del Valle Néctar Pêssego 1l
c7b56dbe-633b-4f92-9947-c719dffc80b6|7896065880106|Água Mineral Sem Gás Minalba 1,5l
c83f2770-5bb6-4a53-853f-faee8f5cf59c|7896010002362|Vodka Smirnoff Garrafa 998 Ml
c8bea62b-475b-4f0b-aab7-f418a944894c|7898222290063|Água Mineral com Gás Crystal 1,5l
c8fc0af8-fa6c-4a6b-9440-c0314bbde825|7895800309780|Goma de Mascar Trident Melancia 8g
c98cce53-b4bf-49cb-93b7-5ba057c8a427|7891991001342|Refrigerante Guaraná Antarctica 2l
ca87e70e-7081-4bd1-ae8a-e0961de31d77|7894900700015|Refrigerante Coca-Cola Sem Açúcar Lata 350ml
cd448c82-7fef-467f-b926-67754ac819c2|7890000039673|Cerveja Long Neck Sol 330ml
ce165499-e160-47d3-a6d2-c5f462a43ca7|SM00201072053|Gelo Filtrado Em Cubos 5kg
ceb4c7c0-4528-4e2b-8fca-26503b5f1f4c|7896045506873|Cerveja Heineken Lata Sleek 350ml
d302713c-c9e1-4c81-9413-e09919621f92|SM00201072040|Carvão Vegetal 5kg
d3d1ca54-91f7-4f59-bf2b-823a52e1c2c9|7892840823375|Batata Frita Lisa Clássica Lays 70g
d7621843-d9c3-4ddb-b3d7-d612af28df42|7891991301039|Cerveja Stella Artois 330ml
d7a04ed2-cf55-4f51-83e0-83d8c23d2576|7898196701121|Água Mineral Sem Gás Crystal 500ml
d8e742ac-3df9-4764-a77c-085b0c98933d
daaed9ad-6c8e-48dd-8b50-64807271c127
dba2a584-9433-484d-b36b-f33c9a97d81d
de4c1689-00d2-4cd3-b14f-7a6e4416314e
e0ebb3d7-aa0e-4fa7-9c33-e9bbd09c290e
e189a176-7ec8-48ce-b610-48a0fe2ee40e
e329f65b-6269-44f8-9554-9aad0653fa5a
e330400c-ae05-4e08-8c78-0b506915f547
e4323d12-6874-42b4-92c3-659ae79a9f39
e506c121-bda9-4820-9441-e6664665f419
e898cecc-cf70-4bd7-8cd9-30e60f9c3099
e8b9462c-f56e-4e4c-bd89-47fc5baeb974
e934721f-302a-4d3f-9496-2be5092aa884
ec1ba4f7-e415-4d26-b664-8e1bd720b0ab
edd4de74-5fa6-4af9-ac29-d4536b9d41ac
edf587f8-292d-4019-8288-cc62277c2bf7
ee3ae7a3-7940-44a4-b605-11c5a6c7c490
ee5f5606-f165-4f81-9fb4-b665762d038a
ee95e9eb-a283-4ef4-94b1-f197584da1be
f102e6e3-9a5f-4b65-aa70-03aeb5927efb
f12b9644-b89d-46d7-bf57-193a75c49290
f42eb405-9b7f-4e64-b144-1a18b817b44e
f5a18b02-0a09-4da0-af34-36865644a73f
f8679079-fa5f-4100-abfd-e4aef291ff5c
f8721eb9-0358-4d2d-aa0d-a1a07307a3fa
fb8d10b1-5605-4990-ae21-4dc22a1eb7bc
fbaa3853-2158-4d83-b005-0e0b75fc63f0
fc1e1ca0-22b8-465c-ab22-2f81f072a172
fcd72813-9da1-4eca-a771-f4741de18fee
fea30b7d-fa40-4543-b93d-b2090ff1444f
`.trim().split("\n").map((l) => l.split("|")).map(([id, ean, nome]) => [id, nome || "", ean || ""]);
// v2026.12.30m: catálogo do iFood da loja (código no iFood, código de barras e nome), lido em 05/12 e completado em 29/12.
// A tela do iFood só deixa ler 4.000 produtos, e a leitura do catálogo inteiro às vezes para no meio: o que faltava aparecia como "não achei".
const IFOOD_BASE_EM = "2026-12-05T18:15:04.095Z";
const IFOOD_BASE = `
000148a8-4aaf-4db9-acdf-c700e690c320|7892840817343|Salgadinho de Milho Wasabi Doritos 78g
0015f26d-b046-4be3-b9b7-4bcd905cc90b|7896273100928|Cachaça Terra Roxa Garrafa 965ml
0017684e-f3bd-4f81-8846-61ad62118d55|7896090704767|Álcool com Bicarbonato Zulu 1l
00335bf4-e7c8-4db4-8ed0-59385bb14ce0|7894900681178|Sprite Original 220ml
003f7562-8ca0-49c5-aa49-05d832746275|7894900061710|Sprite Garrafa 1l Garrafa Descartável
00510421-30fd-4b08-aaad-da80e4eac712|7798068480249|Vinho Rosé Argentino Susana Balbo Crios Malbec Garrafa 750ml
005d2109-82bb-4614-97a5-2d60b2dae01b|7891050000460|Aperitivo de Whisky Natu Nobilis 1l
00772be7-166d-4425-a8b0-9fc8348d648a|7804330005215|Vinho Tinto Chileno 120 Santa Rita Pinot Noir Garrafa 750ml
00805685-cc6c-4e0b-afe7-ce29eecd4e19|7898963595151|Kombucha Jabutiberry Khappy 355ml
00816493-ffd7-49c9-9a37-0c187fc661e0|7898605253272|Colorado Ribeirão Lager 350ml
008d2077-b6a7-4b68-ae1a-d4f7eb097977|7898190225388|Xeque Mate 355ml
00bff65f-4c2a-4c09-9769-3a16228e1be4|7897395060299|Cerveja Crystal Beer Lata 269ml
00c225ee-625a-4d7a-aeab-775c216e1c2f|7892840823986|H2oh Limoneto 350ml
00ce9122-daa7-4cb7-867d-48cd85cf33cd|7891991306430|Cerveja Puro Malte Pure Gold Sem Glúten Stella Artois 473ml
00d5cda7-c25a-45ed-8236-c3095a6a1655|7896045110407|Bebida Láctea Uht Cappuccino Clássico Zero Lactose 3 Corações Power 250ml
011e62f3-b984-419a-8015-7bebe3f8374c|7804320756813|Vinho Rosé Meio Seco Belight Casillero Del Diablo 750ml
01226b05-2023-45ed-a59e-c7abbe6571c0|7804684230004|Vinho Tto Seco Cab. Sauvig Reno 750ml
0129f5fd-ec23-4dfe-9d17-ab609f3ce0bf|8413423111031|Vinho Tinto Ramon Bilbao Reserva 750ml
01493917-953e-47e0-8878-177ac38cf8f4|7892840823429|Batata Frita Lisa Frango Grelhado Sensações 70g
01525292-d8bc-4e52-9285-69e87da03b49|7892840816865|Salgadinho Bacon Torcida 60g
015fa27b-8dca-478b-b054-0ff2030405f6|7891150100053|Picole Magnum Pistache 64g
016959a7-5917-40c1-a9b5-9d1cbe6e6f2e|7894900530209|Água Sem Gás Vip Crystal 350ml
016e29e7-dafe-488c-91f1-1ac7284121ce|7908047500893|Bebida Kombucha Sabor Abacaxi Com Gengibre E Hortelã Kav 355ml
01753246-d180-4c87-9634-fe0eed1a8a07|7896452100886|Vinho Arbo Marselan Tinto Seco 750ml
017d6a98-0734-4987-b570-3991d959df30|7898007221558|Energético Blue Ray Zero 350 Ml
01adcfac-f196-40e7-9308-7ca564d6f1d2|7896547500461|Coq Corote 500ml Pet Fru.Silve
01b034fd-9123-4bb4-b0d5-0e8989ba3716|7896547501161|Coquetel Pêssego Corote 500ml
01cd0fa3-0381-402a-8dc3-5afd7ec9f789|7891097104329|Bebida Láctea Uht Baunilha Zero Lactose Wheyfit Parmalat 250ml
01d29ca7-0a4b-432e-9608-3604a94f9b36|7896447500479|Água Mineral Igarape 1,5 Litro
01f9e2cf-e59e-4a07-97e9-87fab44360aa|7898902479047|Água Mineral sem Gás por do Sol Copo 200ml
01fba1a2-4d58-4bf8-91bb-198a1e28df81|7892840255442|Salgadinho de Milho Baconzitos Sabor Bacon Elma Chips 103g
02082428-aec9-48fb-a84a-e720c51de51f|4017959001022|Spaten Puro Malte 600ml com Vasilhame Incluso
020a6686-f560-4680-8759-afec69fe8031|7804300149789|Vinho Gato Negro 9 Lives Reserva Carmenere 750ml
021d55f5-6d6b-4c7d-8c9d-a3d3ae371f5b|SM00201063892|Coca-Cola 1l Retornável Troca de Vasilhame Obrigatória
02246654-13f9-481c-a031-a7ff61cbca2e|7896005310236|Suco Pronto Tial 100% Uva 1l
02303f37-7ca1-4213-86dd-62ec18ecf02b|7892840818197|Batata Frita Ondulada Queijo Ruffles Elma Chips 76g
025ab291-7cd1-41d9-a607-440c8b9d9832|735810133920|Água Coco Império do Coco 400ml
027923a7-d552-4ec6-ae6d-a6a9bd2e9523|7898994939719|Nude Leite de Aveia Barista 1l
027bfd96-6221-48ae-8da1-99397df97cd0|7891095910977|Amendoim Crocante Sabor Molho de Pimenta Yoki 150g
029166ff-1e1f-42f2-8e5e-a2d460c35261|7896581354457|Empanado Pif Paf Anel de Cebola Embalagem 400g
0297ed8e-c087-4971-923f-75115446936e|7896326100219|Suco Pronto de Açaí Guaraviton 500ml
02be15e6-8c6e-4177-aa09-ad3b167e846d|7896019602105|Bombom Ouro Branco Lacta 20g
02c11c6a-6479-420e-8827-1d4cce949afa|7891025125150|Yopro Bebida Láctea Uht Baunilha 23g de Proteínas 250ml
02c262e0-da86-465b-a762-4c4a53ab4244|7896806400006|Água Mineral Sem Gás Imperatriz 5l
02c35c80-0d23-4bef-bc5b-a86e71ecc955|7622202283338|Ovo de Páscoa Lacta Ao Leite 157g
02d14bf3-3743-4733-8fb7-5bc6150dcf00|7898955187029|Cerveja Nacional Furst Red Ale 600ml
02e63324-ee7e-4135-ba30-035b7ff4b96b|7896000597717|Suco de Manga Orgânico Pressade 1l
02f6c340-492e-4e83-a7a3-44c3f0bce7c3|5053990170371|Batata Chips Pringles Jamón 185g
02faa769-8bcb-44a0-8980-13d281c18fd5|7891000376775|Biscoito Recheado Negresco Sabor Baunilha Nestlé 90g
030c0427-98a6-42c1-bc32-d3662745ccae|7898617581769|Macarrão Instantâneo Galinha Caipira Marata 74g
032f0e23-4b02-481b-8aae-34067da087ff|602883060166|Kombucha Pod Sabor Limão Com Gengibre
0331ca01-aa24-4501-9929-b17baf9a0e33|7898080666352|Energético Sugar Free Tradicional Baly 473ml
03436c43-c90d-41d3-ad0a-68e5f67e9086|7898007221589|Energético Fantasy Zero Blue Ray 350ml
0345c488-84c1-4e18-a83d-703bfc69a946|7896023081828|Vinho Tinto Salton Volpi Merlot Garrafa 750ml
0348b5cf-a4ab-4d7e-af13-6e49eb86f4d8|7898279790394|Bala Fini Banana 80g
0352d651-b875-44fb-9d3f-f03d25ffbaf0|7898962571583|Suco Sabor Laranja Hnt 1700ml
0357c2f0-0396-43fe-a3cd-d605a2a1d149|7896045115877|Cappuccino Pronto Napolitano Power 3 Corações 250ml
0376e9a9-68a4-4aad-a9e5-57cee3cb88be|7891149100187|Cerveja Skol Lata 473ml
03835f2a-180a-4c13-8f79-a8f69bf94ac9|7896436100383|Refrigerante Guaraná Fruki Light Garrafa 2l
0390d33a-69c3-470d-a14c-6eb18b3d2da6|7898215157892|Piracanjuba Proforce Coco 1l
03939d79-f6b6-42b0-aad7-232a173ff2e2|5601213184867|Vinho Rosé Casal Mendes 750ml
03975d88-11b5-4a07-8dfa-4b76b7c5ea77|7896045506934|Cerveja Amstel Lata Sleek 350ml
03a17ac0-11be-4c5c-a56e-c7996f2f89f5|7899916918768|Suco De Laranja Integral Natural One 1,3l
03c07f75-c9e2-44f5-b23a-af61afd16edd|7898915949802|Cerveja Puro Malte Império 473ml
03c2d87d-845a-4916-8a0e-749f86a3952b|7891095031115|Batata Palha Tradicional Yoki 105g
03e4acff-74de-4b7f-8b08-0c8d4d696a8e|7891079006016|Miojo Nissin Lámen Espaguete 500g
03e627b1-1864-4e16-bee9-6788f6abfc1d|7894900360011|Schweppes Tônica Sem Açúcar 350ml
040c41b6-1b92-40a3-879b-903b471abd3e|7896050201657|Bebida Proteica Energizante Com Aminoacidos E Cafeina Energy Pro Ice Tea De Limao 310ml Moving
040d709b-b8d8-411f-8525-4b8e82693261|7892840818012|Batata Frita Lisa Barbecue Lays 80g
041e7832-536a-4c85-9f8c-d7ed2b988dfa|7798123970258|Vinho Tinto Malbec Las Perdices 375ml
0423e27b-2db3-415e-be5c-a7190b347eb2|5602720014074|Vinho Ea Tinto 750ml
042cf21e-4865-40ca-aa24-9ce7fc68668a|7898907632645|Peito de Frango Defumado Fatiado Ceratti 100g
044a238b-4aa8-4ae3-9138-e7e5419c1226|7897946400031|Vodka Rustoff Garrafa 970ml
044a5d97-fbb6-4862-8a7d-89e54ffe9346|7896972300018|Refrigerante Guaraná Vedete Garrafa 2l
04584b9d-0714-4632-a915-156f507c1321|7891991297189|Sukita Limão Pet 2 Litros
046130d5-5047-49d7-b5a4-c791781d08f2|5601096351301|Vinho Casal Garcia Tinto 750ml
0464049c-1ef9-4937-b1db-88a719d312d6|8880002707648|Salgadinho de Milho Sabor Queijo Fandangos 37g
0470979d-d68e-4d06-a7e0-1896d12a4f0c|7896435300111|Água Mineral com Gás Inga 330ml
0479faf3-8c5c-4d9b-8d73-b008904a454b|7891095026494|Chimichurri Kitano Pouch 12g
0487eb28-be27-4c31-b32d-76342ccff59b|7898080666383|Bebida Energética Baly Pro Banana 250ml
04a05adf-70e7-48fe-bacc-afe2d075c643|7622300830151|Biscoito Recheado Oreo Original 90g
04a09fb5-ecef-4730-b9bc-ad7a410544ee|7891991010832|Budweiser 330ml
04a9d3d9-83a5-4774-ba3d-51a67a0cb0d4|7898378180744|Suco Pronto Maratá Limão Caixa 1l
04ab826b-0686-4e0a-aa6b-0e16ceb173dd|7798123970289|Vinho Argentino Branco Las Perdices Torrontes 750ml
04af605e-aeac-4185-853e-a72e3a504c5f|7896336810214|Gin Tônica Ousadia 473ml
04b5b292-be71-483f-b38b-0fb0b6f9ca4d|3185370061503|Champagne Moet Rosé Imperial com Cartucho Garrafa 750ml
04b6d989-6416-4a5b-9652-7479e14b903e|5601989993199|Vinho Esporao Pe Tinto Portugal 750ml
04bdd104-1297-4df8-ae26-8123e4e9a7ad|7891095023325|Salgadinho Yoki Yokitos Anéis de Cebola Pacote 108g
04c488cf-d720-4ce3-ad4f-1aa3dea94290|7896547500607|Bebida Corote Combo Gin Melancia 1l
04c56249-1f18-4076-80dd-e206c139514b|7898192030621|Suco Pronto Sufresh Néctar Pêssego Caixa 1l
05098f65-2deb-4332-bd81-2b618cb33d9d|7898279798185|Bala Tubes Tutti Frutti Azedinhos Fini 80g
050ffce2-4b3a-4674-b014-7192b147a05f|7898172667250|Cachaca Camelinho 500ml
05171dd8-d1e3-4579-8272-3b6ad3582fe0|7891150087316|Gelato Gelartier Macadâmia Caramelizada 473ml
0517c067-2ef0-474e-b166-e960f5ae3b03|7898230715213|Cerveja Witbier Baden Baden 600ml
051da395-7a2b-40b6-af5a-7c67a7af3d74|7896050201633|Bebida Proteica Com Creatina Protein Booster Pro Morango E Acerola 310ml Moving
052b3f61-0e05-4ebc-b589-df6121445a68|3438931001945|Espumante Francês Veuve Devienne Demi Sec Garrafa 750ml
05328b25-9d07-4621-b507-e57af5191a8a|7808765750603|Vinho Sauvignon Blanc Gravedad 750ml
054d4312-f032-493f-8ecd-c11b1154c109|7898635644668|Tempero Vinagrete Br Spices 65g
054e8427-7a7b-4cad-95a8-9ac724be6751|7896496917662|Pipoca Doce Pronta Orgânica Nupoca Cacau Mãe Terra 45g
05668a9f-1fd6-48e3-9e1a-cd0ffdc532b0|7898005515413|Picolé Sabor Morango Sterbom 60g
057c0bae-a723-4578-8a9c-b425efed9ada|7892840800604|Refrigerante Pepsi 3l Garrafa Pet
0580f831-4f89-4cf9-b9ab-67245b99bc42|7893000632073|Pizza Calabresa Sadia 460g
0591daed-7cd6-431c-8d76-0b269d85d494|7894904215942|Sanduíche Hot Hit Cheddar e Bacon Seara 145g
0598a03f-efe1-42af-98a4-b9281f2c3ec5|7898994845263|Cerveja Slod Pale Ale 500ml
05afa51e-d268-4481-93d4-7d77ce1a781a|7898605255597|Refrigerante Guaraná Em Lata Mikes 269ml
05c68590-748b-47e4-8dcf-6daca36bbe08|7897507404614|Cachaça Mentinha Japira 935Ml
05e35c0c-5b6f-458d-a86c-23be859fce0f|7898341430012|Suco Del Valle Néctar Manga 1l
0602dc4a-98d5-424f-a148-8c143c201906|7896065870510|Água Mineral Com Gás Minalba 1,5l
06057ce6-2317-4040-8852-b28a014bde2c|7898557011029|Chips de Batata Doce Azeite E Manjericão Roots To Go 22g
0609a7a9-20ee-4b94-85ad-76e5d85e427b|7896023083938|Espumante Salton Brut Rosé 750 Ml
060b8a66-3c52-4a79-8a0c-52deb9afc515|7897158100767|Cerveja Pilsen 4,8% Ashby 600ml
060e2a5e-0a43-4ea4-a21c-d98ea7dd2cde|7808725408605|Vinho Ventisquero Gran Reserva Sauvignon 750ml
0619743f-58d2-4fae-a07b-7a61da370f6b|7898080665010|Energético Baly Morango E Pêssego Das Galáxias 2l
0625e214-8427-4782-8306-9a97f6f58a4c|7897736410271|Vodka Ice Limão Perestroika 275ml
062de770-8c68-4fb7-bf09-e2b7866af2c0|7898923217697|Xarope Concentrado Guaravita 1l
0638c38d-0c0a-4e49-8d05-44c027802efa|3092718620417|Xarope Gengibre Mathieu Teisseire 700ml
063a648b-1655-4681-a47d-b8a45eb8aac0|7898968881143|Picolé de Umbu Capelinha 60g
063dea40-1aa9-4181-ae30-048aaace5dc7|7891330018994|Chocolate Stikadinho Go Morango Neugebauer 120g
0658f984-d244-46e9-8656-9f454439341f|751320333650|Agua de Coco Quadrado Natural 200ml
065d7e86-00f2-4458-8c9b-c6f9a787c9fe|7896010006315|Campari 998 Ml
0675118c-b7ff-4ee8-86b8-7a1a105cf280|751320178626|Gelos Em Cubos 3kg
069cdea2-f4c6-4813-bc6c-8f52d626a708|7891991304849|Beats Caipirinha Long Neck 269ml
06b8dd6e-6455-4d17-9d67-26afd887d5b0|7896579340165|Refrigerante Sabor Limão Zero Açúcar Hydro 500ml
06cb5fdb-ee78-412b-98f4-4bc14b2a2fa6|7898066560063|Água Mineral Sem Gás Kaiary 2l
07078d0f-b062-46d8-8a35-c2f52e0faba4|3500610152733|Vinho Tinto Francês Le Rouge 1818 Calvet 750ml
07163841-4769-4255-a36a-8b259134d6b5|7899413377532|Vinho Tinto Cabernet Sauvignon Angelica Zapata 750ml
07271850-80d2-4345-a037-ab7122b334f3|8054181280050|Vinho Tinto Amerigo Vespucci Merlot Veneto I.G.T 750ml
0732b45c-a40f-48e2-9bd4-0e1fc1bc8e97|7898960096576|Kombucha de Mirtilo Puroverde 350ml
074dc11e-c582-4bdd-af92-32cf73fa3ad1|7891091061888|Salgadinho Pippos Bacon Embalagem 30g
0750ad3d-77b5-4f71-9f57-13c2053387a1|5000267014401|Whisky Escocês Johnnie Walker Red Label 500ml
0752e822-e45d-44f8-a46b-07e8e6684069|7892840824921|Salgadinho de Milho Em Lua Sabor Parmesão Cheetos 80g
075542c2-9831-441d-8aef-1e4e5909234e|7804314945643|Vinho Secreto Gran Reserva Viognier 2021 Viu Manent 750ml
075bef32-5f74-40ac-98c8-4a63f32e637a|7896065880076|Água Mineral Sem Gás Minalba 2,5l
07929481-99c0-426e-a437-28a7c07e94ce|7891962067346|Bolinho Chocolate Recheio Baunilha Bauducco Pacote 40g
079b5a8a-871c-48d9-9f8e-f4d7c71c07d3|7896022207397|Macarrão Instantâneo Galinha Caipira Todeschini 85g
079b8cbc-d928-4b4e-aae8-29b9859ca730|7804300003234|Vinho Santa Helena Reservado Cabernet Sauvignon 750ml
07af0a1b-6a02-4588-ba41-2e5edf609fa3|8003295002270|Vinho Tinto Poggio Della Quercia Sangiovese Rubicone Garrafa 750ml
07bdd805-ca28-4d91-9cd2-252fede1cc90|789422671037|Gin Eternity London Dry 950ml
07c56962-1e7c-4c2d-9186-9353f0d31938|7899975801964|Picolé Kitkat de Chocolate Nestlé 61g
07cb5f19-bb2c-483f-9f88-5efe0d3cffc7|7622210961716|Chocolate Amaro 40% Cacau Lacta 90g
07d5077d-f44a-48c3-996b-6645a318627c|7892840818821|Biscoito Cookie Choco Xtreme Chocolate Toddy 47g
07d8ff4a-f509-48ef-a221-12e8d8a3ed22|7401005008627|Rum Centenario Xo Zacapa 750ml
07dbbae9-aef6-4a40-a516-7b0b0063b810|7899916918850|Suco de Uva Misto Natural One 1,7l
07df697a-02e6-4104-a8bd-bc2002be40e6|7892840812386|Refrigerante Pepsi 1,5l
07f3d56d-be21-45d7-bd3e-471cd5dc3bc4|7896436100642|Água Mineral com Gás Água da Pedra Garrafa 500ml
07f4bb26-79cd-4300-8843-48b2ae79aab3|7896267773299|Vinho Tinto Suave Bordô San Martin Garrafa 2 Litros
08026ad1-f910-4bcd-81bd-fbb7655f9ff6|7898617581745|Macarrão Instantâneo Carne Marata 74g
081c3bb9-ee5e-419d-b958-137a0cb7792c|7892840825027|Salgadinho de Milho Cheetos Crunchy Requeijão 78g
082859eb-188e-4457-ab6b-6d0892acdddb|7896023083617|Vinho Branco Salton Flowers Garrafa 750ml
083c81d4-c4a0-453e-8615-bbd0a5aa62ec|9002490268121|Energético Morango E Pêssego Red Bull 250ml
084336e1-3fbd-4ab2-bd73-5f8fb32b8c65|7891150100855|Magnum Bombom Classico 164g
0857444d-1a6c-42ad-9171-707aaec85070|7804671790122|Vinho Tinto Chileno Carmenere La Colina Valle Central 750ml
085b0f64-c84d-46bc-9d02-3393da10a3ef|7891091061659|Salgadinho Pippos Queijo Embalagem 75g
085f883f-7159-4308-9db0-be84760fd321|7898994105732|Cachaça B Honey 750ml
08647af1-fc3c-4a17-9014-3b0a6459bd24|7896110100814|Sal Grosso Lebre Marinho Para Churrasco 1kg
086a2222-be21-4363-a7f6-c965589adfed|7898064011666|Bebida Láctea 15g de Proteína Sabor Chocolate Zero Lactose Yobem 250ml
089ae54a-7113-4a29-a67c-03bf8b98f8fc|7897877000294|Cachaça Salinas Cristalina 350ml
08a15bf5-faed-40a9-a925-3a72d254e4d4|7622201121068|Chocolate Oreo White Milka 100g
08b006a5-ac98-454f-a52e-2392b13f3dae|7896445490550|Água Mineral com Gás Indaiá 500ml
08b1a186-a503-4c31-b8d0-bbe1fe70f637|7891991015981|Água Tônica Gengibre Antarctica 269ml
08c8f3d6-60c0-4ba4-a05d-00924adc2c29|7896623100462|Suco de Uva Integral 100% Fruta sem Açúcar Xandô 900ml
08cc6e3e-55ea-4de6-b2c7-142aaf714a36|7891150068315|Sorvete Kibon Sundae Chocolate 1,4l
08dcd851-650f-44f8-abd5-cab3808ff595|618341194557|Copão Gin Maça 770ml
08ec9ed0-29f9-47ab-8323-e187647d549d|7898215157861|Whey Piracanjuba 15g Coco Zero Lactose 250ml
08ed6350-7a0c-4348-8bff-89d6bfc5a430|7896931615238|Chá Verde Abacaxi E Capim-Limão Campo Largo Garrafa 900ml
08f07a70-62d4-4329-9126-7abb6190f0f9|7899916917037|Suco de Laranja Natural One 900ml
091b8efb-7db3-4da4-9148-56bf9b8deed7|9002490275013|Energético Red Bull Summer Edition Maracujá e Melão 250ml
0946bebb-96fb-441a-ab6e-fded64ec7e06|7891150094840|Sorvete Kibon Minidoce de Leite 92gr
094a4ffa-23d9-47b7-aae1-60f27c46b45a|5060042641000|Batata Frita com Sal Marinho Tyrrells 150g
094c6284-7185-40f3-8f64-756f91d9fc58|7622210574657|Salgadinho Club Social Snack Pizza 68g
0958a566-b916-4ce1-8545-adf47f741b2b|7897520800059|Água Minereal Lebrinha Premium com Gás 350ml
0961e657-32bf-4c6d-b4d3-74c55bbd4e71|7898064011802|Iogurte Betânia Yobem 15g de Proteína Sabor Morango Zero Lactose 160ml
0962dcea-6247-4a3d-b9ed-253d3ce1f35e|3263810141012|Vinho Tinto Francês Le Petit Cochonnet Cabernet Sauvignon Garrafa 750ml
09706431-5414-4ea4-beb5-8005fee25eb8|7896002111904|Bebida Alcoólica Ice Sabor Maçã Verde 51 275ml
0980e231-5a6c-4240-83f9-05d43f3dc879|7896349600031|Água Mineral Sem Gás Timbu 5l
0985a35e-f167-44ac-a0e8-1fb8001aa486|7896256042702|Pipocão Gourmet Caramelo Salgado Sem Glúten Vegano Kodilar 90g
09b53c9f-4f28-404d-a278-3ee81ff2c7b1|7891515532918|Pizza Brasileira Congelada Perdigão 460g
09b5f4e1-dbe0-43e6-ba01-43a8b04f675e|7898968508934|Gin London Dry Aptk N°1 Garrafa 750ml
09cc51cf-306e-442f-a289-1b54f09b7b47|7890002707860|Vinho Reserva Carmenère Foye 750ml
09d17406-bad4-43f1-b32b-8111551b3bec|7894900184037|Drink Pronto Schweppes Gin Tônica 310ml
09e87f19-8761-4343-ac5f-628d997cb6ca|7898953148954|Bebida Mista Laranja e Proteína Prats Pro+ 300ml
09eb16fd-9ad8-49d5-8661-f9d114c7ec8b|7891091061697|Salgadinho Pippos Cachorro Quente Embalagem 75g
09ed488a-8c40-4378-a587-9b4e13db85b2|7898646130112|Suco Todo Dia Uva Do Bem 1l
09f6ed5b-3614-44ee-82c3-7afa37dd59ae|7622210571779|Refresco Em Pó Sabor Uva Tang 18g
09fa90c4-5f49-4c46-a268-02f16b09a21b|7892840818807|Cookie Toddy 71g Chocolate Extra
09fbbdb3-1fac-4d83-9481-a2ba44db2310|7804300128838|Vinho Tinto Gato Negro Carmenere 750ml
09fd417f-9827-4872-b0a4-53ecf0fd49fb|7688810568816|Biscoito Cebola com Sour Cream Club Social 141g
0a06ca2a-06c1-4011-9afa-64c9880dbc8e|7896023080487|Conhaque de Gengibre Presidente 900ml
0a294258-6c23-4a17-9b7f-0d1aa59fa552|7891079013342|Macarrão Instantâneo Nissin Lámen Sabor Galinha Picante 74g
0a2f59d3-3f07-4f8c-b557-f82b1ce15e97|7804300010638|Vinho Gato Negro Cabernet Sauvignon 750ml
0a31dc44-cb7d-48ca-8047-e959de134b6c|5601996513687|Vinho Branco Regional Julia Florista 750ml
0a4ef6c2-fdab-4a3c-815a-aaba84f0442c|7898942775314|Suco Integral Oq Uva 1l
0a4f3912-2ecf-44ab-89b9-782179da892a|7891079000434|Miojo Lámen Talharim Sabor Frango Nissin 99g
0a5ebb9c-cd79-4421-a77a-ea4632a6146f|7897184000727|Água Mineral com Gás Mineiro Pet 500ml
0a64db5f-79a1-4e0c-9be3-dbaadad1300c|7790717152101|Vinho Tinto Argentino Malbec Novecento 750ml
0a657d2f-0da6-48cb-a984-3f0af61acb61|5602168003821|Vinho Branco de Setúbal Sadino 750ml
0a6924ce-7acc-4e06-bfa6-c4a248a70420|7898994912828|London Dry Gin Atlantis 1l
0a6c337d-ff8f-4f8f-9b88-9aaf4d046e1c|7891150088764|Picolé Chocorango Turma da Mônica Kibon 40g
0a783dc3-3489-413a-82e2-059819c86f59|7896336807580|Bebida Catuaba Selvagem Mel e Limão 1l
0a8329ff-76e9-48b9-9b6e-96d5bf416735|7898377662920|Bebida Mista Caju Crystal 275ml
0a938a47-5fe2-4635-99ff-9cad9fdbb44b|7898960889352|Cerveja Session Walfanger 355ml
0aab323b-975d-4c3a-8568-80948df9e69c|7896050200728|Cachaça Velho Barreiro Limao 910ml
0aab5d4c-0ec8-4765-8ca3-d4d7227a7c4a|7892840822606|Salgadinho de Trigo Costelinha com Limão Torcida Pacote 60g
0ab82ce6-8964-4119-98d5-c1c69a9da4cc|7892840825133|Salgadinho Batata Frita Lisa Clássica Lays Pacote 62g
0abe25a7-c86c-4350-9e93-2fc040d29966|7804631228979|Vinho Branco Chileno Sauvi Veroni Go 375ml
0ac4c841-57a9-4bae-9cda-91b55024493e|7896000597250|Suco Maguary Shoot Fruit Uva 150ml
0ac7c359-ab95-4982-bb42-7f142fdb63c9|7891515549527|Salamitos da Sadia Sweet Chili 36g
0ac83d21-1084-4131-9442-bc69fc0912cc|7896000596406|Chá Pronto Hibisco, Romã e Gojiberry Natural Tea Lata 355ml
0ae044d8-b56f-45ad-966b-66e4c999120b|7730135000479|Vinho Pueblo Del Sol Tannat 750ml
0afa2a17-41da-42b2-a417-0f42650c2dc6|7898994524854|Cerveja Hocus Pocus Interstellar American Ipa Garrafa 500ml
0b00f8ca-49ec-4801-a88f-03035873a5ea|7804300123512|Vinho Santa Helena Reservado Carmenère 750ml
0b10f77d-9136-40a2-a379-0958f37a5331|7804679292857|Chile - Vinho Branco Metropolitano Chardonnay 750ml
0b1e77e0-786b-4f44-bb64-7400eebf64c3|7892840819323|Refrigerante Pepsi Black 200ml
0b2e63fa-7815-446c-8eae-5c5e4a5dc088|7898955187005|Cerveja Dark Lager Charlote Furst 600Ml
0b3576e8-28b4-4710-adb5-ad3c2daa38b3|618231963898|Gin Fizz Vanfall Mexerica e Hortelã 355ml
0b358b2e-715d-436c-9420-e5b5fa5474ef|7896062800022|Água Mineral Sem Gás Petrópolis Garrafa 510ml
0b533eb7-ee6c-4e64-9e8c-0fda9fcc6968|7896436103414|Água Mineral Com Gás Flua 500ml
0b59d059-29c6-42ee-b0da-7b9dfc51d1d3|7896000597236|Suco Maguary Uva 900ml
0b5f2e34-804b-48f8-8c54-69c8c0367bbc|7892840822965|Batata Churrasco Elma Chips Ruffles 33g
0b848fce-4f20-4325-91fe-0d97c17da0c7|5000289932479|Gin London Dry Sicilian Lemon Gordons Garrada 700ml
0bb06ca6-698c-4129-86b1-bc776be8c71c|7896045506682|Cerveja Ipa Lagunitas 350ml
0bb6a3fa-3ccb-4e8d-8abe-aa3ef233b888|7898617581455|Refresco Em Pó Uva Maratá 25g
0bb7f4cb-5a45-4093-b426-36506977b9fd|7891075030091|Picole Chicabon Chocolate 62g
0bbc5558-824c-492d-ad05-62f3e97bc6d0|7898080665874|Bebida Energética Sabor Amora com Hortelã Sem Açúcar Baly 473ml
0bfdb2e7-9b8d-4415-91de-71b68a59e908|40141577139|Licor Pistache Com Doce de Leite Bardera 500ml
0c0984cd-bd14-4690-8ff4-82eccfe2f082|700083459848|Cerveja Ekut Extra Stout 500ml
0c0ed642-2fdf-4bd2-87fc-bfcee279c2de|7891079012581|Macarrão Instantâneo Lámen Frango Assado com Limão Nissin Miojo Pacote 85g
0c11aacf-0a48-45fd-9f33-8974a8523356|7896052604975|Refrigerante Itubaína Tutti Frutti Retrô Lata 350ml
0c2d8c60-2744-434b-a134-57e894f7a58e|SM00201072063|Gelo Filtrado Em Cubos 3kg
0c3262a3-c96e-4a77-b415-05e19b178e8e|7891079013861|Miojo Instantâneo de Legumes Nissin 95g
0c346cf7-a718-4710-9719-0f5d1e26b59e|7891991300810|Refrigerante Sukita Tubaína 2l
0c4e2a22-02a8-4d78-9134-e301bae1c3e1|7894321711171|Achocolatado Em Pó Original Toddy Pote 200g
0c68efd4-6f36-4856-98c6-e94318e54fbc|7892840825232|Batata Palha Elma Chips Tradicional 190g
0c6c63aa-8af2-484e-877a-e8e5532d5afe|7891079013052|Macarrão Instantâneo Sabor Carne Defumada Cup Noodles 69g
0c894788-244b-4946-b64d-495018ca1bea|7896100503090|Suco Pronto Nova Aliança Uva Integral Caixa 1 Litro
0c8e46f3-75dd-4aad-a5ae-cea03e46fdfa|7898960096668|Kombucha Hibisco com Abacaxi Puro Verde 350ml
0cc36a85-062e-4472-b0a1-07a521f66391|7808765762484|Vinho Ch Horizonte 750Ml Rose
0cc4e4e0-8a45-44b7-8375-828f1fa6fbec|7898669340147|Cerveja Artesanal New England Backbone 600ml
0ccbe9b2-8915-41ed-8dc4-ce4bc45b9a3e|7898215158837|Bebida Láctea Sabor Cookies And Cream com 23g de Whey Protein Zero Lactose Piracanjuba 250ml
0cccc186-0d6e-4fce-ab05-250ffdde5ac8|7892840822491|Salgadinho Torcida Pão de Alho 35g
0d0bbfb2-fb3f-42d6-8e47-20f7f78e078f|8410221902915|Licor 43 de Chocolate 700ml
0d14cbe3-7823-4455-9469-949ba4fda052|7896046601775|Farofa Pronta Chinezinho Tradicional 400g
0d1adf07-d962-4c5e-966a-4f8b0a762a4e|7891097106132|Bebida Láctea Uht Milho Verde Zero Lactose Wheyfit Parmalat 250ml
0d3052fa-53c9-4697-96e1-ba932404822f|7897736409954|We Mix Bebida Mista Sabor Maracujá E Chá Verde 275ml
0d4b5446-58c6-4ad9-90ec-436692c94ec9|7896756805227|Vinho Frisante Branco Moscatel Almadén Suave 750ml
0d5c0ac9-a14b-4d04-9aef-906fa7e25c52|7892840816636|Salgadinho de Milho Onda Requeijão Elma Chips Cheetos 75g
0d626514-7df8-4042-9680-49b4bff95c1c|7798039590496|Vinho Tinto Chi. Concha Y Toro Malbec 750ml
0d6a9aa5-3bdf-4576-9bc8-1db296ba52c3|7898994524847|Cerveja Artesanal Hocus Pocus Apa Cadabra 500ml
0d77efe8-aee6-4ab9-a57a-d8ed89839b83|7898694892093|Vodka Combo Sabor Energético Mansão Maromba 1 Litro
0d88049b-c6bf-42c2-8b9d-3ebcfc79f46a|7897105250019|Refrigerante Guaraná Tuchaua Champ Garrafa 1 Litro
0d976bf8-64be-41c4-88bf-bf99e9e791bc|7891095006274|Pipoca Para Micro-Ondas Temperada Yoki Pacote 100g
0db24c6d-8d1c-42d2-8879-3656895b2691|7898005515406|Picolé de Fruta Sabor Limão Ster Bom 60g
0db5c502-14a1-468e-be6b-2fc052088632|7896002111423|Cachaça 51 Reserva Premium Unica Garrafa 700ml
0dd300ff-816f-4bce-9fbb-c5ef555b0610|8003295011548|Vinho Contessa Carola Primet Negroamarol 750ml
0ddb6b1c-a7bc-4f24-86c5-eb1b123d6c7f|7804350008012|Vinho Tinto Suave Reservado Santa Carolina 750ml
0de1d79c-5e19-457c-9f93-33fb55c35e05|7895144207759|Balas Summer Fruits Mastigáveis Fruit-Tella 92g
0decce75-2d07-44f8-8a1b-7114564328d3|7898965094232|Kombucha Maracujá Orgânica Tao Kombucha 275ml
0dedb1c6-c7e6-4897-8c8c-0843805b54f1|7804413000892|Vinho Tinto Chileno Casas Del Toqui Single Estate Cabernet Sauvignon 750ml
0df3b3be-54ba-42af-a291-213fbc3998b0|7898080664839|Energético Melância Zero Açúcar Baly 473ml
0df8140f-2d71-4fa7-ba1f-21aea23d1a1a|7896058507690|Amendoim Pettiz Natural Croc 1,01kg Dori
0e012b2b-80fa-4126-a7e5-7460d8a2a736|7891091063318|Batata Palha São Braz Scrusch 500g
0e0dfe3c-fc07-485a-a7ef-0545ecd375bb|7891164006204|Salame Fatiado Aurora Premium 100g
0e1fc2e3-436b-475e-9356-ddd22c8667a9|7790240017038|Vinho Trapiche Vineyards Pinot Noir 750ml
0e223b79-788f-496d-b8a3-e0ae27008a25|7896037918639|Gin Rocks Dry + Taça 995ml
0e38aabc-9fc9-4e67-a3da-13f395abf6b6|41001356|Cerveja Becks 350ml
0e58ec0b-dfe6-4082-930d-bd8f2022364b|7622210575999|Chocolate Bis Stacko Branco Laka 100,8g
0e5e2bbb-e843-43b1-ba06-4a4564bb68db|9411472400310|Vedett White 330ml
0e68616d-5b19-450f-9db6-967dd271c549|7896007939039|Álcool Gel Etílico 80 Fiat Lux Embalagem 420g
0e6916ed-66b8-4587-b55d-78a675930630|7898005513549|Sorvete Ster Bom Napolitano Pote 2 Litros
0e6b6dc8-42e0-4db0-9e92-65a0f3d39496|7896356600161|Vinho Jurupinga Branco Suave Dinalle 975ml
0e6ce0c1-65f0-4a7b-bd1e-ba1295091e09|7891991298827|Cerveja Duplo Malte Brahma 473ml
0e7701aa-b2e2-42eb-8300-37f4e10b6473|5604424459137|Vinho Branco Português Lisbonita 750ml
0e8b8a2b-2b18-48df-b27a-98d02a99282d|7898005514140|Açaí Congelado Ster Bom Mix Tradicional 1l
0e98a6b2-ec70-4ffa-8c7d-d3bd3c57497a|7898942053306|Energético Furioso 2l
0ea20905-c6f9-4939-932c-3625cdd66be7|7894900097504|Refrigerante Mistério Ghost Face Punch Fanta Pet 600ml
0eb6fd62-5c4c-4699-a416-3fead9267e91|7896336809959|Chopp de Vinho Draft Pink Moon 300ml
0ed9bacf-7232-4c35-9504-bdcb0f91b8fa|7892840254841|Batata Frita Ondulada Elma Chips Ruffles Sabor Cebola e Salsa 167g Embalagem Econômica
0ee0f41b-b5bc-4bee-83dc-848dd64f8102|7791200200552|Licores e Aperitivos Cinzano 1lt
0eebd98d-fa87-4847-b89a-f79624c74d00|9002490264093|Energético Red Bull Cereja e Frutas Silvestres 250ml
0efd1535-e8f7-41c6-830a-a07ede6baf6a|7891125100002|Whisky Blended Highland Cream Teacher's Garrafa 1l
0f0a4963-436e-4525-b6d8-8ba86c23876e|7898915949391|Cerveja Gold Império 269ml
0f1e626b-f65a-45fb-bdcd-189b2434abd1|7892840818784|Biscoito Cookie Baunilha com Gotas de Chocolate Toddy Chocoxtreme Pacote 47g
0f379098-43b1-45ee-99c0-f5691ff0e2b7|7898929280091|Água Mineral Sem Gás Acquissima Personalité Azul Garrafa 1,5l
0f37b62c-69d5-4258-80ab-597126b0d3ed|5741000193006|Cerveja Faxe Premium 500ml
0f3af7a0-c390-4542-97bf-dbdfcc564103|7898005515611|Sorvete Ster Kids Sterbom Sabor Morango 100ml
0f4fc7d5-8bae-4c02-ba0f-5f07a9edce44|7622210454362|Barra de Chocolate Chips Ahoy Milka 100g
0f513b69-24e0-4535-88a2-cb7e4af97e8d|7896050201046|Água Tônica Sugar 200ml
0f575e6c-f474-4d95-aea7-9d7b702999a0|7891991308014|Bebida Mista Alcoólica Sabor Maçã Verde Skol Beats Green Mix 269ml Long Neck
0f65bcb0-2c00-45e8-bff4-4223806964ee|9002490290450|Energético Red Bull Edição Winter Maçã Sem Açúcar 250ml
0f66da1f-8af8-40da-a451-1f36402efa70|7898953148848|Suco de Laranja Integral com Tampa Prats 200ml
0f7b1132-fd58-4e71-a4b2-780a6140647d|7896369636843|Água Mineral sem Gás Polar 1,5l
0f856c98-1793-4c8b-9ec9-846990b5c1c8|7899916918645|Suco Uva The Natural One Ambiente Garrafa 1,3l
0f91bda6-8034-4ea3-84f4-754c8403e007|7896039803780|Vinho Tinto Suave Cabernet Almadén 750ml
0f9b5a50-f9a5-4d09-9cd2-e6cdf7040147|7899567236532|Bolinhos de Mandioca e Carne Seca Pré-Frita Swift 300g
0fa2b1c2-6a42-4c5a-8472-ba74ad20ce07|7892840821197|Salgadinho Cheetos Onda Sabor Requeijão Elma Chips 45g
0fb19ce1-3470-4a32-9d33-ac91afe18249|7808725401392|Vinho Tinto Chileno Ventisquero Clássico Merlot Garrafa 750ml
0fba157f-4b18-4056-811d-d32dbad392e7|7891515600624|Macarrão com Bacon Carbonara Hot Bowls Sadia 300g
0fbba4eb-e6b3-4647-ab40-347a2655d11a|7896383700384|Aguardente Ypioca Limão Garrafa 1l
0fc3a747-96f6-4ac5-8c1d-ace426e5b6f1|7898641260227|Cerveja Krug 20 International Lager Garrafa 600ml
103bf050-c3ad-4d04-bfc1-c3a4542b5f61|7894321222127|Cookie Toddy Gotas de Chocolate 40g
10756db2-1173-4814-aa47-b291c13525b3|7891000305195|Biscoito Recheado Sabor Morango Bono 126g
10805b72-7c89-4374-8b83-9812ee4f6390|7896423420326|Snickers Chocolate 78g
1080d8dd-6821-4d7c-920c-017e3309fd70|7892840821081|Batata Hot Dog Ruffles 70g
10c7928b-9e17-4b07-a2ee-3b856dc1557c|7898968881310|Picolé de Chocolate com Casquinha Capelinha
10dc0e4f-361d-4243-9b20-fd3419e0787d|7898914812610|Cerveja Nacional Krug Pale Ale Calunia Garrafa 500ml
10e3c6d0-7b2a-4443-b76a-8c5c88b2f67f|7896072922387|Bebida Zero Álcool Morango Cereser Garrafa 660ml
11058b4f-28f5-448d-8697-8e0f79e70ee8|7898367984070|Cerveja Eisenbahn Pale Ale Puro Malte Lata 350ml
11154ec2-ad9e-4b26-9c6a-1e89af7e3fb7|8016921001011|Vinho Branco Bianchello Del Metauro Guerrieri 750ml
1117d959-982b-4bb7-a4b4-747a981978e7|7896050200872|Cachaça Velho Barreiro Gold Garrafa 910ml
1133fe5e-0964-42e8-b8e5-fcf553394749|7897123884036|Água Mineral com Gás Prata 510ml
113dc9e3-074a-43ca-b04a-0230fca28a48|7896002111782|Gin Tônica Ice 51 Lata 269ml
115d13c7-0e09-4293-b5a2-9fda697ee660|7622210573452|Chiclete Trident Tutti-Frutti Sem Açúcar 25,2g
115e1001-c1c9-44b7-adcb-31e0a7e7c130|7896000597939|Água Tônica Indian Citrus London Essence 200ml
115e585a-c5a6-4512-9a3a-500ea458fd90|7892840817879|Salgadinho de Milho Onda Requeijão Cheetos Elma Chips 230g
1176c5fc-8444-41b9-9a5c-dd8373a8e0c3|7891515592080|Queijo Prato Fatiado Soltíssimo Sadia 150g
11b83df3-34bf-4ec3-a8d6-13d9f2ce5660|7897507404898|Beb Mista Morango Do Amor Japira 935ml
11bcff02-3b91-41b1-8649-178c28e9ee66|7891991010580|Energético Fusion 250ml
11bd9e51-ac3b-4b67-9469-4c98f1e56fe9|7622210561886|Bala Macia Bubbaloo Morango 75g
11c5be5e-264f-4622-9080-54f60e7b98ad|7897507404843|Bebida Alcoólica Mista Jack James Orange Laranja 900ml
11c5c7ff-6641-4268-bfbd-b90d0a87985d|4269575001027|Cerveja Subzero Antarctica 350ml Un
12163ce3-7be5-45f2-9251-b05b7f4b3e4e|7896090704644|Álcool Gel Acendedor Zulu Embalagem 500g
1223a82b-5cba-4b89-92bf-4eb866c0e72e|7898960096750|Kombucha Immunity Puroverde 350ml
1234667e-7734-4c29-ae45-fa6515fc61a6|7896000595737|Chá Verde Natural Tea Laranja e Gengibre 335ml
1244ac0a-a6e4-4fb5-8779-90124c7cce3e|7896007912131|Fósforo Beija Flor Madeira Fiat Lux 40 Palitos 10un
12527c36-89e6-4a3d-9fdd-6951917e4dcc|7896756805296|Suco de Uva Integral Sunny Days Rosé 300ml
12538f57-ada7-49f5-a767-e2a2440d0941|7798159948870|Vinho Tinto Mosquita Muerta Blend Malbec 750ml
125baf52-e465-4983-94f5-23990809aca3|7891141000553|Vinho Tinto Brasileiro Reservado Blend de Tintas Saint Germain 750ml
125e96f8-1ee7-4f23-b4c9-530c82fa9304|7891991304184|Cerveja Zero Álcool Long Neck Corona 330ml
12618b20-71f6-488f-a963-6ca87774acdb|7891149104482|Brahma Chopp 350ml
12642f99-22f6-4952-9885-0e362353e149|7896383730510|Cachaça Envelhecida Cinco Chaves Ypióca 700ml
126c8279-4ef3-49b5-8c78-40da4beb17ae|7891991297172|Refrigerante de Limão Sukita Pet 2l
12727a1b-f92f-43d4-9cb1-ac85bfbd2eae|7891150089051|Picole Kibon Nutablito Max Avela
127fcac4-9944-49a0-9802-488d31ef1aca|9322214011414|Vinho Australiano Yellow Tail Pink Moscato Rosé Suave 750ml
128069c2-f63f-4dd8-8faf-d2c0691940be|7896004006482|Batata Sabor Original Pringles 114g
1281209f-35b8-42fa-afe9-e281a8e7a2b8|7898669340291|Cerveja Session Ipa Sem Álcool Backbone Long Neck 355ml
12881bed-3394-4761-8b0b-628ab5a1eb97|7892840816889|Salgadinho Sabor Calabresa Torcida 70g
12b59bb3-18a8-4200-810e-32b53afbf005|7891141019838|Suco de Uva Tinto Integral Aurora 1,5l
12d6015f-214e-4912-99e6-295087a55d41|3049614222245|Champagne Brut Veuve Clicquot 750 Ml
12de6420-3ac6-481b-bed0-6e8f3ef25116|5000289929424|Gin Premium Pink Gordons 700ml
12ee4af0-0d12-42f8-b9e0-8713dad34b7d|7896371000380|Cerveja Therezópolis Witbier Or Blanc Lata 350ml
12f58a15-e52d-47e9-8231-b9a954ef2557|7896110195162|Sal Granulado Lebre Parrilla 500g
130474ec-ecf4-49d9-9262-b8dbc181245f|618341689343|Ruby Vanfall Frutas Vermelhas 355ml
13407830-f5d5-4e5f-b1f2-41ccf7fa41e2|7898940259663|Água Mineral Natural com Gás Leven 510ml
134582f8-d8ba-406c-bb0d-f4aaa0f3cb89|7899975800240|Sorvete Nestlé Tradicional Passas Ao Rum 1,5l
13544beb-7785-452d-a29c-d588b3ac1ae2|7896780903784|Vinho Cooler Canção Uva 750ml
136566f7-3e9e-4a4d-8314-abf18999d002|7898760040069|Shake Proteico Vegano Sabor Chocolate com Aveia Para Crianças Vida Veg 250ml
13732e2a-831e-40c0-8fb5-acefc9124213|7899970400971|Barra 60% Cranberry Hershey's 85g
1384a5f9-e47c-40cc-a542-edf8725615f4|7898994541769|Água Mineral Sem Gás Floratta 5l
13858710-99f1-4f21-8c4f-0b980a499d20|9000002834994|Suplemento Pós Festa Bye Bad
138e5f33-ad48-4a4f-8f46-b820a63d5c89|7891150087781|Picolé Kibon Mescladin 63g
138ff893-8059-4ad8-a22a-c9c6f7d9aa39|7898944548053|Água Mineral Sem Gás Cristal 5l
13a178b8-2662-4406-a012-bd982dcc97e1|7896037913139|Vinho Tinto Seco Quinta Do Morgado Garrafa 750ml
13a536d2-61a3-4510-a745-bd821d9084c4|78949000398490|Refrigerante Fanta Laranja 350ml
13acbe24-b6a5-4919-8b09-ac314d2e9e45|7898902479115|Água Mineral por do Sol com Gás 1,5 Litro
13c9efdf-d84b-47a1-b0cd-4fcc41430784|7896050202166|Suplemento Alimentar Melancia & Limão Zero Açúcar Moving 500ml
13cdb36f-3bd5-459c-a263-2c97113dbbdf|7896306625695|Trento Marula 29G
13d0b14f-e09a-4e68-84ed-26f9ca7e8dea|7896034300598|Espumante Garibaldi Vero Brut 750ml
13d121a0-47ab-4ab4-a9a9-d7f7dd099451|7896196059426|Suco de Tomate La Pastina Embalagem 1l
13d22d51-a9bc-4058-86b6-c03881971487|7891025121442|Iogurte Yopro Pouch Açaí com Banana 15g de Proteínas 160g
13e8592f-a411-47ea-8c13-df0a382b21cd|7891000107836|Chocolate Ao Leite Suflair Nestlé 50g
13ed2d90-1073-4df9-8263-5d46f3d7180f|7895800430002|Chiclete Trident Tutti-Frutti Sem Açúcar - Embalagem com 5 Unid. de 8g
13f56008-4cb1-4f1f-9c92-17f6a7089396|7898605254255|Cerveja Lagoinha Walst 350ml
13f7cea8-2579-4875-8ed1-c3d963573cff|3000030771526|Suco de Laranja Bistek 900ml
1410ad8b-d3eb-477f-bf61-b6dd5303fbda|7891149104123|Cerveja Pilsen Skol 550ml
1424035b-58cc-4143-a740-91b5dcce4b9c|7891141035159|Keep Cooler Classic Piña Colada Aurora 269ml
1426b268-67fa-467d-8246-d1c2e4ab7539|7896058500714|Amendoim Confeitado Dori 70g
14320b82-d6af-403e-ab0f-9d24f6e82b60|8397430000116|Vinho Tinto Shiraz Yellow Tail 750ml
1437d017-9207-40af-b898-843d72455aa3|8033765187411|Frisante Italiano Mosketto Pink Garrafa 750ml
143be4ba-87fa-42ba-a9c7-7396e369933a|7896623100042|Suco Pronto Laranja Xandô 300ml
1442ebf2-24e6-4030-bc83-893822b27b21|7891098000163|Chá Leão 10g Camomila
147fff7e-c3d0-4090-97db-f438946d98da|7891136065208|Aperitivo Cynar Garrafa 900ml
14934346-91b9-44a6-9bab-af11e77ef3b5|7896024761293|Biscoito Recheado Sabor Morango Piraquê 76g
149cf28a-a892-4a54-b82f-68a76a380f2b|8437001185733|Vinho Tinto Espanhol Vinã Pinilla Tempranillo Garrafa 750ml
149e3950-4f95-47b9-86ac-0f6fb94f482a|5600391232346|Vinho Rosé Atlantico Unidade 750ml
14a03930-03bc-4c52-b629-c6f93c5cc940|7896110100043|Sal Refinado Lebre 1kg
14bb4a75-8e8d-436e-a309-01f7b70f191b|8005017100585|Vinho Tinto Franco Rossi Lambrusco Garrafa 750ml
14c4838c-77d9-4f68-9673-ae8ab15b1be2|7804314945612|Vinho Tinto Syrah Secreto 750ml
14e2f6ee-3e89-4fb5-bd44-7e9baa5b89e0|5000267096261|Whisky Escocês Johnnie Walker Black Label 12 Anos 50ml
14f1babd-28df-4112-a211-662d25222dca|7808765701162|Vinho Chil Sta Loreto Varietal 750ml
14fe185c-74fd-41e3-bf92-6eb10c576f29|7898968764118|Nude Shake Proteico Baunilha e Café - 250ml
150d5e34-7bd4-4b83-8692-e60466b3aaf9|7898080643070|Bebida Láctea Whey Coco e Batata Doce Zero Lactose Italac 250ml
1532d990-c733-40b9-8b3a-0979466775f3|5601252120390|Azeitona Verde Fatiada Gallo 150g
1558f7a0-17d7-4fa7-9f10-c3046befb390|7898339117321|Licor Bem Casado Morango 1l
156eff0c-0b02-4bcd-82d4-dfd2670efc12|674545000865|Tequila Don Julio Anejo 750ml
15733dd3-97ca-4c64-98bb-f9ca838fc1d6|7898925201472|Água Mineral sem Gás Teresopólis 1,5l
159b8829-154d-453c-8272-39ac54e5000d|7896022201913|Macarrao Inst Renata Lamen 85g Galinha Caipira
15d289e4-eb24-4d02-9a1f-0372c4ef8b46|7898172660121|Aguardente Jamel Garrafa 965ml
15d79399-fbff-4429-bc39-3de49da0c6bb|7622201125752|Chocolate Milka Cream Biscuit 100g
15e53c16-a5d5-4962-87d7-7edc7c90d94f|7897877000218|Cachaça Salinas Cristalina Garrafa 600ml
15e742b0-248c-4b6c-8989-75ff97ee51fa|7897877000348|Cachaça Lua Nova Alambique Garrafa 1 Litro
15ec4bfc-f17a-40cb-8246-ce1c98c0ddb3|7798123974867|Vinho Argentino Viña Las Perdices Reserva Tannat Tinto Chac Chac 750ml
15ed6f4f-f17c-4f46-8b69-f16f239a995b|7896423405743|Chocolate M&Ms Ao Leite 132g
15efb6fb-04b4-4158-9ae3-8e30537daafa|8880000498845|Batata Frango Grelhado Sensacoes 45g
15f80f84-7c7d-4a52-9702-c04acdf0c9f1|7622300370367|Chocolate Barra Milka Daim Embalagem 100g
15fa1083-7411-4272-a179-f0a557760a89|7891991002608|Refrigerante Guaraná Antarctica Zero Açúcar 1l
15fab34e-3448-4403-b805-8e7e4415caf4|7892840822903|Salgadinho Presunto Elma Chips Fandangos 160g
160d7887-2f13-4fbb-85df-f0c64bc263be|7898649350869|Chocolate Barra 70% Cacau com Colágeno Fit Food 40g
1618c615-cd67-4464-9aaa-c15927f7a6d6|7897240900947|Refrigerante Sabor Caju Zero Açúcar São Geraldo 200ml Garrafa Pet
16192762-8964-4387-8c2e-000f17b16aba|7804342005494|Vinho Branco Chileno Sauvignon Blanc Casa Crebar 750ml
1620ca20-1665-4f6a-bf3a-f87b0b5b5d9c|7898694491449|Baer-Mate 269ml - Mate com Gás e Cafeína Natural
162e7757-b4e0-4f66-b505-fa2985c2e763|5060407232065|Vinho a Lenda Alentejo Rosé Doc 750ml
163b0020-20f4-4c06-a02d-371fa97a1734|7897395001735|Energético Tnt Energy Original Zero Açúcares 473ml
164036d2-198e-4d23-b789-ea0f7a63830e|7897344800709|Água Sem Gás Naturagua 5l
1644882f-80ec-406c-8140-7d318e6e534f|7896579330074|Água Mineral com Gás Yara Pet 350ml
164c6382-ea6d-416b-b9c8-7770c85ab3de|7791203000524|Vinho Argentino La Linda Chardonnay Branco 750ml
1680ebb8-9f86-449c-bc32-5b486f269c7b|7804679292840|Vinho Tinto Red Blend Metropolitano 750Ml
1695e7c8-f695-4e41-b5d2-e38dfb1b0a23|7896756801564|Espumante Brut Terranova 750ml
16acb06b-9a89-4e04-899b-c173cc13152c|5000267102634|Whisky Cardhu 12 Anos Garrafa 1l
16da540a-e546-451c-8a5b-7351e620c230|7891091063363|Batata Palha 800 Grs Scrusch Sao Braz
16deebea-5cc8-47ea-89c5-39970aafe94f|7898557010169|Salgadinho Roots To Go Batata Doce Embalagem 45g
16e55989-bee6-47b0-b6c3-d7f17841eb44|7896005310137|Néctar Tial Maracujá 330ml
16ef859a-37a0-4809-a246-c392f5f161d3|7891125064458|Rum Superior Mosaico Bacardi 980ml
16fd933d-835b-42d4-a6f2-521de9e4cd90|631430745263|Gelo Saborizado Drink Vanfall Tropical
172c8f90-3e7c-49b2-b269-7e34efd5e3c1|7898228200127|Água Mineral com Gás Santa Rita 510ml
173bb62c-7c4f-4b26-a79c-c4650bc3820c|9002490300838|Bebida Energética Red Bull Sugarfree Cereja e Baunilha White 250ml
173d43dd-51ed-44e8-812e-46bc07247366|602883009622|Água Mineral Natural Sem Gás Entre Rios
1758d459-f500-4f01-ada6-01692f17ab07|7891091061970|Salgadinho Pippos Anime Cebola e Salsa Embalagem 60g
176b70c2-bfcc-4dc0-9cef-31729d9aa5d1|9002490297855|Red Bull Energético, Pomelo, Sem Açúcar, 473ml
176cbbf6-664f-40fd-8051-b4d479738a58|7896092501326|Batida Baianinha Coco Garrafa 900ml
17705916-3eb4-4505-a8bf-a90456e9c2a5|7804330006731|Vinho Tinto Chileno Santa Rita Merlot Três Medallas 750ml
17799ad1-ec68-447f-a5e9-e17dcbbcd8a1|7896005403907|Energético Big Zero Flying Horse 473ml
1781a0f5-37d8-4d1b-9550-e5d35fd4fea1|4067700015044|Licor Fino de Ervas Jagermeister Garrafa 700ml
1785b792-99a8-4151-9de4-0e7a6ebf9055|7896855909130|Vinho Tinto Demi-Sec Bordô Nacional de Mesa Pérgola 1l
1798f0a2-89ae-48e6-9fda-0275ca357c19|7896092505072|Batida Baianinha Coco 500ml
17be30b6-0617-4ffd-852c-475a084c2b27|240000013|Whisky Old Eight 1l
17c2e448-3fe3-4d73-bd60-18e4aaa38b2d|7898218400148|Água Mineral Natural Lindoya 510ml Garrafa PET
17c71179-9e91-41f3-90e3-8dd377f6bcda|7891991011723|Cerveja Budweiser 473ml
17c80aac-1d77-4727-830f-5d2f2d8b0ab7|602883977655|Kombucha Sabor Tangerina Jeyy 300ml
17d54615-136d-47ad-8a30-471cd4a3ebca|5601085010622|Vinho Tinto Português Pocas Ruby Garrafa 750ml
17db16da-e213-409b-a6d9-e6c3a55019f1|7891515431587|Mortadela Defumada em Fatias Soltíssimo Sadia 180g
17dd7654-852f-4075-aac0-4c64ea0f424d|7898923217772|Bebida Energética Sabor Guaraná Com Ginseng Zero Açúcar Guaraviton 500ml
17eed99b-ab1d-414e-baa2-7190b207746b|7804631228986|Vinho Rose Go Veroni 375ml
180429e1-5bfe-4957-ba5d-c3380fa4e505|7891091061918|Salgadinho Pippos Pizza Embalagem 30g
181a7b50-82cf-40c4-8c1e-660df5efbe03|7892840820008|Batata Ruffles Sabor Baconzitos Elma Chips 70g
181f2289-dea8-4f6a-b503-b277eecec4c7|7798068480393|Vinho Tinto Argentino Crios Malbec Susana Balbo 750ml
182134d0-4caf-4fa9-9310-3713d0e2e439|7898228200080|Água Mineral com Gás Santa Rita 1,5 Litro
18387cd9-c614-4a49-8717-d7d1c836a141|7898961457369|Espumante Joy Bianco Brut Veroni 750ml
183e3ffa-0bc0-4ea4-9de2-b331d8fcd57a|7898266440035|Refrigerante Dydyo Guaraná Garrafa 2l
184fa197-1f4f-4479-8f4e-99b41d82ec25|SM00201072055|Gelo Filtrado Em Cubos 2kg
186e6bc4-7061-4e5d-8d91-1d0cbd3ec8f1|7804315009917|Chile Vinho Tinto U By Undurraga Red Blend 750 Ml
1878e80c-db8d-49d9-bb10-c2a1be15ac79|7894904555659|Salame Italiano Fatiado Seara 100g
187c190c-6dcc-4eb3-b889-d18b09f79b4e|5411681014005|Cerveja Duvel 330ml
187c46e6-8e61-40cb-a5b0-a6471488ceec|7898919902378|Chá Mate Natural Do Bem 1l
188f6e09-43ef-4658-9def-579c60dff26e|7804314945070|Vinho Branco Chileno Reserva Chardonnay Viu Manent 750ml
18927bb5-fbba-4d0d-86e7-88fe900a94c5|7896005401835|Suco Concentrado Dafruta Uva 1l
189bdb70-3630-45a2-9f38-ce41d2aa5dfa|7896024761545|Salgadinho de Trigo Pepperoni Comida Di Buteco Piraquê 50g
189cb656-efcc-4c37-b7c9-55c0cfe4544b|7891149011100|Cerveja Brahma Chopp Lata 473ml
18a21a17-ee41-449b-83c1-96e9c4413798|5053990106868|Batata Pringles Sabor Paprika 165g
18a744f5-e98d-42e7-a906-b187f2e6d721|7892840822583|Palitinho Salgado Elma Chips Stiksy 76g
18b6d0aa-3aa6-44c8-a99e-3dac686d7a5d|7893218003801|Bebida Mista Alcoólica Gaseificada Passionfruit, Jasmine & Tonic Infusions Spritz Smirnoff 269ml
18c17c88-2e54-4d9c-9d43-afb82b46feb0|3159560012934|Vinho Tinto Francês Calvet Prestige Bordeaux 750ml
18d7c134-7aa5-4a71-b4f5-84310ee3204a|7898694892567|Latão Whisky Combo Sabor Energético Mansão Maromba 473ml
18dff44d-76a6-4a80-90ad-2db4ef6dc2d5|7898154171713|Suco de Uva Integral Vinhedos Do Vale Garrafa 1,5l
18ea4cf4-2f03-41c9-828b-b0e6f8a00a90|7893218002798|Smirnoff Ice Lata 269ml
18f7300c-8ed0-44d2-8f84-6968f5c7b789|7898929540065|Saquê Fuji 740ml
18ff50b0-8b79-463d-83b4-e49ef27310c8|7896267701728|Vinho Tinto Suave San Martin 1,4l
191622fd-f5bc-4a5e-99d8-ba7fb8e2f546|7898080666154|Bebida Energética Sabor Azulzinho Tuti-Frutti Edição Limitada Baly 473ml
19284b5c-0949-49a6-ad46-3cff32fe6949|7730135000493|Vinho Sauvignon Blanc Pueblo Del Sol 750ml
193251cf-e9b8-44c0-882d-0129d1d9c8e4|7896052607167|Refrigerante Limão Siciliano Fys Lata 350ml
19442048-3a11-44cf-9746-e4bb607c7b1e|7899090118640|Água Mineral Purissima 2l
19467318-66ed-4282-8d10-fe2c631bbca7|7622300992385|Biscoito Salgado Integral Club Social 144g
1947ca2c-9091-452f-978f-69a4f5ebffa8|7899975803159|Sorvete Picolé Sabor Chocolate Diamante Negro Lacta 68g
197315c4-5d6a-4385-a9bd-566ec5569a6e|7898994720935|Gin Terra Yvy Destilaria 750ml
1996e58c-df4f-44c4-ace4-3a65f93182a0|7896037913849|Vinho Tinto Quinta Do Morgado Suave Garrafa 1 Litro
19984f49-018b-4566-a6a8-0a551e6370d3|7895000520244|Vinho Fino Branco Seco Chileno Chardonnay Club Des Sommeliers 375ml
199c0cde-a504-43bd-b9e0-e804dc8d3a8e|7892840823566|Salgadinho Tostitos Toque de Sal Marinho 110g
199f7e61-2af5-4883-8b59-6e83c7cde22f|7898654710443|Água Mineral Santa Claudia com Gás 350ml
19cf08b1-7489-4b84-b974-fd6f94c60bed|1220000250406|Energético Monster Dragon Ice Tea Pêssego 473ml
19d50a29-3723-4baa-b894-0e9617d8a03f|7898931743072|Água Preciosa Sem Gas 1,5l
19d8bcbc-ba6b-43d8-85c7-f205d0ca9ef8|3045140280803|Chocolate Arroz Crocante Milka 100g
19e1df11-9edc-4fe5-a55d-fc970096cc9d|7892840808495|Isotônico de Tangerina Gatorade 500ml
1a0d1f4a-47dd-4c32-a8a7-c9d62a2344fb|7891000304839|Biscoito Banana Aveia e Canela Nesfit 160g
1a10eaba-5636-4f8b-934b-4f219a7cfac5|631430745287|Gelo Saborizado Drink Frutas Vermelhas Vanfall
1a3a4ba3-ea0b-42f9-9889-ec9a83b99d57|7891121208009|Licor Stock Creme de Menta Garrafa 720ml
1a40abec-36e1-45a2-8e97-282d24719e23|7898337980248|Pão de Alho Tradicional Zinho 300g
1a46ccc5-b095-4f3a-93a1-c41143e6bc0b|2900000169432|Salgadinho de Presunto Fandangos 37g
1a58cc01-3d6d-45f4-ad9a-c1e5928846b3|5010103932851|Vodka Ciroc Garrafa 3l
1a5df068-1c18-4a51-a279-c724389f385d|7891156020218|Suco Yakult Maçã Tp 200ml
1a68a5c8-7842-4f79-98f7-3f11cee5e4c5|7898960889376|Chope Walfanger Session Ipa 1L Pet
1a6a38c8-ef86-4ed6-9463-949822a579d1|7898649350845|Sal Marinho de Mossoro Grosso Smart 1kg
1a71dad9-1686-43d6-8c4e-7475ece23560|7898080664556|Energético Zero Açúcar Baly Garrafa 1l.
1a91055b-3731-4c88-a6db-5e0ff95a259a|7896423420180|Chocolate Snickers 40g
1a9230f7-4954-416b-9366-ab440dd711fd|7891991301138|Beats Senses Long Neck 269 Ml
1aab5c7a-3784-41d5-8b7a-d6ab1db06c82|7891097104343|Bebida Láctea Wheyfit Sabor Chocolate Parmalat 250ml
1ac38039-60eb-44c7-92e4-903de8ccfe39|7890017900027|Espumante Suspeito Branco Brut 750ml
1ac673fe-7a2f-4578-b45c-2cb92a9efd6a|7891991010061|Antarctica Pilsen 269ml
1acb5776-52c6-4c92-960a-f9499a8db331|7791540044526|Vinho Tinto Argentino Art Wine N3 Dadá Finca Las Moras 750ml
1adb53a1-ee45-44c2-abe3-c61e8876660d|7808725406021|Vinho Chileno Chilano Rosé Meio Seco 750ml
1ae4031d-851b-4dcf-8d70-d0df9518c683|7896423469837|Confeito Choc M&Ms Pct 40g Amendoim
1ae957c9-b441-4259-bc44-f3cbae7d4cbc|7898675310721|Bebida Aperitivo Amaro Vermelhão 700ml
1aeb6abe-f6a9-4fd1-8324-c88c86e00c6d|609963064748|Cerveja Severina Lager Vierbrauer 350ml
1af04432-3068-4d63-8e1c-41c333f6e26d|7898636193882|Isotônico Sorox Frutas Vermelhas Hidratação Rápida 550ml
1b09db79-af85-43ea-a822-5ea1cc80b205|7892840820022|Batata Ruffles Sabor Cheetos Elma Chips 70g
1b1dd0aa-40dd-4461-8ea0-b988f5edda5f|7891991304986|Budweiser 300ml com Vasilhame Incluso
1b2b6f34-f8cf-4b89-a65e-97a9b69dcad7|7891150091290|Sorvete Corneto Brigadeiro
1b4b8334-3f66-4c11-a332-ccda902311e4|798190259659|Bebida Mista Xeque Mate 362ml
1b516b6b-f82f-4062-9be3-53199f92a804|7897395020217|Cerveja Pilsen Itaipava 473ml
1b5e86f8-5eb0-4a64-b09b-60486d879e4b|7898964734054|Água Mineral Sem Gás Leve 1,5 L
1b63158d-af1c-4929-a428-bd066dd2f5c2|7899465202042|Energético Vulcano Zero Açúcar 473ml
1b70bfed-d55f-49a5-9086-3f0a67d05bd9|8410702055635|Vinho Branco Espanhol Mucho Más 750ml
1b7d50ed-5b67-435b-bb8f-239c1e030efb|7896005401811|Suco Concentrado Dafruta Manga Pet 1l
1b85a9af-0716-40d8-b742-58b8a11b4b4f|7891991307994|Beats Green Mix Lata 269ml
1bae61b7-6469-4c1d-856a-1ff987d2824d|7898772050032|Kombucha Tangerina Hibisco Gula Fit 280Ml
1bcc7d8d-bc7c-4312-a2ad-f4dd4cc8b128|7892840820428|Salgadinho Fofura Queijo 80g
1bd653d0-9073-4d5a-bebb-3888497be099|8054181281262|Vinho Tinto La Mancha Oro Del Toro Tempranillo 750ml
1bd79fbd-43a8-4f1b-8810-8cad1913c970|7896100503915|Quentão Aliança 1l
1bdc402b-ea17-48d0-bf50-091ecfeb4591|7896000598318|Refresh Sabor Coco Néctar 1l
1be17aaa-efc9-4d2d-9c9c-1872a53abff3|7896052607044|Refrigerante Guaraná da Amazônia Fys Lata 350ml
1be44b32-002c-48c8-b832-ba1e35aa5ee1|7898341430616|Suco Del Valle Mais Néctar Pêssego 1,5l
1bfc7867-64d4-4a02-b6fd-8c187e7a1afa|7894900184075|Drink Pronto Schweppes Mixed Gin Tonica Lata 269ml
1c01dafb-e3c4-4907-9155-494901ec4946|80660954097|Coronita 210ml
1c20ee89-288b-4f45-b6c8-c7be49a3a955|7896417205014|Macarrão Instantâneo Vilma Carne 80g
1c301e86-062b-4cc5-af8b-ff66afc71337|7900314000044|Xarope de Cranberry Monin 700ml
1c325311-d413-43dc-bae5-0cac7a4a4470|7622202283376|Ovo de Páscoa Lacta Diamante Negro 163g
1c41eb74-cc3a-4057-b927-df007bd76482|7897344800204|Água sem Gás Naturagua 500ml
1c45328a-ad1e-44bc-ad24-8f96f0043703|7896468700070|Água Mineral sem Gás Fonte da Ilha 500ml
1c46041a-4a0d-4d7f-843b-d0dad2212182|7896007541867|Absorvente Interno Discreto Médio Intimus 8 Un
1c589484-578c-4a71-bdfb-4d37abaffbf6|7896222720030|Jontex Lubrificado Camisinha Preservativo - 3 Unidades
1c76df34-1512-4403-b0fc-c556b24644e3|7898192032021|Bebida de Soja Sufresh Soyos Uva Caixa 1l
1c7b2ce4-2aa4-49f5-8f72-2dfb9d67478b|7896685200629|Vodka Kriskof Apple 900 Ml
1c7bec1e-64cd-487b-a141-35b8e6dec106|7897123883077|Água Mineral Sem Gás Prata 510ml
1c809926-b56e-433d-b842-739d99430c60|7622210565990|Ovo de Páscoa Lacta Sonho de Valsa 277g
1c8753a6-1cb1-4227-a6e1-04498c7dca4b|7898681940059|Água de Coco Aqua Coco 1l
1c88f440-16e8-4114-a91f-9ede701fdc63|7804320655246|Vinho Chileno Branco Seco Reserva Sauvignon Blanc Casillero Del Diablo 375ml
1c899519-771a-427a-8693-26b28b992a09|7896045512317|Cerveja Kaiser Lt 350ml
1c942e89-9a8f-463f-ad9f-9a4158c6c5c0|7898079006732|Preservativos Ultra Sensivel Prudence 3 Unidades
1ca7fa79-217e-4c26-a834-74268550dd2d|7891991015929|Água Tônica Antarctica 269ml
1cb0b13f-bfcb-4569-8642-f74aad8fec0b|7898080664815|Energético Maçã Verde Zero Açúcar Baly 473ml
1cc2e9ff-bce5-4f2f-8c57-65dc37222097|7891025116943|Yopro Iogurte 17g de Proteínas Natural 160g
1cc485e3-4c3b-4f13-9bb4-75674455a2cf|7896037918646|Gin Rock'S Strawberry 995 Ml
1cc69161-7db3-4aed-ad2d-a20850fc16ce|7896972300049|Refrigerante Vedete Taubaina Garrafa 2l
1ccdd25b-4466-483a-a1f9-1dc4cb812ac5|7890017900010|Vinho Suspeito Branco 750ml
1cd989be-25ec-4394-8e98-87d9769cbeb1|7898378180911|Suco Pronto Uva e Maçã Maratá 1l
1ce0edf0-fae7-4f7f-b860-5ff1fd84eefa|7894900559002|Suco Del Valle Frut Caju 1l
1ce4ae5d-b961-46b7-8d69-aeac80d1589c|7898290855034|Cerveja Long Neck Spaten 355ml
1cf3928b-3daf-4cc0-aa22-9de1368a7ddf|7895000504459|Kombucha Tangerina Taeq 355ml
1d1cfa15-76ce-4848-93a3-3290de612e44|7896371000175|Cerveja Gold Lager Long Neck Therezópolis 355ml
1d1f8a1f-a90b-4433-9dd1-a628cdea6f5b|7898014855104|Água Mineral com Gás Sferrie 1,5l
1d2b6196-4cbe-4993-a9cd-b8410efc47f8|7896100502925|Suco de Uva Aliança Embalagem 1 Litro
1d349ee2-e3bf-48ee-9007-1bdfa6a59f69|7891050001702|Rum Montilla Carta Cristal 1l
1d5852f3-e084-4fa6-a405-df7e13b9d532|7898968764125|Nude Shake Proteico Cacau - 250ml
1d594f54-69e4-46bf-a41d-f236c1bae793|7892840823368|Ovinhos de Amendoim Elma Chips 235g
1d725c4a-43c7-4bce-a3c6-67e77c640006|7804315002383|Vinho Chileno Undurraga Aliwen Reserva Cabernet 750ml
1d8e66f2-0803-4fae-8048-93b18c49510d|7896452100602|Vinho Branco Macaw Demi-Sec Moscato 750ml
1d96604f-fc1c-4d25-b27f-33cc6a793380|3263810141036|Vinho Branco Francês Le Petit Cochonnet Chardonnay 750ml
1d9b65dc-78d3-420b-a5ee-c2247aa0a403|9002490250454|Red Bull Zero 250ml
1dba4675-35f9-4fc3-9724-29f4008617f3|7894900700398|Refrigerante Zero Açucar Coca-Cola 220ml
1dceb0bf-8648-49e0-b2fe-e938c2857729|7622210565556|Biscoito com Recheio de Chocolate Chocolícia 132g
1dcee838-d627-4595-a738-fd6924bc577c|7896731303137|Gin Flowers Dry 750ml
1dd65d62-5f44-41da-a836-644e4430b23e|7891095911905|Amendoim Torrado Temperado Sem Casca Yoki 110g
1ded5800-92ac-4ae6-9edb-39b93679a0da|7898366730074|Água Mineral Sem Gás Minalinda 500ml
1df723c4-53b8-4423-a6e1-5da5f6d62198|7898292370047|Água Mineral Aquarela Sem Gás 1,5l
1e180f1c-6d73-420b-8f94-ddd18e4c8690|7898641260975|Cerveja Amber Lager Puro Malte Krug 600ml
1e1d2067-6255-4ad0-97a4-67a981f4f4e3|7891075403192|Picolé Brigadeiro Kibon 52g
1e2a0c7c-0732-42f4-8569-d9918c23d0fe|7622210709974|Chocolate Barra Lacta Laka Branco 165g
1e2e7251-028a-42cb-a0bd-a6ac00aa7194|5601012011500|Vinho Portugues Mateus Rosé 750ml
1e485a34-143e-45f8-8e4c-0a0499699a51|7898994847847|Cachaça Joselita 750ml
1e5e48bc-c7b1-4b4e-a78e-8125bc58fe46|5601085010608|Vinho Do Porto Pocas Tawny Garrafa 750ml
1e60a0b1-914a-4b37-a949-f00523fdbfee|7896000597496|Suco Concentrado Maguary Pop Morango 100ml
1e64b6f7-8920-4f5d-b570-e4164f9c6286|8410415580776|Vinho Pata Negra Oro Tempranillo 750ml
1e75382d-4de3-4ad5-9094-9cfea6726f2d|7896756800093|Vinho Miolo Reserva Merlot 750ml
1e89595b-5d97-4ab6-a422-11ee2dec469e|7896278301900|Pipoca Bokus 45g
1e9baddb-47df-4be9-919d-f787f23aa298|7898906925540|Cachaça Matuta Flor de Banana 1l
1e9fdef7-5bfe-4759-9d39-65764595343f|7898070395057|Ice de Chicletim Fiu Fiu 275ml
1eb1629e-d548-47b5-8961-b4f1a98fc2d1|7896623101001|Suco de Maçã 100% Natural Xandô 900ml
1eb65542-8477-4739-b093-63dc80a56937|9002490281724|Bebida Energética Sabor Amora Sugar Free Red Bull 250ml
1ee17997-b258-462d-939e-9aa229e1edbb|80480280024|Vodka Grey Goose 750 Ml
1ee6d40f-4e7d-457c-ab0a-2a81576fdc36|7896267773183|Vinho Tinto San Martin Seco 1 Litro
1ee8ad17-defe-4291-b73c-0047e954bd8c|7791250200991|Vinho Tinto Argentino Malbec Tinto San Telmo 750ml
1f368b7a-9c68-4f0b-8df6-1ec18cf9a9a1|7899970400681|Wafer Com Chocolate Cookies ‘n’ Creme Hershey's 102g
1f3c551f-eeb2-472b-8896-764977a69625|7896311775729|Barra de Proteina Crisp Brownie de Chocolate 45g
1f424cb0-3312-49f2-b82b-7bf1aae64360|751320695086|Cerveja Artesanal Tipo Lager Boiuna Em Garrafa De Vidro 500Ml
1f56ddb5-011b-4353-aa8d-40c95babc440|7893218003931|Gin Tanqueray London Dry & Tonic 269ml
1f684b17-d7ea-4ef5-adb8-b22886b077f0|5010103895255|Malibu 750ml
1f6e8ba9-2ddd-4e1d-93c6-fe55fee8bdf0|7896010002133|Dreher 900ml
1f83dd54-5de9-4936-ad33-6f3f2a0eab85|7622210592644|Biscoito Trakinas Meio a Meio Chocolate e Morango 126g
1f85c5bf-4d95-4b7a-bb64-6c9b1dc8664e|3092719701382|Xarope Mathieu Teisseire Cranberry 700ml
1f902bf6-099e-4917-ad57-d12edabb0ef5|7898013033572|Cachaça Envelhecida Bálsamo Weber Haus 700ml
1f9362a3-cf96-4a77-bbbb-c61574ed4b72|7622210561985|Bala Macia Bubbaloo Tutti-Frutti 75g
1f944c8c-5f03-4836-8aa1-002f717f99de|7891079014110|Yakisoba Instantâneo Ufo Curry Nissin 96g
1fa118b9-f6c0-4ff6-a15b-05ff778fddd6|7898366932683|Suco Pronto Palmeiron Cajú Pet 500ml
1fc7daef-7c36-422b-bec0-189aa4676fab|7891050002259|Gin Dry Orloff 1l
1fca8952-07d0-413d-910f-7a61d0b59281|7804315013754|Espumante Chileno Sweet Undurraga 750ml
1fe2ae8c-330c-4b0e-9986-d3ba537000c5|7891515532925|Pizza Perdigão Napolitana 460g
2018bd23-e816-4fdf-b5d1-ed640dd9b1eb|7898968881488|Picolé com Casquinha e Paçoca Capelinha
201a773d-cc00-459f-98f3-497d92319fd0|7896514702072|Coquetel Duelo Cacau 500ml
201b02e8-8762-44c0-901a-c39217fca26a|7896058591620|Bala Dori Recheada Hortelã Pacote 600g
20241f7b-19e4-4484-8aa4-f307b7395b83|7804315012054|Vinho Chileno Undurraga u Chardonnay Garrafa 750ml
203eb304-06c7-4b47-90f2-d53b1ea2a9ff|5099873001370|Licor Whisky Honey Jack Daniels 700ml
20483b62-a5c4-4b65-ab09-9ddeb507f7e1|7892840822910|Salgadinho Queijo Elma Chips Fandangos 160g
204d1952-5138-44a8-99d0-9b0a91fc42a6|7898965323479|Cerveja Oktober Capunga Pilsen 600ml
20537699-af7b-4c5c-aa89-78319be155f5|7896547501390|Coquetel Corote Menta Pet 500ml
2055c314-627d-48ec-bd59-7ea9d6b7c3be|7891515605704|Macn Cheese Sabor Cheddar e Calabresa Congelado Sadia 300g
206bda5c-6222-45f2-bab6-428454a74039|7897395002558|Beb Crystal 275ml Ice Limao
206ee526-d33a-43bb-b7f0-0a949be224be|7898933733781|Macarrão Instantâneo Calabresa Picante Sandella 85g
2079c054-ce5b-4e9c-b618-b303ceaaa76c|7730135000509|Vinho Tinto Don Pascual Cabernet Garrafa 750ml
207afa15-156e-42f9-aca8-4c19b27fb54f|7892840808099|Isotônico de Morango E Maracujá Gatorade 500ml
20822a09-a27a-4b23-96a2-46021ca436d8|7896806400112|Água Mineral Sem Gás Imperatriz 1,5l
20896ced-2cfe-4423-92e9-0d9f31eb4bb2|7891098001504|Cha Leão Erva Doce 16g
210a5374-a0b9-47e9-a577-30ce2f1b819b|7898230716654|Baden Baden Ipa Puro Malte de Maracujá 350ml
2110fe59-5b45-45b6-ab56-cb27a0c847a0|7804426004634|Vinho Branco Chileno 1969 Sauvig Blanc 750ml
212d0c21-9310-4f69-b438-887610400629|7896336809416|Vodka Ousadia Pêssego 500ml
21343628-7739-402c-b5ff-5ed4214e6b52|7898367980010|Cerveja Eisenbahn Pilsen Puro Malte Long Neck 355ml
21466e20-33d2-4222-9199-be8bcf5ddcd9|7808725400166|Vinho Chi Ventisqueiro Reserva Tinto Carmenere
21502eee-4e6c-4a33-844f-5a40bd06f26f|7312040017201|Vodka Absolut Garrafa 200ml
21521aa7-855e-4c0c-88ea-5e6213b14dd2|7891150079823|Sorvete Vegano Chocolate Com Pedaços de Avelã Kibon 800ml
2157e36d-88e0-4f31-872d-01936a7ea052|7898911010002|Aperitivo Busca Vida 670ml
2162c963-a42e-4be8-a068-f1d0967b7f4c|7891141018541|Espumante Aurora Moscatel 750ml
2169bfc2-5eac-42c5-af40-504b2f22083a|7891098010483|Chá Leão Hortelã Sachê 15un
216ffa79-1890-4a99-87b5-92f248110874|7891150100824|Mini Sorvete Kibon Morango 184g
217cde23-324c-4afb-8a69-f9d50773f18e|3052910056261|Xarope de Morango Monin 700ml
2185fda3-8656-4c7c-8630-83c9a70b6eec|7804330006748|Vinho Branco Chileno Santa Rita Chardonnay Três Medallas 750ml
218a491e-e14f-4e8d-903f-c5d8b7f9933d|7896023082993|Espumante Salton Brut 750ml
219ac45b-6c39-4a4a-b597-44aa289799b4|7897395000479|Bebida Mista Alcoólica Gaseificada Frutas Amarelas Ice Cabaré 275ml
21bc439a-d041-4b24-917e-a6644d5d6edd|7898080642899|Bebida Láctea Whey Protein Banana Italac 250ml
21beb63e-5d82-47e7-8be3-c5936da3fff6|7898566870013|Gin London Dry Marina 750 Ml
21c37c30-335c-4e91-a57a-ac0afc77b68f|7891000359822|Bebida Láctea Uht Sabor Chocolate Nescau Nestlé 180ml
21e2881c-5c18-48fc-9fb8-2b1259f24761|7898925943730|Cerveja Brasileira Colorado Vixnu Imperial Ipa Garrafa 600Ml
21f3612d-b113-4174-b9b3-2e5fc1f8998d|8437003557019|Vinho Tinto Argentino Las Perdices Cabernet Sauvignon 750ml
2206ef4a-da18-4f29-b4f9-f088af1a0cd5|7891141034558|Vinho Tinto Seco Marcus James Cabernet Franc Aurora 750ml
2224685b-7e05-4975-ae72-95ca5798f323|7893595159979|Gin Tônica Zero Álcool Virgin Tonic 269ml
222e7713-fb56-46d5-8472-c82d88777bf1|7896336807672|Catuaba Selvagem Piña Colada 1l
2242c5f4-1239-4b07-ad52-7471e6e87cd5|7892840823412|Batata Frita Lisa Sour Cream Lays 115g
224f280d-acac-4cc6-aa6c-99241e605f72|7312210571786|Suco Sabor Uva Tang 18g
2267736b-cf14-482c-809d-c33bd6e75074|78939318|Wafer Recheado Ouro Branco Sabor Chocolate Branco 20g
226b46cc-5edf-4319-9e35-c09c8c1c8526|7898692301986|Isotônico Jungle Low Carb Melancia e Limão com Água de Coco Plant Power 500ml
2294facd-db8e-459c-9902-e4972173eff9|7891000329856|Chocolate Nestle Suflair 80g
229afa9d-4ff6-4295-90aa-40cadbbbf06a|619205480038|Gin Morango com Pêssego Invictus 900 Ml
229e9040-3901-4ea3-b82d-15744d315883|7897240900923|Refrigerante Sabor Caju Zero Açúcar São Geraldo 350ml Lata
22b1ea82-c5a8-409b-b547-5d97947c6c83|7896058501704|Bala Deliket Jelly Bens Dori 100g
230cd194-7bb8-45d2-ba3b-f4f6ebf92b64|7896005809518|Bebida Lactea 3 Corações Classic 260ml
231f2f59-b92e-4710-ae17-1ea3872ae5ec|7896383700698|Cachaça Ypioca Palha Prata 965ml
231ff917-7e17-4bfa-adad-b20a744bd5a4|7892840813505|Refrigerante Pepsi Black Lata 350ml
232a21d8-97a0-4c0c-aa23-0fe8ac18925b|7896045503452|Cerveja Bavaria Pilsen Lata 473ml
234092e3-0990-479c-8f6d-2e6eae473326|7899923609239|Cerveja Lager Zero Carbo Sem Glúten Sem Açúcar Imigração 355ml Long Neck
236403eb-85b5-4799-a2f3-fd7c669882f1|7899413357534|Vinho Argentino Malbec Alamos 750ml
2367e787-959f-434b-bac3-910f0f4be2c5|7899970400988|Chocolate Hersheys Special Dark Café 85g
2373a1bb-40bf-4453-b4d0-2a9278dffdbf|7896813600239|Água Mineral Sem Gás Cristal Azul 510ml
237422d9-f841-438f-aaad-083ab0108c79|7891050001122|Cachaça Janeiro 700ml
2375d0a6-6ef6-4dbe-837f-6266e2018844|7896025991989|Cerveja Nacional Guitts Ravache IPA Garrafa 355ml
237e239b-fec7-42d5-85d4-6ff54fa791df|3000050204332|Brahma Chopp 300ml com Vasilhame Incluso
2388021d-889e-4fc6-a1b9-abbafc293606|3000030771878|Suco de Laranja Bistek 1,5l
2394046a-9c00-4ed7-83a3-f7f1f966eadf|7891098041135|Chá Ice Tea Leão Pêssego Zero 450ml
23ac7983-6ded-4506-8d5e-cb3258b16974|7896050202098|Juice Protein Laranja 300ml Moving
23dac350-cf13-4f12-b712-a85b4c33bfc5|7896273100706|Vodka Balalaika Fruits Maracujá Garrafa 1l
23dfbb33-dabc-4e01-b16a-692c9e3625f3|7622210573483|Goma de Mascar Trident Blueberry 25,2g
23e1a1c9-7017-4b4d-9b04-001375063409|7896306612848|Chocolate Tradicional Ao Leite Trento 32g
23f29219-80b4-4c07-ae3f-640eaeb899bc|7892840126216|Salgadinho Pingo D'Ouro Bacon Pacote 120g
2400a630-3526-4272-a48c-4edb167a80b4|7891008367027|Chocolate Baton Ao Leite 16g
2402a69a-d8bb-49c0-966f-f40da502ca5c|7894900027075|Refrigerante Coca Cola 2,25 L Pet
2416df94-d057-4a60-b4f8-d7b03abcd940|7892840825171|Batata Frita Lisa Lays Sensações Frango Grelhado 35g
241b968a-3c46-45f0-a4ab-4762e1f41362|7891150062115|Sorvete Cremosíssimo 4 em 1 Chocoleite 2 Litros
242a67dc-2e5b-4af3-a688-54e64fedc871|5601110008105|Vinho Rosé Português Calamares Seco 750ml
242cf540-80d7-478d-a989-4b9b84da0810|7891150026773|Pote Kibon Cremosíssimo Chicabon 1,5l
24359657-222b-4b04-90f5-4f47772f305b|7898906925236|Cachaça Matuta Balsamo 300ml
2435ff27-9182-4a55-9c80-3c5bd9d14f0a|7896756802769|Vinho Miolo Seleção - Chardonnay e Viognier 750ml
248bc65e-de46-498f-a214-d9a2070bfd74|7898955187036|Cerveja Nacional Furst Weiss 600ml
24912699-fd99-4d84-a365-7560d7503bf1|7891079012383|Macarrão Nissin Lamen Mais Sabor Carne 82g
24a252ae-946b-4b27-b409-d371c3730a3d|7896102583182|Maionese Heinz Tradicional 390g
24a8d065-1877-489f-9cf6-fc82bfda1e1e|7898080666390|Bebida Energética Baly Pro Morango e Pêssego 250ml
24ad2141-ca9b-44c7-8449-64965967d7c8|76840473717|Sovete Ben & Jerrys Triple Caramel Chunk 458ml
24b4a66d-1fc2-4035-a841-d557643695d2|1220000250147|Energético Khaotic Monster 473ml
24b52e54-f8ea-4b44-b76c-46fddb597bbb|7898949352068|Refrigerante de Cola Goob Pet 2 Litros
24b9f01d-75c8-4c8c-8bf7-76b316780846|7898659621201|Cerveja Pilsen Albanos 600ml
24bfe284-c5ec-4ac0-91b7-58fb95dcf3c8|7896010000016|Cachaça Pura Cristalina Sagatiba 700ml
24e9a138-e27a-4369-b68f-9a4f6ec1a771|7898963267096|Licor Tamarindo Arraiá do Quiabo 900ml
24efbc20-eae9-4e76-a54c-a6038c51ce4b|7898970731443|Gelo Sabor Baly Coco Leve 190g
24f01792-cb01-41d5-b08a-a6de21aa696e|7892840820466|Salgadinho de Milho Sortido Sabor Mix de Queijos Cheetos 95g
24fa7f08-e744-4d94-8b70-73d6b600e486|7896594971993|Sorvete de Pitaya Com Maracujá Frooty 700ml
24fe8ac7-ae6e-4d9a-bff0-17b2d984a410|7892840822460|Salgadinho Cebola Torcida 35g
25001039-e47f-41a3-9b12-745a6b9aa6cd|9786555165753|Album de Figurinhas da Copa Do Mundo 2026 em Brochura Panini
253f348a-4b05-43b2-816c-31423601af97|7896080002200|Whisky Wall Street Garrafa 1l
257ae0ec-008c-45e0-b53e-cf14ea9ddad7|602883060180|Pod Kombucha Limao E Gengibre 1l
25a4aadb-406c-47c1-abf3-4cab0c0d9b74|7798068486265|Vinho Branco Argentino Bodega Susana Balbo Sustentia Pinot Gris Crios 750ml
25cd9983-8c60-4a0b-be64-3acf62abd2ff|7891991013789|Água Mineral Sem Gás Ama 500ml
25d03603-ce59-496b-920f-b3e16e955f2d|7808725402818|Vinho Tinto Chileno Clássico Carmenère Ventisquero Garrafa 750ml
25eeb14c-bf27-4e8b-8395-5613cdbe5628|7798147784442|Framboesa Franuí Free com Chocolate Zero 150g
2612bf99-ddeb-4351-947a-ae89be35e4f2|5314463822068|Vodka Kovak 1l
26157fc9-a397-4852-9bb8-9ab8a4fcb281|7891095911011|Sal de Parrilla Triturado Kitano Churrasquear Frasco 500g
2615cb6f-1eab-46fa-b5f6-f5acb5c7b667|7892840823108|Salgadinho Bacon Elma Chips Pingo Douro 160g
261ba83e-e147-4f0e-9cd3-e90f5795530f|4522325116717|Coquetel com Pêssego Bellini 750ml
2620f195-505e-4565-802c-3cefafd6a01c|7891141038518|Keep Cooler Zero Alcool Tinto 275ml
2632cbb8-2b57-4e5b-b99f-c5519996b586|7893595159573|Preparado de Frutas Para Drinks Sabor Morango Begin 180g
263b6aaf-841c-4046-a01f-fc73d025d58a|7899465200444|Energético Vulcano Sugar Free Lata 250ml
264747b0-6e0e-4025-8413-d1905b215436|7892840818241|Batata Palha Tradicional Elma Chips 215g
266acf5f-bc57-4410-8e8c-c35d3bd2411c|7896436100666|Água Mineral Sem Gás Água da Pedra Garrafa 500ml
2675e5dd-6c82-443e-afb0-483d5e24d8fe|7898075641180|Azeitona Verde Campo Belo com Caroço Sachê 100g
267e6955-2e9d-4b9a-9ecc-6a098c83a0e6|7804315014966|Chile Vinho Tinto U By Undurraga Cabernet Suave 750 Ml
268787a9-e642-4cd7-8d88-4dc77526a5da|7894900051513|Refrigerante Fanta Uva 2l Garrafa Descartável
26878f88-ab59-4da7-9c91-01d1c16b22a1|7896843200058|Água Mineral sem Gás Bioleve 6l
268e9637-bf31-4761-90f2-05544245ee96|7898228200110|Água Mineral Sem Gás Santa Rita 510ml
269309a8-9e72-40f6-afb3-6a7cc2e80818|7898944785809|Energético Infinity 2l
2693f3d7-d8ea-4653-9a30-1de7f9c80e03|7898617581417|Refresco Sabor Maracujá Maratá 25gr
269e1a93-26a4-4c31-b3a1-e483f7399ddb|7896607100303|Cachaça Pitú 473ml
26d11415-97c5-41ea-aee6-85827a58b449|7898994730583|Destilado Botânico Brize 750ml
26eafacb-d720-47f9-b30f-444dc13428dc|7892840822019|Isotônico Sabor Blue Berry Gatorade 500ml
2701713b-2d6b-4922-bdaa-01e339552294|7898963595052|Bebida Kombucha Khappy Energy 355ml
270b80aa-008b-48f7-b577-e6d6459e90bc|7896037917199|Vinho Espumante Cordelier Varietale Moscatel 750ml
2744d21b-82c0-4b68-9415-699088619f07|7896623100868|Suco Sabor Tangerina Xandô 900ml
2771adb5-530e-4f35-88f6-15835fc15730|7894900556063|Suco Del Valle Frut Laranja 1,5l
2776f1bf-06b1-4b6f-909a-f0fb1b1328ce|602883060197|Kombucha Pod Sabor Uva
279491dd-a1b9-4592-99b9-cdda83b41ac9|7896050201237|Água Tônica Red Mint St. Pierre 275ml
27dcb409-5bcb-41c4-a1fb-471cf0c3ca47|7898367984391|Cerveja Session Ipa Puro Malte Hilda Eisenbahn 350ml
27e61082-3ff4-448a-89ce-e685c36aecc1|7892840816261|Salgadinho Milho Sabor Onda de Requeijão Cheetos 140g
27f5068f-0d3e-4257-b8d7-72d070f8bee0|7896010006346|Whisky Old Eight 900ml
28025b05-43ba-4ec6-ba8d-8c8c76233e3e|7891125000104|Vermouth Rosso Martini 750ml
2827bff4-ae47-405f-9c96-eb86ba41f521|5602281907501|Vinho Branco Português Verde Estreia Garrafa 750ml
28378839-3bbd-4ef5-b3ad-4c1924e7129f|7896050201763|Bebida Proteica Hydro Protein Uva Moving 500ml
2863d14e-5719-499c-8dd2-841a8bb872c7|7896034300789|Suco Pronto Garibaldi Uva Integral Garrafa 500ml
287b5716-b237-4df3-a173-1dafcca1f29b|7896205772735|Macarrão Instantâneo Carne Adria 85g
28ceb530-8469-4768-a543-983ddbed7b38|37000211655|Batata Pringles Original Embalagem 114g
28d1d7b3-b225-429a-bd8b-344fd3ac5636|7896024760364|Biscoito Recheado Sabor Morango Piraquê 160g
28d91071-5301-4a65-91e6-a843c81c9228|7898970731337|Gelo Sabor Uva Verde Coco Leve 190g
28dca8e3-b504-43a2-a739-6033f8c4ded1|7896547500089|Coquetel Alcoólico Corote Cachaça Adoçada 500ml
28dcbceb-795e-4772-bb65-3ed8c45b9da3|7896756804411|Suco de Uva Integral Sunny Days Miolo Garrafa 1l
28ec4a78-a3ad-454a-82c3-a413be833388|7891091060225|Salgadinho Sabor Cebola e Salsa Pippos
28f5d0d5-2836-4f86-9ba5-0f05235cea68|7894900704211|Refrigerante Sem Açúcar Coca-Cola Garrafa Retornável 2l
28ff9e5d-5885-4a57-bee0-85ed26e305f5|7896972300032|Refrigerante de Limão Vedete Embalagem 2l
290b8c0d-e27a-44d2-962c-b7a82ebe6afd|7892840823467|Salgadinho de Milho Sabor Requeijão Cheetos Onda Elma Chips 105g
2910c6d1-e3ed-495b-84e1-c975dfa6d949|7891075060210|Picolé Tablito Kibon 59g
292ac152-2261-48fa-a52c-564a9ad3d8ac|7898912374059|Água Mineral Sem Gás Font Life 5l
292dc94e-e11c-4f61-a8dd-19348ea6a31a|7896000597724|Suco Néctar Tangerina Pressade 1l
2930d53a-b652-40b9-8455-4a907abb6136|7896000597823|Suco Maguary Laranja Pet 900ml
2947aebf-2db4-4508-a8bd-7fc4865686b7|7896062800015|Água Mineral Sem Gás Petrópolis Garrafa 1,5l
294e1a6b-6e05-4216-b31b-43583b811d07|7898235984140|Cerveja Brewing Coast Green Coast Hoppy Lager Paradiso 473ml
295d09a7-d3d3-49e0-b517-6c3b5f5a2e5b|7896010006308|Aperitivo Campari Milano 748ml
2981824b-2e3d-4352-a47b-5eb655e49e2b|7804670770200|Vinho Chileno Foye Reserva Chardonnay Branco Seco 750ml
29baedcb-e69f-4a09-bc5e-a77d23150964|7312040180752|Vodka Absolut Mango 750ml
29d12a0b-a6bf-4202-ba95-bdbfbd71b850|7898659621379|Cerveja Albanos Life Zero Carb 600ml
29e558d6-0080-43a4-ba50-e351c6e13d55|7891098000859|Chá Matte Leão Natural Zero 1,5l
29e67c0c-ac7b-469f-8f3f-6f368c306eef|7892840818388|Salgadinho de Trigo Costelinha com Limão Torcida Jr 45g
29f2676d-1089-4349-bcdb-15316b06e1dc|7899970403392|Choc. Hersheys Amargo 73% Cacau Br 85g
29fd1188-5463-4e70-b975-6164ac03be8a|7892840819859|Salgadinho Torcida Sabor Pão de Alho 100g
29fe424f-d8b5-4352-ad73-d5d64a6407f9|7891991295017|Cerveja Original Lata 473ml
2a173e6d-3e46-4dff-b42c-c95aa88a4685|7897877000089|Cachaça Lua Nova Garrafa 700ml
2a2668ac-2abf-490a-afa0-e1980c64f948|8411144101058|Gin Rose Larios 700ml
2a26e8a1-5716-4d64-83d4-9def8e7af8a3|7791540044502|Vinho Tinto Meio Seco Finca Moras Malbec N1 Dadá 750ml
2a2d7216-86f4-4499-b71a-3be0ccd3fad2|7896547500799|Bebida Ice Sabor Limão Skarloff 275m
2a32e4f8-73db-4064-853c-e1e1a21fc8d6|7893654833369|Bebida Mista Alcoólica Licor Café e Caramelo Santo Shot 500ml
2a431a88-e72e-42a0-a5b7-6ef8b10f1301|7897736411803|Whisky Maçã Verde Black Fire 1l
2a4565df-c807-4b0c-ba91-b3e2e31246f4|7891025115335|Yopro Iogurte 15g de Proteínas Coco Cremoso 160g
2a47fb06-fd13-4f59-b774-6fda1f98612e|7898912374134|Água Mineral Font Life com Casco Galão 10l
2a60ed5d-0fa6-49c4-8c5a-bc013c5a0bc2|7898279790776|Bala Gelatina Minhocas Brilho Fini 80g
2a68cf03-997a-41ca-aad5-4a561a177d69|7896625210244|Bebida Láctea de Chocolate Viv Protein Vigor 250ml
2a775b34-eaf6-4dad-9be7-158d5a2b93a9|7896122304330|Bebida Whey Porto Alegre Baunilha Tp 250ml
2a8f9046-8afe-47d0-8f3e-9884ecc4c6d4|7808725409800|Vinho Rosé Chileno Tantehue 750ml
2a91241b-02a7-46ad-a9e8-8da0f0966447|7898007220759|Blue Ray Energy Drink Embalagem 2l
2a953a2b-39f4-4c8d-b864-93329149310a|7898079000327|Preservativo com Aroma, Cor e Sabor - 12 Sabores Prudence
2a962336-0d0d-4d69-ba4e-57d11692021d|7898080666239|Energetico Zero Cereja Baly 473ml
2a96c706-b614-44cd-b006-2d1bb11c4de5|5411681401775|Cerveja Vedett Ipa 330ml
2aa5a2a4-984f-4749-ad0f-f2d2079bbef7|7898694891416|Cerveja Pilsen Growler Comendador 1l
2ab62a13-f019-42d8-b2d2-e7017ff79583|7896005403266|Bebida Mista Concentrada Dafruta Tropical Pitanga 950ml
2abeea1a-1b15-4d89-94e6-c2073ba8bdc2|7798147783223|Framboesa Banhada em Chocolate Ao Leite e Branco Franuí 150g
2ace7c32-ee3c-4e68-8c22-53743670f949|7898571360110|Água Mineral Sem Gás Vallevita 5l
2ae502d2-8952-42c6-962a-29b91387ae8e|3052910056209|Xarope de Limão Siciliano Monin 700ml
2aebff8a-603b-4d20-b821-e5680be376b2|7898079003380|Preservativo Prudence Pt Ultra Sensível Un
2b023fe3-2754-44c4-a71c-5ad6c9b4ca01|7898953842074|Gin Orgânico Vitória Régia 750ml
2b0f13aa-56a5-468e-b85a-26dd1416e75e|5000267198842|Whisky J Walk Double Black Label 1L
2b1512df-33ac-48fb-a049-e9eccf5d3042|7808725405567|Vinho Chileno Chilano Red Blend Tinto Meio Seco 750ml
2b17648f-b9bb-44c5-8180-45039d448b92|7891991295277|Brahma Duplo Malte 269ml
2b21fed7-e9f4-44c4-a2bc-713aa2e6ad68|7896092503276|Vodka Askov Frutas Vermelhas Garrafa 900ml
2b2de41e-3075-4a0e-93b7-30838ec64383|736532220004|Cerveja Alma Cevada Bruder 600ml
2b630232-9307-43ff-a04a-8b790e92c834|85156775002|Vodka Ketel One Grapefruit & Rose 750ml
2b6dcec6-4434-4b1e-932b-af18967c1ea0|7898738660442|Cerveja Império Gold 600ml
2b78c243-f528-4142-8924-50ac2d4bc24e|7898906669697|Guaraná Natural Guaravita 290ml
2b84df3c-45f9-46e0-bc3f-c21cfb00570e|7891991014861|Refrigerante Guaraná Antarctica 3 L
2b8e9d57-4764-482a-abf6-1490ec52a4ec|7897395001063|Cerveja Petra Premium Long Neck 330ml
2b975890-841f-4259-9c8c-e4f212a11d62|7891150064904|Picolé Magnum Praliné Avelãs Caramelizadas
2b9f939a-abdd-4eeb-9390-ec0755c01874|7804320510170|Vinho Casillero Del Diablo Shiraz Garrafa 750ml
2bb380d0-139b-4bc7-9d33-bf058609aeed|7896436102608|Energético de Maçã Verde Elev 269ml
2bb985df-a962-4a5f-9c8b-845a9f2e1b63|8410036809539|Vinho Tinto Alemão Desalcoolizado Freixenet 750ml
2bca5c7d-f145-45fb-95ca-eed1e4a0c886|5000267190754|Whisky Black Label Icons 3.0 Johnnie Walker 750ml
2bd9dbed-e025-4a05-8c36-f290390a872b|7896092503313|Coquetel Ice Askov Frutas Vermelhas 275ml
2be6432a-9cdd-4051-a685-acc33f7b75bf|7896594972006|Açaí Original Zero Açúcar Frooty 650ml
2c11e491-5c46-46a5-958b-dbd019533bf3|7892840825126|Salgadinho de Milho Cebolitos 35g
2c3c18c2-96ca-498c-9210-bf4a2ff5c3d8|7898996082246|Gelo Para Drink Sabor Limão Coco Leve 200ml
2c3f0f08-9991-4682-af74-424ffcd8f727|7804452007142|Vinho Branco Paso Del Sol Sauvignon Blanc Garrafa 750ml
2c5822be-fdc4-48ed-8d08-859d40024799|7891143017436|Queijo Polenguinho Tradicional 68g
2c62ae49-bef3-4652-91fd-6c5183931e13|7898963925163|Sunday Leitinho Trunfado
2c65d137-c5a0-4ced-af53-0de76cc6c781|7891000379585|Achocolatado Nescau Lata 200g
2c6d3589-fc18-4788-b362-9acf3f90da3c|7804340100054|Vinho Chileno Cosecha Tarapaca Chardonnay Garrafa 750ml
2c6de0be-8f16-4646-ad20-e1eb89f1f46a|7896221402753|Batata Palha Extra Fina Amarelinha 400g
2c8b625b-4fb3-4f60-8659-f4f49642e91b|7891991000840|Água Tônica Antarctica 350ml
2c8fd6be-dea8-45b7-b172-7c76cc357f94|8016608010299|Vinho Tinto Terre Di Chieti Loggia Passo Dei Sani 750ml
2c99aa27-34da-4d07-b449-f34889aaa30f|7896100508026|Espumante Santa Colina Prosecco 750ml
2ca3bc0d-8116-4f03-a4b6-7f25395fcd7e|7898636193493|Isotônico Sorox Zero Açúcar Sabor Limão 550ml
2ca50ba1-82cb-4553-b551-2b6c7351346e|7804350007640|Espumante Chileno Branco Reservado Brut Santa Carolina 750ml
2ca52999-1ebb-4edb-bd81-55679856217d|7896514701877|Coquetel Duelo Blue Garrafa 500ml
2cad33bf-37b4-46ea-8bbc-eb4ad37b32ca|7898953148558|Suco Integral Laranja Prats Galão 3l
2cbf1696-15ce-49e6-84ca-751a27afd6e3|7896002110471|Bebida Mista Alcoólica Sabor Tangerina 51 275ml
2ce0b249-9e9a-4702-aa55-0ad774dda225|3280111580005|Vinho Frances Rose Piscine Stripes 750ml
2ce0d347-d2a9-46cc-a0b5-1b4dcf0d223f|6947059005775|Cerveja Lager Capunga 600ml
2cea078f-731e-4af7-90ff-dd076cea8e09|7896045506439|Cerveja Ultra Amstel 275ml
2cf8d25d-83bf-47ef-a3ec-01d6b3fdb061|7891079000212|Miojo Nissin Galinha Nissin 85g
2d045664-1eb2-4df1-876d-88e1335d659f|7899975801797|Picolé Pistache Mega 74g
2d13071b-e3ce-4e58-a61a-1b911f371d23|7622210991867|Chocolate Toffee Integral com Nozes Milka 300g
2d31c60d-7217-4cd2-9f44-0db59c4675d9|5601996132567|Vinho Português Julia Florista Branco 750ml
2d3334f6-5a67-4a2b-b639-aedc66457944|7898906467316|Água Mineral Sem Gás Claríssima 510ml
2d4fa519-41e5-47a3-b77f-838f6316addb|9002490280901|Energético Red Bull Pomelo Sem Açúcar 250ml
2d5b7e33-e2b2-464f-9242-082580359763|2800003215351|Creme Avelã Nutella 350g
2d7e8ed2-27d8-4a2b-b3e6-5ec469fef7e3|7898961748931|Cerveja Alma Sleek Hocus Pocus 350ml
2d8d944b-46e0-43d9-b6a6-03c0e4291d0b|7893595159757|Espuma Tangerina Begin 200g
2dab16d3-cead-4df3-9125-7ffbf8748dfc|7898005514157|Açaí Congelado Ster Bom Mix com Cupuaçu 1 Litro
2dcee3d9-c829-4fd1-ae3b-3e729773bd19|7798104410360|Vinho Argentino Tinto Seco Clos de Los Siete Garrafa 750ml
2dd17a0c-45d4-4ec7-b7f7-ac3a776c2db0|7891575186014|Gelo Coco Leve Sabor Maracujá 190ml
2ddd4d83-f325-4a35-8be2-a5c24dfe490c|7896072903553|Espumante Chuva de Prata Rosé Sem Álcool Garrafa 660ml
2dde4ed3-b756-4891-bf12-bd296b80bf8a|7892840819644|Cheetos Mix Queijos 41g
2ded9aca-69ef-4a06-a3e0-f18c9a486b36|7894900911152|Kuat Guaraná 310ml
2df33f94-7b6a-40db-8c57-33797305be57|7898215157120|Bebida de Amêndoa Almond Breeze Baunilha 1l
2df6ba80-8c88-4d7c-8aa4-76c413789e28|7896188403923|Refrigerante Abacaxi Cini Garrafa 2l
2e0497b0-e9ff-406d-a8d6-25e4185b576a|7891515486372|Coxinha da Asa de Frango Temperada Molho Mostarda Na Brasa Perdigão 800g
2e0eeb7f-ab28-45c4-bf38-4d99671cd9b5|7893000949355|Empanado De Peito de Frango Original Sadia 300g
2e1a3f05-da1d-4d05-a4be-99f8ef30eeb0|7891991014984|Refrigerante Limonada Soda Antarctica 200ml
2e2e9d6d-da5e-4013-a77d-b49962e54b0e|7892840822859|Fandangos Elma Chips Sabor Presunto 35g
2e40f412-2a30-4422-82a6-9afeedcf9ba4|7891083611411|Espumante Chandon Brut Baby 187ml
2e4f5fd8-48ed-4357-bac5-baa0bbb3d5f5|7890017900041|Vinho Tinto Seco Suspeito 750ml
2e8d33cd-09d2-431c-b4b4-a8d50da50512|7896008910112|Baralho 139 Plastificado 54 Cartas Copag
2e9fd01c-fb79-4a24-ac7b-5298eb0250c1|7896002111959|Vodka Polak Garrafa com 900ml
2ea1d23e-2b77-4d48-9b70-f3f71d85200f|7896496972340|Salgadinho Orgânico Infantil Zooreta Sabor Cebola Mãe Terra 45g
2ede12fa-9d61-41d9-9f8a-285a8ad04b18|5000289020701|Gin Gordons London Dry 750ml
2ee3bc7a-f421-4907-99db-aff0e8c345b0|7896052600731|Água Mineral sem Gás Schin Garrafa 500ml
2ee4e6e0-c3ba-4f0f-b0c6-6469f3590e7e|7896306625190|Chocolate Trento Avelã 29 G
2ee57a2e-3e9c-4fc6-a7dc-0ebd2b7e4ae8|7897877000034|Cachaça Salinas Tradicional Garrafa 600ml
2ee834e7-6c35-4eaa-833e-204cb6dd03c6|7898954424163|Água Mineral Natural Sem Gás Mormaii 510ml
2f0564ec-ee3a-4c65-9608-43f67eb601cb|7891990002654|Gin London Dry Dubar 960ml
2f0e636b-08ef-4a1d-93e3-12f864d3fb19|7891000356142|Leite Condensado Semi Desnatado Moça Nestlé 395g
2f201405-b518-43cf-888c-69034f7552e1|5601108224029|Vinho Branco Verde Português Calamares 750ml
2f332cd3-e29c-47c0-93be-7cfce6e77e7d|7892840819019|Ovinhos de Amendoim Flamin Hot Elma Chips Pacote 140g
2f3d3df3-4754-4487-8c8d-e16f2974725f|7898378180898|Suco Maratá 100% Uva 1 Litro
2f5eee36-3bcf-4a64-9a25-621e09d4854c|7896984250004|Água Mineral Sem Gás Passa Quatro 5l
2f6f9d00-09e7-43ad-a0b5-722ae2098efc|7898953924268|Suco Festval Laranja 900ml
2f8c7250-e5e3-453f-b5e4-52a751d2ac1c|7730950810116|Vinho Tinto Tannat Lacertilia 750ml
2fab6c5f-0b33-427e-8f29-3851c20fb3f3|78892840817909|Salgadinho Lua Parmesão Cheetos 40g
2fbbe398-b926-4022-9165-6cef6a17e93a|3000050554826|Refrigerante Schweppes Original Lata 350ml
2fc66f23-e66c-40f5-a2c1-e9bb47ecb70e|7891079013083|Miojo Instantâneo Sabor Costela Com Molho de Churrasco Cup Noodles
2fcb601d-eb49-4135-a927-89da27b841e3|7808765750573|Vinho Chileno Foodkiller Carmenere 750ml
2fcfb860-a681-4ed6-82e3-5431f6164bb2|7892840824525|Bebida Pronta Sabor Chá Preto com Pêssego Zero Açúcar Lipton Lata 340ml
2fd537d0-55b6-41e7-90e8-9501d00d95e8|7898378180133|Suco Néctar de Laranja Maratá 200ml
2fd84bf4-0cef-4e3e-b1c6-26b6fcc1bad4|7898080665409|Energético Sem Açúcar Baly 2l
2fdcc8b6-586a-4880-9886-c8fa845d3041|78043201483297|Vinho Tinto Reservado Merlot Concha Y Toro 750ml
2ffd6f01-e0b3-4135-984d-a5e4f4a829ae|5601271019101|Vinho Português Frisante Villa Rosa Rosé Garrafa 750 Ml
302311ae-a2da-48a3-8f68-d8ddc87f9490|74468679139|Granola Low Carb Keto Original Naked Nuts 250g
3023aa6a-ef31-41ae-809d-0d41e49ff265|7892021040713|Skol 269ml
305a7f0f-1e6c-4e76-b310-a24072dd574e|7898641261361|Cerveja Krug German Pils 473ml
306c41bc-c7b1-4451-b282-793a28fcefe0|7896383730374|Aguardente Lemon Ypióca 1l
306eac5f-c633-4704-92b4-339c6a3bf478|5602947002007|Vinho Rosé do Porto Pacheca Pink Quinta da Pacheca 750ml
307a267c-a487-4c0e-a8f1-f778d40b4de6|7898099394758|Chopp de Vinho com Cerveja 58 Ruby Wienbier 710ml
3097f7d5-1ef4-4af3-b073-4f6276674d4f|7896050201251|Cocktail Spritz Easy Booze 275ml
309c7584-c4ff-4a65-bc43-d4c8abfe23f3|999034695|Cachaça Seleta 600ml
30c13d2e-6090-42cf-b880-05521b0971bb|7892840245443|Snack Queijo Suave Eqlibri Panetini 105g
30f21fb8-766e-489a-b85c-d9b04fdf3799|5000267097978|Johnnie Walker Black Label 1l
30f9f536-4372-4f68-a501-40fc6bb85bcb|7896436100888|Refrigerante Guaraná Light Fruki 600ml
311bf597-28fb-4b33-aeae-9a84b1702717|7898668193546|Kombucha Líquida Organ Orgânica Hibisco com Gengibre 355ml
3128c540-9a67-4132-82e0-0feba53c4282|7898952525039|Batata Lays Salt Vinegar Embalagem 86g
3129a3c0-18a0-41fb-9f13-4ee965212a23|7898341430043|Suco Del Valle Néctar Pêssego Sem Açúcar 1l
312c6ed5-13cf-4ba5-9759-5429346c9353|7898080640444|Bebida Láctea Chocolate Italac 1l
313e3d2a-be4b-4390-bb85-48b16d1e990c|7898951400351|Preparo Para Whisky Sour Gold & Apple Easy Drinks 240g
314efbe9-d1ca-4d5c-9fbe-8e45080a402a|7897736409640|We Mix Ice Tea Morango E Kiwi Miks 275ml
3155dc32-c6d4-4188-b612-21c4429de203|7898010861246|Cachaça Seleta Prata 1l
3159b97e-2242-4852-bdeb-081b54fe258b|53904218|Coca Cola Original 200ml
316756bd-05c6-459f-bdd4-06ae7acfaf06|7891991294263|Cerveja Becks Puro Malte 350ml Lata
3178f802-110c-4466-805b-a435106a3803|5601377003158|Vinho Pátria Alentejo Branco 750ml
317e5e59-3a25-4bca-a725-fa8c108f40e3|7892840814342|Pipoca Pronta Doce Caramelizada Cheetos Elma Chips 45g
318a2c87-a257-4e26-b8da-0b6e7116eb70|7894900055115|Fanta Uva 1l com Vasilhame Incluso
318c5c2f-176b-46c8-909f-c9df7729e9f7|7896102502756|Catchup Tradicional Quero 400g
31a71968-538a-4ada-83ad-68c1eb739f9b|7896034300703|Espumante Prosecco Garibaldi 750ml
31b27ee2-3d86-43e9-bc89-831144df8ed4|619205072455|Gelo Saborizado Para Drink Sabor Morango Tio Natas 200ml
31b59a4a-7954-4331-ab40-c60ecb282f81|7899465202103|Energético Vulcano Melancia Zero Açúcar 473ml
31bfc442-6567-4ee0-818d-8bd8c65af72f|7777744064461|Cerveja Antarctica Lata 473ml
31ca3f71-965c-454a-ad0a-cc7f13401ca5|7896266155560|Bebida Góes Grape Cool Tinto 350ml
31d199a6-ed19-4d22-bd4e-2094f64c3156|7896573600241|Licor Nordestina Menta Garrafa 900ml
31da9bc7-556d-4681-8db9-4519bad641b2|7891098038371|Chá de Camomila Leão 25g Caixa com 25un
31e991b8-5efb-4a53-b989-6bfb13986ad9|7891991011235|Refrigerante Antarctica Guarana Zero Lt 269ml
31eede57-3ea0-4ea2-a300-9a03774b0ade|7898904409059|Água Mineral Pouso Alto Sem Gás 1,5l
31f694b8-3e26-4709-9bd8-54545cb588ed|7891091061284|Salgadinho Pippos Cheddar Embalagem 30g
31f73e97-93a6-4ef4-a227-768a7fb6362f|7622201050757|Chocolate Barra Caramelo Milka 100g
31fbeac2-a1e3-4bc9-b02b-603e8c0a9b01|7891025115632|Yopro Bebida Láctea Uht Banana 15g de Proteínas 250ml
31fc5074-3459-4bb4-ac05-8a0183ed80be|9002490290573|Energético Zero Açúca Lata Red Bull 355ml
320a6e68-9f16-4dfc-a734-5e2b77dadfab|7622210569585|Biscoito Recheado Sabor Chocolate Trakinas 42g
322700cf-a58a-48b8-807f-957a340edfdd|7897015210448|Vinho Frisante Suave Rosé Monte Paschoal 750ml
326eb173-efd7-4c7c-9702-62f38e000e97|7898080662330|Vodka Intencion 900ml
328145bf-a043-47bd-8dc3-be3633ff6a94|7894900910018|Refrigerante Guaraná Kuat Lata 350ml
3285926f-6a59-4588-bc68-bb0c9efcec2e|7894900500035|Powerade Isotônico Limão 500ml Hidratação E Energia Para Esportes
329a4efe-acf4-4865-acfe-3836c4aa1b9c|7891079013120|Miojo Instantâneo Sabor Bolonhesa Cup Noodles 72g
329bddb5-2ea8-4ece-b474-fa13a98d0e1e|7898617581424|Refresco Sabor Morango Maratá 25gr
32a6d0bd-31a7-4cda-b278-dde7ce6772a0|8410036809577|Vinho Branco Alemão Desalcoolizado Freixenet 750ml
32a9f7ce-8612-45f3-b7b2-2532cbe8bab6|7898014855081|Água Mineral com Gás Sferrie 510ml
32c2c049-da48-49d0-ae17-6df7cc8849a2|7898968508675|Vodka Aptk 750ml
32d5c1c8-f143-4175-b683-f5b11822a252|7622210571540|Suco em Pó Tang Limão 18g
32f2ed42-bd68-47aa-a36d-5f96340d94e6|7894900184273|Drink Pronto Schweppes Mixed Vodka Citrus Lata 269ml
33329f20-3e88-44ad-9098-a246f0843048|7898960096583|Kombucha Puro Verde Mate com Gengibre 350ml
3343aad8-b6d9-4ed8-9fed-caf3140ddb88|7897395020644|Cerveja Lager Premium Petra Lata 350ml
33586d81-8595-4bb4-8dfe-72fffddb59bc|7894900061512|Refrigerante de Limão Sem Açúcar Sprite 2l
3359b0bb-6f15-4ea8-8ab0-56963fd9e1a0|3002132170061|Pepsi 2l
33697daf-285e-43b7-a817-5c3bcc980184|7908066400365|Pipoca Caramelo e Flor de Sal Mais Pura 100g
338bfe80-3e24-4551-b75b-646d3587c6fe|619205045893|Licor Creme de Doce de Leite Bardêra Garrafa 500ml
339a6336-1acb-430e-9003-8b60acc74bcc|7622210673831|Chocolate Ao Leite Lacta 80g
339d01c1-7035-4402-8ffe-7fab6d5781bc|7897395040307|Cerveja Pilsen Itaipava 269ml
33a619ca-52c3-4b20-bc1a-e1ca7f2dc484|7898906925243|Cachaça Matuta Bálsamo Garrafa 1 Litro
33ac94d6-09cd-470a-bf7d-2b516c69f1f8|7448070368669|Licor Fino Manga Com Gin Tullan 700ml
33ad2b86-e5e9-4247-849a-4b8e16e31c53|7898008000657|Água Mineral Sem Gás Monte Roraima Pet 2 Litros
33b14cf4-a875-47aa-b97e-0f25ca24f2e0|7898330960711|Suco New Frut 900Ml Laranja
33bbe442-9057-4a9b-b536-a5b782a8a705|7891991295185|Brahma Duplo Malte 300ml com Vasilhame Incluso
33d314b5-38b0-41ec-86ff-400db9bc0095|7898962528525|Cerveja Light Lager Sem Glúten Zero Carboidrato Laut 600ml
33e91643-f7d2-498a-8036-4bae8246cd52|7891141015892|Vinho Tinto Brasileiro Marcus James Pinotage Garrafa 750ml
34020814-2ce4-4ea6-a1c7-ef2ffba75eda|5900191002768|Vodka Wyborowa 750ml
34048ab8-91f5-4c00-97f0-66970e596a5c|7891991014908|Refrigerante Guaraná Antarctica Garrafa 200ml
34066ae3-e1e8-4245-9496-2c305d113b92|8000815065265|Água Mineral Sem Gás Acqua Panna 505ml
340894d6-9e32-4179-b293-41d423f93400|7897146101974|Vinho Frisante Rosé O Gaúcho 750Ml
340ba2b4-8d52-4c24-8806-e96820b30d19|7892840819507|Achocolatado em Pó Original Toddy 370g
3424799e-018f-4f66-b064-a478c42381f6|5000267187150|Whisky Black Label Sherry Finish Johnnie Walker 750 Ml.
34301611-5512-4a83-b7b0-8f08aa2ca092|8437005285545|Vinho Espanhol Esteban Martín Chardonnay/Macabeo Blanco 750ml
343674d5-1811-4361-8e5e-9fc265ce0c79|7894900920017|Kuat Zero 350ml
343cb6e0-52e5-43a8-a488-2700f7f127b7|7622300990701|Biscoito Salgado Club Social Original - Multipack 144g
346262d9-5685-4041-9aea-c1be9069c9f3|7896371000007|Cerveja Lager Puro Malte Gold Therezópolis 350ml
3466e733-4910-41c2-a3f8-af7dcd696d81|7891095031153|Batata Palha Extrafina Cebola E Salsa Yoki Sachê 100g
34734277-2481-4c75-b373-14cb620f8c62|7898968881112|Picolé Maracujá Capelinha 60g
347de2a2-d4b8-4b65-97ae-012505630ae5|7896972300025|Refrigerante de Laranja Vedete Garrafa 2l
347ea02d-944e-46d3-8412-daaaf6cb4408|8003295000139|Espum Ita Contri Select Brut 750ml
3483695f-1d04-4003-b1c7-ea190a8ca1a8|7622210568847|Biscoito Bacon e Provolone Club Social 141g
348f9127-ac59-4267-9b27-eab6aa12b740|7896045505340|Cerveja Amstel 473 Ml
3491622e-6cda-4394-9ed2-38c6b3559678|7896756806439|Espumante Maravi Moscavelbc750
34934815-29d4-4168-9cd5-1a18547bbdaa|7892840818371|Salgadinho de Milho Fandangos Presunto Elma Chips Pacote 22g
34a889e1-fafc-4574-aa67-31489f9cfa37|7622210548535|Ovo de Páscoa Lacta Sonho de Valsa 357g
34b063ff-601c-41db-a5bd-447467b3c338|7791540047855|Vinho Argentino Tinto Art391 Cabernet Dada 750ml
34c3872f-5d93-4d9d-8ecc-18a32bdd2c5d|7898942054891|Energetico Furioso Ultra Citrus Laranja Zero 473ml
34c3de9a-9eb0-498b-af73-e666598f4d5c|7891991298476|Cerveja de Trigo Hoegaarden 269ml
34c5bb6f-0ed5-45c2-bbb9-00b1c622e5fd|7808765751631|Vinho Chileno Narración Carménère Tinto Seco 750ml
34c62c58-be1c-4126-bde5-dbb73f587f3f|7897672220002|Refrigerante Pureza Guaraná Garrafa 2 Litros
34cb605a-0e3d-42ea-823d-f7eeb0db789e|7898080666192|Bebida Energética Uva Verde Zero Baly 473ml
34e62518-321e-4830-9fb5-04fa458ba108|7894900680508|Refrigerante Sprite Fresh Lemon Pet 510mls
34fb6935-8190-4e5d-be41-f75deea9d93b|8501110080248|Rum Cubano 3 Anos Havana Club 750ml
351deac9-1540-479e-8059-916909be018b|7898917844076|Erva Mate Lago Verde com Açúcar 1kg
35235bd4-ba48-4643-bacd-fd2a615bd1c0|7898215152880|Bebida Lactea Pirakids Zero Lactose Chocolate 200ml
3534a64b-b60d-4e79-b095-121057d47680|7891141023910|Suco de Uva Integral Casa de Bento 1l
3565d834-4d60-4f89-b1ee-9d84c652fe68|7896089500318|Agua Mineral Com Gás Lindoya 510ml
357da264-9fea-4120-8422-c5c201c4bccd|7895800201503|Chiclete Trident Morango Sem Açúcar 8g
3588265e-9501-4b64-9430-5a3d86be1f7b|7892840218218|Batata Elma Chips Stax Sour Cream e Onion Pote 156g
35904dc3-2974-4b77-b387-cfcb9ea56872|7892840821975|Salgadinho Crunchy Super Cheddar Cheetos 48g
35911996-fe02-4124-b7aa-8fd1ce3428c6|3092719700279|Xarope de Framboesa Teisseire 700ml
359dbc61-8b20-463c-b755-5347bbcc79dd|7622210528186|Chocolate Ao Leite Lacta com Recheio Sonho de Valsa 98g
35a248aa-6ccb-4ed5-b689-fa7570b23388|7891991306164|Beats Tropical Lata 269ml
35a62429-83fd-48a0-8aae-65e75925afd5|78938601|Refrigerante Sprite Zero 200ml
35b50fd5-ac74-479c-8c15-44e38394e15c|7897507404928|Whisky Nacional Jack James Mango Smoke 900ml
35b9e49a-e9d8-47d6-aa04-dd509fba16c3|751320695062|Cerveja American Wheat Cherokee Cervejaria Rio Negro 500 Ml
35bad66e-83f7-4cfc-8b0d-6725edf35d40|751320695024|Cerveja Sá Weiss Cervejaria Rio Negro 500ml
36124241-3062-451a-b239-56ef4bd55113|7898022380049|Água Mineral Santa Clara Sem Gás 500ml
362b83da-d111-4985-8251-807a26608fb9|7892840822989|Batata Frita Ruffles Sabor Cebola e Salsa Elma Chips 32g
364f9c72-ed82-49ad-9cd2-2b6db506451d|7898920195240|Suco de Uva Nutri Néctar 200ml
3656015b-af14-4636-9edb-9c96e575bae6|7896023082634|Espumante Bra Salton Moscatel 750ml
36594389-a254-4121-b41a-6ba4a10d5e3e|7891091061611|Salgadinho Pippos Anime Sabor Queijo Embalagem 45g
365e75bf-21f1-4fad-b5c8-5750d4615fad|8002153229231|Tinto Vinho Itália Montepuciano D' Abruzzo Le Casine 750ml
366193fc-5c47-4bf8-a02b-5001afd03c5a|3163934314173|Aperitivo de Vinho Branco Lillet 750ml
36622514-91e0-428a-a15c-0dba95b1d23c|7898965323790|Gin Capunga Abyssal 950ml
3683d605-4fde-46da-a961-7f74a7e902d1|7898551250813|Cerveja Nacional Way Witbier 600ml
36ab7a4c-f548-413d-b843-4a6b24be161b|7896589104825|Frisante Mioranza Rosé Garrafa 750ml
36b08833-b46e-4f3b-9fe9-7bc1ba44f86c|5601271004497|Vinho Português Tinto Escolha Villa Rosa 750ml
36b37453-2712-42eb-99cc-7ef62751ba77|7804622380587|Azeite de Oliva Chileno O-Live Extra Virgem 450ml
36b5485e-cd0e-4e7b-a0ee-f598e420eabc|3789609250326|Vodka Sabor Limão Askov 900ml
36b5fe7b-ac0e-45bb-bd58-5882f6eaa831|7808725408186|Vinho Chileno Chilano Pink Moscato Rosé Suave750ml
36ba6bfc-b2c6-414d-a54f-011263e11fb6|3092719700842|Xarope Teisseire Maçã Verde 700ml
36d703cf-148b-466d-ad2a-6455e6f09d80|7896002111720|Cachaça 51 600ml
37214a72-4d48-47d7-92d1-adb83c9be208|7892840818760|Biscoito Cookie Baunilha com Gotas de Chocolate Toddy Chocoxtreme 71g
37231b8a-a586-4a96-a7e0-849956da7b60|7895144293080|Goma de Mascar Up2u Sem Açúcar Menta e Tutti-Frutti Mentos 56g 28un
3723d87e-139a-4b90-b8d5-2e100f4b3544|5000267024400|Whisky Escocês Blended Black Label Johnnie Walker Garrafa 500ml
372a8c94-ede2-493d-9a29-bf6a544736af|7896002311762|Snack Hot Chilli Takis 56g
373114f7-9070-4a50-916d-a8f6283b2335|7898530840479|Bala Tradicional Dadinho 600g
3739281f-aae7-45cf-a4ea-5d511b34c339|7898605254309|Cerveja Colorado Session IPA Lata Colorado 350ml
374421b4-9d1e-466a-b12a-9eddb1480e51|7896855901424|Vinho Branco Seco Nacional de Mesa Pérgola 1l
374aacbb-ac42-4e14-b41f-1f5292acfee2|7896547501154|Coquetel Corote Morango 500ml
375488d0-4089-4f5e-a704-59c28773baf7|7897240900107|Refrigerante de Cajú São Geraldo Garrafa 2l
3761174a-5228-4ea5-adc2-df7a059e0d4b|7896299101077|Saquê Azuma Kirin 600ml
3790d9d6-dd8a-498c-accd-2226c7d364c2|7891042000201|Chá Ice Tea de Limão Lipton 1,5l
37a48b0d-e7b7-4ffb-91a4-bc44d7e870cc|609963377824|Vinho Torrontes Argentino Toro Negro 750ml
37ab1e09-36b1-4aec-a0d4-9f94808f9570|7892840815219|Salgadinho Pimenta Mexicana Torcida 450g
37b62e4e-7bb5-4e3d-b473-14babd5d9e98|8880000196260|Suco Néctar de Uva Tial 1l
37b6baab-e5ec-462c-99de-332340d92d4e|7896931611421|Vinho Branco Suave Campo Largo Garrafa 750ml
37c246b1-4bdc-4a99-a19b-2156d52eda10|3052911376405|Xarope de Tangerina Monin 250ml
37c5c4c8-3372-4e95-af5c-3bd6c30c52c0|7898007220179|Água Mineral Sem Gás Puragua 2l
37eb04d0-aefe-41cf-b096-579d6d3d88f4|7896594000204|Polpa Congelada Frooty Açaí Natural com Guaraná Pote 2l
37ee9432-9e85-4aba-b03b-a0ba268b0072|7896005310113|Néctar Tial Manga 330ml
3807fcd6-be39-441f-ae53-87ea2182d207|7896000594198|Nectar Maguary 1l Morango
381263a9-16e7-4b8c-8d69-b797885dae93|SM00201072050|Gelo Filtrado Em Cubos 10kg
381322cd-d932-4fcc-a213-51d6f75b2af0|8054181281088|Vinho Italiano Il Principe Rosso 750ml
381df105-73ef-45e1-90d5-d2796c2a2e7a|7891025124269|Yopro Energy Boost Uht Café Expresso 15g de Proteínas 250ml
3831244c-2a44-487e-8b52-a523e1571d29|7898263241246|Suco Integral Macrovita Laranja 900ml
3831e65c-df12-471c-a257-ef43bc3df688|7898024397373|Bala Tic Tac Frutas Silvestres 16g
383291c1-744d-46b6-bbef-25099ac98592|7898005510340|Sorvete Stetkone Sterninho Trufado Ster Bom 120ml
38372031-afc8-44ce-82d3-3416ef9c03c6|7891079000014|Macarrão Instantâneo Nissin Lámen Carne 85g
384ab201-a363-46b2-a00c-ff41b7973613|7896685200711|Vodka Kriskof Blue 960ml
384d8fcb-065e-4677-b7c4-92ae8816f118|7896023081545|Vinho Brasileiro Chalise Branco Suave 750ml
38503f3c-5dbf-4de8-9ecc-925e00d1addb|7792798007547|Cerveja Importada Classic Quilmes 340ml
38838913-011d-4774-8dac-071c76534fba|7898969801232|Vodka Nizya 5l
388abbdf-3468-4189-8e00-e9421a51ed42|7897110000432|Vodka Leonoff 900 Ml
38971ad9-b5c9-4730-b052-b1e5647fc71f|7891149106516|Bebida Skol Beats Senses 473ml
38c09e3a-862b-4ec8-aaa2-df8e2bdd86bf|7898215151807|Bebida Láctea Uht Sabor Chocolate Pirakids 200ml
38d6cd5b-bce7-4e36-9af7-970d77cad8aa|7898279795061|Chiclete Fini Salada de Frutas Azedinha Embalagem 80g
38e19852-b3d8-444c-b9cd-48bdf4d815bd|5000299628768|Whisky Ballantines 10 Anos Blended Escocês 1 Litro
38eab897-17d9-4b01-afdf-952216807d3a|7896336809669|Vodka Ousadia Blueberry 500ml
38f13727-62e9-4a52-8717-86389c0d0d70|8033413430036|Licor Limoncello Villa Massa Garrafa 700ml
38f87dc6-9293-42a6-a445-ebb05e4f52a5|7896452112582|Espumante Casa Perini Aquarela 750ml
3900a6bf-ed37-4872-abc7-ddf4acafc4ef|7899970400698|Chocolate Wafer Mais Com Recheio de Amendoim Hersheys 102g
3910c263-76c1-4597-9e3d-145eef8a6cbd|7891098010575|Chá de Camomila Leão 15g com 15un
391c3e1f-eec6-40fc-b486-33ee9561bb6e|7790975201214|Espumante Nac Chandon Garden 750ml Laranja
39208633-5a2f-4044-8c7a-d3249404d9b5|6947050202227|Cerveja Importada Bala de Prata Garrafa 600ml
39284375-8d49-4eb4-b441-81243062c212|7896094925120|Engov After Red Hits 250ml
3928c21e-cf13-41c0-9cd5-9caf7ff4dc46|7892840824761|Salgadinho de Milho Em Onda Sabor Requeijão Cheetos 21g
392ceb5a-6ac9-4827-8624-77cc5e733ce0|7891000336311|Chocolate White Top Alpino 85g
3930527a-2f8c-4139-9180-144110ee987b|7798353190426|Vinho Arg Con Piel De Lobo 750ml Rose
393f641f-363f-45b5-b351-1a2a272a58ca|8410036808419|Vinho It Freixenet Chianti Docg Garrafa 750ml
395d0cc3-8ad7-474d-925e-5ee6fd51202f|7898286201364|Refresco em Pó Maratá Goiaba 30g
3976388d-86cc-4b70-9c15-31239c08c9bf|7892840000004|Salgadinho Baconzitos 103g
397eb524-6be5-4b9c-a7b0-c3f8f090afd6|7892840820961|Salgadinho de Milho Sabor Churrasco Fandangos 140g
39961d95-8a31-4e65-b141-120b6f9d14a7|7898994823247|Gin Tônica Easy Booze 269ml
39cd2c66-abf0-4453-8917-6c5a2422a329|7892840267841|Snack Presunto Defumado Eqlibri Panetini Pacote 40g
39d05919-c9ee-4d67-8875-c2416978297d|7804320116816|Vinho Branco Chileno Concha Y Toro Reservado Sauvignon Blanc Garrafa 750ml
39d92eee-3785-4576-b9b8-ede3001b1057|7898957617494|Sal Rosa Do Himalaia Grosso Smart Embalagem 1kg
39e0f6a3-1d93-479d-8539-28e7023fb885|7898012860421|Vodka Slova Frutas Vermelhas Garrafa 980ml
39f211e8-a240-4ec0-87e3-f906c92cd96e|7898912374035|Água Mineral sem Gás Font Life Garrafa 1,5 Litro
3a0bcdda-59a2-475a-bdbd-12cdf3d4cd37|7891141016615|Vinho Bras. Country Wine Branco Seco 750ml
3a1b28b2-9019-40d9-8bc1-c4bfe15cb757|7894900060010|Refrigerante Sprite Zero Lata 350ml
3a400cf6-2fb5-42a3-8317-e72c3b181062|7892840818739|Biscoito Cookie Malhado com Gotas Brancas e Pretas Toddy 57g
3a41ba7f-315d-487b-87a8-bf17208bdd3b|7898075290173|Chá Pronto Rei Do Mate Zero Lima Limão Pet 1,5l
3a470fbc-ac96-497d-b2ea-8890f900b3ae|7898605255900|Bebida Alcoólica Mikes Hard Ice Lemon Tangerina Lata 275ml
3a4e875b-31ab-478b-83e8-8a2b8fce37e8|7891000305379|Biscoito Recheado Bono Sabor Doce Leite Nestlé 126g
3a58ee85-bd88-45cc-8742-dea78d1f0ccc|7891098000811|Chá Matte Leão Original 1,5l
3a8a9d05-4b23-49c2-b653-98db59ef887b|7897507404942|Bebida Alcoólica Mista Jack James Coconut 900ml
3aabbefe-8447-4818-a9e5-2004a74b6e01|8410036808433|Vinho Freixenet Pinot Grigio 750ml
3ac9793d-b1d5-4566-ae59-b0abcd801afd|7730135001605|Vinho Don Pascual Reservado Tannat 750ml
3addf3d3-da08-445e-b329-5463657bcb2e|7622201720391|Chocolate Oreo Sandwich Milka 92g
3ae3e5c6-6039-40fc-863e-7fb61d55867e|7804350003918|Vinho Reservado Syrah Santa Carolina 750ml
3aefb058-46b8-489d-add2-671e688c8817|7898192030270|Suco Pronto Sufresh Néctar Pera 1 Litro
3af58b3d-0938-4f94-bdb9-cab904d11458|7898646130099|Suco de Uva Do Bem 200ml
3af89000-f966-48f3-bf77-d0aa877be677|7896547500591|Bebida Corote Combo Gin Tropical 1l
3b09e3c0-ea6f-449d-89ed-e8d4804a2fa4|7622210570598|Chocolate Intense Meio Amargo 40% Amêndoas e Framboesa Lacta 85g
3b0c26d6-0f04-455b-ae3e-e91a6ddcb74f|7896051168249|Bebida Láctea Com Whey Protein Sabor Morango Zero Açúcar Itambé 250g
3b2b0fd6-46f7-4d74-b539-07a73bfe1135|3092718607258|Xarope Lichia Teisseire 700ml
3b4093f4-204e-43fc-995d-95c456f252cd|7891095031696|Batata Palha Yoki Trad. Leve 105g Pague 90g Grátis 15g
3b4b7c8b-36ad-493e-a6a2-59c8896cc160|602883347427|Cachaça Jambu da Imbuia 700ml
3b63d1fd-0357-4e1b-ad07-b2c00b7282e3|7804300120641|Vinho Gato Negro Chardonnay 750ml
3b7befb6-3826-4c24-90dc-6b3b41cc948c|7897326103729|Batata Palha Extra Fina Bernardo 100g
3b7c80d9-bce1-4a85-af45-5c80c864acd1|7891141014871|Vinho Bras. St Germain Assemblage Branco 750ml
3b873049-799f-4962-bc85-7ebfef3d9345|7892840823252|Salgadinho de Milho Original Skiny 35g
3b934466-9abd-4e5e-ab3f-c13386e97921|7896005403259|Bebida Mista Concentrada Dafruta Tropical Uva 950ml
3b9fd455-c458-44c0-9959-4afc1d43c4e8|7898919902897|Suco Do Bem Caju 1l
3bb3ecee-a0b2-49ea-980f-17d6d8d4e65f|7896336800758|Vinho Tinto Suave Cantina da Serra 880ml
3bb405a3-801c-4059-a551-bde5013bfff0|7896065870770|Energético Night Power Indaiá Pet 2 Litro
3bcc53d1-f54f-4e0d-9ad3-db8a5189d2b9|7896002110792|Cachaça 51 Lata 473ml
3bd41f25-3f01-4880-93f8-18f25de6d241|7892840816728|Batata Ruffles Elma Chips Original 92g
3bf97bd5-a235-4130-bafe-3fa719a28a4e|7898931743362|Água Mineral Sem Gás Preciosa 5l
3c04ed2b-0e69-4ee9-9580-33bddcafc136|7891097106118|Bebida Láctea Uht Cappuccino Zero Lactose Wheyfit Parmalat 250ml
3c1463cb-72bc-4a90-9fda-49be6a85b5a0|7898635550624|Cerveja Session Dew Ipa Verace 500ml
3c2e347b-3901-4fc5-a78f-a1ffac24c36b|7898968881495|Picole Capelinha Pistache 60g
3c36c17e-a7ef-4be6-b42a-49efef4c11be|8410525159619|Bala Fini Tubes Morango 80g
3c3802e6-f7ab-4726-85f5-aeefcd0515bd|7896972300230|Refrigerante de Cola Vedete Garrafa 2l
3c4507e6-43d7-4cc8-bb2e-a7ff4ed31e1f|8002270015991|Água Mineral com Gás San Pellegrino 250ml
3c4696b6-7a48-4d66-b70f-87169b0192e7|7896436100277|Refrigerante Guaraná Fruki Light Lata 350ml
3c48e22e-6db9-48c6-bc4a-fbba44d4bd3b|7893595159733|Espuma Para Drinks Blueberry Begin 200g
3c497f8d-8b6d-47cd-9c5e-203d42fe55a8|7898647851054|Chopp Pilsen Brahma 1L
3c4f6b8a-8464-416e-908f-892954374a5a|7898080665003|Energético Sabor Morango e Pêssego Das Galáxias Baly 473ml
3c5f7b6a-0f3c-4e1b-852c-d6ccb116cac4|7896045506590|Cerveja Heineken 269ml
3c62a663-d4c9-499b-85e8-3351b63ae68f|7896005404560|Suco de Maçã Pronto Para Beber Maguary 200ml
3c77c2a2-2294-4550-a6ce-167f2d547c63|7898230716753|Baden Baden Peach Garrafa 600ml
3c836dbf-943a-4f02-b135-6b60f074cad1|7622210573292|Chiclete Trident Xsenses Spearmint Sem Açúcar 54g
3ca643a0-f274-4041-a1f5-07ac8702655d|7891991303323|Cerveja Stella Artois 473ml
3cc15382-76dc-4df3-ab80-645f1ae4ee16|7622201676063|Ovo de Páscoa Lacta Tripla Camada Oreo 320g
3cc73847-7724-4dc1-805d-f5c8059fa17c|751320695093|Cerveja Tembeta 500ml Amber Lager
3cd87efd-8548-4ff3-910a-a637cbd71dbf|7896016608766|Água de Coco Ducoco 1l
3cde393d-e17a-4977-ad68-184895792267|7896023016059|Gin Theros 1 L
3cec10eb-52a5-4d67-9d8d-3e9c060aa9c2|609963064724|Cerveja Imperial Stout Riscafaca Vierbrauer 350ml
3cee0bc8-ed79-47cc-8a34-3d0a58385365|5600391231585|Vinho Tinto Ciconia 750ml
3cf6dec5-056c-4e97-ad81-207c8149ec64|7898951400986|Preparo Para Drinks Frutas Lichia Sache Easy 100g
3cff2b17-0de0-4685-9b94-b101a56f469d|7895800112786|Chiclete Trident Menta Sem Açúcar 32g Pacote Com 4 Embalagens de 8g
3d00d828-23a4-4a9d-b77c-f9720037559a|609963205172|Vinho Sem Alcool Fermentado De Uvas Chardonnay Vinoh 750 Ml
3d151f87-97e8-474f-b51a-fe3870d94c0e|7892840820411|Salgadinho de Milho Sabor Requeijão Fofura 70g
3d1696d7-1949-44ac-a7d8-0630ab148ec8|7898942053368|Água Mineral com Gás Hidratar Garrafa 510ml
3d1c01d1-febe-4a21-b830-3588561b0448|7893000949270|Nuggets Crocante Sadia 300g
3d200949-7836-49b6-ba40-ebe133f1bf86|7896005312643|Chá Verde Desinchá Sabor Maçã 250ml
3d2582fc-ea68-4c5d-8f5c-398cc596caef|7896685200735|Vodka Kriskoff Tangerina Garrafa 900ml
3d28dbc6-ecc3-4faf-8a24-88e775132324|7622210999474|Chocolate Milka Alpine Milk 270g
3d31f156-64bf-4cac-8645-4343c49c4eed|7896423424539|Chocolate Twix Recheio de Caramelo 40g
3d4bc2b0-24d3-4d11-8a55-b341a28f26b0|7891141034510|Vinho Reservado Rosé Demi Sec Marcus James 750ml
3d6ef7c4-65ee-4f26-816c-7aa2eb5c7aa5|7891075010161|Picolé Fruttare Limão
3d7023f0-d8eb-44cd-a460-be0932be7544|7896102501872|Molho de Tomate Quero Tradicional 300g
3d867368-f93a-4421-96cb-ea8354301d6b|8880000241168|Wafer Chocolate + Avelã Trento Peccin 32g
3d997816-e2d6-4134-b472-d81e32edb0af|7898906925311|Cachaça Black Blend Matuta 300ml
3da01492-0ca3-4083-8f3b-4b93832af924|7896000593672|Água de Coco Puro Coco 1l
3db94144-e48b-471a-955c-b4d19d4ba88f|7896756800178|Espumante Terra Nova Moscatel Branco Miolo 750ml
3dc6c226-c34c-4ff0-9550-55d34035e4ae|7891991304887|Stella Artois Pure Gold 330ml
3dc85fbc-13cd-44c8-b602-5b0103d1a345|7804330006755|Vinho Tinto Chileno Santa Rita Carmenere Três Medallas 750ml
3dca31cc-a92b-4e25-9547-78b722a55cc4|7896092503740|Coquetel Ice Askov Blueberry 275ml
3dcd42ec-16de-4bfe-ad2d-9efecda9b924|7898968881075|Picolé Sabor Goiaba Capelinha 60g
3dd7f4c2-4e20-4e9f-90da-b71ce0f28d12|7896423470994|Chocolate Twix 40g
3ddca570-2e73-4e21-8856-8f44c7d12cc3|7891152800869|Macarrão Instantâneo Yoi Sabor Carne Richester Pacote 85g
3deda2b3-e495-4caa-8267-778a2034921b|7896315146006|Água Mineral Sem Gás Campinho 5l
3df5a71c-5019-469a-9e5a-e9c7fc3a9c9a|7794450003096|Vinho Branco El Enemigo Chardonnay 750ml
3df7f715-3d06-4188-8061-6831c67d22ba|7898080664976|Energético Energy Drink Sabor Tangerina Baly 473ml
3e032a7b-dae1-45c9-94f1-7a6c61508d45|7897275153936|Cachaça Bananinha 900ml
3e1d9e4a-bb82-439f-b1fa-0d96ed3cc078|7899916906031|Suco Sabor Uva Natural One 180ml
3e259e40-13b6-4512-a975-f8d3069a9f33|SM00201159572|Coca-Cola 2l Retornável Troca de Vasilhame Obrigatória
3e2941a8-77e6-4f0f-be4f-7f2f807614a2|7896756806477|Espumante Maravi Rose Brut 750ml
3e2ab581-3bc9-4e41-89e9-e644074efd98|7896221400049|Batata Palha Amarelinha Embalagem 200g
3e398533-2387-42c1-976f-cbbaac62758b|7791250001031|Vinho Branco Argentino San Telmo Chardonnay Garrafa 750ml
3e48cf18-1a22-4a2a-885f-1494c33f17d5|78605831|Pastilhas Sabor Morango Tic Tac 16g
3e57eef8-02f5-4e2d-bca3-003bc8353ebe|7622210562135|Bala Tutti Frutti Bubbaloo 15g
3e5865bd-b1ff-4494-b92d-be2a4b9eb764|7896336810740|Catuaba Tradicional Selvagem 900ml
3e594ffe-6167-473e-be2c-51f36c8705e5|7898341430098|Néctar Uva Del Valle Caixa 1l
3e5b5998-9d96-4be9-88e9-2c0d2f1d10f0|7898755180084|Barra de Proteína Trufa de Chocolate Bold 60g
3e6037fa-a49b-48a8-9633-f4201cd575be|7896266110088|Espumante Saint Tropez Moscatel Branco Garrafa 750ml
3e742af4-090d-4857-920b-1488c9f7789b|7898965716301|Suco Pink Lemonade Villa Piva 1l
3eb71554-3c29-41e0-b944-30e83c97282d|7804350008036|Vinho Tinto Limited Edition Reservado Merlot Santa Carolina 750ml
3ecc2bd0-f5ff-4673-b030-3f7d5bab5be9|7899914200452|Bebida Energética Sabor Pêssego + Morango Vibe 2l
3eccbaa1-48db-4a59-a9f6-865cfc1ebad0|7898966809279|Kit Refil Gin Mar Yvy 710ml
3ee611c2-af06-4f36-b6da-2e33802d4abe|7892840824976|Salgadinho de Milho Cheetos Bolinha Queijo 33g
3eed614b-ac94-4640-a1c7-72fbfa7758a9|8410036809553|Vinho Rosé Espanhol Desalcoolizado Freixenet 750ml
3ef25e97-2023-438d-a7e3-a7ce91f02ba0|7908026902342|Espuma Para Drinks Sabor Gengibre Flowers 240g
3f072975-543b-4cea-b751-65a789ad5c68|7896072923605|Bebida Gaseificada de Maçã Zero Álcool Cereser 275ml
3f077182-9eaa-437b-bac7-23b3d9b9e6fa|7798123974850|Vinho Argentino Viña Las Perdices Reserva Malbec Tinto Chac Chac 750ml
3f15f48e-82db-45ef-b3d3-941c9346db51|7892840820480|Salgadinho Cheetos Onda Requeijão 105gr.
3f171880-79e4-4ad4-81b1-54bd1fe6e304|7891991295086|Cerveja Original Lata 269 Ml
3f183538-4152-4f65-aaf0-ad8c271b0caa|7896050200018|Aguardente de Cana Velho Barreiro 910ml
3f198a94-0460-40b0-a789-1ce0de949bbb|7622210007469|Barra de Chocolate Ao Leite Milka Lu 87g
3f2e1638-30c8-48de-af7a-f2621d8901a4|7896336012250|Amendoim Grelhaditos sem Pele Embalagem 24g
3f366172-d206-4e33-a8ee-1ec4352dee5f|7898929281227|Água Mineral com Gás Acquissima Passion 510ml
3f3d382e-bb01-438f-a257-beffa1644595|7896245704543|Batata Palha Sullper Tradicional Embalagem 400g
3f3f4d63-e1a9-405c-91b6-30b61ee7a4db|7898367983790|Eisenbahn Pilsen Puro Malte 350ml
3f4a78dd-db93-44d8-b5b7-35537f6c57da|7898968671003|Vermute Aureah Rosé 660ml
3f725d82-724b-4cc9-a995-528408fc8cc9|7896010004007|Vodka Skyy Garrafa 980ml
3f7c9a83-fb39-476e-8a7d-1ae65a2afa9b|7892840822408|Salgadinho de Milho Sabor Queijo Nacho Doritos 37g
3f7cc899-17c0-4d82-a65d-c5cb202ab457|8005390082409|Vinho Branco Italiano Sartori Villa Mura Chardonnay 750ml
3f86cd4f-12d2-4d46-938e-44da48ee4b32|7896267773237|Vinho Tinto San Matin Bordô Suave Garrafa 1l
3f9d2126-0208-4edb-bc54-9a66333d2eea|7898929988683|Cerveja Belgian Witte One Way Wals 600ml
3fc440fd-63ce-4aed-b98d-fb7cb05c2726|5600866710423|Vinho Português Alecrim Rosé 750ml
3fc67a86-524d-4210-b1d1-22e11f0bf1db|7898961335155|Água Mineral Sem Gás Daki 5l
3fc68de7-8cad-4d95-9a8d-9695ad882204|7899413377631|Vinho Tinto Dv Catena Cabernet Malbec 750ml
3ffe7f77-9878-48d9-a8ac-1a7a2262af87|7898966788109|Vinho Brut Lovin 269ml
40038efb-d206-4740-84d1-89f6a5918f36|7894900029628|Coca-Cola Zero Zero Cafeína 350ml Lata
401e911f-68a1-4a3f-a4db-0a6bea761475|7898380000016|Água Mineral Sem Gás Regina Garrafa 500ml
402face5-8d6b-4305-8e2f-53f0a7fd408e|7891095911790|Amendoim Japones Yoki 420g
402fe080-f408-4082-a05f-fc119b208dd6|7908484001779|Coquetel Alcoólico Blueberry Corote 500ml
4032e6a3-2136-4e73-913d-dff4de3e4679|7899923609178|Cerveja Lager Zero Carboidrato Sem Glúten Imigração 350ml Lata
4041763f-de15-4453-ad73-2a1a986aa2f4|7790765000744|Vinho Tinto Tannat Marcus James 750ml
4042b65e-e5cc-46ab-a4b2-e660e5a32152|9002490247386|Red Bull Melancia 250ml
4053d858-d330-4bf4-bab7-036f3c62b47e|7896072922448|Espumante Georges Aubert Moscatel Rosé Garrafa 750ml
406ef344-5103-488e-ab38-1bf02232ca86|7893000052888|Escondidinho de Carne Moída E Purê de Batata Sadia 600g
40782d46-d6c3-4f27-b7cc-da7acf1386c4|7794450008053|Vinho Tinto Argentina Catena Malbec Garrafa 750ml
407ec9ce-e8c4-49d2-ae67-178f2c608db6|7896002311755|Snack Xplosion Takis 56g
408555ba-5a6b-451e-a7c6-cd429aac2223|7898965094003|Kombucha Tao Uva Basic 275ml
409e673c-920b-42c4-a814-0ee3eab88304|7891990000315|Vinho Tinto Dubar Quinado Garrafa 900ml
40a505f4-fb8c-427c-a181-681609cff715|7891091061987|Salgadinho Pippos Anime Bacon Embalagem 60g
40a64b19-94af-46f2-b075-072861130d09|7891150068094|Picolé Kibon Magnum Vegano Amendoas 69g
40ad545d-4216-47d1-aa46-3e398acd3526|7896436102356|Refrigerante Fruki Guaraná Light 200ml
40b18f42-3ebc-4c20-a05d-8f877695b4a9|7896452104167|Vinho Arbo Merlot Tinto Seco 750ml
40cf60df-8aba-4393-ae86-fd3afd435058|7891149440603|Refrigerante de Laranja Sukita 350ml
40d1458d-cf4f-4af6-81fc-9addbeed761b|7892840822521|Salgadinho Queijo Torcida 35g
40dcbc69-8607-417d-a011-1ff585a303a9|7798123970180|Vinho Tinto Argentino Las Perdices Grigio Pinot 750ml
40ebe037-8cd8-4629-8d91-f1023a4ee847|85156210015|Vodka Ketel One Garrafa 1l
40efd6cf-611b-47ad-b302-81b813554673|7892840816735|Batata Ruffles Queijo 37g
40f1e7e2-9169-41b9-b0ed-a6b189a0376a|7798085641173|Vinho Tinto Malbec Cava Negra 375ml
40f3d1de-d1e1-4829-8067-d4d820adb7d4|7898930340685|Copo Descartavel Copoplast 400ml 50x1
40fc4033-c43b-4b4d-a940-23de6dc0dc21|7896072988000|Cereser Frutas Vermelhas 660ml
40fcb34f-b1e7-47b2-bc36-1d9291ad72a3|7622210674050|Chocolate Ao Leite Lacta Diamante Negro 80g
40fd1ccc-9e11-4847-83fd-8d31d9b82cf5|7896000598257|Gelo de Coco com Morango Puro Coco 180ml
410254cd-d58d-4f3d-85e4-6c0f70fde876|7898949172048|Vinho Tinto Terra Nostra Finca Malbec 750ml
410a398e-7815-4ae3-8a26-e67454fe8929|7896024760586|Snack de Batata Original Piraquê 60g
410f6947-81a8-41c0-86be-80b0b670cb2f|7898955093979|Cerveja Do Tipo Session Ipa Embalada Em Growler Colombina 1l
411b0438-42ea-4052-9674-99e67b2f82b4|7892840819842|Salgadinho Sabor Pão de Alho Torcida Jr. 60g
411fa538-6eb2-4c01-842c-5d2a538e9883|602883009660|Água Mineral Entre Rios Pet 1,5l
41398f32-00fa-449f-b67f-fcc1806e5711|7896000598264|Água de Coco com Maracujá Puro Coco 180ml
413b2333-fdba-4484-8338-ad231792486c|7622210573353|Chocolate Em Barra Lacta Laka Branco 28g
414a02ce-8168-42a9-a0e6-13c50e9c727b|7899916900060|Suco Pronto Natural One Uva e Maçã Garrafa 300ml
41971ed2-09a7-4233-a573-45c86faf7a8e|7892840822637|Salgadinho de Trigo Pimenta Mexicana Torcida Pacote 60g
41a3062d-5762-4223-a58c-f6e0c16f1c87|7896383730428|Aguardente Prata Ypioca 965ml
41aac378-d2b4-4d3c-bf52-7a0351f3c929|7893000290259|Salame Tipo Italiano Sadia 100g
41c09f97-7ef4-4561-8006-2835a49a1518|7898080664662|Energético Sugarfree Baly 473ml
41c23eb5-10c6-476e-82fe-d0e1bf1d66fa|5601174190006|Vinho Periquita Branco 750ml
41d960f9-d8b7-4185-912b-df3adf994d03|7804315010005|Vinho Chileno Undurraga Cabernet Sauvignon 750ml
41e5da8f-32a0-4bf2-a227-3250c709fc18|7896005403525|Refresco Dafruta Tp 1l Uva
41eae685-06d2-46e7-9e08-0841c4f5d0b1|7898080665355|Bebida Energética Abacaxi com Hortela Baly 2l
41ed8ccb-5c49-41bc-9d2a-679bc0aa3c80|7896002111973|Bebida Não Alcoólica Ice Zero 3 Limões 51 275ml
41f4e6ee-ffe0-4434-875f-e91cca230cf6|7898005513419|Sorvete 3 Chocolates Sterbom 2l
42049a62-0481-42c8-88a4-c534c083e63d|7892840820695|Bebida Isotônica Zero Sabor Laranja Gatorade 350ml
4205f16d-1e5c-4fb5-8e2d-3ce86a3fbf1b|701575394944|Bebida Mista Tangerina Limão E Sal Lambe Lambe 355ml
4259ebf9-a15e-46bf-83ce-755c203b3a6d|50196364|Whisky 12 Anos Buchanans Garrafa 1l
426110d8-5b3f-4ad4-82e9-d0c497b5a4ee|7896756805050|Espumante Bueno Vic Brut 750ml
427152c7-8342-4243-9b32-e85015cfb367|7891121283006|Licor Stock Gold Marula Garrafa 720ml
4278ec59-18ef-4ec9-a52e-96f19690e005|7898970731405|Gelo Saborizado Sabor Amora Coco Leve 190g
4283788f-50b6-41f4-9cfb-eb809cb438ce|7896579330104|Água Mineral Sem Gás Yara 5l
4288bc3b-7e8a-4aa1-966b-319cf724abff|7896383730114|Cachaça Ypioca 160 Anos 700ml
42a21c2f-dccb-4cf8-9bd7-1f3d13ff94f9|7896010001600|Gin Seco Rocks 1l
42ad6475-71ca-4174-8834-f2182d0b9c47|7891095911066|Tempero Dry Rub Para Aves Kitano Churrasquear Frasco 115g
42b35026-1040-405b-bb24-5795e1654027|7898917681022|Suco Pronto Guaracamp Embalagem 285ml
42baaf53-ac94-4747-b904-ff36679ef845|7804314000588|Vinho Chileno Branco Viu Manent Punta de Lobos 750ml
42c5a4f2-a236-4739-8beb-d65fe2df7a4e|7898966788215|Espumante Brut Rosé Lovin Wine 269ml
42cf717e-ce5b-45ac-b990-6f05b2378dbb|7891149108176|Cerveja Patagonia Weisse Lata 473ml
42d0f898-7e62-4e66-96dc-a3c285fc1d75|7897388406042|Amendoim Chocolate Confeitado Dori 100g
42f4c148-9449-4d02-9f47-3165d4f6bb7d|9002490275020|Energético Red Bull Spring Edition Sabor Frutas Vermelhas Sem Açúcar 250ml
430fa983-4a84-498b-99b3-c25ecbad354e|7895000292035|Água de Coco Taeq Caixa 1l
4311691b-ab62-4661-863d-97cf70661f56|7898994496014|Água de Coco Aja Coco 300ml
43130ee0-9cea-4ebc-8072-9f912ffd95ce|7898132841225|Energético Flying Horse Lata 270ml
43165d1b-5e93-4123-9198-4b5f1d224c6e|7809625206469|Vinho Chardonnay Reservado Toro Negro 750ml
431a467b-c491-48a0-87d2-7fa1154c11ca|7898422670160|Vodka Kislla 900ml
43235c52-5cd1-4aa3-bcac-d69a5d926a27|5010677360111|Gin Star Of Bombay 750ml
43419636-c277-44f5-b220-1bf0ca415465|7896547500857|Bebida Ice Limao Skarloff 275ml
436b6636-ee37-49ac-917b-4d5d658a2d26|7891075403215|Picole Clássico Cobertura Chocolate Magnum Pacote 69g
4370fb2b-9eec-44c9-8632-be4dd51d58c5|7896855900120|Vinho Tinto Pergola Cabernet Sauvignon Seco Garrafa 750ml
43adf798-4499-4df5-84b0-e37d3ee9ff46|7898235981170|Cerveja Blue Moon Belgian White Lata 350ml
43b1b12b-07a3-491c-b4df-d510d664aec8|7891000120507|Sorvete Sabor Creme Tradicional Nestlé Pote 1,5l
43b8eb64-7213-43b5-9eee-365bbf2ef1ab|7898192031550|Suco 100% Laranja Sufresh 1l
43cb22e4-dccd-42a4-b743-61df066df7e0|7898938890120|Energético Monster Rio Punch 473ml
43cdcb34-effd-4fa6-9f65-0abf487b8fad|7804641500010|Vinho Chileno Chilano Cabernet Sauvignon Tinto Seco 750ml
43df0d79-29da-4fdc-bff2-565dfc90156e|7898377661848|Bebida Mista Alcoólica Gaseificada Limão Ice Cabaré
43df9a16-7c4a-4f57-8ae8-9d8782b8f3c9|7804670770613|Vinho Chileno Foye Gran Reserva Cabernet Sauvignon Tinto 750ml
44078d71-a398-47f8-adbc-2de0151b8340|7898641107447|Whey Protein Shake Cookies Dux 250ml
4407b78e-92f4-4504-af17-649cab222037|7790240017045|Vinho Argentino Trapiche Vineyards Malbec 750ml
440f9e1d-7a12-47fe-ba2e-d3cfb598316c|7898962676271|Salgadinho de Milho Presunto Elma Chips Fandangos Pacote 90g
44293133-14a6-42ae-b30c-95ff9d5c67ab|76840376308|Sorvete Chocolate Fudge Brownie Ben e Jerrys 458ml
443dcfd6-3a54-4b1d-a5c7-cb9ad1ee133f|7892840816704|Batata Cebola e Salsa Ruffles 76g
4448e117-e7dc-48b1-bb5a-a078437ca4d4|7891000441039|Chocolate Kitkat Mystery Nestlé 41,5g
444fed68-3cf8-435f-8de0-747b0a423ade|7898377662050|Energético Tnt Energy Maçã Verde Zero Açúcares 473ml
445425fa-439b-4e8c-999d-462002ba3465|7898303141116|Água Mineral Sem Gás Goya 5l
4459ab08-35d4-4deb-8a16-2e3bfeb8de94|7894900701593|Refrigerante Coca-Cola Zero Açucar Garrafa 2,5l
44a13161-a639-44ed-a805-01af31d96183|8055684022970|Vinho Tinto Italiano Roversi Barbera 750ml
44beb848-6473-45ca-8c58-847a2c93b404|8016608010732|Vinho Tinto Italiano Rosso Marche Igt Enjoy The Silence Conti Sani 750ml
44fa96d1-fd49-4c7c-9fd1-f4fba7b966cb|7897395001681|Energético Mango Summer Tnt 473ml
45059a8d-139a-41e5-9c6d-74dfeccf90dd|7896005310366|Suco Pronto Tial 100% Manga E Pêra 1 L
450d265a-2970-476b-a3fd-62a2f80b4994|7897396562501|Água Mineral sem Gás Daflora 1,5l
45101610-c7ed-4b0e-99ec-630b24f58dad|7908026901499|Bebida Mista Drink Sabor Moscow Mule Flowers 269ml
451d02cd-3a16-48c4-b053-17d0598c54cd|7891083611152|Espumante Rosé Chandon Passion 750ml
45487b61-4170-455a-a580-d8bbc6f4302a|7898970731269|Gelo Agua Potavel Ice Boss
4548e45f-78b6-4392-921c-7d1d8e3d616c|7898635644866|Sal de Parrilla Com Vinagrete Br Spices 300g
45552417-f213-47d0-923a-f576b9e6a5dc|7804300137366|Vinho Gato Negro Pinot Noir 750ml
457b7466-a75d-4d57-a25e-4606b74e7e5b|7899914200568|Gin Epic Sabor Melancia
457ef93a-6bf9-4d50-8a47-363462feb14d|7898968881051|Picolé de Morango Capelinha 60g
45800570-e3bc-4d81-a0da-956ff6d68c3a|7891008268881|Chocolate Barra Garoto Ao Leite 90g
458c8dca-55b9-449d-bf29-4ba3461275a1|7804340100184|Vinho Chileno Cosecha Tarapaca Carmenere Garrafa 750ml
45a36cce-06c1-4da4-b734-ec31c7fcbe55|7896077075576|Bala Erlan Mastigável Guty Morango Embalagem 100g
45a6bbb7-f3a9-466c-ac3f-06068452a69d|674545000841|Tequila Don Julio Blanco Garrafa 750ml
45a7d0da-9482-43ad-aff7-786fdac2a65e|7804320656243|Vinho Chileno Tinto Casillero Del Diablo Cabernet Sauvignon Garrafa 375ml
45adf04e-e649-4beb-8063-2af59434ad6e|7898944548046|Água Mineral Premium com Gás Cristal 1,5l
45b9e6a9-ad9e-4671-ac49-12c5293119d6|7892840816766|Batata Ruffles Churrasco 37g
45beb2f2-c16d-4816-af0e-9e7a44049e55|7898024395232|Creme de Avelã Nutella 140g
45ccaedc-1871-4fd9-8f07-7e835644085a|7896452112001|Espumante Brut Casa Perini 750ml
45d05bb2-53ea-4101-9613-3db217f7c72d|7893218003979|Bebida Mista Alcoólica Gaseificada Sabor Citrus Johnnie Walker Blonde 269ml Lata
45e0426e-df74-4f80-b02c-c71f8d62c342|7896243502103|Cachaça Bananinha Garrafa 950 Ml
45e714f1-464f-4183-bdba-dd149af7d559|7898694491340|Cerveja Puro Malte Praya 600ml
45f6d76e-1a51-424c-910f-0f2c6569ac95|7898218030017|Salgadinho Tortilla Chips Original Garytos Sequoia 120g
45faa1f5-2a2b-4a7d-8b7a-0f4b02f63cf4|7892840821104|Batata Frita Ondulada Ruffles Lanchonete Cheeseburger 70g
45fb5fc2-b825-4b19-b1ec-3520f680610a|7898994812494|Kombucha Sabor Tangerina Lind 350ml
45fd4dad-c1b7-4bd5-b689-ad3e9e27e8c2|7808725410158|Vinho Chileno Chilano Dark Blend Tinto 750ml
4606cee5-3f8a-492f-8c1a-16980790735d|602883060432|Kombucha de Abacaxi e Hortelã Pod 310ml
460c41c6-a5c2-4d3a-9172-0906c4647fd5|7894900097542|Refrigerante Fanta Ghost Face Punch 350ml
4610b52a-1a65-45ff-88e9-43ffa9b4a1b1|7898932686262|Vinho Tinto Reserva Carménère Becas 750ml
464c394b-d7f6-4eea-85ea-bb3b8b232999|7896514702003|Coquetel Duelo Pêssego Garrafa 500ml
4658728d-51c0-4ec7-873b-1322b10361f3|7891121210002|Licor Stock Morango Garrafa 720ml
465911ea-8d99-45a3-87ff-bdd20568ec8e|7804300141134|Vinho Tinto Cabernet Sauvignon Gato Negro 750ml
467b5b23-8500-4b4a-b73b-0122f90c8ae2|7896072910384|Sidra Cereser 660ml Pessego
4697f0b9-1eac-4904-888c-fce547587725|7892840822736|Salgadinho Lua Parmesão Elma Chips Cheetos 143g
469d206d-f9c3-4060-b831-7bd401890149|8054181280845|Vinho Chianti Docg Terra Del Giglio 750ml
46b39449-7f4a-48cb-b2c0-7fb0de3087b6|7896685200728|Vodka Kriskof Lemon 900ml
46cc68bc-1c9d-4683-96da-28fff0b7aee9|7898968881358|Picole Capelinha Zr Amendoim
46d803a4-738b-4f63-ad5f-f30e0871f655|7891149210503|Cerveja Escura Caracu 350ml
46e5f645-44e4-4877-ac68-48c1c78ec6b7|7896445491083|Água Mineral com Gás Petrópolis 500ml
46eaca08-aa67-4da0-bfec-d97070b4a4e3|7898080665898|Energético Sem Açucar Baly Reddragon 473ml
46eba239-4049-49b5-8489-b7bd3554fa9d|7891193006442|Panettone Seven Boys Gotas Choc. 400g
46eddaf5-fb8a-4362-9bc8-51ff62417fd8|7622210592637|Biscoito Recheio Chocolate E Morango Trakinas Meio A Meio Pacote 126g
4702ec36-6d53-4a9c-a90e-82bea0fdd32a|7622300864637|Chocolate Lacta Diamante Negro 20g
4706440a-3127-4cfb-9830-a75fa6aab33d|7898475648079|Vinho Tinto Cosecha Tarapaça Cabernet 750ml
4706d330-4c9a-423b-826d-54f9f7047979|7898932686446|Espumante Rosé Zero Álcool Ponto Nero 750ml
470ab933-11de-4598-8fee-cd10755fa559|7804413000694|Vinho Chileno Casas Del Toqui Reserva Carménère Tinto 750ml
470d9348-c8b7-48d2-aa44-e5ffa7970754|7891991001380|Refrigerante Soda Zero Antarctica 2 l
4714347c-82bf-47c1-a8df-c00455758a5a|7897344800730|Água Mineral Sem Gás Leven 1,5l
47239d97-2625-4d6b-99b2-4b4b88798d0b|7899975800585|Sorvete Sabor Napolitano com Flocos Tradicional Nestlé Pote 1,5l
47385336-8408-447a-9516-9a062a6cd381|7808725404515|Vinho Chileno Chilano Chardonnay Branco Seco 750ml
4757ed64-32a7-409b-b309-db7c31324653|7804314945711|Vinho Chileno Viu Manent Secreto Pinot Noir 750ml
4778c42c-abb5-48ed-b374-82aae238d330|7896311775705|Barra Proteina Integral Medica Creme de Coco 45g
477fa42f-ca2b-4c64-9c38-9dfad0c8d3de|7896423423914|Confeito de Chocolate Ao Leite Pipoca M&Ms Pouch 120g
478d9e5f-1c82-40b5-919b-d365a5b93c09|7892840823047|Batata Frita Ondulada Churrasco Elma Chips Ruffles 68g
47953403-570e-426c-9569-3e88b61acd60|7808725405666|Vinho Tinto Chileno Ventisquero Reserva Red Blend Garrafa 750ml
47a21cca-071a-4734-820a-cf7b418cb84c|7898377663040|Cerveja Puro Malte Sem Glúten Petra Ultra Lata 269ml
47a9c491-64e2-4de0-b2a7-4bc7251ae467|792840823467|Salgadinho de Milho Cheetos Onda Requeijão Pacote 105g
47c2d931-b739-497d-b12d-2a7934ca069d|7898942053948|Cerveja Nacional Moema 350ml
47ccdf9a-4f8b-4b48-8b09-426ebac0aa0a|3263810147090|Vinho Francês Rosé Cochonnet Grenache Le Petit 750ml
47e967ac-751d-4c92-a4a3-f17a8ea0b156|7891991308243|Cerveja Skol Zero Long Neck 330ml
47ee588a-3559-4c10-ac24-622c7162ab07|3092719700309|Xarope de Maracujá Teisseire 700ml
47f04302-df6a-4976-b370-0c24e59e951c|7898215157878|Piracanjuba Proforce Chocolate 1l
47f07914-82df-4dae-9b53-2f456fdc7f28|7898965716332|Suco de Tomate Villa Piva 300ml
47f3cb29-9b0c-4c74-ac0a-d18a98b04d8c|7896053800253|Licor Esp 43 Diego Zamora 700ml
480c1d9b-c8c6-408f-b399-c3aa15c5cf1e|7898938890076|Energético Monster Zero Sugar 473ml
481b911a-851b-422a-8149-87c7babe2c2a|7896000598080|Club Soda Britvic 220ml
481dc0b3-2ad6-45b1-b6fb-cefae1807cf6|7891515605773|Penne Sabor Ao Molho Parisiense com Queijo Parmesão Ralado Perdigão 300g
48299471-25ee-42e7-bed9-ba0833c68848|7891150067912|Sorvete Cremosíssimo 4 em 1 Tropical Kibon 2l
483bd64d-91a8-49aa-9ac2-827b25b58086|7898080666260|Energético Manga Zero Açúcar Baly Garrafa 1l
48775fdf-2eea-49c3-8374-26ba13afbcee|751320695079|Cerveja Uruguaia Patricia Salus Garrafa 500ml
4881905d-f0a4-4c76-b7e4-d8145b6bec28|7898968881044|Picolé de Coco Capelinha 60g
488325ef-7132-4a8b-bbf4-2b2a97416583|7891091061826|Salgadinho Pippos Milho Embalagem 30g
489a2ecc-87f6-4e11-8448-8e44fe6ce9f5|7898132846756|Energético Flying Horse Melância Fresh Lata 270ml
48a96b33-163d-4d65-b86a-8edfa26e03ae|7896005309902|Néctar Tial Kids Uva Caixa 200ml
48b00c23-0637-4935-83b5-2d91b09d3325|7891008121834|Choc Barra Garoto Talento Pc 85g Amendoas/Passas R
48c6a06b-3fe7-42bf-b1a1-5b266a866d02|8501110080644|Rum Havana 750 Ml Club Ouro
48d1c776-3038-42c7-ada8-76c227e74b64|7898686950978|Bebida Notshake Protein Morango Com Tamara Notco 250ml
48d2b7b4-c38d-4f43-ba22-284c279d2e52|7898968881037|Picolé Sabor Chocolate Capelinha 60g
48d7d195-f958-4234-b425-9c8cccfb0b85|7894900550030|Bebida Mista Uva Del Valle 1l
48e0c7f5-7e8c-4895-8433-10be1211bcc7|7898962528020|Cerveja Laut The Dark Lager 600ml
491a7392-749c-41ee-aafe-ef927e554121|5000267192871|Whisky Escocês Blended Blue Label Elusive Umami Johnnie Walker 750ml
491d8d27-4473-42e4-b92a-483180cdef05|7891095031122|Batata Palha Extrafina Yoki 100g
49269724-2d9e-4a43-9600-d48caf18f75d|1220000250031|Energético Monster Pacific Punch 473ml
4942dd0c-5ec0-4cfd-9230-837b8dd425c3|7898422678272|Gin Eternity Melancia 900ml
4951cdc4-f56c-47e6-9266-f53d638542e7|796002111034|Bebida Mista 51 Ice Baladas 275ml
496b35b3-d6bc-4414-8ab3-f9aa6b38edd6|7896005404218|Néctar de Uva Adoçado Maguary 200ml
496d08c1-2d11-40c4-b0d0-128149b1c2e1|7898949766827|Vinho Tinto Suave Vilena 750ml Cabernet Sauvignon
4976fd5b-1065-4528-a79c-a5cdccb9e6fe|7892840818036|Batata Frita Lisa Cheese Lays 80g
49922120-cd3b-4305-b4af-165357e95001|7898906925557|Cachaça Matuta Flor de Banana 300ml
4992a26d-c1f4-4296-a9e0-414d82d40f6f|7891141000621|Vinho Bras. Saint Germain Blanc 750ml
49988958-f0bd-4fca-9b5f-27ff63f9fe17|7899914200445|Bebida Energética Sabor Laranja + Tangerina Vibe 2l
49a5fdc1-70e5-4f6b-bbfa-c1b256d0379b|7622202269844|Barra de Chocolate Ao Leite Milka Avelãs 90g
49b2f4fb-acf8-4005-9c01-608a3f0b7bd8|7894900530025|Água Sem Gás Crystal 1l
49b9a0e8-2379-442b-b820-5430e58bad25|SM00201071930|Carvão Vegetal 10kg
49c6757c-b610-42e5-84a8-b038d5deb995|7898714830227|Vinho Branco Sauvignon Blanc 22 750ml
49d5ace2-6b40-463d-805b-316c81600c0d|7898920195028|Água Mineral sem Gás Mariza 500ml
49fc4980-8492-4c7e-a32c-2f137a966752|7897146100045|Vinho Tinto o Gaúcho Suave 700ml
4a07b700-579d-4737-8775-47a775bb7037|7891050003645|Whisky Jim Beam Garrafa 1 Litro
4a0f57b3-5d05-4d93-b5a4-645912d84f0e|7892840820596|Salgadinho de Trigo Sabor Vinagrete de Churrasco Torcida 38g
4a126c99-5d11-4295-a3a9-25ddccf4128d|8410384003016|Espumante Alemão Freixenet Desalcoolizado 750ml
4a1bdde6-aa7d-4dd2-9aab-88d8c34712d2|7808725400159|Vinho Tinto Chileno Ventisquero Reserva Syrah 750ml
4a25f28f-d3f3-4360-ac73-f881017c74a9|7898605251698|Cerveja Appia Colorado 410ml
4a2e8f40-b675-4241-8838-e62e964b88fc|7908026901390|Gin Ecogin Sabor Gengibre E Limão Siciliano
4a45fc48-8e49-4d28-aba8-cdd94e22131c|7896294648218|Água Mineral Dias Davila S/Gás Pet 200ml
4a4d8b2e-1b45-4f13-aff6-c4dc8aea1a69|7891121213003|Licor Curaçau Blue Stock Garrafa 720ml
4a58a9b4-bdf4-4c31-8c04-15513349c395|7896034301953|Vinho Brasileiro Tinto Suave Cabernet Franc Granja União 750ml
4a635776-ae8d-404d-be1b-78cffdca5c3d|7891991301916|Cerveja Patagonia Ipa 350ml Lata
4a676226-a1f2-4848-b596-8b38ed0949e8|609963064809|Cerveja Enxame Honey Beer Vierbrauer 350ml
4a6fd2a1-6586-4fce-9a57-c7862f6d508b|7891000376843|Biscoito Recheado Chocolate Bono Nestle 90g
4a7b79fc-9628-4211-aba1-066305d71107|7891141022777|Bebida Keep Cooler Classic Citrus 275ml
4a829dbd-96b4-4a15-b22f-7548931643fa|7898686950305|Not Milk Original Leite Vegetal 1l
4ac197bf-0d31-4b52-a5ce-53dbb4ac497f|8001110016303|Licor Disaronno 700ml
4ac2e768-86ee-4216-85d5-fc671800296b|87000005525|Whisky Bulleit Bourbon Frontier 750ml
4af3923e-bc2f-4585-967a-9cd4051283d6|7896245701443|Salgadinho Mikão Queijo 140g
4af8cc0c-7484-4908-9750-9f501efc3e53|70847022015|Energético Monster Original 473ml
4b05bc3e-8e9a-45e7-a6c9-a9046fcf0c63|80686006077|Bourbon Jim Beam Honey 1l
4b09f892-3d6f-468b-a065-afef4c80384c|7896005403211|Bebida Mista Concentrada Dafruta Tropical Laranja 950ml
4b1f1659-11f9-4d3f-b435-821897938ad1|7794450090553|Vinho D.V Catena Chardonnay Branco 750ml
4b43be84-b170-486c-b2ec-e15a7763bfba|7891991302029|Cerveja Michelob Sleek Ultra 350ml
4b5fa34c-69af-47f0-b8ff-0bb2e13c6ed5|7891991298537|Água Tônica Zero Açúcar Antárctica 1l
4b6c7f1c-9e76-4066-933b-f0339cd3651d|7896062801203|Água Mineral com Gás São Lourenço 300ml
4b73aec1-ee88-40ed-b9ab-635ddd2e39f0|7896447500806|Água Mineral Sem Gás Igarapé 5l
4b798e7e-396a-4edb-a214-74498f5efd20|7896000598103|Suco Pronto Sabor Cranberry Britvic 220ml
4b9e99ba-e252-449f-ab30-d40d5e9c9b78|7898367984377|Eisenbahn Pilsen Unfiltered Lata 350ml
4ba9af0e-d720-4087-b697-1df52a37fee4|888849000296|Protein Chips Cheddar & Sour Cream Quest Nutrition 32g
4bb7054f-f111-458a-9749-6ac96c132e22|7896855909581|Vinho Tinto de Mesa Suave Pérgola 355ml
4bb7e927-e525-48eb-bf1a-0b373c777747|7896002732192|Bebida 51 Ice Neck Limão 275ml
4bc0e26f-c83b-4bb1-9794-432ab192d08c|7897395031626|Energético Tnt Energy Original 473ml
4bceab36-97c0-4737-90b4-c0f45b41343e|7891091061963|Salgadinho Pippos Anime Presunto Pacote 60g
4beb5f09-d70e-4580-8781-8938fedf2597|7896037913146|Vinho Tinto Suave Quinta Do Morgado Garrafa 750ml
4bfd7c47-c74d-4e8f-94d3-05e90ce0ed46|7891021006934|Café Torrado e Moído Extraforte Vácuo Melitta 500g
4c10d204-2b75-46cf-b18e-20d2132871f1|8410702046992|Vino Tinto Red Blend Tempranillo Syrah Botella 750ml
4c2607c8-3e3e-490d-9c85-7d31e14f72c6|7896336809942|Chopp de Vinho Pinkmoon Pet 600ml
4c2ef144-de9b-4f2b-8b6b-b4593eef5394|7035542005308|Licor Cointreau Garrafa 700ml
4c309f56-a0e1-4201-994e-cfc3b5f6ff19|7899934817180|Suco de Laranja Integral Sem Casca Oba Bem Querer 900ml
4c34bfc9-c99a-4159-98e5-58ba1fbc4d58|7891095031399|Farofa de Mandioca Apimentada Yoki Premium Pacote 380g
4c7c37f4-8810-485b-9501-4fdf4b535946|7896050201329|Água Tônica Pura St. Pierre 275ml
4ca56f68-1779-4815-8c19-08fb7984b0ab|7891991308274|Cerveja Zero Sleek Skol 350ml
4cac7892-86ed-4ff3-933b-f2e2482c88ea|7896403900022|Vinho Tinto Santomé Seco 750 Ml
4cb16bb9-3a87-4731-be41-57c757344f29|7898215157977|Piracanjuba Proforce Café + Energia 250ml
4cb82cd1-c0d5-41fb-8f4c-19714703ba45|78905351000|Original 600ml com Vasilhame Incluso
4cb9aad9-f218-420b-8e37-c1cc237e0b34|7892840253646|Batata Frita Elma Chips Ondulado Original Ruffles 167g
4cd91416-41c1-4f1b-864e-d0cd60b6b6e5|7891091061765|Salgadinho Pippos Vitaminado Queijo Pacote 200g
4cd94273-ac7f-4d2e-a005-80c21fa403f7|3500610087745|Vinho Tinto Calvet Bordeaux Supérieur Grande Reserve 750ml
4cdd781b-6689-4e7c-856f-6a112ba50a7e|7891515479558|Salame Sadia Salamitos Pepperonico 36g
4cf29b2d-96c9-4305-9571-939ccecbee24|7896062802057|Água Mineral Sem Gás Pureza Vital Nestlé 1,5l
4d17a5c9-8c88-488e-8856-7d8c65cc6afc|7898617581301|Suco Em Po Sabor Acerola Marata 25g
4d1e0f7d-6e57-412f-8053-a452373be007|7860247211989|Biscoito Cream Crackers Piraquê 200g
4d453fcd-e9b5-4421-aeb2-22c9b8c010e0|7896445412910|Água Mineral Indaiá com Gás 330ml
4d4e5010-366a-4b85-b367-55faa59dec6e|7898965716318|Pink Lemonade Villa Piva 300ml
4d592895-ff24-4e37-b937-af53cd84a619|7892840818708|Biscoito Cookies com Gotas de Chocolate Toddy 57g
4d6e18bd-114c-4b43-954c-9a71d5e96f53|8410525146435|Bala Fini Tubes Acido Morango 80g
4d9e2217-135e-4205-a32a-67a0a17267bf|618341124769|Gelo Saborizado Para Drink Sabor Limão Gela Aí 185g
4da32571-21a6-4b6e-ae38-98a8f18224cc|78948150|Wafer Lacta com Recheio de Oreo 20,1g
4da55cc1-7381-43f4-9b2c-c6ffa86cd9df|7897184000130|Refrigerante Guaraná Mineiro Zero Pet 250ml
4da6812e-b146-40e7-8242-5a63dd462fde|7896579330067|Água Mineral sem Gás Yara Pet 2 Litros
4da9a44a-32ec-43d7-8c0b-23ae539d4657|7804315030027|Chile Vinho Tinto U By Undurraga Merlot 750 Ml
4daca47c-0786-4710-85ee-53e93236d600|7892840818630|Biscoito Cookie Original Toddy 38g
4dbd0719-d5f1-43da-a388-ccd23f7d92a8|7622210819147|Ovo de Pásco Lacta Diamante Negro 300g
4dc34b0a-122c-4ad1-97ff-37ab55b2c528|7899934803466|Suco Laranja sem Casca Oba Bem Querer 1,7l
4dc837ef-d8a1-4a39-8578-6fb5e56553b8|7896579390054|Refrigerante Citrus Yara Lata 269ml
4dd65bf7-2b8b-46d4-884b-b6d7d0138196|7898966809040|Gin Yvy Ar 710ml
4de40292-727a-4630-a984-8d64019419b7|7894900031713|Fanta Laranja 1l Garrafa Descartável
4dfbe9b5-ac71-45ce-8548-558e7a5f6dfe|7896311710317|Barra de Cereal Integral Médica Protein Crisp Doce Coco
4e003882-a06a-48b0-9aba-9fb0f30f3fd3|7899916904839|Suco de Uva e Maçã Natural One 900ml
4e03fc14-3e0e-46e7-971c-8adeec6fbefd|7896256066081|Snack de Arroz Integral e Milho Sabor Presunto Natural Life 70g
4e07f106-9883-481d-adb4-9ee88ffcf7fb|7891150055858|Pote Kibon Cremosíssimo Napolitano 1,5l
4e18e895-4e77-4005-8348-72f204a7274e|7894321242521|Bebida Láctea Uht Chocolate Toddynho Levinho 200ml
4e1ba9bc-e820-46c1-9cf2-23e94a6fbefe|7891095002177|Amendoim Japonês Yoki 150g
4e1da115-601d-40b7-a092-63b30af20f60|7622200000111|Chocolate Barra Milka Avellanas Embalagem 100g
4e1df9cd-4ffa-491c-819f-27ed3818b9d7|7896371000519|Cerveja Sem Glúten Lata Therezópolis 350ml
4e2651f6-c5e7-4046-bdca-f8be64a07e16|7896240709086|Kit Cheirinho de Bebê Colônia 200ml e Loção Cremosa Hidratante Rosa 160g Lavandita
4e3ab160-b061-4187-a492-810051e9b668|7790036975580|Vinho Tinto Torreon Blend 750ml
4e3d48bd-9479-4e52-8884-d69bb52d9c47|7622210573261|Chiclete Trident Xsenses Peppermint Sem Açúcar 54g
4e4e964e-95f0-4761-9e02-c380fa73b655|5000291023462|Gin Tanqueray Sevilla 700 Ml
4e507caf-70d7-4474-81d4-02fc37312691|7891515591939|Queijo Mussarela Fatiado Sadia Soltíssimo 150g
4e55e0df-e22b-445c-b0c3-9b11b835e7ce|7896308078239|Salgadinho Pipoteca Cebola Pacote 110g
4e57527c-b1ba-408a-b339-c5f0c3e9506e|7896452100589|Vinho Tinto Macaw Demi-Sec Tannat 750ml
4e575a04-4956-41af-85ad-ca62960ab1ff|7896547500621|Bebida Corote Combo Whisky 1l
4e58d8d1-430b-474d-8f41-7a902e8f63c3|7892840820619|Salgadinho Torcida Sabor Vinagrete 100g
4e60e51d-0649-415b-ac3a-18f4a04a7c70|7898968764170|Bebida Nude À Base de Aveia Orgânica com Frutas Vermelhas Zooreta 200ml
4e7e6de6-106a-4224-9841-23e4a19a9ba2|7896000595775|Chá Verde Natural Tea Limão 335ml
4e8ed653-df5c-4fd6-ac13-8d3ffee1136f|7892840816193|Salgadinho Sabor Presunto Fandangos 230g
4e907082-0a3a-4d94-a2d8-7ae36c933746|7896000595577|Chá Branco Sabor Lichia Natural Tea 1l
4e960e0b-eefb-482c-8974-6a5265cd79bf|7891149108428|Cerveja American Lager Premium Puro Malte Skol Lata 473ml
4e98d182-388d-4df6-b205-89e9c7b9d518|7891075042247|Picolé Kibon Frutilly Morango 40g
4ea87d28-73c9-4d1e-b22f-4647e0a21dec|7897240900077|Refrigerante de Caju São Geraldo 350ml
4eb62d95-06f0-4f0f-a3d0-d10aff3bc2da|7892840225711|Batata Frita Frango Grelhado Sensações Elma Chips 45g
4ebb734e-5441-4858-bf8e-4fc23f861f45|7897184000093|Refrigerante Mineiro Baby Garrafa 250ml
4ec3df3a-c041-4bcb-b221-88615105655c|7897819893069|Vinho Tinto Frisante Lambrusco Villa Fabrizia Rosso Amabile Garrafa 750ml
4ec64c20-d851-41d3-b2f6-330f37d160e8|7898918088011|Pururuca Dperone 160g
4ec713be-2d32-41cf-a875-6f01d5e7229e|7896756805616|Vinho Somm Rosé Cabernet Sauvignon e Grenache 269ml
4eca0751-bd54-41ea-a731-1fd7684bf1af|7622201676049|Ovo de Páscoa Lacta Tripla Camada Avelã 320g
4ecc8a40-33b7-4917-a12c-3c79b3b840e0|SM00201063901|Coca-Cola Zero 1l Retornável Troca de Vasilhame Obrigatória
4ecf5c64-6694-4133-9539-4e156b7c452b|7892840818043|Salgadinho de Trigo Bacon Elma Chips Pingo Douro 120g
4ee35223-4d7c-43c7-b37b-22b97712f552|7892840816803|Salgadinho Cheetos Onda Requeijão Elma Chips 37g
4eebbaac-5c26-42f9-929a-da03978befd2|7898915949209|Cerveja Puro Malte Pilsen Império 350ml
4eecc35f-8d2e-4ed6-8086-6908f46a930d|7898377662029|Energético Tnt Energy Açaí com Guaraná Zero Açúcares 473ml
4eeee610-7b47-4e66-8704-122a8329189c|7898605255290|Drink Pronto Ice Pitaia Mikes 275ml
4ef3d0e8-2fcb-4eca-826c-ee7e45b3f129|7898005510869|Sorvete Levíssimo Sabor Sterninho Trufado Ster Bom
4efe66ae-4109-45c3-8151-058da7b72a3f|7897395020101|Cerveja Pilsen Itaipava 350ml
4f047db9-0664-462e-ae8d-2fd9f335d9b4|7893590587319|Cajuína Teresina 480ml
4f28edcd-a8dd-448c-940f-81e9b62ce18b|7899101127951|Whisky Escocês Passport Scotch 670ml
4f3a00d7-477f-4e30-83f3-5d0b2b815e79|7804314945513|Vinho Branco Chardonnay Reserva Viu Manent 375ml
4f430dca-d2d1-4270-918e-296e8f688d35|7898654710450|Água Mineral Sem Gás Santa Claudia 500ml
4f546696-f719-4dbc-a028-cc49ceca9ca5|7896089500202|Agua Mineral Lindoya Sense Sem Gas 510ml
4f559235-ec7c-423d-b6e2-6ed1509111ae|7892840822026|Salgadinho À Base de Batata Sour Cream e Cebola Ruffles Tira Onda Elma Chips Tubo 100g
4f6a7f82-628e-43da-9230-3e376657ba57|7898005510852|Picolé Ster Bom Sabor Morango
4f7facdc-47a1-44b3-8def-58c8fd63dd79|7894900502046|Isotônico Sabor Tangerina Powerade 500ml
4f80e452-4e22-44a3-bbe5-ede5517c9b63|7898938890090|Energético Ultra Peachy Keen Monster 473ml
4f8b5de2-b450-4e15-884b-26fc7214221c|7898929071026|Água de Coco Natucoco 280ml
4fa96cae-deb0-4345-a7e9-161ee348c7d3|7898931743065|Água Mineral Natural com Gás Preciosa 500ml
4fab5749-0392-4d4d-a4fe-0586f80756ef|5010106110249|Whisky Ballantine's 12 Anos Blended Escocês - 1 Litro
4fb11bc7-b01f-402c-945c-28fe43f648a8|7898651400613|Chá Verde Sabor Limão Siciliano com Hortelã Zero Açúcares Yaí 290ml
4fd86dba-3d96-4769-a5d1-75fe23bcc476|7898377661145|Cerveja Apa Puro Malte 82 Black Princess Garrafa 600ml
5006f228-e678-4b47-a305-4f90cd4262e1|7896256066098|Chips de Arroz com Queijo Sem Glúten Natural Life 70g
5007226b-d68e-42b3-a512-837993e4de46|7892840823580|Salgadinho Tostitos Pimenta Mexicana 110g
501bf71a-954e-4858-a235-a449e3b80181|7891141004469|Vinho Sangue De Boi Tinto Suave 750ml
5023ea2d-12a9-4c06-ad21-e04fb8e5bb0e|7898923217420|Bebida Mate Com Limão Guaravita 1,5l Pet
502c87e9-da74-42a2-b874-9afff417b7d8|7896005403730|Energético Extra Power Zero Açúcares 473ml
50646e78-0cfd-460f-817c-c3398e9f947e|7791843012857|Vinho Tinto Argentino Estate Cabernet Sauvignon Zapa 750ml
50666927-26a7-4fd3-b1b2-4ab6095babb8|7790717151081|Vinho Argentino Tinto Seco Bonarda Mendoza Dante Robino 750ml
5066cab2-8151-4c38-8639-c109ea0c26ef|5411681406039|Cerveja Duvel Tripel Hop Cashmere Gf 330ml
506a13aa-8084-4cc5-a319-45eda7be2032|7891991011518|Budweiser 990ml com Vasilhame Incluso
506f84e5-10a1-49a4-a52a-7ebfb018f1ab|7894900337006|Vodka Absolut Sprite 269ml
507bb576-760e-4cb5-abaa-d5d811895ffd|7898929068774|Energético Kina Power Pet 2l
507c77f4-e8cb-418a-b39c-d4346b488b24|7804350596229|Vinho Chileno Branco Reservado Sauvignon Blanc Santa Carolina 750ml
508774e2-d39e-4a29-91f2-b28479c6378c|7896657764302|Cerveja 350ml Premium Ecobier
508e3332-f2fb-481c-b4b1-7dcf5dec051e|7892840820244|Batata Lisa Sabor Peito Peru Sensações Lays 40g
50978ac0-fde4-49ab-b127-2a6bf0682dcf|7896045507368|Cerveja Pilsen Zero Álcool Sol Garrafa 330ml
50a8d37d-8fd0-4179-91cd-0413e0952800|7896336807423|Catuaba Selvagem com Açaí 1l
50ae9af9-de6f-49ff-afae-1771540f954d|7891991014809|Cerveja Puro Malte Serramalte 350ml
50b4c4af-1d21-422c-8cdf-303d5c5e0f16|7898906925519|Cachaça Matuta Maçã Verde 300ml
50bba68c-df21-4f24-9b49-49f7a2edb8fe|7895000520220|Vinho Chileno Rose Club Somelier
50bde0f7-5c7a-455e-bee7-60cbfb7d8312|7898005513860|Sorvete Sterbom Copo Mais 400ml
50bf71af-cdb2-4632-a5c0-07c2d3771496|7891991011211|Cerveja Budweiser Lata 269ml
50ca5153-23f2-411b-9948-f7b5d7ab00b2|7898932686439|Espumante Ponto Nero Live Zero 750ml
50dc1cad-67ae-4fe0-b52b-1f5f7368fe8d|7898005514126|Açaí Mix com Esterninho Ster Bom 1l
50e58ccc-8d7a-4b2f-bc76-ce8aa1c6b018|7898217480011|Água Mineral sem Gás Cristal Garrafa 500ml
50ef2e7e-1dff-424f-a3ef-c7cc4e0c3b9d|7896002111126|Bebida Ice Limão 51 269ml
50f4eb7d-8996-4b61-9ad2-d4f749fafb5c|7898659620419|Cerv Albanos Session IPA 600ml
50fcfd71-6cee-4ffe-aa17-3e465842b63b|7804320303178|Vinho Chileno Tinto Seco Reserva Casillero Del Diablo Cabernet Sauvignon Valle Central Garrafa 750ml
5101f28f-28c5-4a33-9491-897d762746a9|7896423406108|Chocolate Mms Amendoim 80g
5105bef2-5c6b-459d-b57f-b3a9848f1b5b|7896496972326|Salgadinho Orgânico Infantil Zooreta Pizza Mãe Terra 45g
51171616-fd6e-497c-bceb-b5b52943b2d1|7896023012471|Vodka Tradicional Vorus 1l
5160b0f8-048a-4d78-94ba-9d53d61ed2a6|5000281065762|Whisky Singleton 12 A Gf 50Ml
51612d62-3f7b-4ce1-8ef8-ebf1f162e341|7892840816292|Pipoca Pronta Doce Caramelizada Cheetos Elma Chips 140g
5161fc7f-89fb-4635-b90f-5dc85c2de9e0|7896336001261|Salgadinho de Milho Troféu Sabor Bacon 40g
5165994d-c36c-47e0-8737-53131cea6636|7892840812690|H2oh Limão 1,5l
516bba9b-9140-41b4-8247-9cdc9682405f|7898906925472|Cachaça Matuta Canela 300ml
516e7c09-6266-4c41-8aca-16875a4bf6b2|674545000858|Tequila Reposado Don Julio 750ml
517b7df2-faf8-471d-9516-2425cf1991d0|7891091061291|Salgadinho Tubo Cheddar Pippos Embalagem 75g
5188300f-ce69-4289-a2ee-d0aa7d98c510|7898954424057|Água Mineral com Gás Armazém 510ml
518a28c2-1b90-4cb0-b424-540411b87262|7898965323486|Cerveja Pilsen Puro Malte Capunga 600ml
51a8845f-610e-4a52-b1e8-659db8381f36|5060407232003|Vinho a Lenda Portuguesa Verde Doc Branco 750ml
51a88728-2eed-4201-9c66-49fb05d45152|7790314063114|Vinho Tinto Argentino Red Blend Las Colinas Fecovita Garrafa 750ml
51b072cf-d0ff-49c1-b63c-65583d51487e|7898223370023|Água Mineral Sem Gás Nossa Água 1,5l
51d153d2-75db-4d1b-84e5-d50de5f7c9af|7898654780637|Chopp Puro Malte Nosso Chope 1,5l
51f3437c-44e7-40d4-9111-40d33c38c950|7892840820381|Batata Palha Tradicional Elma Chips Sachê 100g
51f929c1-7c89-4277-9dd4-d6845ae6f921|7892840821098|Batata Frita Ondulada Ruffles Sabor Cheeseburgues Elma Chips 35g
51fc0d65-e602-46f1-8133-a747ab981c57|5056025440449|Cerveja Brewdog Punk IPA 500ml
51ff5026-e144-4026-940a-d3e15c66dbdf|7898622961181|Cerveja Wals Session Haze Garrafa 600ml
521c9927-36e0-476b-bc96-5694614a8daa|78938816|Bala Halls Extra Forte 27,5g
521efe32-8715-4f33-bf52-2dd9c5f2821b|7896266100362|Vinho Tinto Tradição Suave Góes 1l
5235d85b-28db-40c9-809a-45dfff61dfd3|7898966809293|Kit Gin Terra Refil Yvy
525b3a11-bc22-4e1e-9f1d-0997c64c4539|7798104762025|Vinho Arg Colome Estate Torrontes Bco 750ml
5273e250-e601-4e6d-a911-a0e700b9b1f7|5000291024087|Gin Tanqueray Ten Garrafa 50ml
5279df9f-b722-4356-9455-6ebb516b0c43|7894900151510|Refrigerante Fanta Laranja Zero Açúcar 2l Garrafa Descartável
52972f15-6afe-4c64-bf02-34a54d64dfde|7892840825157|Batata Frita Lisa Sabor Sour Cream Lays Pacote 62g
52a509f3-9296-49bf-91c5-08a145a41289|7896547501260|Coquetel Corote Maracujá 500ml
52c11d26-e7b8-4424-ba91-1ccb4de38146|7890000105477|Original 300ml com Vasilhame Incluso
52c5ff18-d184-4a2a-9b6e-d9bfb6aa30d3|7896008920517|Baralho Copag 157 Embalagem 1 Un 54 Cartas
52e7d30f-b19b-475e-be8c-f1065a06db4c|7898968881006|Picolé de Açaí Capelinha 60g
52f53f45-e03c-49d6-bb56-17bb2cfb6769|4025700001030|Milka Noisette 100g
52fb6bff-7cfe-4086-8b88-936e2c64336a|7896436103124|Refrigerante Guaraná e Berga sem Açúcar Fruki 350ml
52ffd8ce-46fd-43c5-870f-972fa3384731|7894900131154|Coca-Cola Light 310 Ml
530287db-40b2-4894-a92e-464e670e37a2|7790314074974|Vinho Rosé Argentino Centenário Toro 750ml
531016c4-dd1b-43a8-bbbb-a786d5ae6d3e|7798123975758|Chac Chac Reserva Pinot Noir 750ml
5314e21e-2b82-45ee-b167-9ea3c979b887|7896855903039|Vinho Branco Pergola Seco Garrafa 750ml
531a347d-f662-4b72-b2d7-c28a233f2ca4|7896537500259|Água Mineral Pedra Azul com Gás 510ml
5320c496-4b5e-48c8-a5bc-1c9a921b4bd3|7896005302064|Néctar Tial Laranja Caixa 1l
53231712-93ce-44e8-82b8-ea5d97b5112f|7896034302097|Espumante Garibaldi Vero Brut Rosé 750ml
5326bf77-7575-40d0-95f5-7158f50e4dfd|7804300123871|Vinho Santa Helena Reservado Cabernet Merlot 750ml
53291fde-37b0-45ef-a790-8f65b988cf78|7892840822293|Salgadinho de Milho Mix de Queijos Elma Chips Cheetos 36g
5336009b-77f0-4ed6-8482-431b88d415e6|7891962053196|Torrada Integral Bauducco 142g
5336d08c-7d00-4a30-896a-552c06da66a3|7896050200889|Cachaça Velho Barreiro Golden Bottle Garrafa 700ml
53457e6f-2c91-4971-b670-3ad49493f3f1|7898694491456|Baer-Matcha 350ml - Matcha com Gás e Cafeína Natural
53463502-02de-4cde-9f8c-aead252a1081|7892840818296|Salgadinho Elma Chips 98 G Lanchinho Sort
536c825d-42c3-4db2-909a-5d494405664f|7777748068274|Salgadinho Feito de Trigo Baconzitos 103g
53702ef5-944c-42d1-8177-e5d531d9eed1|7891000051436|Biscoito Nestlé Passatempo Leite Regular 150g
538cc41f-ce73-4a65-997e-f65d01a8d210|7896828000017|Água De Coco Kero Coco Caixa 200ml
5393a955-7230-4c52-a799-de4650af1669|5060459270664|Whisky Double Black Johnnie Walker 1l
53a6e522-d30e-4068-80e9-714ed38aea02|7898951400504|Easy Drinks Mix Sabor de Frutas Vermelhas Gt Beats 50ml
53aa9b87-1b9c-4d0f-8999-560fc9b82b5f|7804330311101|Vinho Tinto Chileno 120 Santa Rita Cabernet Sauvignon Garrafa 750ml
53b0567d-1d10-4193-9dd7-06d27c126ca8|7804314945315|Vinho Tinto Chileno Viu Manent Reserva Carmenere 750ml
53b925f7-e1ec-469e-acc6-1c76df763e2b|7622210755575|Biscoito Oreo Golden Baunilha 90g
53d1d7f8-bec6-495f-bd8f-0a70c3b72043|7891095911479|Pipoca Micro-Ondas Manteiga Yoki 105g
53d26421-5065-4e17-b0eb-47617e1ab072|7898994192411|Preparo de Frutas Maracujá Easy Drinks 100g
53e7593b-3ab1-4d41-abc3-2b5e6c630125|1000000141849|Batata Original Ruffles 115g
53fd7451-7aeb-479e-a758-1c12d78e4e89|2800002924827|Cachaça Pitú 965ml
540044eb-c685-42d4-961f-a3244f9c9aa1|5602807700036|Vinho Tinto Português Monte da Castinha 750ml
5401a8b7-8f5a-48bc-b40e-6381bd094763|7891150077263|Sorvete Kibon Chocolate Cremosissimo 1,5l
54251c53-77f5-448c-a882-bce46e522d7b|7894900337501|Drink Pronto Absolut Sprite Frutas Vermelhas Lt 269ml
54274bd8-a769-4600-9535-2c8914c806a6|7898970731221|Gelo Para Drink Sabor Laranja Coco Leve 190g
544906d0-5487-4bb7-9df2-9358d931515f|7798130463187|Vinho Rosé Argento 750ml
545009af-330c-46ce-a62e-6d9812fcd00e|7898635643524|Sal de Parrilla com Chimichurri Churrasco Spices 300g
54582e74-88c0-47bd-8d5a-a6d0939d1a8f|7891098042316|Chá Branco Sabor Lichia Zero Leão 450ml
5460dfc3-612d-4ed4-9c40-f9300ca9ba49|631911109072|Drink Aura Vanfall 355ml
54747d6c-66e7-4bba-9e13-c590bd648c05|7898080664396|Energético de Coco e Açaí Baly 473ml
5483b93a-1b3b-43b9-b53b-f4457ac3acf4|7898994823292|Gin Tônica Pink Lemonade Easy Booze 210ml
549bae31-edfe-486f-ac4b-4404fead4e8f|7896478800081|Refrigerante Guaraná Mate Couro Zero Garrafa 1 Litro
549de520-d70d-493a-b947-c8b356e34da1|5000196001107|Whisky 12 Anos Deluxe Buchanan's 750ml
54a01c8d-1e92-42d2-9499-63bd2468c947|78938854|Bala Halls Melancia 28g
54a08015-4cb3-43b4-adc3-71c9f416b517|8412598000478|Cerveja Zero Álcool Estrella Galicia 330ml
54a8064e-fe1b-43ec-bcca-c831b7ca16ba|5000291023998|Gin Rangpur Tanqueray 50ml
54bbfe47-5117-4b06-9611-21a3ee9cb1b1|606529295424|Kombucha de Maracujá Chá Vivo 375ml
54beebfd-41f4-4153-9e96-0c339bcdbb9c|7891091061871|Salgadinho Pippos Cachorro Quente Embalagem 30g
54d569a2-1bfb-4f51-a364-e80862e0f612|7896002311786|Salgadinho De Milho Picante Xplosion Takis 90g
54e08719-5527-43df-8568-cd1c27017a73|7896417205151|Macarrão Instantâneo Vilma Galinha Caipira 85g
54f41a77-c347-47dd-873d-bab2c0930678|7898770420011|Energetico Monster Ultra Strawberry Dreams 473ml Zero
550209de-4ca8-48cd-bc43-c1d36d273b16|7896855901417|Vinho Pérgola Tinto Suave 1l.
5507d736-14f5-46e3-862e-eef9e5bd6025|7898956109211|Suco Integral Suq Laranja 900ml
5517860b-4a88-4f02-990e-b4d1fe3ad771|7899970402968|Chocolate Ao Leite com Amendoim Hersheys 75g
551947e1-65de-4bd1-b1b7-483681f65f24|7804670772143|Chile Vinho Tinto Foye Reserva Pinot Noir 750 Ml
553e0edb-543e-480d-905d-f7e1ffe452b2|7897507404829|Whisky Malte Dark Berry Jack James 900ml
5543188c-06d1-4445-8705-9adb5ca2c517|7891149102808|Refrigerante de Uva Sukita Pet 2l
55546477-1aad-4608-936d-9ed560fa0fed|3052911188879|Xarope Monin Morango Silvestre 250ml
555d88b2-d1ab-4491-bed6-5150e28c9197|7896092505034|Batida Baianinha Amendoim 500ml
5570bf33-3c98-4487-8687-58b08a76029b|2800001580536|Isotônico Gatorade Frutas Cítricas Garrafa 500ml
55887612-981f-48bd-935e-700f30e03fc2|7891098040602|Chá Matte Leão Pêssego 1,5l
55b86bae-026f-4b5a-8685-893e1a4f8133|7622210194046|Chocolate Milka Oreo Barra 100g
55dac918-bf47-4dd2-a95d-db45ca0858fe|7891099643284|Refresco em Pó Clight Abacaxi com Hortelã Sachê 8g
55e31e3e-c47c-405f-a452-29fb4567bf53|7896000596383|Chá de Hibisco com Romã e Gojiberry Natural Tea 1l
56127509-8743-4d79-89da-bae1bdcc0d6a|7896072903218|Whisky Chanceler Garrafa 1l
561f74be-fe80-4333-b70b-fd1b00ccb076|7894900184372|Drink Pronto Schweppes Mixed Spritz Lata 269ml
562c15f0-939f-491d-8e27-aafdecd8b3c1|3000051108745|Heineken 330ml
562daea7-8c63-4ba6-9af7-83c9874e9f07|7896273100690|Vodka Balalaika Fruits Frutas Roxas Garrafa 1l
563ee814-2695-4a9d-ace0-7eec78a2eede|7891091061581|Salgadinho Pippos Churrasco 60g
56410170-86ca-48d2-bea6-2b4eebc3f9a8|7896087700802|Refrigerante Ferraspari Turbaina Garrafa 2l
56459d6a-4059-4790-a6eb-1393bc090c3a|7898255980108|Cachaça São Francisco Garrafa 970ml
564ca81c-5b8b-4a41-957f-5fadfa6f57c1|7622300861155|Refresco em Pó Tang Abacaxi Sachê 25g
5652ffd3-7d02-4aa9-8218-df5a3bfbd3bf|7804320301174|Vinho Branco Chileno Casillero Del Diablo Sauvignon Concha Y Toro 750ml
56676e9d-046d-4c92-82d9-3cc0a65cf847|7896741705518|Chopp de Vinho Stempel 355ml
567a0b3b-e4a8-4113-847a-e007f19d3b52|5053990164158|Batata Sabor Barbecue Texas Sauce Pringles 175g
567e228d-62d1-4fb6-8792-68984d28bc7f|7894900068795|Heineken 5 Litros
567f32f1-5a29-44c5-b1c5-5cfee42bad23|7891000417331|Bebida Lactea Nescafe Uht Pro-Energy Sabor Cappuccino Classico 270ml
568196df-232b-44c5-b8ad-81b83dd0e64c|3700380561548|Vinho Tinto Francês Beausejour Bordeaux Garrafa 750ml
569fe79f-5ee1-4a00-a008-7b196e4934ac|7896629642331|Bebida Láctea Whey Sabor Morango Canto de Minas 250ml
56b12ebf-05d3-424f-bc3f-8b27cd9c410b|7896005801529|Café 3 Corações 500g Extra Forte
56dae48e-9d67-4941-bd1d-739658c319f4|7897395099695|Cerveja Puro Malte Petra 473ml
56f3c99c-7168-4e40-8f83-4f65f08ad800|7898925201038|Água Mineral Sem Gás Teresópolis 5l
56f4f6d3-d3a9-4f6d-bcad-15109457f949|7898263241345|Suco Macrovita Integral Laranja 1,5lt
56faa6af-07fa-4c68-9c95-b3cf3adfbdb8|99958853|Bebida Mista Fruit Mix 51 Ice 275ml
57012a70-cc67-467a-a88e-15a7e34a368f|5601252102433|Azeite de Oliva Extra Virgem Clássico Português Gallo 250ml
5701a559-abf0-4d21-84bd-dd28b7013ab2|7891991009737|Cerveja Antarctica Pilsen 1l Com Vasilhame Incluso
57125696-59ed-45c4-9b47-7d89759a691d|7804414015536|Vinho Branco Chileno Riesling Alto Los Romeros 750ml
571aeb85-db99-4835-8762-9c56a4650df5|7892840823603|Refrigerante Cola Zero Açúcar Pepsi Black Garrafa 600ml
572e8c0e-abe9-48da-8694-c0460b81a8ab|7896341101284|Salgadinho Torcida Big Bacon Pacote 500g
5739c294-96c7-4a81-a2d7-9ae57fa59914|7898422679231|Gin Eternity Strawberry 950ml
5745b1bd-f8e0-46b3-84c0-1f9999c34d76|7898965716141|Suco Villapiva Tangerina Capim Cidreira 300ml
574fdfa8-5cc5-4329-8884-cae8c5abaf02|7898669340062|Cerveja Belgian Witbier Backbone 600ml
5757e933-9dc3-449b-8d07-e270a316074a|78938830|Bala Halls Menta 28g
57602659-d4f4-411d-a1aa-da3ad5cf1ab3|7898738660244|Cerveja Long Neck Império Ultra 210ml
5769e9f5-494b-4f4c-a56d-0c2a63d7db8e|5601096013902|Vinho Rosé Sweet Casal Garcia 750ml
576cda72-ea5f-4f82-8b00-1b4c352686cd|7898994823230|Gin Ginger Easy Booze 200ml
5774d024-9a5c-4249-a2be-c3a333e14304|7897115105361|Amendoim Torrado sem Pele Amendupã 30g Caixa com 40un
5790b0c9-c1a7-411c-b629-d9607979cad8|7898913111448|Alfajor de Limão Siciliano Sonho Do Cacau 50g
5796faac-e506-4e49-98ed-ab6ab24f5283|7892840819903|Amendoim Sem Pele Elma Chips 400g
579b41e7-72d4-4174-9776-177e8e73efb6|7622202326820|Bombom Lacta Bis Sortido Pct 119,7g
57a89712-85d9-441f-a87f-91cbb826f887|744607003391|Tequila El Jimador Reposado 750ml
57c788ea-830c-4a24-a8ef-9f1d50900f0f|7898946900682|Molho Chimichurri Br Spices 180g
57d07860-acf8-47c8-a6e3-960a09f7afa6|7897123880182|Água Mineral Sem Gás Serras da Cunha 350ml
57e202af-c7f9-41b3-a1ab-463926e76790|7894904002450|Hambúrguer Texas Burger Seara 672g
57ee8f50-089c-4f5a-b696-ebaa8586f2a8|7896188403053|Refrigerante Framboesa Cini 2l
57f3ba89-0a89-4173-a6e0-b9bfbd9099d1|7899914200773|Energético Vibe Sabor Manga Zero Açúcar 473ml
57f972a9-ba03-47c8-8189-a4ddd6c84d03|7896336809997|Chopp de Vinho Pink Moon 2l
58061d1c-1100-404d-8844-7ebfcf97ffa7|7896050201282|Gin Red Mint Tonic Easy Booze 275ml
580782da-32d7-44e7-a182-bca5f9b4c40f|7891990000223|Dubar Zora Genebra Garrafa 960ml
580873c3-920e-4af9-a513-d4e730b46f59|7891079000229|Macarrão Instantâneo Lámen Galinha Caipira Nissin Miojo Pacote 85g
5810a1e0-0fea-4ce9-9cea-55046718f697|7804641500027|Vinho Chileno Chilano Merlot Tinto Seco 750ml
582050f5-1223-4be5-9367-4a07b95036e6|7896371000571|Cerveja Therezópolis Gold Sem Glúten Long Neck 355ml Com 6 Unidades
5820f5f4-1b42-4871-9586-ca94218ebab4|7892505150617|Salgadinho De Queijo Nacho Doritos 300g
583a205c-f0ce-4b32-b3d5-1b7ddb3cadee|7891079000250|Miojo Nissin Lámen Bacon 85g
583a6649-ef76-46b8-ba34-1ce43ee29a09|7898012860186|Vodka Slova Garrafa 470ml
583f38cc-f602-4511-ab79-140e0a497a06|7898967880031|Água Mineral Mar Doce 1,5l
58430d50-9663-4fed-82ed-1cba139a91e2|SM00201159575|Coca-Cola Zero 2l Retornável Troca de Vasilhame Obrigatória
584b72ce-82bc-49c0-9156-576626349e5e|7896008935139|Baralho Copag Dunga Embalagem 1 Un 54 Cartas
58531247-acf4-431c-b1ef-3df808b06788|7804426004627|Vinho Tinto Chileno 1969 Cabernet Sauvignon 750ml
585a152a-ec2f-4390-9204-66f5b05757e2|7895800144428|Goma de Mascar Trident Menta Embalagem 8,5g
586bd868-1fe5-4ea9-97c8-64e10b92704e|7891091020014|Castanha de Cajú São Braz 50g
5874dded-921d-4589-97ac-9c35ce54358c|7897240900954|Refrigerante Sabor Caju Zero Açúcar São Geraldo 1l Pet
587afcf0-4ccc-4295-88c3-c4e9ca697fc6|8019873925015|Vinho Tinto Riporta Puglia Zinfandel Igt 750ml
587fd35c-d10e-408a-bd35-7a2961a45fc9|7808725400258|Vinho Branco Chileno Vetisquero Reserva Sauvignon Blanc Garrafa 750ml
58867568-4dc9-4128-8084-652d44e5a424|7894900660333|Suco Néctar Del Valle Uva 290ml
589ac09b-f59d-4767-8de4-22d5b1eb5e9e|7891097108082|Bebida Láctea Sabor Morango Com 23g De Proteínas Zero Adição De Açúcar Zero Lactose Parmalat 250ml
58aac226-f161-41c1-a4c2-52d044d8fc44|7891025124252|Yopro Energy Boost Uht Cappuccino 15g de Proteínas 250ml
58c0e5c8-d06a-4485-904a-fa2929439430|7898770420042|Energético The Doctor Monster
58c3972a-2ae3-4a2b-be19-b6b77adebf5e|7896042026152|Copo Plasútil Retratil Unidade 200ml
58c56c5b-3eeb-46f2-bf84-493427be40a2|7891091061857|Salgadinho Pippos Queijo Embalagem 30g
58cdf2f3-d955-4b2d-bfd9-2c4051226a49|7898915949407|Cerveja Lager Império 269ml
58e36be3-144c-4890-9749-70b0dfbbf477|7891095002153|Amendoim Salgado Temperado Descascado Yoki 150g
58e59e70-5530-47b2-880e-c13f24293416|7896072911824|Espumante Branco Sem Álcool Chuva de Prata 660ml
58ec07eb-cad4-4da9-8d30-0be2cd1303f4|7898080664563|Energético Baly Maçã Verde 2l
58ec3e3c-93c8-487c-ad46-ea692a25b52e|7898692300866|Bebida Isotônico Endurance Tangerina Jungle 500ml
58ece978-4e7a-46c7-afaf-6a35bb1442d6|7894900184006|Drink Pronto Schweppes Mixed Gin Tônica Vidro 250ml
58f7e4ae-ab82-407b-be6e-288998e86b66|7804320502632|Vinho Branco Reserva Chardonnay Casillero Del Diablo 750ml
58fed4b9-44fa-424c-a6f4-d3fb796baf42|7891091063332|Batata Palha Scrusch Temperada Embalagem 80g
590ccf1f-ad95-438e-ad0f-22206aa8a81e|7891098040985|Chá Ice Tea Leão Limão 1l
5910f616-66c7-4712-8141-c3a64707f6eb|7897801700276|Refrigerante Grapette 1l
59248272-79d4-46ea-9a69-78bf06e9a621|7622202283390|Ovo de Páscoa Lacta Oreo 239g
59290238-574b-433e-9e6a-7af43f22a9c4|9002490280604|Red Bull Tropical Br Lata 473ml
59324b6c-1dd0-4a33-b357-02981a377d6f|7896306623448|Chocolate Duo Trento 32g
594141ab-3966-479c-8e4d-baf77b252b6e|7896005312124|Chá Verde Sabor Laranja Moro E Gengibre Desinchá 1l Sem Açúcar
5949df90-53dd-4812-86b4-e734e7caa0a7|7898192032595|Suco Pronto Su Fresh Fit Manga 1 Litro
594ce383-ea96-499f-855f-24f1fb804eb4|789284082031|Salgadinho Sabor Pimenta Mexicana Torcida 38g
595443e8-47ae-466c-8024-d67ac6911d2b|7896072900408|Vodka Roskoff Garrafa 965ml
5955fe18-8568-40a5-acaa-5661f76c94ea|7899465200390|Energético Energy Drink Vulcano 473ml
595a13e2-f30d-45bc-8388-45d1cec7330f|7891095910946|Amendoim Crocante Salgado Yoki Pacote 150g
5994edfd-41d2-492c-83d0-395e61afcba3|7896423497984|Chocolate Snickers Pé De Moleque 42g
59a82e12-b87a-44a1-a0e0-ee7f23763d42|41333001005|Pilhas Duracell Alcalina Aa 2un
59b42e2c-34d7-476e-84d9-2f3b63659217|7801222925378|Vinho Tinto Carmenere Pichilemu 750ml
59bb7a2a-bcc8-403c-ac94-ba033b4a4813|7898960096620|Kombucha Puro Verde Maracujá 350ml
59c73804-8535-4088-beac-3a360a41191b|7898080665416|Energético Sem Açúcar Sabor Morango E Pêssego Baly 473ml
59d99dc9-bddb-40b9-b199-ee007ce39069|7891150054943|Picolé Muita Fruta Sabor Morango Fruttare 81g
59f982d4-79d2-4653-9f84-50c5509dabdb|7804320256900|Vinho Chileno Branco Seco Reserva Casillero Del Diablo Chardonnay Garrafa 750ml
5a0fe182-beb4-4667-b84b-7a98e134480f|7893000043220|Lanche Cong. Hot Pocket X-Bacon Sadia 145g
5a179250-0eaa-4ecf-acbf-d25fd3de0c61|5000196006232|Whisky Orange Black White 700ml
5a4706eb-fd3a-4f79-bdc7-50dc6b1fdbca|7892840824068|Salgadinho de Milho Sabor Mix de Queijos Elma Chips 41g
5a50ad17-f171-4ef1-a173-da94c8513cb7|7908692700648|Espuma Para Bebida Drink Pronto 240ml
5a544c62-fca7-446b-99eb-079232244b69|7898215158066|Bebida Proteica Zero Lactose Cacau Emana 250ml
5a574d6c-b590-4a62-93fe-b90b72ba5b4f|7898266440004|Refrigerante Dydyo Cola Garrafa 2l
5a5af311-0fc6-4a2d-b706-588d47b4d12f|7898080663771|Gin Intencion 900ml-Tradicional
5a5d6a95-b069-4c88-9fb3-586713a60ddc|7790607000420|Vinho Casa Tango Branco 750ml
5a634dde-3efc-4638-81fe-c29f4b7e73ab|7898694892031|Mansão Maromba Whisky + Combo 1l
5a674eec-341e-4a52-b4b0-40f91bc508b5|7898377662081|Energético Sabor Tangerina Zero Açúcar Tnt 473ml
5a6c2ab1-9848-4029-8e99-448aec7bfa3a|609963064762|Cerveja Extra Clara Arretada Apa Vierbrauer 350ml
5a72a8c1-3939-46cb-9e46-0936fb47539f|7898005514461|Picole Sterblito Ster Bom 70g
5a7361e3-4044-4d5c-9d89-83cea0fa1189|7896004401843|Água de Coco Mais Coco 1l
5a7d1349-ff81-4cae-a554-5575094c0257|7804330351206|Vinho Branco Chileno 120 Santa Rita Chardonnay Garrafa 750ml
5a853755-1f2c-484f-af79-577a2215d043|7898996013714|Cachaça Prata 1922 700ml
5a92ba93-3a53-4b95-a8cc-40e42dafd659|7804350008029|Vinho Chileno Branco Reservado Suave Santa Carolina 750ml
5aa4a538-57f4-414c-884e-97a5e9e8b632|7897877000393|Cachaça Salinas Balsam Garrafa 1 Litro
5aa77e68-0807-4c37-b0ab-8b89e65a0982|7897240900961|Refrigerante Sabor Caju Zero Açúcar São Geraldo 2l Pet
5ab05c52-bd19-4506-aa8c-5220e64e576a|7896435310509|Água Mineral Sem Gás Ingá 5l
5abf1705-cfe3-483d-86e8-4b375daed5fd|3263810141005|Vinho Tinto Francês Le Petit Cochonnet Pinot Noir Garrafa 750ml
5ad353a4-87d0-458f-8559-0101c3dbe5af|7792798007165|Cerveja Patagonia Bohemian Pilsener Garrafa 740ml
5afc90e7-f4ad-40bb-9bfe-178659ba39ce|7896273100034|Aguardente Villa Velha Carvalho Garrafa 965ml
5b007d1c-c7c4-4f62-b04e-b6f7ed220ee1|7891008121827|Chocolate Talento Garoto Amendoas e Passas 85g
5b064af6-f060-4a6f-8325-6c2dbceac366|7892840816827|Salgadinho Elma Chips Cheetos Onda Requeijão 42g
5b138a5c-55e5-468c-823c-5086414164e0|7891098041074|Chá Ice Tea Limão Zero Açúcar Leão 450ml
5b1a14be-f891-45e8-83dc-5b4d4e9ab78a|7622210570109|Stick Wafer Ouro Branco Lacta 25g
5b5e2418-ed46-4fd5-a376-940d6d612d1b|7808765745098|Vinho Tinto Camino de Chile Pinot Noir 750ml
5b740965-ceb6-4d9a-bdc1-a91b4518cec6|5011013100194|Licor Creme Original Baileys Garrafa 375ml
5b83002d-c671-4880-88c1-87566732b44f|3052911199325|Xarope de Gengibre Monin 250ml
5b8c8a32-685c-4675-b21d-370da90be531|7898701304236|Bebida Láctea Com Whey Protein Sabor Chocolate Casa de Mãe 250ml
5b8d6470-9f25-4072-88d8-f0fc2c198dec|7898941028978|Gin Vanfall 750ml
5b96bda9-5f58-439d-85d1-5ce527d0a09a|7896065890402|Água Minalba com Gás 310ml
5b98d60d-b635-4157-9e1d-9a1c95bf6ae0|7892840822279|Salgadinho de Milho Bola Queijo Suíço Cheetos Elma Chips 33g
5ba90a94-53fa-4f8f-a628-46bc1147ab33|7892840818401|Salgadinho de Trigo Calabresa Torcida Jr. 45g
5ba97684-2ca7-4ed8-aa9a-2486e5becb7a|7897090110114|Gin London Dry Cat Garrafa 750ml
5badc091-e74d-4be9-bede-8ec2bb4d81c1|7898605252985|Drink Pronto Ice Limão Mikes 269ml
5bb0d04e-a80a-433d-a905-e33c1ff8753d|7898019003081|Preservativos Prudence Lubrificados com 3un
5be11508-954b-47a8-b528-3f9b16d60c3e|7891098040114|Chá Matte Sabor Limão Zero Leão 300ml
5c2510a9-0c49-4e33-94d3-d8e64c1dc3ca|7894900681024|Sprite Limão 310ml
5c39f650-9098-4e51-b8ec-d47995b5f10d|7777725457411|H2oh Limoneto 500ml
5c537551-dacf-4ed4-b668-f8a3187ab8a4|7891091067019|Brazitos Queijo Nacho 55g
5c6fc3c6-8064-4ba4-92f7-f5e7b56630ef|7891050000702|Rum Montilla Carta Ouro 1l
5c90fe94-a408-472c-b4f9-ab7be3472b8e|7896092503368|Vodka Decfrutas Roxas Askov 900ml
5cabe845-46f3-43ca-b219-16181d4ab3d0|7898571360042|Água Mineral Sem Gás Valle Vita Garrafa 500ml
5cb0c47f-ed70-46ad-9b0e-09bfed2794e6|618231621910|Gelo Saborizado Coco King Cereja 190g
5cb3d877-8fae-4962-af72-47c75dc006e7|7622210933461|Biscoito Doce Recheado Oreo Mini Original Embalagem 35g
5cbd9e56-db5a-4877-9305-a803d07f15c1|19090087|Lamen Nissin Tradicional Galinha Caipira 85grs
5cc0dfb0-088b-4b71-9392-8e4b9f8fc6b6|7898036492134|Sorvete Jundiá Trufatine Pote 1,5l
5ccc207e-77f4-400e-872d-0cf940d2d78c|7897396560057|Água Miineral Sem Gás Daflora 5l
5ceb9017-1d3c-4be4-bc35-507df5069bd4|7892840823054|Batata Frita Ondulada Original Elma Chips Ruffles 68g
5cf0cb92-0641-40e3-abd1-22c2b823b7a0|7891079013113|Miojo Instantâneo Sabor Cheddar Cup Noodles 69g
5cf90c32-d3af-4247-b6ed-db1da67ebd20|7798081667481|Vinho Santa Helena Reservado Malbec 750ml
5d139b84-6d0f-4205-b965-b3c335ac62eb|7622210566065|Ovo de Páscoa Lacta Ouro Branco 359g
5d2f87aa-8da8-4a40-b5d0-cb66470a8088|7898367984315|Cerveja Viena Eisenbahn 355ml
5d325073-995a-4574-abb5-ae2333d557e7|7896007942213|Fósforo Casa Fiat Lux Extra Longo
5d4e81f9-f97d-4d15-b149-5aaaf47c39a0|7790314006104|Vinho Arg. Toro Chardonnay Branco 750ml
5d50bb8b-51a3-44d5-9866-006decaf5572|7896005310359|Néctar Tial Goiaba Caixa 1 Litro
5d5b3842-f07e-4db3-b5cf-01fe9ca56a87|7896326100257|Chá Guaraviton Zero Garrafa 500ml
5da31900-f28f-4965-8896-666365b15df5|7891150051973|Sorvete Corneto Crocante 90ml
5dc5fabb-9b5e-4cb6-8127-89e0116bf2c9|7896267704088|Vinho Tinto Suave San Martin Cabernet Sauvignon Garrafa 750ml
5ded6a8a-e9fc-4477-a27d-46c9d52b9e02|7898955705179|Bebida Orgânica Choconuts A Tal da Castanha 1l
5df7b2b0-a677-4d09-8c5b-4b3afa324b77|7794450008077|Vinho Branco Argentino Alamos Chardonnay 750ml
5e0f6470-f39e-493d-aaa7-4dae3f953926|631430812347|Bebida Kombucha Sabor Hibisco Jeyy 300ml
5e1170a4-1896-41bc-8e74-2ab49f973a86|7896024760609|Snack de Batata Cebola e Salsa Piraquê 60g
5e1bee48-c835-4a49-864b-218fcc7d8c5d|7898929064165|Refrigerante Guaraná Splash 1l
5e2447b2-e0bd-4f0b-88a0-16d7ad16803c|7899970400919|Chocolate Special Dark Tradicional Hershey'S 85g
5e497923-f0ab-401d-86b2-33f7bbfcf9ee|7898913111615|Alfajor Sonho de Cacau Brigadeiro Embalagem 50g
5e67ad05-f3a2-458f-af48-39d0300e8943|3500610112720|Vinho Calvet Variet Cinsault Rore Garrafa 750ml
5e6b723c-aeac-46f2-ab17-47a2ac30bdd9|7896002110921|Cachaça Pirassununga 51 Ouro 965ml
5e7267eb-ae15-4443-95ce-edc1c8ee3bc7|7892840822477|Salgadinho Churrasco Torcida 35g
5e72c25f-e711-4fb1-83a4-24f838c5d254|7809625206452|Vinho Toro Negro 750ml
5e9a2f7e-9c32-4e6d-8215-3d5b7f1233be|7804314945063|Vinho Branco Chileno Viu Manent Reserva Sauvignon Blanc 750ml
5e9b7c9c-556a-40bb-9138-35b4dbc6312b|5959887058879|Heineken 600ml com Vasilhame Incluso
5eaaee8a-5f8b-4ce0-9700-e1784d95f648|7898192032007|Bebida de Soja Sufresh Morango Caixa 1l
5eab240d-03bc-4f8a-b480-45fbdaaa6d2b|7896336810382|Ice Sabor Morango Ousadia 275ml
5eb32ace-8d9b-49f8-a6d1-b54e22317155|7891008209860|Chocolate Garoto Negresco Barra 100g
5ec6d242-73d3-4ca7-a734-1d96ed6244a6|7896034303155|Espumante Garibaldi 750ml Ice Zero Alcool
5ecf21c6-44ff-43d2-ae52-1ddd1060db8f|8054181281095|Vinho Italiano Il Príncipe Branco 750ml
5edef17c-1f53-4de5-990b-81c4d5abcee1|7896023085734|Vinho Bras. Chalise Branco Seco 750ml
5ee121eb-c145-4bf3-897b-db267f9258dd|7891991000796|Cerveja Pilsen Antarctica Lata 350ml
5ee4c50a-3be7-457f-b363-76c62c40ba66|7891098040909|Chá Ice Tea Leão Pêssego 1,5l
5eeb2549-cfd5-44ea-8637-00a6c5aaab68|7798353195551|Vinho Tinto Bonarda Argentino Cordeiro Com Pele de Lobo Mosquita Muerta 750ml
5f0fc83e-4af2-4464-9755-818bf133efe4|7896341130291|Salgadinho Pimenta Mexicana Torcida 100g
5f204010-ea10-40e4-9af3-1131c255a445|7891150067592|Sorvete Magnum Clássico Kibon 440ml
5f4d0e96-e2d6-4c61-b969-ffc288c68802|7898279792039|Bala Fini Gelatinas Minhocas Citricas 80g
5f5e1f4e-8eac-4390-8e71-161a3588b925|7896004008998|Batata Cheddar E Bacon Pringles 105g
5f64647d-19c3-4385-8d36-c21e6fdffd11|7891095023073|Ovinhos de Amendoim Polvilho Yoki Pacote 90g
5f8baefe-1727-4ac1-8e8a-e4081255eb78|7891050002006|Vodka Orloff 1,75l
5f91bd2a-809d-4e5f-bb7a-1ec84bd47b4d|7899914200537|Bebida Energética Sabor Maçã Verde Vibe 2l
5f934838-d818-4d4a-8b4d-6283563d9853|7898617581387|Refresco Sabor Laranja Maratá 25gr
5fa64911-49fd-4524-a7ef-0b809e3e2789|7790240097887|Vinho Argentino The Grill Master Fan Club Malbec Seco 750ml
5fadb9f2-f0c0-4de7-917a-f991ec5ad95f|618341322318|Moscow Mule Lata Drink Pronto 355ml
5fc2c3c9-a8dd-4e8c-8d19-f9c674a8d33e|7896004006277|Batata Pringles Original 104g
5fe6a7ec-4825-46fb-8a12-c6ffbc7ccd0e|7896058501407|Bala Goma Dori Gomets Sortidas 100g
5fe86ac2-fec0-448d-84b6-c679df17734e|7898783250179|Coquetel Alcoólico Gin Melancia Qn Combo Sunshine 1l
5ffe6a4f-34f7-42ce-93b8-cb88bedcd049|7896045506187|Cerveja Lagunitas Ipa Long Neck 355ml
60042556-195a-4f05-a59f-c0a6d2d61e54|7896590817110|Mistura Láctea Condensada Habitus Leite Embalagem 395g
60096c93-6678-43ba-bdd3-fd953b50cc94|5000281002903|Whisky Single Malt Talisker 10 Anos Garrafa 750ml
604d5d4d-5d05-44cf-b72d-a6992d5b30d3|7798160150361|Vinho Tinto Malevo Blend Syrah e Malbec Garrafa 750ml
6064bb6a-e7f1-431d-b807-c1724ea3d66a|7898923217413|Cha Matte Guaravita 1,5l
6065bccf-2a10-4e61-aa43-95eb5a690c65|8003295011562|Vinho Negroamaro Contessa Carola Igt Puglia 750ml
6091b909-5eb9-4475-b50b-25568d942f4a|7898080640185|Leite Longa Vida Semidesnatado Italac 1l
6093b28b-41ef-41a2-8c6c-5b5099e13c1e|7891097104336|Bebida Láctea Uht Coco com Batata-Doce Zero Lactose Wheyfit Parmalat 250ml
609d5701-7d26-4fef-b929-87e841d969ff|7896045507788|Cerveja Lager Puro Malte Sem Glúten Ultra Amstel 330ml
60a7d304-a83e-43ca-af8a-17b53f52527a|70847022206|Energético Monster Ultra Zero Açúcar 473ml
60addea8-0a92-41ca-970e-ea157f3b819c|5000196001695|Whisky 18 Anos Buchanans 750ml
60b2d546-b8a3-4eff-a88a-c9319007d592|7622300108137|Chocolate Barra Milka Milkinis Tradicional 87,5g
60b548c5-ff3d-4d16-a20d-9336c548d87f|7898956238478|Cerveja Maniacs Ipa 350ml
60bfc478-b815-4d72-8d00-a489a2fcef14|7891000120521|Sorvete de Flocos Tradicional Nestlé Pote 1,5l
60c4a0ac-c72f-4c5d-9267-795c728e4a18|7896273100898|Bebida Ice Balalaika Vodka Limão 275ml
60d9ed58-ab9d-4401-936b-57f0feecdd1c|7891048036020|Chá de Camomila Dr. Oetker 15g Caixa com 15un
60e4dccc-0861-44e0-8c0b-8c68cd127af9|7892840822484|Salgadinho Costelinha Com Limão Torcida 35g
60f29c0e-b4df-4a6f-a00a-3e64e2397498|7894900011159|Refrigerante Coca-Cola Original Lata 310ml
61055ea2-fe4b-4ff9-a205-478498565b13|8003295014297|Vinho Tinto Italiano Original That's Why! 750ml
61075700-099b-4d24-9674-7574ebdeb78d|7892840822668|Salgadinho de Milho Sabor Churrasco Torcida 120g
61096dfd-6bc8-4684-9f12-6d71cd911f64|7899975802732|Picolé Sonho Valsa Lacta 69g
6139d859-e737-4a5f-8c03-6ec948ccae30|7898049550043|Água Mineral Sem Gás Mar Doce 1,5l
613bc1ae-0f34-4773-8197-461d306c4ad9|7791540047862|Vinho Argentino Dadá Finca Las Moras Art Malbec Tinto 750ml
6141680c-4caa-436e-a8b4-ffda55edd822|88076175051|Vodka Ciroc Red Berry Garrafa 750ml
61416f1a-ee28-4711-a1f2-27b5b11b0459|7890000251440|Salgadinho de Churrasco Torcida 70g
6142019b-b65b-45af-8754-45bc649b2698|7896916800017|Refrigerante Rossi Tatuina Garrafa 2l
614cc19e-60ea-4ff4-a02b-5b8415864538|7908692700051|Especiarías Para Gin Tônica Frutas Cítricas Easy Drinks 16g
61519a6e-6838-4ffa-bdcf-9a91848d63e1|7897877000423|Aguardente Salinas Umburana Garrafa 1 Litro
61550f67-cbe7-4448-a0ed-7c0664b831e9|7898422679514|Gin de Morango E Pêssego Eternity 900ml
61610076-e743-497c-b622-204f614ee3c6|7898949352983|Suco Yulo Pet 200ml Uva
61681184-55dc-40ee-b833-7fbe49adc541|7898605252527|Cerveja Colorado Session IPA Kuyá 600ml
61765bea-6b04-4d60-99cf-4e00ed0264ce|7891141037856|Espumante Aurora Zero Álcool Rosé 750ml
617f2ac5-21f5-4059-bde2-d205c5ec1907|7798304610164|Vinho Tinto Malbec Punta Negra 750ml
6180c409-8789-4a0f-93e2-38370567dda3|7891050004604|Vodka Montilla 1l
6181ab49-b67f-492c-b8ab-3e4ba54a7cde|7898955705988|Alimento de Aveia E Caju Barista A Tal da Castanha 1 L
618290b8-16da-43cc-8d6d-2f1d9a003e45|7896336810641|Coquetel de Morango Ousadia 300ml
61950790-2ad9-44be-9985-3b2b0c80c0ec|7892840815745|Amendoim Japonês Elma Chips Pacote 45g
61a22d79-fba7-4ebd-90dc-a670f3609260|5601271004572|Vinho Branco Privado Villa Rosa 750ml
61a68bdf-b7c6-4273-93f2-8bb9579dc9ac|7896547500041|Cachaça Caninha 61 Garrafa 970ml
61ac367f-8f04-43b3-98a9-97fabdff19b7|7891991000833|Soda Limonada 350ml
61ad9abf-f575-4b12-a18e-e00afa64a961|7804315013723|Espumante Chileno Brut Undurraga 750ml
61bec318-7509-4e1d-b9b4-b9d740704b89|5000281055084|Whisky Old Parr 18 Anos 750ml
61c074a9-05a3-4f67-9ed1-6813fea75190|7891000304594|Biscoito Morango e Cereais Nestlé Nesfit 160g
61c2a8a4-eb37-4912-9bab-005ac8d604a3|7898578682512|Cerveja Bodebrown Lupolol Cryopank Lata 473Ml
61cc1995-9f21-47ec-820b-373ee39c3f17|7896275960896|Leite Condensado Frimesa 395g
61ee0ae7-5cf6-4bb9-9611-69a387ed02b5|5600391233855|Vinho Português Rosé Herdade de São Miguel 750ml
62082804-2422-4deb-bd8b-c22e15eda099|7891149101689|Skol 350ml
621a1fc4-5244-4dbf-91e4-821a27de54de|7892840819750|Batata Ruffles Original 40g
6221c8d3-4cd2-4e60-b53e-9e9fe32f8411|7891991306324|Cerveja Extra Em Lata Corona 269ml
6223321d-9b62-4e2f-99f5-05c7e971d110|7896565000608|Salgadinho de Milho Gula Sabor Queijo Gulozittos 100g
622f10ed-56d9-4481-8205-bc25f1837544|7798353195803|Vinho Tinto Argentino Cordero Con Piel de Lobo Malbec 750ml
6234c1cb-9826-43f0-94f2-167eb823f315|7894900027013|Refrigerante Coca-Cola Original 2l
623a5d1b-08f7-4d94-a106-fabfd3236c22|7898605251827|Cerveja Colorado Ribeirão Lager Garrafa 600ml
623d3f52-9a03-42db-bf33-779110ff0eca|3052911376269|Xarope de Cranberry Monin 250ml
62675aed-f55a-4deb-9ab7-9c37b3681089|7898915949216|Cerveja Império Puro Malte Pilsen 269ml
626e324e-7c8b-4608-bde7-5e9df349d766|7891050005519|Whisky 12 Anos Chivas Regal 1l
628242fb-9370-4513-87a7-90e65c96c2ea|7892840817442|Salgadinho a Base de Batata Cheddar Tira Onda Ruffles 134g
628f602d-6c46-4e9f-89d4-2483b6e4a701|7899413352317|Vinho Branco Angélica Zapata Chardonnay 750ml
629cdf33-b2b3-4de3-90d5-2abe8bd928e0|5741000152409|Cerveja Faxe Ipa 500ml
62be1069-0435-499a-97cf-2dec55513d91|70847033929|Energético Monster Ultra Violet Zero Açúcar 473ml
62dec2eb-f698-47e9-9032-2837de58ec78|7891091063868|Batata Scrusch Wave Original com Sal Embalagem 100g
62e44975-286f-4c18-976b-692c3a9fd1fe|7896286622103|Bala Mástigavel Azedinha de Morango Cory 100g
62e4760b-c244-4927-8c42-68816dddc035|7896445410503|Água Mineral Sem Gás Indaiá 5l
62fac7b0-7176-4b96-ae73-d9fa6d95a06b|7891149108152|Cerveja Patagonia Amber Lager Lata 473ml
62fb7456-43cd-4318-bc2a-0f2302341366|7891079014028|Macarrão Instantâneo Lámen Sabor Galinha Caipira Picante Nissin 85g
62fce32b-e4e1-4cd1-a2c5-4a5e0af42f56|5000291020720|Tanqueray 750ml
630b2d1a-7bde-4621-9abc-9320ad0db2ae|7896336810177|Cerveja Pilsen Sulamericana Lata 473ml
6313601a-cb6f-4313-9c74-08d9a89c8bbe|7896050201220|Refrigerante Red Mint St. Pierre 270ml
631e0fe7-a022-46b3-9e5e-86e4f3abba46|7894900184709|Drink Pronto Schweppes Gin Tônica Pink Amora Intense 269ml
631eebc9-6561-47e4-b7ef-59de496039c1|7898958962463|Cerveja Louvada Hop Lager 355ml
63217ad1-b62a-4976-8dfc-072c6a8c3062|7891149108534|Cerveja Patagonia Weisse Garrafa 740ml
6321f065-11b4-476b-8666-5a53dd936806|7898367984285|Eisenbahn Pilsen Puro Malte 269ml
633389c6-27e8-44d4-a988-4ec88ed08d2f|7898080663900|Gin Strawberry Intencion 900ml
6337ae71-51ae-481b-a531-3baded242eda|7891141011948|Vinho Country Wine Tinto Suave 750ml
6352e38c-1181-4c04-92e1-b202ccb98e27|7896780900196|Vinho Tinto Suave Canção 750ml
635b424b-8b7e-46fc-a9ee-389d80d07f37|7896855909772|Vinho Frisante Branco Demi Sec Pérgola 750ml
635ebc7b-0288-4a79-aa48-b67e942a408c|7891095911912|Amendoim Salgado Torrado Yoki Sem Casca 350g
63604240-52fb-432d-9c27-3a921a9b9642|7891008116632|Bombom Sortido Garoto 250 G
636eef54-dace-46d0-8852-9183939a669a|7898413362098|Vinho Branco Chardonnay 22 750ml
63978bb8-9ec4-4891-a377-ed09db162d98|7898941028732|Bebida Gin Rosé Vanfall 750ml
639bffdb-d0b8-455f-ac22-c6ec224f769d|7892840222543|Salgadinho Cheetos Onda Requeijão Pacote 45g
63a901a1-81b8-4dec-96fa-546b1e42e31b|7899090118947|Gin Yellow Bird 750ml
63ba806f-cff1-407f-a946-7105fa957d83|7896547501543|Bebida Ice Sex On The Beach Corote 275ml
63c08267-d9e1-4d43-a21e-5423e356ef31|7622250676328|Refresco Sabor Limonada Clight 8g
63c483a1-50a7-43d3-8a9b-da5450a62b96|7891121617009|Xarope de Tangerina Kaly 700ml
63ceee2e-faaa-463e-b883-0a58d5c70f6d|7896037918554|Coquetel Cocoblanc Garrafa 670ml
63d8ef66-612e-48b1-9911-0a11dc461c68|7898007221916|Energetico Blue Ray Zero Frutas Tropicais 350ml 12
63f834a0-beb4-4acf-8d26-5a8bdbdceb16|7804342005463|Vinho Tinto Chileno Casa Crebar Varietal Cabernet Sauvignon Garrafa 750ml
640080e5-3d89-4787-b8d7-22936b59e3a4|7897520812779|Água Mineral Lebrinha Copo 200ml
6401db7e-22b2-43ad-b55b-641b0a04280d|9786555165760|Album de Figurinhas da Copa Do Mundo 2026 em Capa Dura Panini
6413f252-4335-4aed-aad2-a7cda7b86102|7897877000065|Cachaça Salinas Tradicional Garrafa 700ml
641ceba1-a9dd-4f1e-87ed-aaf53c0a6112|8721274701760|Picolé Kibon Fruttare Sabor Tangerina 59g
64205c8e-0fba-4ffd-918e-59bf567ae4a7|5901041003003|Vodka Belvedere 700ml
64677f96-3ba5-4dc2-b214-0b5896bf611f|7896452112179|Espumante Demi-Sec Casa Perini 750ml
6474d07e-1e88-48f6-9760-61b2bcb3502e|7897559900256|Batata Palha Crac Embalagem Econômica 400g
64760ea6-1e7d-4a88-b387-4f1061714ec8|7896008104917|Vermouth Contini Tinto Garrafa 900ml
64820f96-7efb-40df-b5bd-747a11b83a15|7894900709254|Refrigerante Coca-Cola Zero Pet 400ml
649c490f-e10c-4a0a-958d-de046aa0e3f9|7897653549146|Envelope com 7 Figurinhas Cromos Copa Do Mundo Fifa World Cup 2026
64a5c98c-7fb0-41d2-ab07-1b83633505d9|7898904409066|Água Mineral com Gás Pouso Alto Garrafa 1,5 Litro
64a646a1-4f98-4344-b3e7-8d73345890d7|7891149108138|Cerveja Patagonia Bohemian Pilsener Lata 473ml
64b78e29-df8e-4233-884e-1a993fe4b54f|7896010004021|Vodka Skyy 980ml
64be5400-3b9f-4cd9-a9d0-b8a2995ef922|7896547500157|Bebida Mista Ice Sabor Limão Corote 275ml
64cb97e3-d3b1-4766-a389-3dbca3b7de58|7891000039342|Picolé Classic de Chocolate Nestlé 59g
64cbca52-ff32-43fa-a25d-efc7b490ae44|85156675005|Vodka Ketel One Peach & Orange 750ml
64d64a28-9797-4ea6-b575-1f55e88c7b9b|7896383700704|Cachaça Ypióca Reserva Carvalho 965ml
64e97f45-d94c-4609-bfc6-134eb941bb8e|7898005516250|Água Mineral Sem Gás Ster Bom 5l
64f70e4e-1ec4-4429-8d1e-e351c4e0be8e|7896051169017|Bebida Láctea com Whey Protein Sabor Banana Itambé 250ml 15g de Proteína
64fbb0a1-058e-4bda-b62e-7f34beb8dd4e|7896741650504|Chopp Vinho Stempel 600ml
65080f33-df6e-4a1b-8608-48057bc88592|7898228200073|Água Mineral Sem Gás Santa Rita 1,5l
651ba0e4-9c1e-4b79-babe-2ebe21523a8c|7891150089334|Picolé Kibon Fruttare Maracujá 59g
651c4fc8-8ceb-496e-8a83-4f1b81937b07|5828496716|Vinho Rosé Piscine Vinovalle 750ml
655b6738-84c1-4b56-9486-72fcea3dafa0|7896045507504|Cerveja Session Ipa Lagunitas Daytime Lata 350ml
656d6691-8bcf-48d6-a7cc-3702715006b3|7898917844007|Erva Mate Lago Verde Artesanal Vacuo 1kg
65717e58-071d-4a3f-b19a-80879e23063d|7896089500141|Agua Mineral Lindoya Verão Sense Galão 5 Litros Descartavel
65758c76-6782-4a24-a7d3-dbabcf8539cc|7896514702010|Coquetel Duelo Maracujá Garrafa 500ml
657fb9ee-546c-4769-8af5-0079f6587f1d|7891000462317|Chocolate Nestle Chokito 32g
6583982a-4b49-4137-8fa4-563dac6c68c5|7898953148619|Suco de Laranja, Maçã E Acerola Prats 900ml
65866de0-21cb-4682-a5ea-933b04f566ea|7896023016899|Espumante Classic Demi Sec Rosé Salton 750ml
658d5bf3-b17e-4ea4-8321-bcc2a2a329fc|7891962053189|Torrada Tradicional Bauducco 142g
65933c5f-c1e1-466f-8ba0-fb98fc9a8335|7898149108718|Cerveja Corona 330ml
65990aae-4cb6-4219-b19a-c0bef23d262f|7898367984254|Cerveja Eisenbahn Session Ipa Long Neck 355ml
65a04a74-3ee4-4b7f-9247-1fd6b7da8b18|7898965685126|Chá Gaseificado Baer-Mate Mate Com Gás E Cafeína Natural Long Neck 350ml
65a4a46e-dc3d-4211-89e1-b3dca0c89c12|7898013033046|Cachaça Weber Haus Extra Premium Garrafa 750ml
65a6cd24-ba1d-4c2e-9020-0adfdee42ec7|7896050201756|Bebida Proteica Hydro Protein Tangerina Moving 500ml.
65a7b1b8-8cba-4989-890e-a06eb484e504|7891091061680|Salgadinho Pippos Vitaminado Bacon Pacote 75g
65a8b4b2-fc41-443d-9084-fc873fa07c31|7898963595625|Kombucha de Pitaya K Happy 355ml
65c43c52-d3dc-470d-a152-df6eeb58ab40|7891991302135|Cerveja Seleções Alumínio Budweiser 330ml
65c73ece-bf8e-4ffe-903d-c57f6c2c11f5|7804315013747|Espumante Chileno Demi Sec Undurraga 750ml
65d8135c-77f9-4db3-8fea-383da9521d7f|7891150088153|Sorvete Torcida Futebol Cornetto Kibon 90ml
65e300b2-8ba8-457e-a590-a19171563da6|7896462300115|Refrigerante Guaraná Dolly Garrafa 2l
65f47abd-0a52-4beb-925f-72bc2b9cdc96|7892840813444|Refrigerante Pepsi Black Sem Açúcar 2l
660d866d-7e9b-4c54-98fe-6587808357e0|7896050202111|Juice Protein 15g de Proteína Sabor Maçã Moving 300ml
660f5396-f76d-4a2d-9f26-dc723f085b22|7804314945322|Vinho Viu Manent Reserva Malbec Rosé 750ml
66117560-cffa-4a85-bafd-f3f8693ccee9|7891991307208|Beats Red Mix Long Neck 269 Ml
66229c8a-77d6-4fa6-aec8-f1d45748ba62|7893595159580|Preparado de Frutas Para Drinks Moscow Mule Begin 180g
662e64e7-750b-4c19-b65c-df82b37db137|7804414015505|Espumante Alto Los Romeros Rose 750ml
6646e2fa-0a78-4045-88ef-607bdc364902|7894900550061|Bebida Mista Uva Del Valle Frut 1,5l
667684f2-1139-4d8e-979f-5b60b904ddf9|7908228801672|Bala Fini Tubes Gigante 27g Twister
6696fed3-efaa-4138-bb55-e51221df37aa|7898378180072|Suco Pronto de Maracujá Maratá 1l
669a6ac2-0b58-4890-b2a4-8132f01b1004|7896005403297|Bebida Mista Concentrada Dafruta Tropical Graviola 950ml
66a7e070-ac12-4591-84cf-313f69595562|7892840820299|Salgadinho Sabor Churrasco Torcida Jr. 38g
66bd656e-158b-4177-93f1-b7d44f40b216|8004305000132|Vinho Branco Chardonnay Mezzacorona 750ml
66c7093e-57d2-4172-8d14-7a46deba4d18|7896000584199|Suco Maracuja Maguary 200ml
671746ec-bdb1-4f7e-a0fb-f258a1105eb7|3000000798348|Brahma Chopp 269ml
671988b9-ac03-47e5-b8cb-6b03b533a734|7891099644137|Refresco em Pó Uva Zero Açúcar Clight 10g
6732af61-5752-491b-9fc6-493f009aa101|7898215158820|Bebida Láctea Pro Force Banoffee Piracanjuba 23g 250ml
6736a50b-41f2-4a25-b315-9b647f206a8d|7622210699633|Refresco em Pó Sabor Laranja Clight 8g
67592883-721f-4689-88a9-098edd2433b1|7892840822767|Batata Chips Sabor Sour Cream Lay's 35g
6767c663-be09-429a-9f6a-40ef0a894260|7898953148879|Suco de Laranja Integral Prats 1,5l
677799ce-9964-4cd6-b055-a063085c142e|SM00201065176|Energético Enerup 2l Und
677b98ed-1372-4128-9459-fdbaf73a9435|7895144693224|Bala Mastigavel Tutti Frutti Mentos
678872aa-ed3b-4b5a-89fe-67a4e8b6dfe3|7898070395026|Bebida Mista Alcóolica Limonada Rosa Ice Fiu-Fiu 275ml
67a59488-24e3-4b5e-9cef-144b9014fcdd|7808725400913|Vinho Ventisquero Clas.Syrah
67a7d48a-ced3-494f-aa98-da3625ffa332|7798085640152|Vinho Argentino Cava Negra Cabernet Sauvignon 750ml
67ad4383-e787-4a87-ae71-aa1e0fcd764f|7896468800091|Água Mineral Água Pura Sem Gás Bonafont 5l
67c4a605-3e2b-4335-8f6a-2f0966bc69d5|7804426003699|Vinho Chileno Tinto Merlot Barefoot Garrafa 750ml
67ca7b15-d78a-4bba-9507-f97dc2e7b656|7896256065480|Snack de Arroz Sabor Cebola e Salsa Natural Life 70g
67d68282-412c-4c22-a2f9-755c834e9553|SM00201071999|Carvão Vegetal 1kg
67d7991f-095c-4588-816e-05a3729e9d65|7898965716042|Suco de Maçã Villa Piva 300ml
67d836cb-406e-414f-9160-898d7647d022|7897123885989|Água Tônica Prata Zero Garrafa 200ml
67d98da1-3de3-4f75-b75d-a6d108d83970|7891149101917|Cerveja Stella Artois 275ml Garrafa
67e28e76-fccf-4f28-a52e-f34f5a297271|7798068482618|Vinho Tinto Argentino Susana Balbo Crios Red Blend Garrafa 750ml
67e41a52-13db-4860-8573-c1fc891c5b8e|7897395040659|Cerveja Itaipava Premium Lager 350ml
67f54fa3-af9e-47b9-9b6a-0afdcd3d9dde|7896263501391|Água Mineral Natural Com Gás Levity 510ml
68022bf3-887a-41c4-8e34-60a04ad72248|7622210571601|Suco em Pó Tang Laranja 18g
680bef2f-caac-4e77-aa4e-61b4197e9b40|7897184000710|Água Mineral sem Gás Mineiro Pet 500ml
680c4756-24b1-4d06-b34b-b25ef9f80538|7898714830234|Vinho Tinto Syrah 22
68100269-51ff-4572-a0ed-0e7ddf562bc3|7898659620952|Cerveja Albanos 600ml
6818f8b2-0a89-4c4b-8bd7-5f8b7614a60a|7893218003993|Smirnoff Ice Tropical 269ml
682def7a-cc3d-4647-a011-4a941e10d8ed|7804310552081|Vinho Branco Kidia Reserva Sauvignon Blanc 750ml
684ec04d-6443-4bea-838e-16d364f2476f|7896002111171|Ice 51 Kiwi Lata 269ml
684f96a4-c602-4ab9-a594-21ef459ecdcf|7891149108053|Cerveja Goose Island Long Neck Midway 355ml
6855bd18-d5aa-4fd7-adaa-523ec2291ba1|3182151000027|Vinho Tinto Callia Malbec 750ml
6860ac04-bceb-4df0-ae6f-9bb0df22ef5b|7898915949940|Cerveja Imperio Ultra 269ml
68650b66-4f19-4587-a194-58e755719f2c|7892840820398|Batata Palha Extra-Fina Elma Chips 90g
6877404c-f650-445b-9649-da9f9dd1410b|7892840816711|Batata Frita Ruffles Churrasco 92g
68799ceb-c2c6-4ad2-ad09-7c0c5510d807|7896005302255|Néctar Tial Cajú Caixa 1 Litro
687bb054-8516-4aa8-a1ca-50215cac189e|7898960082333|Açaí com Guaraná Original Orgânico Bravo Açaí Embalagem 1,5 Litros
688499c8-0087-4e33-8859-67aa97c2b27f|7898994847816|Cachaça Jos Jambu 500ml
688f6474-8adf-4b47-aa91-685ec0d8fc87|7898925201359|Água Mineral sem Gás Teresopolis Garrafa 510ml
68948e2d-23dc-4d0b-a606-8629d45c7add|7891991016223|Stella Artois 350ml
6895b0b0-d842-47bb-9969-640c4e050fd3|7891095006991|Milho de Pipoca Premium Yoki 500g
6899e80f-0c71-4c0b-9800-47be2b2076f9|7891091061628|Salgadinho Pippos Vitaminado Milho Pacote 75g
68ad0393-c0b1-4776-893e-d2e1d3eeb4b0|5000267114279|Whisky Johnnie Walker Blue Label 750ml
68ada0f2-0e46-46a3-987a-f05275e90074|7896037918097|Whisky Cockland Gold Garrafa 1lt
68aecfe0-9b2e-43bf-890d-0213c21c5762|7898659620358|Cerv Albanos American Ipa 600ml
68b8223b-8966-4a26-8020-20804a2faffd|7896315105102|Água Mineral Klas Sem Gás 500ml
68cc75bb-04b6-401e-b2c6-04eb766bed1d|7898422679224|Gin Eternity Tropical 900ml
68d4bdd2-06f3-4528-a72c-417eae5ba142|7898013032124|Cachaça Weber Haus Prata 700ml
68d5b377-9552-4c18-9505-8a228b596dfe|7896068424642|Cestinha Bowl Marvi Pote Comestível Sobremesas e Açaí 300ml 5un
68d60f61-fa4f-4288-b59f-916158db5d75|7891000376959|Biscoito Recheio Sabor Morango Bono 90g
68dfcfbe-424d-4f5f-b149-827a863c48fc|7896023017919|Espumante Bra. Salton Moscato Rosé 750ml
69057fa4-8533-4763-9155-f96f8b0e3915|7896581302854|Pizza Pif Paf Frango com Requeijão Embalagem 460g
69075953-89c1-4f91-9610-3abe424fdd1f|7891515485528|Empanado Perdigao Mini Chicken Tradicional 275g
691c3abf-2753-490f-add5-1e9428224c62|7892840823238|Salgadinho de Milho Sabor Requeijão Cheetos Onda Elma Chips 250g
691e8bf9-03f6-4c61-b94d-9da1038beff5|7898024397533|Nutella Ferrero 150g
6931e620-83eb-4e88-a77a-fa0f7604e651|7891079008034|Macarrão Instantâneo Cup Noodles Galinha Caipira Nissin 69g
69342f2a-1213-4769-a3b6-72d5effdc68c|7804300139230|Vinho Gato Negro 9 Lives Reserva Cabernet Sauvignon 750ml
69449d16-3df8-4c99-91df-48fa69ace8ce|7896221402593|Batata Palha Amarelinha Pacote 800g
69620963-80c3-4b70-90cb-b34909af8e6e|7898994541738|Água Mineral Sem Gásfloratta 500ml
69636970-9a67-4b40-a796-e9e8967b55a8|7898080665218|Gin Sabor Maçã Verde Intencion 900ml
696427c4-41a2-42e2-a667-7455296ef813|7896004010076|Batata Original Pringles 35g
696b2256-ef26-44b2-9dd3-ce5ca5a4b9c6|7898205925203|Bebida Láctea Natural Whey Sabor Limão 250g
696cca31-9d3d-4a93-a549-24c5a3a47f73|7891991307956|Cerveja Pilsen Zero Álcool Lata 473ml Budweiser
69751251-20dd-41c3-944e-d37445a7cae8|7894900184303|Drink Pronto Schweppes Mixed Spritz Vd 250ml
6975966e-71c8-4b7e-95ba-48b60bc5f24a|8003895041303|Vinho Tinto Castelvecchio Barbera D'asti 750ml
697f2871-acdd-460d-9f68-45579536d2d7|27891149106639|Beats Gt Lata 269ml
69918fd7-e60d-4e34-968b-acc2ffaa7e8d|7896445490116|Agua Mineral Sem Gás Indaiá 1,5l
6992cb4c-3612-4a07-90d4-214166258c05|7896100501843|Suco Integral Aliança Uva Orgânico Garrafa 1l
69994b60-6d69-4f82-9187-3c98c4b96223|7896756806392|Vinho Rosé Kaipú 750ml
699f091e-b0ef-4daf-9d61-ad1cc959f7e6|7894321261072|Isotônico de Limão Gatorade 500ml
69a0c947-b786-4bed-8748-91c59c293e82|7891141026690|Vinho Saint Germain Frisante Branco 750ml
69a1b992-cb01-4e1a-8b2c-7f86d39b5526|7899916918720|Suco Misto De Laranja E Maçã Natural One 1,3l
69de48f4-b94d-4099-871f-c8b7358a05a6|7891048038031|Chá Dr Oetker Capim Cidreira 10g
69e54748-e97f-46a5-b77c-c65675b1fc3c|5000291027729|Gin Tanqueray Bossa Nova 700 Ml
69f00279-00ca-42e3-951f-07f72cd76094|7898230715558|Cerveja Americana Ipa Puro Malte Baden Baden 600ml
6a0c6b1f-9099-4678-99f4-b663c9e6bbd2|7804330004621|Vinho Coleccion Privada Reserva Merlot Santa Rita 750ml
6a179009-461f-4eab-8b16-770b83bf1b20|7622202283437|Ovo de Páscoa Lacta Favoritos 540g
6a20d2ff-4409-433d-9f49-632b8029d182|7891141026652|Vinho Branco Brasileiro Espumante Saint Germain Demi Sec 660ml
6a2eedfa-686a-4c77-b46e-67155ddc6380|7891025121435|Iogurte Yopro Pouch Morango 15g de Proteínas 160g
6a3ecc6c-564c-4638-ada9-04f0325864af|7896336810467|Coquetel Alcoólico de Morango Ousadia 350ml
6a4375e5-5a76-4a64-8206-0d4c1b7e0739|7896000598066|Refrigerante Pink Lemonade Britvic 220ml
6a4efa31-e473-458f-a0f0-e285c24da74c|7622210573315|Chocolate Ao Leite Diamante Negro Lacta 34g
6a550720-ac25-4744-8baa-1da6cd9420c0|7898905560063|Água Mineral Laqua sem Gás 1,5 Litros
6a605e4e-15d7-483d-9d43-60ce9d4988cb|7898441300833|Refrigerante Sprite Lata 350ml
6a6a7cca-5906-403b-8ee5-2cc52991d18c|7896336811693|Coquetel Vinho Rosé Frisante Pink Moon Zero 750ml
6a6dbe5a-b0f1-4774-8b3c-3aa7a21ad26e|7622300873554|Biscoito Recheado Oreo Chocolate 90g
6a7219f2-b980-43ca-9e7e-0f427b533961|5056025412903|Cerveja Brewdog Dead Pony 330ml
6a93b785-b231-44ea-b642-2802168650d0|7894900110005|Isotônico I9 Uva Verde Garrafa 500ml
6a9c78d7-14ac-48b5-930e-4514a43cd474|7898651400798|Cha Pronto Yai Zero 1l Melancia
6aa560e2-d4a7-45c5-a0f2-51b1630f7fc5|7891079013847|Miojo Instantâneo Yakissoba Ufo Sabor Carne Nissin 97g
6ac586cc-6d75-4672-8312-bb54d30f71e7|618231621866|Gelo Saborizado Para Drinks Sabor Morango e Coco King 190g
6ac67022-6d14-4a35-a6a6-bb9edcb30a46|7896931614149|Suco de Uva Integral Campo Largo 1,35l
6aded7a5-2b59-48a8-8e0c-9db04bc0e7f7|7898694892932|Mansão Maromba Whisky + Combo Maçã Verde 1l
6aec6fb7-c722-4a65-a177-224eb0b44a1d|7898080664884|Energético Dragon Sabor Pitaya Baly Brasil 473ml
6b04eba9-b5e3-4190-86ac-594ee2b214a0|7896072982671|Bebida Sidra Uva Cereser 660ml
6b14f86f-88fd-4102-8fcd-71e6e717cfca|7892840817077|Salgadinho Churrasco Torcida 100g
6b18a187-408a-420b-a1d5-b0fa7f13c03a|7898994720911|Yvy Gin Mar 750ml
6b2366a3-c540-446b-9433-a84c7f0e819e|78938878|Bala Menta Prata Halls 28 G
6b2d3143-4f6f-4a71-8375-aa16b88a4696|7808725406717|Vinho Rosé Chileno Ventisquero Reserva Alma de Los Andes Garrafa 750ml
6b2eb668-16f9-4ede-ac83-886d716ad8a9|7891149107476|Cerveja Bohemian Pilsener Long Neck Patagonia 355ml
6b30a9f3-afcc-43e2-b86d-86aa02be92f3|7898367984056|Cerveja Eisenbahn American Ipa Puro Malte Lata 350ml
6b32303e-8cb0-49e7-b956-5b0b9a1703f8|7898557010701|Chips de Batata Doce Roots 22g
6b5e7b86-5b7b-40bb-97b8-0de25d2b7964|5601012021509|Vinho Branco Português Mateus Garrafa 750ml
6b64a029-efa3-4cbb-a171-5fa6ea3fecf6|7898965716363|Suco de Tangerina Integral Villa Piva Lata 269ml
6b64c28f-426f-4f17-a04d-e3d29b847ce6|4072700001188|Cerveja Franziskaner Weisbier Dunkel Garrafa 500ml
6b6c03a2-bba6-4a5b-92bf-8c97e12a742f|7896245707124|Batata Palha Tradicional Slight 60g
6b6f1f22-7ebe-4980-9f65-aa00ca30bfce|7891515435134|Apresuntado Fatiado Perdigão 200g
6b752d4f-d6d8-45dc-b301-c8b4ea640573|7896336810443|Coquetel Limão Ousadia 350ml
6b794e07-98c9-42db-bcbc-fed1089dcf22|7896100505032|Suco Pronto de Uva Tinto Aliança 900ml
6b85afac-af01-4738-9812-5284d8349fa7|7898903113063|Água Mineral Águai 510ml
6b88f972-07bb-4b86-8245-b73452c2e4bc|7898962676288|Salgadinho Cheetos Onda Requeijão 90g
6bae69e8-4048-45f6-92ea-662b3cfab420|7622210782878|Biscoito Salgado Club Social Crostini Queijo Parmesão E Vegetais 80g
6bb977bb-8cdb-402c-b52e-bc55ccdd3226|7898205925838|Iogurte Desn. Maracujá Zero Lac. Verde Campo Natural Whey Frasco 250g
6bc1f3f0-1ba4-4016-a7fa-34a748c293c3|7898994812456|Kombucha Limão E Gengibre Lind 350ml
6bcbe2e2-be5c-4002-ac5f-d0c3997490ff|7891515556334|Sanduíche Sadia Hot Pocket X-Burguer Maionese Grill 145g
6be4773e-c36f-4088-b62c-87eaa7692e89|7891091067101|Salgadinho Brazitos Sabor Queijo Nacho Embalagem 30g
6bf42582-b65a-4a15-8e62-98f889128f9b|7898968764095|Bebida de Aveia Orgânica Cacau To Go Nude 200ml
6bffc74b-f1c3-450c-81a1-3c138775926a|7896023010132|Vinho Salton Intenso Chardonay 750ml
6c0711c7-a6ba-40b7-bfe8-aec9986335f4|7898969406963|Cerveja Puro Malte Baixa Gastronomia Bruder 473ml
6c1af0e6-6fc5-420d-b74a-4cbd28a190dc|7891991301831|Cerveja Patagonia Amber Lager 350ml Lata
6c2328a9-a08c-427b-8616-eaced5f5e17b|7896072911268|Espumante Chuva de Prata Rosé Garrafa 660ml
6c32cb41-6055-49d6-959d-33b5dbb12624|5601271004473|Vinho Português White Blanc Villa Rosa 750ml
6c3a2fa7-93cc-4561-ba51-e21bcad4c1df|7896336810665|Coquetel Alcoólico de Limão Ousadia 300ml
6c54b3ab-ebba-46cd-a528-577fdffb6b03|7898929280084|Água Mineral Sem Gás Acquissima Garrafa 510ml Azul
6c55dc16-6013-475c-8644-353482745c74|7896336810481|Coquetel Pink Lemonade Ousadia 350ml
6c571fa5-134a-4984-a36b-53254ce541f9|7898132846855|Energético Pride Pitaya Flying Horse 270ml
6c58f156-e7c8-45d3-bd39-4acab4012f0c|7896369612496|Azeitonas Verdes Mariza Inteira Embalagem 100g
6c6da3a5-b163-491c-9fb7-bf9f26880334|630941388471|Licor Cafe Bardera 500ml
6c75c0b6-9b53-472c-8f6a-72f566565e1f|7898953990140|Cerveja Estrella Galicia Puro Malte Long Neck 355ml
6ca0d7e1-bf90-4d86-bb10-fccda7c8fe63|7898694491487|Cerveja Praya Lager Puro Malte 355ml
6cbcd3a3-8f72-4107-8380-18c11bda5e81|7896004041094|Isotônico Laranja Gatorade 500ml
6cd75e75-dcc8-46cf-8c3a-5f6a9d4a7f7b|7898994739593|Cerveja Albanos Puro Malte Pilsen 355ml
6cf2fc6c-e3c9-456c-9cfc-7cec802b36f0|7892840822941|Salgadinho Cebola Elma Chips Cebolitos 138g
6cfec197-499d-41d9-b868-4cb8cec11dd3|7898307572916|Vodka Limão Ice Drink 275ml
6d02d789-6254-479e-8da0-15c3239972cd|7891141028830|Espumante Branco Brut Aurora 750ml
6d0ba864-9ef2-4ac2-93e2-515d55be8217|7891097106125|Bebida Láctea Uht Wheyfit Abacate Zero Lactose Parmalat 250ml
6d0f8593-cce3-4c5a-9654-a746b618cc19|7898080642400|Bebida Láctea Whey 15g Proteína Sabor Baunilha Zero Lactose Italac 250ml
6d13191c-ef83-4768-b9b2-20cf2f3eabd5|7898553443886|Suco Pronto Pink Lemonade Natural One 900ml
6d19f22f-757f-4ade-90ae-2b0e213c50bc|7896855901844|Suco de Maçã Integral Pérgola 1l
6d2da859-1635-4d55-a029-a0f2672b3c6a|7892840822750|Batata Chips Sabor Clássico Lay's 35g
6d36341c-7a58-410f-ba25-3be23c6213f8|7896102503708|Ketchup Tradicional Heinz 397g
6d3bdc63-3592-43ac-819f-5c0f12cb8cd9|7896050201299|Bebida Alcoólica Pronta Redmint Easy Booze 269ml
6d4045a5-4c74-4226-96e7-d0ad0d3ec699|5601252112357|Azeitonas Verdes Sem Caroço Gallo Vidro 150g
6d48a380-95ec-4dee-b04e-9d87e757d3f9|7622210571724|Refresco Em Pó Tang Morango 18g
6d4c2aed-9569-4a5f-9042-564c24271736|7895000427185|Suco de Uva Taeq 1l
6d4ece43-e1e6-44be-964c-360456d85ccd|7891000345856|Biscoito Recheado Sabor Chocolate Negresco 100g
6d515bd9-fd88-4e6c-a6be-4d065f59ce43|7891000349779|Chocolate Nestlé Kitkat Mini Moments Cookies & Cream 34,6g
6d624197-31b0-4d87-bab3-3d2bbd135c46|7898422670214|Bebida Alcoólica Gin Tradicional London Dry Vidro Eternity 900ml
6d6f6902-6afc-434b-894b-c5ccc9ee94d5|7896855901370|Cooler de Vinho Branco e Suco de Pêssego Pérgola 750ml
6d7280e1-4741-427a-ab51-add728befa1a|7894900015119|Coca-Cola 1l Retornável
6d806e62-aee5-4f1d-bd44-05dca1801f8e|618341124776|Gelo Saborizado Sabor Maçã Verde Gela Ai 185g
6d85fccd-b82d-4f44-88a5-79adacc54ff0|7898962560037|Agua De Coco Paraiso 300ml
6da2423e-81bd-4dc9-8704-859facd6affb|7896245707131|Batata Palha Slight Natural 100g
6da8c4d5-049e-4bb2-94bc-65f030aef109|7896341103271|Salgadinho Fofura Cebola 100g
6ddf28c8-aeb7-4833-872d-26ef243ff7e1|7798068486470|Vinho Malbec Rose Anubis 750ml
6decc0d2-33a2-445b-999c-9f21908407ff|7892840822323|Salgadinho Onda Requeijão Elma Chips Cheetos 160g
6df908f8-bece-4a8c-88ae-0426a10af05f|7898904409073|Água Mineral Sem Gás Pouso Alto 5l
6dfb2c02-bc06-4054-93de-03c2497e8c1f|7898970731184|Gelo Para Cerveja com Sal E Limão Coco Leve 190g
6dfbad70-d4e2-43f8-85a6-f375a2d875e6|7898380412420|Salgadinho Sabor Queijo com Milho e Quinoa Belive 25g
6e185b54-fff2-4e63-b2ee-b14af0294417|7898659620037|Cerveja Albanos Puro Malte Pilsem 473ml
6e1b1d47-90c4-4bd3-b533-5c80cf702e9f|7896399900464|Refrigerante Guaraná Garoto Pet 990ml
6e2ca411-0375-42b7-8ba1-2a498ad3c5bb|7622210596413|Caixa de Variedades Favoritos Lacta 250,6g
6e42cb23-9e53-4e93-8838-eaf609304ebf|7898996082208|Gelo Saborizado Coco Leve Água de Coco 190g
6e4ceddb-0804-440e-866a-aa6198048cf8|7897395001032|Cerveja Puro Malte Petra Origem Garrafa 330ml
6e5362e3-214b-4624-a274-99ff2ad032a6|7891141024917|Espumante Aurora Moscatel Rosé 750ml
6e6fe5a2-133e-458b-9023-6504f4bd3559|7793440001104|Vinho Argentino Benjamin Nieto Senetiner Rosé Suave & Refrescante 750ml
6e7d1615-33e7-4101-8473-233d9ea839f0|7908355300031|Gin Amazzoni 750ml
6e7fe135-f994-48b0-8291-6d4e73304b38|7896023014819|Suco Integral Uva Tinto Salton 1,5l
6e840214-92b1-4da7-8cdc-3c762dcdd013|78965475000089|Coquetel Alcoolico Limão Corote 500ml
6e934bab-f032-4c87-bb31-08de0cd2bcb6|7896623100738|Suco de Uva Xandô 1,5l
6ea3450b-0f59-4da1-b93d-c6f80e3feb68|8007116996359|Vinho Tinto Chianti Leonardo da Vinci 750ml
6eba1a52-1f4e-413a-8a2c-099e53965150|7891991012867|Refrigerante Guaraná Antarctica 269 Ml
6ee6d2c3-82b5-481a-8dbf-26edb022a1f4|7891515598266|Presunto Cozido Fatiado Sadia 180g
6eee0c42-4cfd-481f-ba95-cb452cb2046b|78939738|Sprite Limão 250ml
6f2a18bb-1abe-4663-935d-fb6e6565c68f|7896002111911|Conhaque de Gengibre Domus 900ml
6f2c7f25-5622-4214-a741-6039e93b9fb5|7898636193509|Isotônico Sorox Zero Açúcar Sabor Tangerina 550ml
6f30a1b2-af6d-429e-97bc-22ce641cf362|7893000027701|Sanduíche Sadia Hot Pocket X-Burguer 145g
6f32b0c3-f35c-4c09-99eb-bce2e4da4ea0|7804320750354|Vinho Branco Pedro Jimenez Casillero Del Diablo 750ml
6f422bb0-6958-47fb-94bf-728258e80f2a|7613287922618|Água Mineral com Gás Perrier 330ml
6f453662-32a7-4a45-b74c-a98e81f6ede9|7894900525021|Água sem Gás Crystal 2l
6f586bc9-dfa6-4fd9-b435-27bc1cbdf260|7899465200406|Energético Vulcano Lata 250ml
6f5c34cf-69f1-49ce-b4bc-c417970d4e15|7898726150023|Licor de Tequila Ballena Chocolate E Caramelo 750ml
6f5e0430-09e2-472e-b6a8-cd50504eb0e1|618341518254|Gin de Strawberry Invictus 900ml
6f657592-ca7d-4b75-bf08-60670ea967b1|7896855903046|Vinho Branco Pergola Suave Garrafa 750ml
6f6cd6f5-eb8e-4309-9648-b0795587fed3|7896445472174|Água Mineral com Gás Indaiá Garrafa 1,5 Litro
6f8125f5-6298-45e0-a79d-3d8fa7b6ace4|7898920195066|Água Mineral Mariza com Gás 500ml
6f8c5110-70d6-428c-8e46-c3b3b297ae81|7898918330813|Copo Descartável Altacoppo Super Premium Cristal 770ml 30un
6f95540d-e370-4915-9e66-23af152fe1ce|7891515563110|Farofa de Mandioca Na Brasa Pouch Perdigão Embalagem 300g
6f99c909-4d68-4c99-816c-3149c38b3c12|7891079013359|Macarrão Instantâneo Lámen Carne Picante Nosso Sabor 72g
6fba33a8-5873-44c7-a811-25da2983b344|7896002111416|Cachaça 51 Mel com Toque de Limão Garrafa 740ml
6fd214ed-370d-4de8-ab43-99a65b737822|7896058591507|Bala Dori Yogurte Mastigável 600g
6fdaa7c2-bfe6-408c-9a5c-47cacfc44231|7898132840884|Energético Tradicional Extra Power 473ml
6fe2fea0-d464-4f1f-b5b5-0e96ae0ec1f6|70847033301|Energético Monster Mango Loco 473ml
70172fa5-340c-450f-84ab-16ed3f63c1a2|7896273100041|Vodka Moskovita Garrafa 965ml
702e5f1e-8375-42f7-b4ec-f4e19610edfe|7898939469585|Cachaça Ouro Cabaré Garrafa 700ml
7068e0fc-3401-43aa-a07a-c7ef549ca86f|7897877000263|Cachaça Salinas Carvalho Garrafa 700ml
7098cb3a-e30b-4024-956d-c544c0779d07|7898923217024|Suco de Fruta Cítrica Guaravita 300ml
70a3bd00-15ae-4841-8139-27308682cd5a|7891962037004|Biscoito Wafer Morango Bauducco 140g
70a5c941-2bc2-4a5a-a1d6-7e229da2974f|7898970731474|Gelo Coco Leve Sabor Abacaxi White Horse 190g
70bbc1c8-9666-463f-9a3a-c442e2b8fb5e|7891141023569|Vinho Aurora Colheita Tardia Branco 500ml
70c4d922-a66c-4431-b23b-fbda11c79d17|7622210674357|Chocolate Branco Laka Oreo Lacta 80g
70eb4d4b-0ba7-4309-865f-dca752fef964|7899970402814|Chocolate Ao Leite Hersheys Pacote 82g
70fc7e99-f77c-4548-b4b5-41cb82f73602|8437003557101|Vinho Aldeanueva de Ebro Rosado Iselen 750ml
7127beb8-f060-4043-8973-48c1166288c7|7896050200131|Velho Barreiro 910ml
7149d5eb-d233-4c1f-ad87-c9423e80cb4d|2800002979544|Vermout Bianco Martini 750ml
716cc0d6-2090-4409-a09d-082d8160d73e|7896855909567|Vinho Tinto Castas Italianas Villa Campestre 750ml
7174dbd7-2dae-48e3-a1d0-020154a21cc4|7898649351811|Biscoito de Arroz com Chocolate Amargo Fit Food 60g
7179eba9-ef98-4149-9f2a-ec95b71c511c|7908106601158|Cerveja St Patricks Dry Stout 600ml
717a86a6-1422-4689-85c5-23998bddc629|7898566870020|Gin Marina Rose 750Ml
718b96bf-a2dc-4496-a162-7ce40cfa4e65|7896855907501|Suco de Uva Tinto Integral Pérgola 1l
71a23a1a-f7a7-44cc-912b-5c3ba09c28d7|7898024397526|Bala Tic Tac Menta Crush 16g
71a41ad2-7a10-4ad4-9aa0-e898f60d3d12|7793440702940|Vinho Argentino Benjamin Nieto Senetiner Malbec Tinto Seco 750ml
71ade2ba-744f-49a0-90a7-93667f195eca|7896023021817|Bra Salton Zero Álcool 750ml
71b2ccfc-23a3-4a64-87f7-1f4ae3e46826|7897015210738|Espumante Monte Paschoal Virtus Demi Sec 750ml
71b66b34-68b7-4806-bd91-220ac16d9aa8|7896317103069|Refrigerante Arco Iris Zero Guaraná Cotuba 600ml
71c68cd6-bbcb-4c80-9900-415cc8aa515e|7898954188119|Vodka Kalvelage Oak 750ml
71c7d6ea-40fb-4914-b211-bf97f2a61af0|5019638800000|Whisky Deluxe 12 Anos Buchanans 750ml
71cbe113-14cc-408a-b7b8-0311e7970ef8|606529277031|Cerveja Witbier Vierbrauer 500ml
72048b63-a79a-4815-86d0-fbb07ad673e0|7892840820626|Batata Frita Rústica com Sal Marinho Lays 38g
7209c5da-4045-43cb-b9ca-566a68969415|7898965094218|Kombucha Tao Maçã 275ml
7224e9b0-a8fc-4d7f-9f2d-2295e5425d5c|7892840818685|Biscoito Cookies Toddy Malhado 133g.
7226fcb8-82e5-41cd-b29c-d957cd42b99e|7898912374028|Água Mineral com Gás Font Life 510ml
72295c4a-f83c-4e5a-91cf-65b4bddd5615|7891083611442|Espumante Chandon Baby Brut Rosé 187ml
723a3b1f-a0d5-43f5-9251-22b2c78b437f|7896024720115|Biscoito Salgado Salgadinho Piraquê 100g
723db80a-9af0-42be-9cad-6dbc6549f5e2|7804670770620|Vinho Chileno Foye Gran Reserva Carmenere Tinto
723f103b-f9d8-4195-9e46-2340dea55f76|7892840819576|Doritos Queijo Nacho Elma Chips 53g
725a654a-8bfb-4bb2-ac61-5dcb5889675b|7892840815011|Salg Cebolitos 21g
727dff41-b392-4bc4-a32e-3d52a23ecd4c|7891079001028|Macarrão Instantâneo Turma da Mônica Tomate Suave Nissin 85g
7289590c-b37f-4819-82d7-acf93d25fd94|7892840823450|Salgadinho de Trigo Sabor Bacon Baconzitos Elma Chips 34g
728e1883-6265-4c63-b81f-547292ced173|7891121034004|Gin Tônica Seagers Lata 269ml
72a07648-2859-4e1f-9e06-f5a19dc9bb31|7798085640701|Vinho Argentino Cava Negra Merlot 750ml
72a9e2c4-f83d-4e9b-bb8e-8af4c8c81552|7896756805043|Espumante Seival Rose Brut 750 Ml
72b2b00e-3366-430b-b914-7fc73c815895|7898902479030|Água Mineral Natural Sem Gás Pôr Do Sol Galão 5l
72b7c480-8613-4d57-8851-0d9528fdbc39|7893500091554|Leite de Soja em Pó Supra Soy Nature Sem Lactose 300g
72ca7006-28ae-4998-aee2-12693b683b02|7898694490411|Cerveja Praya Receita Clássica 600ml
72f306d5-6566-4dec-8682-1889a75f43cc|7892840818463|Salgadinho de Trigo Camarão com Pimenta Torcida 45g
72fffcfe-589d-4404-a21a-5df4727fa5c7|7791728020755|Vinho Branco Serie a Chardonnay Viogner Família Zuccardi 750ml
730de06b-db5b-4d40-9ecc-483f2068fce2|5000265101943|Whisky White Horse 700ml
731daa5f-6e1c-4c4d-9ef1-d528af05602c|7892840215217|Batata Frita Lisa Sabor Peito de Peru Sensaçõs 45g
7327d490-2674-46e6-85f0-dca12c1bd699|7730135000134|Vinho Varietal Chardonnay Don Pascual 750ml
7331d918-f499-40dd-b971-ba95a6783275|7896002111706|Vodka Ice Citrus 51 275ml
73454c27-2688-4f5c-9f5b-926f57c2f6a8|789888107703|Bebida Mate Com Limão E Rum Shine 350ml
7349bb78-383b-4e6e-bb8d-1032153024e7|7896000595744|Chá Branco Natural Tea Lichia 335ml
7354bdcc-8ffe-4253-ad03-47133fceabd1|7896005800010|Café 3 Corações 500g Tradicional
7363839b-d5b7-470e-8ec9-2879be6d8f9c|7804320065632|Vinho Tinto Chileno Travessia Cabernet Sauvignon Garrafa 750ml
7365af89-1218-4dec-ae9f-631b3b2634ae|7898339116997|Licor de Banoffee Bem Casado 1
73724500-a9d9-4dbc-8b99-195bb3f2f446|7891150061033|Sorvete Kibon Snickers 800ml
738e8b35-f714-4159-9328-a8df87b10f55|7891000249239|Chocolate White Nestlé Kit Kat 41,5g
7391db0b-fc34-4a58-b5b9-ded08f626780|7896336806613|Cerveja Nacional Therezópolis Or Blanc Garrafa 600ml
7392db8a-f8e2-4f50-a98b-f5e22208bfa4|7898367983813|Cerveja Eisenbahn American Ipa Long Neck 355ml
73963cb4-c716-440e-ad3e-96d7688fe66f|8054181280081|Vinho Tinto Lambrusco Americo Vespucci 750ml
7396b402-b0b4-4fd9-8498-bbb2ed127398|602883060302|Kombucha Pod Morango e Hibisco 1l
73a5c24a-9dab-491a-8fa8-c42c7ae0872b|7896024761200|Biscoito Leite Duplo Maltado Piraquê 160g
73b0273e-a577-4719-8a99-b056d36402f1|7893595159740|Espuma de Morango Para Drinks, Vegano, Sem Glúten e Sem Lactose Begin 200g
73e72e60-78f9-4d57-a381-d6a825a53f3d|7896931614125|Suco De Uva Campo Largo 250 Ml
740d5a6f-9998-4be2-a941-f70d82aa2fa5|7791250201035|Vinho Chardonnay Branco San Telmo 750ml
74103ac1-522c-465d-8435-697e420ace3e|7896802200044|Suco Pronto Petry Laranja Integral Embalagem 1 Litro
741573c2-f467-4bf6-8fff-bd0f98ffdd2f|7898966809064|Gin Mar Yvy 710ml
742bc7f7-d786-4a15-9e26-337bf77d5876|7896023082535|Espumante Salton Demi-Sec Garrafa 750ml
742fde8a-7c09-4bcc-9791-2fb13f4fe99b|7898641260203|Cerveja Krug Krug20 473ml
7430b547-89f9-4484-b66d-92be2c81b754|7896336810474|Coquetel Pedacinho do Céu Ousadia 350ml
7434320d-b7b1-4068-aa04-2dcf16f2fd0d|7896685200063|Aperitivo Paratudo 900ml
7442e69b-c976-4149-92a7-ca8472781890|6009638240080|Vinho Branco Lyngrove Collection Sauvingnon Blanc Garrafa 750ml
7451dc05-8798-4937-a67e-5a245d261529|7896607100280|Bebida Cachaça de Limão Pitu 350ml
74755407-84f0-4ae8-a715-f228e0bc96fb|7898064011659|Bebida Láctea 15g de Proteína Sabor Banana Zero Lactose Yobem 250ml
747c17bd-ea5b-43af-b0c7-0bc10cc761e8|7312040014040|Vodka Absolut 1 L
7480ffce-28ec-48b2-a97f-8157505a41d3|7892840823245|Salgadinho de Milho Bola Queijo Suiço Elma Chips Cheetos 125g
7486e43d-0326-440a-a7d1-705773f78510|7896045110629|Bebida Láctea Cappuccino Power Whey Cookies N Cream 3 Corações 250ml
74931f3a-0b58-403d-b4d2-c74584af1ed9|5000267190556|Whisky Blonde Johnnie Walker Escocês 750ml
74a3a91d-ef03-4424-87e4-1ccdce815fe7|7896002111393|Cachaça 51 Reserva Rara Garrafa 700ml
74a46a0b-152a-4d1c-b561-2a8fc476011a|7896931614132|Suco Pronto Uva Integral Campo Largo 900ml
74aa8bae-e3e2-4370-bdc8-e2f3a061c427|7898933733934|Macarrão Instantâneo Galinha Caipira com Pimenta Sandella 85g
74aa9254-c78b-485e-8404-6d20cd8a260a|7892840820015|Batata Ruffles Sabor Cheetos Elma Chips 35g
74ce898a-2e70-4bb8-8656-48ad7ae8c63a|7896024761538|Salgadinho de Trigo Anéis de Cebola Piraquê 50g
74cf3eba-2864-4551-933d-658e9f3d1fdb|630941489390|Kombucha Frutas Vermelhas Devi 269ml
74d09f2d-2853-432d-b27c-7ffc28eddd82|7898005513310|Picolé Sterninho Trufado Ster Bom 70g
74d64ac7-ce8a-4cd5-9afa-f5e4fe6ae7e9|7892840824075|Salgadinho de Milho Cheetos Bola Queijo Suíço Pacote 37g
74d64cd1-6b3d-4366-804b-b144a18482d0|SM00201072000|Carvão Vegetal 2kg
74d9393a-96e9-4adc-bc9a-27027c7af5cf|7898215153207|Bebida Lactea Pro Force 23g Frutas Vermelhas Piracanjuba 250ml
74d9b1eb-851a-4fce-bc81-ec13bdd527f2|7891079000243|Miojo Lámen de Legumes Nissin 80g
74e067fc-9611-4b84-be54-5f7453209508|7894164005413|Soro de Reidratação Hidrali 45 Sabor Guaraná 500ml
74e50998-95e5-4232-9325-ef45ec90d31d|7896045507887|Cerveja Amstel Zero Álcool Sem Glúten Lata 350ml
74ea77b6-9175-4832-b4f8-4d9df9378b70|7896445410510|Água Mineral Sem Gás Indaiá 10l
751599fc-1d8b-4c73-8793-14403c56fd6a|7897791592745|Ref Blueb St Pier
752d8f0f-f102-4d5b-bb2a-91814bc1b5d9|7896623100721|Suco de Laranja Integral Xandô 3l
752dca35-ea78-4888-a764-7badff17613c|5000267107776|Whisky Johnnie Walker Gold Label Reserve 750 Ml
753fdc94-8855-4930-864d-92df8c622b05|7899975802909|Picolé La Frutta Sabor Manga Nestlé 66g
7546c693-5a2d-4d9e-b6e0-7686bca1a450|7894900503029|Isotônico Sabor Laranja Powerade 500ml
755c964f-72cc-4cb5-8464-0db41b426dc7|7896594971290|Açaí com Banana e Granola Frooty 200ml
756023e1-d638-4a86-af87-7bdcbd12e6cf|7898906925021|Cachaça Matuta Cristal Garrafa 1l
75652f40-142f-4d3b-850e-5ece68e2d4a1|7809625208449|Vinho Tinto Suave Toro Negro 750ml
75875c3b-4461-4d19-bc04-fdc13b64a0aa|7892840254957|Batata Ruffles Cebola e Salsa Elma Chips 57g
75950e1f-f1ab-403b-8a5b-8c761cf0247a|7804670770170|Vinho Chileno Foye Reserva Cabernet Sauvignon Tinto Seco 750ml
7598ed24-b63a-4e61-9e0c-40bd92c6ddc1|7804413000045|Vinho Chileno Casas Del Toqui Chardonnay 750ml
75b2b972-04e4-42ac-9c21-c122b27c9343|7891050001221|Whisky Passport Scotch 1l
75ba971c-1d1f-4217-bde5-331661058847|7898965323424|Gin Capunga Growle Abyssal 1l
75bc055d-657f-432c-a1ac-b12b43ea56c6|7501035042322|Tequila José Cuervo Especial Prata 750ml
75bf08f4-188a-4907-9c1e-eeaa3337f320|7896756800024|Vinho Miolo Seleção Cabernet Sauvignon e Merlot 750ml
75cdef32-48fd-41c4-b51a-13bb5aa233b7|7897395060107|Cerveja Crystal Beer 350ml
75e1fcba-2d05-4d97-96ec-55f23b4f4826|7891000460207|Chocolate Nestlé Prestígio 33g
75e2fca4-e4d8-4b24-b712-28233324cb35|7794450090515|Vinho Argentino Dv Catena Syrah Syrah 750ml
760746c1-b853-4080-9e76-af89d67f0091|7891098040855|Chá Ice Tea Limão Leão 1,5l
764a16d8-86d7-4a58-9d60-ee9cab6d01fe|7622300830090|Biscoito Recheado Oreo Original Multipack 144g
7656c683-f7cb-4213-b82e-a2debf62bacb|7898925943037|Cerveja Colorado Indica Garrafa 600ml
7657c6bf-17a4-4174-a5f5-1016baaad808|7896756805531|Espumante Miolo Cuvée Nature 750ml
76655d76-cf10-472f-b092-456bb020a1ce|7898161871323|Petit Gateau de Doce de Leite Havanna 160g
766670cd-7958-4c95-804c-b7bbad84478c|7809625206476|Vinho Chileno Reserva Sauvignon Blanc Concha Y Toro 750ml
766a4418-22ae-4052-8dba-0babcf3610a9|7798159945053|Vinho Branco Mosquita Muerta Blend 18 Meses em Barrica 750ml
766ac968-c997-4793-89fc-197b311b5b09|7804314945087|Vinho Tinto Chileno Viu Manent Merlot 750ml
76761053-aa12-47da-81e0-18739b75591e|7894321262277|Gatorade Tangerina 500ml
76771250-64e8-4770-ab2b-52c27911c7f1|7898949352136|Refrigerante Guaraná Goob 2l
767c84da-fa9e-4b87-bb66-eab9023bd69d|7892840820435|Salgadinho Sabor Presunto Fofura 60g
767d460e-de60-4e7f-99e3-b451f0903391|7896000597502|Suco Maguary Pop Uva 100ml
768bfb7f-2eec-420d-a23b-4e6caef11947|7891008200423|Pastilha Sabor Hortelã Garoto 17g 40un
769737e4-aca3-4768-acc2-4dbb8a38deec|7891991295055|Corona 350ml
769cb730-b0f2-4d44-bda5-73e80ea3420e|7891991301114|Beats Gt Long Neck 269ml
76ab7f8b-79b3-4e85-a069-54efffcf4990|7897195981374|Suco Life Laranja Integral 900ml
76b318e7-54b4-4699-9396-b270ea1e8ef0|8412765508905|Isqueiro Clipper G
76d43561-add0-4cb0-8eb4-cd0eb297aa44|7794450008268|Vinho Argentino Angelica Zapata Chardonnay 750ml
76ffebea-6c84-4f90-a83c-3b1211699631|7898067340404|Pão de Alho Tradicional Santa Massa 400g
7714f529-77cf-4de7-b6e9-eeb177ccb503|7891095154012|Pimenta-do-reino Preta Moída Kitano Pacote 50g
7718667b-1e6c-4765-b763-9d7261a51f3c|7891141030574|Vinho Tinto Country Wine Bordô Seco Garrafa 750ml
7718aaf5-81fd-44b2-9077-bf2bf016c4cf|7898975890077|Bebida Vegetal Banana Milk 250ml Prot Cacau
77343c3a-f594-44f6-84a1-9840bce59e99|7896023018312|Frisante Rose Lunae 269ml
77624e98-a2b3-4987-81d2-ee5c39acb568|7896589103019|Vinho Tinto Mioranza Suave Garrafa 750ml
77638fb0-7371-4512-a538-f0db62244d60|7891991015431|Cerveja Stella Artois 410ml
776faa01-d6cb-49e5-9d34-e22668e6d733|7896005402290|Suco de Laranja Dafruta 1l
777afcb6-7afe-4d12-ba62-0cdd1f597ab2|7622300874124|Ovo de Páscoa Lacta Bis 305g
778bbfd1-d3c0-4bf5-b295-e68bbf156ae4|7896256066326|Chips de Arroz Integral & Milho Sabor Cebola e Salsa Naturallife 35g
77942687-dd24-4fd3-a0ed-77c64b66e13b|7622210575630|Barra de Chocolate Branco e Ao Leite Lacta Diamante Negro e Laka 80g
7798b2f6-65d0-4888-8600-2088ec327892|7898906925038|Cachaça Matuta Umburana 1l
779965b9-7d63-4534-982a-7d385ae59497|7892840820152|Torcida Pão de Alho 38g
77a4a2e7-2e0c-4245-ac91-2f6550da86d4|78940833|Kinder Ovo Laranja 1 Uni 20g
77aad3a5-b1b3-49a4-980e-0f9b52ee4efd|7622210956163|Barra de Chocolate Ao Leite Milka Oreo Brownie 100g
77b3e7a1-6656-42e7-afc0-a8c5eee5c241|7898036493056|Sorvete Fascino Collection Sabor Trufadinho Jundiá 1,5l
77c79cc3-6c2d-4c56-839c-d651d95f1085|7896050201176|Refrigerante Pink Lemon St. Pierre 270ml
77daf786-8047-4cd4-884e-c8d750e52526|7296008777928|51 Ice Acai Com Guarana Ln 275 Ml
77e75ad0-c64e-4e57-b642-4fa69c2163f2|7898965094577|Kombucha Basic Guaraná 275ml
7817530e-0655-4dee-944b-0e0ba884ffd9|798190225388|Xeque Mate 355ml
781f3a51-20ce-4bc2-9223-1c167acf8b52|7898014855098|Água Mineral Sem Gás Sferrie 1,5l
7831e6ee-c4dd-4980-8487-5102e5c30d5c|7798108830188|Vinho Branco Argentino Callia Tardio Dulce 750ml
7832a59d-9c78-4798-8287-97f240e1a48f|7892840818418|Salgadinho de Trigo Cebola Torcida Jr. 45g
7844568b-8638-4572-abf2-9b528917a20e|7891000369159|Mucilon Snack Meu Primeiro Lanchinho Morango e Banana 35g
785f1d9f-8c3e-48aa-b66c-1fd5b824dd22|5000289929417|Gin Gordons Pink 700ml
7862d1f8-f796-46ea-a0ab-0b0def9be978|50196135|Whisky Black & White 700ml
78633634-a6cf-45bf-b684-02aeea9db868|7896052605316|Cerveja Schin Pilsen Lata 473ml
786ce2d8-6919-47f5-909f-79de1dc9ff5c|7898960276077|Água Mineral Sem Gás Ecoleve Garrafa 1,5 Litros
7871cc1e-8c4a-4b9b-9870-5c07ac247ed7|7898965094034|Kombucha Chai Indiano Orgânico Tao 350ml
78876dda-512b-4b0e-adcb-0133a70c0630|7896052607228|Água Tônica Com Toque de Limão Siciliano Fys 350ml
789a8580-a1f7-41c0-8c12-f705e109fd2b|7898968881105|Picolé de Mangaba Capelinha 60g
78a85a95-167b-42da-9714-bf0ab18c3034|7891150068544|Picolé Kibon Chicabon Zero
78b927c6-3fb3-4c12-bb54-d245460d4945|7898738660350|Bebida Mista De Vodka Sabor Maçã Verde 275ml Ice Leev
78ce38bd-b2bc-4444-9898-e6aadd1ecc8b|7896371000229|Cerveja Or Blanc Witbier Therezópolis 500ml
78f1a710-6deb-4f0d-ae5b-13ba01cc96ee|7892840821029|Salgadinho de Milho Bola Sabor Queijo Suiço Elma Chips Cheetos 110g
78f6eb34-17cb-4c58-b9ba-6be3b2fbbdb7|7804350002140|Vinho Chileno Tinto Meio Seco Reservado Santa Carolina Merlot Valle Central Garrafa 750ml
78fb2c2b-6c41-4860-8151-f2abce46f122|7798123974874|Vinho Branco Seco Reserva Chardonnay Chac Chac 750ml
79064437-e69d-41dc-b467-885e915f0133|7898966809187|Drink Pro Carimbó Yvy 269ml
79084bc3-fecd-4155-b472-bbe8f28e595a|7898904771712|Cerveja Devassa Puro Malte Lata 269ml
79194e77-a07b-4d90-96b1-113c0256e337|7896336012243|Amendoim Japonês Mendorato 27g
7934a928-675f-4422-972f-3a6319f0affd|7891991011785|Antárctica 350ml
794982ac-43e8-4a1e-89ed-a8e165c44711|7891095911899|Amendoim Torrado Descascado Salgado Yoki 110g
796660d8-97a0-4938-a652-93e6a4aed9c8|7898413362104|Vinho Rosé Pinot Noir 22 750ml
796bed11-cde8-43f8-a4cb-21cd3c642499|7898192034322|Suco Pronto Sufresh Morango Embalagem 330ml
796e03f0-cc24-43b2-b75c-b5496de060f8|7898915949803|Cerveja Pilsen Puro Malte 473ml
797b923a-4776-4acf-9750-8b2bd513d55f|7892840825218|Batata Frita Lisa Lays Sensações Peito de Peru 35g
797f377b-5fb2-465f-b0b3-a30704f7f56c|618231623426|Cajuina Maria Flor 500ml
7985570e-3dee-4e54-b832-896af4804c9f|7896756805449|Espumante Brasileiro Rosé Brut Vintage Terranova 750ml
7992bfed-d984-49a8-83cc-aa6dc704609c|7898961748887|Cerveja IPA Tropical Hazy Aura Hocus Pocus 355ml
7995765d-21c2-4fe1-8c3f-f0a109ddc6d0|7898275230153|Bitter Vermellhão 740ml
799c17b0-706b-4388-ac90-2b8ad93485dc|7891150096516|Mini Sorvete Kibon Eski-Bon Baunilha com Cobertura Chocolate 184g
799f0856-a3d0-42c7-8108-8c7e47a0a099|7804320757711|Vinho Chileno Branco Suave Reservado Sweet 750ml
79a07b1b-cdf9-4cbd-b9ae-601c04b11958|7896341130260|Salgadinho de Trigo Sabor Cebola Torcida 120g
79e0bb48-0220-492c-9905-c12308eafb33|7898951400344|Drink Pronto Easy Sabor Morango e Pitaya 100g
7a089d85-69b0-4d11-87a8-a7203fecfb2b|7897105200038|Refrigerante Guaraná Tuchaua Champ 2 Litros
7a0a2c3e-f056-4e1e-9f29-cfe5c6189106|201071946|Carvão Vegetal Para Churrasco 7kg Carvão Brasil
7a36dd31-74cc-44f5-bda7-1d0d5d1c75ab|7898994192442|Sachê Easy Drinks Frutas Tropicais 100g
7a3c4556-ffc1-49e2-9dcf-3722a2dd6793|5741000145210|Cerveja Faxe Witbier 500ml
7a4290d7-e797-4eb5-9237-ed86a728e120|7898024397090|Kinder Ovo Stars Wars 40g
7a480af0-543e-4222-b99a-c238c137cd01|7892840822590|Salgadinho de Trigo Churrasco Torcida Pacote 60g
7a59a3b6-b026-4adb-8b0e-be5fc44e8be7|7898045270754|Macarrão Instantâneo Germani Lámen Carne 63g
7a71f25f-b4a2-4256-ad77-e55cea611240|7898005514362|Picolé Maxmum Crocante Ster Bom 75g
7a8d099f-c505-405c-9957-1f6fed64c4f6|7898215151043|Queijo Coalho Piracanjuba 680g
7a931fac-4c45-4da7-b116-f2614f4c78ae|7896267701872|Vinho Branco San Martin Niagara Seco Garrafa 750ml
7a9eb917-57ee-45d0-a2e9-553174719e81|7798123970166|Vinho Branco Argentino Sauvignon Blanc Las Perdices Garrafa 750ml
7a9ed5a8-a9c8-469e-a91d-068fdac1db4d|7898966809057|Gin Terra Yvy Lata 710ml
7aca6167-eaef-414f-bf2c-036f11146d47|7896004006475|Batata de Creme E Cebola Pringles 109g
7ace0be2-4481-4fa1-b273-7c90eb83d299|7808725401606|Vinho Tinto Ventisquero Reserva Pinot Noir Garrafa 750ml
7ad4db08-8d21-468d-8652-74254c5c90d3|5604885099415|Vinho Português Quinta de Bons Ventos Branco Verde 750ml
7ae38f29-d2d0-4210-9043-e2a2299c964b|8003295014303|Vinho Branco Italino Premium Bianco Thats Why 750ml
7ae57f7d-ae34-4388-a24a-928ecbac9b2d|7896023085710|Vinho Bras. Chalise Tinto Seco 750ml
7af7cf56-f20e-48d2-8684-27ce77824d7a|7896311778041|Barra Protein Crisp Sabor Ovomaltine Integralmedica 45g
7afad346-0bb0-4277-9e35-f38a31f65934|618341124783|Gelo Saborizado Maracujá Gelaaí 185g
7afaf5d2-7a26-4db4-84f7-0237c51de1f9|7896336003333|Amendoim Santa Helena Grelhaditos Pacote 450g
7b130e59-f5f7-4e9c-a228-13c58e8ce44f|7798123971569|Vinho Argentino Chac Chac Malbec 750ml
7b250a2f-9559-4ff2-b4f7-75f7bb08617c|7896855901400|Vinho Tinto Seco Nacional de Mesa Pérgola 1l
7b299a2e-8c02-4b84-bb49-17ab96419f7f|4673210001028|Guaraná Antárctica Zero 2l
7b546f1b-e451-44aa-b1e5-f791b78185ec|7898925943112|Cerveja Colorado Indica 310ml
7b5f2cb6-fa2e-4495-8326-9c3ff29be32d|7899119300933|Cerveja Patagonia Ipa 473ml
7b6e3920-cbd6-4afe-87cc-84626ac913d8|7896094919709|Engov After Tangerina 250ml
7b6e536e-d67e-4cc2-965f-0e39769a40f7|7898622962287|Wals Lager Puro Malte 473ml
7b7927bd-47f4-49a8-9008-d9b7211b3d6e|7896436100604|Água Mineral com Gás Água da Pedra Garrafa 2l
7b8eba05-fe3b-460d-952b-b859354d0a9e|7891991009140|Cerveja Polar 473ml
7b904ab4-e4d5-4235-924f-8b7640e0cc71|5410228142089|Cerveja Leffe Blonde Long Neck 330ml
7ba531c8-2f50-4f06-962a-dca4ad310e60|3052911188848|Xarope Monin Maçã Verde 250ml
7baeb102-21e3-4b17-8040-fe14f872c617|8019873925145|Vinho Tinto Riporta Primitivo Puglia 750ml
7bd1f431-fa3e-4e6d-bd28-a6eb54ee8300|7898215153221|Bebida Lactea Pro Force 23g Cacau Piracanjuba 250ml
7bd75576-c3c4-4c87-95bf-e317e885905d|7808725408674|Vinho Rosé Chileno La Tierra Rocosa 750ml
7bf809db-7eda-4ea2-a0c9-b4ea6f87809b|7891962056500|Biscoito Choco Biscuit Ao Leite Bauducco 80g
7c0bf5a0-6d4e-4967-9f46-5e623d1c6978|7898215158080|Bebida Proteica Frutas Vermelhas Emana 250ml
7c0f0a4e-ad10-4c5c-8d67-4653932c175f|7896052605279|Cerveja Schin Pilsen 350ml
7c26d706-2db1-4dda-9864-54f6813a1606|7896403960019|Vinho Santomé Tinto Suave 1l
7c30b12e-e9a7-42a6-aa51-955f3899369c|7892840820442|Salgadinho Sabor Cebola Fofura 70g
7c49cf06-861a-4596-be1b-abd465117338|7892840822729|Salgadinho Sweet Chili Doritos 120g
7c563f12-2153-4467-bf97-95988efa95c1|7898605250400|Cerveja Appia Colorado 300ml
7c6402d2-543e-401b-9738-9c8d4f507cb7|7898215157847|Bebida Láctea Pro Force 15g Morango Piracanjuba 250ml
7c8b1ce5-0b55-43f5-8a55-98f427b9bd08|7898553442834|Suco Integral Natural One Laranja Garrafa 245ml
7c947823-089b-4d99-9703-f4cf7fc245f6|5604424421103|Vinho Português Quinta de Bons Ventos Branco Fresh 750ml
7ca7f177-f0ce-4619-9007-ced856398097|5604424107052|Vinho Branco Quinta de Bons Ventos Garrafa 750ml
7cbbaab9-84f9-414e-b73a-b2e880f49623|7897672211550|Refrigerante Guaraná Pureza Light 1 Litro
7cc3cef2-a3c6-4871-9184-c495f0586488|7896245709784|Batata Ondulada Original Crony 35g
7cd2028b-7e84-4db7-ba2f-758b9720c130|5011885008567|Cerveja Importada Fullers Golden Pride Garrafa 500ml
7d0a4097-61bc-4a78-b190-24290e2fbad7|7891000126905|Creme de Leite Nestlé Leve 200g
7d0b5710-47ba-4815-a27f-c3bda02197da|7896579330081|Água Mineral sem Gás Yara Pet 350ml
7d2b04cd-48ac-491c-bd5c-720e23209649|7622210369543|Barra de Chocolate Branco e Ao Leite Milka Bubbly 95g
7d2c4e23-68ca-444d-931d-45202d7b2503|7896213005962|Biscoito Recheado de Brigadeiro Treloso Vitarella 120g
7d31b813-af45-492c-9e8d-7b0e0637ba1f|7891150086906|Pote Kibon Cremosíssimo 2 Em 1 Frutas Tropicais
7d343450-7d8d-40fc-8751-913345f0c473|7898694893564|Drink Mansão Maromba Whisky + Combo Job 1l
7d397db9-fc3c-4b17-9f5d-371d9f1c2661|5099873090473|Whisky Jack Daniel'S Old No. 7 Brand 700Ml
7d3a4723-c605-49d3-8112-2dbc5aa0ac65|7898709241021|Kombucha Maracuja Casas Pedro 1Lt
7d422cfd-0d5c-4f93-a352-18f192d07a43|7891079013090|Macarrao Instantâneo Legumes com Azeite Cup Noodles 67g
7d455f67-779a-4f55-87a9-4c80130be976|7898005514348|Picolé Maximum Maxiblito Sterbom 75g
7d54a4f0-2091-4b99-a998-70a9cfffab3a|4072700003649|Cerveja Franziskaner Weisbier Hell Garrafa 500ml
7d5801db-1dde-44a0-a142-5907446be7a5|7898080662668|Energético Tradicional Baly 2l
7d64af51-3c56-4bb8-927e-26ef887cc3ad|7898049550050|Água Mineral Sem Gás Mar Doce 500ml
7d9ab6fa-8fcf-4cd4-a4f6-63c831830a7c|9002490283469|Bebida Energética Sabor Blueberry e Baunilha Sugarfree Red Bull 250ml
7da0e1dc-a6bb-4594-a070-1aa0a9cb7ba6|7898968881372|Picolé Zero Açúcar Coco Capelinha 70g
7da89afd-b5fa-46fd-bf4f-7a8f647ebbeb|7891330016532|Chocolate Stikadinho Morango Neugebauer 12,3g
7dacc234-4849-43e8-b40b-93576cf9c3a7|7898919902910|Suco Do Bem de Pêssego Caixa 1l
7dd5c857-da2d-4b19-8b4d-d56d4437ac8e|7896005310373|Suco Pronto Tial 100% Pêssego E Pera 1 L
7de60b52-4167-4289-a860-36c6d9174603|7891125064076|Rum Carta Ouro Bacardí 980ml
7e0188b0-8f76-415a-a25d-a40d7b28b83c|8410702060035|Vinho Tinto Roble Via Albali 750ml
7e091687-3f19-4bd1-ab08-523a025aa234|37000377177|Batata Creme e Cebola Pringles 120g
7e12241c-9edf-4ef3-9bf9-5e6adb1b0b2c|701575371754|Água Sem Gás Mineral Solara 5l
7e19178a-fdc8-42ae-9e4c-a7be6447cbfc|7808725404645|Vinho Branco Chileno La Tierra Rocosa Sauvignon Blanc 750ml
7e2cd91f-46df-45f8-8f20-a3f649a915e2|7794450008084|Vinho Tinto Argentino Alamos Malbec Garrafa 750ml
7e369d8f-eacd-4c1e-b679-3b7fab4b0ff7|7898337980149|Pão Bolinha Recheio Catupiry Zinho 300g
7e59e7f7-51b7-4e22-8798-e7f078a59587|7898235980074|Vinho Lambrusco Branco Igt Anella 750ml
7e67e599-b3f7-43d7-80f1-0c4b4ddc405e|7891050000606|Rum Nacional Montilla Carta Branca 1l
7e8b366b-0aec-40eb-9667-64dc5e5009bc|7896052607129|Refrigerante Laranja-Pera Fys Lata 350ml
7eb97f4f-000c-4039-b06d-a6a6dcde92cd|789284081287|H2oh Limoneto 1,5l
7ed80b56-2c14-48ed-84f7-e9288b565f3b|7898994619512|Gin Arapuru London Dry Gin 750ml
7ede9756-fdce-4e06-9a88-819195110651|7898080666130|Bebida Energética Sabor Cereja Zero Açúcar Baly 2l
7edf7431-5f8b-481a-a654-0fbce80e576c|4001153001018|Conhaque Domus 1 Litro
7ef0e0d5-ac85-48fd-99f7-42e55816b6f9|7894900680522|Refrigerante Sprite Lemon Fresh Zr. 1,5l
7efbe4fb-5c77-4e97-8847-bd2696e9dc12|7898915949193|Cerveja Império Latão 473 Ml
7f02ece0-7767-4d86-8a12-48710023383c|7892840820183|Batata Lays Sensações Frango Grelhado 40g
7f05c9ea-63a2-4747-9903-d7899be79b7b|7898669340086|Cerveja West Coast Backbone 600ml
7f15cdb3-0a22-488d-928e-b579c889bf3d|736532788092|Cachaça Mix Blue 1 Litro
7f16c13a-a496-4930-a2f2-7963eb430916|8054181281583|Vinho Tinto Italiano Rosso Igt Competizione Gaierhof 750ml
7f2feb49-70ef-4fd5-932d-232681da9668|7798039590342|Vinho Argentino Trivento Reserve Malbec Garrafa 750ml
7f39951b-956b-4a71-9148-fd0743e1b12b|7892840816322|Salgadinho de Milho Presunto Elma Chips Fandangos Pacote 105g
7f446032-b062-4ed3-aab8-0cc0850d3866|7896050201336|Água Tônica Ginger St. Pierre 275ml
7f54b7b6-f1cf-44cd-a757-3e48db02e1f9|5000267171470|Whisky Johnnie Walker Gold Label Reserve 18 Anos - 50ml
7f607bfc-5610-4a3a-bbd2-4b41e6a1a618|7804350002157|Vinho Chileno Tinto Reservado Carmenère Santa Carolina 750ml
7f686ed4-5460-4c7d-ae13-492e277fb7cd|7896050201268|Coquetel Spritz Easy Booze Lata 269ml
7f70522d-b1da-42e8-9c05-086ae46fcfc8|7899975802671|Picolé Bombom Garoto 68g
7f756901-6b4a-4086-a26f-2214735a50e2|7622210574312|Refresco para Misturar com Leite Sabor Maça Banana Mamão Tang 125g
7f7eb8b9-26d4-4a7f-9fc1-6d732a6a4819|7896756800147|Espumante Miolo Brut Garrafa 750ml
7f97b78d-c46e-47fb-a287-5a515939d425|7899975800042|Picolé Baton de Chocolate Garoto 45g
7fa0cf94-203d-4808-83c4-3902f9d26f6d|7891149108282|Refrigerante Sukita de Laranja 200ml
7fb0b94b-3337-4cac-b592-1368a863a06e|7892840822507|Salgadinho Pimenta Mexicana Torcida 35g
7fb82f1e-e289-44f0-aad5-40e5a968d033|7804340103260|Vinho Rosé Reserva Tarapacá 750ml
7fc12f42-d5b7-4d26-a8fd-fc77d97f62a2|8054181280067|Vinho Ital.Americo Vespvcci Caber Sauvignon 750ml
7fc92fed-ad55-45c7-8e18-b0af33c4fb2b|631430812378|Bebida Kombucha Sabor Uva Branca Jeyy 300ml
7fd01a16-a391-4fa6-9294-319432b1de86|8437005285552|Vinho Espanhol Esteban Martín Rose 750ml
7ff339ff-8464-4ff5-8b1b-c3828943d6d3|7895144693088|Drops Morango, Uva, Laranja, Melância, Franboesa, Maçã Verde e Citrus Mentos 38g Com16un
7ff5985d-5f70-4ba7-85c4-d0a732bd142b|7898080664990|Energético Baly Morango E Pêssego 250ml
800fa0d4-c9ab-4cda-b408-9551176363b5|7892840819460|Salgadinho de Milho Tik Tok Cheetos 33g
8022a89a-2c7a-4c72-aebc-b73c0b277d35|7892840818395|Salgadinho de Trigo Bacon Torcida Jr. 45g
80273473-b9d1-4894-8567-ba064b1b9d42|8412765505447|Isqueiro Clipper Mini Und
802f43e9-364a-4572-95de-1efd290ae707|7896034300819|Suco Uva Garibaldi Integral 1,5l
80309377-2104-4623-a387-9af62b5be06f|7035542004202|Licor Fino de Laranja Cointreau Garrafa 700ml
803c66d8-b99e-4c80-b777-c8a4d760a865|7896065890396|Água Mineral Sem Gás Minalba 310ml Lata
80416c6d-5d00-4529-ba0c-76dc8e217cf1|7897395040727|Cerveja Pilsen Itaipava Lata 550ml
80443470-4e57-4f99-866a-67f282623196|7892840825317|Salgadinho Sabor Flamin Hot Dinamita Doritos 110g
8044678c-bf9a-4afd-b60a-0b6b55c5949c|7500435127240|Absorvente Always Super Proteção Suave com Abas 8un
804c70d7-b02d-4c7a-b512-4e14a4d74166|7898965716103|Suco de Uva com Hortelã Villa Piva 1l
80523137-db10-47c3-ad48-9d4039140659|7798108833691|Vinho Rosé Callia Alta 750ml
806c7497-617b-4d20-955f-9702c13f27b1|7896045507726|Cerveja Lager Puro Malte Sem Glúten Heineken Ultimate Lata 350ml
8077b274-2860-4251-9d1f-e26e20ee1123|86003841857|Vinho Robert Mondavi Woodbridge White Zinfandel 750ml
808057e9-be62-4eb9-8daf-dcab972e101a|7896000584298|Suco Pronto Maguary Néctar Morango Caixa 1l
80831dba-5ecc-432e-a875-4373964b19ff|8010788007056|Vinho Branco Italiano Villa San Marti Pinot Grigio 750Ml
80848d07-176f-446f-bf81-c3c01503662b|7896023014598|Coquetel Salton Lunae Clericot 750ml
809196ac-5986-48c5-b8e3-bc6e075f13cc|85156875009|Vodka Ketel One Botanical Cucumber & Mint 750ml
809a2f62-de53-4961-8e1e-94a4f96b7472|7896623100622|Suco de Limão Siciliano Xandô 900ml
80bd9719-302d-47f0-acdc-e3e314be7937|7798145140233|Vinho Branco Cobos Felino Chardonnay Garrafa 750ml
80c44b4b-b703-4ee0-9c7f-1e59733f810c|7898005514423|Picolé Maximum Chocolate com Avelã Ster Bom 72g
80cc7ee3-86b9-4701-b1e6-f474fe22e1ba|7896843201017|Refrigerante Bioleve Zero Limão Limão Garrafa 510ml
80ceaa88-6cc0-451a-a005-44f007e44582|7896336800789|Comary Coquetel Alcoólico Composto de Vinho Cantina da Serra 1,5l
80d167e7-9763-4b6e-8f20-cfa1ac4c39ee|7622210598011|Caixa De Chocolate Thank You Milka 110g
80dc237c-cf2c-4f5f-877b-cb992c966df9|7891150094475|Sorvete Chicabon Chocolate com Extrato de Malte Pote 800ml
80efad45-de0a-4594-8a18-aba49af4aa53|7898026321222|Batata Palha Fritop Tradicional 100g
80f2a046-7d10-41e6-bd26-3b0e99848aef|7891991008785|Refrigerante Sem Açúcar Guaraná Antarctica 1,5l
80fea776-4e8a-44ec-8a66-b8aaf02abaab|7898378180768|Suco Pronto Maratá Abacaxi Caixa 1l
810b2e7b-a673-41d9-ab29-0c68139b365a|7898996082253|Gelo Saborizado Coco Leve Melancia 190g
810ba60d-0885-4d76-8ad5-acef41669a29|5601110130134|Vinho Verde Português Lagosta Doc 750ml
81200859-5834-484a-99db-76d18ab3fb24|7892840820251|Salgadinho Calabresa Torcida 38g
8125acad-6beb-45db-8aa8-08d939afcdc7|7898962528532|Cerveja Light Premium Zero Carboidrato e Zero Açúcar Laut 355ml
812bc537-dcc7-4b6e-9977-82c05e416280|7896092503273|Cocktail Askov Frutas Vermelhas 900ml
81359ddb-a88b-4a5a-829c-a3668fdb4c50|7896005303764|Néctar Kids de Cajú Tial 200ml
813fd15c-6c3b-454e-971b-d7885a458742|7898635644354|Tempero Pizzas e Massas Br Spices 30g
81480edb-f88e-4288-897b-459628b32dd2|7896452112094|Espumante Branco Prosecco Casa Perini 750ml
815ce569-54bc-4c6e-b88c-df12734f5a74|8421735002527|Vinho Espanhol Tinto Tempranillo Viña Las Cubas 750ml
815facd2-1372-4d40-9a3a-23f2004b6626|7898994823254|Gin Ginger Easy Booze 269ml
8171f94e-2547-4deb-acbf-834f55dbbe63|7898915949636|Cerveja Império Lager 600ml
8178015e-823d-4d23-90e4-38caac2444bc|7897507404874|Whisky Malte Green Apple Jack James 900ml
817a3d97-bd39-443d-b0b4-bdc81e4eecab|7894900701609|Coca-Cola Zero 600ml
81965f51-2c41-44f4-a226-1925bf07f5ee|7891050003300|Gin Dry Canadense Seagram's 750ml
8197c0d9-8354-40cb-9e2e-5fe4f1e92bc3|7892840218119|Batata Elma Chips Stax Original Tubo 163g
81a8e54f-a1b2-45bc-856b-8777240cb665|7891150088627|Sorvete Inspirações Sabor Cocada Cremosa Kibon 1,3l
81a98030-24f2-47a6-aa57-f4128441ee63|7891991015493|Cerveja Pilsen Original Lata 350ml
81b3700d-d1e0-4df2-9662-ae2c046b27a1|7896756805869|Vinho Branco Chardonnay Vin Bueno 750ml
81bf0ac5-b84c-4578-91c2-a29bde19c179|7892840825058|Salgadinho de Milho Sabor Queijo Fandangos 85g
81bf4a10-a59e-4b25-9997-87b294e86948|7890002707853|Vinho Tinto Reserva Cabernet Sauvignon Foye 750ml
81cc9aeb-a7d3-422b-9f4c-b626222ca5e6|7898953148893|Néctar de Uva 50% Suco FruitZ 900ml
81d4070b-1d59-4337-8c35-fa27d67de283|8002153216415|Vinho Tinto Italiano Le Casine Sangiovese Garrafa 750ml
81edca4f-8033-4616-a0b8-edb0393ad5b8|7899465200956|Energético Vulcano 60ml
81f36d52-7663-4de4-b229-563791746372|7898968764163|Bebida Nude À Base de Aveia Orgânica com Chocolate sem Glúten Zooreta 200ml
81f45a58-414d-41f1-875e-bd9d31f9a6a3|7896806400105|Água Mineral Natural com Gás Imperatriz Garrafa 500ml
81fbc3d3-3c4c-4589-9569-5a20766d6b0b|7791540052446|Vinho Argentino The Grill Master Fan Club Rosé Seco 750ml
820f4071-f041-408c-93a1-fc080450ae5f|7896000598073|Refrigerante de Maça Verde Britvic 220ml
8219db4d-0e7f-44fc-bf6f-74593ed6dfc8|7891125160457|Vodka Natasha 900ml
822386ad-1e61-4d97-a7f8-e26b0d5b0fca|7897123883220|Água Mineral sem Gás Prata 2,5l
8237d0b5-10ec-402a-965b-1f09e19c07f7|7896756805630|Vinho Frisante Branco Suave Somm Lata 269ml
823978c5-c65d-477f-bd78-4bf7db652c7b|7896037918912|Gin Rocks 1l Green Apple
823d77cc-ca16-4dd8-b207-b8751a4de5fd|630941388495|Licor de Banoffee Bardera 500ml
82462d23-1bec-422d-8a36-93084ae52158|7896092502224|Coquetel Baianinha Coco 900ml
824a6e56-64d9-4a6e-b3e1-05b1b599c8f3|7898377660032|Cerveja Pilsen Lokal Lata 350ml
82564d8b-8025-4049-9ad0-4b9b87132936|7898968881136|Picolé Jaca Capelinha 60g
8256cdbb-5a9e-461d-8285-5bfcc1c1978f|3159560595000|Vinho Tinto Rosé D Anjou Calvet Meio Seco 750ml
825cd2ff-fd8f-4991-a566-da0c5477a66e|7891203057501|Miojo Instantâneo Lámen Tradicional Carne Panco 85g
826b6784-d4d0-4f69-8c06-67e2d6f862d1|7892840819620|Salgadinho Sabor Baconzitos Elma Chips 31g
8275f2e9-2fe7-417f-bd15-8b93abb61f62|7614500010310|Chocolate Toblerone Branco Barra 100g
82834258-8ad8-4b8f-b9c9-02badff99a15|3296311152058|Vinho Rosé Cest La Vie Syrah Garrafa 750ml
828cd67f-9994-4f88-b4b1-f7a4a4670a78|7891008121872|Chocolate Ao Leite Recheio Morango Garoto Talento 85g
8295656e-9378-4081-ba51-6ee1e90c0690|7898994315186|Suco de Uva Villa Piva 300 Ml
829be31a-22f0-4581-84f9-6f8b4084f069|3092718602277|Xarope de Melancia Teisseire 700ml
829cca4b-9c0a-45d2-b6f4-2b2340500c56|7804350008272|Vinho Rosé Carolina Reserva Santa Carolina 750ml
82b8a9e8-3e1c-4c4b-8eee-04cb730e0495|7898938890113|Energético Monster Ultra Fiesta Mango Zero Açúcar 473ml
82c038c8-5c55-47fa-b499-03c879c0a76c|618231557370|Gelo Sabor Maracujá Gelo Coko 200ml
82c48aa7-1f03-4889-bd9f-169911593709|8002270536472|Água Mineral com Gás San Pellegrino 505ml
82d46b2e-3039-416c-932e-b5efc7e5295b|896512839760|Energético Monster Juice Khaos 473ml
82d6a3a8-dc68-4c40-ac50-fa669c85456e|7897395032319|Água Mineral Natural Sem Gás Petra Garrafa 1,5l
82e435df-75d0-4c03-8072-5916011cbf90|7898772050179|Kombucha Tangerina C/ Hibisco Gula Fit
82e9e3ff-2885-47a6-a3e1-86334d6ead90|7798085640176|Vinho Branco Cava Negra Chardonnay 2018 Garrafa 750ml
82f82c4a-3613-426f-90fe-7f76df8a30f8|7894900035117|Fanta Laranja 1l com Vasilhame Incluso
830899ca-210e-488b-97db-b94a51fb3800|7804330006717|Vinho Tinto Chileno Santa Rita Cabernet Sauvignon Três Medallas 750ml
830fffe6-aa6c-45b9-a694-7c4f9c28203c|7891121219005|Licor Stock Creme de Cassis Garrafa 720ml
8324fb21-c43e-4a36-85a0-b957105bd3bb|7891141026751|Vinho Saint Germain Frisante Suave 750ml
832cf6df-c5f5-4fbe-89c6-671eea2f03f9|7892840824693|Batata Frita Ondulada Ruffles Original 33g
836c97ed-1bbb-44b4-b234-79eff779d875|7894900031157|Fanta Laranja 310ml
837042f8-638e-4eb0-9ce4-07ed4df9c2ef|7896066761879|Bombom com Recheio Morango Moranguete Bel 9gr
8380a2de-f8ac-4bec-8197-0cd012c571c0|7896002110211|Aguardente Caninha Pirassununga 29 Pet 500ml
838850fd-e844-4658-b328-18710fd70470|53904225|Coca-Cola Zero 200ml
83b429fe-982f-4ca1-b544-6fd078b3dc59|7892840256449|Batata Frita Lisa Clássica Lays 70g
83c2b37e-94dd-44c9-8312-7b822dfe75b1|7897395001438|Bebida Mista Alcoólica Gaseificada Frutas Vermelhas Cabaré Ice Lata 269ml
83d7bf12-821f-457a-8d10-a4f5339ce3d5|7622210411501|Chocolate 5 Star 40g
83d87bb7-7da0-48a4-829b-b1997e6c3a0e|7896092503283|Vodka Askov Kiwi Garrafa 900ml
83eb3ccf-8572-4f48-92f0-279aafa65810|7891121038002|Gin Tônica Sabor Lichia & Maracujá Lata Seagers 269ml
83eb6eab-581c-4da8-89a5-731f38113d5e|7896478800074|Refrigerante Mate Couro Guaraná Zero Garrafa 2 Litros
83f4172a-3f23-4ee5-85f5-e07efe60e33f|3322566217|Vinho Branco Suave Quinta Do Morgado 750ml
8400537a-0f51-4a97-a734-248deac58514|6009638240196|Vinho Branco Africano Collection Chenin Lyngrove 750ml
840db8ba-a779-4c82-a063-4bc6931acd35|7891150073562|Sorvete Kibon Chicabon Zero Açúcar 800ml
843c86e2-e9d3-454b-8479-51b29457c421|7898228200028|Água Mineral Sem Gás Santa Rita 5l
844716f7-2508-47f5-8b6e-348bfe7e1fc7|8026290001932|Vinho Tinto Piuma Salento Primitivo 750ml
845e48e8-498c-4d26-88dc-1f1c47e5c3a2|5942122004243|Licor de Blueberry Saber Elyzia 500ml
848b3c94-7ae3-4489-b45a-e28c26b83301|7898192033448|Bebida de Soja Sufresh Soyos Maracujá Caixa 1l
84a108eb-c359-41e6-93be-2e72dc019253|7897569700013|Água Mineral Sem Gás Lind'Água Garrafa 500ml
84b29d35-b109-4bcc-8925-fd4f04571017|7898931305126|Água Mineral Natural Sem Gás Lev 1,5l
84bacd6d-8434-48a7-91a8-83e5a3d63128|7892840817534|Fandangos Espiga Queijo 37g
84bebc14-b3f5-497d-9f7c-10de9ba89874|7892840822309|Salgadinho Onda Requeijão Elma Chips Cheetos 40g
84c570da-fe0b-4f6a-9aa2-d144f111c462|7622210561848|Bala Mix Gato Bubbaloo 75g
84c82ba2-3214-40fc-9b72-326e81f9d240|7804300121853|Vinho Santa Helena Reservado Chardonnay 750ml
84c88ac3-dc06-40c2-9e21-65ace3ac3670|7898996082277|Gelo Para Drinks Sabor Água de Coco Mini Coco Leve 95g
84de108a-6a09-45e3-a605-00e354ead35b|7896452100565|Vinho Tinto Macaw Demi-Sec Merlot 750ml
84df6cc5-b2c9-43cc-83ef-08a3d554adea|7898605254132|Cerveja Colorado, Appia, 350ml, Lata
84f3b9fa-cf26-4730-946a-5e21be1ab098|7897507404850|Whisky Jack James Melancia 900ml
8508d5b1-ccb7-48ba-b613-4feb72ea0b66|7622210812629|Drops Halls Cereja 28g
850aa118-b8c4-42f4-82f0-e8c68c0a3004|7804320116846|Vinho Chileno Tinto Meio Seco Reservado Cabernet Sauvignon Concha Y Toro 750ml
850d39a6-dcc9-4011-9090-f8ba96e7a4f0|7898923143224|Água Mineral Do Campo com Gás 500ml
851ea5cc-a6fc-4934-865e-4bfa77152bd4|7898967869074|Isqueiro Gti Box 1 Unid
8525efd1-beaa-4438-9945-e1fc261f1980|7892840120214|Salgadinho Sabor Bacon Baconzitos 42g
85299552-91dc-4386-babc-8af9cc404a9b|7898377661060|Cerveja Premium Puro Malte Gold Black Princess Lata 350ml
853ca8ce-96dc-4c2e-b71d-a22369e32f1b|7891141033254|Espumante Aurora Moscatel Sem Álcool 750ml
854089c8-27f8-4c6b-b44d-5ae4572ad6be|7896005310120|Suco Pronto Tial Goiaba Unidade 330ml
85434935-de6f-465d-9bed-2012c007a02a|7892840822804|Salgadinho De Milho Elma Chips Cebolitos Clássicos Pacote 91g
85485891-3ab8-4832-908e-1cce52d06c27|7897877000249|Cachaça Salinas Umburana Garrafa 700ml
8549c8ab-274e-47c1-9663-0da4ed69614d|8410113006547|Vinho Chileno Sauvignon Blanc Finca Negra 750ml
855e81fc-a5ab-4144-8d6c-a1b08a99f966|7896092503535|Vodka Askov Summer Água de Coco Garrafa 900ml
85700470-a202-496a-ab70-14efdb16a7d6|7892840821852|Salgadinho Costela com Limão Torcida 70g
857bb63b-ed42-458c-9a0f-80ff59ca2306|7898966788017|Vinho Rosê Frisante Lovin' 269ml
85a78371-b139-45f6-889f-53dd45047a6a|7804330007653|Vinho Rosé Chileno Santa Rita 3 Medallas 750ml
85b0c390-ac03-41b0-9057-8d279a435dd2|7896336810375|Vodka Ice Sabor Limão Ousadia 275ml
85b49b27-a17a-4767-a612-9b2ea676dc5b|7896213005160|Macarrão Instantâneo Carne Vitarella
85b7d502-4a3c-4a92-b9be-9699feb401e0|751320204677|Gelo Saborizado De Coco
85baafee-a3b8-4d79-908c-115a7e66ee95|7898942055683|Chopp Vinho Bella Roma 473ml
85c62034-720c-44a8-8bcb-7943958f3776|7898649351828|Biscoito de Arroz com Chocolate Ao Leite Fit Food 60g
85c8d78e-be42-4e0d-837a-d9153791016f|7892840823597|Salgadinho de Milho Toque de Pimenta Mexicana Tostitos 260g
85cc490b-61e4-4c79-9a30-2cfc52761f94|7622210570376|Chiclete Trident Xsenses Melancia Mint Sem Açúcar Garrafa 54g
85debed0-c6f4-4f1a-aaad-5310a6f42b02|7896100505643|Suco de Uva Gaseificado Aliança 269ml
85e02441-842e-4925-b96c-bde5b9566faf|619205072431|Gelo Saborizado Para Drink Sabor Maracujá Tio Natas 200ml
85e400dd-1cf1-4737-a7fe-81aa40cc8519|7891991300971|Cerveja Patagonia Ipa One Way 740ml
85e4ae3d-b1df-4630-a9c2-f26fe7d929c7|7897507404256|Cachaça Bananinha Japira 935ml
8614dd43-a20d-4e3f-8f81-10be32dfbf5b|7896002111270|51 Ice Maracujá Vidro 275ml
862419f6-d494-4f35-9582-d7b91cea3a29|7896072922622|Sidra Cereser Spritz 660ml
862af92b-d407-48a9-9e14-b1ad5c4d09ad|7891141039850|Vinho Tinto Desalcoolizado Cabernet Sauvignon Aurora 750ml 0% Álcool
864e06fd-d5f9-43e8-99c6-48645b369007|7798074865252|Vinho Branco Chardonnay Reserva Salentein 750ml
8651a5ca-573f-4653-9f44-77eca4f5064f|7897395040390|Cerveja Pilsen Zero Álcool Itaipava 350ml
86676488-23c9-43aa-a263-90f782800b37|7899975800912|Picolé Laka Chocolate Branco Lacta 68g
8667f832-a17c-4cb7-8dcb-1e47e76c02c6|5601271004930|Vinho Rosé Português Chão do Conde Colhei Garrafa 750ml
8671a2bf-3a27-4a91-b8cb-032a49a72ba8|7897507404386|Canelinha Japira 935ml
867b1404-2c28-4a23-951f-e041e79e4b49|7892401022100|Salgadinho Camarao com Pimenta Torcida 70g
868063c0-76d8-4d52-a67f-61ed9bc25a91|7897507404751|Licor Amaro Sangue De Dragao 700ml
86867c3a-2ec8-4725-b23c-a426d7f5b2f5|631430052446|Eletrólitos Sabor Limonada Tropical Zero Açúcar de Liquidz 1 Sachê
86876f9e-ca7f-49ce-bce5-3028b28bc1b5|8032610317720|Vinho Italiano Codici Puglia Rose 750ml
868ab8be-54a7-4a9c-8ad6-a3ec66d4c68b|7896273100836|Aguardente do Barril Blueberry Garrafa 500ml
868d90ab-fbb5-4f80-b701-ab796989ed58|7798123970197|Vinho Branco Argentino Las Perdices Viogner 750ml
8694b559-dbdf-4df2-9ad4-aea4b19f4b55|7899465201830|Bebida Ice Vodka Sabor Limão Biri Night 375ml
869944b6-e0db-4e0c-aa4d-0f5e1eec526d|7896243500741|Energético Start Super Size Pet 2 Litros
869a6d75-b594-4e0f-b4b7-b24dfa5291d3|7798159947989|Vinho Cordero Piel Lobo Malbec 750ml
869bb574-0437-4f91-87ec-0ab116c491ac|7896756802721|Vinho Brasileiro Almadén Chardonnay 750ml
86b47b71-b421-458a-a30d-870eb45568df|7892840822361|Salgadinho Sweet Chili Doritos 75g
86be50bd-661a-412a-a564-ba678c618213|7898960889277|Chope German Pilsner Walfnger 1l
86c5b54a-6412-493e-9ba7-8f5d146d2cc6|602883060425|Bebida Kombucha Sabor Frutas Vermelhas Pod Lata 310ml
86c8efe3-6aa1-491b-9d0f-63be0b1cc2ef|7891132009237|Refresco em Pó Mid Cajú Sachê 25g
86def70f-c318-4c4c-8c07-918e432354ff|7798123971392|Vinho Tinto Argentino Las Perdices Malbec 750ml
86df8e88-bade-4aaa-94ce-8b454b3004e4|7891025124207|Yopro Iogurte Líquido 30g de Proteínas Morango 500g
86f2ada4-7ffb-4fae-a781-c5924be23ec7|7894900180022|Refrigerante Schweppes Ginger Ale 220 Ml
86faa2b8-fd1e-487e-8d20-1e11f8b71a83|7622210833389|Chocolate Bis Black 100,8g
8701ece9-00e2-41a8-8a1b-ea7ab4b56541|7891091020083|Amendoim Sem Pele Torrado Salgado São Braz 200g
8708363d-ca02-4206-8ca1-9c7cf42d58b1|7891079006009|Macarrão Nissin Espaguete 3 Minutos Embalagem 500gr
87177694-0fb9-475b-8403-69b680917c94|7894900563702|Suco de Laranja Kapo Del Valle 200ml
873a2e4e-0ba6-410c-b74e-0e00716d4abe|7892840811860|Chá Pronto Lipton Garrafa 1,5l
873a2f22-90e7-4f56-bcb5-03211e790007|7892840226015|Snack de Batata Sabor Cheddar Elma Chips Stax 156g
873d6b31-ecb0-4ad3-9a78-ea37f7d67876|7622210573377|Chocolate Ao Leite Lacta 34g
873e989a-42b3-4480-937b-950a48a5ddf7|7892840820190|Torcida Costelinha com Limão 38g
8744d67e-84af-42a8-a097-a45b9e7f3842|7899975802466|Sorvete Sabor Chocolate Tradicional Nestlé Pote 1,5l
875234e6-0506-4e79-972f-65d27e43af4a|7896273100157|Cachaça Janaina Garrafa 965ml
8754eac7-adb2-485d-9537-fc6fc2efba5c|7896024760593|Snack de Batata Churrasco Piraquê 60g
87631331-0ac9-4729-a01e-c0b7722a887f|7898591455025|Bala Fini Tubes Ácido Uva Embalagem 80g
876dfdf2-ad0c-4748-be2d-74473ca46275|7897877000041|Cachaça Lua Nova Garrafa 600ml
87716ee7-c55b-4c09-8344-66ba1263ea13|7891098000040|Chá Matte Tea Leão Natural 40g
8771fbed-557c-4907-8cd2-c8339322ccfd|7891141022852|Bebida Keep Cooler Classic Morango 275ml
8787f330-4085-427a-a096-95f13bcafddb|7891150087323|Gelato Gelartier Morango Com Pedaços 473ml
8795ae8e-f916-4bf3-9794-a6e6e629ceed|7896045505319|Cerveja Amstel Puro Malte 269ml
879ae732-8f3b-4ae5-ac25-b91aafd578e5|7804631228962|Vinho Branco Chileno Sauvi Veroni 750ml
87bc78ff-9d99-4ebf-88aa-230bcd7018f5|7898659620976|Cerveja Albanos Dona Salomé Pilsen 600ml
87d08e08-b72e-4364-836d-7be7d83ee322|7892840820275|Salgadinho Sabor Cebola Torcida Jr. 38g
87d8f5da-b6ca-4a32-9038-d6e05eea206b|7898969801911|Gin Sem Álcool Miden 700ml
87e4d12b-bd32-4871-9027-8a10fc6262aa|7896756804909|Espumante Brut Rosé Almadén Garrafa 750ml
87fecfbe-8b27-43c4-a4bc-cbc0ab3f83ef|7808770200001|Vinho Tinto Chileno Perez Cruz Reserva Cabernet Sauvignon Garrafa 750ml
8807049f-34e7-445a-ba53-d74d6d1bca50|7891515606121|Bacon em Cubo Sadia 140g
8808f2dc-5f62-4338-9983-588e12934ba1|5000281021980|Whisky Glenkinchie 12 Anos Garrafa 750ml
886025ae-8de6-4fea-9c42-5ba8c66653e0|8932180024229|Saquê Jun Daiti Garrafa 670ml + Grátis Copo
88657f35-7e49-44b3-84eb-5a8c0e6bc78c|7792070055143|Azeitona Verde com Caroço Nucete 120g
88726f45-cd8e-4e77-a1b4-1d4a760631fd|7893000043213|Hot Pocket X-Picanha Sadia 145g
8895a7fd-77fc-4f5c-babb-e85a6b78f355|7908228802785|Bala Fini Tubes Azedinhos Tutti Frutti Embalagem 40g
8899211c-7fc4-4424-8921-a5a3844daac0|7898339117048|Licor de Doce de Leite com Chocolate Bem Casado 1l
88a88e73-6e3b-4cc4-b2fb-88e6056588ab|7898635643562|Sal de Parrilla Para Churrasco Uruguaio Br Spices 350g
88a8abdf-095f-4a49-afbf-e28641d7d1e6|7896273100270|Vodka Balablue Garrafa 1l
88b35896-9085-4d8a-9558-6d8c12eb807a|7896855904128|Cooler Pêssego Tinto Pérgola 750ml
88e685f8-9b73-4cbc-9107-5d6a423fafee|7804330321209|Vinho Branco Chileno 120 Santa Rita Sauvignon Blanc Garrafa 750ml
88ec78f7-81ea-4b45-97f6-2ca47dfa3112|7891000276563|Chocolate Nestlé Alpino Black Top Barra 90g
88f23d39-304c-454c-8613-be5cfa0047cb|7891025115656|Bebida Láctea Uht Chocolate 15g Proteínas Yopro 250ml
8905a5ba-9f0b-4505-a6ca-54b54b83871b|7898649351385|Salgadinho Frontera Tortilla Chips Sabor Queijo 125g
89249b77-2799-4d4c-b41b-6e2e316893f6|7896859100595|Suco Concentrado Imbiara Maracujá Garrafa 980ml
89382038-c2cc-41d2-8086-4044b3532c83|7898968881181|Picolé Limão Capelinha 60g
894e6009-7c17-40a5-8a5e-690c47672242|5010103261609|Gin Special Dry Gilbeys 700ml
8974e40e-ec4e-4f4b-b51a-794514a8cb30|7896756800888|Vinho Miolo Seleção Rosé 750ml
8976b582-456e-4b10-8c43-575547664866|7896062801067|Água Mineral com Gás São Lourenço 1,26l
8979b6da-a9e8-4e21-b6c8-3c67668c0f2c|7896045503414|Cerveja Kaiser Pilsen 473ml
8979fc39-9c11-441a-863d-90777fcf4523|7891050002198|Vodka Orloff Garrafa 600ml
89983f47-2f5b-4732-aa52-186eae2af4d2|7896756801182|Espumante Miolo Brut Rosé Cuvée Tradition Garrafa 750ml
89a3094a-5130-491f-a041-02336e9ca202|7898669340130|Cerveja Irish Red Backbone 600ml
89a5692b-461a-430f-a6c5-d352217ae1bb|7896005310038|Néctar Tial Tangerina Caixa 1 Litro
89b8d4dc-0d5b-4571-9653-595feff22257|7898079006916|Preservativo Sabor Morango Prudence 3un
89c301f8-a1ab-4f6a-8725-2b26032d2894|751320695031|Cerveja Pilsen Yahu Cervejaria Rio Negro 500ml
89d4f670-40ec-4bfd-809e-363938783652|7898994315193|Suco de Maça Integral Villa Piva 1l
89dc71a5-2cb1-4adf-86d7-5586d0e769ba|7896356600772|Vinho Jurupinga Branco Dinalle 975ml
89e2b881-c04b-4dd7-b2a4-9d3e6e2117a3|7898164662041|Suco Del Valle Mais Néctar Abacaxi 1l
89f080a6-97c1-4bfc-884e-a818855cf2b3|78980806639001|Gin London Dry Intencion 900ml
8a009861-0b10-47e3-94b5-c439a52adf81|7891079011775|Miojo Nissin Lámen Picanha 85g
8a19aed7-3d01-4132-93eb-1139f111fdc3|5602807700043|Vinho Português Branco Monte da Castinha 750ml
8a2fe082-b247-441d-ace9-ecafb8148874|7894904575374|Kibe Seara 500g
8a307694-91e0-4e79-b497-a6fdc0da95aa|SM00201066530|Heineken 600ml Retornável Troca de Vasilhame Obrigatória
8a33c916-2300-4d56-aba5-e317fcb06522|7896452104624|Vinho Tinto Tannat Casa Perini 750ml
8a3cdc55-97c1-4672-a66d-938a21986f1c|7898080666161|Bebida Energética Sabor Azulzinho Tutti-Fruti Edição Limitada Baly 2l
8a5f9026-83c0-4ce9-ae3e-1a4299de2682|7896008015305|Água Mineral sem Gás Lindoya 1,5l
8a685381-02f7-499f-b97d-3e3d4a771d3f|7622300200237|Chocolate Barra Alpine Milk Milka 250g
8a9638ee-1361-4b5b-a6d9-7531fa315498|7898693600002|Cerveja Slod Amber Lager 600ml
8a970c19-1509-4481-be82-73b17fe2573b|5604424108011|Vinho Tinto Quinta de Bons-Ventos Península de Lisboa 750ml
8a9d4fb0-6ba1-4a8d-b3bc-8243212db5c9|7898557010077|Chips de Mandioca E Batata-Doce Roots To Go
8ac9bc6a-d6ef-4f76-b01e-ef52d070c096|7898651400705|Chá Verde Zero Açúcar Turma da Mônica Jabuticaba Yaí 200ml
8ad185ba-2cf9-489f-8cbb-9d7366daab51|7895144693064|Bala Drops Stick Frutas Vermelhas Mentos 38g
8ad74331-7383-47e4-b4b7-ade45cb280ef|7891136051027|Campari 900ml
8ae8ddea-7407-4410-b18e-593196f1831c|SM00201063917|Refrigerante Kuat Guaraná 1l Retornável Troca de Vasilhame Obrigatória
8ae98199-5c7e-4d38-922a-9da03962542e|7892840820237|Salgadinho Torcida Sabor Bacon Elma Chips 45g
8b1be8e4-b585-4c5b-83a3-123faff56fb8|5000267165806|Whisky Johnnie Walker 18 Years Old Garrafa 750ml
8b2aab21-2c29-4c13-b0c8-3179c65df661|5601096208308|Vinho Verde Casal Garcia 750ml
8b33eaee-ff70-4913-835b-c345ff0075cb|7896273100805|Coquetel Do Barril Limão Garrafa 500ml
8b350053-1092-4ca6-ba1b-8bf35081555c|7891150100862|Magnum Bombom Branco 164g
8b3d6f2e-98cf-495d-82bb-83c19f1250fc|5604424251113|Vinho Branco Português Azulejo Leve 750ml
8b5d3f46-e30c-4386-97e3-d803912d150f|5000291021925|Gin Ten Tanqueray 750ml
8b647163-cfd5-4299-86b6-2e6c25ecdbfb|7898192030195|Suco Pronto Sufresh Maracujá Embalagem 330ml
8b7ed55a-087b-4dc4-ae2f-cdd24607056a|700083376718|Suco Natural Sabor Laranja Paulista 900ml
8b81f21d-a55b-40ed-b1d1-87ca25571abb|5000267025575|Whisky Johnnie Walker Black Garrafa 50ml
8b8cf5fa-d130-41a9-8e68-342e89aeff56|7790717000853|Vinho Argentino Tinto Seco Bonarda Mendoza Gran Dante 750ml
8ba59b02-0dbc-43e9-8bf0-b6dc6dbde5e0|7898939469387|Cachaça Extra Cabaré Premium Garrafa 700ml
8bb62972-e7cc-4763-b9dd-7314799b412b|7894900184808|Drink Pronto Schweppes Gin Tônica Intense 269ml
8bb95acd-0208-4a64-93cd-95213b2a7e1b|7896058500721|Amendoim Dori Chocolate Pacote 70g
8bccf566-2623-4cf7-80b5-3d1f1d5fd841|7896537500266|Água Mineral com Gás Pedra Azul 1,5l
8bcdd925-f47d-48af-85d4-5e8ce17606df|7896023085949|Espumante Bra Salton Reserva Ouro Brut 750ml
8bd03078-1a4f-41ff-a321-73deb2d08068|7898906925465|Cachaça Sabor Canela Matuta Fire & Fresh 1l
8bd36122-4e95-42ea-9204-8b09f5094b15|3092719700392|Xarope de Manga Teisseire 700ml
8bef94c6-57d0-4306-b61f-b87beb640aee|7898939126044|Água Mineral Fonte da Lomba Sem Gás 510ml
8bf44e1c-6d0a-47a1-8024-9fc666aff466|7891141026614|Vinho Tinto Brasileiro Marcus James Pinot Noir Garrafa 750ml
8bfc022a-ca8b-43d3-b13e-e0667eeccb49|17891991297424|Spaten 350ml
8c0bbbc7-0a7b-463b-86ee-605cbb48dcba|7895144207582|Bala Mastigável Blueberry Fruit-Tella 40g
8c0c79d5-39d5-4061-806e-ff6827d2ebf9|7891991305952|Energetico Fusion 2l S/ Gelo
8c100c54-347c-46b7-b3e7-857feabb74bf|7804670770187|Vinho Chileno Foye Reserva Carmenere Tinto Seco 750ml
8c118f74-d3d0-4cf9-927d-6f21513db944|7896273100720|Vodka Balalaika Fruits Blueberry Garrafa 1l
8c37a3c6-1b63-4918-8987-b3fdcf7a39db|7898994720959|Vodka Yvy 750ml
8c39ac62-4a07-440e-8cda-04e4580d08d3|7896245710230|Batata Crony Original 76G
8c3e4bcd-f5a0-4237-b7e9-7ce6231668f0|7892840822439|Salgadinho de Milho Sabor Sweet Chili Doritos 37g
8c43d7a4-ccb9-46f5-bd17-270bb574ee27|7898080640529|Leite Condensado Italac Semidesnatado 270g
8c540108-645d-403f-a8cc-f759bafd2736|7896221400087|Salgadinho Kro Queijo Embalagem 100g
8c5aba1b-7a59-41d2-a642-a7e83a03d540|7898064011727|Bebida Láctea 15g de Proteína Sabor Coco Com Tapioca Zero Lactose Yobem 250ml
8c5bbff3-0120-4ca4-a8e7-497070701c5b|7894900536027|Água Mineral Natural Belágua Garrafa 1,5l
8c5fed63-d413-4ce2-a197-3c51cc96567a|7898224395865|Chocolate Ovo Menina Kinder 40g
8c7b95aa-e880-46bb-b5c5-30d69fa96c88|5600391234739|Vinho Branco Português Descobridores Atlântico Alentejo Seco 750ml
8c7dd0a6-619f-4c1d-a0ba-9f9f3eedb29c|7896045507566|Cerveja Pilsen Premium Sem Glúten Sol Lata Sleek 350ml
8c7ed876-c9de-494f-9b62-d97628aa4237|7898929988980|Cerveja Verano Puro Malte Ale Wals 600ml
8c96d003-d30e-48c8-bce5-bbf877bce19c|7896436101427|Refrigerante Guaraná Fruki Garrafa 1,5l
8c982879-a689-472a-a5f9-d65ee08df1d8|7892840822514|Salgadinho Cheetos Lua Parmesão 95g
8ca04a35-ef85-433a-8030-fe3e8c7d70e1|7898172660190|Cachaça Ouro Jamel Garrafa 900ml
8cb69ef9-3baf-4585-8101-aec17d591e68|7896034302929|Espumante Ice Rosé sem Álcool 0,0% Garibaldi 750ml
8cbe23ae-9137-4d35-8416-64b37a6be173|8000254000926|Vinho Branco Italiano Settesoli Pinot Grigio Garrafa 750ml
8cc3876b-5316-4da5-8e76-0a1feea1afaf|7892840816940|Salgadinho de Trigo Pastel de Carne Torcida Petisco de Boteco 70g
8cd1f385-2796-4cd2-938e-ab5f1f76a68a|7622210369444|Barra de Chocolate Ao Leite Milka Bubbly 90g
8cf66bd8-82ef-4e54-a4fd-b305e02b74da|7891150087194|Pote Kibon Unicórnio 800ml
8cfefc27-7f8b-4ade-a29d-e7885115419b|7891203057525|Miojo Instantâneo Panco Lámen Tradicional Galinha Capira 85g
8d0fbcfb-dc17-42b8-817b-ddb8e5622c68|7896780900615|Vinho Brasileiro Tinto Seco Canção 750ml
8d139e37-3adf-4e36-9467-142ca426b5af|7891991002646|Refrigerante Guaraná Antarctica Garrafa 600ml
8d15b504-13a5-430e-afd7-141ef1d34061|8003295010572|Vinho Italiano Puglia Negroamaro Primitivo Why Not 750ml
8d2ebf63-36b5-4977-b53e-27ff2dd0725d|7894900184204|Drink Pronto Schweppes Mixed Vodka Citrus Vd 250ml
8d2efc97-f4a3-4b50-9f2a-64df1553cb07|8054181282207|Vinho Esp Oro Del Toro 750Ml Airen Macabeo
8d338bde-adf9-49bb-9987-86ca83bac3f4|7891515775636|Mortadela Perdigão Tradicional 200g
8d384d79-7b62-4db6-86bb-e1d7ef355058|2800046895107|Gordons 750ml
8d4ee113-8d9d-4a9f-ac18-e60f1b29e670|8410036808990|Espumante Freixenet Premium Cava Rose 750ml
8d57ee6c-e368-4ab1-9141-f4c091b5fba3|7898386200106|Água Mineral Sem Gás Frescca 1,5l
8d5fe392-45ef-4db2-bbfd-6b8054b1f791|7794450090096|Vinho Argentino Dv Catena Malbec Malbec 750ml
8d8b6b33-5354-442a-9fe7-18382e719b4d|3661710017701|Vinho Francês Piscine 750Ml Rouge
8d9381d4-d8fd-430e-bf3e-8c60955efde3|7892840816919|Salgadinho Sabor Queijo Torcida 60g
8d952a5b-66d2-467c-9fe9-29e8a2cf4f97|7898280620574|Saquê Tokyo 750ml
8dafb707-0c2a-40ab-af77-1529aada026d|7896023016677|Frisante Lunae Sangria Salton 750ml
8dc4612e-7cb9-4465-aa47-c6dc0fc10107|7892840820701|Isotonico Gatorade Zero Calorias Blue Pet 350ml
8dc69c30-3f32-4231-9968-926eee517914|618341124790|Gelo Saborizado Morango Gelaaí 185g
8de6d2b5-13b0-4b61-8bf8-4306aeff9a91|5601954000709|Vinho Branco Português Miranda D.O.C. Garrafa 750ml
8de7116a-e1cf-40dd-972d-761543a9068c|7896855902117|Espumante Branco Brut Zanotto 750ml
8dea6484-459b-4f3b-98b3-30c5a95642ea|7896092504884|Vodka Askov Fun Limão Garrafa 500ml
8df1b1af-297c-4393-aede-df5f4f8c556e|7899916918959|Suco de Laranja Refrigerado Natural One 1.7l
8dfed722-3b31-4ab5-b3ea-c35c9912deaf|7898925943075|Cerveja Demoisellle Colorado 600ml
8e051322-76e3-42d2-b424-457cdd7a2c32|7898953148046|Suco de Laranja Prats 1,7l
8e081a69-d74b-40bc-b79e-878264528b7c|7898377663071|Cerveja Puro Malte Sem Glúten Petra Ultra Garrafa 275ml
8e159960-94a2-4b3a-a359-d5a1b9f0629c|7898965716110|Suco Villa Piva Tangerina Capim Cidr 1l
8e311af6-9daf-437a-b61f-1688375ccf93|7892840816742|Batata Ruffles Cebola e Salsa 37g
8e5a5543-ed8c-48ce-9168-304c4d081839|7891991306461|Cerveja Puro Malte Pure Gold Sem Glúten Stella Artois 269ml
8e5b8875-302e-4ce6-852a-14918c3f9bd9|7896623100660|Suco Xandô Limonada Siciliana 300ml
8e62bdca-31e5-47db-8fe5-7e4021d623c4|7898626316079|Kit Espumante Chileno Branco Reservado Brut Carolina 750ml + Taça Acrílico
8e793306-cb51-43ad-9315-39e9f7aefc85|7898738660084|Cerveja Pilsen Império 355ml
8e7ed03c-3b07-4c91-aa01-2c5ad666a492|7899970402876|Chocolate Ovomaltine Hersheys 77g
8e83862a-b16f-4ed7-a2cf-bfb8c96fe909|7791203003372|Vinho Branco Finca Torrontés La Linda 750ml
8e98cb49-2ce0-4fb7-8a75-fd634dbc98bc|7892840802707|Refrigerante Pepsi Garrafa 2,5l
8e9c5393-260d-40d4-8973-fc090fef7895|7891066015441|Macarrão Instantâneo Yakissoba Frango Original U.F.O.. Nissin 93g
8e9e9b9f-05ec-48df-9b3f-c14282fc34e9|7892840819385|Salgadinho de Milho Dinamita Spicy Cheese Doritos Pacote 84g
8e9fcba2-bcd0-41af-8310-58ea1d912048|40232874871|Água Mineral sem Gás Águas da Amazônia 500ml
8eb1e469-4b60-481c-9809-450a6007d13c|7898233890054|Água Mineral Sem Gás Santa Clara 1,5l
8eb27148-da60-4422-84b9-8c817e59a63b|7808725400142|Vinho Tinto Ventisqueiro Reserva Merlot Garrafa 750ml
8ebe54c3-364d-47a4-bccc-056f8782403d|7898968881099|Picolé Sabor Cupuacu Capelin 60g
8ec469b9-5a67-4f8e-97b6-67825005fd02|7790717153771|Vinho Argentino Branco Seco Blend de Blancas Mendoza Novecento 750ml
8edabeb6-63ff-4da3-890b-e7873a465b8d|7898062740490|Picolé Mega Imperador Chocolate 70g
8eef4b7c-ccf1-4c30-a205-12945612bb8a|7898341430777|Suco Del Valle Light Uva Tetra Pak 1lt Néctar
8efeb50c-9746-4aa0-9326-956d775f82a7|7898968881020|Picolé Caja Capelinha 60g
8f000c59-410b-4ae1-a088-15d0cda91418|7898953148169|Suco Pronto Laranja Integral Prats 900ml
8f1f5d2d-4dc6-4243-b75e-dee3370f4aa8|7898961748948|Cerveja Magic Trap Hocus Pocus 350ml
8f296e8e-5bdc-4544-bce0-c658f171763f|7898994315179|Suco Pronto Villa Piva Uva Integral Garrafa 1l
8f2c3389-2cdc-4344-85cb-6228fc02e001|7898303140041|Água Mineral sem Gás Goya 1,5 Litro
8f31a062-a054-41c1-a08e-3dcb8f00f58d|7896581307712|Lasanha Congelada Pif Paf Bolonhesa Embalagem 600g
8f747170-7014-4d5c-84fc-671007f1eb13|7896071019453|Macarrão Instantâneo Galinha Caipira Sandella 85g
8f871acc-5860-4078-82d1-1d17f1532583|7891991301855|Cerveja Patagonia Bohemian Pilsener 350ml Lata
8f938795-0cbc-4e77-b709-c37778565120|7897520812823|Água Mineral Com Gás Lebrinha 500ml
8fd2b644-4657-4011-b6d4-1cec168f225b|7896045110636|Bebida Láctea Cappuccino Power Whey 15g Doce de Leite 3 Corações 250ml
8ff17711-6dc7-40d4-8cc2-f37aacab2c77|7896085087158|Biscoito Tortinhas Crostata Sabor Chocolate Branco com Geléia de Limão Siciliano Adria 80g
9008740a-59f6-46ed-951d-cefce64722bc|5660020653621|Vinho Tinto Suave Galiotto 1l
90088f96-4492-4e9b-94b6-6ddd30bb0302|8054181282054|Vinho Tinto Italiano Rosso Americo Vespucci 750ml
900af6f4-bd61-4410-b012-23735f8ed1a7|5000196001640|Whisky Black & White 1l
900b86d1-aba1-487e-a6e7-a5ed48425250|7891149104109|Cerveja Brahma Chopp 550ml
901f5df6-ebad-42a1-9963-3da476f5439c|7894900184907|Drink Pronto Schweppes Mixed Maracujá Vodka Fusion Lata 269ml
9024be94-d9c1-4a60-a0a6-b52e2b9d7036|7898367983615|Cerveja Eisenbahn Pilsen Puro Malte Garrafa 600ml com Vasilhame Incluso
9035ad9d-773a-4b15-8c75-b5a7550e7de1|7896520021334|Néctar Pronto La Fruit Maracujá Caixa 1l
9047a25f-dd0f-4120-867f-7de59d444575|7899975800509|Sorvete Sabor Baunilha Sandwich Oreo 81g
9048a944-b63a-4f05-8373-887e293c45ac|7898929988218|Cerveja Trippel Wals 375ml
908f84d0-4983-4bf0-8c19-5ae68163faa2|7892840815936|Salgadinho de Milho Sabor Sweet Chili Doritos 84g
9099c653-547c-41cd-8452-63405cd08b71|7898953842289|Gin Orgânico Vitória Régia Rosé 750ml
909b234e-3292-4876-b2ff-243dc9491562|7896607100372|Cachaça Pitú Garrafa 600ml
90ac1a42-2c78-4a0d-8e17-d9212a67cada|7896371002094|Refrigerante Zero Coca Cola 250ml
90c9bd1d-535c-4cc6-8be2-9341cee012a3|7898036493575|Sorvete Sabor Creme Jundiá 1,5 Litros
90cfa9ed-9607-4c7c-b47b-edda27217406|40141577146|Licor de Alfajor Bardera 500ml
90d54aef-517a-4880-9184-4559fc236c90|7804320985633|Vinho Tinto Merlot Casillero Del Diablo Concha Y Toro 750ml
90e0d3e2-b610-4848-baf9-f99e71c8fb3b|7896579310809|Água Mineral Água Crim 350ml
9100b179-1172-4070-a047-4437675ef182|7892840818319|Batata Palha Tradicional Elma Chips 110g
910368a0-320d-4475-9b12-3c76212cbedf|7898694491357|Cerveja Puro Malte Praya 350ml
91051d6c-8bc6-42c3-8e11-c943c827eb68|7804315000570|Vinho Tinto Undurraga Cabernet Sauvignon Syrah Aliwen 750ml
9122b6d7-27ba-4fe6-af44-652b91eca497|7892840822774|Salgadinho Bacon Elma Chips Baconzitos 86g
91288349-553f-4141-8ed2-81866d3e57fc|8054181281118|Vinho San Floriano Sangiovese Toscana Igt 750ml
9167eeef-3064-4f2d-9531-d12e026f02da|7896005800140|Cappuccino Classic 3 Corações 400g
916efb14-346e-47f7-b819-70a149e81045|7896756800086|Vinho Miolo Reserva Tinto Seco Cabernet Sauvignon 750 Ml
91747893-4f73-42a9-a7a3-68a4579ebc52|7891121154009|Gin Dry Seagers 1l
918c3ae1-2967-4aad-978e-ea7dfd8d482a|7896037916338|Whisky Black Stone 1l
919d5204-e7e7-405d-98fa-1da6d5a7c852|7897507404522|Beb Alc Cajuzinho Japira 935Ml
91a912e2-10b9-4cd4-bc33-3f8b348684be|7898915949674|Império Lager 350ml
91bebc4b-b060-401d-bbdf-6324ce5cec92|7896050201749|Hydro Protein Limão Moving 500ml
91c9a1a5-2c2b-46bc-b661-8eb857ff62a5|7891515556341|Sanduíche Hot Pocket X-Burguer Barbecue Sadia 145g
91d9c878-f366-4fe8-adb0-f87eeeb48fd4|7891991305655|Energético Fusion 473ml
91e1313a-5a75-4a4c-a90d-47e5c6182321|7790577001663|Vinho Tinto Argentino Rutini Cabernet Sauvignon e Malbec Garrafa 750ml
91e3963c-8ee9-4919-8391-3832c49faff9|7896072922431|Sidra Cereser Edição Limitada 660ml
91eacb98-e273-4b02-8975-5618753980b9|7898687610222|Açaí com Cupuaçu Nuty 1l
91f12051-9900-4720-b899-0795732095d5|7791203000913|Vinho Branco Argentino La Linda Viognier Garrafa 750ml
92092cd8-552a-4de5-91af-7bd8be13e2f5|5601356013611|Vinho Tinto Longitude Alentejano 750ml
920d531f-e069-4db7-b3a6-7b2c7b888e7b|7896756800116|Vinho Miolo Reserva Chardonnay 750ml
9210d34d-4f5a-47da-90b7-45addd1abdf1|7894900094008|Fanta Guaraná Zero 350ml
9215a3f7-8b22-4a96-8a30-c287f8a812ac|3179730011147|Água Mineral com Gás Perrier Garrafa 750ml
921dc704-c83f-4007-a0e7-cf059224ebce|7896452104358|Vinho Arbo Cabernet Sauvignon Merlot Tinto Assemblage 750ml
921f2bd7-8181-4742-9df2-07b00768962f|7808725406724|Vinho Chileno Chilano Moscato Branco Suave 750ml
9228042d-0134-4757-b9ad-2b8e7a48c249|7908782500110|Toalha Papel Absoluto Multiuso 120fls 2un
92319154-77a4-4949-8f5b-e9ebbfe845b8|7898925943716|Cerveja Vixnu Colorado 600ml
9241723c-a1d4-4301-ad54-951ce6670c92|3159560603811|Vinho Branco Francês Calvet Sauvignon Blanc Garrafa 750ml
92426e0a-2f4b-4d5a-a2b7-e18b65b238e9|7898968721036|Cerveja All In Farra 350ml
92428b51-40ba-4676-bb04-95cebbee8f1e|7891991305969|Energetico Fusion 2L Trop
92568a99-96da-4cb5-8653-bb84324626da|7891991306188|Beats Tropical Long Neck 269ml
926b1617-0948-40ba-a040-5b38da67394a|7898927281908|Pão de Queijo Chipa Congelado Massa Tung Pacote 1kg
92959d38-dda5-494c-b403-41ebb532ddac|7898659620068|Cerveja Albanos Amber Lager 600ml
92b7b797-4537-4228-8d8b-5bfcacb8c13a|5000299626009|Whisky Chivas Regal 12 Anos 750ml
92b92732-e841-4971-934f-3ae587f10ec3|7898080666185|Energético Maçã-Verde Zero Açúcar Baly 1l
92d8314b-6aa1-4162-b5b1-7b4303503f60|7891098000156|Chá Leão Capim Cidreira 10g
92f94226-0e73-4013-889c-b695ed7754ed|7891000368572|Chocolate Nestlé Classic Meio Amargo 80g
9309522a-279b-4c6f-8c6e-b4199447cb3f|7891991306485|Cerveja Stella Artois Pure Gold 350ml Lata Sleek
931c4bc9-0d73-4f98-82bd-94f74f58254b|7898382960370|Cachaça Sagatiba Cristalina Garrafa 700ml
931ca005-7776-4bba-8a51-fdf086d27829|5000265101042|Whisky White Horse Garrafa 500ml
9327a84c-b757-441b-bccb-ad0cc03e1a91|7804320131344|Vinho Chi. Casillero Del Diablo Rosé 750ml
932f79d9-5fd9-4c51-873a-a1873f1761c7|7804644589623|Vinho Cobrero Reserva Pinot Noir Tinto 750ml
9346faf7-9ee4-4f1d-8550-22c6ff6d9b97|7898255980436|Cachaça Prata Saliníssima 670ml
93860b30-90b5-4448-b9aa-1c53fb206aa4|7790314076251|Vinho Tinto Seco Mov 750Ml
939b5d6b-f206-42ca-ae74-d8e3712ce5df|7790717000730|Vinho Tinto Argentino Malbec Legado Dante Robino 750ml
939d0ebe-60bc-4225-afe1-67304643fd38|7897344800426|Água Mineral Midas com Gás Pet 500ml
939d98d9-03cc-4cdf-a56e-e8b174c41a62|7891991307376|Beats Red Mix Pet Skol Beats 1Lt
93a10976-960c-4814-80e9-9ba24382bb5c|7893218003733|Vodka Smirnoff Infusions Passion Fruit e Jasmine 998ml
93e6b3ae-4d18-4685-b078-767ed2d6fe46|7790240072150|Vinho Trapiche Vineyards Cabernet Sauvignon 750ml
93f1b73d-d2df-4fbc-bcf5-f7f1963ede36|7896072911251|Espumante Chuva de Prata Branco Embalagem 660ml
93fcfd82-ae79-4a72-9971-12f835e316ac|7890261005776|Bebida Smirnoff Ice 275ml
94002832-462b-4820-9235-1b3e9a1608fc|7891991000819|Refrigerante Limonada Antarctica Zero Soda 350ml
9403cb0e-a861-490f-a18d-72fcf40dc39e|736532573964|Bebida Láctea Chocolate com Whey Sem Lactose + Mu 250ml
940dbe35-7b40-4989-88f0-27db7ce8ca0d|7896294611502|Água Mineral Sem Gás Dias D'Avila 1,5l
94137187-942b-41d8-b1af-4693ce05f598|7898956624073|Água Mineral da Montanha Com Gás 1,5l
94384274-936e-4382-8289-246818b956f2|7898965716325|Suco Tomate Villa Piva 1l
94450361-0871-4555-98c0-8196d3cfb718|7804340808011|Vinho Chileno Tinto Tarapaca Consecha Carbernet 750ml
9475aeb7-a971-418c-967f-02dbb89c49bc|7804414011132|Vinho Tinto Chileno Loma Negra Pinot Noir Garrafa 750ml
947c6171-2574-4e84-8f97-451dc4c65ffe|7804340808028|Vinho Chileno Cosecha Tarapaca Sauvignon Blanc Garrafa 750ml
94855160-860b-4b01-bac5-8d0dc22d8e4c|7897184000017|Refrigerante Guaraná Mineiro 2l
94870c98-dddf-4d64-aa35-79e736e6ddfe|5000267134338|Whisky Green Label 15 Anos Johnnie Walker 750ml
948e1b90-74af-4905-87a8-fcd04b6c53d8|7898014670042|Água Mineral Helios Embalagem 510ml
948f3877-b11e-48cc-9fa4-b7508df73ad5|7899970402913|Chocolate Ao Leite Extra Cremoso Hersheys 82g
94996531-2680-429b-805f-5a6dbc237694|7730135000141|Vinho Tannat Merlot Tinto Don Pascual 750ml
94abc947-62ef-4160-b323-aa429b4cbf6a|7898931305119|Água Mineral Leve Sem Gás 500ml
94b45474-9a81-44e8-9259-331899555fb8|7891991004107|Refrigerante Guaraná Baré Garrafa 2l
94b56d11-1e0e-4a2d-aa0e-87006c2b8f8d|7898908439311|Amendoim Japonês Do Sítio Embalagem 500g
94b61f69-368c-420f-8f13-3bb383784d8c|7897240900862|Refrigerante de Cajuína São Geraldo 200ml
94bfb8f5-bcb4-4a9e-886b-a9abd985902f|7891203057518|Macarrão Instantâneo Panco Lámen Galinha Tradicional 85g
94cb23bf-5ab0-4b72-acc2-78cda7640353|7896756806453|Espumante Brut Branco Maravi 750ml
94dde7ae-6c3b-4dd4-b1aa-f9849cacc93e|7896023080043|Vinho Salton Classic Cabernet Franc 750ml
94fe767b-36d6-4f17-84bb-a286a9dbceba|7898953148831|Suco de Laranja Adoçado Fruitz 900ml
9501a328-ed69-4e3f-938a-55333586f6eb|7312040350117|Vodka Absolut Vanilla 750ml
9506dcde-2ad9-4d88-b0dd-7c92011e7cb4|7804320755205|Vinho Branco Chileno Doce Reservado Spritzer Concha Y Toro Moscato 750ml
951349b8-402e-4081-b2cc-280b71c1be2d|7892840814540|Salgadinho Sabor Queijo Nacho Doritos 120g
95154dfd-57a0-4fe3-b1c5-f9c332d4ce8c|7896045507054|Amstel 355ml
95180d7c-4e5d-4fa6-84f1-110b53ec7612|7898970731320|Gelo Sabor Limão E Framboesa Beats Red Mix Coco Leve 190g
9521f852-603d-442b-9389-c17220c37fe2|3049610004111|Champagne Veuve Clicquot Brut 750ml
9555f7ce-385d-4e89-a6fd-7e9005490efa|5060407231976|Vinho Português a Lenda Varietal Tinto 750ml
9557f4f5-af40-4c9f-9f9e-66b9b4bd8168|19900085|Lamen Nissin Trad Galinha 85g
95615f6a-e143-45b8-8fde-e939e585b094|630941853306|Vibra Vanfall Maracujá 355ml
956b7084-6dad-4135-b5b1-bb5fe14f365e|7891098002044|Chá de Camomila, Cidreira e Maracujá Leão 24g 15un
957deb38-cf08-485a-8ec1-a19b38d2f1cf|7891999005830|Queijo Brie Vigor 120g
958bf158-b754-45c5-9cea-a25f0097eff2|7892840817930|Salgadinho Sweet Chilli Doritos 140g
95915ad2-95da-4d17-8299-5bc4309d9278|7798081661939|Vinho Gato Negro Malbec 750ml
959c556f-2a45-4e0f-b8df-2a2158f4d2cd|7891515598259|Mortadela Defumada Fatiada Sadia 180g
959d5ed9-7f04-4fe5-9e5f-466bdc3a2b89|7898961457352|Espumante Joy Rosé Brut Veroni 750ml
95ae77ce-e947-40a1-94c5-ed671793caf4|7804320746555|Vinho Tinto Chileno Red Blend Casillero Del Diablo 750ml
95b8fb1d-4d3a-47ea-800b-8168ac4be9fd|9002490250270|Energético de Pitaya Red Bull 250ml
95fac264-5af9-4760-9912-13edb554fe3c|5000267024011|Whisky Escocês Johnnie Walker Black Label 12 Anos 750ml
95fd5618-4d25-4e59-bed4-855e7fc81b56|7896931611346|Vinho Campo Largo Tinto Suave 750ml
96020f7b-5e01-481c-a9e0-0f3eefb9c68a|7897240900114|Refrigerante de Cajú São Geraldo Garrafa 1l
9618d39c-7cf9-47c0-9533-91a7eb43bb9d|7809585503646|Vinho Branco Sauvignon Las Colinas 750ml
961d326d-33c4-4415-b45c-60d60f348ac0|7894900061154|Sprite Sem Açúcar 310ml
96202104-d7de-418b-ae4b-4d3dd9859e6a|609963064779|Cerveja Forrozeiro Cream Ale Vierbrauer 350ml
9628644e-a47f-4087-bc97-101462b3d5d4|3000053752236|Bebida Proteica Sabor Chocolate YoPRO 15g 250ml Gelada
964f204a-af89-4149-8e33-ce885fd8cee0|7896024760135|Biscoito Recheado Piraquê Goiabinha 75g
96533aa0-f53b-4043-b301-952c7ff2f156|7896311768332|Protein Crisp Bar Integralmedica Ninho com Creme de Avelã 45g
9670225d-de8b-40bd-bb65-b589a3ea203b|7891991305938|Energetico Fusion Melancia Garrafa 2 Lts
967219d4-a98e-4f77-98db-9bcb9e9e426e|7898380412437|Salgadinho Sabor Presunto com Milho e Quinoa Belive 25g
96a40dee-4b8c-48cf-b667-e696057641ef|7891079000219|Macarrão Instântaneo Sabor Galinha Nissin 85g
96be96d2-cdaa-403b-a629-c04b1bca36d8|7891000329665|Chocolate Nestle Suflair Duo 80g
96c757e2-c607-4c44-a774-5eace1731292|7891991002684|Refrigerante Guaraná Antarctica Sem Açúcar 600ml Garrafa
96e79e33-9e5e-41d3-a688-d55136928db2|7896423406054|Chocolate Ao Leite com Amendoim M&Ms 132g
96e92d22-105e-4c8a-b38b-fa7b8fb77122|7896437905536|Drink Pronto Vermelhão 220ml
96fc34f2-657f-4d49-bb73-8374f8f5911c|7898161870906|Petit Gâteau Cong Choc Diamante Negro Laka 160g
96ff5776-d224-48a6-890b-d7aadeb41898|7804320636009|Vinho Chi. Concha Y Toro Reservado Sauvignon Blanc 750ml
970dc9a4-0cc2-4c49-80fa-9f2b5ebfef7d|7896855909147|Vinho Tinto Bordô Suave Nacional de Mesa Pérgola 1l
97369a9b-9516-4846-aa2f-e5cf9b43422e|7896371000182|Cerveja Gold Lager Therezópolis 500ml
974ed15e-0237-460f-bdaa-49fc78bf5412|7891991011655|Antarctica 300ml com Vasilhame Incluso
97516b65-f67b-4624-a2bd-4cc417aac74e|7804320116952|Vinho Chileno Concha Y Toro Rose Swett Reservado 750ml
9753db03-7119-450b-8d7f-4d542d933b79|7898913111622|Alfajor Sonho de Cacau Doce de Leite Embalagem 50g
975ecf71-9ce2-443d-a216-ac493c02f908|7896065880021|Água Mineral Sem Gás Minalba Premium 300ml
976f6c27-c913-4325-8918-279f6adeceff|7896092504679|Vodka Askov Açaí Garrafa 900ml
9778ae5d-88ea-408f-be75-7ebcaa9f3a0f|78949000598470|Refrigerante Fanta Uva Lata 350ml
977e517b-7f65-4784-8c37-56b43dd1843b|7896547500287|Coquetel Melancia Corote 500ml
978f3247-5aff-489c-9979-46b0d79cc3f1|7894900851519|Charrua Guaraná 2l
97c706ef-451f-4b1f-bd99-fddc7d6dee16|7896843200218|Refrigerante Bioleve Zero Mexerica e Limão Garrafa 510ml
97cae377-8005-444b-873e-38aca7ddb613|7798160150606|Vinho Argentino Gran Bodega Red Blend Tinto Seco 750ml
97cc623a-d0fe-4af5-b967-effafe36b6a2|7891098040596|Chá Matte Leão Limão Zero Açúcar Garrafa 1,5l
97cee9e4-e97c-4aad-b2f9-d1a02dd5ba3e|7898080664273|Energético Baly Frutas Tropicais 473ml
97d5c382-b1e5-41e8-b97b-5e03ea65937f|7892840823559|Batata Frita Ondulada Outback Costela Barbecue Ruffles 65g
97d7ae11-b4da-495f-8f76-a0c938f4f45d|7798123971583|Vinho Argentino Chac Chac Sauvignon Blanc 750ml
97f32eaa-6f13-4266-a5e2-58cd7c82e21a|7898216250059|Suco Pronto Guaramix Copo 290ml
97fc1e00-5afd-421d-8cdb-df00fd496fbf|7896478801378|Refrigerante Mate Couro Zero Açúcar 200ml
9820e044-1d0e-4a1b-918c-74b1addc5d5e|7898946900071|Especiarias Lemon Pepper Br Spices 100g
982f78bc-088d-44fc-9c5d-7319948cbcb0|7891050004734|Rum Malibu Sabor Coco 750 Ml
9833a50a-ff1c-4f0e-af12-e362428e29c7|7896336810450|Coquetel de Melancia Ousadia 350ml
983567ea-feb1-4a55-989f-a6c75d291364|4000688001012|Vinho Salton Lunae Rose 750Ml
985802e4-7606-4671-9434-602fac5587b0|7896537500235|Água Mineral Sem Gás Pedra Azul 510ml
98664fc1-49bc-4f7f-b4f0-f9c9d9d9bc94|7898377660223|Cerveja Gelada Lokal Pilsen Latão 473ml
98695b43-e7a8-47e6-9e96-31515b7f0d91|5099873006368|Whisky Jack Daniels Fire 1l
9869ad0e-790f-4848-bff8-05bba1da8cce|7798123970432|Vinho Tinto Argentino Pinot Noir Las Perdices 750g
986eebd6-9678-43e6-a228-2bcbc3faaa4f|7898557011012|Roots To Go Chips Mandioca E Batata Doce 22g
987619a4-4421-486a-86db-93ebf7cc39c4|7898942775604|Água de Coco Oq Vidro 1 Litro
98847fcc-1240-426d-b644-e39da4160f9a|5601271004923|Vinho Branco Português Chão Do Conde Colhei Garrafa 750ml
98852750-5d7f-4551-ba22-1af2b5bedd4c|7898605237777|Cerveja Colorado Ribeirão Lager Long Neck 355ml
98a2896d-37ad-475e-a0eb-53189c5ad171|7894900701715|Refrigerante Coca-Cola Zero Açucar 1l Garrafa Descartável
98a9979e-c313-410b-9c1b-d2a80809f87e|5060045582263|Whisky Bourbon Jim Beam Rye 700ml
98b6264b-7c84-4cfe-9687-8ef7f51468b1|7896110012728|Toalha Papel Santepel 120Fls
98d529d8-a81c-4461-ab5c-cc08a48ef4c3|7896062801227|Água Mineral Natural Sem Gás São Lourenço 300ml
98d8305b-cb82-47e7-83f6-1bf916e3318b|7896623100882|Suco Sabor Goiaba Xandô 900ml
98df633b-8973-4b17-ae89-51c1282df1d4|9002490301019|Bebida Energética Red Bull Sugarfree Cereja e Baunilha White 473ml
98f4c39c-00e3-4178-975a-5f37374a5ab8|7892840822576|Salgadinho de Trigo Cebola Torcida Pacote 60g
9918eb2b-9aff-4d5b-9fe3-aa482c18545b|7898659620136|Cerveja Albanos Mountain IPA 473ml
9920d440-97e5-48ef-bdef-de65808cd97b|7898617581752|Macarrão Instantâneo Lámen Galinha Maratá 74g
992658be-d565-46ee-a0dc-ff46d7d61477|7891095911837|Amendoim Crocante Salgado Levemente Salgado Yoki 800g
994be5b8-3f86-42d2-9475-21aa828d516e|7896256066074|Snack Chips de Arroz Integral Sabor Churrasco Natural Life 70g
995195f5-5966-4a44-ae15-58c1fe8c9a0a|7891098000057|Chá Matte Leão Limão Sachê 25un
9955ecdf-55ba-4a1d-ae21-d0a200f79661|7896005302033|Néctar Tial Maracujá Caixa 1l
99705465-0d31-4b10-8568-c994a185b133|7898223370047|Água Mineral Sem Gás Nossa Água 500ml
997fe0be-ac34-4476-9087-c8af4103b627|7896024760371|Biscoito Recheio Limão Piraquê 160g
99895dda-00bc-419f-9a25-7658b9bcc7c6|7891152800883|Macarrão Instantâneo Lámen Galinha Caipira 74,3g
999e6b94-4bbc-410f-92ee-f5ce74989518|7898960096606|Kombucha Chá Verde com Uva 350ml
99ab6a70-30b4-4aa4-981c-94cb0774be4a|8801073211216|Macarrão Lamen Coreano Extreme Picante 2x Ramen Sabor Frango Nongshim 105g
99ce8f9e-e8e4-4044-94c4-19630befdcef|7896100503038|Suco Pronto Aliança Uva Caixa 200ml
99d26dcb-82b1-4c5f-ac48-3baed26cad62|7896037915195|Vodka Tridestilado Raiska 200ml
99dbcece-6a75-4590-9cab-194061dd6efe|7898080666017|Energético Baly Cereja Sem Açúcar 250ml
99de94aa-2c6a-4557-b87b-7d73d85ee86b|7891150061521|Sorvete Kibon Magnum Morango Chantilly 90ml
99efb816-7bf7-4547-80cb-7ec02d362026|7891098000170|Chá Leão Hortelã 10g
99f0cbc2-85c5-4857-8c65-a5f40ab523d3|5942122001303|Vodka Kreskova 700ml
99f0e34f-1e9a-41c8-a2b7-8250e958520a|7898963595069|Bebida Suco Kombucha Khappy Power 355ml
9a031c64-ecb6-4049-b56e-c6c9b58c9508|7898965685010|Chá Mate Gaseificado Baer -Mate 350ml
9a105409-f9fc-48fc-9565-63a08646ff50|7898996013721|Cachaça Reserva 1922 750ml
9a2663e7-ab92-42b3-8079-374604282595|6001495062522|Licor Amarula Garrafa 750ml
9a2d959a-3025-44c6-a5a5-f11a5aa4a794|7896244138851|Sal Grosso Churrasco Garça 1kg
9a2d9ac5-c31d-4ef5-9e58-a9458179daa3|7896050201343|Pink Lemonade St. Pierre 275ml
9a3b70ae-cafc-44ca-ad48-09d9b626573e|751320695017|Cerveja de Trigo Escuro Toho 500ml
9a43a3cd-8a01-4ea3-b328-3e92d25198c5|7898914812184|Cerveja Krug Ignorancia 500ml
9a666c17-967a-4606-b7ba-a84d7e4399d9|9786555165777|Álbum de Figurinhas da Copa Do Mundo 2026 Versão Ouro Em Capa Dura Panini
9a6f4552-a0f7-4134-8e5c-84a924c5f82d|9786555165814|Álbum de Figurinhas da Copa Do Mundo 2026 Versão Prata em Capa Dura Panini
9a75ee4c-105e-4291-804d-a8ce74fe3c53|7891589429831|Licor 43 Tradicional 700ml
9a8f8ec9-eee4-4d9a-bf26-37abb173261c|7891121031003|Coquetel Seagers Negroni Garrafa 980ml
9aa2615f-57bb-4d54-95c1-8d4a5418060d|7892840820664|Refrigerante Cola Black Sem Açúcar Pepsi 1,5l
9aae16cf-df81-4a26-89b8-95211450f50d|7898080643162|Bebida Láctea Whey Amendoim Italac 250ml
9aaf2dad-4aec-4883-9d2d-ecaf7b94e084|7892840817640|Salgadinho Doritos Queijo Nacho Doritos 84g
9ac50ee6-c8d4-4ea8-9d8f-021aea0019ea|78901612|Licor Amaretto Dell Orso Garrafa 700ml
9adc24ea-b50f-4140-a4ed-69c3bff506a8|7896092502460|Askov 900ml
9adfb08a-7a7a-4150-9e1b-467cf72f812d|7896984215027|Água Mineral sem Gás Passa Quatro Pet 1,5l
9ae2d78a-91b4-4691-b385-8ecd0f0e9f56|7898191110058|Água Mineral Puríssima 1,5l
9ae65cbd-e80f-41c6-bdfa-53f67fa788e6|7894904326259|Pizza 4 Queijos Seara 460g
9ae94493-4f82-40c8-9846-07cc0f3692b8|7898337980286|Pão de Alho Zinho Bolinha com Linguiça e Queijo 300g
9af9c4b9-3709-46e7-be60-ba864e696a5a|7622210534859|Choc Barra Lacta 145g Shot
9b05f404-ed3f-46ae-85d4-90ce48d2f40b|7899914200438|Bebida Energética Sabor Blue Xtreme Vibe 2l
9b2b6bc8-788e-40a2-9332-eca8726cd98c|7891150041042|Picolé Magnum Cookies & Cream
9b3138d7-d644-4aeb-830a-61201bef30e5|7896547501178|Coquetel de Limão Corote 500ml
9b489a2b-ccec-4ad2-b605-5fdf6aa4cb6f|5010196092142|Whisky Jim Beam Bourbon 1 L
9b4a888b-fa27-4819-a1ec-28bb725e750f|7891515437015|Salamitos Sadia 36g
9b4e28dc-7aa8-4f3c-8f55-73546b389c84|7622210794765|Biscoito Recheado Oreo Original - Embalagem Econômica Multipack 270g
9b560427-20cb-438a-97e2-a53fdf944d15|7896371000199|Cerveja Ebenholz Dunkel Therezópolis 500ml
9b69d138-c0f7-4a80-84a3-79070d610095|7896267701650|Vinho Tinto Seco San Matin Garrafa 750ml
9b6e61d6-3233-451d-b9c0-c8f277345db3|7898005516175|Água Mineral Sem Gás Ster Bom Garrafa 510ml
9b6ede82-991d-4e6a-bf86-2a8bc9d0bc37|7896299101039|Saque Azuma 740ml
9b72fc43-dfae-42e6-b5c3-816a69309e54|7898923143118|Água Mineral do Campo Branco sem Gás 5l
9b7b1aa8-1521-43eb-a151-502e086dc388|7896092505577|Bebida Mista Gin Ice Laranja Askov 275ml
9b92d382-bac1-4233-a0aa-3ae69823f3d4|7891050000156|Passport 1L
9ba5edbd-f8f6-4e64-a79a-a24524d4ef95|7896336802264|Ice Lemon Syn 300ml
9baeaee5-c7be-4220-b060-abc4cc38b714|7896089012019|Café Pilão Tradicional Pacote 500g
9bb0c0af-ce03-4c84-a7bb-0509d52e732e|5902377083691|Whisky Bell's 700ml
9bb2afb1-6931-41e1-90bd-e61c82667f9f|7892840817039|Salgadinho Sabor Camarão com Pimenta Torcida 100g
9bb8d2d9-1d64-4d3d-bcf9-557e936bda0a|7622300498429|Chocolate Morango Milka 100g
9bc32c24-8717-4ea7-9b91-f40778806274|7896436101441|Refrigerante Guaraná Fruki Light Zero Garrafa 1,5l
9bd7c80c-71ac-4adc-a3cd-c0e7cd8519f9|7804413008263|Vinho Chileno Casas Del Toqui Merlot Garrafa 750ml
9c2573ba-825c-4682-ba09-372fcca83e02|7896037917205|Vinho Espumante Varietale Brut Cordelier 750ml
9c2acd8f-7e04-4236-b4f6-301c633c860d|7896000530363|Suco de Maracujá Maguary Caixa 1l
9c4933ea-8a2d-4487-aca5-9159cd570296|7893218003757|Drink Pronto Gin e Tônica London Tanqueray 275ml
9c4c341c-6cb3-4c72-b90b-420bc8fea55e|7898005516144|Água Mineral sem Gás Sterbom 200ml
9c61f82d-ac27-4457-aa4c-002594f490e3|7896317000122|Brahma Malzbier 350ml
9c6caf80-7c1a-42af-86cc-1489aabb110b|7898930340074|Copo Plástico Descartável 300ml Copoplast com 100un
9c8aa426-2f4f-4143-8e58-43d17a15b048|7804320302171|Casillero Del Diablo Cabernet Sauvignon 750ml
9cb1dfd0-5cae-4a85-af57-a7d6abe890a2|7896707343501|Pirulito Sabor Cereja Cherry Pop 14g
9cb31d08-7fbb-424a-8563-c5d674860381|7898080664891|Energético Tangerina Baly 2l
9cc046d5-99d3-43cb-9a58-36ebb766fb6c|7891515601737|Macarrão com Mini Almôndegas Hot Bowls Sadia 300g
9cca3e4d-a5d3-4fbd-8001-c66ea34196a5|701575371648|Água Mineral Solara 510ml
9ce9f58e-2152-4698-9f43-cb3582af2761|7777716458267|Água Mineral sem Gás Crystal 1,5l
9cea8c1f-064f-4bec-9b0e-5ed5a6294ed6|7622210732316|Barra de Chocolate Lacta Intense Amargo 60% Cacau Mix De Nuts 85g
9cf9b668-dc3a-4ecf-a5bb-59a5a155377b|7891991014236|Cerveja Puro Malte Bohemia 473ml
9cfa2bf8-bc0f-4c7b-91a7-2721adde74e2|7898230710201|Cerveja Baden Baden Ale Garrafa Golden 600ml
9cfd84e3-11b4-43fd-b714-2f83fba105f0|7896085087295|Macarrão Instantâneo Lámen Adria Galinha Caipira Zero Fritura 75g
9d06f5a3-7e14-4c07-94a8-8b29d0cd444e|7898727530190|Cerveja Hocus Pocus Alma
9d0d58f8-9dc6-47b5-9b1d-409bc7e314db|8016921002018|Vinho Ita. Guerrieri Sangiovese 750ml
9d0ff14b-dfc7-49fd-9404-f06c2a12cf8b|SM00201072034|Carvão Vegetal 3kg
9d56c0d0-f04a-4ee4-ae50-f7b25abb2cd2|7898951400641|Sachê Preparo Para Drinks Frutas Vermelhas Easy Drinks 100g
9d5820cf-8d90-4447-a901-fe0518fcc60b|7896005403228|Bebida Mista Concentrada Dafruta Tropical Abacaxi 950ml
9d858101-1340-4c21-980c-20dc32186ba7|7891150007680|Picole Zona Morango Baunilha
9d9372a4-75e4-472b-87a8-cccf524e1885|7898635643609|Sal de Parrilla Para Churrasco Br Spices 1,010kg
9daa2a67-c243-4cd6-b85e-c76fce738a8f|3330001710835|Cerveja Long Neck Império Gold 330ml
9db4c6d5-a770-4563-82fb-94bd470016e8|7896002364768|Salgadinho Original Sabor Queijo & Cebola Crocantissímo 40g
9dd47e09-0af6-4572-a565-f3b55c6bf610|7892840817893|Cheetos Tubo Cheddar Elma Chips 39g
9dde00fe-f2d4-42b0-8661-3542cec57683|7891991015943|Água Tônica Zero Açúcar Antarctica 269ml
9df18c5c-cb22-446f-abfc-d0463b310256|7891121503005|Whisky Mark One Garrafa 980ml
9dfbaa48-4bc8-4b86-a0d9-c8775db247e8|7896417205182|Macarrão Instantâneo Vilma Picanha 85g
9e2031d9-1099-4c5c-98d6-ef116822439f|7891000417409|Bebida Proenergy 15gprot 100mg Cafeína 5gtcm Chococcino Nescafé 270ml
9e2759c8-863e-4569-bcf2-d297852337f3|5000291026371|Kit Gin Tanqueray 750ml com Taça
9e2820b3-89ca-4d69-bef9-c8654e046e53|7898064011796|Iogurte Betânia Yobem 15g de Proteína Sabor Morango Zero Lactose 250ml
9e45857a-7be6-41e2-9b30-5f790b55f213|7896213005177|Macarrão Instantâneo Galinha Vitarella 74,3g
9e47a6ed-7b70-4269-8a34-aab0c1eec529|78962731002634|Vodka Balalaika 1l
9e5ea491-cf4a-4893-ba12-1a12749adf39|7898919635023|Refrigerante Guaraná Real Gold Pet 2l
9e9237bb-2b54-4f8d-b834-313299b57330|7896931615191|Chopp de Vinho Red Draft Campo Largo 500ml
9ead0409-b3af-4eaf-8e8b-1421165df290|7896072911244|Whisky Chanceler Golden Label Garrafa 1l
9ec1ce87-f85d-4d58-96b4-7990cfb2b298|7896065880069|Água Mineral Sem Gás Minalba 510ml
9ecf2e90-8586-4554-a802-75a799f23ca2|7896221400483|Salgadinho Kró Presunto 100g
9ed3e910-9cc2-497c-9162-4da8ef3aacc2|7894904098071|Linguiça Com Pimenta Biquinho Seara Gourmet 500g
9ee405ff-a00c-46fe-8869-8dc8a2d68459|7622210597335|Caixa De Chocolate I Love Creme De Avelã Milka 110g
9ef01531-a40b-487b-b7e7-4631b8d34518|7896756805951|Vinho Branco Sauvignon Blanc Bellavista Estate 750ml
9ef7f06e-a497-4a54-965a-a0533c54f58e|5773472241756|Rum Bacardi Carta Blanca Grf 980Ml
9f04cd77-95f7-455c-8d7a-c9f7d66311ef|5604424107359|Vinho Quinta Bons Ventos Branco 375ml
9f0b83ed-da92-462a-ac00-0cf95591b665|7891098042149|Chá Ice Tea de Pêssego Zero Açúcares Leão 300ml
9f0dd473-601c-4913-a993-be328794e9d9|7798108830683|Vinho Branco Argentino Callia Alta Torrontés 750ml
9f2d1fb6-3ebf-4d3e-b0b6-267c3ad83f5b|7892840822255|Salgadinho de Milho Sabor Cebola Cebolitos Elma Chips 36g
9f4d4c09-e147-4727-88da-3a217262673c|7891091061376|Salgadinho Pippo's Sabor Queijo 22g
9f5f656b-5115-437b-ab9b-84a008f7ff0a|7501035010109|Tequila José Cuervo Especial Ouro 750ml
9f616747-e18a-44a2-8a75-29a319935f95|7898378180027|Suco de Néctar Maratá Sabor Uva 1lt
9f719f67-827f-4159-bd0f-c56b900da250|7898951400368|Spray Espuma Easy Drinks Capim Santo 260g
9f75efb7-24e5-4c90-92eb-99e7e4c348ed|8005286025923|Vinho Tinto Bellamico Nero D'avola 750ml
9f820a2d-dfb7-4dd0-8fd8-c03980e55189|7891025115649|Yopro Bebida Láctea Uht Coco com Batata-Doce 15g de Proteínas 250ml
9f825686-6ccf-44ee-b443-4356b3778d98|7891991014717|Cerveja Puro Malte Long Neck Becks 330ml
9f937100-0209-499b-a214-293764a01b97|7898014855074|Agua Mineral Sem Gás Sferrie 510ml
9fa6542a-f6d7-45f9-afaf-b5f4d8265b9c|7891991016124|Refrigerante Guaraná Antarctica Zero 200ml
9fbe3af2-5e7e-4d40-b039-d278350df2cf|7808765762460|Vinho Tinto Seco Horizonte 750Ml
9ffafef6-e8bf-4fc9-9229-d209195e47a0|7891098040589|Chá Matte Sabor Limão Leão 1.5l
9ffba49f-fead-4189-9109-123fe8cbafa9|7892840800406|Refrigerante Cola Pepsi Garrafa 1l
9ffe8b8e-ffda-4e58-b0ce-ad1a0a26020e|5060407232010|Vinho Rosé Verde D.O.C a Lenda Portuguesa 750ml
a00bb1e0-71e1-491a-97b3-654845ce90e2|7622210563460|Chiclete Trident Max Menta Blueberry, 16,5gr - Sem Açúcar
a00ccc13-a20e-48b9-8c1d-f6b122260d7f|7891095300488|Farofa Pronta Yoki Temperada 400g
a022e3c1-38b8-4ea8-8f36-84d74f1f5d8a|7898080664495|Energético Coco e Açaí Baly 1l
a025372b-917a-4fc2-ad5d-0f10a43f1b8a|7894900531206|Água Crystal com Gás Vip 350ml
a05a08a4-1c4b-4465-be6b-74f2c03d95fc|7790717001201|Espumante Dulce Novecento 750ml
a06103e3-79d3-45e7-95a8-2ef25ef47190|7894900550504|Suco Del Valle Fruit Goiaba 1l
a0734a9f-7532-4c45-a075-556e223ac9bf|7898230716722|Baden Baden Peach 350ml
a083765d-a7ba-4784-be9a-3bbc9ceeb86f|7898557010053|Chips Mix de Batata Doce Roots To Go Original Pacote 100g
a0872e76-6427-48dd-9237-b1a2d834f7f0|7791250003042|Vinho Rosé San Telmo 750ml
a08cd9cd-afdb-4545-b517-19520f45b025|7891991305846|Cerveja Pilsen Corona 473ml
a08e4fef-d72a-4713-baf5-3d02e64d97bd|7896423406078|Chocolate Mms Vermelho 80g
a0928b45-9677-4106-bb27-1b896cb647d5|7896685200995|Aperitivo Raízes Amargas Paratudo 269ml
a0a1fc06-3754-4f9f-84b2-5235c43c8f0b|7893218003986|Smirnoff Ice Green Apple 269ml
a0a264ad-6fff-4eb3-9e5b-aef7d2cd5b26|7898709240932|Kombucha Sabor Uva Casas Pedro 1lt
a0b382fb-4a99-4e6e-a9d8-7d43d69e0f95|3000053571103|Corona Zero 330ml
a0ee01e5-038f-4504-8512-89a7cba94632|7892840800079|Pepsi 350ml
a10cb147-5359-4380-aebb-4f6860de73c4|5601996300058|Vinho Tinto Português Reserva Julia Florista 750ml
a10e1376-6672-4062-9e65-0df7f8200d03|602883060289|Kombucha Pod Sabor Morango Com Hibisco 400ml
a120a3f7-c622-4937-bb18-9ea7d898a25a|7896019607636|Wafer Recheado Lacta Amandita Sabor Chocolate 200g
a13b1bd3-3d63-444d-8697-6c208754c058|406460037233|Cachaça 51 Tradicional 965ml
a140d626-4aa7-4f01-9710-3b7a5d52301b|7891515471583|Salaminho Perdigão Mini Embalagem 300g
a147e8f9-319b-40d9-9dd1-bc089aae372b|7893000631939|Pizza Mussarela Sadia 440g
a14bfcf4-2d80-4bee-a567-9a4b3584b7a0|7892040800567|Refrigerante Pepsi 200ml
a154aa92-0b5c-4720-a804-471497fd4588|7622210528940|Chiclete Trident Max Cool Raspberry Sem Açúcar 16,5g
a181bb76-a821-432e-98c9-cb475b12f49c|7894900184334|Drink Pronto Schweppes Spritz 310ml
a1a5da26-02c0-4d65-af04-56ede1fdb294|7908692700068|Mix de Especiarias Vermelhas Para Gin Tônica Easy Drinks 16g
a1a64b38-31ad-4e27-aa8b-cbb86b4c1742|7629999357518|Bebida Mista de Jabuticaba com Gás Suivie 269ml
a1ad1417-21e3-4155-adb1-d5b383aefd4c|7894900094022|Refrigerante Guaraná Zero Fanta 2l
a1b56c2b-cbf6-43fd-8c4f-d1c8af6538b3|7898968881204|Picolé de Uva Capelinh 60g
a1bd7a1a-3c99-4b52-ad0a-d2a8a378d9d8|7890000187954|Cerveja Skol 1l com Vasilhame Incluso
a1d0bab5-aae9-45e8-a887-449f2134c643|500329002537|Gin Beefeater 750ml
a1d65347-26a2-4d40-af15-6e5149ba9177|7898617580793|Macarrão Instantâneo Lámen Costela Maratá 74g
a1e04ed5-1a78-4bcd-93b5-14cd105d1305|7897877000072|Cachaça Tradicional Salinas 50ml
a1eb9b51-cc1d-449d-a487-438f0f6cfe8d|7892840822446|Salgadinho Queijo Nacho Doritos 120g
a1ed554d-da18-4b29-a3c3-585d749b3abe|7898080664389|Energético Baly Melancia 2l
a1f2a2fd-d3b2-4e06-be45-6e1cef873ac2|7898955187098|Cerveja Alawa Session IPA Fust 600ml
a20af020-1950-4839-ad39-3c29a3fee3fe|7891991000888|Água Tônica Zero Açúcar Antarctica Lata 350ml
a20e3e28-53d2-4154-9b00-068595bda1f4|7898617581561|Refresco Sabor Limão Maratá 25g
a2162f83-e033-4175-b10f-79dfd83c0f55|7898963267089|Licor de Cajá Arraiá do Quiabo 900ml
a2528df5-a9c4-47db-983d-aa723fe24c57|7798126080015|Vinho Argentino Alma Negra Misterio 750ml
a26f3d86-4164-49ab-829d-7696a27863c0|7897653551019|Copa Do Mundo 2026 Kit De Atualização Fifa
a27a26e9-2261-411e-9633-fc3b917a8708|7804643980384|Vinho Vik Rosé La Piu Belle 750ml
a28d86a1-60b2-457d-aeaf-a8f3992f868c|7892840822880|Salgadinho Elma Chips Fandangos Presunto 105g
a2910020-c2a5-424d-b486-a67b7ea9c0fb|7896002111713|Cachaça 51 Seleção Garrafa 965ml
a298eb2e-8b9c-43e5-8318-f2bf221b7eff|7896045507696|Cerveja Lager Puro Malte Sem Glúten Heineken Ultimate Garrafa 330ml
a2a2536e-b339-43a3-9b33-6606463e7229|7891150055957|Sorvete Cremosissimo 4 em 1 Morango, Chocolate, Flocos e Creme 2 Litros
a2a28b2f-0310-40eb-afdf-442a4bf3ef99|7891000383063|Mucilon Snack Pipoquinha Milho 35g
a2af9d9a-14d6-4f06-b843-c9a8d8150acf|751320961969|Gelo Escama Primos 10kg
a2c794f2-fb8b-4701-b413-3eb7e675fce9|7891991010481|Cerveja Budweiser American Lager 350ml
a30b7bc7-85c4-41f7-9aab-afc2f5a13f60|7891149107513|Cerveja Weisse Long Neck Patagonia 355ml
a30e384d-bbff-4673-bf99-0384f6a58f58|7896447500462|Água Mineral Sem Gás Igarape 500ml
a30f5019-b0a4-49fb-bd3b-ef075e4a1446|7808725404638|Vinho Tinto Chileno La Tierra Rocosa Merlot 750 Ml
a311c046-0a66-4e28-9f2f-ee3284f9b949|7897507405000|Tequila Tropical Morita 1l
a3235e12-33db-4f32-b0fc-cd181de5c105|7897507405031|Busca Brisa 1 L
a3267909-d5c6-470b-b7ea-cb6ad738d283|7891125000098|Vermouth Extra Dry Martini 750ml
a33fb032-c16c-4e26-8608-1d42b1dedd1b|7898266440011|Refrigerante de Laranja Dydyo Garrafa 2l
a34190c3-1b6d-4f1b-9ec4-e35da156c43e|7896308078253|Salgadinho Pipoteca Presunto Pacote 120g
a354e806-2775-4a5e-9651-b7a86e47cc07|7896537500037|Água Mineral Sem Gás Pedra Azul 1,5l
a3681a22-f1d2-466c-b0bd-7026d5399ede|7622210674319|Chocolate Branco Laka 80g
a3725679-d367-43be-bb87-ecb2b43354c3|7898292370153|Água Mineral Aquarela com Gás 500ml
a372dd32-26ff-40ef-b6b5-a648218db511|7898906925229|Cachaça Matuta Umburana 300ml
a3749d2a-2945-422d-a99d-b2af7dd870e9|7891515534714|Salame com Borda Especial Sadia Fatiado Speciale 100g
a38b587e-b8a7-4ecb-b051-d7986aa12e25|3700380565393|Vinho Branco Francês Beausejour Bordeaux Garrafa 750ml
a39b8858-3c2c-4acf-adac-f34d78d728a2|7898966809163|Bebida Alcoólica Drink de Gin & Tônica Yvy 269ml
a3b26fdf-3257-42f9-acd4-ebabe66924de|7898994939771|Nude Leite de Aveia Cacau 1l
a3ca8518-5b85-49ba-bd6f-d0c0d2bd1714|17898080664805|Energético Baly Sugar Free 473ml
a3cab605-af89-43d8-b04b-04982ae95237|7896222717931|Olla Large Camisinha Preservativo - 3 Unidades
a3db9743-08b5-4a16-95f3-5ff32be114b7|7891000917008|Biscoito Passatempo Leite 150g
a3e683d2-2f27-46b3-b494-157718274a58|7896221402456|Salgadinho Sabor Requeijão Kró 100g
a3e7a9d5-6652-4227-b054-983ce0fe5684|3700123302360|Água Mineral Sem Gás Pureza Vital Nestlé 510ml
a4163c09-2641-4049-bc61-73c92272362d|500028103358|Whisky Old Parr 1l
a427e9c4-9730-4981-8ea4-7405e2ff78d4|7896188403589|Refrigerante Zero Framboesa Cini 2l
a4282646-8f64-431d-9b7f-543d3db6a474|7896731304837|Gin de Maçã Verde Qn 900ml
a430c0c6-a09d-43f7-a564-eb3d975bc2a2|7898694893083|Mansão Maromba Gin + Combo Tropical 1l
a4322a7f-6376-458a-95ce-97f6fab59de3|SM00201070431|Bombom Sonho de Valsa Unidade 20g
a4376763-0fb8-469b-87ad-b6ad73849955|7891515546847|Bacon em Fatias Perdigão 250g
a439a257-dc38-4e23-ba2f-371883d7a235|7891141013126|Vinho Tinto Seco Sangue de Boi 750ml
a448bab9-5d4f-42d0-9292-e63b78436883|7898964029167|Chopp Pilsen Oktos 1l
a4645ec0-371c-45b4-a9bd-fc771669aa7e|5060042641420|Batata Frita com Sal Marinho Pimenta Do Reino Tyrrells 150g
a46c14f9-abb2-4de6-91c9-c94e9c8d8c2e|78936478|Fanta Refrigerante Laranja 200ml
a473c511-bba2-462c-9412-1f663efe33ea|7897569700044|Água Mineral com Gás Lind'Água Garrafa 500ml
a480dcf2-555a-4876-9312-da3faea59574|7894321722016|Bebida Láctea Uht Chocolate Toddynho Caixa 200ml
a497c2ea-f3a2-4c78-a1d4-7fac9eddd414|7893595159993|Kit Especiarias Begin 18g
a49cad7a-1c1e-461b-b654-35ae70e28d9a|7804330984060|Vinho Tinto Chileno 120 Carménere Santa Rita Garrafa 750ml
a4bf9f68-0501-49e4-b82d-a65befb5c5e0|7622210558480|Trufas de Chocolate Sortidas Lacta 138g
a4d53602-f3e2-4b62-a358-26eb11de881b|7892840822422|Salgadinho Bacon Torcida 35g
a4df44ea-fc61-4eb2-954b-cc72c8d374cd|7896045506415|Cerveja Ultra Amstel Puro Malte Sem Glúten Lata 269ml
a4e261d5-dd84-4cb5-bfcb-2e0c923ac3e2|999880716210|Vinho Ménage Trois Bourbon Barrels 750ml
a4e479bd-b9ab-40e6-95f4-a696549fffa4|4034351006028|Vinho Tinto Bordô Seco San Martin 750ml
a4e57720-c93c-4e32-80ad-1cb77a4cc4f7|7790717152125|Espumante Argentino Novecento 750ml
a504e828-1903-4a4b-8784-cdb77071673f|7896058505023|Amendoim Japonês Dori 500g
a50b5045-c7c3-4e8c-a7da-e84673bebaef|7898738660220|Bebida Mista Sabor Morango Ice Leev 275ml
a514176f-a686-4c25-a4e6-04377c4262bf|7312040017010|Vodka Absolut 750 Ml
a51958b5-b2a8-476a-8e53-406115295e57|7898904771750|Cerveja Devassa Puro Malte Garrafa 600ml com Vasilhame Incluso
a53f193e-8f6c-48c7-ae16-b439fb2bda9d|8010788007162|Vinho Villa San Martino Pinot Nero Tinto 750ml
a5419561-af3f-4d72-bb15-ba0e5ab4b1d2|5000281050171|Whisky 12 Anos The Singleton Of Dufftown 750ml
a552f22b-2b82-4417-a6b1-f4669cd6cc59|7891083611213|Espumante Chandon Reserve Brut Garrafa 375ml
a554f383-71a5-42ac-8af1-988d4b2c86b3|7898957617890|Saleiro Sal Rosa Do Himalaia Fino Smart Embalagem 500g
a55b2d94-e0e3-48c4-bc69-b4b6e78163b5|7896494209905|Chopp Vinho Draft 600ml
a56074ba-b521-4f8c-b339-0e6f520bbd5e|7898367983356|Cerveja Eisenbahn Pilsen Puro Malte Lata 473ml
a5618238-75e0-4c14-af97-cd66fa4f0788|7896024760821|Biscoito Sabor Pão de Alho Piraquê 90g
a57cbfc2-ee01-4f12-b725-cdf89039a1fc|7896002109017|Cachaça Terra Brazilis 750ml
a57e38c2-6d0a-41b8-b97b-ff15c304c128|7898960761023|Agua de Coco Puri Nat 1l
a5944637-90bc-45ca-b8ab-e1a97c2a265f|7798108830737|Vinho Branco Argentino Callia Alta Chardonnay 750 Ml
a5944ee4-f253-4432-9f6a-3ea7cb822be1|7892840816858|Salgadinho Pimenta Mexicana Torcida 70g
a5a7eb20-4b61-4803-8e43-d789526d61e5|7622300986438|Bala Halls Cereja Sem Açúcar 15g
a5a8a396-70fd-4dce-837d-6ded63819f3d|7804350000337|Vinho Chileno Tinto Estrellas Reserva Carmenère Santa Carolina 750ml
a5aaaed8-9a98-491a-b767-755307bac546|7896002109000|Cachaça Pirassununga 51 Lata 350ml
a5be0782-3be1-41de-973c-e689d1074502|7790607000413|Vinho Tinto Seco Casa de Tango 750ml
a5c71459-64fd-45f7-9aaf-e9e538ee2d88|7622202274558|Barra de Chocolate Ao Leite Lacta 50,1g
a5cd7af9-4fe7-4a5f-9d12-abd5521994f9|7896267700691|Suco de Uva Tinto Integral Panizzon 1,35l Garrafa Pet
a5df4e64-1f22-4e18-b8b0-04c27498515f|7892840820657|Refrigerante Black Shrink Pepsi 1,5l
a5ebe4bf-ea64-4b1c-aea9-3ab8160001d6|8412598009372|Cerveja Tostada Zero Álcool Estrella Galicia Garrafa 330ml
a6038ada-01d3-4018-be3c-ae7fae833254|7894900531008|Água Mineral com Gás 500ml
a60e5c97-6e9e-4203-9715-5bb6677f3c46|7898917681015|Xarope de Guaraná Camp Concentrado Embalagem 1 Litro
a62a299a-a8cb-4eed-8633-859975761570|7896110195216|Sal Rosa Do Himalaia Moído e Iodado Lebre 500g
a6311625-8418-49bd-bd5c-048021df9316|7891095008452|Pipoca Para Micro-Ondas Manteiga de Cinema Yoki 100g
a631bbd5-ba32-46f9-a874-c9144d77b2d3|7898024393191|Bala Tic Tac Laranja Embalagem 16g
a6343d08-d7d9-4558-aef1-325daf975344|7804320457963|Vinho Tinto Chileno Adobe Reserva Pinot Noir Garrafa 750ml
a6384387-2460-4724-b999-333f0ccbd17c|7896005302002|Néctar Tial Abacaxi Caixa 1 Litro
a643c7fd-bcca-4912-af0a-950295e84fa0|7898014670028|Água Mineral Hélios sem Gás 5l
a65deff2-e729-4cb7-a224-e7cdd259c1d8|7898192030485|Suco Pronto Sufresh Néctar Cajú 1 Litro
a66cf743-05df-461f-ab41-4d168692bf7a|7896336809393|Vodka Ousadia Morango 500ml
a673a324-dfbe-471e-8601-2f8ae349dfda|7898960889383|Cerveja Walfanger Lager 355ml
a67e3244-ff41-4389-8871-e6b2e23ad430|7898064990084|Lenha Acacia Negra Ivoti 10kg
a68df40a-c628-4ebf-8e99-035eda9d8c70|7896403900268|Vinho Santome 1lt Bordo Suave
a6a4ad24-1a09-4163-a8f1-1c9746d63dda|7891150100831|Mini Sorvete Kibon Doce de Leite 184g
a6b1530d-3bf3-4726-9e69-d780451e534b|7898960889369|Cerveja Weissbier Walfanger 550ml
a6baeee9-2b55-422f-9c84-d88795daee03|76840376810|Sorvete Ben & Jerrys Strawberry Cheesecake 458ml
a6bc3e30-f35b-47f3-9e56-2551fabde637|7794450090492|Vinho Argentino Dv Catena Cabernet Malbec 750ml
a6cf49ff-3e4c-48f2-84cb-8f33d7689a9a|7777741250201|H2oh Limão 500ml
a6cf619c-e4a7-48ab-943f-345f38acc4fa|7896843200225|Água Mineral Sem Gás Bioleve Garrafa 1,5l
a6e57e92-0eeb-40ad-b836-f0dd48798137|7896005309971|Néctar de Goiaba Tial Caixa 200ml
a6fca759-7320-4c0b-b028-c1018326ce3c|8420209041208|Espumante Espanhol Rosé Alud 750ml
a72b6d40-d0cf-407f-80db-0508a2374935|7895800304228|Chiclete Trident Menta Sem Açúcar - Embalagem com 5 Unidades de 8g
a73e8a7c-bab8-4233-9e6a-8c6fb356f5c3|7896623100479|Suco de Uva Xandô 300ml
a75075e3-8240-4d3b-ac87-a84525cea7ee|7891121622003|Xarope de Gengibre Kaly 700ml
a7598b2e-5052-42d7-b194-511e7d274ce2|7899916917150|Suco de Laranja e Maçã Natural One 180ml
a7669778-65d3-4212-9209-5c9f24f8ad7b|7804342005500|Vinho Rosé Chileno Vitivinícola Cremaschi Barriga Casa Crebar 750ml
a767c547-1c92-4b1e-ad45-bdfcc11b3cd9|7896756805623|Vinho Tinto Somm 269ml
a782730a-1957-4550-8506-7cfb43d6f2ba|7801222924951|Vinho Sauvignon Blanc Pichilemu 750ml
a7857b0c-b1de-4d92-b937-0ecfb68f042e|7896741650429|Chopp de Vinho Red Stempel 600ml
a79aaff8-83d7-4b14-adb1-5fdfdb7b7342|5604424162006|Vinho Português Quinta de Bons Ventos Rosé 750ml
a7a37471-ce6a-4180-91e5-8feb51ff016a|7892840822651|Salgadinho Sabor Vinagrete Torcida 60g
a7b4215c-9eb3-405b-bebb-403316b979c2|7898955187418|Cerveja Magnus Ipa Fürst 473ml
a7df2b01-81bf-4470-8983-e15aa3e30c9f|7897569700204|Água Mineral Sem Gás Lindagua Garrafa 2l
a7e0d525-1d69-461e-bff3-740d3b091579|7804414011118|Vinho Chileno Loma Negra Carménère Garrafa 750ml
a7ebeb5f-1c7c-48d5-95b7-3f1b7ee2cd51|7898917844083|Erva Mate Lago Verde Moída Grossa 1kg
a7f15a93-ac41-4e30-a1d6-d80129b545a6|7891050001146|Whisky Nacional Natu Nobilis 1l
a817eafb-0123-41c8-8ad6-71589ca1ee50|8018653006500|Vinho Italiano Montepulciano Dabruzzo Delle Rocche 750ml
a822a23c-229e-49c6-b0a0-9792223783ca|7891098041142|Chá Ice Tea Leão Pêssego Zero 1,5l
a8300a25-eec1-435b-800a-73148b333155|7898973241062|Bebida Energética Sabor Citrus Awe 355ml Lata Natural
a83424e7-fefc-4c51-881b-261d24d1fc12|7897701103382|Snack de Milho Sabor Cebola e Salsa Sem Glúten e Vegano Fhom 55g
a83c41ce-34e4-40b3-a49b-8cac208a41cd|7892840822286|Salgadinho Lua Parmesão Elma Chips Cheetos 35g
a84b6350-a011-4c92-bd58-beaed50a54ed|7898961748016|Cerveja Nacional Hocus Pocus Forte Magic Trap 500ml
a84d9b27-5b16-4fa5-8d6b-5f7df6d6dec3|7896447500363|Água Mineral com Gás Igarape Garrafa 500ml
a8541fd7-40d6-4fbb-8408-8e6816dec85d|7898251890357|Coquetel Composto São Braz Garrafa 900ml
a85a41b3-51ec-4aa9-8158-e038622acbcf|7891121611007|Xarope Maça Verde Kaly Garrafa 700ml
a8723afb-04f6-4d6c-bc92-6b4075fb09e8|7894900151152|Fanta Zero Açúcar 310ml
a87e9010-ece1-467d-a42f-6d47e05a8d5f|7898694891430|Chopp IPA Growler Comendador 1l
a888fee4-8385-4109-9d1e-f5e11d9dff98|7894000054377|Macarrão Instantâneo Nissin Unidade 85g
a8896e8c-df5a-4e4d-8b26-d8168af2c064|7896051166382|Bebida Láctea Whey Sabor Baunilha Itambé 250ml
a897e311-063f-4956-bf35-09a8fad6299c|7896445491076|Água Mineral Sem Gás Petrópolis 500ml
a8b7aafe-2379-44c0-ba03-c13ace652a76|7899975801933|Sorvete de Morango com Merengue e Calda de Morango Nestlé Pote 1,5l
a8e08470-e686-4070-9f1f-d125de6ae479|7896520023307|Néctar Pronto La Fruit Light Pêssego Caixa 1 Litro
a8effcb7-6dc5-482b-aeff-15ff73c15c3e|7892840815141|Salgadinho Churrasco Torcida 45g
a8f078c2-9fd9-4a8f-b929-1bd40a293016|15602012444043|Vinho Branco Alecrim 750ml
a9087c8b-db3a-44f7-9a40-d0f1cba7321c|7896050201428|Refrigerante Blueberry St.Pierre 270ml
a90dcb34-9adb-48a7-a61a-2c1b42389475|7891079012963|Miojo Nissin Lámen Costela 85g
a9112429-76b7-4a0f-917f-510699a558ca|7896221400605|Batata Palha Sabor Original com Sal Amarelinha 90g
a91ce922-7f20-4b5e-82bf-9329d98c8df0|4015423001011|Espumante Réserve Brut Chandon 750ml
a92d7111-e87d-4a37-a1a3-87a5863f5cb6|7896000595560|Chá Verde Laranja e Gengibre Zero Açúcar Natural Tea 1l
a934b7ba-eba9-4ced-8938-4704c05b024f|5056025413061|Cerveja Brewdog Elvis Juice 330ml
a93a822f-2b3c-4fd2-a19e-87d7ac125075|5601996546340|Vinho Tinto Português Julia Florista Meio Seco Garrafa
a93e04ce-4b17-47c1-8aee-632312b3e02f|7899970402890|Chocolate Barra Branco Hersheys 82g
a93f0748-bb9c-4cd7-9e47-497c93cac78b|7804330006724|Vinho Branco Chileno Sauvignon Blanc Três Medallas 750ml
a9482dae-8640-46a4-b907-7ec211df2010|7809625208555|Vinho Chileno Malbec Tinto Cabeza de Piedra 750ml
a948bd95-6d70-49b6-ab27-0717159bced8|7896005302057|Suco de Manga Tíal 1l
a9491d63-ad1a-41a9-9cae-7027ab0ef418|7898133400025|Batata Palha Kari-Kari Crocante Embalagem 800g
a977b490-dfae-48eb-a068-8d7994d87951|7898915949162|Cerveja Império Long Neck Gold 210 Ml
a9782d02-c407-4500-875d-cba096c42c48|7898961748429|Cerveja Hocus Pocus Alma 500ml
a97bc474-5292-4d46-baab-0e96a7addbfc|7891000320242|Snack de Milho Meu Primeiro Lanchinho Mucilon 35g
a994d852-dfd6-4bfa-9423-20da87b0a0be|7898939469363|Cachaça Prata Cabaré Garrafa 700ml
a99d6d3a-48a0-4fb0-98e8-e126edbe5756|7896327514541|Miojo Instantâneo Sabor Carne Apti 70g
a9a144e9-5b75-4cd6-92c1-d6cb754fab74|7896065870497|Água Mineral Com Gás Minalba 510ml
a9b7bd8d-285b-45b0-b7e9-5d8c344936d8|7892840820459|Salgadinho Sabor Churrasco Fofura 70g
a9d6bcc6-e796-4b98-896c-8fbf7de40b23|7896072902921|Vinho Tinto Brasileiro Suave Dom Bosco 750ml
a9f0fda0-7338-4ca3-8e39-1310b01364f4|7896045104499|Bebida Láctea Cappuccino Power Whey 3 Corações 260ml
a9f571c5-055c-47ba-865e-60724aa61086|7896005310878|Água de Coco Tial 1l
a9fbc72f-08fa-4ac9-8607-f10c93982ca3|7898605254170|Drink Pronto Ice Pitaia Mikes 269ml
aa071073-d25b-4c01-859a-faeee65a2ef3|7898961748825|Cerveja Tipo American Blonde Ale com Laranja Orange Sunshine Hocus Pocus 355ml
aa111f07-0f73-4ba0-b75f-837656da9160|7899921600023|Água de Coco Garrafa In Natura 1l
aa22a92e-c6a9-4e14-9985-c0fca7a711cb|7898080665447|Energético Baly Sem Açúcar Sabor Abacaxi 473ml
aa2301b9-d4fb-4927-851c-c3f7b218d98f|7898906925304|Cachaça Matuta Single Blend 300ml
aa35ae9d-56f3-41b5-b8bf-2eb493a15da8|7622210566331|Bis Xtra Oreo Lacta 45g
aa367678-db16-45cd-a4d9-0a2ff8d314a5|76840002603|Sorvete Ben & Jerrys Doce de Leite 458ml
aa49f794-1c1a-4bfb-b076-d7e596076543|7896855903022|Pérgola Seleção Suave 750ml
aa77319a-7d6a-41a3-94f4-8b2846e82219|7891079011829|Macarrão Instantâneo Nosso Sabor Costela Nissin 74g
aa8185fd-cea9-4d8c-8a25-23c805b6e08d|7898659621041|Cerveja Albanos Life Lager Super Dry Long Neck 355ml
aa8bc79d-1635-47f9-80fa-2bcf17efd77a|7898036493063|Sorvete Jundiá Fascino Collection Trufatine 1,5 Litro
aa935987-d65c-4d48-8d9a-b8fa49fe1040|7891091061789|Pippos Churrasco Embalagem 200g
aaceb693-96f0-41fe-b0f3-54658b655db6|7896436103438|Água Flua Sem Gás 500ml
aae404c4-c81f-4150-a45f-0c10b2d0e03c|7891079011805|Macarrão Instantâneo Nissin Nosso Sabor Galinha Caipira 74g
aaf8f727-07e5-4f5c-9127-afceecc543cd|606529277048|Cerveja Vierbrauer Ipa Na Botija 500ml
aaff649a-8337-420c-8fee-55645c974e6d|7804350596335|Vinho Chileno Tinto Santa Carolina Estrellas Reserva Cabernet Sauvignon 750ml
ab097e6c-b074-4169-9a88-2219ad6bb110|7898557010657|Chips de Batata Doce Sabor Teriyaki Roots To Go 45g
ab1b744e-fd65-423e-a5e1-1ba54a98b0ad|7896336809430|Vodka Ousadia Abacaxi 500ml
ab1c585d-b9d7-4009-a49a-23b8c19df23f|5000267105161|Johnnie Walker Red Label 1L
ab2871d7-8c00-44c6-83ef-442a05aa82f0|7622210528216|Chocolate Branco Lacta com Recheio Ouro Branco 98g
ab29bb55-5ecf-4561-96a5-7f9a4030ee36|7809625209330|Vinho Tinto Cabeza De Piedra Blend 750ml
ab3424f6-f36e-45cf-b966-4928cc05fa19|5601096328303|Vinho Casal Garcia Rose 750ml
ab361c0b-3ba0-4a39-80af-ccc13efbaf91|7898063767052|Suco de Uva e Maçã Seleção Maguary 1,35l Garrafa
ab4e6999-a0a5-4ab4-8377-d1ef017fbc06|7894900911510|Refrigerante Kuat Guaraná 2l Garrafa Descartável
ab5c8013-7aa3-4b46-b8ad-a536af2133c3|7892840817763|Salgadinho de Milho Lua Parmesão Cheetos 105g
ab5d2bba-c866-4712-a645-5bb9b9e6b632|7804315014980|Chile Vinho Branco U By Undurraga Sauvignon Blanc Suave 750 Ml
ab725ab3-2f98-4fc8-aa29-4b929ca4f559|4126884100035|Suco de Laranja Natural 1l
ab79a792-60ac-4fee-8930-5d9cb1ab8ca4|7790805730013|Vinho Denario Humberto Canale Malbec 750ml
ab7b3988-f66a-49a9-a7ed-a870dad9283f|7898906925274|Cachaça Matuta Abelha Rainha Mel E Limão 300ml
ab82ec4b-6f76-405c-a7ba-1fae4be609ea|7892840820633|Batata Frita Lays Rústica Sabor Sal Marinho 68g
ab88a5de-4b5f-44f8-bbb1-74e997d5ec1d|7891079014172|Macarrão Instantâneo Ufo Galinha Caipira Nissin 93g
ab8e4995-6057-49ce-874e-c95459888836|7898960761061|Água de Coco Natural da Terra 1l
ab9c9d08-d9a7-436c-a3c1-4e21365d0bee|7891149440818|Refrigerante de Laranja Sukita 2l
abb8a691-23fa-4020-a283-2a11da6bc5fc|7896423419276|Confeito De Chocolate Ao Leite M&Ms Tubo 30g
abc043df-3aea-4b54-837b-25328199e989|7899465202110|Energético Vulcano Maçã Verde 473ml
abc2824e-cec0-44e7-a369-9a46fe2a9cea|7896514702065|Coquetel Duelo Coco Garrafa 500ml
abdbd48d-1d02-4fe0-8aaf-09e7f3507691|8410221801416|Licor Espanhol 43 Horchata Diego Zamora 700ml
abe3c937-6753-451b-bd55-50c1383e9322|8410036009090|Espumante Freixenet Cordon Negro Brut 750ml
abf2e27b-f3eb-49d9-a0e6-4d564e0e995c|7896262301022|Bala Mastigável Fruittella Vita C Morango 40g
ac0f80c7-f285-4e19-8512-257360855f6e|7892840822972|Batata Original Elma Chips Ruffles 33g
ac19e8e4-3e39-4f80-aee6-0e707732da2a|7898902479108|Água Mineral sem Gás Pôr do Sol 1,5 Litro
ac2376bc-c592-4ee1-9beb-688e70936dd2|7896110081250|Guardanapo Snob Fs 24x22 C/50 Pequeno
ac46eec4-e2a2-44ae-9497-ac359afa7d29|7891098041067|Chá Ice Tea Leão Limão Zero 300ml
ac4d326f-a58e-4618-8d96-a53c518648dc|7898634263174|Torraditas Low Carb Original Sem Glúten Leve Croc 120g
ac546c92-4d68-4566-92f9-684306d1e54f|7891991000826|Refrigerante Guaraná Antarctica Lata 350ml
ac589739-a20b-49f5-ba85-4a269ab523ed|7892840820077|Salgadinho Doritos Pizza 140g
ac65eace-db06-4821-b64d-3733f7b70fa3|7896623100912|Suco Sabor Tangerina Xandô 1,5l
ac6be7c6-64c0-4b68-8b26-da7251a1d3e5|7896447500370|Água Mineral com Gás Igarape Pet 1,5litro
ac740392-944c-4339-9b3e-30d917ca700b|5601271004954|Vinho Branco Chão Do Conde Reserva 750ml
ac74241e-801e-45b3-954c-8c242db01cff|7898970731313|Gelo Sabor Frutas Cítricas Beats Senses Coco Leve 190g
ac768e7f-1865-4601-a9eb-8c8aca550582|7898953148718|Suco de Uva Prats 300ml
ac7cd2a0-f497-4fff-b636-ef11dc1ad9b4|7790717000822|Vinho Tinto Argentino Bodega Gran Dante Malbec Dante Robino 750ml
ac9125df-4dc9-4eba-903b-c4d3171cffb3|7896100503533|Suco Pronto Aliança Uva Tinto Integral Embalagem 450ml
ac984878-e954-42d4-b0f0-c39e845197b4|7891000377543|Chocolate Chocotrio Nestlé Cookies & Cream 90g
ac9f5e6b-400c-4856-82c3-9af1c4f29167|7896023022579|Vodka Vorus Tropical 1l
aca626e2-a2c0-4c81-94e0-85e4f7406076|7898557010671|Chips de Batata Doce Teriyaki Roots To Go 100g
aca8dcd4-0e85-4592-8075-42b74f214885|7892840823191|Salgadinho de Milho Sabor Churrasco Fofura 60g
acc2330d-1e10-4373-86a9-057f7d0db2c3|5000213000700|Cerveja Guinness Draught Stout Lata 440ml
acd0b9bf-a276-4cc4-96ba-aac115b634cf|7898266440066|Refrigerante de Limão Dydyo Garrafa 2l
ace7a984-06c8-4d50-96fb-c08e402b1403|8054181282221|Vinho Tinto Oro Del Toro Espanha 750ml
aceaf799-fe5f-4552-8ab3-afd5d05ba068|7908919500020|Bebida Alcoólica Gin Spritz Sabor Hibisco Biarritz 275ml
acf48f35-17bb-46c3-8586-1423f8928acc|99999113021|Ice 51 Kiwi 275ml
acf4dcfb-2612-4b0c-b290-67a51913329b|7891991307185|Beats Red Mix Lata 269ml
ad0db4b5-1e01-4a67-8b30-a5bc5f04e25e|7891962051376|Bolinho Sabor Chocolate Duo Bauducco 27g
ad21eda9-c6fa-4def-b828-0ae7cb89d64d|7899975802725|Picolé Sabor Uva 40g
ad22f128-7f56-4c6b-97ca-d77d48185b2a|7898956109594|Suco de Laranja Suq 1,5l
ad23568f-832d-4a11-97f3-8c5a3f232053|7896262304351|Bala Mentos Fruit
ad26f479-df07-4d96-9317-f3d7d824290d|7898915949148|Cerveja Pilsen Puro Malte Império Garrafa 600ml
ad3b1495-0185-4931-a3ee-7564d2449b3f|7896579330012|Água Mineral com Gás Yara 600ml
ad45e3b2-e094-4590-82fa-0e69aea4f562|7892840814724|Amendoim Japonês Elma Chips 145g
ad4b418c-6f41-46ba-862f-034c4b143f80|7898422679392|Gin Eternity Maçã Verde 900ml
ad5a2199-3b5c-457a-9010-a32127b2af28|7898919902903|Suco de Manga Do Bem 1l
ad6578c2-1dcf-4a78-bf3a-1aeeed6b163d|7891149109739|Cerveja Americana Ipa Goose Island Long Neck 355ml
ada2d43c-7dd2-451d-aa57-52c70ad88fed|7896385802239|Água sem Gás Fonte da Mata Un 500ml
adac2e13-ca7c-4e11-bc99-1614d03419f4|7893218002576|Vodka Smirnoff 600ml
adc6ab28-adfc-4460-ac11-9d625cd4b6e0|7898955187043|Cerveja Nacional Furst Blond Ale 600ml
adddcbd9-1dcc-4518-963c-9b608664444d|7896594973027|Sorbet Açaí e Coco Twist Frooty 700ml
ade17b02-ab18-4cd5-b615-d118405a930b|7896547500614|Corote Combo Vodka 1l
adfa5a48-559a-4797-8bc6-7181f90521a4|7892840823405|Batata Frita Lisa Clássica Lays 115g
adfb2db3-76b3-41e3-bfa8-0a5f430cd036|7908228801658|Bala Fini Tubes Super Gigante Iogurte de Morango Embalagem 27g
ae0fe71a-58ce-477e-bb8b-b73163332482|7896445490086|Água Mineral Sem Gás Indaiá 500ml
ae16af7e-ecc6-4648-b8ac-6efcb3c54c6f|7891098000866|Chá Matte Leão Zero Limão 1,5l
ae198057-382d-448b-8059-4966224beecf|7896065870701|Energético Night Power Lata 269ml
ae2fbff4-3b05-4143-8af9-6bfbcae143bb|7896035210001|Sal de Cozinha Refinado Cisne 1kg
ae3d211c-31a2-40a5-a53b-74ef18a435c6|7898070110841|Suco de Uva Integral Casa Madeira 1l
ae3eace9-afa0-4095-9e85-5d36a2473025|7804668425105|Vinho Tinto Chileno Reserva Cabernet Sauvignon Carmenere Manke 750ml
ae44f0f0-9cbb-4577-a68d-3d5ccd188767|735201015163|Água Coco Vitória 1l
ae49960b-5dd1-4294-8c40-f20efdde2cb2|7892840268145|Snack Cottage com Ervas Panetini Eqlibri 40g
ae504276-f362-4c1e-8036-b75903c7b137|7896756805562|Vinho Rosé Bueno Garrafa 750ml
ae588159-ab59-4cd5-85f3-5e3ae6322df9|7804320116921|Vinho Tinto Chileno Carmenere Concha Y Toro 750ml
ae5a3101-8dab-43a4-aa30-b5e589a8dca5|8054181281255|Vinho Cabernet Sauvignon Rosé Oro Del Toro 750ml
ae5e3ba0-e23b-497f-bac1-c8e6708bd177|7891079013106|Cup Noodles Yakissoba 70g
ae84f34b-dede-4a5b-a971-8857d0477c96|7898694490398|Cerveja Praya Receita Clássica 355ml
ae9e6fc8-6240-403e-95dd-44141b6c71cd|7898904771606|Devassa Puro Malte Lata 350ml
aeb6387e-8b8e-4af8-8d64-175fe6489529|7808725412237|Vinho Tinto Malbec Chilano Chileno 750ml
aeb8dd49-83fb-4afb-83fb-78d52de9e152|7896037916123|Gin Rock'S Tradicional 995 Ml
aebd5bf8-6efc-46fc-860f-3800e45357bf|7892840818449|Salgadinho de Trigo Queijo Torcida Jr. 45g
aece8942-a249-4e53-9464-22c02df0eb77|7898996271251|bebida alcoólica de cachaça em lata 355 ml 51
aed4f3d9-8402-4c2b-922c-dfcdf857e9f0|8000254003965|Vin Ita Settesoli Wave Tto
aedd0fc2-c0d9-498f-85af-2303bdb5f2bc|7897736409749|Vodka Ice Limão Perestroika 1l
aee431c7-52f7-4964-a6c2-2953fb8d990e|7891150061040|Sorvete Kibon Ovomaltine 800ml
aeeeb651-c2b2-4b19-a6bb-bc04e152dee0|7897507404591|Bebida Alcoólica Mista Bob Pinga 975ml
af0857f7-2618-4c68-a194-7370c86a3005|7891098041883|Chá Verde Limão Antioxidante Leão 1,5l
af0e551a-548a-4045-8ba8-c23039610111|7896311710348|Barra Protein Crisp Peanut Butter 1 Un 45g
af1dc2d4-5cb3-4660-81d6-a6bca24383a9|7898080664822|Gin Sabor Melancia Intencion 900ml
af28007e-07c9-4179-9266-0900e4469be8|5025938004390|Vinho Branco Chileno Chilano Sauvignon Blanc 750ml
af2feeea-bba7-45e9-bf2d-72ddc9b38d9b|7896369614223|Batata Palha Mariza Embalagem 150g
af41cdc0-2406-497a-b75e-661787c63eb7|7891083611183|Espumante Bras. Chandon Brut Rosé 750ml
af505130-1b32-4bb3-8f71-ee25a40a66d8|7894900536515|Água Mineral Natural Belágua Garrafa 500ml
af534b9d-7b27-4865-8c71-e7891e567af1|7891000089279|Biscoito Recheado Nescau 140g
af7896ed-d86a-46e0-9c33-17903bc94e7b|7896388000809|Cerveja Cerpa Tijuca Lata 269ml
af79d9ae-6497-483c-8363-65663b192fda|7891083611145|Espumante Chandon Demi Seco Riche 750ml
af9333da-ab0c-44d5-aadd-7ca497618c2f|7891991298674|Refrigerante de Uva Sukita 200ml
afa7630b-b557-47d5-8e48-ee548f2c5d79|7891962071688|Biscoito Wafer Maxi Sabor Chocolate Bauducco 104g
afac25ef-5038-4118-8831-0eb76455cd4e|7898192030232|Suco Pronto Sufresh Pêssego Embalagem 330ml
afac9dfc-684b-4e76-81ff-44519e6f9bca|7891991307505|Cerveja Mex Cero Sunbrew Corona 350ml Lata
afb4e480-cdba-4785-9f1a-7db4013edb5a|7898976136020|Bebida Protein Drink Abacaxi Com Coco Beyond 269ml
afc7b10e-51a8-4928-8418-37fb98e6d4ab|7898968759015|Água Mineral com Gás Mamba Water 350ml
afe97440-8987-45d1-9077-3192b991a51b|7896594973065|Açaí Zero Frooty Pote 1,5l
afeacbc4-5055-4a88-a766-f5a3205f91b1|7896071019446|Macarrão Instantâneo Carne Sandella 85g
b007a848-849f-42ab-a18c-e6b31e7879b2|7891079008010|Macarrão Instantâneo Cup Noodles Carne Defumada Pote 64g
b012aba2-b802-4a63-8264-bccbafe3b8cf|7892840821470|Ovinhos De Amendoim Elma Chips 145g
b02c21c7-2150-4361-b32e-ab766e07242c|7893000394209|Margarina Cremosa com Sal Qualy 500g
b04758ff-7c71-4607-a480-e0d14b81d8b8|7896452112117|Espumante Casa Perini Brut Rosé 750ml
b064805c-5afa-4f1f-9996-f1d78f9e1a51|7898651400675|Chá Verde Zero Açúcar Turma da Mônica Melancia Yaí 200ml
b06b919f-93fe-4489-8503-85084dbea191|7896023010767|Vinho Salton Classic Tinto Trivarietal Suave 750ml
b07dd8cf-0fc7-4537-b4d9-687e9b02fa30|602883914735|Gin London Dry Burlone 950ml
b087aec8-7109-422f-bcd9-d0bd9462d9b3|7892840143022|Amendoim sem Pele Elma Chips 100g
b0948b48-594f-4255-9d72-091339fcae70|7898902465163|Agua Mineral Mar Doce 6l
b09770a4-9d0a-49fe-94f6-ce7f29a7c454|75496331075|Angostura Orange Bitters 100ml
b09b5f06-2527-4deb-94e6-a94d979152ed|7891150066342|Pote Kibon M&Ms 800ml
b09cb426-34c6-4d32-aac6-b42547b4ba51|7898230710102|Cerveja Pilsen Cristal Baden Baden 600ml
b09ef748-54b5-44f5-b57e-d663efb720e1|5602012444039|Vinho Português Alecrim Tinto 750ml
b0a0e45c-5650-4dab-a77d-1a0c662e4a22|7898953632774|Pipoca Sabor Chocolate Big Poc 45g
b0aab6d3-c2fa-497a-ab3c-889c63aff13a|7898377661954|Cachaça Amburana Cabaré 700ml
b0acf4a1-49ef-4d4f-a985-017402c32e3c|7622210561909|Bala Macia Morango Azedinha Bubbaloo 82,5g
b0b556fc-e824-4d89-af33-c9f32eefc818|78909045|Refrigerante Coca-Cola Zero Açúcar Pet 250ml
b0d47b92-2d51-4cbb-8548-f01da4fbc837|7896037912057|Vodka Ice Raiska 275ml
b0dbffc9-743f-4376-966b-3f99665cf1e2|8015273075466|Vinho Tinto Italiano Gutturnio Superiore Doc Antica Placenzia 750ml
b0deb082-5bb7-42d2-bc54-9de57def3fc3|7895144209142|Bala de Goma Sabor Limão E Ervas Com Vitamina C Fruit-tella 25,2g
b0ebd07b-7967-4b13-8b44-b0a7f001bc4a|7790290001193|Bebida Alcoólica Fernet Branca 750ml
b0f7bdde-db85-408d-a8a3-71b020dd1ff5|7896045506859|Cerveja Heineken Zero Álcool Lata 269ml
b10dc926-085b-4aa2-b89a-ef82a2ec149e|70847022305|Monster Energy Absolutely Zero 473ml
b10ec763-a538-45bb-a979-87796f351dd8|7897877000324|Aguardente Salinas Cristalina Garrafa 1 Litro
b1156ab1-438c-47e6-8f63-8c2e9e454076|7891141031878|Espumante Saint Germain Demi Sec Rosé 660ml
b115c773-66c9-427e-b62f-1448232fe3b1|7898377663002|Tnt Sport Drink Zero Frutas Silvestres 500ml
b1180352-7145-483d-ae35-e39c9f940fdf|7804315304708|Vinho Chileno Undurraga Carménère 750ml
b11a7339-1ade-4ef1-820d-d0b2212eb70c|7898923143156|Água Sem Gás Mineral Do Campo 500ml
b12f4365-885a-4e68-8bda-c39e478f2ec1|7896004012155|Batata Pringles Molho Picante
b138fe11-5393-4fac-b0d2-ff2847186cb6|7892840823481|Salgadinho Dinamita Pimenta Mexicana Doritos 60g
b1411941-6f94-439f-a7af-d2b5c544ba1a|7898730680028|Coquetel Alcoólico Aptk Moscow Mule 750ml
b167343b-83d8-4d37-a4bd-d6852dfb86c0|8000254005921|Vinho Italiano Branco Settesoli Wave 750ml
b16e56dd-6e0e-4f8f-b26f-fa15454b24e5|7808725404003|Vinho Tinto Chileno Tantehue Merlot 750ml
b1710680-3f94-4305-9cf2-adf17d4f6ef5|7891141016882|Vinho Tinto Country Wine Seco 750 Ml
b191287f-8637-4071-9615-67704941b40a|7622300861193|Refresco em Pó Tang Laranja 25g
b1b75f8f-0570-4696-bd94-d5cef62e4896|7897877000270|Cachaça Salinas Bálsamo 700ml
b1cb9097-3937-4d1c-8001-3ce1dee472bb|7897507403884|Whisky Jack James Honey com Limão 900ml
b1d9e16a-d215-4317-8fe6-90162a1862b6|7622210532985|Salgadinho Club Social Snack Cebola e Salsa 68g
b1e0666e-2c8f-4b70-8ee6-142fbf2f2b34|7898422678876|Vodka Eternity Açaí Garrafa 950ml
b1e28e00-7bef-478f-be1f-e68ecb5cefc6|7898955187166|Cerveja Alice Imperial Furst 600ml
b1e4028f-79ae-493f-890b-46dd5794078b|7891103213083|Água de Coco Carrefour 1l
b1f1b4d4-641f-48ff-a543-be480b4062ad|7892840815509|Batata Ruffles Churrasco 30g
b2043e4d-f267-47f7-a35a-e07523c4611e|7892840821050|Salgadinho de Trigo Sabor Churrasco Fandangos 45g
b2047280-1dde-4370-b823-84ff48b86d2a|7898951400177|Spray Espuma Easy Drinks Sabor Gengibre 260g
b21f504d-581a-4145-9979-83ecbb3cb253|7798108830218|Vinho Argentino Tinto Syrar Malbec Callia 750ml
b224b7e6-276e-47fb-835b-1b0ffd9ba972|7892840822866|Salgadinho Queijo Elma Chips Fandangos 35g
b23e7780-20cc-42e2-93e7-dcca416963a5|8032745260182|Vinho Branco Del Salento Malvasia Bianca Velea 750ml
b2473569-a72d-44ec-a3ae-7223b058a567|7894900051155|Fanta Uva 310ml
b286fff8-77ee-41d7-b7b0-1f7493a6d73a|7896005310106|Néctar Tial Pêssego 330ml
b28a6ef2-b9ea-4409-bedc-0e7effaab711|7897344800105|Água Sem Gás Naturagua 1,5l
b28f6988-53ef-42e2-95d8-1241df916cad|7898553442933|Suco Sabor Laranja Blend Natural One 900ml
b2ce7a46-efb8-4feb-bd10-d067c72f9cf5|7892840819996|Batata Frita Ondulada Ruffles Sabor Baconzitos Elma Chips 35g
b2d0367e-b273-42c5-9a39-78fbdab07e17|7896062600066|Farofa Solito Premium Bacon 300g
b2e71154-245f-44e7-8005-4feca959f2b3|7896024760302|Biscoito Salgado Água E Gergelim Piraquê 215g
b2ea92ce-2518-4093-888f-00a9f2799726|7896024799975|Biscoito Doce Recheado Piraquê de Chocolate Embalagem 100g
b2f79be2-2286-47ec-a6c6-68e8e7bce8a9|7892840823078|Salgadinho Bacon Elma Chips Pingo Douro 76g
b30143eb-b38d-405f-9be5-f9ac824ed36b|7790036971889|Vinho Tinto Vina Mayor Blend 750ml
b309b0c9-ffec-4712-9261-3a7e7863069d|7899970400674|Chocolate Wafer Mais Ao Leite Hersheys 102g
b30abfd3-a9e3-4fe0-9eab-8b6c9db4c817|5604816000701|Vinho Branco Opta Dao Garrafa 750ml
b31081f1-d3ee-46a0-bb65-a2b711467a66|7892840825072|Salgadinho de Milho Sabor Presunto Fandangos 21g
b31a6f6d-5e8f-49d6-80a9-50dc8cd433d5|7896547501406|Coquetel Corote Tutti Frutti 500ml
b3247896-5fb0-4613-9826-8e042b39616a|7730950810048|Vinho Tinto Braccobosca Ombu Tannat Reserve 750ml
b35020a1-97ab-4fc1-a6ac-c97203049782|7898970731191|Gelo de Coco Leve com Limão e Gengibre Xeque Matte 190g
b362e355-df2f-48ca-b728-2a1b676a219a|7896445472600|Refrigerante Indaiá Guaraná Garrafa 2l
b37a2aa3-0e92-4e4b-bab9-0bd8dedeb568|7898955187067|Cerveja Nacional Furst IPA 600ml
b3a24b5a-a62a-4c1a-9f55-6ce1bfff2bfc|7891008109849|Chocolate Garoto Ao Leite 100g
b3a84c14-f2b2-410d-80e4-97840fafbfba|7622210592750|Biscoito Recheado Trakinas Chocolate 126g
b3d04291-eda6-45b6-8ce1-1b95c7ee22fe|7896266104070|Drink Express Goes Grape Cool 600ml
b3f90b2b-26bb-4eb8-acea-0a22d8a9c7c8|7898066560155|Água Mineral Kaiary Pet 498ml S/Gas
b4028e70-d178-4d2a-b5e3-efbbbc1f9688|7894904678297|Sanduíche Hot Hit X-Burguer Molho Barbecue Seara 145g
b41318c0-3e36-45c2-9fc5-b3329a249614|7896005309964|Néctar Tial Kids Manga Caixa 200 Ml
b416e1e5-7876-4334-becf-6177afc180f3|7896756804701|Espumante Nacional Miolo Seival Brut 750ml
b4196281-de8c-4c90-ab9c-ed5fafe2b0d4|7896000597229|Suco Maguary Tangerina 900ml
b42adec9-a1ce-400c-ae26-97065b90d9ea|7892840821722|Popcorners Sea Salt 57g
b4320b59-737e-445f-bbc6-a8feee919ec5|7804320365039|Vinho Chileno Concha Y Toro Marques Casa Concha Tinto 750ml
b4346cda-0cdf-4b99-90cd-27aabc36cc4e|7896436100581|Água Mineral Sem Gás Água da Pedra 5l
b4374b0f-6685-421c-aab0-28a01e029c8e|1220000250222|Energético Monster Ultra Watermelon Zero Açúcar 473ml
b45e5d24-d91b-46e2-9fc2-c3284ed7f5c6|7891000100103|Leite Condensado Moça Tradicional Abre Fácil Embalagem 395g
b45ee996-4eee-42b3-8f41-7675553ff4e7|5056025434523|Cerveja Brewdog Hazy Jane 5% 330ml
b467ac8f-d5f2-4b5c-9fd4-dbe74cdc01a0|7894904268573|Mortadela Defumada Fatiada Seara Gourmet 180g
b47fdb9b-7307-4720-8f5e-13fa5cdad919|7898192030744|Suco Pronto Su Fresh Laranja 330ml
b48034a3-0949-4d0b-8012-45a23e7a332f|619205146217|Água Mineral Vitoriosa Sem Gás 1,5l
b492973e-4126-4340-a297-68f3207ec09e|7892840817886|Salgadinho de Milho Tubo Sabor Queijo Cheddar Cheetos Elmas Chips 32g
b4aa096f-1229-4b0f-a696-6606929d7828|7898300750120|Energético Tropical Baly 2l
b4aabf8a-0454-4ebc-ba17-51ac10c9521d|7622210568601|Caixa Sonho de Valsa e Ouro Branco Sortidos Sabor Chocolate 220g
b4b502d9-87e8-4602-aeab-2a92f30653c8|7897507404836|Bebida Alcoólica Mista Jack James Melancia Watermelon 900ml
b4caf9e6-ab56-4b0a-b3d8-6b6c5a6538d5|7891141026676|Vinho Frizante Saint Germain Rosé Garrafa 750ml
b4daabaf-f05d-4049-b2db-639f84342c2a|7808725403044|Vinho Branco Chileno Tantehue Sauvignon Blanc 750ml
b4e46e43-572c-44d3-ad9b-850633740ac0|7808725404706|Vinho Chileno Chilano Carménère Tinto Seco 750ml
b4eb45a7-be02-433c-93e1-0de30361eddd|7898955617526|Queijo Mussarela Fatiado Président 150g
b4edc175-6a3c-4bf7-b485-3a66a16de69b|7896024729095|Biscoito Pizzaque Piraquê Pacote 100g
b4ef7f3a-505c-4380-9c41-357aab01a814|7896756806415|Vinho Branco Chardonnay Kaipú 750ml
b50fcbf0-d748-4cc7-94c6-2fe59f977789|7898961748894|Cerveja Artesanal Tropical Hazy Ipa Aura Hocus Pocus 500ml
b527d710-2562-432f-aff3-6ce18195e4e6|7898946900019|Chimichurri Br Spices 70g
b544a93c-b77f-4b12-b3ab-22c6c287c738|7804300003227|Vinho Santa Helena Reservado Sauvignon Blanc 750ml
b5470793-f934-475c-b62a-ac9c81353c26|7892840825331|Salgadinho Doritos Queijo Nacho 257g
b56cfd56-c21c-4e73-aa1f-8459ddd404d2|7895000504466|Kombucha Uva Taeq 355ml
b5a5403f-3aa3-4125-88b5-4145c6eac630|7896336006624|Paçoquita Original Santa Helena 18g
b5d6dd26-bb86-4cb4-b120-069f3a72d94d|7892840819835|Salgadinho de Trigo Churras Sabor Pão de Alho Torcida 45g
b5e05d6e-9acf-4bb1-ada5-a8d3b5218d28|7891025115595|Yopro Iogurte Líquido 15g de Proteínas Morango 250g
b5e13076-8208-4a77-8bc6-30256ef09286|7891000889701|Biscoito Coberto com Chocolate Calipso 130g
b5e2b4ba-75ef-4d72-9d2f-b04427d4acd4|7896371000410|Cerveja Tipo Bock Rubine Therezópolis 350ml
b5e64a4e-8d40-4198-83c9-e025ec606abf|7894900010398|Refrigerante Original Coca-Cola 220ml
b5e821b2-4dc9-4d6e-85c7-21d3ee840f8e|7896000596376|Chá Branco Pitaya e Amora Zero Açúcar Natural Tea 1l
b5f84659-9ff3-45a7-a697-ffe520cf95cf|7891000276914|Chocolate Classic Ao Leite Nestlé 90g
b5fb2c97-8e07-4702-af1e-7dfe4c61fafe|9002490243678|Energetico Red Bull Sugar Free 355ml
b5fbd727-5307-4835-a310-8cfbb613f24a|7898994912804|Gin London Dry Atlantis Garrafa 750ml
b6055fcb-909f-41da-be93-732cc4f3e3fd|7898279790417|Bala Dentaduras Fini 80g
b6057e5e-f016-47ee-aca3-205c28f2bb81|88004144708|Licor Canadense Fireball Whisky com Canela 50ml
b6189b34-faa7-4a30-b48e-b765d062a608|1220000250079|Energético Melon Mania Zero Açúcar Reign 473ml
b61a385e-b244-4180-a4b7-2eeec53a1aad|7791728246339|Vinho Tinto Malbec Serie A Zuccardi 750ml
b62a21f3-888a-4c38-8dac-453e3901210e|7893218000343|White Horse 1l
b63d8e77-e00b-475d-83cb-8173e50c18af|7898070395507|Bebida Mista Fiu Fiu Ice Morango e Maracujá 275ml
b657b58b-c4cb-4feb-ae68-6f28498a42e8|7898906467309|Água Mineral Sem Gás Gold Claríssima 1,5l
b65eff4b-bd13-4db5-a17e-3da980037dcf|7891991002653|Refrigerante Soda Limonada Antarctica 600 Ml
b6b922c9-9cf2-44cf-9a31-8e54932cbfae|8002153232132|Vinho Rosé Conte Corsano 750ml
b6ba0d7b-b475-4525-8970-6e213ee593fa|7891991014090|Refrigerante Baré Guarana Garrafa 1l
b6d2eb4a-ff2b-4cd0-8b61-8667dddf79b0|7896063280144|Snack Integral Vitao Sabor Queijo Sem Gluten
b6dd68c7-f965-4313-97ef-1d5f48be9f9d|5602182730635|Vinho Portugal Branco O Jornaleiro 750ml
b6f1c5bc-fae8-408a-bda5-3a1984c16acd|7891991010962|Cerveja Antarctica Latão 550ml
b6f71c5d-8487-4c94-8b36-7fbe6e4a6a4b|7898635644446|Tempero Para Batata Frita Heinz 70g
b6faaf86-56f5-4cf4-b1dc-2e80228a23d7|5011007023331|Whiskey Jameson Caskmates Ipa Irlandês - 750 Ml
b6fc3816-4670-4739-baa7-4d6dd420c529|7896092503573|Vodka Askov Black Frutas Silvestres Garrafa 900ml
b7032f25-d93a-4c8f-a959-cb56000e242c|7898922047172|Suco Pronto de Uva Integral Del Nono 1,5l
b70fb747-b580-42f6-a828-b18738362e6d|7891008109863|Barra de Chocolate Branco Negresco Garoto 90g
b714bf10-2080-4e31-9221-800ee110a60e|7898965716158|Suco Villa Piva Integral Maçã, Canela, Gengibre e Hibisco 300ml
b714e25e-1fa9-46d5-99c9-4084406d447b|9322214011407|Vinho Branco Yellow Tail Moscato Garrafa 750ml
b71d6409-8484-4c13-81d3-2c242c60bef9|7898692300859|Isotônico Natural Jungle Limonada 500ml
b73d3a1c-41f0-4b92-9527-0bdbdbed3e1c|7896005308837|Suco Néctar de Pêssego Tial 200ml
b74d4073-870e-49ef-be06-e7be9d0d7acd|7896435328535|Água Mineral sem Gás Inga Sport 510ml
b754f170-ee45-4919-8636-65dae11963d6|7898966809224|Vodka Yvy 710ml
b759ca8c-5488-462f-ba3e-a8417c20759a|7804679292833|Chile - Vinho Tinto Metropolitano Carménère 750 Ml
b772c6f9-bb62-4b87-b467-ab9701ff6777|SM00201065176|Energético Enerup 2l Und
b772d3c8-1cc3-4c3c-8baa-8251ae17f19b|7899916918829|Suco de Laranja Natural One 1,7l
b7986d9e-d576-496c-8d75-fb6400e39189|7896000596390|Chá Pronto Natural Tea Branco com Amora e Pitaya 355ml
b79a4e05-3534-4bb6-9e64-7f89ed9adeee|7891515486389|Frango Congelado Perdigão Na Brasa Sobrecoxa Ao Molho Chimichurri Embalagem 800g
b7b19494-1959-4b3b-979c-72a9ec6e757f|7898996354046|Água Mineral Sem Gás Nova Aqua 2l
b7b3cd9e-cd72-472a-b68a-199fb13c5fed|7892840817947|Batata Frita Lisa Clássica Lays 45g
b7b64b6b-ce72-4c48-971c-6fd4d5013939|7891079001004|Macarrão Instantâneo Turma da Mônica Carne Suave Nissin 85g
b7c15254-f19c-4c28-8815-57a8e0605f73|7896024761316|Biscoito Recheado Sabor Limão Piraquê 76g
b7dba735-76b9-4c50-bec9-ccf75e177e71|7891991295314|Cerveja Duplo Malte Brahma 330ml
b7fe92e2-ee28-4b37-8dc1-cb91c919a91e|5000291024056|Gin Tanqueray Flor Sevilla 50ml
b80a3ef3-ce70-4b3b-90f9-15eadc798606|7898622961129|Cerveja Wals Berliner 600ml
b81c33a2-35a4-4312-9f1a-c96a5b2300e9|7898230716616|Cerveja Baden Baden Pilsen Cristal Lata 350ml
b81e6da4-0713-426a-813e-5631b6b972a3|7892840822538|Salgadinho Palitinho de Trigo Stiksy Clássicos Elma Chips 30g
b83e2e43-94a5-45b9-8c6e-c87f7655e2cc|7894900501001|Isotônico Powerade Uva 500ml
b83fec94-6ef7-43bf-b876-20bfd927dbb4|618341124806|Gelo Saborizado Sabor Melancia Gela Ai 185g
b84a3636-5ea6-4a02-aa7a-501076505ce1|7896052600724|Água Mineral com Gás Schin Garrafa 500ml
b85f6e40-948d-469f-8e97-4eb985ba4ef0|7891141032219|Suco Gaseificado Aurora Tinto 275ml
b8688baa-5bd2-4cb1-b205-cd9a30814e91|7898929988836|Wals Session Citra Puro Malte 600ml
b872fc65-c235-4a85-a2c4-9e9c36084c96|618341194540|Gin Tradicional Invictus 900ml
b87b24be-17f5-4893-a44b-b85937c29d28|8000254005907|Vinho Wave Rosato Rosé 750ml
b883fd9e-e12b-4dcd-827d-9597a6380c90|7896436102530|Bebida Energética Zero Açúcar Elev 2l
b889f612-d400-440b-9dae-537b61fd0820|7898125510077|Água Mineral Sem Gás Aguacrim Garrafa 2 Litros
b88a08be-5c3f-44b8-925d-ba4db3fbfd62|5900273003645|Cerveja Antarctica Sub Zero Lata 473ml
b89eb634-f8d1-46f8-b656-677de57a3b42|7804300122805|Vinho Gato Negro Carmenere 750ml
b89f60ba-feb9-4c9e-b600-dfba515b93b1|7898968881365|Picole Capelinha de Caja Zero Açúcar
b8ae1f97-2f30-43ed-8189-e6ae60452c83|7896050201459|Bebida de Vodka com Blue Berry Easy Booze 275ml
b8aeb2b2-038b-49be-88fd-65ab172338b2|78938847|Bala Halls Morango 28g
b8b3774d-20c9-40bc-abb4-bc2e91f59a01|7896756805234|Frisante Bra Almaden Rose 750ml
b8bc6286-cf02-401a-bb9d-d365fed55651|609963377817|Vinho Tinto Argentino Malbec Toro Negro 750ml
b8e759d9-331e-4144-8c2d-0d24e65b19af|7896005311684|Suco Misto 100% Integral Uva E Pera Tial 1l
b905bcd5-6ab5-4a5e-91e8-13af10363b8e|7892840267940|Snack Eqlibri Panetini Sabor Queijo Suave 40g
b90dcef7-c38a-4908-8693-3cf8c7458306|7896005302040|Néctar Tial Pêssego Caixa 1l
b9166ded-274e-4950-b369-4e217d9cb3e6|7898070110988|Suco Integral Orgânico Casa Madeira Uva Vidro 1l
b91b7020-a711-48c9-a123-1a0bdf868c86|7798119111146|Vinho Argentino Malbec 2017 Eco Valley Bodega Alandes 750ml
b93bb5c7-dd8c-41ac-8e9b-1174600984d1|7898925943020|Cerveja Appia Colorado 600ml
b9407df5-8535-4a31-b44c-40ccdf8a12d7|7896005809501|Bebida Láctea 3 Corações Capp. Chocolate 260ml
b950de1c-ff0d-446d-8e2d-91db97bd9595|2700001021179|Macarrão Instantâneo Nissin Turma da Mônica Sabor Tomate Suave 85g
b9576edf-e4bd-4f43-bcb4-9bf52308a380|7898005516182|Água Mineral sem Gás Ster Bom Garrafa 1,5 Litro
b966094e-ea1a-4f44-8de7-d9d36449f6ee|7892840818142|Batata Frita Ondulada Elma Chips Ruffles Sabor Churrasco 115g
b982c35f-15d4-460a-898c-696b5913e783|7898617581370|Refresco Sabor Guaraná Com Açaí Maratá 25gr
b9ac9942-b6c7-42ce-8bdc-7b7b879a27f4|7891091063813|Batata Frita Scrusch Churrasco 50g
b9af65e3-3469-4935-b39c-49ee82e8bbc4|7892840821708|Salgadinho Sabor Cheddar Patas Cheetos 115g
b9cb23c1-d8d4-4807-b50a-2d97b1f6f17a|8055684024813|Vinho Italiano Codici Masserie Primitivo Puglia Tinto Garrafa 750ml
b9dff730-348b-4479-9b83-4ee18b1036d0|7898962528013|Cerveja Laut Pilsen 600ml
b9ff384e-ba6e-4ad5-884c-3031bbc516b3|7898636194193|Soro Reidratante Sorox Morango com Laranja 550ml Hidratação Rápida E Reposição de Sais
ba05cbc8-84b1-42af-a81b-3ebbd305c107|7898605254163|Drink Pronto de Tangerina Mikes 269ml
ba086118-9ba2-40a9-bab6-b0859101db92|7894900504002|Isotônico Powerade Mountain Blast 500ml
ba08ce1a-c5d6-45b5-867e-56b2185303ad|7896385802246|Água Mineral Natural com Gás Fonte da Mata 500ml
ba0dc324-7e3a-4ab0-8458-36d92452abfd|7898157040139|Cachaça do Barril 500ml
ba1e9c4a-f9e6-431b-ae99-23bda179d70c|7898005514225|Picole de Coco Confeitaria Sterbom 60g
ba22576a-ae5c-416f-9688-afa188e3b01b|7892840818364|Batata Frita Ondulada Original Ruffles Embalagem Econômica Elma Chips 300g
ba35399b-2efd-46ba-8ee9-762db0f90dad|7898929068095|Bebida Energética Power Zero Açúcar Kina 500ml
ba3ca1a7-5c4c-4a86-9e44-d71b5ae5fe3e|7891149105564|Beats Senses Lata 269ml
ba3e4e5f-17a9-45d9-9600-07e3d2afe5ef|620213190000|Gin Bombay Sapphire London Dry 750ml
ba4f3e5c-6830-4445-a79c-103a5416fec1|7898005510838|Picole Sterlapis Chocolate Sterbom 40g
ba99bde1-be54-408b-8c18-99311e723a03|7898339117000|Licor Fino Sabor Bem Casado De Doce De Leite Com Maracujá Marca Desconhecida 1l
baa52ad2-cdc1-42ae-8beb-774f35650de1|7898620850487|Tequila Tequiloka Gold Garrafa 1l
bab1d942-5aa4-48ec-8c9f-ecdcb1593cf2|5000267014005|Whisky Johnnie Walker Red Label 750ml
bab4377c-661b-4bd2-afaa-b2b79099a308|7891095911592|Batata Palha Extrafina Yoki Pacote 190g Embalagem Econômica
bacba5fa-f87c-43c3-bb1a-a149d2e81054|7896306617492|Chocolate Wafer Peccin Dark Trento 32g
bacd6252-584c-40a2-933d-3f471b9bcf9f|7896436105081|Energético Elev Pink Limonade Zero 473ml
bad921d6-0340-453a-81c6-e2f0a9eaac2f|7891098000644|Chá Matte Leão Diet Copo 300ml
badd6f52-b890-481f-8459-1a80451cfa4a|618341194564|Gin Tropical Invictus 900ml
baf1ee22-5347-40bf-b6cf-041573490604|7896244138875|Sal Refinado Garça Pacote 1kg
bafd76e9-e973-49e8-8e50-a5dcba50afbb|7896579390016|Água Tônica Yara Pet 350ml
bb0624a3-980e-44a6-b446-1bab6e642849|7798123970463|Vinho Rosé Argentino Las Perdices Malbec 750ml
bb1545a5-1dd1-46d6-9009-c7575ca477f0|7896336010072|Amendoim Crokissimo Levemente Salgado 400g
bb25c584-4f35-4974-95b9-ab258f310118|606529933715|Cerveja Forrozeiro Cream Ale Vierbrauer 500ml
bb2a67ce-311b-481f-bae2-4ba4439fc7e3|5000182004020|Whisky Envelhecido 12 Anos Grand Old Parr 1L
bb6c6efd-a8e9-4022-a4e3-8c3b71f9c070|798190231204|Bebida Mista Xeque Mate 473ml
bb86844c-408c-4cfb-97fc-7b42be517afe|7896062800145|Água Mineral Nestle Natural Com Gás Pureza Vital 510ml
bb86f185-23cf-4294-af20-9ec1de745249|7898007220834|Energético Blue Ray Energy Drink Garrafa 350ml
bb8f0583-26c8-464c-9abf-3476edb9a3f8|7622210533005|Salgadinho Club Social Snack Churras Na Brasa 68g
bb970eeb-8efa-473e-9bbb-3277f42a15d1|7893218003795|Bebida Mista Alcoólica Gaseificada Watermelon, Mint & Tonic Infusions Spritz Smirnoff 269ml
bb9d4845-856e-407f-8663-a6718ebe2bd7|7891991298575|Cerveja Midway Sleek Goose Island 350ml
bba253c7-5e52-4b29-9f9d-8b7dca493758|7892840815950|Batata Lisa Sabor Frango Grelhado Sensações Lays 80g
bbadb655-a8e5-44a6-8772-76cd72029010|78912366|Chocolate Branco Baton 16g
bbb516c5-e69f-4175-980f-dc32d658f900|7898649351378|Chips de Tortilla Frontera Picante 125g
bbc80f14-4c6c-4f45-ac03-e2bf6d27070a|7896278302686|Pipoca Premium Com Leite Em Pó Integral Bokus 60G
bbca43d6-318a-4b80-a994-315bebc81225|7892840824884|Batata Frita Lisa Sabor Picanha Brasileira Lays Pacote 62g
bbe10ff9-8ace-4499-8a79-9a5cf788d4b4|8019873978165|Vinho Tinto Italiano i Muri Primitivo Puglia Garrafa 750ml
bbe33b0b-1f6c-4acc-b75e-11bfdeab9ccb|7898951400511|Easy Drinks Mix Mint Manga com Hortelã Beats 50ml
bbf5befb-8d17-43f9-8895-cfe126551acc|7892840821067|Salgadinho de Milho Fandangos Sabor Bacon Elmas Chips 45g
bc037907-b977-44da-a415-ec9f188ac297|7896625211036|Bebida Láctea Viv Protein Sabor Doce Leite Vigor 250ml
bc079b1b-aa5b-4c24-bde7-0adadae19c4c|70330633988|Isqueiro Mini Bic
bc0cb9c7-17e8-45a6-b1b9-ef37799c7784|7622210696465|Refresco Clight Morango 8g
bc137c19-c779-4153-822b-e2a2ea874eb9|78935495|Cerveja Heineken L.Neck 250ml
bc17325e-9c71-4435-b059-848324f13be4|7622210570536|Chocolate Intense Meio Amargo 40% Avelã e Crocante Lacta 85g
bc593b1a-f4be-42c4-914e-7458a534c80d|7896062801050|Água Mineral Com Gás São Lourenço 510ml
bc5bbb2a-0cb6-4114-8ccb-5e5585af9247|7892840822033|Snack de Batata Cheddar Elma Chips Ruffles 100g
bc66f5bc-c999-4265-a903-e923253ca001|7897877000492|Cachaça Salinas Ypê Garrafa 700ml
bc68ff56-87b8-4a09-887d-0d6f52844ac9|7895000527847|Água Mineral sem Gás Qualitá 1,5l
bc69b756-dcde-4b73-8117-2bcdf31831e9|7896024761637|Biscoito de Leite Maltado Black Piraquê 132g
bc6c1bf1-6ff5-4344-967b-5117f6f4d4f0|7894900360394|Água Tônica Zero Açúcar Schweppes 220ml
bca5893c-815d-4200-94ad-8ad1223b50ea|7892840818258|Ovinhos De Amendoim Elma Chips 65g
bcb13ac3-5cac-41b8-9dcf-36b7776ef2a8|7791250201011|Vinho Argentino Tinto Cabernet Sauvignon San Telmo 750ml
bcc9db7a-b8ae-464c-9811-ff2b5065cece|7798123970401|Vinho Tinto Argentino Las Perdices Syrah Viognier 750ml
bcf20419-8146-499c-803f-fc00802f88f2|7808725400838|Vinho Branco Vetisquero Reserva Chardonnay Garrafa 750ml
bcfd23a6-eb7d-4c61-8c5b-b3fbaa1fdb7e|7898646710604|Cooler de Vinho Gaseificado Haller 350ml
bd00e223-eb23-4fae-88bf-117f4e7f75a1|7896685200643|Vodka Red Fruits Kriskof 900ml
bd2975c5-beef-4c1b-9ff5-ac358b380a68|7896336810498|Coquetel Maça Verde Ousadia 350ml
bd321b13-24c3-49ee-832c-cc46501d79f7|7898994541721|Água Mineral Floratta Sem Gás Pet Com 1,5l
bd4d6d1f-63b2-4faf-a013-0f565945e907|7893218003955|Cachaça Ouro Ypióca 965Ml Mestre
bd5e14e4-bec4-46a2-93f4-d84ce920a707|7898045270778|Macarrão Instantâneo Germani Galinha Caipira 63g
bd63d953-ce4f-47ab-b716-4d99088df234|7898003541957|Suco Pronto Néctar de Tangerina Suvalan 200ml
bd65065c-1462-4832-b186-8051363bd84f|7898942000317|Água Mineral Natural Sem Gás Imperatriz 10l
bd6cd7ec-fdba-44e1-9a13-bd8b59ef8368|7896002312509|Salgadinho Snack Intense Sabor Nacho Queijo Cheddar Takis 75g
bd6d0899-64f7-4c4e-beb0-a42fa80052d7|7897279300053|Água Mineral Sem Gás Belágua 1,5l
bd917bc1-8dd6-4750-ade4-9d5fba197074|7898386200021|Água Mineral com Gás Frescca Garrafa 1,5l
bdbf39fb-abe0-40d0-8b6f-2b2a001644d5|7896468700049|Água Mineral com Gás Fonte da Ilha 2 Litros
bdc9a02c-2bbb-4b14-aa93-1853722eb8a5|7892840822347|Salgadinho de Milho Queijo Nacho Doritos 75g
bdcd38d6-6a0c-4777-8a01-e0ae0116191f|7894900530056|Água Mineral Natural Sem Gás Crystal 5l
bde0d78e-657c-4983-9eb3-24a284bae32d|7896102508994|Molho de Alho Quero 150ml
bdebac0b-72b0-46ef-8d08-c90c6912d9ce|7893000069732|Pizza Sadia Marguerita 460g
bdf6a4da-e094-45a5-a390-f6bd84ad0300|7896045506040|Cerveja Heineken 0.0% Álcool Lager Puro Malte Long Neck 330 Ml
be083fa4-346f-4bcc-949c-ee24fc8b6596|7791540044519|Vinho Tinto Argentino Finca Las Moras N2 Dadá 750ml
be10f5f3-c42b-4343-b883-dfef2f849090|7622300847753|Chiclete Trident Melancia Sem Açúcar 25,2g
be3255fc-0a4b-489d-918c-455a00bbcffe|7798353192772|Vinho Cordero Con Piel de Lobo Torrontes 750ml
be45e5a3-9a7f-4424-8ca0-7c05cd335d7f|618231621880|Gelo de Coco King Sabor Maçã Verde
be6c5bab-9f6e-4b60-a2f9-608b9986e9a8|7896092502378|Coquetel Ice Askov Limão 275ml
be877d31-417d-4157-94a3-e8ef2aedfe1c|7891000325131|Bombons Nestlé 251g Especialidades
be9828e6-ae56-41cf-9222-14521ddb5d7d|7892840820053|Salgadinho Rock In Rio Sabor Pizza Doritos 48g
bea19d06-8b75-43e0-bbd9-6db8b3bc76e6|7896023011115|Vinho Brasileiro Salton Paradoxo Chardonnay Branco 750ml
beb7a97c-e12a-4073-b823-ff945fa3694e|7896005805008|Cápsula de Café Espresso Supremo 3 Corações 10un
beba2704-48b0-4b4d-94e6-b95510b93ba6|5011007003029|Whisky Jameson Irlandês 750 Ml
beba86d1-97e4-4e8c-b18b-cf5147480d02|7896037918738|Gin Rocks Sunset 1l
bec74fe2-258d-4627-8aa0-4a0ad23d1513|7898929064868|Água com Gás Benevi 500ml
bee6a6b5-b5d4-43ca-8bbf-a8f86eb1074b|7897395031657|Energético Energy Zero Tnt 269ml
beef1e6e-a96d-4426-80f2-e6bd59dd75f6|7804315013730|Espumante Chileno Brut Rosé Undurraga 750ml
befefd83-02a6-4563-803f-4d13e4142a64|7891050003638|Whisky Bourbon Jim Beam White 1l
bf0ac70e-254c-4e08-98f4-59c97704e7f5|7898215157113|Bebida de Amêndoa Almond Breeze Chocolate 1l
bf0f697d-cf3d-45c4-918e-d1c10b8de112|7896336810658|Coquetel Alcoólico Green Fruits Ousadia 300ml
bf10a252-bfe8-47f9-83c8-5f3bd1e4c160|7892840142124|Amendoim Frito e Salgado Elma Chips 40g
bf31baec-7987-449a-8ab3-8b0067829663|7898729080075|Xarope Para Coquetel Daiquir Sabor Morango 250ml
bf5561d4-32a4-47d2-98c2-957a5a9417c4|7896371000366|Cerveja Session Ipa Therezópolis 355ml Long Neck
bf62ba36-c297-4d5a-8702-a3e9f532dc91|7892840823009|Batata Chips Sabor Churrasco Ruffles 32g
bf9bce63-e24a-404d-bb6b-263e5c1bb389|7898906925212|Cachaça Matuta Cristal Garrafa 300ml
bfa7f0f1-8705-4320-aebd-1857a1f421f5|7891149103041|Cerveja Brahma 1l com Garrafa Retornável
bfb33827-5fbc-4396-9d83-59322fa419a0|7892840823085|Salgadinho de Milho Sabor Queijo Cheetos Onda Elma Chips 190g
bfbfaadb-1dbd-4070-8e67-bbaf37e62f41|7898960422023|Suco Pronto Tangerina Villa Piva 1litro
bfc0c5b6-98a7-42cd-a60e-c473baedc7e1|7793440702926|Vinho Argentino Benjamin Nieto Senetiner Chardonnay Branco Seco 750ml
bfd36c68-362b-4cd2-8375-a0038b65dfcf|7896092502453|Vodka Askov Premium 900ml
bfd6ca8f-3357-499f-a121-ad04dbd66174|7622210571632|Refresco em Pó Sabor Tangerina Tang 18g
bfe43da9-27ee-45cf-b327-6f63785ce419|7898929988256|Cerveja Puro Malte X Wals 600ml
bfeacc34-4f1a-43b1-b865-faf5249383d4|5602720214054|Vinho Rosé Cartuxa Ea 750ml
bff6a622-1149-4544-957f-de1f26400db2|7898651400866|Chá Preto Gelado Sabor Limão Zero Açúcar Yai 450ml
bff9e575-dcb8-4b73-9a38-9b84bd9b99b3|3092719700125|Xarope de Cereja Teisseire 700ml
bffa0231-425e-43f2-a07b-64c474c4d69f|4026134001030|Batata Frita Original Ruffles 167g
bfff1f9a-99cb-4814-a227-c7c13dec8d66|7896623100509|Suco de Laranja Integral 100% Fruta Sem Açúcar Xandô 900ml
c02448f3-9347-4f5b-8b03-efac03f6eee9|7897110000258|Vodka Black Leonoff 900ml
c033b82e-0905-49b6-9235-5095bd7dcbdb|606529295448|Kombucha de Lavanda Chá Vivo 375ml
c04c9434-5108-4f6e-98b2-4805292d25ff|7896037918899|Gin Rock'S Watermelon 995 Ml
c050ea1f-bff8-472a-99d7-36a99e7ce9aa|7896245701450|Salgadinho Mikão Presunto 140g
c055787d-cdda-42b1-b8eb-2af3fcc3481e|7896045507115|Amstel Vibes Limão Lata 269ml
c07a0ba8-e03c-42b2-ae37-61f5bd90df7c|7898192032069|Bebida de Soja Sufresh Soyos Maçã Caixa 1l
c08784ae-d10c-4101-98ae-a26d9793b438|7891091063370|Batata Palha 105g Scrush Sao Braz
c0966f63-0d2b-4136-bff1-c0f18da63709|7891121285000|Licor de Gianduia Stock Garrafa 720ml
c09a441f-1782-427c-ab44-0a1917cf5289|7898968764101|Bebida de Aveia Orgânica Sabor Baunilha To Go Nude 200ml
c0c1167a-c256-4709-96b4-74d29b52f667|5602947000102|Vinho Português Tinto Seco Quinta da Pacheca Reserva Vinhas Velhas Garrafa 750ml
c0cf9b00-68c4-4461-8d0d-0bba0a01068e|7891150090491|Picolé Kibon Abacaxi Fruttare 59g Edição Limitada
c0d494b4-7fab-4ba7-901b-3fed5936b37e|7891141022791|Drink Pronto Classic Citrus Keep Cooler 275ml
c0d95ae3-50a6-4951-ac0a-f16cbf7fac33|7898953148220|Suco Pronto de Uva Prats 900ml
c0e9a241-7d4c-4ebf-88a1-b637e6802220|7899932800429|Macarrão Instantâneo Sabor Galinha Caipira Nissin Lamen Embalagem 85g
c0ef9881-285b-4393-a564-8019f24d7f8e|7896607100044|Cachaça Pitu Original 350ml
c114d982-92c9-4dda-b82c-5324eef96b84|7898070395040|Fiu Fiu Ice 275Ml Tropical
c116e211-207d-4371-9a7d-4f33ffc8bc92|7684047371700|Sorvete Ben&Jerrys 458ml Triple Crml
c11a0763-0cfd-4eff-81d6-3b47665856ff|7808765762477|Vinho Branco Argentino Chilenoleno Horizonte 750ml
c11e19b2-49f5-482d-a4bc-979e94c891eb|5906395587360|Red Bull Sugarfree 250ml
c1216b46-e2c3-4acb-915a-8e3449cb2cce|7891149108695|Cerveja Patagonia Amber Lager Garrafa 740ml
c13aefad-7961-48cb-a849-aaa82259afcc|7897395099299|Cerveja Puro Malte Petra Origem Lata 269ml
c14c6d58-b5b3-4633-8c02-5fb11d79dee7|7898005513440|Sorvete Ster Bom Nata Goiaba Embalagem 2l
c166c64d-5823-4b06-b2e9-f6cadb8c25a0|7896000583802|Suco Néctar Maçã Maguary 1l
c16eb860-2dce-4d8f-a0a0-49d38bff0d1b|7896326103418|Bebida Mista Guaraviton Sem Açúcar 500ml
c173c5e5-ae56-4ecb-8604-a60383b11edc|7896024761521|Salgadinho Piraquê de Trigo Filé Aperitivo Comida Di Buteco 50g
c185e975-b9ad-4ab6-ba3a-e7c877e5c5cb|7898005510593|Sorvete Bombom Skimo
c1a424d7-856e-4d15-af89-5ff807f8ad5a|7894900611014|Suco 100% Suco Sabor Uva Del Valle 1l
c1a62022-9bda-40ea-b8c4-00780537a963|7898377663026|Tnt Sport Drink Zero Frutas Vermelhas 500ml
c1ab48a2-87b9-4c08-8c6b-1a4b80baeb2e|7896058511048|Goma Dori Gomets Embalagem 1kg
c1b6c950-b0d5-4369-a23c-fc7f8b707814|7896336809409|Vodka Ousadia Limão 500ml
c1c57f3b-6603-4e36-9026-2feafe1ee0ae|7896092504921|Coquetel Askov Fun Fun Maracujá 500ml
c1c5dba0-d79d-4d1e-a9ea-697691cf7874|7898944548220|Água Mineral com Gás Acqua Bonna 500ml
c1eee7ea-b204-4126-92d4-ff5a84655bab|7896423470697|Chocolate M&Ms Marrom Chocolate Ao Leite 45g
c2063102-6668-4205-9953-f7ba1ffc58d5|7898919902255|Chá Mate com Limão Do Bem 1l
c20dee7b-ff51-4c18-a7fe-03dc51ab7277|7896005310090|Néctar Tial Uva 330ml
c21db106-9468-4a3d-a195-37e10b98751c|7898994939726|Nude Leite de Aveia Original Orgânico 1l
c22c3a11-4d90-4085-a2be-54fefa3a1137|7898994939757|Nude Leite de Aveia Baunilha 1l
c2519b86-a17f-4f35-8822-aa7776ea95d8|630941388488|Licor de Avelã Bardêra 500ml
c263e44f-6f58-420a-a75d-420ade9ad878|7896037916581|Conhaque Acóolica Aristocrata 900ml
c2704d73-1546-4b57-9537-36941e7a9e91|7898279790400|Bala Beijos Fini 80g
c27c8db7-a9c4-499b-960c-619efb0f1e3a|7622210564276|Chiclete Xsenses Acid Blueberry Sem Açúcar Trident 8g com 5un
c287612d-1e34-409d-bf30-5127760f9605|7896023022050|Espumante Rosé Zero Álcool Gaseificado Salton 750ml
c2a9b536-0870-41c1-85e3-8ef9672e6d14|7804413000014|Vinho Chileno Casas Del Toqui Cabernet Garrafa 750ml
c2b32288-49a7-4f76-9f95-51237701dccb|7896594971979|Açaí + Banana Frooty 700ml
c2b43aad-89ea-463a-bf71-0a3bdb9773fc|82184200698|Jack Daniels 1l
c2b5dbdf-109e-4e7e-b83c-40a0d48c879a|7891149108480|Cerveja Puro Malte Skol 269ml
c2ba6e6b-8097-42ef-b14b-e3a624733d5c|7891079000038|Miojo Instantâneo Sabor Galinha Caipira Nissin 85g
c2c6c78c-c977-429c-88ea-e2bf373006a9|7898965094584|Kombucha Basic Tropical Tao 275ml
c2cb2aca-2b34-415a-9330-a22c240dca5d|7892840245542|Snack Presunto Defumado Eqlibri Panetini Pacote 105g
c2d12e30-f0e9-4b25-a179-2e6d0116dd92|7804679292826|Chile - Vinho Tinto Metropolitano Cabernet Sauvignon 750 Ml
c2d67fc5-bd6d-40e7-8a5d-a05676ce449c|7898080642905|Bebida Láctea Uht Whey Protein Sabor Baunilha Italac 250ml
c2dec031-8f6f-481f-9c44-7143ba1f5eeb|7896435328511|Água Mineral sem Gás Inga Garrafa 510ml
c2e72f42-62ed-479c-b8d2-cf12e9ad6b7c|7895800304235|Chiclete Trident Canela Sem Açúcar 8g
c2ed9b25-5239-4ea5-90d2-f6a14a5f641e|7891021006125|Café Torrado e Moído Tradicional Vácuo Melitta 500g
c304903b-447a-4e5a-b118-41ea04b5bd52|7798123970111|Vinho Argentino Las Perdices Cabernet Garrafa 750ml
c307c40d-21b2-4016-ab0d-611b396d349f|7896607100266|Cachaça Pitu Gold 1 Litro
c3087df2-ed8e-4b28-9428-f79fee5b45d0|7891193006435|Panettone Seven Boys Frutas 400g
c3304e74-de2d-4544-86f8-42c40192a279|7898191110119|Água Mineral com Gás Purissima Garrafa 500ml
c3367b4b-1722-4215-a1ff-35852ff7c48e|7891141033971|Suco de Uva Tinto Integral Orgânico Aurora 1l
c33c397d-c5c0-4aa3-af76-366f94479b71|7898605256020|Bebida Alcoólica Mista Gaseificada Sabor Ruby Apple Sem Glúten Brutal Fruit Lata 269ml
c3419469-bef5-42c2-aa51-e21c2a4095e3|7804320751467|Vinho Branco Concha Y Toro Chardonnay Reservado Pedro Jimenez 750ml
c3456933-9585-48c1-bbdd-b9bc1df0ec6e|7790314076299|Vinho Branco Mov 750ml
c3533d50-f1e3-4f62-b0e4-d7657c5b41b0|7898378180515|Néctar Maratá Laranja do Sítio 1 Litro
c3614108-ae30-4e7f-8ab7-14b6ff9b3b56|5000267183565|Whisky Johnnie Walker Blonde 700ml
c398f680-f4c9-492c-99bb-dc5dcfafdf22|7896034302851|Vinho Rose Seco Merlot Granja União 750ml
c3acb090-f887-4d4b-97c5-76eba9875042|7506064300344|Tequila 1942 Don Julio 750ML
c3bef8b7-cb30-49ba-963e-9aade4f15ba7|7897530413225|Quentão Sem Alcool Del Rei Garrafa 1 Litro
c3c7e010-2311-4c6d-926e-322c821274ff|618231096046|Kombucha de Pink Lemonade Devi 269ml
c3ee2906-df80-4a90-92d3-dfd0e6a27612|7898005515932|Sorvete Ster Bom Light Napolitano 1l
c4041fb7-bce2-473b-a0b0-232c4ccd04f1|78939745|Refrigerante Sprite Original 200ml
c426664b-9762-4e4d-9e84-6908ff2fd5d9|7896050201435|Refrigerante Sabor Blueberry Garrafa de Vidro St. Pierre 275ml
c430f6c6-7624-4f57-9f8f-793e2742b23a|7730135001209|Vinho Cabernet Merlot Tinto Don Pascual 750ml
c43387bf-338b-45ed-8f8e-55de0da873a8|7892840818500|Palitinho de Trigo Salgado Stiksy Elma Chips 48g
c43808a8-a4ff-446d-9b4b-0acc76323835|7891331010508|Cereal barra nutry banana aveia mel light 22g
c43a712b-544e-47de-b9df-8a0525044aeb|7804413002223|Vinho Chileno Casas Del Toqui Single Estate Rosé 750ml
c43c7622-228c-432f-9e28-b9625e556d9e|7898944548039|Água Mineral Sem Gás Cristal Premium 1,5l
c4711d64-3eb0-4352-97a3-8b16b63e89c3|7896050201886|Bebida Proteica Sabor Frutas Vermelhas Hydro Protein Moving 500ml
c476a3fa-cf51-4b37-a457-6cf66cff9315|7891149210305|Cerveja Escura Caracu 355ml
c47d2343-1b9c-462e-b46a-cb6f2c358a6a|7896267773190|Vinho Tinto San Martin Cabernet Sauvignon 1l
c47d7ea9-3016-4fc7-ac54-d07d1a640c48|7896072923629|Bebida Gaseificada Sem Álcool Sabor Maçã Verde Cereser 275ml
c48f583d-36bc-433a-b1f5-0b84ca15fba8|7896000555359|Suco Concentrado de Maracujá Maguary 500ml
c48fad59-0f60-462c-943f-125a20843e41|8005644038558|Vinho Tinto Castelli Romani Doc Rosso Tullio 750ml
c4a39326-a6ee-48f1-920e-bf9542d87cd3|7898080665690|Whisky Master Gold 900ml
c4ad0dc6-6430-4c29-b90f-e2f56fbe456c|7898191110065|Água Mineral Sem Gás Puríssima 6l
c4c09e29-0299-4dd7-bc74-79814e309907|7894900010015|Refrigerante Coca-Cola Original Lata 350ml
c4c1f245-ed7a-4cb5-99c2-c21e3babda53|7898080666208|Energético Manga Zero Açúcar Baly 473ml
c4c9f790-ec21-4cfc-881d-75bf9b789727|7891008121728|Chocolate Talento Garoto Avelãs 85g
c4d5ce59-d378-4f9e-8a2e-8a5ca4da9169|7898341430036|Suco Del Valle Néctar Pêssego 1l
c4e11ead-576a-43e5-a5c7-ed95168098dc|7798085643009|Vinho Argentino Cava Negra Torrontés Branco
c4f16385-d0d5-4d2b-8b1b-6b37c41e6fe7|7896581349309|Empanado Pif Paf Filezinho de Frango Sassami Embalagem 700g
c50d0d37-efae-4440-a80a-2011eacd5186|7899975800028|Picolé Moça de Leite Condensado Nestlé 59g
c510f1d8-299d-4d65-8df0-949be6e94f5d|7898635550600|Cerveja Laranja Mecânica Witbier Verace 600ml
c512474c-b7ed-401e-8216-cb4a3b530f3a|7891149107490|Cerveja Amber Lager Long Neck Patagonia 355ml
c51624f0-f6a4-437a-bf80-c07687a905bd|7896514702034|Coquetel Duelo Morango Garrafa 500ml
c533b7f6-d672-423e-8b1a-9631d0281a47|7898651400859|Chá Preto Sabor Pêssego Zero Açúcar Yai Ice Tea 450ml
c537fc9c-c80b-4b34-8900-f8c55b1782dc|7898649351675|Sal Marinho Smart Moido 1k
c549d387-b9cf-4ac5-8042-06243f948455|7898994812432|Kombucha Hibisco E Gengibre Lind 350ml
c54fa4e1-aa75-49c4-8e77-a2efddbfc94b|7896480667191|Batata Chips Maita Frango Grelhado 45 G
c553a8f3-0539-48b2-8cbc-36ffeb0f23d7|7896196059419|Suco Tomate La Pastina 200ml
c560a9be-7755-4002-935d-e3a68af96899|7896267701889|Vinho Branco San Martin Niagara Suave Garrafa 750ml
c56ffd24-2da3-4b7f-bc36-e4dcbb884c95|7896023016639|Gin Red Fruits Theros 1l
c5713740-12fe-4581-a42a-836129d0e040|7893218003764|Drink Pronto Gin e Tônica Flor de Sevilla Tanqueray 275ml
c571ceca-cb52-4a2c-9944-5d430661ff7b|7898296150027|Cachaça Tulinha Garrafa 900ml
c57a46e6-ff68-4477-8053-000540f6f2b5|7891079013427|Macarrão Instantâneo Cup Noodles Curry 70g
c58210ce-4137-4fbc-be49-81e27c92ab8b|7891962008530|Biscoito Wafer Bauducco Chocolate Pacote 140g
c588f67c-a886-43fc-a002-c22f0fb81a1b|7896005400043|Suco Concentrado Dafruta Goiaba Garrafa 500ml
c58f0c0d-19cd-4d81-a15b-1bede9025c72|7804315010012|Vinho Branco Chileno Sauvignon Blanc Undurraga 750ml
c5a7840c-d87b-4fb8-bcf4-df7a88f4fc4e|7898970731429|Gelo Sabor Frutas Tropicais Coco Leve 190g
c5b0f830-75fb-4f47-ab3f-3ae8e2a82ba7|7622300861926|Refresco em Pó Tang Limão Sachê 25g
c5befa37-3d54-4ced-bf1b-d01772164eb1|7892840823443|Batata Frita Lisa Peito de Peru Lays Sensações Premium 70g
c5c02760-53e7-4f83-be3a-48b6c9d85a3f|5600391231448|Vinho Tinto Português Atlântico Alentejano Garrafa 750ml
c5f614e6-07f2-49ef-a311-b0bf7bd1575e|3185370000335|Champagne Moet & Chandon Imperial Brut 750ml
c60a87a5-c009-4da3-a7c7-1ba80ef036ae|7896877500285|Batata Chips Croques Petisco Onion Cream Embalagem 45g
c616838a-29f8-4870-bbb0-0f3be8698924|7808765766253|Vinho Tinto Reserva Especial Carmenere 750Ml
c61c03c4-9a2a-41bd-a236-49664f772ec8|8003295013849|Espumante Brut Contri Italia 750Ml
c6299411-5826-4290-9027-7e5bec125045|7898942054389|Bebida Energética Tradicional Zero Açúcar Furioso 473ml
c62c7c20-5ab9-44fe-9add-904800df7d24|7896024761323|Biscoito Recheado Pretty Piraquê 76g
c62d32d9-bf75-4cea-9f85-f1a03fb03091|7804340103154|Vinho Chileno Tinto Reserva Red Blend Tarapacá 750ml
c63fef62-0879-4cf8-850a-3b5aff763cb1|7896280835165|Isqueiro Cricket Original Fiat Lux (Unidade )
c642fda7-7d51-442e-816d-777577544b6b|7896273100881|Cachaça Pirassununga 21 Garrafa 900ml
c65729c1-4dad-4b2d-8815-fd4e1a11840d|7898961748214|Cerveja Orange Sunshine Hocus Pocus 500ml
c658130c-ff5a-497f-9f67-a6e01558e9e3|7898968881068|Picolé de Doce de Leite Capelinha 60g
c6649e98-afd4-40b5-b7b8-ed8bd29d0a74|7622210566409|Chocolate Bis Xtra Black 45g
c6667264-298a-4afc-bd4a-f8a38c9f0f1c|7891991303125|Bebida Energética Shrink Fusion 2l
c66b4055-a548-4c35-ac95-664e040d96ca|7898617581530|Refresco Sabor Guaraná Maratá 25g
c6712e66-daa7-4a06-aa69-3d5dbd2a1a01|7892840820138|Salgadinho Sweet Chili Doritos 45g
c6789562-5ca5-4e27-8713-3a2f127ca1a5|7804413000786|Vinho Tinto Chileno Casas Del Toqui Pinot Noir 750ml
c67c779f-e140-42f4-abc4-6d5c2a76151a|7898651400811|Cha Hibisco Sabor Maracuja Chico Bento Zero Yai 200ml
c67fcbec-646a-44c5-845b-9fbf15eeed31|7891025115311|Yopro Iogurte 15g de Proteínas Morango 160g
c683519f-60b0-4239-bf70-5f7f1c076cb5|3092718599706|Xarope de Romã Teisseire Garrafa 700ml
c69533f7-c653-45f0-a520-533e7c531706|7791250203046|Vinho Rosé Argentino San Telmo 750ml
c6bd114c-df33-4dff-930c-7d41544d8bc6|7798108830225|Vinho Tinto Callia Syrah e Bonarda Garrafa 750ml
c6c0f822-a12d-48c4-8f11-80922ec5fbee|7894900680614|Sprite Lemon Fresh Zero Açúcar 310 Ml
c6c31227-873b-4b72-ab97-ac651986ca88|7896221401749|Salgadinho Sabor Cebola Kró 100g
c6c70ac7-a2ad-4b73-bbf9-675e16c90626|7894900701005|Refrigerante Sem Açúcar Coca-Cola 473ml
c6d0e0a1-b194-4e7a-9a37-3d2fe620f139|7898070395064|Ice de Tangerina com Gengibre Fiu Fiu 275ml
c6d97bb0-165e-4928-b23b-1dcf5432565c|7896005310663|Suco de Laranja Tial 100% 1l
c6edca7f-bf3a-4b3f-aa61-99a48ef5ae2b|7908134200712|Suplemento Alimento Regenesis Premium Lipinova Exeltis 60 Cápsulas
c6f8722f-ad37-4519-8532-6314fd26ea8e|7898080666178|Energetico Tropical Zero Baly 1l
c70b4697-d8a6-40ae-a430-e266b4580574|7891991303200|Cerveja Puro Malte Spaten 473ml
c715120a-e14b-4af9-a28b-e0774fe611b0|7896306625251|Choc Trento Branco 29g
c73a6c74-8443-4822-a42b-842ce9a36184|7898005516199|Água Mineral com Gás Ster Bom 500ml
c79797af-05c7-42b7-9e61-d22b27c33254|8218400032800|Jack Daniel's Honey 1L
c79d88d3-b01b-4748-8ccf-3ba55c092260|8004305000613|Vinho Rosé Pinot Grigio Mezzacorona 750ml
c79dba6b-a42d-4b9f-b495-676604c61730|7804320752082|Vinho Tinto Chileno Seleccion Travessia 750ml
c7b56dbe-633b-4f92-9947-c719dffc80b6|7896065880106|Água Mineral Sem Gás Minalba 1,5l
c7d0d10c-bf58-4ad6-a437-0fb3f35d843e|7891515474126|Steak Perdigão Frango 100g
c7daf072-2c45-458a-822a-2aa7fd46ee6e|7804315002222|Vinho Rosé Aliwen Arbol Sagrado Undurraga 750ml
c7e2e595-ec9b-4852-ae35-af759dc9263e|618341518247|Gin de Melancia Invictus 900ml
c7f90a0d-07b2-427f-9b4d-163b8d48e211|7622210570406|Chiclete Trident Xsenses Morango Lime Sem Açúcar Garrafa 54g
c813d89f-cb2a-43a7-9951-96e9f05e2ad8|7898654710474|Água Mineral Sem Gás Santa Cláudia 2l
c814324f-cb2c-4ad1-9313-779ebd8832f8|7896486700052|Vinho Tinto Merlot Saint Germain 750ml
c81962a2-4528-4e9e-b429-a55f33e5fcaa|618231762644|Tequila Ballena Creme de Morango 750 Ml
c82ff019-8736-4cfb-9c01-0c8b790c776d|7896023010033|Vinho Bras. Salton Intenso Cabernet Sauvignon Tinto 750ml
c833343d-51e1-49c3-bed1-09b39bb23c54|7892840815370|Refrigerante de Cola e Limão Twist Pepsi 200ml
c83e81d1-2f03-4e80-9aef-e11cefc6e9f5|7891020384927|Refrigerante Coca-Cola PET 600ml
c83f2770-5bb6-4a53-853f-faee8f5cf59c|7896010002362|Vodka Smirnoff Garrafa 998 Ml
c84b43a6-7de8-4118-a4fa-8fd206c04e13|7891150089310|Sorvete Kibon Turma da Monica Sabor Chocolate com Morango 800ml
c84d3d07-ee37-4ca9-a692-8961e28b141c|7898925943082|Cerveja Demoiselle Colorado 600ml
c8518b15-3db8-4f5e-adc5-c1cd01577e7d|7891079013045|Macarrão Instantâneo Cup Noodles Frango Teriyaki 72g
c86329fb-bff4-4fb8-9254-d071113e1024|7908919500006|Gin Spritz Limão Siciliano E Capim Santo Biarritz 275ml
c8677644-723e-4314-b9a2-43d3df99df9a|7891991003261|Água Tônica Antarctica 1l
c86863e9-3c7f-4755-b186-65ed8c996050|7896423481891|Chocolate Meio Amargo com Caramelo Twix Dark 40g
c868dcf7-6e71-4a61-ae0d-e01d60dbe1e7|7896008112257|Coquetel Contini Rosé 900ml
c86b3c4b-067a-40b4-b42e-3d64715aeaa6|7898367984346|Eisenbahn Pilsen Puro Malte Unfiltered 355ml
c879d68d-cdea-496b-aa2d-522602185a68|5602720014159|Vinho Tinto Ea Cartuxa Reserva Garrafa 750ml
c87f6992-b414-4d81-9761-8adb452417f7|7896266111153|Vinho Frisante Rosé Suave Moscato e Cabernet Sauvignon Donnatella 660ml
c885d12d-49bd-4367-ae52-ee90edc5c534|7898961748863|Cerveja Hocus Pocus Aura 350ml
c88baf46-d2f6-4c44-a54c-77fddbb8acbf|7896000593719|Suco de Tangerina Maguary 1l
c8993e9a-1440-4957-ae6c-1fcc21c4ab71|7898557010084|Batata Doce Frita Roots To Go Embalagem 45g
c8b1fd17-fefe-4bc0-8419-dec01977577a|7896110012148|Toalha de Papel Folha Dupla Clássica 19x20cm Snob 2un
c8bea62b-475b-4f0b-aab7-f418a944894c|7898222290063|Água Mineral com Gás Crystal 1,5l
c8cbeaab-96fc-42ff-a712-eb7755243a3d|5601271004916|Vinho Tinto Português Privado Chão do Conde 750ml
c8e15628-b33b-4b4d-a9e2-7ef54e5abe75|7891000241356|Biscoito Recheio Chocolate Passatempo 130g
c8e178e9-ccb1-4f8f-9a5e-176e627c36e1|7898080666277|Energético Uva Verde Zero Açúcar Churrasco On Fire Baly Garrafa 1l
c8e5ab93-71b5-4ffe-b208-2673dea7b03c|7897184000086|Refrigerante Guaraná Mineiro Zero Embalagem 350ml
c8ee2f49-bf8e-4a48-87dc-fee1bb6e273b|7894900701739|Coca-Cola sem Açúcar 1l
c8ef903b-e5dc-468c-a61d-b558df127c58|7898125510015|Água Mineral Sem Gás Aguacrim Premium 350ml
c8f72cfd-f851-49d1-aa46-6f74a24b4485|7896756802813|Vinho Branco Miolo Seleção Pinot Grigio Riesling Garrafa 750ml
c8fc0af8-fa6c-4a6b-9440-c0314bbde825|7895800309780|Goma de Mascar Trident Melancia 8g
c90219cb-9f16-4303-9cb2-9008f2c69cba|7891095100125|Pipoca Para Micro-Ondas Natural Yoki 100g
c905f078-3f01-47a7-bdaa-20c18073f273|7896052604999|Refrigerante Tutti Frutti Zero Itubaína Lata 350ml
c906a372-811e-4c65-a6a4-18f397ea8d65|7894904268528|Apresuntado Fatiado Seara 180g
c926229a-ec9c-4912-bcc8-a2531ad6e33d|7898649350609|Sal Rosa Smart Tempero Chimichurri Embalagem 320g
c9267cba-7d4c-48a0-b663-e3c91057c6a8|7898965323653|Vodka Abyssal Capunga 950ml
c931afed-35b5-457f-9ba7-e9dcd3ddd4a1|7610113026878|Rum Bacardi Big Apple 700ml
c93787f4-e941-4343-be2a-d81d896050d9|7896579420003|Refrigerante Mineirinho Original 2l
c93bffca-e60f-4d9a-b3f6-938e2055685f|7895000520176|Vinho Fino Tinto Seco Chileno Cabernet Sauvignon Club Des Sommeliers 750ml
c93d3716-c987-49dd-bc81-57ea8bfcdcb5|7891097107429|Bebida Láctea Pistache Fit Whey Parmalat 250ml
c974f077-04f5-4421-b0b6-f15415cc2d0c|7622210533296|Salgadinho Club Social Snack Churras Na Brasa 115g
c978cf8e-ee9b-4330-9943-d00fc291e225|7891095911042|Tempero Dry Rub Para Carne Bovina Churrasquear Kitano 115g
c982da8d-adef-41b9-aeff-493ce8607538|7898553445620|Suco Natural One Uva Garrafa 900ml
c9842aab-d51e-4a62-894a-4f989f26eb7b|7891141031717|Keep Cooler Classic Açaí e Hibisco 275ml
c98cce53-b4bf-49cb-93b7-5ba057c8a427|7891991001342|Refrigerante Guaraná Antarctica 2l
c98f1f8d-e950-404a-a7ec-f1a17ce0a678|7898966454165|Kombucha de Cranberry com Pitaya Biozen 300ml
c99152ab-11b2-4634-90cf-7093924be167|7896092505355|Coktail Alcoólico com Gin Sabor Morango Askov 900ml
c997ff30-2779-42e9-9151-5487459f0db8|78828408171152|Salgadinho Flamin Hot Doritos 60g
c9b1d78b-8ac2-4d36-8ac0-6070ba3c8b30|7891091020021|Amendoim São Braz Sem Pele 30g
c9b76822-f28e-4352-9eeb-75f9b84d487d|7897672200066|Guaraná Zero Pureza 350ml
c9e61c0d-e181-4002-a614-e6ddb8287dd7|5601271004480|Vinho Frisante Rosé Villa Rosa 750ml
c9f5c663-7a0a-425e-bdec-078f8dd59d90|7896045077786|Cha Real Multiervas Frutas Silvestre 15g
ca1e7d6d-92cc-4452-8326-accd397b0cea|7804304105026|Vinho Branco Errazuriz 1870 Chardonnay 750ml
ca336c9e-456b-4aec-a094-1fefa0085fca|5602168003838|Vinho Rosé Sadino Sivipa 750ml
ca3cbe8f-0907-49ab-90dc-5d0f3bb32045|7899465201847|Bebida Mista de Limão Ice Birinight 1l
ca4012bd-c4cb-48c8-af75-3e993297c54c|7891098041746|Chá Leão Funcionais 12x10g Relaxa
ca7a0f79-a5de-44fd-b8cf-305451118378|7897474137409|Cerveja Session IPA Dádiva 310ml
ca87e70e-7081-4bd1-ae8a-e0961de31d77|7894900700015|Refrigerante Coca-Cola Sem Açúcar Lata 350ml
ca9e8683-a2d8-4155-947d-55b8294cdec0|7898005510142|Água Mineral Sem Gás Premium Ster Bom 300ml
caa389e2-b499-44d7-b236-e8d3256c2cc7|7891095911486|Farofa de Mandioca Tradicional Yoki Pacote 400g
cad88140-9f77-427d-8c19-2a0c308e664f|7622202254062|Caixa de Bombom Sabor Oreo Milka 196g
cad95a00-1d83-47c4-a36d-ad78a1fb56ad|7891141025013|Vinho Rosé Country Wine Suave Garrafa 750ml
caec174c-37d1-4e0e-bfca-44182f345e8d|7891991010085|Cerveja Antarctica Sub Zero 269ml
cb2ebe3a-ef6b-4d57-897b-b06ca35c978e|7896051115120|Leite Condensado Itambé Caixa Leve 395g Pague 375g
cb3a3a99-737e-446f-99c6-4465bc2a555d|7622210992246|Chocolate Milka Schoco 300g
cb3b86d7-28a9-4bed-b9d3-afc8c16d545c|609963064816|Cerveja Puro Malte Dama de Vermelho Red Ale Vierbrauer 350ml
cb60f638-3ebe-4b9e-b0ca-978e44877aa1|7899970402692|Chocolate Special Dark Tradicional 80% Herhseys 85g
cb679238-2c47-4d53-9dc3-2b25eceb462f|5010106111451|Whisky Ballantines 750ml Finest
cb7bb23a-3389-4f0a-a706-0c4a30027973|7898557010640|Chips de Batata Doce Sabor Mostarda Dijon Roots To Go 45g
cb7f54d9-1bce-42c9-8027-58e2bb201df5|6947059001128|Cerveja Ipa Cumade Florzinha Capunga 600ml
cb8c9883-53ab-44a3-bec0-0c2418b7b0de|7896052603497|Refrigerante Itubaína Tutti Frutti Retrô Garrafa 355ml
cb919c61-e4e0-4110-84cc-b4f5e00398f2|7898646130082|Suco Do Bem Uva 1l Caixa
cb9c524b-748b-4820-9ae6-c10b2c59e26d|7892840819286|Batata Ruffles Maionese Hellmans Temperada 72g
cb9e726a-09b5-462f-ad3e-05080a95d9c1|5000299628881|Whisky Ballantine'S Sunshine 700 Ml
cbd5784d-0101-4142-8b1b-7423009a409f|7891999006646|Fondue de Chocolate Vigor 250g
cbd972d1-9a8f-492b-a710-6f2b83440286|7891075131019|Sorvete Napolitano Kibon Pote 1,5l
cc0bed85-901d-4e8d-ad30-b13f1ff9ba71|618341750081|Kombucha de Guaraná Jeyy 300ml
cc23c34e-7b7b-4193-b1f3-55762834a0d1|7898007222036|Energético Blue Ray Melancia 350ml
cc314ac2-286f-4a5b-9e92-555afcab7cf9|7804314945506|Vinho Tinto Viu Manent Reserva Carménerè 375ml
cc33b79a-35b2-4ed9-a3df-137c98727c09|7896007932030|Acendedor de Álcool Sólido Tablete Fiat Lux 4un
cc41a984-793f-4af7-a4e5-575d840edcce|7898367980041|Cerveja Eisenbahn Weizenbier 355ml
cc41ad91-fa33-4860-af96-b854d0f168ea|7898132843380|Energético Extra Power Pet 2 Litros
cc5c72af-5027-4fd4-b9ca-1b97cbf83aeb|7622210661661|Biscoito Salgado Club Social Recheado Requeijao Multipack 106g
cc64f9a6-39fc-4016-b72b-7b512b0b7545|7798108830201|Vinho Tinto Argentino Callia Syrah Garrafa 750ml
cc810272-5008-4747-a56e-1dc853f88625|7891025125167|Yopro Bebida Láctea Uht Chocolate 23g de Proteínas 250ml
cc8b9328-a590-4497-a035-ede89e01da08|7891515479541|Salame Sadia Salamitos Lemonastico 36g
cc91419d-3d0b-42ea-974e-48719d7ab2f5|7804670770194|Vinho Chileno Foye Reserva Sauvignon Blanc Branco Seco 750ml
cc91488f-61f7-4d45-b2ad-6896c65100e0|7896002111560|Licor Assinatura 51 de Cachaça Envelhecida Garrafa 700ml
ccae41bc-e812-4fd8-a3a4-1198abe535d5|7898635644880|Tempero Para Hambúrguer Heinz 80g
ccbb770b-51c5-4f1c-b118-9d32b51b5bfa|7896000597472|Suco Concentrado Maguary Pop Maçã e Limão 100ml
ccc167c2-949d-4ec3-8b3a-237c42d3f9e8|7297141022814|Keep Cooler Pêssego 275ml
cccdcb86-a2fe-454a-a663-9ae5c1598b49|7898651400910|Chá de Hibisco Yai Sabor Maracujá Zero Açúcar 1l
ccd4ba72-381f-4ef7-a609-b37650eca580|7898292370054|Água Minereal Aquarela Sem Gás 510ml
ccdc8f91-943e-4866-adf5-f3f1084191e8|7891095154067|Orégano Kitano Pacote 10g
ccdf95bf-d80a-42de-a387-b6f15f765756|7898912374011|Água Mineral sem Gás Font Life 510ml
cce1148a-c1d7-4bf0-9606-8d7b1b7ba1bd|5411681401164|Cerveja Duvel Tripel Hop 330ml
cce6fa2b-f0c9-495f-9183-d975fad93bfb|7898969406017|Cerveja Alma Cevada Session IPA Bruder 600ml
ccf845ca-2504-48e7-984b-8caaef2128e7|7891991303347|Cerveja Munich Helles Puro Malte Spaten 269ml
ccfdb98a-1507-4eb4-b129-6a1b7242a74f|7891095100729|Pipoca Yoki Micro Bacon Defumado 100g
cd013c70-d55b-44fb-9875-ca1c6c78c4d4|7896257020068|Cerveja Crystal Lata 350ml
cd10ecdc-8295-49c4-9f4f-5f90fc07b08b|8437003557088|Vinho Branco Navaldar Branco 750ml
cd17c853-a234-4339-9aea-7c3189b82e1b|33679907|Chopp Stella Artois 1L
cd299e5f-0bbc-4d74-84f5-1761cd2181b7|7891991010177|Cerveja Puro Malte Bohemia 269ml
cd2ca208-c76a-45d5-9938-9b12b2d3a972|7896024722324|Biscoito Maizena Piraquê 175g
cd2e3a0b-0589-45e4-9827-40b1004e5a92|7894900525502|Água Crystal Purificada C/Gás 510ml
cd448c82-7fef-467f-b926-67754ac819c2|7890000039673|Cerveja Long Neck Sol 330ml
cd5956f1-4597-4adf-9779-dc1a2261f183|7622210570567|Chocolate Lacta Intense Meio Amargo 40% Cacau Amêndoas E Caramelo Salgado 85g
cd6cfe58-146d-467f-bec4-2977adc94fa0|7730135000530|Vinho Rosé Uruguaio Tannat Rosé Pueblo Del Sol 750ml
cd6da6a0-12c5-4458-9fb5-ff89d5b11d52|7892840816933|Salgadinho de Trigo Sabor Pastel de Queijo Torcida 70g
cd6f1e07-da2d-4de0-b1d4-e17897a11dd8|8023354060119|Vinho Tinto Intaliano Il Pumo Primitivo Igp Salento San Marzano 750ml
cd7f9b1e-b8e5-4ce9-a988-75bd94ea003e|8055684021164|Vinho Tinto Italiano Mosketto Garrafa 750ml
cd863bf5-a673-4247-9d1c-e8f90d5e4615|7896594971610|Açaí Congelado Frooty Pitaya com Granola Pote 200ml
cd933252-503f-4319-82fa-b3e2483a7214|7891098042545|Bebida de Chá Branco Sabor Lichia Zero Açúcar Leão 300ml Pet
cd95351f-bf23-4c02-9aef-9ec044161c35|7898953148435|Suco Pronto Goiaba Maça Prats 900ml
cda06d9e-c494-4aba-aa13-3a0e17f8110e|7892840824518|Chá Preto Limão Zero Açúcar Lipton 340ml
cda6e7b2-ec46-4120-b332-d8d2643fe4e9|5000291025930|Gin Rangpur Lime Tanqueray 700ml
cdb5b28d-bf4b-4e6d-a4fd-065958704ce1|7898923217321|Refresco de Açaí Guaravita 300ml
cdb7ff27-b921-4f4e-9536-0536f8364898|7891098040572|Chá Matte Leão Original Zero 1,5l
cdbd5c6e-6a5c-47a8-8ece-c52699265533|7891000072950|Iogurte Nestlé Natural Integral 170g
cdc23e6a-c72d-4693-b161-bac309c98ca7|7892840802745|Refri Pepsi Twist Black Lt 350ml
cdce7f89-c4dc-4162-a20a-94c38cab9b84|7898996013707|Cachaça Envelhecida 1922 700ml
cdf33416-3ad6-4ddd-a9f3-9ee5646f9ecc|7896349600185|Água Mineral com Gás Timbu Pet 500ml
cdfa3a27-85a7-490e-a45b-39a6287c4d75|7898968881341|Picole Capelinha Morango
ce0259e3-a280-425e-92d1-67e1f556eda0|7891141026638|Espumante Saint Germain Brut 660ml
ce0937ab-1440-4ecc-bb08-a09755c5ceba|7899970402944|Chocolate Cookies N Chocolate Hersheys 77g
ce165499-e160-47d3-a6d2-c5f462a43ca7|SM00201072053|Gelo Filtrado Em Cubos 5kg
ce25a5a7-2586-427d-8b8d-5403d6ab19a5|7898914240260|Cachaça Samanau Prata 250ml
ce37a795-eb65-491f-8f1f-e40136731452|7891150086890|Pote Kibon Cremosíssimo 2 Em 1 Frutas Vermelhas
ce3a3b5c-4bea-49ba-9cec-80614c968c67|7898996082222|Gelo Coco Leve Para Drink Morango 190ml
ce3a5aa4-c0d1-47a2-842a-950b28512307|7892840825188|Batata Frita Lisa Sabor Sour Cream Lays 30g
ce43b655-e688-42c9-8c09-8087bb8d283b|7898964734047|Água Mineral Com Gás Leve 510ml
ce4a2150-0e24-4c94-9ac2-a761f56d6f9d|7804320756820|Vinho Chileno Sauvignon Blanc Reserva Belight Casillero Del Diablo 750ml
ce57c159-3a79-47a5-a6b4-f8abbb757b59|7809625206483|Vinho Toro Negro Rosé Reservado 750ml
ce5bc692-0e6c-4a3c-8bc6-031e5bb7cd52|7898904771729|Cerveja Devassa Puro Malte Lata 473ml
ce719c7c-9e95-47da-90e7-fa589887fec5|7892840822316|Salgadinho de Milho Sabor Mix de Queijos Cheetos Elma Chips 82g
ce7a61cf-9d59-4547-aa0d-6e685efab8ac|7896002111164|Vodka Polak 950ml
ce8bd4df-1216-4bc3-90aa-097a29d58cc8|7898960889109|Cerveja Walfanger German Pilsner 355ml
ce8bf098-17ad-4b6e-b0ed-43b7b8100467|5000299211243|Whisky Escocês Royal Salute 21 Anos 700ml
ce8dc464-03bd-4a19-9f85-6047d3916010|7896311710300|Barra de Proteína Protein Crisp Sabor Trufa de Avelã Integral Médica 45g
cea70907-8335-4fce-a4ad-92b351dcc6ef|7891991304252|Beats Caipirinha Lata 269ml
ceb37985-02c7-4956-8f6a-1e2c3f653230|7894900012354|Coca-Cola Original 1,5l
ceb4c7c0-4528-4e2b-8fca-26503b5f1f4c|7896045506873|Cerveja Heineken Lata Sleek 350ml
ceb6920a-c316-40fd-ab7a-41102de1d296|7898919635856|Água Sem Gás Santa Claudia 5l
cebe71d8-99bb-416a-9e7d-2754fab31907|5741000100486|Cerveja Premium Faxe 330ml
cec39d14-6c6c-4e8c-a7be-c9239186262e|7896436102554|Energético Zero Açúcar Elev 473ml
cecb1896-40f9-4c34-856e-b6585b1181a1|7891991015967|Tônica Antarctica Sem Açúcar 3 Limões 269ml
ced4a7bd-9ca6-40fc-a28d-8c9553cef5d3|7892840808051|Isotônico De Uva Gatorade 500ml
ced9a7c0-c38e-4593-bf25-ecf64ca63e75|7891121153705|Kit Gin Seagers com Especiarias 750ml
ceddd7ac-9abb-4670-91a7-e6c83a667239|7622210558312|Trufas de Chocolate Intense Lacta 104g
cee557c6-6b07-4e72-9843-450785f68caf|8033765186575|Vinho Branco Italiano Mosketto Frisante White 750ml
ceea85aa-6d8a-4097-ac25-aa2d07ccd0b4|7898651400712|Chá Verde Zero Açúcar Turma da Mônica Uva Yaí 200ml
cef20c65-44fe-47df-9d7c-8b151f5841e2|5060407231983|Vinho a Lenda Branco 750ml
cef3c87c-183d-4eef-b818-6adeb90d2164|7898966809170|Drink Xaxado Yvy 269ml
cf096950-edea-49fc-8289-2ef6b4a46062|7898949352969|Suco Pronto Sabor Frutas Cítricas Yulo 200ml
cf22fd2a-e6e8-4271-a7a6-c737bd1e0087|7898651400873|Ice Tea Pêssego Yaí Zero Açucar - 1,5l
cf3310b5-310b-4278-a1ac-f0e5b025d3a2|7891515605803|Fettucine Ao Molho Bolonhesa com Queijo Parmesão Ralado Perdigão 300g
cf3e48ed-0668-4654-8b9c-8326adeef4fd|7896087200586|Cachaça Gostosa Garrafa 480ml
cf5b6be3-f203-43b3-a930-0e0ed536862f|7896371000205|Cerveja Therezopolis Weissbier Elfenbein 500ml
cf6215d0-8e78-4d51-b54d-75acf97d50b2|7891079011515|Macarrão Instântaneo de Yakissoba Nissin 500g
cf7d31af-1b9e-493c-b82a-c60ca03aa6c2|7898005515949|Picolé de Brigadeiro Ster Bom 60g
cf7f8073-1d65-4d9c-995a-e5e33dd5aa8c|7896024760401|Biscoito Piraquê Recheado Pretty 160g
cf8db4a1-de3c-45b0-8826-90bd9fffe967|7896072922356|Sidra Sem Álcool Sabor Maçã Cereser 660ml
cf8de7f9-e06d-4e8e-8a9d-85a6ccde9efe|3263070050673|Vinho Tinto Argentino Susana Signature Cabernet Sauvignon Balbo 750ml
cf8fb832-12a9-47db-b924-cfc5c8706d02|7898043100428|Catuaba com Açaí Tropical 970ml
cfa3ccfa-dd84-463b-b9a5-9a357718d89f|7898005515482|Picole de Uva Ster Bom 60g
cfb8c7cc-67c3-4773-93e6-6c45abe5bae9|7898994823261|Vodka Pink Lemon Easy Booze 269ml
cfca92a5-c9be-4e3e-bab0-182301919e02|7898925943051|Cerveja Garrafa Colorado Appia One Way 600ml
cfd6fdf8-6927-4eff-828d-e9333b9ea84b|7894900184235|Drink Pronto Schweppes Vodka Citrus 310ml
cff02a4c-5382-4f4d-9dd1-753cc55321d3|7896423438727|Confeitos de Chocolate Ao Leite M&Ms 40g
d02f05e7-0f74-4a70-9a56-72aba13e0fd2|7892840255046|Batata Ruffles Churrasco 33g
d03de780-7bba-4fc1-b544-dec5f222561e|7892840820060|Salgadinho Doritos Pizza 78g
d042857d-117a-4363-9a6d-6b113eacae08|7898235980067|Vinho Lambrusco Tinto Igt Anella 750ml
d045f207-0b7c-4ffc-a065-2ed85cda226c|7892840818654|Biscoito Cookie Original Toddy Pacote 57g
d0664b77-454d-4754-8a49-4012000fc29a|789199101490|Guaraná Antárctica 200ml
d0690ef7-1c49-43a6-855c-9fc77d421c30|7804670770637|Vinho Chileno Foye Reserva Rosé Seco 750ml
d069d2d1-f807-4929-8e3b-e597a326043d|602883060340|Kombucha Menta E Matcha 400ml
d07f1e3c-638e-4482-9378-a881b3c2a15c|5607317001017|Vinho Branco Suave Português Olaria 750ml
d0834300-33de-4af9-82e8-b8423563d2fe|7896058593174|Amendoim Pettiz Crocante Natural 50g
d088a04a-dfd6-444b-bd77-690cc00f1f9e|5000281003160|Whisky Old Parr 12 Anos 750ml
d08b9234-b857-4327-8ac4-fa8932b0f0cf|70662030011|Macarrão Instantâneo Cup Noodles Carne Embalagem 64g
d0922d17-5064-4a4f-844d-ab64d657c1ae|7894900573701|Suco Kapo Maracujá Infantil 200ml
d0a4b1ee-1bb0-4caf-8d30-9bed441cd3e2|7898738660107|Cerveja Long Neck Lager Império 330ml
d0afefc3-1436-449b-97ca-fb20aba0c318|7898957617487|Sal Rosa Do Himalaia Smart Grosso Embalagem 500g
d0bec5f8-b056-4748-a245-71c307c6185d|7892840823542|Batata Frita Ondulada Outback Costela Barbecue Ruffles 30g
d0c345d3-4572-4452-b064-fbb89c8f3934|7898080641564|Leite Condensado Italac Zero Lactose Caixa 395g
d0d87df7-8fee-4c82-a53d-9ca9326a8700|7896183902261|Sal Grosso Zaeli Iodado 1kg
d0e26131-85a3-4983-a44c-29af21381c82|5601252120352|Azeitona Verde Inteira Com Caroço Gallo Sachê 180g
d0e327b8-7835-4f30-a09f-a02411fdb5ec|7896266100430|Vinho Tinto Tradição Bordô Suave Góes 750ml
d0f4641b-d2bf-42e3-8fc1-8728bae34b66|70341319352|Agua Mineral Com Gas Viena 510ml
d1068519-d511-433a-a97e-1cb666a7e484|7891991296960|Água Mineral Sem Gás Ama 1,5l
d111ae43-d96a-44e4-b060-bca10a198bec|7896080001401|Domecq Coquetel Composto Nacional 1l
d149f08a-7d7f-4344-a8c3-5da0a8e6d107|7896273100843|Vodka Balalaika Fruits Pêssego Garrafa 1 Litro
d16c3286-eedf-418f-9e81-cee176a75585|7898929071248|Áua de Coco Natucoco 1l
d16d15d2-8cc9-4689-85d7-ad7931940bbf|7798123970685|Vinho Branco Las Perdices Reserva Chardonnay 750ml
d16f2c8b-b7b3-41c0-9369-230793b36219|7891091061772|Salgadinho Pippos Vitaminado Pizza Pacote 200g
d193e391-ddfe-4234-9636-710f28bf0402|7896005807163|Café Cápsula Espresso Pleno 3 Corações Embalagem 160g X 2 Un
d197c872-0216-419a-ac34-93aca4a5aa8a|7894900027044|Coca-Cola Original 1l Garrafa Descartável
d1ac87b2-4b40-41b5-8428-fafe21f0946b|7898903200022|Vinho Tinto La Dorni Seco sem Álcool Garrafa 720ml
d1ca7baf-5184-41f9-91df-097d1adcc4b2|7897395000431|Água Tônica Zero Açúcar Petra Lata 350ml
d1d8c37c-00b4-4c47-b893-52a8bc305095|7893218003771|Gin Gordons 269ml
d1db4219-351a-44b2-a440-b99d1fd43f22|7898929988225|Cerveja Quadruppel Wals 375ml
d1dba419-5b97-4df7-8755-7e92c5d3baf7|7804320746104|Vinho Tinto Chileno Casillero Del Diablo Dark Red Garrafa 750ml
d1e73289-bcf5-4780-b19b-64e6ce7ecf27|7798123970395|Vinho Argentino Las Perdices Reserva Albariño Branco
d1e8909d-6036-436e-bc7e-2befabd4a741|7897877000485|Cachaça Salinas Tradicional 1l
d1ec254f-28d2-4c2e-94d1-4cd924863c74|7804320761909|Vinho Tinto Chileno Casillero del Diablo Belight 750ml
d1f9bb31-a311-436c-8a0d-411db97663c6|7896336809423|Vodka Sabor Banana Ousadia Garrafa 500ml
d2237b19-27f6-4ed9-a7b0-5a6e3291b579|7892840819255|Amendoim Sem Pele Elma Chips Chililimón Pacote 85g
d22f9de4-7b5a-4724-8127-7798f6a14cfd|7897015212879|Vinho Bordô Suave Sem Álcool Del Grano Gold 750ml
d2408757-d828-4c1d-9dd3-90385103e602|7896685200193|Vodka Kriskof 900ml
d257916a-4870-47c6-900a-5bbc0adde3e7|7898738660336|Ice Leev 275ml Six Maracuja
d25d191b-5a36-4b92-bf37-5b806e38f44b|9322214007387|Vinho Branco Australiano Yellow Tail Chardonnay 750ml
d2ad0873-d066-4a80-b938-8ee9d14c79fd|7804300120603|Vinho Gato Negro Merlot 750ml
d2b12b8a-c71f-4638-9087-8213572f1be0|7898965716134|Suco Villa Piva Uva com Hortelã Integral 300ml
d2b3201e-9bd4-4695-b1dc-4dddf2e10974|7798074865290|Salentein Reserva Blend de Tintas 750ml
d2b3e7d6-300a-4f8b-8fa5-5aa0311c715c|7891091061932|Salgadinho Sabor Churrasco Pippos Embalagem 75g
d2bbafec-0709-4aea-89a6-56ecb47937f5|7891000073018|Iogurte Natural Desnatado Nestlè 160g
d2be5102-fab3-46d0-90a4-6d0f5bed79e5|7891515434311|Mortadela Defumada Ouro Perdigão 200g
d2d5b966-15f9-4927-a0f2-e139623ed6f1|7891000369371|Chocolate Crunch 80g
d2edbc07-bc59-46dc-a277-e00c575ec02e|7891075020023|Picole Fruttare Coco
d302713c-c9e1-4c81-9413-e09919621f92|SM00201072040|Carvão Vegetal 5kg
d30bc6b1-bef7-43b8-b572-bc015e8a4679|7896000597489|Suco Concentrado Maguary Pop Maracujá 100ml
d30d8abf-47a2-4f38-a601-347590898379|7622210566362|Bis Xtra Ao Leite Lacta 45g
d325a5e4-be2c-4db8-afa7-6833caccebb0|7896051166818|Bebida Láctea Coco com Batata Doce Zero Lactose Whey Itambé 250ml
d34b2915-753f-46d7-abfc-d27b46d7dca3|7891091063301|Batata Palha São Braz Scrusch 80g
d352fae5-ca68-486d-a726-988ccf63402c|7891079012048|Macarrão Instantâneo Costela Churrasco Cup Noodles 68g
d379079e-4d66-4658-97fd-c0fca3633a78|7898669340079|Cerveja Artesanal American Lager Backbone 600ml
d37a62f7-8a67-418e-a4b8-f3a323179df5|7891991300957|Cerveja Ipa Patagonia 355ml
d37cdc35-0882-455c-bcbf-5ec1e8e70e60|32656671|Cerveja Caracu Lata 350ml
d3ba959b-bd5b-4c66-9830-dc08933fcb48|7896024761453|Biscoito Leite Maltado Chocolate Piraquê 132g
d3c92628-7f68-470f-bafd-29fce3598b35|7804320747835|Vinho Tinto Chileno Reservado Sweet Red Concha Y Toro Garrafa 750ml
d3d1ca54-91f7-4f59-bf2b-823a52e1c2c9|7892840823375|Batata Frita Lisa Clássica Lays 70g
d3e28b3b-b615-4425-baf9-c3bbc0f2e415|7891136057029|Aperitivo Importado Aperol 750 Ml
d3f92b61-03ce-44fb-897a-617139883fdb|7896756800307|Vinho Tinto Miolo Seleção Garrafa 750ml
d409180e-76dd-42d8-acf4-86c15ecc1d32|7898557010275|Chips de Pipoca Queijo Nacho Popps Sem Glúten Roots To Go Embalagem 35g
d40f3a48-e44c-4540-9e7e-80b76d78a5ef|7312040350063|Vodka Absolut Raspberri 750ml
d421bc87-e373-4224-adc2-f0a629e28e62|7898931305140|Água Mineral Lev com Gás 500ml
d423576a-952e-40d6-9054-d53318253bb5|7896916800314|Refrigerante Rossi Tatuina Garrafa 600ml
d43613f0-02a7-46a8-b2b1-63d636c44a3d|7798123971620|Espumante Chac Chac Brut 750ml
d440d6ca-f475-4af1-b986-7f586f41763b|999038885|Vinho Verde Casal Garcia Branco 750ml
d4501bd4-fcd8-4874-b00c-8f1475b8f335|7892840822828|Salgadinho de Milho Sabor Bacon Pingo Douro Elma Chips 30g
d458e04a-8155-4f69-a0aa-5d4317e318d6|7892840812737|H2oh Citrus 500ml
d46f4248-0528-4581-8e89-7342167a3123|7622300992347|Biscoito Integral 288G Club Social Tradicional
d4734808-f3ce-42b9-ba84-c684ad90297e|7897395000394|Cerveja Petra Puro Malte Long Neck 330ml
d47ca3b0-15e7-432c-be3d-dda4c41c2334|5000329002537|Gin Beefeater London Dry 750 Ml
d483f321-f451-4e90-b990-5742d2158813|7891079001011|Miojo Lámen Suave Sabor Galinha Nissin 85g
d4a4be11-8790-45bd-bb07-b7513aae5b43|7898726150030|Licor Ballena de Coco 750ml
d4b6f3ba-235c-45b3-b15c-3979d4442481|7896262500180|Água Mineral Sem Gás Ouro Fino 6l
d4d28377-61fc-4b55-9a26-ea9b8f529eb2|5601213188216|Vinho Português Casal Mendes Branco 750ml
d4ddd6c9-5914-4837-8ce8-eb2ad51af470|7804413000922|Vinho Tinto Chileno Carmenere Casas Del Toqui 750ml
d4e17c58-db1e-4ec5-b8ed-9fe7dba1cd69|3159560603279|Vinho Tinto Francês Calvet Merlot Garrafa 750ml
d4eb874c-7633-4226-b0b9-f9df3be5c00f|7891125000081|Vermouth Martini Rosato 750ml
d4ef420e-7b35-4859-a815-6b319d7bd950|7891991008778|Refrigerante Guaraná Antarctica 1,5l
d4f76273-8072-4b38-b0fb-2492e2536c14|7891000345665|Biscoito Recheado Negresco Nestlé 100g
d513834c-f41f-4277-bab0-62d693cd3875|7891330018673|Stikadinho Go Chocolate Bibs Morango Neugebauer 40g
d5254d4e-35a9-4f19-99df-988d8802b052|7896267702725|Vinho Tinto San Martin Bordô Suave Garrafa 750ml
d5283b1a-9786-4b27-a85b-c4e5d93a1dd7|7898413361091|Espumante Lídio Carraro Faces Do Brasil Moscatel 750ml
d52a0a14-3f8e-4a61-9727-601295176492|7896385800518|Água Mineral Sem Gás Floresta 5l
d535cdaa-c5cb-4ea4-a9d9-def7329f25ca|7896004006284|Batata Pringles Queijo 109g
d535e34b-d01d-4df7-aade-7d9fc011849d|7898902465187|Agua Mineral Sem Gás Mar Doce 510ml
d53992cc-7e80-43b3-b3e0-783cb970efdf|7892840812416|Refrigerante de Limão Zero Açúcar H2oh 1,5l
d53a469c-a078-43c4-956f-1f1271a75747|8054181281330|Vinho Il Viaggio Cantina Dei Mestri Rosso 750ml
d53ab264-d97b-4672-89f2-7eb2eb20c7ad|7798123973044|Vinho Argentino Chac Chac Cabernet Tinto 750ml
d53ab5cf-93b5-4d4e-86f7-6e13205c60f9|8410702000215|Vinho Tinto Crianza Via Albali 750ml
d53bbf72-1605-4270-af90-21ba0c910e5f|8005390043080|Vinho Tinto Italiano Sartori Appassione Rosso Delle Venezie 750ml
d54847ca-aedc-4f0f-8f9a-d520341fde8c|7891150054936|Picolé Muita Fruta Sabor Manga Fruttare 59g
d54e4447-43bb-4ec1-8a88-f35ae1fc3b1f|7804314945056|Vinho Tinto Chileno Viu Manent Cabernet Sauvignon 750ml
d5565751-64c6-4635-b792-951d39c6f674|7899975800523|Picolé Oreo 65g
d5673c27-99e3-4470-bf33-c929e2a9d11b|7896468700056|Água Mineral com Gás Fonte da Ilha 500ml
d574837f-6044-444f-896d-0c108db58ba6|7892840823399|Batata Frita Lisa Creme De Cebola Lays 70g
d5797aae-898c-4245-9309-128f9c4d3efc|7896741703774|Chopp de Vinho Tinto Stempel 500ml
d593f0d2-83af-46af-a556-0411d43c2a45|7896051166412|Bebida Láctea Whey 15g Sabor Chocolate Itambé 250ml
d5a1d136-fc63-40a4-8ac9-466eb67f0623|7898070399314|Água Mineral Sem Gás Nova Aqua 500ml
d5a8e5e5-8fbf-4bca-9fb3-cb97f17ac307|7898005510159|Água Mineral Premium Sterbom Com Gás 300ml
d5b0f04b-6930-43ba-ba82-bad63ec5bf85|7622210697172|Goma Mascar Trident Un Fresh Inten
d5bf5f8e-77c9-41ef-897d-27e56bb95adf|7898960889390|Chopp German Lager Walfanger 1l
d5cc320d-5f67-4bba-b1ef-88ca8862ddd7|7898029860117|Cachaça Volúpia Diamante 700ml
d5dff9ad-ce96-438a-9cc0-b605b6690ce4|7892840822873|Salgadinho de Milho Sabor Presunto Fandangos Elma Chips 190g
d5f427bf-81e6-4de5-849a-c7693043dff7|7898949766308|Vinho Tinto Suave Monte Carmo 2l
d5fd2195-95fa-41f6-8a9e-b16484676701|7891991307819|Cerveja Pilsen Sabor Limão Flying Fish Lata 350ml
d603aa1a-dd7a-4c0d-8a0b-34b478501a5a|7891991014892|Cerveja Serrana 473ml
d6085b69-d92b-4a67-ab4a-2675176c7060|7892840814700|Batata Ruffles Original 30g
d609bb49-f3b6-491a-ba73-39510512fb2c|7791203003341|Vinho Argentino Malbec La Linda 750ml
d60cf020-76f6-411f-8eb3-f658cdb033db|7892840821746|Popcorners Kettle Corn 57g
d62dc6a1-6bda-4014-a849-3ffef9d563bb|7898132841072|Energético Extra Power 270ml
d6347506-9962-44dd-b804-172abb764220|789199129807|Budweiser Zero 350ml
d64204cd-cc2a-41ff-8a73-1d8f0a0c5728|7896045507139|Amstel Vibes Morango E Melancia Lata 269ml
d64295d7-4ea8-4022-99a1-0ed7bcc90e41|7790036971872|Vinho Branco Argentino Blend Viña Mayor 750ml
d649bd8e-379c-41e2-bf94-50c93bc3c613|7894900065114|Sprite Guaraná 1l com Vasilhame Incluso
d64f82a5-43ed-4784-969f-f76dec5e0945|7891079000205|Macarrão Instantâneo Lámen Carne Nissin Miojo Pacote 85g
d654150d-2de1-4778-83e7-4adf32cfa067|7804350596236|Vinho Reservado Cabernet Sauvignon Santa Carolina 750ml
d65daa53-8041-4b6a-a05b-381933677d82|79108263|Stella Artois 269ml
d66bc4a7-7b34-4f99-b403-f20f575db9f5|7804314945094|Vinho Tinto Chileno Viu Manent Reserva Malbec 750ml
d693db08-4dae-45f9-9991-2552a7c3c3e3|7896635103574|Pipoca Doce Bebela Embalagem 90g
d69642ae-79e0-4d97-a495-66badcdb37b2|7898994939788|Nude Creme de Aveia Sem Glúten 200g
d6d57b34-fb55-4cab-89d4-c35df595e0d3|7892840825355|Salgadinho Doritos Queijo Nacho 183g
d6ff6760-f783-4773-80b2-5febd49fd1a0|8054181281347|Vinho Branco Italiano Trebbiano Il Viaggio 750ml
d7122fad-6519-43ee-83ef-455086ca855b|7898965094201|Kombucha Pink Lady Maçã E Pitaya Tao 350ml
d72b5b3d-eb6e-4b6b-8d21-78ab2b43e61e|7891991303873|Sukita Tubaina 2l
d73b724a-bdc1-4057-8d49-def46b0da328|8410221903035|Licor 43 Creme Brulee 700ml
d74376a5-1c54-4c52-bebc-1178d70fa381|7898099397636|Chopp Growler Vinho 58 Wienbier 1,5l
d760e2fc-5089-43c7-ba0e-24c97ccdd144|7793440000619|Vinho Argentino Branco Benjamin Nieto Senetiner Suave e Refrescante 750ml
d7621843-d9c3-4ddb-b3d7-d612af28df42|7891991301039|Cerveja Stella Artois 330ml
d76cad8a-8f81-4626-84a2-3dac8b636e24|7892840818128|Batata Elma Chips Ruffles Cheddar Bacon 37g
d77cc9c4-9436-4ed0-a81e-2b32ff5a7cf0|7892840233846|Salgadinho Cheetos Onda Requeijão Pacote 160g
d77eddef-9938-4c8f-a51e-4df3b8ae5f30|7896336809898|Chopp de Vinho Pinkmoon Vidro 600ml
d78bf282-f3c7-4965-a158-fb44679fa7cd|7622210574671|Salgadinho Club Social Snack Barbecue 68g
d7903cf9-d92a-4a7e-a131-a4e6b1761b5f|7892840820671|Isotônico Laranja-Lima Gatorade Atividades Diárias 350ml
d7968349-66c3-49d7-b287-eeb368096369|7892300003002|Batata Palha Sinhá Tradicional 120g
d7a04ed2-cf55-4f51-83e0-83d8c23d2576|7898196701121|Água Mineral Sem Gás Crystal 500ml
d7a3eb21-2987-4718-8d5c-3d436b3da5d5|7898628840602|Água Mineral Sem Gás Serra Negra 5l
d7a82d39-9913-4529-9258-ce3e25e26fb4|7891095030903|Mix de Pimenta Kitano Reserva Vidro 45g
d7b95d17-bbba-41e7-a762-777c734fc84e|7804320087016|Vinho Casillero Del Diablo Carmenere Concha Y Toro 750ml
d7f2bc67-079c-49a7-a46d-694aba6e8c47|7891098041081|Chá Ice Tea Leão Limão Zero 1,5l
d8a5dcd2-001c-47d8-b9a6-e9ee1d47c542|7891149040407|Cerveja Malzbier Long Neck Brahma 355ml
d8e4cdce-b33a-4838-8ff2-6e41c58ab6c6|7894900320046|Refrigerante Citrus Schweppes Zero Leve Em Açucares 350ml
d8e742ac-3df9-4764-a77c-085b0c98933d|17894900681106|Refrigerante Sabor Limão Sprite 2l
d9fe2153-1176-480b-ad86-0ee6e03760fa|7897395040246|Cerveja Pilsen Itaipava 250ml
da51466d-5a27-4fde-9261-8bc1a819be8c|7896607100532|Cachaça Pitu Latão 710ml
da557183-6431-4bac-8fd4-b259207560b5|7894900031751|Refrigerante Laranja Fanta Garrafa 1,5l
da62d228-775e-455a-8766-fd1648e6a111|5099873289792|Whisky Jack Daniels 700ml
dac7df85-6775-4ead-ae96-6dae75fd3956|7894900185010|Refrigerante Guaraná Zero Açúcar Kuat Embalagem Pet 200ml
dadee64a-3c75-4ca8-9440-e56adeb09db6|7894900027020|Refrigerante Coca Cola 2,5l
db36f010-ded9-4fbd-951d-96f1d8a6f4e2|7891098041128|Chá Ice Tea Leão Pêssego Zero 300ml
dba2a584-9433-484d-b36b-f33c9a97d81d|7897395099329|Cerveja Puro Malte Petra Lata 350ml
dbaee658-a2ff-4c4f-b122-81b7689e673f|7891991301893|Cerveja Patagonia Weisse 350ml Lata
dbd213b7-feb2-4dec-af8f-f9e2e045d570|7894900011708|Coca-Cola Original 3l
dcb4ac41-bd91-4178-a825-35f136e4233a|7898605253852|Cerveja Colorado Indica 350ml
dcbda87d-00d3-44b6-baec-52992fa53fd1|7894900941517|Refrigerante Guaraná Jesus Pet 2l
dcbdd03c-e086-4822-84df-7ef9d0ec2dca|7891991308830|Beb Alc Mista Beats 269ml Lt Pink Lemonade
dd077b79-1294-4949-ba60-5f63b68fae57|7899465201861|Energético Vulcano 1l
dd0f1792-42c8-4c06-8411-7f7c0c420de8|7893218003634|Vodka Smirnoff 1,75 L
de6fc895-d81b-4a98-aae2-114929efb17a|7891991302777|Cerveja Long Neck Bohemia 330ml
ded0c07a-1e19-4c56-87e1-537772f751a0|5000196003774|Whisky Master Buchanan's 750ml
df5150b4-5fd6-4848-a80b-6f4b2c2ee413|7891050001412|Kit Ballantines Whisky 750ml + 3 Copos Bourbon Finish
df897940-3f6c-4b3b-afaa-8172c9fe3851|7898953990065|Cerveja Estrella Galicia Puro Malte Lata 350ml
dfa8f902-7057-452e-a729-7d2ef9abdb78|5900869228568|Energético Red Bull Tropical 250ml
e0ccf2af-613e-4101-9b8d-bb78f168a84e|7891991012126|Cerveja Serramalte 300ml com Vasilhame Incluso
e0f74257-d12a-4e48-8e3f-d584fdf2b0df|7891050000101|Whisky Escocês Blended Passport Selection Garrafa 1l
e101b9d1-24ed-4d3b-b724-2e0e519c5883|7897507404973|Whisky Jack James Frutas Tropicais 900ml
e1af48ae-8f63-451b-a747-1f564b23affd|7896045506910|Cerveja Heineken Zero Lata Sleek 350ml
e1ca8116-9ba0-4bbe-8110-992b6c8ffc27|7898694892949|Mansão Maromba Whisky + Combo Colors Berry 1l
e1cc3363-6fc9-4254-8323-a0575267e035|5000267171494|Whisky Escocês Johnnie Walker Blue Label Garrafa 50ml
e21dac35-f2c0-4414-8526-7405be2bb904|7891042000195|Chá Pronto Com Pêssego Lipton Ice Tea 1,5 Litro
e261ce5f-384e-439a-b7d8-47c95d184792|7894900030396|Refrigerante Laranja Fanta 220ml
e30d5ca4-b591-42c0-80f6-c46ddb5b9209|7898906925281|Cachaça Matuta Abelha Rainha Mel E Limão 1l
e330400c-ae05-4e08-8c78-0b506915f547|7894900701517|Refrigerante Coca-Cola Sem Açúcar 2l
e3c15170-0bda-481f-adab-2588326d544b|5000196003781|Whisky Master Buchanans 750ml
e3dbc6e1-b264-4a85-9dfc-37291b538574|5011013100132|Licor Baileys 750ml
e4323d12-6874-42b4-92c3-659ae79a9f39|7896383700681|Cachaça Ouro Ypióca 965ml
e45359ff-1bd4-4dc4-b15a-2bb339c64a93|7891098041630|Chá Preto com Limão Ice Tea Leão com Gás Lata 290ml
e4dd0e2c-f25d-49d6-862c-c2394e300fe0|7899914200629|Energético Vibe Tradicional 2l
e57ffbf2-cb8e-418c-8a8b-02565a4b06ec|5010106110164|Whisky Ballantines 17 Anos Garrafa 750ml
e5bb6955-8d4f-4e80-90c6-2f6d4e8b71e4|8807616186|Vodka Ciroc 750ml
e5e3726e-dfb4-479b-bd9c-1c4866d77bd9|7894900705119|Coca-Cola Zero Açúcar 1l Vasilhame Incluso
e774f08c-35f7-4bf4-9c38-ade567244431|7898080664808|Energético Tropical Zero Açúcar Baly 473ml
e79bcc84-2390-4fd0-87eb-539563ba47b1|5010327223209|Whisky Escocês Grants Tripple Wood Blended Scotch Whisky 1l
e7bd8a45-829a-43b8-b2e7-b9ba9c87a2dd|7891991008655|Refrigerante Guaraná Antarctica 2,5 l
e8589845-e875-4ffa-9618-7386c49dabb0|7898738660640|Cerveja Zero Álcool Império Long Neck 330ml Unidade
e89545bd-1ed5-4027-bba7-f9ecf2c675ad|7893316634006|Cerveja Lata Puro Malte Skol 473ml
e89b8411-cc9b-47a3-b630-059b6a0217eb|7898915949957|Cerveja Império Ultra Sem Glúten Long Neck 275 Ml
e9793dd0-a4f3-49b4-9a6a-da9449767243|7894900940015|Refrigerante Jesus Guaraná Lata 350ml
ea59f976-b697-409b-b20c-31e0c800ce7c|9002490214166|Energético Red Bull 473ml
ea7e3c64-058b-4ff1-bc6b-852e5761ef64|7896002111218|Bebida Ice 51 Frutas Vermelhas 275ml
eabbdd76-c830-40ab-8332-618ea7e9a1d1|82184004364|Whisky Jack Daniel'S Apple 1 L
ead2c745-6917-4ca1-9511-e902e4a9f83e|7896547500843|Bebida Ice Skarloff Vodka Frutas Vermelhas 275ml
eadc099b-d394-4fb2-893a-d929339de677|5000267096278|Whisky Red Label Johnnie Walker 50ml
eb392312-c7cf-44ee-b63f-d53a4b8ea9e3|70847034803|Energético Monster Dragon Ice Tea Lemon 473ml
ebfa6c81-edb3-4157-b199-41c40761f0a0|7891991306980|Beb Alc Skol Beats Senses Pet 1l
ecd2dbdc-fe04-45fd-b439-9c43233aa69f|7896045506095|Cerveja Bavaria Lata 350ml
ecf91383-e58d-4c9c-a508-34ea4438c5d6|7893218003726|Vodka Watermelon Smirnoff Garrafa 998ml
ed02e3ad-4d82-48ad-b27f-11c5fd085fed|7891991305440|Cerveja Munich Helles Puro Malte Spaten Garrafa 330ml
ed074198-4a8a-4fda-b342-a5ecd9ca6abf|7896045506514|Cerveja Blue Moon Long Neck 355ml
ed1587e8-8bd3-480d-a3c4-cc15a3b44b73|7896383730244|Cachaça Ypioca com Guaraná 1 Litro
ed7c556f-9f19-41af-b410-f503a871b4e0|7899914200667|Energético Vibe Melancia 2l
ed86420b-7566-46ac-9a7a-029a2b277204|7896273100386|Whisky Old Ville Garrafa 1l
edd38e9d-2ca2-4ec0-a6d8-60657017833b|7896010006513|Aperitivo Aperol Spritz Garrafa 275 Ml
ef0a38f1-7fbc-440c-8064-9fbf14287280|7898377662241|Energético Pink Lemonade Zero Açúcar Tnt Focus Lata 473ml
ef717e3c-45cb-4524-a572-af9bf62b3f0d|7894900150018|Refrigerante Fanta Laranja Zero Adição de Açúcares Lata 350ml
efca6036-a725-47b9-9533-03e43403d2db|7894900701814|Coca-Cola sem Açúcar 1,5l
efe5dec7-bab3-46bf-81bf-1678ef4b5a12|7898970731283|Gelo P/Gin Tonica Coco Leve 190g Limao/Geng/Hort
f032d65a-481e-4b24-b26f-5f86ca426f1c|7896336810795|Bebida Alcoolica Ousadia Ice Green Fruits 275ml
f03f56c7-1889-4a37-969e-616d60179618|7898938890045|Energético Monster Pipeline Punch 473ml
f0abdb03-593c-4548-a5ea-7de93aabaf19|5000267091006|Whisky Johnnie Walker Swing Garrafa 750ml
f0ea39f3-37d9-4a93-943e-91b274509b42|7899914200674|Energético Vibe Tropical 2l
f1655ed2-3e43-40cc-8770-ec1d37aca34b|7896273100515|Vodka Balalaika Frutas Vermelhas Embalagem 1l
f16b1127-1c42-4573-a042-776aa4581858|7898694892673|Mansão Maromba Cachaça + Caipirinha Limão 1l
f20c81e0-8518-4c85-90fd-19b808dd4fa4|7892840820862|Refrigerante Cola Black Pepsi 1l
f24320cf-ee76-42a8-bb1e-1b60245d6773|7894900093056|Refrigerante Guaraná Fanta Garrafa 2l
f2d59dea-3a7a-4845-8a35-bfda2a6b831d|7892840802714|Refrigerante de Cola com Limão Twist Pepsi 2l
f3588ef6-6db5-40c1-89e4-d19e01c1f97d|7898694893120|Mansão Maromba Whisky + Combo Double Darkness 1l
f360bfac-d5c2-4234-8a2b-4c990aff1bd1|7897395000363|Energético Zero Açúcar Tnt - Focus Fantasy 473ml
f3b84bb5-152e-46b2-b538-14ac751e72f0|7898915949001|Ice Leev 275ml
f3c95bdf-721c-472a-bc47-c98b4bfcd85e|7896010006360|Conhaque Dreher 900ml
f4777c6d-7bee-4efe-a9ba-1a54839df5c5|3000053219722|Cerveja Belga Hoegaarden White Witbier Long Neck 330ml
f48c9686-ec57-4b1a-b4e3-27d2f6b4f0d8|7898738660213|Bebida Mista Melancia Ice 275ml
f4dc41de-a674-4da2-b537-bfff056d2c6c|7894900941838|Refrigerante Guaraná Jesus 250ml
f4f86c65-26e1-4c02-a132-d42ed443928d|7896045507610|Cerveja Ultra Puro Malte Lager Sem Glúten Amstel Lata 350ml
f5846e39-c945-4043-8323-fd841c24cd26|7898080666222|Energético Melancia Zero Açúcar Baly Garrafa 1l
f5cac006-d87f-445d-91d7-7388002395b7|7898915949414|Cerveja Puro Malte Lager Long Neck Império 210ml
f614ccc8-e40a-492f-a2af-9e796195adfc|7897395000509|Bebida Mista Alcoólica Gaseificada Frutas Vermelhas Ice Cabaré 275ml
f6d19a14-57cd-446d-bc73-571f8e7fd750|7896005403884|Energético Flying Horse Energy Drink Zero 270ml
f700d265-b556-4459-8dff-bf998baeaac2|835229001305|Vodka Absolut Citron 750ml
f7326af1-7b99-4fed-a0ac-0930c0f57fb4|7898996082239|Gelo Saborizado Coco Leve Maçã Verde 190g
f80326ff-ebe7-491b-93e0-43e317a18cf5|7896273100683|Vodka Fruits Sabor Limão Balalaika 1l
f88e5882-54d1-4005-888d-4533a83e5b1e|7891991002561|Refrigerante Guaraná Antarctica Garrafa 1l
f88e802b-8298-479c-a385-3a57f3bc4ca0|7896045507634|Cerveja Ultra Amstel Lata 473ml
f99066f7-65d9-4ded-9ddb-dde13a91391e|9002490240875|Energético Red Bull Coco E Açaí 250 Ml
fa8b8eb5-8c01-41ce-b57e-517089c0072e|7899914200728|Energy Drink Sabor Lichia Vibe 2l
fb1a0c8c-0d63-43fb-8c4d-86b3a9dae863|7898080666451|Bebida Energética Baly 473ml Energy Drink Maçã Verde
fb31882a-5b66-4b60-b848-697015ab2a38|7896045506248|Cerveja Heineken Lager 473 Ml
fb3863b4-96c4-4cf2-abf9-1ddc769c81c9|7898938890021|Energético Monster Lo-Carb Lata 473ml
fb8d10b1-5605-4990-ae21-4dc22a1eb7bc|7891050000903|Vodka Nacional Orloff 1l
fba58ec9-a5a4-455b-a274-9321fab3def2|7891098040992|Chá Ice Tea Leão Pêssego 1l
fc27396d-ebf9-42f9-aecd-89d04e69388e|7610113001431|Rum 4 Anos Bacardí 750ml
fc4d9432-a251-4268-8128-e43064228c20|12200002501542|Energético Monster Juice Khaotic Tropical Orange 473ml
fc87bcdd-55e4-45c8-9b44-55c0ad5203d3|7896273100492|Vodka Balalaika Fruits Kiwi Garrafa 1l
fd30e1dd-dca4-4efa-9c30-30cfd30e966e|7898949352693|Energético Up Energy Drink Garrafa 2l
fd591475-8586-4bea-bf92-ff0e20bfa8fa|7896092504693|Vodka Askov Pêssego Garrafa 900ml
fdcce889-df5e-4ceb-a0cb-b22e7ced6eaf|7894900960013|Refrigerante Guaraná Jesus Zero Lata 350ml
fddff312-b508-474f-95d7-5208d9b89af5|7896273100126|Aguardente Vila Velha Garrafa 600ml
fe5c8b70-0c25-4749-95de-cf3d13b1af5f|7894900336535|Bebida Mista Alcoólica Gaseificada Sabor Whisky e Coca-Cola Jack Daniels Lata 269ml
fe677277-d959-4b79-8691-c0a4430a2a6c|7897395001490|Bebida Mista Alcoólica Gaseificada Tangerina Cabaré Ice Garrafa 275ml
fff9ae68-9d85-427f-ae26-abde644e255a|7898358323529|Energético Monster Ultra Paradise Zero Açúcar 473ml
`;
let ifoodBaseL = null;
const ifoodBase = () => (ifoodBaseL = ifoodBaseL || IFOOD_BASE.trim().split("\n").map((l) => { const [id, ean, ...n] = l.split("|"); return [id, n.join("|"), ean]; }));
//@FIM@
async function ifoodPortfolio(db) {
  const d = await lerMeta(db, IFOOD_IDEAL);
  return d && d.ids && d.ids.length ? d : { ids: IFOOD_IDEAL_INICIAL.map((x) => x[0]), itens: IFOOD_IDEAL_INICIAL, em: null };
}
// a leitura do catálogo inteiro pode não ter chegado até o fim: os desativados do portfólio entram com o nome que veio na lista do portfólio
// e também todo o resto do catálogo (IFOOD_BASE). Aqui só entra nome e código de barras; o ligado/desligado é sempre o da última leitura
function ifoodCompletar(D, port) {
  if (!D.ifoodTodos) D.ifoodTodos = { quando: IFOOD_BASE_EM, completo: false, itens: [] };
  const tem = new Set([...D.ifoodTodos.itens, ...((D.ifoodAtivos && D.ifoodAtivos.itens) || [])].map((x) => String(x[0])));
  for (const x of [...((port && port.itens) || []), ...ifoodBase()]) if (x[1] && !tem.has(x[0])) tem.add(x[0]), D.ifoodTodos.itens.push([x[0], x[1], x[2], false]);
  return D;
}
// nome de cada produto do iFood pelo código, com os do portfólio que ifoodCompletar mostra na tela: tudo que tem chavinha pode ser mudado (v2026.12.30k)
async function ifoodNomes(db) {
  const [port, todos, ativos] = await Promise.all([ifoodPortfolio(db), lerIfood(db, "todos"), lerIfood(db, "ativos")]);
  const n = new Map([...ifoodBase(), ...(port.itens || [])].filter((x) => x[1]).map((x) => [String(x[0]), x[1]]));
  for (const l of [todos, ativos]) for (const x of (l || { itens: [] }).itens) n.set(String(x.id), x.nome);
  return n;
}
const IFOOD_PEDACO = 1000; // itens por linha do banco (o D1 limita o tamanho de cada valor)
// v2027.01.01t: a linha do produto aparece no iFood antes do botão liga/desliga, e a extensão podia ler sem saber a situação (null). As telas
// mostravam "não sei" como desativado (Michelob Ultra 350 e Itaipava 350, 01/01). Em "Em venda" todo produto está ativo; no catálogo
// inteiro, vale a última lista "Em venda" e, sem ela, o que o catálogo anterior dizia.
async function ifoodSemDuvida(db, modo, itens) {
  if (!itens.some((x) => x[3] == null)) return itens;
  const poe = (f) => itens.map((x) => (x[3] == null ? [x[0], x[1], x[2], f(x[0]), x[4]] : x));
  if (modo === "ativos") return poe(() => 1);
  const [at, antes] = await Promise.all([lerIfood(db, "ativos"), lerIfood(db, "todos")]);
  const venda = new Set(((at && at.itens) || []).map((x) => x.id)), era = new Map(((antes && antes.itens) || []).map((x) => [x.id, x.ativo]));
  return poe((id) => (venda.has(id) ? 1 : at && at.completo !== false ? 0 : era.get(id) == null ? null : +era.get(id)));
}
async function roboIfoodReceber(db, env, req, dados) {
  await exigirRoboIfood(db, env, req);
  if (dados.erro) {
    // a extensão não conseguiu ler (ex.: o iFood saiu da conta no computador da loja): o robô avisa no WhatsApp
    const e = { quando: agora(), texto: String(dados.erro).slice(0, 300) };
    await db.batch([db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('ifood_erro', ?)").bind(JSON.stringify(e))]);
    const at = await atualAberto(db); // alguém apertou "Atualizar agora": sem o iFood, o Zé é lido assim mesmo
    if (at && at.zeEspera && /^Em venda/.test(e.texto) && (await atualPassa(db, at, { zeEspera: false }))) await produtosComparar(db, env, true).catch(() => {});
    return { ok: true, erro: e };
  }
  if (dados.modo === "ideal") {
    const ids = [...new Set((Array.isArray(dados.itens) ? dados.itens : []).map((x) => String((x && x.id) || "").slice(0, 60)).filter(Boolean))];
    // lista pela metade ou o catálogo inteiro (filtro que não pegou) não troca a que já temos
    if (!ids.length || ids.length > 1500 || dados.completo === false) throw new Erro(400, "a lista do portfólio ideal veio incompleta");
    await db.batch([sqlMeta(db, IFOOD_IDEAL, { ids, itens: dados.itens.map((x) => [String((x && x.id) || "").slice(0, 60), String((x && x.nome) || "").slice(0, 160), String((x && x.ean) || "").slice(0, 20)]).filter((x) => x[0]), em: Date.now() })]);
    return { ok: true, total: ids.length, ativos: (dados.itens || []).filter((x) => x && x.ativo === true).length };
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
  const guardar = await ifoodSemDuvida(db, modo, itens);
  const pedacos = [];
  for (let i = 0; i < guardar.length; i += IFOOD_PEDACO) pedacos.push(guardar.slice(i, i + IFOOD_PEDACO));
  const info = { modo, quando: String(dados.quando || "").slice(0, 30) || new Date().toISOString(), recebido: agora(), total: itens.length, ativos: guardar.filter((x) => x[3] === 1).length, pedacos: pedacos.length, completo: dados.completo !== false };
  const cmds = [db.prepare("DELETE FROM meta WHERE chave LIKE ?").bind(`ifood_${modo}_%`)];
  pedacos.forEach((p, i) => cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}_${i}`, JSON.stringify(p))));
  cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}`, JSON.stringify(info)));
  cmds.push(db.prepare("DELETE FROM meta WHERE chave='ifood_erro'"));
  await db.batch(cmds);
  const ligadosIf = itens.filter((x) => x[3] === 1 || (modo === "ativos" && x[3] == null)).map((x) => x[0]);
  await ativadoConferir(db, "ifood", info.quando, ligadosIf);
  // lista pela metade não prova que um produto está desligado
  await ligarConferir(db, "ifood", info.quando, new Set(ligadosIf), modo === "todos" ? new Set(itens.filter((x) => x[3] === 0).map((x) => x[0])) : info.completo ? null : new Set(), modo === "todos" ? 3600000 + ATIVADO_FOLGA : ATIVADO_FOLGA);
  await religadosGravar(db, "ifood", info.quando, new Set(ligadosIf.map(String)), modo === "todos" ? 3600000 + ATIVADO_FOLGA : ATIVADO_FOLGA);
  if (modo === "ativos") {
    const at = await atualAberto(db);
    await produtosComparar(db, env, !!at && at.zeEspera && (await atualPassa(db, at, { zeEspera: false }))).catch(() => {});
  }
  return { ok: true, ...info };
}
// ------------------------------------------------------------ botão "Atualizar agora" da tela Ativar/desativar produtos (v2026.12.29zr)
// Lê na hora o estoque do Linx, o iFood (extensão 3.3 do computador da loja) e, com a lista nova do iFood, o Zé.
// Um toque serve para todo mundo: quem aperta de novo em menos de 10 min acompanha a mesma leitura, para não abrir o iFood à toa.
const ATUAL = "produtos_atualizar";
const ATUAL_MIN = 10;
async function atualAberto(db) {
  const a = await lerMeta(db, ATUAL);
  return a && Date.now() - msDe(a.em) < ATUAL_MIN * 60000 ? a : null;
}
// muda o pedido só se ninguém mudou antes (a extensão pergunta por duas janelas, e duas pessoas podem apertar juntas)
async function atualPassa(db, a, v) {
  const r = await db.prepare("UPDATE meta SET valor=? WHERE chave=? AND valor=?").bind(JSON.stringify({ ...a, ...v }), ATUAL, JSON.stringify(a)).run();
  return !!(r && r.meta && r.meta.changes);
}
async function atualPedir(db, env, sessao) {
  const velho = await lerMeta(db, ATUAL);
  if (velho && Date.now() - msDe(velho.em) < ATUAL_MIN * 60000) return;
  const loja = await lojaVista(db);
  const viva = !!loja && Date.now() - msDe(loja.em) < 7 * 60000 && extDesliga(loja.versao, 3);
  const a = { em: agora(), por: sessao.nome, ifood: viva ? "pedido" : "", zeEspera: viva };
  if (!viva) a.ifoodErro = loja && Date.now() - msDe(loja.em) < 7 * 60000 ? "falta instalar a extensão 3.3 no computador da loja" : "o Chrome do computador da loja não está respondendo";
  if (velho ? !(await atualPassa(db, velho, { ifoodErro: null, linxErro: null, zeErro: null, ...a })) : !(await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES (?, ?)").bind(ATUAL, JSON.stringify(a)).run()).meta.changes) return;
  const guardado = await lerMeta(db, ATUAL);
  const falhas = {};
  // o Linx pode derrubar quem já está dentro: não entra junto com o robô do caixa nem com o das notas
  const [p, caixa, notas] = await Promise.all(["estoque_pedido", "robo_disparo", "notas_disparo"].map((k) => lerMeta(db, k)));
  const novo = (x, min) => !!(x && x.em) && Date.now() - msDe(x.em) < min * 60000;
  if (novo(caixa, 6) || novo(notas, 6)) falhas.linxErro = "outro robô está usando o Linx agora";
  else if (!novo(p, 6)) await dispararEstoque(db, env, sessao.nome).catch((e) => (falhas.linxErro = String(e.texto || "não consegui chamar o robô").slice(0, 150)));
  // sem o computador da loja, o Zé é lido assim mesmo
  if (!viva && !(await produtosComparar(db, env, true))) falhas.zeErro = "não consegui chamar o robô";
  if (Object.keys(falhas).length) await atualPassa(db, guardado, falhas);
}
// como está a leitura pedida: cada lado é "lendo", "ok" ou o motivo de não ter dado
async function atualVer(db) {
  const a = await lerMeta(db, ATUAL);
  if (!a || Date.now() - msDe(a.em) > 30 * 60000) return null;
  const q = {};
  for (const x of (await db.prepare("SELECT chave, COALESCE(json_extract(valor,'$.recebido'), json_extract(valor,'$.em'), json_extract(valor,'$.quando')) AS em FROM meta WHERE chave IN ('estoque_linx','ze_status','ifood_ativos','ifood_erro')").all()).results || []) q[x.chave] = /Z$/.test(x.em || "") ? Date.parse(x.em) : msDe(x.em);
  const t = msDe(a.em), passou = Date.now() - t > ATUAL_MIN * 60000;
  const lado = (k, erro) => (q[k] >= t ? "ok" : erro || (passou ? "não respondeu a tempo" : "lendo"));
  return { em: a.em, por: a.por, linx: lado("estoque_linx", a.linxErro), ze: lado("ze_status", a.zeErro), ifood: lado("ifood_ativos", a.ifoodErro || (q.ifood_erro >= t ? "o iFood não abriu no computador da loja" : "")) };
}
// v2026.12.29l: a extensão manda os "Em venda" de hora em hora (3.3); cada lista nova já chama a comparação Zé × iFood.
// O horário do próprio GitHub (produtos.yml) atrasa e pula rodadas, então ele fica só de reserva.
async function produtosComparar(db, env, agoraMesmo = false) {
  const recente = (s) => !!s && Date.now() - msDe(s) < 50 * 60000; // o iFood é lido de 30 em 30 min, mas o robô do GitHub continua de hora em hora (v2027.01.01u)
  const [chamou, info] = [await lerMeta(db, "produtos_chamado"), await lerMeta(db, "produtos_info")];
  if (!agoraMesmo && (recente(chamou && chamou.em) || recente(info && info.recebido))) return false;
  await db.batch([sqlMeta(db, "produtos_chamado", { em: agora() })]);
  try {
    await chamarRobo(env, "produtos.yml", { modo: "valer" });
  } catch (e) {
    await db.batch([sqlMeta(db, "produtos_chamado", { em: null, erro: String(e.message || e).slice(0, 200) })]);
    return false;
  }
  return true;
}
async function lerIfood(db, modo) {
  const r = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(`ifood_${modo}`).first();
  if (!r) return null;
  const info = JSON.parse(r.valor);
  const itens = (await lerPedacos(db, `ifood_${modo}_`, info.pedacos)).map((x) => ({ id: x[0], nome: x[1], ean: x[2], ativo: x[3] === 1 ? true : x[3] === 0 ? false : null, preco: x[4] }));
  return { ...info, itens };
}
async function roboIfoodEntregar(db, env, req) {
  await exigirRoboIfood(db, env, req);
  const e = await db.prepare("SELECT valor FROM meta WHERE chave='ifood_erro'").first();
  return { agora: agora(), ativos: await lerIfood(db, "ativos"), todos: await lerIfood(db, "todos"), erro: e ? JSON.parse(e.valor) : null };
}

// ------------------------------------------------------------ status dos produtos Zé × iFood
// O robô dos produtos (GitHub, de 30 em 30 min) manda a planilha pronta (.xlsx, comparação lado a lado);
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
  // v2026.12.17e: o robô também manda a mensagem pronta (a mesma do grupo CAIXA) para copiar no site
  const mensagem = String(dados.mensagem || "").slice(0, 20000);
  const itensDif = (Array.isArray(dados.itens) ? dados.itens : [])
    .slice(0, 400)
    .map((x) => ({ em: x && x.em === "ifood" ? "ifood" : "ze", ze: listaAlvos(x && x.ze), ifood: listaAlvos(x && x.ifood) }))
    .filter((x) => x.ze.length && x.ifood.length);
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('produtos_info', ?)").bind(JSON.stringify(info)),
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('produtos_planilha', ?)").bind(b64),
    db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES ('produtos_mensagem', ?)").bind(mensagem),
    sqlMeta(db, "produtos_itens", itensDif), // v2026.12.29m: lista com os códigos, para o botão Ligar
  ]);
  return { ok: true, ...info };
}
// v2026.12.17g: botão "Enviar no grupo CAIXA" da janela Status dos produtos (qualquer pessoa logada).
// Manda a mesma mensagem que o robô monta, pelo mesmo WhatsApp e grupo da abertura/fechamento.
// v2026.12.29r: sem os produtos que alguém já marcou como "já ativei"
async function produtosEnviarGrupo(db, env, sessao) {
  if (!cxWhatsLigado(env)) throw new Erro(400, "o WhatsApp ainda não foi configurado no Cloudflare (GREEN_ID_INSTANCE e GREEN_TOKEN)");
  const { info, mensagem } = await produtosAgora(db);
  const texto = mensagem.trim();
  if (!info || !texto) throw new Erro(400, "ainda não há mensagem pronta: espere a próxima rodada do robô dos produtos");
  const idadeMin = (Date.now() - Date.parse(info.quando)) / 60000;
  if (idadeMin > 120) throw new Erro(400, "essa comparação tem mais de 2 horas; espere a próxima rodada do robô dos produtos para mandar a lista certa");
  const ult = (await lerMeta(db, "produtos_envio_site")) || {};
  if (ult.quando === info.quando && ult.em && Date.now() - msDe(ult.em) < 60000) return { ok: true, ja: true, envio: ult };
  const cfg = await cxAcharGrupo(db, env, (await lerMeta(db, "caixa_whats")) || {});
  if (!cfg.grupo || !cfg.grupo.id) throw new Erro(400, "não achei o grupo CAIXA no WhatsApp: o número da Green API precisa estar no grupo");
  const r = await fetch(cxGreenUrl(env, "sendMessage"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: cfg.grupo.id, message: texto }),
  });
  if (!r.ok) throw new Erro(502, "o WhatsApp não aceitou a mensagem (Green API " + r.status + ")");
  const envio = { em: agora(), por: sessao.nome, quando: info.quando };
  await db.batch([sqlMeta(db, "produtos_envio_site", envio), sqlRegistro(db, sessao.nome, null, "enviou no grupo CAIXA os produtos diferentes Zé × iFood", null)]);
  return { ok: true, envio, grupo: cfg.grupo.nome || "CAIXA" };
}
async function produtosPlanilha(db) {
  const { info, mensagem } = await produtosAgora(db);
  if (!info) return { info: null };
  const p = await db.prepare("SELECT valor FROM meta WHERE chave='produtos_planilha'").first();
  return { info, base64: p ? p.valor : null, mensagem };
}

// ------------------------------------------------------------ "Já ativei" (v2026.12.29r)
// A pessoa ligou o produto direto no Zé/iFood e marca aqui: ele sai na hora das listas e dos contadores.
// A marca só vale até a próxima leitura daquele app. Se a leitura mostrar ligado, guarda em "visto"; se ainda mostrar
// desligado, o produto volta para a lista com aviso. O botão Ligar, quando dá certo, marca do mesmo jeito (como = 'site').
const ATIVADO_FOLGA = 5 * 60000; // leitura que terminou logo depois da marca pode ter visto o app antes da mudança
const sqlAtivadoTabela = (db) => db.prepare("CREATE TABLE IF NOT EXISTS ativado (app TEXT, id TEXT, nome TEXT, em INTEGER, por TEXT, como TEXT, visto INTEGER, PRIMARY KEY (app, id))");
const ativadoVale = (m, leitura) => !!m && (!(leitura >= m.em + ATIVADO_FOLGA) || (!!m.visto && leitura <= m.visto));
async function ativadoLista(db) {
  const r = await db.prepare("SELECT app, id, nome, em, por, como, visto FROM ativado WHERE em >= ? ORDER BY em DESC LIMIT 500").bind(Date.now() - 30 * 86400000).all();
  return r.results || [];
}
async function ativadoConferir(db, app, quando, ligados) {
  const t = Date.parse(quando);
  if (!t) return;
  const r = await db.prepare("SELECT id FROM ativado WHERE app=? AND visto IS NULL AND em <= ?").bind(app, t).all();
  const on = new Set(ligados.map(String));
  const l = (r.results || []).filter((x) => on.has(String(x.id)));
  if (l.length) await db.batch(l.map((x) => db.prepare("UPDATE ativado SET visto=? WHERE app=? AND id=?").bind(t, app, x.id)));
}
// pedido do botão Ligar que deu certo: também tira o produto das listas
const sqlAtivadoLigar = (db, id, app) =>
  db
    .prepare("INSERT OR REPLACE INTO ativado (app, id, nome, em, por, como, visto) SELECT l.app, json_extract(a.value,'$.id'), l.nome, ?, l.por, 'site', NULL FROM ligar l, json_each(l.alvos) a WHERE l.id=? AND l.app=? AND l.status='feito' AND l.acao='ligar'")
    .bind(Date.now(), id, app);
// a última comparação Zé × iFood, já sem os marcados: contagem, mensagem e lista
async function produtosAgora(db) {
  const [info, m, itensLidos, ativados] = await Promise.all([lerMeta(db, "produtos_info"), db.prepare("SELECT valor FROM meta WHERE chave='produtos_mensagem'").first(), lerMeta(db, "produtos_itens"), ativadoLista(db)]);
  const lista = itensLidos || [];
  let mensagem = m ? String(m.valor || "") : "";
  const desl = info && lista.length ? await desligadosPeloSite(db) : [];
  if (!info || !lista.length || !(ativados.length || desl.length)) return { info, mensagem, itens: lista, ativados };
  const deslEm = new Map(desl.map((x) => [x.app + x.id, x.em]));
  const mapa = new Map(ativados.map((x) => [x.app + x.id, x]));
  const leitura = { ze: Date.parse(info.quando), ifood: Date.parse(info.quandoIfood || info.quando) };
  const itens = [], fora = { ze: [], ifood: [] };
  let voltaram = 0;
  for (const x of lista) {
    const outro = x.em === "ze" ? "ifood" : "ze";
    if (x[outro].some((y) => !(leitura[outro] >= deslEm.get(outro + y.id) + ATIVADO_FOLGA) && deslEm.has(outro + y.id))) {
      fora[x.em].push(x.ze[0].nome);
      continue;
    }
    const ms = x[x.em].map((y) => mapa.get(x.em + y.id)).filter(Boolean);
    if (ms.some((y) => ativadoVale(y, leitura[x.em]))) {
      fora[x.em].push(x.ze[0].nome);
      continue;
    }
    const v = ms.find((y) => !y.visto);
    if (v) voltaram++;
    itens.push(v ? { ...x, volta: { em: v.em, como: v.como, leitura: leitura[x.em] } } : x);
  }
  const n = fora.ze.length + fora.ifood.length;
  if (n) mensagem = produtosMsgSem(mensagem, fora);
  return {
    info: { ...info, diferencas: Math.max(0, info.diferencas - n), ligadoZe: Math.max(0, info.ligadoZe - fora.ifood.length), ligadoIfood: Math.max(0, info.ligadoIfood - fora.ze.length), marcados: n, voltaram },
    mensagem,
    itens,
    ativados,
  };
}
// tira os marcados da mensagem que o robô montou, refazendo a numeração e os totais de cada parte
function produtosMsgSem(texto, fora) {
  if (!texto) return "";
  const [topo, ...partes] = texto.split(/\n(?=[^\n]*\*(?:Ligado|Desligado) no Zé\*)/);
  let total = 0;
  const novas = partes.map((p) => {
    const sai = [...(/\*Desligado no Zé\*/.test(p.split("\n")[0]) ? fora.ze : fora.ifood)];
    let n = 0;
    const linhas = p.split("\n").filter((l) => {
      const m = l.match(/^\d+\. (.*)$/);
      if (!m) return true;
      const i = sai.indexOf(m[1].trim());
      if (i >= 0) sai.splice(i, 1);
      else n++;
      return i < 0;
    });
    total += n;
    let k = 0;
    const resto = linhas.map((l, i) => (i === 0 ? l.replace(/\(\d+\)\s*$/, `(${n})`) : l.replace(/^\d+\. /, () => `${++k}. `)));
    return n ? resto.join("\n") : resto.slice(1).join("\n").trim(); // parte vazia: fica só o recado do fim, se estava nela
  });
  if (!total) return "";
  return [topo.replace(/\d+ produtos?/, `${total} produto${total > 1 ? "s" : ""}`), ...novas.filter(Boolean)].join("\n");
}
async function ativadoApi(db, sessao, metodo, corpo) {
  exigirAdmin(sessao);
  if (metodo !== "POST") throw new Erro(404, "rota não encontrada");
  const d = await corpo();
  const itens = (Array.isArray(d.itens) ? d.itens : [])
    .slice(0, 20)
    .map((x) => ({ app: x && x.app === "ze" ? "ze" : x && x.app === "ifood" ? "ifood" : "", id: String((x && x.id) || "").slice(0, 60) }))
    .filter((x) => x.app && x.id);
  if (!itens.length) throw new Erro(400, "falta o produto");
  const nome = String(d.nome || "").slice(0, 160);
  const onde = [...new Set(itens.map((x) => (x.app === "ze" ? "Zé" : "iFood")))].join(" e ");
  const em = Date.now();
  await db.batch([
    ...itens.map((x) =>
      d.desfazer
        ? db.prepare("DELETE FROM ativado WHERE app=? AND id=?").bind(x.app, x.id)
        : db.prepare("INSERT OR REPLACE INTO ativado (app, id, nome, em, por, como, visto) VALUES (?,?,?,?,?,'mao',NULL)").bind(x.app, x.id, nome, em, sessao.nome),
    ),
    db.prepare("DELETE FROM ativado WHERE em < ?").bind(em - 30 * 86400000),
    sqlRegistro(db, sessao.nome, null, d.desfazer ? "desfez o já ativei" : "marcou produto como já ativei", { nome, onde }),
  ]);
  return { ok: true, ...(await ligarDados(db)) };
}

// ------------------------------------------------------------ desligado com estoque (v2026.12.14g)
// Produto com estoque no Linx mas DESLIGADO no Zé ou no iFood = venda perdida. O site só AVISA (não liga nada).
// Estoque: Excel "Relatórios → Estoque → Posição" do Linx, enviado na própria tela (meta estoque_linx).
// Zé: o robô dos produtos (GitHub, de hora em hora) manda nome + ligado + EAN do par no iFood (meta ze_status_*).
// iFood: catálogo que a extensão já manda. Vendas: itens do "Relatório Vendas Dinâmico" que o robô do caixa já grava em cada turno.
// A conta (quem liga com quem) é feita no navegador, igual à margem dos produtos.
const ZE_PEDACO = 1500;
async function roboZeStatus(db, env, req, dados) {
  exigirRobo(env, req);
  const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 8000).map((x) => [
    String((x && x[0]) || "").slice(0, 30),
    String((x && x[1]) || "").slice(0, 120),
    x && x[2] === 1 ? 1 : x && x[2] === 0 ? 0 : null,
    String((x && x[3]) || "").replace(/\D/g, "").slice(0, 20),
    Array.isArray(x && x[4]) ? x[4].slice(0, 8).map((y) => String(y).slice(0, 60)) : [], // v2026.12.29u: códigos do mesmo produto no iFood
    String((x && x[5]) || "").slice(0, 16), // v2026.12.30zc: preço do produto no Zé
  ]);
  if (!itens.length) throw new Erro(400, "lista do Zé vazia");
  const pedacos = [];
  for (let i = 0; i < itens.length; i += ZE_PEDACO) pedacos.push(itens.slice(i, i + ZE_PEDACO));
  const info = { quando: String(dados.quando || "").slice(0, 30) || new Date().toISOString(), recebido: agora(), total: itens.length, ligados: itens.filter((x) => x[2] === 1).length, pedacos: pedacos.length };
  const cmds = [db.prepare("DELETE FROM meta WHERE chave LIKE 'ze_status_%'")];
  pedacos.forEach((p, i) => cmds.push(sqlMeta(db, `ze_status_${i}`, p)));
  cmds.push(sqlMeta(db, "ze_status", info));
  await db.batch(cmds);
  const sit = (v) => itens.filter((x) => x[2] === v).map((x) => x[0]);
  await ativadoConferir(db, "ze", info.quando, sit(1));
  await ligarConferir(db, "ze", info.quando, new Set(sit(1)), new Set(sit(0)));
  await religadosGravar(db, "ze", info.quando, new Set(sit(1)));
  return { ok: true, ...info };
}
// v2026.12.31zb: o site lê o Zé SOZINHO, de 15 em 15 min. Antes o Zé só era relido quando chegava a lista do iFood: com o computador
// da loja desligado, a tela ficava horas com a situação velha. Lê só os ATIVOS (mesmo filtro "Ativados" do Seu Zé, umas 5 páginas) e
// acerta quem mudou na última lista completa; nome, código de barras e par continuam vindo do robô dos produtos.
const ZE_LE_CADA = 15 * 60000;
const ZE_LE_PAGINAS = 12; // o Cloudflare deixa 50 chamadas por vez
const ZE_LE_Q = `query sellerProductInventory($filters: ProductInventoryFiltersInput! $pagination: PaginationInput!) {
  productInventory(filters: $filters, pagination: $pagination) { items { productVariantId isAvailable pricing { basePrice } } paginationInfo { page perPage total } } }`;
let zeLeChecado = 0;
async function zeLerAtivos(env, antes) {
  const on = new Set(), precos = new Map(); // v2027.01.02l: preço sem promoção, em centavos
  let total = 0;
  for (let page = 1; page <= ZE_LE_PAGINAS; page++) {
    const r = (await zvChamar(env, ZE_LE_Q, { filters: { isAvailable: true }, pagination: { page, perPage: 50 } })).productInventory || {};
    const n = on.size;
    for (const x of r.items || []) {
      if (!x || x.productVariantId == null) continue;
      if (x.isAvailable !== true) throw new Error("o Zé misturou produto desativado na lista dos ativos");
      on.add(String(x.productVariantId));
      precos.set(String(x.productVariantId), Math.round(Number(x.pricing && x.pricing.basePrice) * 100) || 0);
    }
    total = Number(r.paginationInfo && r.paginationInfo.total) || 0;
    if (on.size === n || on.size >= total) break;
  }
  // lista pela metade mostraria como desativado o que está ativo: na dúvida fica a leitura anterior
  if (!on.size || !total || on.size < total) throw new Error(`a lista dos ativos do Zé veio com ${on.size} de ${total}`);
  if (antes.ligados >= 40 && on.size < antes.ligados / 2) throw new Error(`o Zé mostrou só ${on.size} ativos (antes eram ${antes.ligados})`);
  return { on, precos };
}
async function zeLerPorTras(env) {
  try {
    zeLeChecado = Date.now();
    const db = env.DB;
    if (!db || !zvLigado(env) || Number(agora().slice(11, 13)) < 8) return;
    const t = Date.now();
    const [cru, vez] = await Promise.all([db.prepare("SELECT valor FROM meta WHERE chave='ze_status'").first(), lerMeta(db, "ze_leitura")]);
    const info = cru && jsonOu(cru.valor, null);
    if (!info || t - Date.parse(info.quando) < ZE_LE_CADA || (vez && t < vez.esperarAte)) return;
    // reserva a vez: outra cópia do site não lê junto
    const minha = JSON.stringify({ t, falhas: (vez && vez.falhas) || 0, esperarAte: t + 2 * 60000 });
    const r = vez
      ? await db.prepare("UPDATE meta SET valor=? WHERE chave='ze_leitura' AND valor=?").bind(minha, JSON.stringify(vez)).run()
      : await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('ze_leitura', ?)").bind(minha).run();
    if (!(r && r.meta && r.meta.changes)) return;
    let on, precos;
    try {
      ({ on, precos } = await zeLerAtivos(env, info));
    } catch (e) {
      // recusou: espera cada vez mais (10 min até 2 h), porque repetir login errado pode travar a conta
      const falhas = ((vez && vez.falhas) || 0) + 1;
      await sqlMeta(db, "ze_leitura", { t, falhas, erro: String((e && (e.texto || e.message)) || e).slice(0, 200), esperarAte: Date.now() + Math.min(120, 10 * 2 ** (falhas - 1)) * 60000 }).run();
      return;
    }
    await zePrecoGravar(db, precos);
    const quando = new Date(t).toISOString(); // hora em que COMEÇOU a ler
    const cmds = [], sit = { 1: [], 0: [] };
    // se o robô mandou a lista completa enquanto isto lia, vale a dele
    const igual = "EXISTS (SELECT 1 FROM meta WHERE chave='ze_status' AND valor=?)";
    for (let i = 0; i < (info.pedacos || 0); i++) {
      const p = (await lerMeta(db, `ze_status_${i}`)) || [];
      let mudou = false;
      for (const x of p) {
        const v = on.has(String(x[0])) ? 1 : x[2] === 1 ? 0 : x[2];
        if (v !== x[2]) { x[2] = v; mudou = true; }
        if (v !== null) sit[v].push(String(x[0]));
      }
      if (mudou) cmds.push(db.prepare(`UPDATE meta SET valor=? WHERE chave=? AND ${igual}`).bind(JSON.stringify(p), `ze_status_${i}`, cru.valor));
    }
    cmds.push(db.prepare("UPDATE meta SET valor=? WHERE chave='ze_status' AND valor=?").bind(JSON.stringify({ ...info, quando, recebido: agora(), ligados: sit[1].length }), cru.valor));
    const f = await db.batch(cmds);
    await sqlMeta(db, "ze_leitura", { t, falhas: 0, esperarAte: 0 }).run();
    const ult = f[f.length - 1];
    if (!(ult && ult.meta && ult.meta.changes)) return;
    await ativadoConferir(db, "ze", quando, sit[1]);
    await ligarConferir(db, "ze", quando, new Set(sit[1]), new Set(sit[0]));
    await religadosGravar(db, "ze", quando, new Set(sit[1]));
  } catch (_) {}
}
async function desligadosDados(db, env) {
  const so = (l) => (l ? { quando: l.quando, completo: l.completo, itens: l.itens.map((x) => [x.id, x.nome, x.ean, x.ativo, x.preco]) } : null);
  const lerZe = async () => {
    const ze = await lerMeta(db, "ze_status");
    if (ze) ze.itens = await lerPedacos(db, "ze_status_", ze.pedacos);
    return ze;
  };
  // vendas dos últimos 30 turnos, somadas por produto dentro do próprio banco (sem abrir cada turno aqui)
  const d = new Date(Date.now() - 3 * 3600000 - 30 * 86400000).toISOString().slice(0, 10);
  // v2026.12.31e: tudo ao mesmo tempo. Uma leitura depois da outra deixava a tela esperando
  const [ze, todos, ativos, v, dias, estoque, gelando, ocultos, fora, ativados, pares, nomes, desativados, mudar, igualar, mapaH, lojaSim, precoSite] = await Promise.all([
    lerZe(),
    lerIfood(db, "todos"),
    lerIfood(db, "ativos"),
    db
      .prepare(
        "SELECT json_extract(i.value,'$[0]') AS p, SUM(json_extract(i.value,'$[1]')) AS q FROM turnos t, json_each(t.doc,'$.entradas.linx.vendas') v, json_each(v.value,'$.it') i WHERE t.id >= ? GROUP BY p",
      )
      .bind("t-" + d)
      .all(),
    db.prepare("SELECT COUNT(*) AS n, MIN(id) AS de FROM turnos WHERE id >= ? AND json_type(doc,'$.entradas.linx.vendas')='array'").bind("t-" + d).first(),
    lerMeta(db, "estoque_linx"),
    gelandoLista(db),
    lerMeta(db, "desligados_ocultos"),
    lojaFora(db),
    ativadoLista(db),
    lerMeta(db, "produtos_pares"),
    lerMeta(db, "produtos_nomes"),
    desligadosPeloSite(db),
    mudarDados(db, env),
    Promise.all([lerMeta(db, "igualar"), lerMeta(db, "igualar_auto")]),
    db.prepare("SELECT json_extract(valor,'$.h') AS h FROM meta WHERE chave='produtos_mapa'").first(),
    lojaFora(db, "on"),
    precosSite(db),
  ]);
  return {
    estoque,
    ze,
    ifoodTodos: so(todos),
    ifoodAtivos: so(ativos),
    vendas: { dias: (dias && dias.n) || 0, de: dias && dias.de ? String(dias.de).slice(2) : null, itens: (v.results || []).map((r) => [r.p, r.q]) },
    gelando,
    ocultos: ocultos || {},
    lojaFora: fora,
    precoSite,
    lojaSim,
    lojaNunca: PEDIDO_FORA.source,
    ativados,
    pares: pares || {},
    nomes: nomes || {},
    desativados,
    igualar: { t: (igualar[0] && igualar[0].t) || 0, feitos: (igualar[0] && igualar[0].feitos) || [], auto: !igualar[1] || igualar[1].on !== false },
    mapaH: (mapaH && mapaH.h) || "",
    ...mudar,
  };
}
// ------------------------------------------------------------ varredura de 30 em 30 min (v2027.01.01za, pedido do Tálisson, 01/01)
// Ativo no Zé ou no iFood e desativado na Loja: ativa na Loja. Com a chavinha "Zé e iFood sozinhos" (igualar_auto, só administrador),
// faz o mesmo entre o Zé e o iFood. Não chama robô: usa as leituras que o site já tem. Quem diz qual produto do Linx é qual em cada app
// é a própria tela (produtos_mapa, gravado quando alguém abre o site), então vale exatamente o par que a loja vê.
// Não conta como ativo o que alguém mandou desativar por último no site, mesmo que o pedido ainda esteja na fila ou não tenha dado certo.
const IGUAL_CADA = 29 * 60000; // olhado a cada minuto, sai perto dos 30
const IGUAL_LEITURA = 90 * 60000; // leitura mais velha que isso não diz como o app está agora
const IGUAL_LOTE = 8; // por app em cada varredura
let igualChecado = 0;
async function mapaGravar(db, d) {
  const ids = (l) => (Array.isArray(l) ? l : []).slice(0, 12).map((x) => String(x).slice(0, 60));
  const itens = (Array.isArray(d.itens) ? d.itens : []).slice(0, 3000).filter(Array.isArray).map((x) => [lojaCod(String(x[0] || "").slice(0, 20)), String(x[1] || "").slice(0, 120), ids(x[2]), ids(x[3])]).filter((x) => x[0] && (x[2].length || x[3].length));
  if (!itens.length) throw new Erro(400, "a lista veio vazia");
  await db.batch([sqlMeta(db, "produtos_mapa", { em: agora(), h: String(d.h || "").slice(0, 20), itens })]);
  return { ok: true };
}
// a última palavra dada no site sobre cada produto de cada app, nos últimos 7 dias
async function igualPalavras(db) {
  const r = await db.prepare("SELECT app, acao, status, alvos, criado_em, atualizado_em FROM ligar WHERE criado_em >= ? AND status<>'resolvido' ORDER BY id DESC").bind(fmtBrasilia(Date.now() - 7 * 86400000)).all();
  const m = new Map();
  for (const x of r.results || []) for (const a of jsonOu(x.alvos, null) || []) {
    const k = x.app + a.id;
    if (a.id && !m.has(k)) m.set(k, { acao: x.acao || "ligar", status: x.status, em: msDe(x.atualizado_em || x.criado_em) });
  }
  return m;
}
async function igualarPorTras(env) {
  try {
    igualChecado = Date.now();
    const db = env.DB, t = Date.now();
    if (!db || Number(agora().slice(11, 13)) < 9) return;
    const ant = await lerMeta(db, "igualar");
    if (ant && t - ant.t < IGUAL_CADA) return;
    const mapa = await lerMeta(db, "produtos_mapa");
    if (!mapa) return;
    // reserva a vez: outra cópia do site não faz junto
    const feitos = ((ant && ant.feitos) || []).filter((x) => t - x.t < 86400000), vez = { t, feitos };
    const r = ant
      ? await db.prepare("UPDATE meta SET valor=? WHERE chave='igualar' AND valor=?").bind(JSON.stringify(vez), JSON.stringify(ant)).run()
      : await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('igualar', ?)").bind(JSON.stringify(vez)).run();
    if (!(r && r.meta && r.meta.changes)) return;
    const [fora, auto] = await Promise.all([lojaFora(db), lerMeta(db, "igualar_auto")]);
    const entreApps = !auto || auto.on !== false; // nasce ligada: escolha do Tálisson, 01/01
    if (!entreApps && !Object.keys(fora).length) return;
    const [ze, ifood, est, gel, ocultos, palavra, marcas] = await Promise.all([
      lerMeta(db, "ze_status").then(async (z) => z && { quando: Date.parse(z.quando), m: new Map((await lerPedacos(db, "ze_status_", z.pedacos)).map((x) => [String(x[0]), x[2] === 1 ? 1 : x[2] === 0 ? 0 : null])) }),
      lerIfood(db, "ativos").then((l) => l && { quando: Date.parse(l.quando), completo: l.completo !== false, m: new Map(l.itens.filter((x) => x.ativo !== false).map((x) => [String(x.id), 1])) }),
      lerMeta(db, "estoque_linx"), gelandoLista(db), lerMeta(db, "desligados_ocultos"), igualPalavras(db), ativadoLista(db),
    ]);
    const qtd = new Map();
    for (const x of (est && est.itens) || []) qtd.set(lojaCod(x[0]), (qtd.get(lojaCod(x[0])) || 0) + (Number(x[2]) || 0));
    const gelando = new Set(gel.filter((g) => g.status === "gelando" && msDe(g.liga_em) > t).map((g) => lojaCod(g.ean))), naoVende = new Set(Object.keys(ocultos || {}).map(lojaCod));
    const lido = { ze, ifood }, marcado = new Map(marcas.map((x) => [x.app + x.id, x.em]));
    const nova = (app) => !!lido[app] && t - lido[app].quando < IGUAL_LEITURA;
    // ativo agora? devolve a hora em que isso foi visto, 0 = desativado, null = não dá para saber
    const visto = (app, id) => {
      const p = palavra.get(app + id), q = lido[app], m = marcado.get(app + id) || 0;
      if (p && p.acao === "desligar" && !(m > p.em)) return 0;
      if (p && p.acao === "ligar" && p.status === "feito" && !(q && q.quando >= p.em + ATIVADO_FOLGA)) return p.em;
      if (m && !(q && q.quando >= m + ATIVADO_FOLGA)) return m;
      if (!nova(app)) return null;
      const v = q.m.get(id);
      return v === 1 ? q.quando : v === 0 || (app === "ifood" && q.completo) ? 0 : null;
    };
    const pronto = ([cod]) => qtd.get(cod) > 0 && !gelando.has(cod) && !naoVende.has(cod);
    const NOME = { ze: "Zé", ifood: "iFood" }, novos = [], cmds = [];
    for (const x of mapa.itens) {
      const off = fora[x[0]];
      if (!off || !pronto(x)) continue;
      // só vale o app visto ativo DEPOIS que a Loja foi desativada: antes disso a pessoa pode estar desativando nos 3
      const onde = [["ze", x[2]], ["ifood", x[3]]].filter(([app, l]) => l.some((id) => visto(app, id) > (msDe(off.em) || 0) + ATIVADO_FOLGA)).map(([app]) => NOME[app]);
      if (onde.length) novos.push({ t, nome: x[1], em: "Loja", por: onde.join(" e "), cod: x[0], off });
    }
    for (const n of novos) cmds.push(db.prepare("DELETE FROM meta WHERE chave=? AND valor=?").bind("loja_off:" + n.cod, JSON.stringify(n.off)), sqlRegistro(db, "Varredura", null, "ativou produto na loja", { nome: n.nome, ativoNo: n.por }));
    if (cmds.length) await db.batch(cmds);
    const guardar = (l) => sqlMeta(db, "igualar", { t, feitos: [...l.map(({ cod, off, ...x }) => x), ...feitos].slice(0, 60) }).run();
    if (novos.length) await guardar(novos);
    if (!entreApps) return;
    const lote = [], n = { ze: 0, ifood: 0 };
    for (const x of mapa.itens) {
      if (!pronto(x)) continue;
      for (const [app, l, outro, lo] of [["ze", x[2], "ifood", x[3]], ["ifood", x[3], "ze", x[2]]]) {
        // mais de um cadastro no app, pedido que já existe, que falhou ou que alguém desativou no site: fica para a pessoa
        const p = l.length === 1 && palavra.get(app + l[0]);
        if (l.length !== 1 || n[app] >= IGUAL_LOTE || (p && (p.acao === "desligar" || p.status !== "feito")) || visto(app, l[0]) !== 0 || !lo.some((id) => visto(outro, id) > 0)) continue;
        n[app]++;
        lote.push({ nome: x[1], [app]: l });
        novos.push({ t, nome: x[1], em: NOME[app], por: NOME[outro] });
      }
    }
    if (!lote.length) return;
    await guardar(novos);
    await ligarCriar(db, env, { nome: "Varredura" }, { lote }, "ligar");
  } catch (_) {}
}
async function desligados(db, env, sessao, metodo, caminho, corpo) {
  if (metodo === "GET" && caminho === "/api/desligados") {
    const [port, dados, portfolioZe] = await Promise.all([ifoodPortfolio(db), desligadosDados(db, env), zvProdutosPortfolio(db, env)]);
    return { ...ifoodCompletar(dados, port), portfolioZe, portfolioIfood: { ids: port.ids, em: port.em } };
  }
  if (metodo === "POST" && caminho === "/api/desligados/estoque") {
    const dados = await corpo();
    const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 5000).map((x) => [String((x && x[0]) || "").slice(0, 20), String((x && x[1]) || "").slice(0, 80), Number(x && x[2]) || 0, Number(x && x[3]) > 0 ? r2(Number(x[3])) : 0, String((x && x[4]) || "").trim().slice(0, 40)]).filter((x) => x[0] && x[1]);
    if (!itens.length) throw new Erro(400, "a planilha não tem produtos");
    const v = { quando: String(dados.quando || "").slice(0, 19) || agora(), em: agora(), por: sessao.nome, itens };
    await db.batch([sqlMeta(db, "estoque_linx", v), ...(await lojaChegou(db, itens)), sqlRegistro(db, sessao.nome, null, "estoque do Linx", { produtos: itens.length })]);
    return { ok: true, produtos: itens.length, quando: v.quando };
  }
  // v2026.12.14h: quantos desligados com estoque a tela achou (para o "O que falta hoje")
  if (metodo === "POST" && caminho === "/api/desligados/resumo") {
    const dados = await corpo();
    const resumo = { n: Math.max(0, Math.floor(Number(dados.n) || 0)), estoque: String(dados.estoque || "").slice(0, 19), em: agora() };
    await db.batch([sqlMeta(db, "desligados_resumo", resumo)]);
    return { ok: true, resumo };
  }
  if (metodo === "POST" && caminho === "/api/desligados/ocultar") {
    exigirAdmin(sessao);
    const dados = await corpo();
    const cod = String(dados.cod || "").slice(0, 20);
    if (!cod) throw new Erro(400, "falta o produto");
    const oc = (await lerMeta(db, "desligados_ocultos")) || {};
    if (dados.ocultar) oc[cod] = { nome: String(dados.nome || "").slice(0, 80), por: sessao.nome, em: agora() };
    else delete oc[cod];
    await db.batch([sqlMeta(db, "desligados_ocultos", oc)]);
    return { ok: true };
  }
  // v2027.01.01za: qual produto do Linx é qual em cada app, e a chavinha da varredura entre o Zé e o iFood
  if (metodo === "POST" && caminho === "/api/desligados/mapa") return mapaGravar(db, await corpo());
  if (metodo === "POST" && caminho === "/api/desligados/igualar") {
    exigirAdmin(sessao);
    const on = (await corpo()).auto === true;
    await db.batch([sqlMeta(db, "igualar_auto", { on, por: sessao.nome, em: agora() }), sqlRegistro(db, sessao.nome, null, on ? "ligou a varredura entre Zé e iFood" : "desligou a varredura entre Zé e iFood", null)]);
    return { ok: true, auto: on };
  }
  throw new Erro(404, "não encontrado");
}

// ------------------------------------------------------------ estoque em valor (v2026.12.23i)
// O robô do estoque (GitHub, estoque.yml, chamado pelo app Inventário todo dia às 11h) lê Relatórios → Estoque → Posição no Linx e manda os totais
// (custo médio e preço de venda) e a lista de produtos. Os valores só aparecem para o administrador.
// A lista (código, nome, quantidade) também atualiza a tela "Desligados com estoque", que antes dependia do Excel na mão.
async function roboEstoque(db, env, req, dados) {
  exigirRobo(env, req);
  const quando = String(dados.quando || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(quando)) throw new Erro(400, "data do estoque inválida");
  const t = dados.totais && typeof dados.totais === "object" ? dados.totais : {};
  const tot = {};
  for (const k of ["custo", "compra", "venda", "produtos", "negativos", "negCusto", "negVenda", "semCusto", "custoMaior"]) {
    if (typeof t[k] !== "number" || !Number.isFinite(t[k])) throw new Erro(400, "totais do estoque inválidos");
    tot[k] = r2(t[k]);
  }
  const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 5000).map((x) => [String((x && x[0]) || "").slice(0, 20), String((x && x[1]) || "").slice(0, 80), Number(x && x[2]) || 0, Number(x && x[3]) > 0 ? r2(Number(x[3])) : 0, String((x && x[4]) || "").trim().slice(0, 40)]).filter((x) => x[0] && x[1]); // 4º = preço de venda (tela Vender), 5º = Artigo do Linx (categoria)
  if (!itens.length) throw new Erro(400, "a lista do estoque veio vazia");
  const ant = await lerMeta(db, "estoque_valor");
  const dia = quando.slice(0, 10);
  const dias = [[dia, tot.custo, tot.venda], ...((ant && ant.dias) || []).filter((d) => d[0] !== dia)].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 90);
  // o medidor de compras usa a 1ª leitura da segunda até domingo, mesmo que o estoque seja lido de novo no mesmo dia
  const seg = semanaDe(dia), semana = ant && ant.semana && ant.semana.de === seg ? ant.semana : dia === seg ? { de: seg, valor: tot.custo } : null;
  const cmds = [sqlMeta(db, "estoque_valor", { quando, em: agora(), totais: tot, dias, semana }), sqlMeta(db, "estoque_pedido", null)];
  const lista = await lerMeta(db, "estoque_linx");
  if (!lista || !(lista.quando > quando)) cmds.push(sqlMeta(db, "estoque_linx", { quando, em: agora(), por: "Robô do estoque", itens }), ...(await lojaChegou(db, itens)));
  await db.batch(cmds);
  return { ok: true, produtos: itens.length };
}
// chama um robô do robo-notas no GitHub
async function chamarRobo(env, arquivo, inputs) {
  const token = String(env.GITHUB_TOKEN_DISPARO || "").trim();
  const repo = String(env.GITHUB_REPO || "").trim();
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Erro(500, "o botão ainda não foi ligado ao GitHub: faltam as variáveis GITHUB_TOKEN_DISPARO e GITHUB_REPO no Cloudflare");
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${arquivo}/dispatches`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "conferencia-sertao-beer", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: String(env.GITHUB_REF || "main").trim(), inputs }),
  });
  if (r.status === 404) throw new Erro(502, `não achei o arquivo ${arquivo} no GitHub (robo-notas)`);
  if (r.status !== 204) throw new Erro(502, `o GitHub não aceitou o pedido (${r.status})`);
}
// chama o robô do estoque e anota o pedido (botão da tela e app Inventário)
async function dispararEstoque(db, env, nome) {
  await chamarRobo(env, "estoque.yml", { avisar: "nao" });
  const p = { em: agora(), por: nome };
  await db.batch([sqlMeta(db, "estoque_pedido", p), sqlRegistro(db, nome, null, "ler estoque do Linx", null)]);
  return p;
}

// ------------------------------------------------------------ Fazer compras (v2026.12.28a), só administrador
// O botão chama o robô compras.yml: Linx → planilha → carrinho do BEES → auditor. O robô NUNCA fecha o pedido.
// meta: compras_pedido (andamento), compras_resultado (última rodada), compras_lista (o que pedir a fornecedores), compras_codigo.
const COMPRAS_LIMITE_MIN = 70; // sem resposta depois disso, o botão volta
const COMPRAS_ETAPAS = ["fila", "preparo", "linx", "entrando", "codigo", "procurando", "carrinho", "conferindo", "auditor", "pronto", "erro"];
const comprasAndando = (p) => !!p && !p.fim && (Date.now() - msDe(p.em)) / 60000 < COMPRAS_LIMITE_MIN;
// datas da rotina: Compra 1 = vendas de terça a quinta; Compra 2 = de sexta a segunda. Vale o último período que já terminou.
function comprasRotina(hoje) {
  const ultimo = (diaSemana, dias) => {
    let ate = diaMais(hoje, -1);
    while (new Date(ate + "T00:00:00Z").getUTCDay() !== diaSemana) ate = diaMais(ate, -1);
    return { de: diaMais(ate, -dias), ate };
  };
  const r = { 1: ultimo(4, 2), 2: ultimo(1, 3) };
  return { ...r, vez: r[1].ate > r[2].ate ? 1 : 2 };
}
// { compra: 1|2, de, ate } da tela → compra conferida; "propria" = as datas não são as da rotina
function comprasEscolha(dados) {
  const hoje = agora().slice(0, 10), rot = comprasRotina(hoje), tipo = Number(dados.compra) || rot.vez;
  if (tipo !== 1 && tipo !== 2) throw new Erro(400, "escolha Compra 1 ou Compra 2");
  const de = String(dados.de || rot[tipo].de), ate = String(dados.ate || rot[tipo].ate);
  for (const x of [de, ate]) if (!/^\d{4}-\d{2}-\d{2}$/.test(x) || isNaN(Date.parse(x + "T00:00:00Z")) || diaMais(x, 0) !== x) throw new Erro(400, "preencha as duas datas das vendas");
  if (de > ate) throw new Erro(400, "a primeira data tem de vir antes da segunda");
  if (ate > hoje) throw new Erro(400, "a segunda data não pode passar de hoje");
  if (diaMais(de, 6) < ate) throw new Erro(400, "o período das vendas pode ter no máximo 7 dias");
  return { tipo, de, ate, propria: de !== rot[tipo].de || ate !== rot[tipo].ate };
}
async function comprasTela(db) {
  const [p, resultado, lista, medidor, estoque, cresc, fat] = await Promise.all(["compras_pedido", "compras_resultado", "compras_lista", "compras_medidor", "estoque_valor", "compras_crescimento", "compras_faturamento"].map((k) => lerMeta(db, k)));
  return { pedido: p, andando: comprasAndando(p), resultado, lista: lista || { compra: "", itens: [] }, rotina: comprasRotina(agora().slice(0, 10)), medidor: medidorTela(medidor, estoque, cresc, fat), agora: agora() };
}
// v2026.12.29n medidor da semana (só referência, não mexe no pedido): quanto comprar de segunda a domingo e quanto já foi pedido de cada fornecedor.
// O crescimento é o da aba "crescimento" da planilha: o robô crescimento.yml lê e manda (meta compras_crescimento: { valor, em, pedidoEm }).
// meta compras_medidor: { venda (null = a venda da semana passada, que a tela soma), reserva, pedidos: [{ id, forn, valor, em, por }] }
const MEDIDOR_PADRAO = { venda: null, reserva: 20000, pedidos: [] };
const semanaDe = (dia) => diaMais(dia, -((new Date(dia + "T00:00:00Z").getUTCDay() + 6) % 7));
// Crescimento sugerido (só para se basear; quem vale é o da planilha). O robô faturamento.yml manda a venda do Zé por dia.
// Sempre semana com semana: o que se espera = a mesma semana do ano passado × quanto a loja cresceu de um ano para o outro
// (4 últimas semanas contra as mesmas 4 do ano passado). O sugerido compara com a semana anterior, que é a base do medidor.
function crescimentoSugerido(f, de) {
  if (!f || f.segunda !== de || !f.dias) return null;
  const soma = (ini, n) => { let t = 0; for (let i = 0; i < n; i++) { const v = f.dias[diaMais(ini, i)]; if (typeof v !== "number") return 0; t += v; } return t; };
  const agora4 = soma(diaMais(de, -28), 28), antes4 = soma(diaMais(de, -392), 28), passada = soma(diaMais(de, -7), 7);
  if (!agora4 || !antes4 || !passada) return null;
  const ano = agora4 / antes4, semanas = [];
  let base = passada;
  for (const n of [0, 7]) {
    const ini = diaMais(de, n - 364), vendeu = soma(ini, 7);
    if (!vendeu) return null;
    const espera = vendeu * ano;
    semanas.push({ de: diaMais(de, n), ate: diaMais(de, n + 6), antesDe: ini, antesAte: diaMais(ini, 6), vendeu: r2(vendeu), espera: r2(espera), pct: Math.round((espera / base - 1) * 100) });
    base = espera; // a semana que vem se compara com o esperado para esta
  }
  return { ano: Math.round((ano - 1) * 100), passada: r2(passada), semanas };
}
const faturamentoLendo = (f, de) => !!f && !!f.pedidoEm && f.segunda !== de && Date.now() - msDe(f.pedidoEm) < 5 * 60000;
function medidorTela(m, estoque, c, f) {
  m = { ...MEDIDOR_PADRAO, ...(m || {}) };
  const hoje = agora().slice(0, 10), de = semanaDe(hoje);
  // a conta é uma só para a semana toda: vale o estoque do começo dela, e cada compra só desconta.
  // O estoque de hoje não serve, porque já teria dentro o que foi comprado e vendido na semana
  const dias = (estoque && estoque.dias) || [], fixo = estoque && estoque.semana && estoque.semana.de === de ? [de, estoque.semana.valor] : null;
  const lido = fixo || dias.find((x) => x[0] <= de) || dias[dias.length - 1];
  return {
    venda: m.venda, reserva: m.reserva, cresc: c && typeof c.valor === "number" ? c.valor : null, crescEm: (c && c.em) || "", crescLendo: crescimentoLendo(c), de, ate: diaMais(de, 6), antesDe: diaMais(de, -7), antesAte: diaMais(de, -1),
    sugerido: crescimentoSugerido(f, de), sugLendo: faturamentoLendo(f, de),
    estoque: lido ? { dia: lido[0], valor: lido[1] } : null,
    pedidos: m.pedidos.filter((x) => x.em.slice(0, 10) >= de),
    fornecedores: [...new Set(m.pedidos.map((x) => x.forn))].slice(0, 20),
  };
}
const crescimentoLendo = (c) => !!c && !!c.pedidoEm && !(c.em >= c.pedidoEm) && Date.now() - msDe(c.pedidoEm) < 3 * 60000;
// a tela pede ao abrir; se foi lido ou pedido há menos de 2 minutos, não chama o robô de novo
async function comprasCrescimento(db, env) {
  const c = (await lerMeta(db, "compras_crescimento")) || {}, novo = (s) => s && Date.now() - msDe(s) < 2 * 60000;
  if (!novo(c.em) && !crescimentoLendo(c)) {
    await chamarRobo(env, "crescimento.yml", {});
    await db.batch([sqlMeta(db, "compras_crescimento", { ...c, pedidoEm: agora() })]);
  }
  await pedirFaturamento(db, env);
  return comprasTela(db);
}
// uma vez por semana; se falhar, tenta de novo quando a tela abrir depois de 10 minutos. Sem ele o medidor funciona igual
async function pedirFaturamento(db, env) {
  const f = (await lerMeta(db, "compras_faturamento")) || {}, de = semanaDe(agora().slice(0, 10));
  if (f.segunda !== de && !(f.pedidoEm && Date.now() - msDe(f.pedidoEm) < 10 * 60000)) {
    await db.batch([sqlMeta(db, "compras_faturamento", { ...f, pedidoEm: agora() })]);
    await chamarRobo(env, "faturamento.yml", {}).catch(() => {});
  }
}
async function roboFaturamento(db, env, req, dados) {
  exigirRobo(env, req);
  const dias = dados.dias && typeof dados.dias === "object" ? Object.entries(dados.dias) : [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.segunda)) || !dias.length || dias.length > 120 || dias.some(([k, v]) => !/^\d{4}-\d{2}-\d{2}$/.test(k) || typeof v !== "number" || !(v >= 0 && v < 1e6))) throw new Erro(400, "faturamento inválido");
  await db.batch([sqlMeta(db, "compras_faturamento", { segunda: dados.segunda, dias: Object.fromEntries(dias), em: agora() })]);
  return { ok: true };
}
async function roboCrescimento(db, env, req, dados) {
  exigirRobo(env, req);
  if (typeof dados.cresc !== "number" || !(dados.cresc >= -90 && dados.cresc <= 300)) throw new Erro(400, "crescimento inválido");
  await db.batch([sqlMeta(db, "compras_crescimento", { valor: r2(dados.cresc), em: agora() })]);
  return { ok: true };
}
async function comprasMedidor(db, nome, dados) {
  const m = { ...MEDIDOR_PADRAO, ...((await lerMeta(db, "compras_medidor")) || {}) };
  const num = (v, max, o) => { if (typeof v !== "number" || !(v >= 0 && v <= max)) throw new Erro(400, "confira " + o); return r2(v); };
  if (dados.acao === "ajuste") {
    m.venda = dados.venda === null ? null : num(dados.venda, 5e6, "a venda da semana");
    m.reserva = num(dados.reserva, 5e6, "o estoque reserva");
  } else if (dados.acao === "pedido") {
    const forn = String(dados.forn || "").replace(/\s+/g, " ").trim().slice(0, 40), valor = num(dados.valor, 5e6, "o valor do pedido");
    if (!forn) throw new Erro(400, "escreva o fornecedor");
    if (!valor) throw new Erro(400, "o valor do pedido tem de ser maior que zero");
    const igual = m.pedidos.find((x) => x.forn.toLowerCase() === forn.toLowerCase());
    m.pedidos = [{ id: crypto.randomUUID().slice(0, 8), forn: igual ? igual.forn : forn, valor, em: agora(), por: nome }, ...m.pedidos].slice(0, 300);
  } else if (dados.acao === "tirar") {
    m.pedidos = m.pedidos.filter((x) => x.id !== dados.id);
  } else throw new Erro(400, "pedido inválido");
  await db.batch([sqlMeta(db, "compras_medidor", m), sqlRegistro(db, nome, null, "medidor de compras", { acao: dados.acao, forn: dados.forn, valor: dados.valor })]);
  return comprasTela(db);
}
async function comprasFazer(db, env, nome, dados) {
  const c = comprasEscolha(dados);
  const p = await lerMeta(db, "compras_pedido");
  if (comprasAndando(p)) return { jaRodando: true, ...(await comprasTela(db)) };
  await chamarRobo(env, "compras.yml", { avisar: "nao", carrinho: "sim", compra: String(c.tipo), de: c.propria ? c.de : "", ate: c.propria ? c.ate : "" });
  await db.batch([sqlMeta(db, "compras_pedido", { em: agora(), por: nome, etapa: "fila", tipo: c.tipo, de: c.de, ate: c.ate, rodada: 0, antes: (p && p.rodada) || 0 }), sqlMeta(db, "compras_codigo", null), sqlRegistro(db, nome, null, "fazer compras", { compra: c.tipo, de: c.de, ate: c.ate })]);
  return comprasTela(db);
}
async function comprasCodigo(db, nome, dados) {
  const codigo = String(dados.codigo || "").replace(/[\s-]/g, "");
  if (!/^[a-z0-9]{4,10}$/i.test(codigo)) throw new Erro(400, "confira o código: são de 4 a 10 letras ou números");
  const p = await lerMeta(db, "compras_pedido");
  if (!comprasAndando(p) || p.etapa !== "codigo") throw new Erro(409, "o robô não está esperando código agora");
  await db.batch([sqlMeta(db, "compras_codigo", { codigo, em: agora() }), sqlMeta(db, "compras_pedido", { ...p, codigoEm: agora() }), sqlRegistro(db, nome, null, "código do BEES enviado", null)]);
  return comprasTela(db);
}
// { ids, estado, qtd: {id: n} } → marca como copiado (enviado) ou devolve para a lista (aberto)
async function comprasLista(db, dados) {
  const l = await lerMeta(db, "compras_lista");
  if (!l) throw new Erro(404, "ainda não há lista de fornecedores");
  if (dados.compra !== l.compra) throw new Erro(409, "a lista mudou: há uma compra mais nova");
  if (!["aberto", "enviado"].includes(dados.estado) || !Array.isArray(dados.ids)) throw new Erro(400, "pedido inválido");
  const ids = new Set(dados.ids.map(String)), qtd = dados.qtd || {}, em = agora();
  for (const i of l.itens) {
    if (!ids.has(i.id)) continue;
    i.estado = dados.estado;
    i.em = em; // a mesma hora para toda a mensagem: a tela junta por ela
    const q = Math.round(Number(qtd[i.id]));
    if (q >= 1 && q <= 9999) i.qtd = q;
  }
  await db.batch([sqlMeta(db, "compras_lista", l)]);
  return l;
}
async function roboCompras(db, env, req, dados) {
  exigirRobo(env, req);
  const etapa = String(dados.etapa || ""), rodada = Number(dados.rodada) || 0;
  if (!COMPRAS_ETAPAS.includes(etapa) || !rodada) throw new Erro(400, "etapa inválida");
  const ant = await lerMeta(db, "compras_pedido");
  if (ant && rodada < (ant.rodada || ant.antes || 0)) return { ok: true, velho: true };
  // rodada pedida pelo chat não passou pelo botão: abre o registro aqui
  const meu = ant && (ant.rodada === rodada || (!ant.rodada && rodada !== ant.antes));
  if (!meu && ant && ant.antes === rodada) return { ok: true, velho: true };
  const p = { ...(meu ? ant : { em: agora(), por: "Robô" }), rodada, etapa, visto: agora() };
  const n = (v) => Math.max(0, Math.min(9999, Math.round(Number(v)) || 0));
  p.n = n(dados.n);
  p.de = n(dados.de);
  const cmds = [];
  if (etapa === "codigo") { delete p.codigoEm; cmds.push(sqlMeta(db, "compras_codigo", null)); }
  if (etapa === "erro") Object.assign(p, { fim: agora(), erro: String(dados.erro || "o robô parou").slice(0, 200), planilha: !!dados.planilha });
  if (etapa === "pronto") {
    const r = dados.resultado || {}, t = (v, k) => String(v == null ? "" : v).slice(0, k), unid = (x) => (x.unid === "un" ? "un" : "cx");
    const itens = (Array.isArray(r.itens) ? r.itens : []).slice(0, 1000).map((x) => ({ nome: t(x.nome, 80), un: n(x.un), cx: n(x.cx), pediu: n(x.pediu), ficou: n(x.ficou), unid: unid(x), bees: t(x.bees, 160), situacao: t(x.situacao, 12), negativo: !!x.negativo }));
    if (!itens.length) throw new Erro(400, "o resultado das compras veio vazio");
    p.fim = agora();
    const compra = t(r.compra, 20);
    cmds.push(sqlMeta(db, "compras_resultado", { em: p.fim, compra, tipo: n(r.tipo), de: t(r.de, 10), ate: t(r.ate, 10), conferido: !!r.conferido, outros: n(r.outros), itens, auditoria: (Array.isArray(r.auditoria) ? r.auditoria : []).slice(0, 30).map((l) => [t(l[0], 80), t(l[1], 20), t(l[2], 3000)]) }));
    // mesma compra feita de novo: o que já foi mandado ao fornecedor continua fora da lista
    const velha = await lerMeta(db, "compras_lista");
    const ja = velha && compra && velha.compra === compra ? velha.itens.filter((i) => i.estado === "enviado") : [], ids = new Set(ja.map((i) => i.id));
    const novos = (Array.isArray(r.lista) ? r.lista : []).slice(0, 500).map((x) => ({ id: t(x.id, 80), nome: t(x.nome, 80), qtd: Math.max(1, n(x.qtd)), unid: unid(x), grupo: t(x.grupo, 40), motivo: t(x.motivo, 60), negativo: !!x.negativo, estado: "aberto" })).filter((x) => x.id && !ids.has(x.id));
    cmds.push(sqlMeta(db, "compras_lista", { compra, em: p.fim, itens: [...ja, ...novos] }));
  }
  await db.batch([sqlMeta(db, "compras_pedido", p), ...cmds]);
  return { ok: true };
}
// o robô busca o código que o administrador digitou; sai do banco na mesma hora
// Compra 1 automática, toda segunda de manhã. Mais de um relógio chama o robô (o do GitHub às vezes atrasa horas), e quem decide é o site:
// só segunda, das 5h às 10h, e só se ninguém fez compras hoje. Assim nunca enche de novo um carrinho que já foi montado ou finalizado.
async function roboComprasAuto(db, env, req, dados) {
  exigirRobo(env, req);
  const rodada = Number(dados.rodada) || 0, h = agora(), dia = h.slice(0, 10), hora = Number(h.slice(11, 13));
  if (!rodada) throw new Erro(400, "falta a rodada");
  const p = await lerMeta(db, "compras_pedido");
  if (p && p.rodada === rodada) return { pode: !p.fim };
  if (semanaDe(dia) !== dia || hora < 5 || hora >= 10) return { pode: false, motivo: "fora do horário" };
  // se a de hoje parou antes da planilha, o carrinho não foi mexido e pode tentar de novo
  if (p && (comprasAndando(p) || (p.em.slice(0, 10) === dia && !(p.fim && p.erro && !p.planilha)))) return { pode: false, motivo: "já houve compra hoje" };
  const rot = comprasRotina(dia)[1];
  await db.batch([sqlMeta(db, "compras_pedido", { em: h, por: "Automática de segunda", etapa: "fila", tipo: 1, de: rot.de, ate: rot.ate, rodada, antes: (p && p.rodada) || 0 }), sqlMeta(db, "compras_codigo", null), sqlRegistro(db, "Robô", null, "fazer compras (automática)", { compra: 1, de: rot.de, ate: rot.ate })]);
  // o que o medidor precisa: o estoque desta manhã e a venda da semana no Zé. Se falhar, a compra segue
  await chamarRobo(env, "estoque.yml", { avisar: "nao" }).catch(() => {});
  await pedirFaturamento(db, env);
  return { pode: true };
}
async function roboComprasCodigo(db, env, req) {
  exigirRobo(env, req);
  const c = await lerMeta(db, "compras_codigo");
  if (!c) return { codigo: "" };
  await db.batch([sqlMeta(db, "compras_codigo", null)]);
  return { codigo: Date.now() - msDe(c.em) < 10 * 60000 ? c.codigo : "" };
}

// ------------------------------------------------------------ estoque para o app Inventário (v2026.12.25b)
// O app da contagem (inventario-sertao) pega aqui a quantidade por produto, sem ninguém colar relatório. Só quantidade, nunca R$.
// Quem pede prova que é da loja com o mesmo código digitado no app: o site confere esse código com o próprio app, sem segredo novo.
// desde = hora (ms) em que a contagem começou: se a última leitura do Linx é mais velha que isso, chama o robô para ler de novo.
const APP_INVENTARIO = "https://inventario-sertao.nobrelar.workers.dev";
const INV_REPETE_MIN = 60; // pedido sem resposta não é repetido sozinho antes disso (o botão do app pode forçar)
async function inventarioEstoque(db, env, req, dados) {
  const codigo = String(req.headers.get("x-codigo") || "").trim();
  if (!codigo || codigo.length > 60) throw new Erro(401, "código da loja inválido");
  const c = await fetch(APP_INVENTARIO + "/api/confere", { method: "POST", headers: { "x-codigo": codigo } }).catch(() => null);
  if (!c || (c.status !== 200 && c.status !== 401)) throw new Erro(502, "não consegui conferir o código com o app Inventário");
  if (c.status !== 200) throw new Erro(401, "código da loja inválido");
  const e = (await lerMeta(db, "estoque_linx")) || {};
  const ts = e.quando ? msDe(e.quando) || 0 : 0;
  const desde = Math.min(Number(dados.desde) || 0, Date.now());
  let pedido = ts < desde ? await lerMeta(db, "estoque_pedido") : null;
  let min = pedido ? (Date.now() - msDe(pedido.em)) / 60000 : Infinity;
  let erro = null;
  if (ts < desde && min >= (dados.forcar ? LIMITE_MIN : INV_REPETE_MIN)) {
    try { pedido = await dispararEstoque(db, env, "App Inventário"); min = 0; } catch (x) { pedido = null; erro = x.texto || "não consegui chamar o robô do estoque"; }
  }
  return { ts, quando: e.quando || null, itens: (e.itens || []).map((x) => [x[0], x[2]]), andando: !!pedido && min < LIMITE_MIN, falhou: !!erro || (!!pedido && min >= LIMITE_MIN), erro };
}
async function estoqueValor(db, env, sessao, metodo, caminho) {
  exigirAdmin(sessao);
  const pedido = await lerMeta(db, "estoque_pedido");
  const andando = !!pedido && (Date.now() - msDe(pedido.em)) / 60000 < LIMITE_MIN;
  if (metodo === "GET" && caminho === "/api/estoque-valor") return { estoque: await lerMeta(db, "estoque_valor"), pedido: andando ? pedido : null, semResposta: !!pedido && !andando };
  if (metodo === "POST" && caminho === "/api/estoque-valor/atualizar") {
    if (andando) return { ok: true, jaRodando: true, pedido };
    return { ok: true, pedido: await dispararEstoque(db, env, sessao.nome) };
  }
  throw new Erro(404, "não encontrado");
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
  // v2026.12.29zm: nota bipada (leitor do caixa ou câmera) vem só com a chave, sem foto
  const bipada = !dados.dados && !!dados.chave;
  const img = bipada ? null : String(dados.dados || "");
  if (!bipada && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length < 2000 || img.length > 1600000))
    throw new Erro(400, "foto inválida: tire a foto de novo");
  let chave = String(dados.chave || "").replace(/\D/g, "");
  if (chave && !chaveValida(chave)) throw new Erro(400, "a chave de acesso digitada não confere (são 44 números): confira ou deixe em branco");
  if (bipada && chave.slice(20, 22) !== "55") throw new Erro(400, "esse código não é de nota fiscal de fornecedor: lance à mão no Linx");
  if (chave) {
    const ja = await db.prepare("SELECT id, status FROM notas_fotos WHERE chave=? AND status NOT IN ('erro','ilegivel','descartada') LIMIT 1").bind(chave).first();
    if (ja) throw new Erro(400, ja.status === "lancada" ? "essa nota já foi lançada pelo robô" : "essa nota já foi enviada e está com o robô");
  }
  const em = agora();
  await db.batch([
    db.prepare("INSERT INTO notas_fotos (criado_em, por, dados, chave, status, detalhe, atualizado_em) VALUES (?,?,?,?,?,?,?)").bind(em, sessao.nome, img, chave || null, "nova", null, em),
    sqlRegistro(db, sessao.nome, null, bipada ? "bipou nota fiscal" : "foto de nota fiscal", chave ? { chave } : null),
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
    aviso = (bipada ? "A nota" : "A foto") + " ficou guardada, mas não consegui acionar o robô agora (" + (e.message || e) + "). Ele pega a nota no próximo horário automático.";
  }
  return { ok: true, id: novo ? novo.id : null, disparo, aviso };
}
// v2026.12.14g · "O que falta hoje": só o resumo (sem a planilha dos produtos, que é grande).
// Lê pelo índice de notas_fotos(status) e 2 linhas da meta.
async function faltaHoje(db) {
  const limite = new Date(Date.now() - 15 * 86400000).toISOString();
  const [r, pa, grupo, desl, mudar] = await Promise.all([
    db
      .prepare("SELECT id, criado_em AS criadoEm, por, status FROM notas_fotos WHERE status IN ('nova','lida','esperando','ilegivel','erro','manual') AND criado_em >= ? ORDER BY id DESC LIMIT 30")
      .bind(limite)
      .all(),
    produtosAgora(db),
    lerMeta(db, "notas_grupo"),
    lerMeta(db, "desligados_resumo"),
    mudarFalhas(db),
  ]);
  return { notas: r.results || [], grupo, produtos: pa.info, desligados: desl, mudar, agora: agora() };
}
async function notasFotosLista(db) {
  const r = await db
    .prepare("SELECT id, criado_em AS criadoEm, por, chave, status, detalhe, atualizado_em AS atualizadoEm FROM notas_fotos WHERE status<>'descartada' ORDER BY (status IN ('nova','lida','esperando','ilegivel','erro','manual')) DESC, id DESC LIMIT 30")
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
  const avisos = [];
  const alertas = [];
  let jaPode = false; // tem produto que não precisa gelar (ou nota que já passou das 8 h): chama o robô agora
  const artigos = new Map((((await lerMeta(db, "estoque_linx")) || {}).itens || []).map((x) => [String(x[0]).replace(/^0+/, ""), x[4]]));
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
    const frias = [];
    itens.forEach((it, i) => {
      const nome = String(it.nome || "").slice(0, 160).trim();
      if (!nome) return;
      const ean = String(it.ean || "").replace(/\D/g, "").replace(/^0+/, "").slice(0, 14);
      const vkey = ean.length >= 8 ? "ean:" + ean : "nome:" + nome.toLowerCase().replace(/\s+/g, " ");
      // v2026.12.29zm: destilado, chocolate, salgadinho… não espera gelar: a hora de ligar é a da chegada
      it.gelada = gelarEhGelada(nome, artigos.get(ean));
      if (it.gelada) frias.push(nome);
      const hora = it.gelada ? liga : chegou;
      if (msDe(hora) <= Date.now()) jaPode = true;
      cmds.push(
        db
          .prepare("INSERT OR IGNORE INTO gelar (chave, nitem, fornecedor, nome, ean, qtd, vkey, chegou_em, liga_em, status, atualizado_em) VALUES (?,?,?,?,?,?,?,?,?, 'gelando', ?)")
          .bind(ch, Number(it.n) || i + 1, String(n.fornecedor || "").slice(0, 80) || null, nome, ean || null, String(it.qtd ?? "").slice(0, 20), vkey, chegou, hora, agora()),
      );
    });
    resumo.push({ chave: ch, itens: itens.length, ligaEm: liga });
    avisos.push({ chave: ch, fornecedor: String(n.fornecedor || "").slice(0, 80), chegou, liga, itens });
    if (frias.length) alertas.push({ em: agora(), chave: ch, nf: Number(ch.slice(25, 34)), fornecedor: String(n.fornecedor || "").slice(0, 80), liga, n: frias.length, cerveja: frias.some((x) => GELAR_CERVEJA.test(x)) });
  }
  if (alertas.length) {
    const antes = ((await lerMeta(db, "gelar_alerta")) || []).filter((x) => Date.now() - msDe(x.em) < 2 * 3600000);
    cmds.push(sqlMeta(db, "gelar_alerta", [...antes, ...alertas].slice(-30)));
  }
  if (cmds.length) await db.batch(cmds);
  // se não der para chamar, a rodada de 30 em 30 min faz
  if (jaPode) await chamarRobo(env, "produtos.yml", { modo: "gelar" }).catch(() => {});
  let caixa = null;
  if (avisos.length) caixa = await gelarAvisarCaixa(db, env, avisos);
  return { ok: true, notas: resumo, caixa };
}
// v2026.12.17h: quando a nota é lançada (o robô de notas manda os itens), avisa no grupo CAIXA quais bebidas GELADAS
// têm que ser ativadas no Zé e no iFood daqui a 8 h. Bebida quente (destilado) e o que não é bebida ficam fora.
const GELAR_DOCE = /\b(carv[aã]o|cigarr\w*|charuto|palheiro|tabaco|essencia|isqueiro\w*|isq|seda|copos?|canudos?|guardanapo\w*|choc|chocolates?|lacta|bis|kit ?kat|bombom|bombons|balas?|halls|mentos|chicletes?|trident|amendoi[mn]|pacoca|batata|salgadinho\w*|doritos|ruffles|pringles|cheetos|cebolitos|fandangos|torcida|lays|elma|oreo|pipoca|biscoitos?|bolachas?|sacolas?|tampas?|caixa de papel|preservativos?|sal grosso|vasilhames?|engradados?|garrafeiras?|pallets?)\b/i;
const GELAR_QUENTE = /\b(whisk[e]?y|uisque|bourbon|vodka|vodca|vdk|cachaca|cach|pinga|caninha|pitu|aguardente|gin|rum|conhaque|cognac|licor|tequila|aperitivo|steinhaeger|campari|aperol|martini|verm[ou]+te?h?|velho barreiro|ypioca|sao joao da barra|jagermeister|absolut|smirnoff|johnnie|jack daniel\w*|jim beam|ballantine\w*|chivas|red label|black label|white horse|old parr|buchanan\w*|passport|tanqueray|gordons?|bacardi|montilla|dreher)\b|^51\b/i;
const GELAR_ARTIGO_FORA = /destilad|brancas|licor|entrada|snack|doce|chocolate|charuto|fumador/i; // categoria do cadastro do Linx
const GELAR_CERVEJA = /\b(cerv\w*|heineken|brahma|budweiser|skol(?! beats)|antarctica (?:pilsen|sub ?zero|original)|stella|corona|spaten|amstel|itaipava|bohemia|eisenbahn|original (?:gfa|ln|lt|600|300)|becks|michelob|petra|devassa|colorado)\b/i;
// vinho, espumante, gelo, refrigerante e água contam como gelados; na dúvida, gelado (espera as 8 h)
function gelarEhGelada(nome, artigo) {
  const t = String(nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (GELAR_DOCE.test(t)) return false;
  if (/\bice\b|beats|sub ?zero/i.test(t)) return true; // vodka ice / Beats: vai gelado
  if (GELAR_QUENTE.test(t)) return false;
  return !GELAR_ARTIGO_FORA.test(String(artigo || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
}
// alerta grande no computador: 4 vezes, de 10 em 10 min, depois que a nota entra no Linx. As notas da mesma hora viram um só
const GELAR_ALERTA_MIN = 40;
function gelarAlertaVivo(l) {
  const v = (Array.isArray(l) ? l : []).filter((x) => Date.now() - msDe(x.em) < GELAR_ALERTA_MIN * 60000);
  if (!v.length) return null;
  const em = v.map((x) => x.em).sort().pop();
  const liga = v.map((x) => x.liga).sort()[0];
  return { em, passou: Math.max(0, Math.round((Date.now() - msDe(em)) / 1000)), quando: msDe(liga) > Date.now() ? gelarHoraTxt(liga) : "", cerveja: v.some((x) => x.cerveja), n: v.reduce((a, x) => a + x.n, 0), notas: v.map((x) => ({ nf: x.nf, fornecedor: x.fornecedor })) };
}
function gelarHoraTxt(liga) {
  const hoje = agora().slice(0, 10);
  const dia = liga.slice(0, 10);
  const amanha = somaHoras(hoje + "T12:00:00", 24).slice(0, 10);
  const hh = liga.slice(11, 16);
  if (dia === hoje) return `hoje às ${hh}`;
  if (dia === amanha) return `amanhã (${cxDiaTxt("t-" + dia).toLowerCase()}) às ${hh}`;
  if (dia === somaHoras(hoje + "T12:00:00", -24).slice(0, 10)) return `ontem às ${hh}`;
  return `${cxDiaTxt("t-" + dia)} às ${hh}`;
}
function gelarTextoCaixa(a) {
  const nf = String(Number(a.chave.slice(25, 34)) || "");
  const geladas = a.itens.filter((it) => String(it.nome || "").trim() && it.gelada);
  if (!geladas.length) return null;
  const l = [`🧊 *Mercadoria chegou: colocar para GELAR*`];
  l.push(`Nota ${nf ? "nº " + nf + " " : ""}${a.fornecedor ? "· " + a.fornecedor : ""}`.trim());
  l.push(`Chegou ${gelarHoraTxt(a.chegou)}.`);
  l.push("");
  if (msDe(a.liga) <= Date.now()) l.push(`⏰ *Já passou de 8 h da chegada: vão ser ativadas AGORA* no Zé e no iFood:`);
  else l.push(`⏰ *${gelarHoraTxt(a.liga).replace(/^./, (c) => c.toUpperCase())}* vão ser ativadas no Zé e no iFood:`);
  for (const it of geladas.slice(0, 60)) {
    const q = String(it.qtd ?? "").trim();
    l.push(`• ${String(it.nome).trim()}${q ? " (" + q.replace(/\.0+$/, "") + ")" : ""}`);
  }
  if (geladas.length > 60) l.push(`… e mais ${geladas.length - 60} itens (ver no site, Bebidas gelando)`);
  l.push("");
  l.push("O robô ativa sozinho nessa hora. Abasteça pelo menos uma quantidade pequena de cada.");
  return l.join("\n");
}
async function gelarAvisarCaixa(db, env, avisos) {
  const res = [];
  try {
    if (!cxWhatsLigado(env)) return { enviado: false, motivo: "WhatsApp não configurado" };
    const cfg = await cxAcharGrupo(db, env, (await lerMeta(db, "caixa_whats")) || {});
    if (!cfg.grupo || !cfg.grupo.id) return { enviado: false, motivo: "grupo CAIXA não achado" };
    for (const a of avisos) {
      const texto = gelarTextoCaixa(a);
      if (!texto) {
        res.push({ chave: a.chave, enviado: false, motivo: "nota sem bebida gelada" });
        continue;
      }
      const r = await fetch(cxGreenUrl(env, "sendMessage"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: cfg.grupo.id, message: texto }) });
      res.push({ chave: a.chave, enviado: r.ok });
      if (r.ok) await db.batch([sqlRegistro(db, "site", null, "avisou no grupo CAIXA as bebidas para gelar", { chave: a.chave })]);
    }
  } catch (e) {
    res.push({ erro: String((e && e.message) || e).slice(0, 200) });
  }
  return res;
}
// v2026.12.31zb: o que alguém mandou desativar no site (vale o último pedido, mesmo ainda na fila), com a hora do pedido. Se foi DEPOIS
// de a nota chegar, a pessoa já sabia da nota: a bebida gelada não religa sozinha.
async function desligadosPedidos(db) {
  const r = await db
    .prepare("SELECT l.app, json_extract(a.value,'$.id') AS id, l.por, l.acao, l.criado_em AS em FROM ligar l, json_each(l.alvos) a WHERE l.status IN ('feito','pedido','ligando') AND l.criado_em >= ? ORDER BY l.id DESC")
    .bind(fmtBrasilia(Date.now() - 7 * 86400000))
    .all();
  const vi = new Set();
  return (r.results || []).filter((x) => x.id && !vi.has(x.app + x.id) && vi.add(x.app + x.id) && x.acao === "desligar").map((x) => ({ app: x.app, id: String(x.id), por: x.por, em: x.em }));
}
// robô dos produtos: pega o que está gelando (para achar o par e, na hora, ligar)
async function roboGelarLer(db, env, req) {
  exigirRobo(env, req);
  const limite = new Date(Date.now() - 4 * 86400000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
  const r = await db.prepare("SELECT * FROM gelar WHERE status IN ('gelando','sem_par') AND chave NOT LIKE 'mao:%' AND chegou_em >= ? ORDER BY liga_em LIMIT 400").bind(limite).all();
  const v = await db.prepare("SELECT * FROM gelar_vinculos").all();
  const vinculos = {};
  for (const x of v.results || []) vinculos[x.vkey] = { ze: jsonOu(x.ze, []), ifood: jsonOu(x.ifood, []) };
  return { agora: agora(), modo: await gelarModo(db), desligados: await desligadosPedidos(db), itens: (r.results || []).map(linhaGelar), vinculos, nomes: (await lerMeta(db, "produtos_nomes")) || {} };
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
  await exigirRoboIfood(db, env, req);
  // v2026.12.29zf: antes de clicar (e enquanto procura), a extensão 3.2 confere se ninguém apertou Parar
  const confere = Number(new URL(req.url).searchParams.get("confere")) || 0;
  if (confere) return { pode: confere < LIGAR_BASE || !!(await db.prepare("SELECT 1 AS s FROM ligar WHERE id=? AND app='ifood' AND status IN ('pedido','ligando')").bind(confere - LIGAR_BASE).first()) };
  const r = await db.prepare("SELECT id, nome, ifood, chegou_em FROM gelar WHERE ifood_res='ligar' AND status<>'nao_ligar' AND liga_em >= ? ORDER BY liga_em LIMIT 30").bind(fmtBrasilia(Date.now() - 86400000)).all(); // mais de 1 dia parado: não liga mais sozinho
  // o iFood pode ter ficado horas esperando o computador da loja: olha de novo se ninguém desativou depois da nota
  if ((r.results || []).length) {
    const off = new Map((await desligadosPedidos(db)).filter((x) => x.app === "ifood").map((x) => [x.id, x]));
    const nao = [];
    r.results = r.results.filter((x) => {
      const l = jsonOu(x.ifood, null) || [], fica = l.filter((a) => !(off.has(String(a.id)) && off.get(String(a.id)).em > x.chegou_em));
      if (fica.length === l.length) return true;
      if (fica.length) { x.ifood = JSON.stringify(fica); return true; }
      const q = off.get(String(l[0].id));
      nao.push(db.prepare("UPDATE gelar SET ifood_res=?, atualizado_em=? WHERE id=? AND ifood_res='ligar'").bind(`não ativei: desativado no site por ${q.por || "alguém"} às ${String(q.em).slice(11, 16)}`, agora(), x.id));
      return false;
    });
    if (nao.length) await db.batch(nao);
  }
  const visto = { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) };
  const desliga = extDesliga(visto.versao);
  // v2026.12.30t: a extensão 3.8 diz se o iFood está fora da conta (deslogado=1). Com isso o site mostra o aviso de conectar e não deixa a fila vencer.
  const dl = new URL(req.url).searchParams.get("deslogado");
  const metaDl = dl === null ? [] : [sqlMeta(db, "ifood_deslogado", { em: agora(), fora: dl === "1" })];
  await db.batch([sqlMeta(db, "gelar_ifood_visto", visto), ...(desliga ? [sqlMeta(db, "ifood_ext_desliga", visto)] : []), ...metaDl]);
  await ligarVencer(db);
  // extensão antiga só sabe LIGAR: pedido de desativar nunca vai para ela
  const lg = await db.prepare(`SELECT id, nome, alvos, acao FROM ligar WHERE app='ifood' AND status IN ('pedido','ligando')${desliga ? "" : " AND acao='ligar'"} ORDER BY id LIMIT 10`).all();
  if ((lg.results || []).length) await db.batch(lg.results.map((x) => db.prepare("UPDATE ligar SET status='ligando', atualizado_em=? WHERE id=?").bind(agora(), x.id)));
  // v2026.12.30n: vai junto o código de barras, que a extensão 3.6 usa para achar o produto de uma vez
  const tem = (lg.results || []).length || (r.results || []).length;
  const ean = new Map(tem ? [...ifoodBase(), ...((await ifoodPortfolio(db)).itens || [])].filter((x) => /^\d{8,14}$/.test(x[2] || "")).map((x) => [String(x[0]), x[2]]) : []);
  const alvos = (t) => jsonOu(t, []).map((a) => (ean.has(String(a.id)) ? { ...a, ean: ean.get(String(a.id)) } : a));
  return {
    ok: true,
    pedidos: [
      ...(lg.results || []).map((x) => ({ id: LIGAR_BASE + x.id, nome: x.nome, acao: x.acao, alvos: alvos(x.alvos) })),
      ...(r.results || []).map((x) => ({ id: x.id, nome: x.nome, alvos: alvos(x.ifood) })),
    ],
  };
}
// v2027.01.01m: a extensão 4.4 não lê mais o catálogo inteiro todo dia. O que ela acabou de ligar ou desligar entra direto na lista guardada,
// para as telas e a comparação Zé × iFood continuarem certas sem ler o iFood de novo.
async function ifoodMarcar(db, mudou) {
  if (!mudou.size) return;
  for (const modo of ["todos", "ativos"]) {
    const info = await lerMeta(db, `ifood_${modo}`);
    if (!info) continue;
    const cmds = [], falta = new Map(modo === "ativos" ? [...mudou].filter(([, x]) => x.on) : []);
    for (let i = 0; i < info.pedacos; i++) {
      const l = (await lerMeta(db, `ifood_${modo}_${i}`)) || [];
      let mexeu = false;
      let novo = l.map((x) => {
        const m = mudou.get(String(x[0]));
        if (!m) return x;
        falta.delete(String(x[0]));
        if (modo === "todos") m.linha = x; // nome, código de barras e preço, para entrar também nos "Em venda"
        if (x[3] === (m.on ? 1 : 0)) return x;
        mexeu = true;
        return [x[0], x[1], x[2], m.on ? 1 : 0, x[4]];
      });
      if (modo === "ativos") novo = novo.filter((x) => x[3] !== 0);
      if (i === info.pedacos - 1 && falta.size) {
        mexeu = true;
        for (const [id, m] of falta) novo.push([id, m.linha ? m.linha[1] : m.nome, m.linha ? m.linha[2] : "", 1, m.linha ? m.linha[4] : ""]);
      }
      if (mexeu) cmds.push(sqlMeta(db, `ifood_${modo}_${i}`, novo));
    }
    if (cmds.length) await db.batch(cmds);
  }
}
async function roboGelarIfoodResultado(db, env, req, dados) {
  await exigirRoboIfood(db, env, req);
  const cmds = [], mudou = new Map();
  const marca = (alvos, on) => { for (const a of jsonOu(alvos, null) || []) if (a && a.id) mudou.set(String(a.id), { on, nome: String(a.nome || "") }); };
  const lista = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 30);
  if (lista.some((x) => /saiu da conta/.test(String((x && x.detalhe) || "")))) cmds.push(sqlMeta(db, "ifood_deslogado", { em: agora(), fora: true }));
  const des = new Set();
  if (lista.some((x) => Number(x && x.id) > LIGAR_BASE)) for (const x of (await db.prepare("SELECT id FROM ligar WHERE app='ifood' AND acao='desligar' AND status IN ('pedido','ligando')").all()).results || []) des.add(LIGAR_BASE + x.id);
  for (const x of lista) {
    const id = Number(x.id) || 0;
    if (!id) continue;
    const p = des.has(id) ? "desligado" : "ligado";
    // v2026.12.30t: "saiu da conta" não é falha do pedido — fica guardado e tenta de novo quando o iFood voltar
    const saiuDaConta = !x.ok && /saiu da conta/.test(String(x.detalhe || ""));
    const res = x.ok ? (x.jaEstava ? "já estava " + p : p + " " + agora().slice(11, 16)) : "erro: " + String(x.detalhe || `não consegui ${p === "ligado" ? "ligar" : "desligar"}`).slice(0, 250);
    if (id > LIGAR_BASE) {
      if (saiuDaConta) { cmds.push(db.prepare("UPDATE ligar SET status='pedido', res=NULL, atualizado_em=? WHERE id=? AND app='ifood' AND status IN ('pedido','ligando')").bind(agora(), id - LIGAR_BASE)); continue; }
      await ligarAchou(db, id - LIGAR_BASE, "ifood", x.achou);
      cmds.push(sqlLigarFim(db, id - LIGAR_BASE, "ifood", !!x.ok, res));
      if (x.ok) {
        cmds.push(...sqlLigarDepois(db, id - LIGAR_BASE, "ifood"));
        marca((await db.prepare("SELECT alvos FROM ligar WHERE id=? AND app='ifood'").bind(id - LIGAR_BASE).first() || {}).alvos, p === "ligado");
      }
      continue;
    }
    if (saiuDaConta) continue; // deixa a bebida gelando como 'ligar' para tentar de novo
    cmds.push(db.prepare("UPDATE gelar SET ifood_res=?, atualizado_em=? WHERE id=? AND ifood_res='ligar'").bind(res, agora(), id));
    if (x.ok) marca((await db.prepare("SELECT ifood FROM gelar WHERE id=?").bind(id).first() || {}).ifood, true);
  }
  if (mudou.size) cmds.push(db.prepare("DELETE FROM meta WHERE chave='ifood_erro'")); // mexeu no iFood: ele está aberto e na conta
  if (cmds.length) await db.batch(cmds);
  await ifoodMarcar(db, mudou).catch(() => {}); // a resposta do pedido já está gravada; a lista se acerta na próxima leitura
  return { ok: true };
}
// ------------------------------------------------------------ ligar um produto pelo site (v2026.12.29m), só administrador
// Cada pedido é de UM app. iFood: a extensão do computador da loja pega junto com as bebidas gelando (de 5 em 5 min).
// Zé: o robô dos produtos (ligar.yml) entra no Seu Zé e liga. Pedido velho perde a validade:
// se o computador da loja só abrir amanhã, ele não liga nada sozinho.
// v2026.12.29u: a mesma fila também DESLIGA (acao='desligar'), só quando alguém pede na tela "Ativar/desativar produtos".
const LIGAR_BASE = 900000000; // separa os números daqui dos números das bebidas gelando na resposta da extensão
const LIGAR_MIN = { ze: 20, ifood: 40 };
const sqlLigarTabelas = (db) => [
  db.prepare("CREATE TABLE IF NOT EXISTS ligar (id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT, por TEXT, nome TEXT, app TEXT, alvos TEXT, status TEXT, res TEXT, atualizado_em TEXT)"),
  db.prepare("CREATE INDEX IF NOT EXISTS ligar_status ON ligar(status, app)"),
];
// a extensão do iFood só sabe desligar a partir da 3.1
const extDesliga = (v, min = 1) => {
  const [a, b] = String(v || "").split(".").map(Number);
  return a > 3 || (a === 3 && b >= min);
};
// deu certo: ligado entra nos "já ativados"; desligado sai deles
const sqlLigarDepois = (db, id, app) => [
  sqlAtivadoLigar(db, id, app),
  db.prepare("DELETE FROM ativado WHERE app=?2 AND id IN (SELECT json_extract(a.value,'$.id') FROM ligar l, json_each(l.alvos) a WHERE l.id=?1 AND l.app=?2 AND l.status='feito' AND l.acao='desligar')").bind(id, app),
];
// A primeira leitura do app depois da mudança diz se ela pegou mesmo: conferido = 'ok' ou 'nao'. Se um dia depois
// alguém mudar no próprio app, não é erro: o que já foi confirmado não é olhado de novo.
// v2026.12.31e: folga = quanto antes do fim a leitura pode ter olhado o produto (o catálogo inteiro do iFood demora bem mais)
async function ligarConferir(db, app, quando, ligados, desligados, folga = ATIVADO_FOLGA) {
  const t = Date.parse(quando);
  if (!t) return;
  const r = await db
    .prepare("SELECT id, acao, alvos FROM ligar WHERE app=? AND status='feito' AND (conferido IS NULL OR conferido='nao') AND atualizado_em BETWEEN ? AND ?")
    .bind(app, fmtBrasilia(t - 86400000), fmtBrasilia(t - folga))
    .all();
  const cmds = [];
  for (const x of r.results || []) {
    const sit = jsonOu(x.alvos, []).map((y) => (ligados.has(String(y.id)) ? "ligar" : !desligados || desligados.has(String(y.id)) ? "desligar" : ""));
    if (!sit.length || sit.includes("")) continue;
    cmds.push(db.prepare("UPDATE ligar SET conferido=? WHERE id=?").bind(sit.every((y) => y === x.acao) ? "ok" : "nao", x.id));
  }
  if (cmds.length) await db.batch(cmds);
}
// o que está desativado por pedido no site (última palavra dos últimos 7 dias): [{app, id, por, em}]
async function desligadosPeloSite(db) {
  const r = await db
    .prepare("SELECT l.app, json_extract(a.value,'$.id') AS id, json_extract(a.value,'$.cod') AS cod, l.nome, l.por, l.acao, l.atualizado_em AS em FROM ligar l, json_each(l.alvos) a WHERE l.status='feito' AND l.atualizado_em >= ? ORDER BY l.id DESC")
    .bind(fmtBrasilia(Date.now() - 7 * 86400000))
    .all();
  const vi = new Set();
  return (r.results || []).filter((x) => !vi.has(x.app + x.id) && vi.add(x.app + x.id) && x.acao === "desligar").map((x) => ({ app: x.app, id: x.id, por: x.por, em: msDe(x.em), nome: x.nome, ...(x.cod ? { cod: x.cod } : {}) }));
}
// v2026.12.31zb: desativado pelo site, mas a leitura de depois mostra ATIVO: alguém ativou direto no app. Cada leitura refaz a lista do
// app dela. Não entra o que o site mesmo religou (bebida que gelou) nem o que alguém marcou "Já ativei" depois.
async function religadosGravar(db, app, quando, ligados, folga = ATIVADO_FOLGA) {
  const t = Date.parse(quando);
  if (!t) return;
  let l = (await desligadosPeloSite(db)).filter((x) => x.app === app && ligados.has(String(x.id)) && t >= x.em + folga);
  if (l.length) {
    const [g, at] = await Promise.all([db.prepare(`SELECT ${app} AS alvos, ${app}_res AS res, atualizado_em AS em FROM gelar WHERE ${app}_res LIKE '%ligado %' AND atualizado_em >= ?`).bind(fmtBrasilia(Date.now() - 7 * 86400000)).all(), ativadoLista(db)]);
    const robo = (g.results || []).filter((x) => /(^|: )ligado /.test(x.res)).map((x) => ({ em: msDe(x.em), ids: new Set((jsonOu(x.alvos, null) || []).map((y) => String(y.id))) }));
    l = l.filter((x) => !robo.some((y) => y.em >= x.em && y.ids.has(String(x.id))) && !at.some((y) => y.app === app && String(y.id) === String(x.id) && y.em > x.em));
  }
  const novo = l.map((x) => ({ ...x, leitura: t }));
  if (novo.length || ((await lerMeta(db, "religados_" + app)) || []).length) await sqlMeta(db, "religados_" + app, novo).run();
}
// o que ainda vale daquela lista: sai quando alguém desativa de novo, ativa pelo site ou diz que está certo
async function religadosAgora(db, pedidos) {
  const l = (await Promise.all(["ze", "ifood"].map((k) => lerMeta(db, "religados_" + k)))).flatMap((x) => x || []);
  if (!l.length) return [];
  const vale = new Set((await desligadosPeloSite(db)).map((x) => x.app + x.id + "|" + x.em));
  // já tem pedido novo deste produto
  const outro = (x) => pedidos.some((p) => p.app === x.app && p.status !== "resolvido" && msDe(p.criadoEm) > x.em && p.alvos.some((y) => String(y.id) === String(x.id)));
  return l.filter((x) => vale.has(x.app + x.id + "|" + x.em) && !outro(x));
}
const ligarLimite = (app) => fmtBrasilia(Date.now() - LIGAR_MIN[app] * 60000);
const sqlLigarFim = (db, id, app, ok, res) => db.prepare("UPDATE ligar SET status=?, res=?, atualizado_em=? WHERE id=? AND app=? AND (status IN ('pedido','ligando') OR (?='feito' AND status='erro' AND (res LIKE '%' || ? || '%' OR res LIKE '%não respondeu%')))").bind(ok ? "feito" : "erro", String(res || "").slice(0, 300), agora(), id, app, ok ? "feito" : "erro", LIGAR_DEMOROU);
const LIGAR_DEMOROU = "não encontrei o produto no iFood a tempo"; // se a resposta boa chegar depois, ela vale (também depois de "não respondeu")
// a pessoa colou o nome que está no app: quem fez o pedido achou o código dele, e o site aprende para as próximas vezes
async function ligarAchou(db, id, app, achou) {
  const a = Array.isArray(achou) && achou[0];
  if (!a || !a.id) return;
  const l = await db.prepare("SELECT alvos FROM ligar WHERE id=? AND app=?").bind(id, app).first();
  const y = l && jsonOu(l.alvos, [])[0];
  if (!y || !y.porNome) return;
  const novo = { id: String(a.id).slice(0, 60), nome: String(a.nome || y.nome).slice(0, 160), ...(y.cod ? { cod: y.cod } : {}) };
  await db.batch([db.prepare("UPDATE ligar SET alvos=? WHERE id=?").bind(JSON.stringify([novo]), id)]);
  if (y.cod) await ensinarNome(db, y.cod, app, { ids: [novo.id], nome: novo.nome });
}
// v2026.12.29zf: o que a loja ensinou, por código do Linx: { cod: { ze: {ids, nome} | {nao: true}, ifood: … } }
async function ensinarNome(db, cod, app, v) {
  const k = String(cod || "").replace(/\D/g, "").replace(/^0+/, "").slice(0, 20);
  if (!k) return;
  const m = (await lerMeta(db, "produtos_nomes")) || {};
  if (!m[k] && Object.keys(m).length >= MUDAR_MAX_PARES) return;
  m[k] = { ...m[k], [app]: v || undefined };
  if (!m[k].ze && !m[k].ifood && !m[k].erro) delete m[k];
  await db.batch([sqlMeta(db, "produtos_nomes", m)]);
}
// O prazo conta da última resposta daquele app: no "Ativar todos" a fila anda aos poucos e não pode vencer no meio.
// Zé: pedido com mais de 2 horas nunca é ligado. iFood: enquanto o computador da loja está fora do ar (extensão sem dar sinal
// há mais de 7 min), o pedido ESPERA — não vence. Assim, o que a equipe ativou fica guardado e a extensão faz tudo quando alguém
// abrir o iFood de novo. Só vence se a loja está respondendo e mesmo assim não agiu, ou se o pedido já tem mais de 2 dias.
// Estado do iFood no computador da loja:
//  saiu = a extensão (3.8) avisou que o iFood saiu da conta, ou um resultado veio com "saiu da conta".
//  online = a extensão deu sinal nos últimos 7 min E não está deslogada.
//  esperando = pedidos de ativar/desativar já guardados, aguardando o iFood voltar.
// O aviso "Conecte o iFood" só aparece quando há motivo real de alguém ir conectar: saiu, ou há fila esperando e o iFood não está online.
async function ifoodEstado(db) {
  const [loja, dl] = await Promise.all([lojaVista(db), lerMeta(db, "ifood_deslogado")]);
  const vistoMs = loja ? msDe(loja.em) : 0;
  const saiu = !!(dl && dl.fora) && (Date.now() - msDe(dl.em)) / 60000 < 20;
  const online = vistoMs > 0 && (Date.now() - vistoMs) / 60000 <= 7 && !saiu;
  return { online, saiu, vistoMs };
}
async function ifoodFora(db) {
  const [{ online, saiu }, c] = await Promise.all([ifoodEstado(db), db.prepare("SELECT COUNT(*) AS n FROM ligar WHERE app='ifood' AND status IN ('pedido','ligando')").first()]);
  const esperando = (c && c.n) || 0;
  const fora = saiu || (esperando > 0 && !online);
  return { fora, saiu, online, esperando };
}
// v2026.12.30za: extensão do Zé no PC da loja (liga/desliga pela sessão aberta). Enquanto dá sinal, o site não chama o robô da nuvem nem vence a fila do Zé.
async function zeExtViva(db) { const v = await lerMeta(db, "ext_ze_visto"); return !!(v && v.em && Date.now() - msDe(v.em) < 2 * 60000); }
async function ligarVencer(db) {
  const [{ online }, zeEsp] = await Promise.all([ifoodEstado(db), zeExtViva(db)]);
  const foraDoAr = !online; // enquanto o iFood não está confirmado online, a fila do iFood espera (não vence)
  // extensão do Zé viva: não vence o tempo de robô (só o teto de 2 h)
  await db.batch([
    db
      .prepare(
        "UPDATE ligar SET status='erro', res=?1, atualizado_em=?2 WHERE app='ze' AND status IN ('pedido','ligando') AND (criado_em < ?4 OR (?5=1 AND MAX(criado_em, COALESCE((SELECT MAX(l.atualizado_em) FROM ligar l WHERE l.app='ze' AND (l.status='ligando' OR (l.status IN ('feito','erro') AND l.alvos<>'[]' AND l.res NOT LIKE '%não respondeu%'))), '')) < ?3))",
      )
      .bind("erro: o robô do Zé não respondeu a tempo", agora(), ligarLimite("ze"), fmtBrasilia(Date.now() - 2 * 3600000), zeEsp ? 0 : 1),
    // iFood: a loja está respondendo mas não agiu em 40 min, OU o pedido já passou de 2 dias esperando
    db
      .prepare(
        "UPDATE ligar SET status='erro', res=?1, atualizado_em=?2 WHERE app='ifood' AND status IN ('pedido','ligando') AND (criado_em < ?4 OR (?5=1 AND MAX(criado_em, COALESCE((SELECT MAX(l.atualizado_em) FROM ligar l WHERE l.app='ifood' AND (l.status='ligando' OR (l.status IN ('feito','erro') AND l.alvos<>'[]' AND l.res NOT LIKE '%não respondeu%' AND l.res NOT LIKE '%versão 3.1%'))), '')) < ?3))",
      )
      .bind("erro: o computador da loja não respondeu. O Chrome precisa estar aberto e logado no iFood", agora(), ligarLimite("ifood"), fmtBrasilia(Date.now() - 2 * 86400000), foraDoAr ? 0 : 1),
  ]);
  // iFood: a extensão procura cada produto por 1 minuto e meio e conta assim que termina. 4 minutos sem nenhuma notícia: avisa
  await db.batch([db.prepare("UPDATE ligar SET status='erro', res=?1, atualizado_em=?2 WHERE app='ifood' AND status='ligando' AND MAX(atualizado_em, COALESCE((SELECT MAX(l.atualizado_em) FROM ligar l WHERE l.app='ifood' AND l.status IN ('feito','erro') AND l.res NOT LIKE '%não respondeu%' AND l.res NOT LIKE '%a tempo%'), '')) < ?3").bind("erro: " + LIGAR_DEMOROU, agora(), fmtBrasilia(Date.now() - 4 * 60000))]);
}
async function ligarLista(db, vencer = true) {
  if (vencer) await ligarVencer(db);
  const r = await db.prepare("SELECT id, criado_em AS criadoEm, por, nome, app, alvos, status, res, atualizado_em AS atualizadoEm, acao, conferido FROM ligar WHERE criado_em >= ? ORDER BY id DESC LIMIT 400").bind(fmtBrasilia(Date.now() - 86400000)).all();
  return (r.results || []).map((x) => ({ ...x, alvos: jsonOu(x.alvos, []) }));
}
// último sinal de vida da extensão do iFood no computador da loja, com a versão (as duas perguntas dela contam)
async function lojaVista(db) {
  const l = (await Promise.all(["gelar_ifood_visto", "ifoodped_visto"].map((k) => lerMeta(db, k)))).filter((x) => x && x.em).sort((a, b) => (a.em < b.em ? 1 : -1));
  return l.length ? { em: l[0].em, versao: l[0].versao || "", desliga: extDesliga(l[0].versao) } : null;
}
async function ligarDados(db) {
  // a janela do Ativar só mostra o ligar; se depois alguém desativou o produto, o "ligado" antigo não vale mais
  const depois = new Set();
  const pedidos = (await ligarLista(db)).filter((x) => {
    if (x.acao === "ligar") return x.status !== "resolvido" && !x.alvos.some((y) => depois.has(x.app + y.id));
    if (x.status === "feito") for (const y of x.alvos) depois.add(x.app + y.id);
    return false;
  });
  const { info, itens, ativados } = await produtosAgora(db);
  return { itens, pedidos, ativados, desativados: await desligadosPeloSite(db), loja: await lojaVista(db), produtos: info, agora: agora() };
}
async function ligarApi(db, env, sessao, metodo, corpo) {
  // v2026.12.29x: a equipe também ativa, um produto por vez (igual à tela "Ativar/desativar produtos"); lote e Parar são do administrador
  if (metodo === "GET") {
    await zeSobras(db, env);
    return ligarDados(db);
  }
  if (metodo !== "POST") throw new Erro(404, "rota não encontrada");
  const d = await corpo();
  if (d.lote || d.parar) exigirAdmin(sessao);
  // "Parar": tira da fila o que ainda não começou
  if (d.parar) {
    await db.batch([db.prepare("DELETE FROM ligar WHERE status='pedido' AND acao='ligar'"), sqlRegistro(db, sessao.nome, null, "parou de ligar produtos", null)]);
    return { ok: true, ...(await ligarDados(db)) };
  }
  const sumiram = await ligarCriar(db, env, sessao, d, "ligar");
  return { ok: true, sumiram, ...(await ligarDados(db)) };
}
// v2026.12.31w: o site liga e desliga no Zé SOZINHO, com o mesmo comando do interruptor do Seu Zé e o login que já usa para ler
// os pedidos. Leva 1 ou 2 segundos e não depende do computador da loja nem do robô. Se o Zé recusar, volta para a fila antiga.
const ZE_MUDA = "mutation sellerPutInventoryItem($input: PutInventoryItemInput!) { putInventoryItem(input: $input) { id productVariantId enabled } }";
const ZE_ACHA = "query q($f: ProductInventoryFiltersInput! $p: PaginationInput!) { productInventory(filters: $f, pagination: $p) { items { productVariantId name isAvailable } } }";
const ZE_DIR_LOTE = 15; // o Cloudflare deixa 50 chamadas por vez
const zeDirIgual = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
// recusou há pouco: não insiste (repetir login errado pode travar a conta)
async function zeDirPode(db, env) {
  if (!zvLigado(env)) return false;
  const v = await lerMeta(db, "ze_direto");
  return !(v && v.falhou && Date.now() - msDe(v.falhou) < 10 * 60000);
}
async function zeDirUm(env, p) {
  const quer = p.acao !== "desligar", rs = [], achou = [];
  const ler = async (nome) => ((await zvChamar(env, ZE_ACHA, { f: { productName: nome }, p: { page: 1, perPage: 50 } })).productInventory || {}).items || [];
  for (const a of p.alvos) {
    let id = String(a.id || ""), nome = String(a.nome || "").replace(/\s+/g, " ").trim();
    if (!id) {
      const l = (await ler(nome)).filter((x) => zeDirIgual(x.name) === zeDirIgual(nome));
      if (l.length !== 1) { rs.push({ nome, ok: false, r: l.length ? "tem mais de um produto com esse nome no Zé" : "não encontrei o produto no Zé" }); continue; }
      id = String(l[0].productVariantId); nome = l[0].name; achou.push({ id, nome });
    }
    const m = (await zvChamar(env, ZE_MUDA, { input: { productVariantId: id, isAvailable: quer } })).putInventoryItem;
    if (!m) throw new Erro(502, "o Seu Zé não confirmou o comando");
    // v2027.01.01d: a resposta do comando já diz como o produto ficou: se é o pedido, está feito (uma ida ao Zé em vez de duas). A leitura
    // do Zé, de 15 em 15 min, confere depois e avisa se não pegou. Resposta diferente do pedido: olha a lista do Zé antes de dizer que não deu
    let ok = m.enabled === quer ? true : null;
    for (let v = 0; v < 2 && ok !== true; v++) {
      if (v) await new Promise((r) => setTimeout(r, 900));
      const x = (await ler(nome)).find((y) => String(y.productVariantId) === id);
      ok = x ? x.isAvailable === quer : null;
    }
    if (ok === null && typeof m.enabled === "boolean") ok = m.enabled === quer; // mudou de nome no Zé: vale a resposta do comando
    rs.push({ nome, ok: ok === true, r: ok === true ? "" : "mandei, mas o Zé não mostrou " + (quer ? "ligado" : "desligado") });
  }
  const ruins = rs.filter((x) => !x.ok);
  return { ok: !!rs.length && !ruins.length, achou, res: ruins.length ? "erro: " + ruins.map((x) => (rs.length > 1 ? x.nome + ": " : "") + x.r).join("; ") : (quer ? "ligado " : "desligado ") + agora().slice(11, 16) };
}
// faz o que estiver na fila do Zé. false = não deu para fazer por aqui (quem chamou usa o robô)
// so = números dos pedidos deste toque: com vários toques seguidos, cada visita faz o seu, ao mesmo tempo (v2027.01.01d)
async function zeDireto(db, env, so = null) {
  if (!(await zeDirPode(db, env))) return false;
  const meus = so && so.length && so.length <= ZE_DIR_LOTE ? so.map(Number).filter(Boolean) : null;
  // reserva a vez (outra tela pode estar fazendo o mesmo); "ligando" parado há mais de 45 s é de alguém que caiu no meio
  const r = await db
    .prepare("UPDATE ligar SET status='ligando', atualizado_em=?1 WHERE id IN (SELECT id FROM ligar WHERE app='ze' AND criado_em >= ?3 AND (status='pedido' OR (status='ligando' AND atualizado_em < ?2))" + (meus ? ` AND id IN (${meus.join(",")})` : "") + " ORDER BY id LIMIT " + ZE_DIR_LOTE + ") RETURNING id, alvos, acao")
    .bind(agora(), fmtBrasilia(Date.now() - 45000), fmtBrasilia(Date.now() - 2 * 3600000))
    .all();
  const fila = (r.results || []).map((x) => ({ id: x.id, acao: x.acao, alvos: jsonOu(x.alvos, []) })).sort((a, b) => a.id - b.id);
  let falha = "";
  const trabalhar = async () => {
    for (let p; !falha && (p = fila.shift()); ) {
      let x;
      try { x = await zeDirUm(env, p); } catch (e) { falha = String((e && (e.texto || e.message)) || e).slice(0, 200); fila.push(p); return; }
      if (x.achou.length) await ligarAchou(db, p.id, "ze", x.achou);
      await db.batch([sqlLigarFim(db, p.id, "ze", x.ok, x.res), ...(x.ok ? sqlLigarDepois(db, p.id, "ze") : [])]);
    }
  };
  await Promise.all([1, 2, 3, 4].map(trabalhar));
  if (!falha) return true;
  await db.batch([
    ...fila.map((p) => db.prepare("UPDATE ligar SET status='pedido', atualizado_em=? WHERE id=? AND status='ligando'").bind(agora(), p.id)),
    sqlMeta(db, "ze_direto", { falhou: agora(), erro: falha }),
  ]);
  return false;
}
// sobrou pedido (lote grande, ou alguém fechou a tela no meio): continua de onde parou
async function zeSobras(db, env) {
  const x = await db.prepare("SELECT id FROM ligar WHERE app='ze' AND criado_em >= ? AND (status='pedido' OR (status='ligando' AND atualizado_em < ?)) LIMIT 1").bind(fmtBrasilia(Date.now() - 2 * 3600000), fmtBrasilia(Date.now() - 45000)).first();
  if (x) await zeDireto(db, env);
}
// põe na fila e chama quem faz. acao: 'ligar' ou 'desligar'
async function ligarCriar(db, env, sessao, d, acao) {
  const faz = acao === "ligar" ? "ligar" : "desativar";
  // um produto, ou vários de uma vez (lote do "Ativar todos").
  // o nome vem da última leitura de cada app, pelo código: o que está escrito na tela não é usado para ligar
  const lote = (Array.isArray(d.lote) ? d.lote : [d]).slice(0, 150).filter((x) => x && typeof x === "object");
  const limpos = (x, app) => [...new Set((Array.isArray(x[app]) ? x[app] : []).map((y) => String(y).slice(0, 60)))].slice(0, 8);
  // v2027.01.01d: as leituras do banco vão todas ao mesmo tempo, em vez de uma esperar a outra
  const zeNomes = async () => { const z = await lerMeta(db, "ze_status"); return new Map((z ? await lerPedacos(db, "ze_status_", z.pedacos) : []).map((x) => [String(x[0]), x[1]])); };
  const tem = (app) => lote.some((x) => limpos(x, app).length);
  const [nZeL, nIfL, todos, extDes] = await Promise.all([tem("ze") ? zeNomes() : new Map(), tem("ifood") ? ifoodNomes(db) : new Map(), ligarLista(db), lerMeta(db, "ifood_ext_desliga")]);
  const nomes = { ze: nZeL, ifood: nIfL };
  const pedidos = [];
  const cod = d.lote ? "" : String(d.cod || "").slice(0, 20);
  const chaveAlvo = (app, y) => app + (y.id || "n:" + y.nome);
  let sumiram = 0;
  for (const x of lote)
    for (const app of ["ze", "ifood"]) {
      const ids = limpos(x, app);
      if (!ids.length) continue;
      if (ids.some((y) => !nomes[app].has(y))) sumiram++;
      else pedidos.push({ app, nome: String(x.nome || nomes[app].get(ids[0])).slice(0, 160), alvos: ids.map((id) => ({ id, nome: nomes[app].get(id), ...(cod ? { cod } : {}) })) });
    }
  // nome colado que não está na última leitura: quem vai ao app procura pelo nome igualzinho
  if (d.porNome && ["ze", "ifood"].includes(d.porNome.app)) {
    const app = d.porNome.app, nome = String(d.porNome.nome || "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (nome.length < 3) throw new Erro(400, "cole o nome que está no " + (app === "ze" ? "Zé" : "iFood"));
    if (app === "ifood" && !extDesliga(((await lojaVista(db)) || {}).versao, 2)) throw new Erro(409, "falta atualizar a extensão do iFood no computador da loja (versão 3.2)");
    pedidos.push({ app, nome: String(d.nome || nome).slice(0, 160), alvos: [{ id: "", nome, porNome: 1, ...(cod ? { cod } : {}) }] });
  }
  if (sumiram && !d.lote) throw new Erro(400, "não achei esse produto na última leitura. Atualize a página e tente de novo");
  if (!pedidos.length) throw new Erro(400, "escolha onde " + faz);
  const usados = new Set();
  const abertos = todos.filter((x) => x.status === "pedido" || x.status === "ligando");
  for (const x of abertos) for (const y of x.alvos) usados.add(chaveAlvo(x.app, y));
  const novos = pedidos.filter((p) => {
    if (p.alvos.some((y) => usados.has(chaveAlvo(p.app, y)))) return false;
    p.alvos.forEach((y) => usados.add(chaveAlvo(p.app, y)));
    return true;
  });
  if (!novos.length) throw new Erro(409, d.lote ? "esses produtos já estão sendo ligados" : "esse produto já tem um pedido em andamento. Espere terminar");
  const nZe = novos.filter((p) => p.app === "ze").length;
  // sem o par do outro app, ou com a extensão antiga: já nasce com o motivo, para ninguém achar que mudou nos dois
  const falta = [];
  if (!d.lote) for (const app of ["ze", "ifood"]) if ((Array.isArray(d.sem) ? d.sem : []).includes(app) && !novos.some((p) => p.app === app)) falta.push({ app, nome: novos[0].nome, alvos: [], res: `erro: não achei este produto no ${app === "ze" ? "Zé" : "iFood"}. O nome pode ser diferente` });
  if (acao === "desligar" && novos.some((p) => p.app === "ifood") && !extDes)
    for (let i = novos.length - 1; i >= 0; i--) if (novos[i].app === "ifood") falta.push({ ...novos.splice(i, 1)[0], res: "erro: falta atualizar a extensão do iFood no computador da loja (versão 3.1)" });
  // pedido novo resolve o aviso antigo do mesmo produto
  const mexe = new Set([...novos, ...falta].flatMap((p) => p.alvos.map((y) => chaveAlvo(p.app, y))));
  const velhos = todos.filter((x) => (x.status === "erro" || (x.status === "feito" && x.conferido === "nao")) && (x.id === Number(d.resolve) || x.alvos.some((y) => mexe.has(chaveAlvo(x.app, y)))));
  const hora = agora();
  const gravou = await db.batch([
    ...velhos.map((x) => db.prepare("UPDATE ligar SET status='resolvido' WHERE id=?").bind(x.id)),
    ...[...novos, ...falta].map((p) => // duas pessoas tocando no mesmo produto ao mesmo tempo: só o primeiro pedido entra (v2026.12.29zr)
      db.prepare("INSERT INTO ligar (criado_em, por, nome, app, alvos, status, res, atualizado_em, acao) SELECT ?1,?2,?3,?4,?5,?6,?7,?1,?8 WHERE ?6='erro' OR NOT EXISTS (SELECT 1 FROM ligar l, json_each(l.alvos) a, json_each(?5) n WHERE l.app=?4 AND l.status IN ('pedido','ligando') AND COALESCE(NULLIF(json_extract(a.value,'$.id'),''),json_extract(a.value,'$.nome'))=COALESCE(NULLIF(json_extract(n.value,'$.id'),''),json_extract(n.value,'$.nome'))) RETURNING id").bind(hora, sessao.nome, p.nome, p.app, JSON.stringify(p.alvos), p.res ? "erro" : "pedido", p.res || null, acao)),
    d.lote
      ? sqlRegistro(db, sessao.nome, null, "mandou ligar todos os produtos", { ze: nZe, ifood: novos.length - nZe })
      : sqlRegistro(db, sessao.nome, null, acao === "ligar" ? "mandou ligar produto" : "mandou desativar produto", { nome: (novos[0] || falta[0]).nome, onde: [...novos, ...falta.filter((p) => p.alvos.length)].map((p) => (p.app === "ze" ? "Zé" : "iFood")).join(" e ") }),
  ]);
  // já tem rodada chamada que ainda não pegou a fila: ela leva estes juntos (se escapar, o fim da rodada chama outra)
  const meus = gravou.slice(velhos.length, velhos.length + novos.length).flatMap((x, i) => (novos[i].app === "ze" ? (x.results || []).map((y) => y.id) : []));
  if (nZe && !(await zeDireto(db, env, meus)) && !(await zeExtViva(db)) && !abertos.some((x) => x.app === "ze" && x.status === "pedido" && Date.now() - msDe(x.criadoEm) < 5 * 60000)) {
    try {
      await chamarRobo(env, "ligar.yml", {});
    } catch (e) {
      await db.batch([db.prepare("UPDATE ligar SET status='erro', res=?, atualizado_em=? WHERE app='ze' AND status='pedido'").bind("erro: " + String(e.texto || e.message || "não consegui chamar o robô").slice(0, 200), agora())]);
    }
  }
  return sumiram;
}
// ------------------------------------------------------------ tela "Ativar/desativar produtos" (v2026.12.29u), para todos
// A pessoa pesquisa o produto e manda ligar ou desligar no Zé e no iFood de uma vez. Usa a mesma fila do botão Ligar.
// /lista = os dois catálogos (a busca e o par Zé × iFood são feitos no navegador) · sem /lista = só o andamento.
const MUDAR_MAX_PARES = 3000;
async function mudarDados(db, env, vencer = true) {
  const [pedidos, atual, loja, conectar, ext, ze] = await Promise.all([ligarLista(db, vencer), atualVer(db), lojaVista(db), ifoodFora(db), lerMeta(db, "ifood_ext_desliga"), lerMeta(db, "ext_ze_visto")]);
  // extZe: extensão do Zé no computador da loja (viva = deu sinal nos últimos 2 min). Sem ela quem faz é o robô da nuvem, que demora mais
  const extZe = ze ? { versao: ze.versao || "", viva: Date.now() - msDe(ze.em) < 2 * 60000 } : null;
  return { pedidos, religados: await religadosAgora(db, pedidos), atual, loja, conectar, extDesliga: !!ext, extZe, zeDireto: await zeDirPode(db, env), agora: agora() };
}
async function mudarApi(db, env, sessao, metodo, caminho, corpo) {
  if (metodo === "GET" && caminho === "/api/mudar-produtos/lista") {
    const ze = await lerMeta(db, "ze_status");
    const itens = ze ? await lerPedacos(db, "ze_status_", ze.pedacos) : [];
    const so = (l) => (l ? { quando: l.quando, completo: l.completo, itens: l.itens.map((x) => [x.id, x.nome, x.ean, x.ativo, x.preco]) } : null);
    const [todos, ativos, pares, ativados, mudar, port] = await Promise.all([lerIfood(db, "todos"), lerIfood(db, "ativos"), lerMeta(db, "produtos_pares"), ativadoLista(db), mudarDados(db, env), ifoodPortfolio(db)]);
    return ifoodCompletar({ ze: ze && { quando: ze.quando, itens }, ifoodTodos: so(todos), ifoodAtivos: so(ativos), pares: pares || {}, ativados, ...mudar }, port);
  }
  if (metodo === "POST" && caminho === "/api/mudar-produtos/atualizar") {
    await atualPedir(db, env, sessao);
    return { ok: true, ...(await mudarDados(db, env)) };
  }
  if (caminho !== "/api/mudar-produtos") throw new Erro(404, "rota não encontrada");
  if (metodo === "GET") {
    await zeSobras(db, env);
    return mudarDados(db, env);
  }
  if (metodo !== "POST") throw new Erro(404, "rota não encontrada");
  const d = await corpo();
  const ids = (Array.isArray(d.ids) ? d.ids : []).map(Number).filter(Boolean).slice(0, 4);
  if (d.cancelar || d.resolvido) {
    if (!ids.length) throw new Erro(400, "falta o pedido");
    // Parar: no iFood vale também depois de começar, porque a extensão confere antes de clicar
    const para = (x) => x.status === "pedido" || (x.app === "ifood" && x.status === "ligando");
    const feitos = d.cancelar ? "(status='pedido' OR (app='ifood' AND status='ligando'))" : "(status='erro' OR (status='feito' AND conferido='nao'))";
    const muda = (await ligarLista(db)).filter((x) => ids.includes(x.id) && (d.cancelar ? para(x) : x.status === "erro" || x.conferido === "nao"));
    if (!muda.length && d.cancelar) throw new Erro(409, "já começou, não dá mais para cancelar");
    await db.batch([
      ...ids.map((id) => (d.cancelar ? db.prepare(`DELETE FROM ligar WHERE id=? AND ${feitos}`) : db.prepare(`UPDATE ligar SET status='resolvido' WHERE id=? AND ${feitos}`)).bind(id)),
      ...(muda.length ? [sqlRegistro(db, sessao.nome, null, d.cancelar ? "cancelou pedido de ativar/desativar produto" : "marcou como resolvido no Zé/iFood", { nome: muda[0].nome })] : []),
    ]);
    return { ok: true, ...(await mudarDados(db, env)) };
  }
  // v2026.12.31zb: "Está certo": o produto foi ativado direto no app e é para ficar assim. Vale como a última palavra do site
  if (Array.isArray(d.certo)) {
    const quer = new Set(d.certo.slice(0, 8).map(String));
    const l = (await religadosAgora(db, await ligarLista(db))).filter((x) => quer.has(x.app + x.id));
    if (l.length)
      await db.batch([
        ...l.map((x) => db.prepare("INSERT INTO ligar (criado_em, por, nome, app, alvos, status, res, atualizado_em, acao, conferido) VALUES (?,?,?,?,?,'feito','já estava ativo',?,'ligar','ok')").bind(agora(), sessao.nome, x.nome, x.app, JSON.stringify([{ id: x.id, nome: x.nome, ...(x.cod ? { cod: x.cod } : {}) }]), agora())),
        ...l.map((x) => db.prepare("UPDATE ligar SET conferido='ok' WHERE app=? AND acao='desligar' AND status='feito' AND conferido='nao' AND EXISTS (SELECT 1 FROM json_each(alvos) a WHERE json_extract(a.value,'$.id')=?)").bind(x.app, x.id)),
        sqlRegistro(db, sessao.nome, null, "confirmou que o produto fica ativo", { nome: l[0].nome }),
      ]);
    return { ok: true, ...(await mudarDados(db, env)) };
  }
  // a loja ensina: "no iFood ele é este" ou "não tem no iFood"
  const en = (Array.isArray(d.ensina) ? d.ensina : [d.ensina]).filter((x) => x && typeof x === "object").slice(0, 2);
  for (const e of en) {
    // "tem erro no cadastro do Linx" (ex.: refrigerante sem o sabor no nome): fica marcado até alguém desmarcar
    if (e.erro !== undefined) {
      if (!/\d/.test(String(e.cod || ""))) throw new Erro(400, "falta o produto");
      const obs = String(e.obs || "").replace(/\s+/g, " ").trim().slice(0, 120);
      await ensinarNome(db, e.cod, "erro", e.erro ? { obs, por: sessao.nome, em: agora() } : null);
      await db.batch([sqlRegistro(db, sessao.nome, null, e.erro ? "marcou erro de cadastro no Linx" : "tirou a marca de erro de cadastro", { nome: String(d.nome || "").slice(0, 160), obs })]);
      continue;
    }
    const app = e.app === "ze" ? "ze" : e.app === "ifood" ? "ifood" : "";
    if (!app || !/\d/.test(String(e.cod || ""))) throw new Erro(400, "falta o produto");
    const ids = (Array.isArray(e.ids) ? e.ids : [e.id]).map((x) => String(x || "").slice(0, 60)).filter(Boolean).slice(0, 8);
    await ensinarNome(db, e.cod, app, e.nao ? { nao: true } : ids.length ? { ids, nome: String(e.nome || "").slice(0, 160) } : null);
    await db.batch([
      ...(Number(d.resolve) ? [db.prepare("UPDATE ligar SET status='resolvido' WHERE id=? AND status='erro'").bind(Number(d.resolve))] : []),
      sqlRegistro(db, sessao.nome, null, e.nao ? "marcou que o produto não tem no app" : ids.length ? "ensinou o nome do produto no app" : "desfez o nome ensinado", { nome: String(d.nome || "").slice(0, 160), app, nomeApp: String(e.nome || "").slice(0, 160) }),
    ]);
  }
  if (en.length && !d.acao) return { ok: true, nomes: (await lerMeta(db, "produtos_nomes")) || {}, ...(await mudarDados(db, env)) };
  const acao = d.acao === "desligar" ? "desligar" : d.acao === "ligar" ? "ligar" : "";
  if (!acao) throw new Erro(400, "escolha ativar ou desativar");
  // a pessoa disse que estes dois são o mesmo produto: da próxima vez o site já sabe
  const par = d.par && typeof d.par === "object" ? d.par : null;
  await ligarCriar(db, env, sessao, { nome: d.nome, ze: d.ze, ifood: d.ifood, sem: d.sem, resolve: d.resolve, cod: d.cod, porNome: d.porNome }, acao);
  if (par && par.ze && Array.isArray(par.ifood) && par.ifood.length) {
    const pares = (await lerMeta(db, "produtos_pares")) || {};
    const k = String(par.ze).slice(0, 30);
    if (pares[k] || Object.keys(pares).length < MUDAR_MAX_PARES) {
      pares[k] = par.ifood.slice(0, 8).map((x) => String(x).slice(0, 60));
      await db.batch([sqlMeta(db, "produtos_pares", pares)]);
    }
  }
  return { ok: true, ...(en.length ? { nomes: (await lerMeta(db, "produtos_nomes")) || {} } : {}), ...(await mudarDados(db, env, false)) };
}
// quantos pedidos não deram certo e ninguém resolveu (aviso do "O que falta hoje")
async function mudarFalhas(db) {
  const l = await ligarLista(db);
  const n = new Set(l.filter((x) => x.status === "erro" || (x.status === "feito" && x.conferido === "nao")).map((x) => x.nome));
  for (const x of await religadosAgora(db, l)) n.add(x.nome); // desativado que aparece ativo
  return n.size;
}
// robô dos produtos (MODO=ligar): pega o que é para ligar no Zé e devolve o que fez
async function roboLigar(db, env, req, metodo, corpo) {
  const viaCod = await exigirRoboIfood(db, env, req);
  if (viaCod) await db.batch([sqlMeta(db, "ext_ze_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").replace(/^ze-/, "").slice(0, 10) })]); // extensão do Zé deu sinal de vida
  if (metodo === "GET") {
    await ligarVencer(db);
    // robô antigo só sabe LIGAR: pedido de desativar só vai para quem diz que sabe desligar
    const sabe = new URL(req.url).searchParams.get("desliga") === "1";
    const r = await db.prepare(`SELECT id, nome, alvos, acao FROM ligar WHERE app='ze' AND status IN ('pedido','ligando')${sabe ? "" : " AND acao='ligar'"} ORDER BY id LIMIT 60`).all();
    const l = r.results || [];
    if (l.length) await db.batch(l.map((x) => db.prepare("UPDATE ligar SET status='ligando', atualizado_em=? WHERE id=?").bind(agora(), x.id)));
    return { ok: true, pedidos: l.map((x) => ({ id: x.id, nome: x.nome, acao: x.acao, alvos: jsonOu(x.alvos, []) })) };
  }
  const dados = await corpo();
  const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 30).filter((x) => Number(x && x.id));
  for (const x of itens) await ligarAchou(db, Number(x.id), "ze", x.achou);
  if (itens.length) await db.batch(itens.flatMap((x) => [sqlLigarFim(db, Number(x.id), "ze", !!x.ok, x.res), ...(x.ok ? sqlLigarDepois(db, Number(x.id), "ze") : [])]));
  // chegou mais pedido enquanto o robô trabalhava (ou a lista passou de 30): chama outra rodada
  const resta = await db.prepare("SELECT id FROM ligar WHERE app='ze' AND status='pedido' LIMIT 1").first();
  if (resta && !(await zeExtViva(db))) await chamarRobo(env, "ligar.yml", {}).catch(() => {});
  return { ok: true };
}
// v2026.12.31s: as extensões deixam esta pergunta aberta e ela volta na hora em que alguém pede para ligar/desligar.
// Só lê (uma linha por vez) e dura no máximo 20 s. desde = último pedido que a extensão já viu.
async function roboLigarEspera(db, env, req) {
  await exigirRoboIfood(db, env, req);
  const q = new URL(req.url).searchParams, app = q.get("app") === "ze" ? "ze" : "ifood", desde = Number(q.get("desde")) || 0;
  const ped = app === "ifood" ? q.get("ped") : null; // v2027.01.01h (extensão 4.3): volta na hora também quando apertam Puxar, de qualquer aparelho
  for (let i = 0; i < 20; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000));
    if (ped != null) {
      const y = await db.prepare("SELECT (SELECT MAX(id) FROM ligar WHERE status='pedido' AND app='ifood' AND id>?) AS id, (SELECT valor FROM meta WHERE chave='ifoodped_pedido') AS p").bind(desde).first();
      const p = jsonOu(y && y.p, null), novo = p && !p.auto && !p.atendidoEm && String(p.em) > ped ? p.em : "";
      if ((y && y.id) || novo) return { id: (y && y.id) || 0, ped: novo };
      continue;
    }
    const x = await db.prepare("SELECT MAX(id) AS id FROM ligar WHERE status='pedido' AND app=? AND id>?").bind(app, desde).first();
    if (x && x.id) return { id: x.id };
  }
  return { id: 0 };
}
// v2026.12.29u: "Gelando" marcado à mão na tela "Desligados com estoque" (chave 'mao:código'). A pessoa escolhe 3, 5 ou 8 horas
// e, na hora, gelarNaHora põe o produto na mesma fila do botão Ativar. O robô das notas não mexe nestas linhas.
const GELAR_OPCOES = [3, 5, 8];
async function gelandoLista(db) {
  const r = await db
    .prepare("SELECT id, nome, ean, chegou_em, liga_em, status, CASE WHEN chave LIKE 'mao:%' THEN 1 ELSE 0 END AS mao, ze, ifood, ze_res, por FROM gelar WHERE status IN ('gelando','sem_par') AND (chave NOT LIKE 'mao:%' OR liga_em >= ?) ORDER BY liga_em DESC LIMIT 400")
    .bind(fmtBrasilia(Date.now() - 86400000))
    .all()
    .catch(() => ({ results: [] }));
  return (r.results || []).map((x) => ({ ...x, ze: (jsonOu(x.ze, null) || []).length, ifood: (jsonOu(x.ifood, null) || []).length }));
}
async function gelarMarcar(db, sessao, d) {
  if (Array.isArray(d.cancelar)) {
    const ids = d.cancelar.slice(0, 20).map(Number).filter(Boolean);
    if (!ids.length) throw new Erro(400, "falta o produto");
    await db.batch([
      ...ids.map((id) => db.prepare("UPDATE gelar SET status='nao_ligar', detalhe=?, por=?, atualizado_em=? WHERE id=? AND status IN ('gelando','sem_par')").bind("Não ligar (pedido por " + sessao.nome + ")", sessao.nome, agora(), id)),
      sqlRegistro(db, sessao.nome, null, "cancelou gelando", { nome: String(d.nome || "").slice(0, 80) }),
    ]);
    return { ok: true, gelando: await gelandoLista(db), agora: agora() };
  }
  const horas = Number(d.horas);
  if (!GELAR_OPCOES.includes(horas)) throw new Erro(400, "escolha 3, 5 ou 8 horas");
  const cod = String(d.cod || "").slice(0, 20);
  if (!cod) throw new Erro(400, "falta o produto");
  // o nome vem da última leitura de cada app, pelo código (igual ao botão Ativar)
  const nomes = { ze: new Map(), ifood: new Map() };
  const z = await lerMeta(db, "ze_status");
  for (let i = 0; z && i < z.pedacos; i++) for (const x of (await lerMeta(db, `ze_status_${i}`)) || []) nomes.ze.set(String(x[0]), x[1]);
  nomes.ifood = await ifoodNomes(db);
  const alvos = (app) => [...new Set((Array.isArray(d[app]) ? d[app] : []).map(String))].slice(0, 8).filter((id) => nomes[app].has(id)).map((id) => ({ id, nome: nomes[app].get(id) }));
  const ze = alvos("ze"), ifood = alvos("ifood");
  if (!ze.length && !ifood.length) throw new Erro(400, "não achei esse produto na última leitura. Atualize a página e tente de novo");
  const chave = "mao:" + cod;
  const nome = String(d.nome || (ze[0] || ifood[0]).nome).slice(0, 160);
  const em = agora();
  await db.batch([
    // marcou de novo: vale o tempo novo
    db.prepare("UPDATE gelar SET status='nao_ligar', detalhe='Marcado de novo', atualizado_em=? WHERE chave=? AND status='gelando'").bind(em, chave),
    db
      .prepare("INSERT INTO gelar (chave, nitem, fornecedor, nome, ean, vkey, chegou_em, liga_em, status, ze, ifood, por, atualizado_em) VALUES (?,?,?,?,?,?,?,?,'gelando',?,?,?,?)")
      .bind(chave, Date.now(), `Marcado por ${sessao.nome} (${horas} h)`, nome, cod, chave, em, somaHoras(em, horas), JSON.stringify(ze), JSON.stringify(ifood), sessao.nome, em),
    sqlRegistro(db, sessao.nome, null, "marcou gelando", { nome, horas }),
  ]);
  return { ok: true, gelando: await gelandoLista(db), agora: agora() };
}
// passou o tempo: manda ativar. Só das 9h à meia-noite. O iFood espera o Chrome do computador da loja estar aberto
let gelChecado = 0;
async function gelarNaHora(env) {
  try {
    gelChecado = Date.now();
    const db = env.DB;
    if (!db || Number(agora().slice(11, 13)) < 9) return;
    const r = await db
      .prepare("SELECT id, nome, por, ze, ifood, ze_res, ifood_res FROM gelar WHERE chave LIKE 'mao:%' AND status='gelando' AND liga_em <= ? AND liga_em >= ? ORDER BY liga_em LIMIT 60")
      .bind(agora(), fmtBrasilia(Date.now() - 86400000))
      .all();
    await zeSobras(db, env);
    if (!(r.results || []).length) return;
    const v = await lerMeta(db, "gelar_ifood_visto");
    const lojaAberta = !!(v && v.em && Date.now() - msDe(v.em) < 15 * 60000);
    let nZe = 0;
    for (const x of r.results)
      for (const app of ["ze", "ifood"]) {
        const alvos = jsonOu(x[app], null) || [];
        if (x[app + "_res"] || !alvos.length || (app === "ifood" && !lojaAberta)) continue;
        // reserva a vez: outra cópia do site não manda junto (e quem cancelou agora fica cancelado)
        const outra = app === "ze" ? "ifood" : "ze";
        const u = await db
          .prepare(`UPDATE gelar SET ${app}_res=?1, status=CASE WHEN ${outra}_res IS NULL AND COALESCE(${outra},'[]')<>'[]' THEN status ELSE 'feito' END, atualizado_em=?2 WHERE id=?3 AND status='gelando' AND ${app}_res IS NULL`)
          .bind("mandado ativar às " + agora().slice(11, 16), agora(), x.id)
          .run();
        if (!(u && u.meta && u.meta.changes)) continue;
        await db.batch([db.prepare("INSERT INTO ligar (criado_em, por, nome, app, alvos, status, atualizado_em) VALUES (?,?,?,?,?,'pedido',?)").bind(agora(), x.por, x.nome, app, JSON.stringify(alvos), agora())]);
        if (app === "ze") nZe++;
      }
    if (nZe && !(await zeDireto(db, env)) && !(await zeExtViva(db)))
      try {
        await chamarRobo(env, "ligar.yml", {});
      } catch (e) {
        await db.batch([db.prepare("UPDATE ligar SET status='erro', res=?, atualizado_em=? WHERE app='ze' AND status='pedido'").bind("erro: " + String(e.texto || e.message || "não consegui chamar o robô").slice(0, 200), agora())]);
      }
  } catch (_) {}
}
// tela "Bebidas gelando" (qualquer pessoa logada vê e pode apertar "Não ligar"; par e modo só administrador)
async function gelar(db, sessao, metodo, caminho, corpo) {
  const usuario = sessao.nome;
  if (metodo === "GET" && caminho === "/api/gelar") {
    const limite = new Date(Date.now() - 3 * 86400000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
    const r = await db.prepare("SELECT * FROM gelar WHERE chegou_em >= ? OR status IN ('gelando','sem_par') ORDER BY liga_em DESC, nitem LIMIT 500").bind(limite).all();
    return { agora: agora(), modo: await gelarModo(db), robo: await lerMeta(db, "gelar_robo"), ifoodVisto: await lerMeta(db, "gelar_ifood_visto"), itens: (r.results || []).map(linhaGelar) };
  }
  if (metodo === "POST" && caminho === "/api/gelar/marcar") return gelarMarcar(db, sessao, await corpo());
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

// ------------------------------------------------------------ v2026.12.14v: vigia dos robôs
// Cada robô que fala com o site (/api/robo/*) deixa marcada a hora do último contato (meta vigia_<id>).
// O site compara com o horário esperado de cada um: verde = em dia; vermelho = atrasado ou com erro.
// Aviso no WhatsApp (Green API) só para quem está em VIGIA_WHATS (a Bruna). Variáveis do Cloudflare (Pages):
//   GREEN_ID_INSTANCE, GREEN_TOKEN, VIGIA_WHATS (só números, com 55 e DDD) e, se a conta usar outro endereço, GREEN_API_URL.
// Sem elas, o vigia funciona só no site (faixa vermelha + menu Robôs).
const VIGIA_ROTAS = {
  "POST /api/robo/linx": "caixa",
  "POST /api/robo/ze": "caixa",
  "POST /api/robo/status": "caixa",
  "GET /api/robo/notas-fotos": "notas",
  "POST /api/robo/notas-fotos": "notas",
  "POST /api/robo/gelar/chegadas": "notas",
  "POST /api/robo/produtos": "produtos",
  "GET /api/robo/ifood": "produtos",
  "GET /api/robo/gelar": "produtos",
  "POST /api/robo/gelar": "produtos",
  "POST /api/robo/ifood": "ifood",
  "GET /api/robo/gelar/ifood": "ifood",
  "POST /api/robo/gelar/ifood": "ifood",
  "POST /api/robo/stone-conc": "stoneconc",
  "POST /api/robo/estoque": "estoque",
  "GET /api/robo/motoboys": "motoboys",
  "POST /api/robo/motoboys": "motoboys",
};
// agenda em horário de Brasília: hm = horários em que o robô deve rodar; dias 0=domingo…6=sábado; tol = minutos de folga
const HORAS = (de, ate, min) => Array.from({ length: ate - de + 1 }, (_, i) => `${String(de + i).padStart(2, "0")}:${min}`);
const VIGIA_ROBOS = [
  { id: "grupo", nome: "Fotos do grupo ESTOQUE", onde: "WhatsApp da loja (Green API)", fazer: "O robô não está recebendo as fotos do grupo. Mande as notas pelo botão Lançar notas fiscais do site e avise o Tálisson." },
  { id: "notas", nome: "Robô das notas fiscais", onde: "GitHub · roda 10h30, 14h30 e 18h30 (seg a sáb)", agenda: { hm: ["10:30", "14:30", "18:30"], dias: [1, 2, 3, 4, 5, 6], tol: 90 }, fazer: "No site, aperte Lançar notas (robô). Se não andar, o GitHub pode ter desligado o agendamento: avise o Tálisson." },
  { id: "produtos", nome: "Robô dos produtos Zé × iFood", onde: "GitHub · de hora em hora, 9h40 às 23h40", agenda: { hm: HORAS(9, 23, "40"), tol: 90 }, fazer: "O GitHub pode ter parado o agendamento. Avise o Tálisson." },
  { id: "ifood", nome: "Extensão do iFood", onde: "Computador do caixa · lê o iFood de hora em hora, 8h às 23h", agenda: { hm: HORAS(8, 23, "00"), tol: 60 }, fazer: "Veja se o computador do caixa está ligado, com o Chrome aberto e o iFood logado." },
  { id: "stone", nome: "Extensão da Stone", onde: "Notebook · lê as maquininhas 1 vez por dia, 7h às 13h", agenda: { hm: ["13:00"], tol: 60 }, fazer: "Veja se o notebook está ligado e o Brave aberto. Se a Stone pediu login, entre de novo e aprove no celular." },
  { id: "caixa", nome: "Robô do caixa (Linx e Zé)", onde: "GitHub · quando apertam Puxar do Linx", fazer: "Aperte Puxar do Linx de novo. Se der erro outra vez, avise o Tálisson com a mensagem." },
  { id: "estoque", nome: "Estoque do Linx em valor", onde: "GitHub · de hora em hora, das 9h às 22h", agenda: { hm: ["11:00"], tol: 60 }, fazer: "Abra Estoque em valor no menu e aperte Ler o Linx agora. Se não chegar, avise o Tálisson.", soSeJaAvisou: true },
  { id: "stoneconc", nome: "Conciliação da Stone", onde: "GitHub · 6h30 todo dia", agenda: { hm: ["06:30"], tol: 120 }, fazer: "Avise o Tálisson.", silenciadoPadrao: true },
  { id: "pedidos", nome: "Robô de pedidos (PC da loja)", onde: "PC da loja · aceita e imprime pedidos", agenda: { hm: HORAS(11, 23, "00"), tol: 20 }, fazer: "Veja se o PC da loja está ligado, com o Chrome aberto no Seu Zé e a janela preta da impressora aberta.", soSeJaAvisou: true },
  { id: "motoboys", nome: "Entregas Motoboy", onde: "Notebook · quando rodam o programa", fazer: "" },
];
const vigiaMarcados = new Map(); // id → ms da última marca gravada (evita gravar a cada chamada)
async function vigiaMarcar(db, id) {
  if (!id) return;
  const ult = vigiaMarcados.get(id) || 0;
  if (Date.now() - ult < 3 * 60000) return;
  vigiaMarcados.set(id, Date.now());
  await db.batch([sqlMeta(db, "vigia_" + id, { em: agora() })]);
}
// último horário da agenda que já devia ter acontecido (com a folga) — em ms
function vigiaUltimoEsperado(ag, agoraMs) {
  const tol = (ag.tol || 60) * 60000;
  for (let d = 0; d <= 8; d++) {
    const dia = new Date(agoraMs - 3 * 3600000 - d * 86400000); // "relógio" de Brasília
    const ymd = dia.toISOString().slice(0, 10);
    const sem = dia.getUTCDay();
    if (ag.dias && !ag.dias.includes(sem)) continue;
    const hs = [...ag.hm].sort().reverse();
    for (const hm of hs) {
      const ms = msDe(`${ymd}T${hm}:00`);
      if (ms + tol <= agoraMs) return ms;
    }
  }
  return null;
}
const vigiaMs = (s) => (s ? msDe(String(s).replace(" ", "T").slice(0, 19)) : NaN);
const vigiaMax = (...l) => { const v = l.map(vigiaMs).filter(Number.isFinite); return v.length ? Math.max(...v) : NaN; };
const vigiaIso = (ms) => (Number.isFinite(ms) ? new Date(ms - 3 * 3600000).toISOString().slice(0, 19) : null);
async function vigiaEstado(db) {
  const r = await db
    .prepare("SELECT chave, valor FROM meta WHERE chave LIKE 'vigia\\_%' ESCAPE '\\' OR chave IN ('notas_grupo','produtos_info','ifood_ativos','ifood_todos','ifood_erro','stone_robo','stone_visto','robo_disparo','stone_code_ok')")
    .all();
  const m = {};
  for (const x of r.results || []) {
    try { m[x.chave] = JSON.parse(x.valor); } catch { m[x.chave] = null; }
  }
  const cfg = m.vigia_config || {};
  const silencio = cfg.silencio || {};
  const v = (id) => (m["vigia_" + id] || {}).em;
  const agoraMs = Date.now();
  const lista = [];
  for (const rb of VIGIA_ROBOS) {
    let ultimo = NaN, erro = null, info = "";
    if (rb.id === "grupo") {
      const g = m.notas_grupo || {};
      ultimo = vigiaMs(g.ultima);
      if (Array.isArray(g.avisos) && g.avisos.length) erro = g.avisos[0];
      info = g.ultima ? "Última foto de nota no grupo" : "";
    } else if (rb.id === "notas") {
      ultimo = vigiaMax(v("notas"), (m.notas_grupo || {}).em);
    } else if (rb.id === "produtos") {
      ultimo = vigiaMax(v("produtos"), (m.produtos_info || {}).recebido);
    } else if (rb.id === "ifood") {
      ultimo = vigiaMax(v("ifood"), (m.ifood_ativos || {}).recebido, (m.ifood_todos || {}).recebido);
      const e = m.ifood_erro;
      if (e && e.texto && !(vigiaMs(e.quando) < ultimo)) erro = e.texto;
    } else if (rb.id === "stone") {
      const s = m.stone_robo || {};
      ultimo = vigiaMs(s.em);
      if (s.erro && !(vigiaMs(s.erroEm) < ultimo)) erro = s.erro;
      const vis = (m.stone_visto || {}).em;
      if (vis) info = "Extensão viva às " + String(vis).slice(11, 16) + (String(vis).slice(0, 10) === agora().slice(0, 10) ? "" : " de " + String(vis).slice(8, 10) + "/" + String(vis).slice(5, 7));
    } else if (rb.id === "caixa") {
      const d = m.robo_disparo || {};
      ultimo = vigiaMax(v("caixa"), d.linx && d.linx.em, d.ze && d.ze.em);
      const falhou = [d.linx, d.ze].filter((x) => x && x.ok === false).map((x) => x.msg).filter(Boolean);
      if (falhou.length) erro = falhou[0];
      else if (d.em && !d.fim && agoraMs - msDe(d.em) > 30 * 60000 && agoraMs - msDe(d.em) < 24 * 3600000) erro = "Apertaram Puxar do Linx às " + String(d.em).slice(11, 16) + " e o robô não terminou.";
    } else {
      ultimo = vigiaMax(v(rb.id), rb.id === "stoneconc" ? (m.stone_code_ok || {}).em : null);
    }
    let atrasado = false, esperado = null;
    if (rb.agenda && !(rb.soSeJaAvisou && !Number.isFinite(ultimo))) {
      esperado = vigiaUltimoEsperado(rb.agenda, agoraMs);
      if (esperado && !(ultimo >= esperado - 5 * 60000)) atrasado = true;
    }
    const silenciado = silencio[rb.id] != null ? !!silencio[rb.id] : !!rb.silenciadoPadrao;
    const semDados = !Number.isFinite(ultimo) && !erro;
    const cor = silenciado ? "cinza" : erro || atrasado ? "vermelho" : semDados ? "cinza" : "verde";
    const motivo = erro ? String(erro).slice(0, 300) : atrasado ? (Number.isFinite(ultimo) ? "Passou do horário: devia ter rodado às " + vigiaIso(esperado).slice(11, 16) + (vigiaIso(esperado).slice(0, 10) === agora().slice(0, 10) ? "" : " de " + vigiaIso(esperado).slice(8, 10) + "/" + vigiaIso(esperado).slice(5, 7)) + "." : "Nunca deu notícia ao site.") : semDados ? (rb.soSeJaAvisou ? "Ainda não avisa o site." : "Ainda sem notícia.") : "";
    lista.push({ id: rb.id, nome: rb.nome, onde: rb.onde, cor, silenciado, ultimo: vigiaIso(ultimo), motivo, fazer: cor === "vermelho" ? rb.fazer : "", info });
  }
  return { robos: lista, aviso: m.vigia_aviso || null, agora: agora() };
}
// ---- aviso no WhatsApp (Green API), só para VIGIA_WHATS
function vigiaWhatsLigado(env) {
  return !!(String(env.GREEN_ID_INSTANCE || "").trim() && String(env.GREEN_TOKEN || "").trim() && String(env.VIGIA_WHATS || "").replace(/\D/g, "").length >= 12);
}
async function vigiaMandarWhats(env, texto) {
  const base = String(env.GREEN_API_URL || "https://api.green-api.com").trim().replace(/\/+$/, "");
  const id = String(env.GREEN_ID_INSTANCE || "").trim();
  const tk = String(env.GREEN_TOKEN || "").trim();
  const num = String(env.VIGIA_WHATS || "").replace(/\D/g, "");
  const r = await fetch(`${base}/waInstance${id}/sendMessage/${tk}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: num + "@c.us", message: texto }),
  });
  if (!r.ok) throw new Error("Green API respondeu " + r.status);
  return true;
}
const vigiaHoraBr = () => Number(agora().slice(11, 13));
// confere os robôs e manda o aviso (no máximo a cada 10 min; de 7h às 22h; repete a cada 6 h enquanto continuar parado)
async function vigiaChecar(db, env, forcar = false) {
  const av = (await lerMeta(db, "vigia_aviso")) || { enviados: {} };
  if (!forcar && av.checado && Date.now() - msDe(av.checado) < 10 * 60000) return null;
  av.checado = agora();
  av.enviados = av.enviados || {};
  const est = await vigiaEstado(db);
  const vermelhos = est.robos.filter((x) => x.cor === "vermelho");
  const h = vigiaHoraBr();
  const podeAgora = h >= 7 && h < 22;
  const novos = vermelhos.filter((x) => !av.enviados[x.id] || Date.now() - msDe(av.enviados[x.id]) > 6 * 3600000);
  const voltaram = Object.keys(av.enviados).filter((id) => !vermelhos.some((x) => x.id === id));
  const linhas = [];
  if (novos.length) {
    linhas.push(novos.length === 1 ? "🔴 *Robô parado* – Sertão Beer" : `🔴 *${novos.length} robôs parados* – Sertão Beer`);
    for (const x of novos) linhas.push(`\n• *${x.nome}*: ${x.motivo}${x.ultimo ? ` Última notícia: ${x.ultimo.slice(8, 10)}/${x.ultimo.slice(5, 7)} às ${x.ultimo.slice(11, 16)}.` : ""}${x.fazer ? `\n  O que fazer: ${x.fazer}` : ""}`);
  }
  const nomes = voltaram.map((id) => (VIGIA_ROBOS.find((r) => r.id === id) || {}).nome).filter(Boolean);
  if (nomes.length) linhas.push(`${linhas.length ? "\n\n" : ""}✅ Voltou a funcionar: ${nomes.join(", ")}.`);
  if (linhas.length && podeAgora && vigiaWhatsLigado(env)) {
    try {
      await vigiaMandarWhats(env, linhas.join("") + "\n\nVer no painel: menu › Robôs");
      for (const x of novos) av.enviados[x.id] = agora();
      for (const id of voltaram) delete av.enviados[id];
      av.ultimoEnvio = agora();
      av.erro = null;
    } catch (e) {
      av.erro = String((e && e.message) || e).slice(0, 200);
      av.erroEm = agora();
    }
  } else if (!vigiaWhatsLigado(env)) {
    for (const id of voltaram) delete av.enviados[id];
  }
  await db.batch([sqlMeta(db, "vigia_aviso", av)]);
  return est;
}
// depois de cada chamada de robô que deu certo (não atrasa a resposta ao robô)
async function vigiaDepoisRobo(env, metodo, caminho) {
  try {
    const db = env.DB;
    await vigiaMarcar(db, VIGIA_ROTAS[metodo + " " + caminho]);
    await vigiaChecar(db, env);
  } catch (_) {}
}
// ---- v2026.12.17b/17c (17c: qualquer pessoa logada escolhe o grupo e testa): abertura e fechamento do caixa no grupo CAIXA do WhatsApp (Green API, a mesma do vigia)
// Precisa no Pages: GREEN_ID_INSTANCE e GREEN_TOKEN (já usados pelo vigia). O grupo é escolhido no site (Equipe e ajustes).
function cxWhatsLigado(env) {
  return !!(String(env.GREEN_ID_INSTANCE || "").trim() && String(env.GREEN_TOKEN || "").trim());
}
function cxGreenUrl(env, metodo) {
  const base = String(env.GREEN_API_URL || "https://api.green-api.com").trim().replace(/\/+$/, "");
  return `${base}/waInstance${String(env.GREEN_ID_INSTANCE || "").trim()}/${metodo}/${String(env.GREEN_TOKEN || "").trim()}`;
}
// v2026.12.17d: o grupo é sempre o CAIXA: o site acha sozinho, pelo nome, na lista da Green API (procura de novo no máx. a cada 10 min)
async function cxAcharGrupo(db, env, cfg) {
  if (cfg.grupo && cfg.grupo.id) return cfg;
  if (!cxWhatsLigado(env)) return cfg;
  if (cfg.buscaEm && Date.now() - msDe(cfg.buscaEm) < 10 * 60000) return cfg;
  cfg.buscaEm = agora();
  try {
    const r = await fetch(cxGreenUrl(env, "getContacts"));
    const l = r.ok ? await r.json().catch(() => []) : [];
    const gs = (Array.isArray(l) ? l : []).filter((c) => c && String(c.id || "").endsWith("@g.us") && /caixa/i.test(String(c.name || c.contactName || "")));
    gs.sort((a, b) => (/^\s*caixa/i.test(b.name || "") ? 1 : 0) - (/^\s*caixa/i.test(a.name || "") ? 1 : 0));
    if (gs.length) cfg.grupo = { id: String(gs[0].id), nome: String(gs[0].name || gs[0].contactName || "CAIXA").slice(0, 80), auto: true };
  } catch (e) {}
  await db.batch([sqlMeta(db, "caixa_whats", cfg)]);
  return cfg;
}
// v2026.12.18b: abertura e fechamento vão para o grupo "Zé Delivery / Ifood" (pedido do Tálisson 18/12); os outros avisos
// (bebidas geladas, produtos) continuam no CAIXA. Se o grupo não for achado, cai no CAIXA.
// v2026.12.23h: o número da loja entrou no grupo "Zé Delivery / Ifood": abertura e fechamento saem SEMPRE por ele
// (GREEN_ID_INSTANCE/GREEN_TOKEN). Os segredos GREEN2_* (número do Tálisson) não são mais usados.
async function cxAcharGrupoAbFe(db, env, cfg) {
  // o código do grupo é o mesmo para todos os participantes: o que já foi achado pelo outro número continua valendo
  if (cfg.grupoAbFe && cfg.grupoAbFe.id) return cfg;
  if (!cxWhatsLigado(env)) return cfg;
  if (!(cfg.buscaAbFeEm && Date.now() - msDe(cfg.buscaAbFeEm) < 10 * 60000)) {
    cfg.buscaAbFeEm = agora();
    try {
      const r = await fetch(cxGreenUrl(env, "getContacts"));
      const l = r.ok ? await r.json().catch(() => []) : [];
      const sem = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const g = (Array.isArray(l) ? l : []).find((c) => c && String(c.id || "").endsWith("@g.us") && /ze\s*delivery\s*\/\s*ifood/.test(sem(c.name || c.contactName)));
      if (g) cfg.grupoAbFe = { id: String(g.id), nome: String(g.name || g.contactName || "Zé Delivery / Ifood").slice(0, 80), auto: true };
    } catch (e) {}
    await db.batch([sqlMeta(db, "caixa_whats", cfg)]);
  }
  return cfg;
}
async function cxGrupoAbFe(db, env, cfg0) {
  const cfg = await cxAcharGrupoAbFe(db, env, cfg0);
  if (cfg.grupoAbFe && cfg.grupoAbFe.id) return { cfg, grupo: cfg.grupoAbFe, envW: env };
  const c2 = await cxAcharGrupo(db, env, cfg);
  return { cfg: c2, grupo: c2.grupo || null, envW: env };
}
// v2026.12.17f: ABERTURA SOZINHA. No horário de abrir (ter–sex 10h, seg 18h, sáb/dom 9h; até 3 h depois) o site manda no grupo
// CAIXA "Abrir o caixa com R$ X" (X = gaveta contada no último fechamento). Roda quando qualquer robô/extensão ou pessoa fala com o site
// (a extensão do iFood fala a cada minuto), no máx. 1 checagem a cada 5 min por servidor. À noite a mensagem do fechamento confere o Linx.
const CX_ABRE = [9, 18, 10, 10, 10, 10, 9]; // dom..sáb
const CX_DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
let cxAbChecado = 0;
const cxBrl = (v) => "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cxDiaTxt = (id) => {
  const [y, m, d] = id.slice(2).split("-").map(Number);
  return `${CX_DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
};
// último turno antes de "id" com a gaveta contada
async function cxUltimoFech(db, id) {
  const l = await db.prepare("SELECT id, doc FROM turnos WHERE id < ? ORDER BY id DESC LIMIT 7").bind(id).all();
  const semContar = [];
  for (const r of l.results || []) {
    let d = null;
    try {
      d = JSON.parse(r.doc);
    } catch (e) {}
    const e = (d && d.entradas) || {};
    const g = e.gaveta || {};
    if (g.contagem == null) {
      semContar.push(r.id);
      continue;
    }
    const ops = (e.linx && e.linx.operadores) || [];
    return { id: r.id, semContar, contado: Number(g.contagem), por: (e.caixaFechadoPor && e.caixaFechadoPor.por) || (ops.length ? ops[ops.length - 1].operador : "") || "" };
  }
  return null;
}
function cxTextoAbertura(id, f, ontem) {
  const l = [`🔓 *Abertura do caixa · ${cxDiaTxt(id)}*`];
  // v2026.12.21a: caixa de ontem sem fechamento no Linx = o Linx junta os 2 dias e nada bate à noite
  if (ontem && ontem.semTurno) {
    l.push(`⛔ *ANTES DA 1ª VENDA:* o caixa de ${cxDiaTxt(ontem.id)} não aparece fechado.`, "👉 Feche esse caixa no PDV e abra um caixa novo. Se não fizer, as vendas de hoje entram no caixa de ontem.", "");
  }
  if (f) {
    l.push(`💵 Abrir com: *${cxBrl(f.contado)}*`);
    l.push(`   (contado no fechamento de ${cxDiaTxt(f.id)}${f.por ? " · " + f.por : ""})`);
    l.push(`👉 Lance ${cxBrl(f.contado)} como troco inicial (suprimento) no Linx.`);
  } else {
    l.push("⚠️ O último fechamento não está registrado no site.", "👉 Conte a gaveta e lance o valor como troco inicial (suprimento) no Linx.");
  }
  return l.join("\n");
}
// v2026.12.29g: COM QUANTO O CAIXA ABRIU, lido no Linx com o caixa ainda aberto (o suprimento da abertura já aparece no relatório).
// O site chama o mesmo robô do botão "Puxar do Linx" depois da hora de abrir, até achar o valor. O robô não mudou.
const cxHoraAbre = (dia) => CX_ABRE[new Date(dia + "T12:00:00Z").getUTCDay()];
// leitura do próprio dia até 4 h depois de abrir: o caixa ainda está aberto
const cxLeituraCedo = (lidoEm, dia) => String(lidoEm || "").slice(0, 10) === dia && Number(String(lidoEm).slice(11, 13)) < cxHoraAbre(dia) + 4;
function cxAbriuLinx(lx, dia) {
  const br = dia.split("-").reverse().join("/");
  const l = (lx.suprimentos || []).filter((x) => x.valor != null && x.quando.startsWith(br)).sort((a, b) => (a.quando < b.quando ? -1 : 1));
  const s = l[0];
  if (!s && (lx.suprimento == null || lx.semTurno)) return null;
  return { contado: s ? s.valor : lx.suprimento, por: s ? s.operador : "", hora: s ? s.quando.slice(11, 16) : "", em: new Date(msDe(lx.lidoEm)).toISOString(), fonte: "linx" };
}
// mexe só neste campo, e nunca troca o valor que uma pessoa digitou
async function cxGuardarAbriu(db, dia, v, extra) {
  const id = "t-" + dia;
  await gravar(db, [
    db.prepare("INSERT OR IGNORE INTO turnos VALUES (?,?,?)").bind(id, JSON.stringify({ data: dia, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } }), agora()),
    db.prepare("UPDATE turnos SET doc=json_set(doc,'$.entradas.abertura',json(?)), atualizado_em=? WHERE id=? AND COALESCE(json_extract(doc,'$.entradas.abertura.fonte'), CASE WHEN json_extract(doc,'$.entradas.abertura') IS NULL THEN 'linx' END)='linx'").bind(JSON.stringify(v), agora(), id),
    ...(extra || []),
    sqlRegistro(db, "Robô do Linx", id, "abertura do caixa lida no Linx", { valor: v.contado }),
  ]);
}
let cxLxChecado = 0;
async function cxAberturaLinx(env) {
  if (Date.now() - cxLxChecado < 3 * 60000) return;
  cxLxChecado = Date.now();
  try {
    const db = env.DB;
    if (!db) return;
    const a = agora(), dia = a.slice(0, 10), id = "t-" + dia;
    const min = Number(a.slice(11, 13)) * 60 + Number(a.slice(14, 16)) - cxHoraAbre(dia) * 60;
    if (min < 20) return;
    const li = await db.prepare("SELECT json_extract(doc,'$.status') AS st, json_extract(doc,'$.entradas.abertura') AS ab, json_extract(doc,'$.entradas.linx') AS lx FROM turnos WHERE id=?").bind(id).first();
    if (li && (li.ab || li.st === "fechado")) return;
    const lx = li && li.lx ? JSON.parse(li.lx) : null;
    const ja = lx ? cxAbriuLinx(lx, dia) : null;
    if (ja) {
      // alguém já puxou o Linx hoje: aproveita, e se foi com o caixa aberto não deixa valer como fechamento
      const cedo = cxLeituraCedo(lx.lidoEm, dia);
      return await cxGuardarAbriu(db, dia, ja, cedo ? [db.prepare("UPDATE turnos SET doc=json_set(doc,'$.entradas.linx.semTurno',json('true')) WHERE id=? AND json_extract(doc,'$.entradas.linx.lidoEm')=?").bind(id, lx.lidoEm)] : []);
    }
    if (min >= 210) return; // passou de 3h30 da abertura: fica para a leitura do fechamento
    const m = (await lerMeta(db, "caixa_ab_linx")) || {};
    const n = m.dia === dia ? m.n : 0;
    if (n >= 5 || (n && Date.now() - msDe(m.em) < 30 * 60000)) return;
    await db.batch([sqlMeta(db, "caixa_ab_linx", { dia, n: n + 1, em: a })]);
    await roboDisparar(db, env, "abertura automática", { dia }, true);
  } catch (e) {}
}
async function cxAberturaAuto(env) {
  try {
    if (Date.now() - cxAbChecado < 5 * 60000) return;
    cxAbChecado = Date.now();
    const db = env.DB;
    if (!db || !cxWhatsLigado(env)) return;
    const a = agora();
    const id = "t-" + a.slice(0, 10);
    const [y, m, d] = a.slice(0, 10).split("-").map(Number);
    const abre = CX_ABRE[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    const h = Number(a.slice(11, 13));
    if (h < abre || h >= abre + 3) return;
    const cfg0 = (await lerMeta(db, "caixa_whats")) || {};
    if ((cfg0.envios || {})[id + "|abertura"]) return;
    const { cfg, grupo, envW } = await cxGrupoAbFe(db, env, cfg0);
    if (!grupo || !grupo.id) return;
    let ontem = null;
    try {
      const [yy, mm, dd] = id.slice(2).split("-").map(Number);
      const oid = "t-" + new Date(Date.UTC(yy, mm - 1, dd - 1)).toISOString().slice(0, 10);
      const ro = await db.prepare("SELECT doc FROM turnos WHERE id = ?").bind(oid).first();
      const lx = ro && ro.doc ? ((JSON.parse(ro.doc).entradas || {}).linx || null) : null;
      if (lx && lx.semTurno) ontem = { id: oid, semTurno: true };
    } catch (e) {}
    const texto = cxTextoAbertura(id, await cxUltimoFech(db, id), ontem);
    const r = await fetch(cxGreenUrl(envW, "sendMessage"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: grupo.id, message: texto }) });
    if (!r.ok) return;
    cfg.envios = cfg.envios || {};
    cfg.envios[id + "|abertura"] = { em: agora(), por: "site", auto: true, texto };
    await db.batch([sqlMeta(db, "caixa_whats", cfg), sqlRegistro(db, "site", id, "enviou a abertura do caixa no WhatsApp (sozinho)", null)]);
  } catch (e) {}
}
// ---- v2027.01.02f (Tálisson, 02/01): aviso do fechamento e da abertura do caixa SÓ para Tálisson, Keoma e Moacir.
// Vai na notificação dos aparelhos deles (tela Notificações) e, para quem tiver número salvo, no WhatsApp particular.
// As mensagens dos grupos não mudam.
const CXA_NOMES = ["talisson", "keoma", "moacir"];
// a lista nasce pelos nomes (primeiro nome exato: "Tallyson" é outra pessoa) e fica guardada pelo número do cadastro
async function cxaQuem(db) {
  let ids = await lerMeta(db, "caixa_aviso_quem");
  const l = (await db.prepare("SELECT id, nome, ativo FROM funcionarios").all()).results || [];
  if (!Array.isArray(ids)) {
    ids = CXA_NOMES.map((n) => l.filter((f) => f.ativo && semAcento(f.nome).split(/\s+/)[0] === n)).filter((x) => x.length === 1).map((x) => x[0].id);
    if (ids.length === CXA_NOMES.length) await sqlMeta(db, "caixa_aviso_quem", ids).run();
  }
  return ids.map((i) => l.find((f) => f.id === i && f.ativo)).filter(Boolean).map((f) => ({ id: f.id, nome: f.nome }));
}
async function cxaMandar(env, origem, titulo, linhas, url) {
  const db = env.DB;
  const quem = await cxaQuem(db);
  if (!quem.length) return;
  const ids = quem.map((f) => f.id);
  const [zap, ap] = await Promise.all([lerMeta(db, "caixa_aviso_zap"), db.prepare(`SELECT * FROM pix_push WHERE func_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()]);
  const vao = (ap.results || []).filter((s) => !String(s.nao || "").split(",").includes("caixa"));
  const chaves = vao.length ? await pixChavesPush(db) : null;
  await Promise.allSettled([
    ...vao.map(async (s) => {
      const r = await pixPushUm(chaves, origem, s, { titulo, texto: linhas.join("\n"), url });
      if (r.status === 404 || r.status === 410) await db.prepare("DELETE FROM pix_push WHERE endpoint=?").bind(s.endpoint).run();
    }),
    ...(cxWhatsLigado(env) ? ids.filter((i) => zap && zap[i]).map((i) => pixWhats(env, zap[i], `*${titulo}*\n${linhas.join("\n")}`)) : []),
  ]);
}
// só o primeiro servidor que grava este conteúdo manda; devolve o que tinha sido avisado antes (null = não mandar)
async function cxaVez(db, chave, v) {
  const antes = (await lerMeta(db, chave)) || {};
  const g = await db.prepare("INSERT INTO meta (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor WHERE valor<>excluded.valor").bind(chave, JSON.stringify(v)).run();
  return g.meta && g.meta.changes ? antes : null;
}
const cxaDia = (id) => cxDiaTxt(id).replace(/^./, (c) => c.toLowerCase());
const cxaNome = (n) => String(n || "").toLowerCase().replace(/(^|\s)(?!d[aeo]s?\s)\S/g, (x) => x.toUpperCase()).trim();
const cxaDif = (v) => `${v > 0 ? "sobra" : "falta"} ${cxBrl(Math.abs(v))}`;
const CXA_ONDE = { gaveta: "no dinheiro", ze: "no Zé", maq: "nas maquininhas", balcao: "no balcão" };
// o que a tela calculou na hora de fechar (a conta inteira do turno mora na tela): só números e textos curtos
function cxaLimpa(a) {
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? r2(v) : null);
  const x = a && typeof a === "object" ? a : {};
  return {
    vendas: n(x.vendas),
    semBalcao: !!x.semBalcao,
    doisDias: !!x.doisDias,
    dif: (Array.isArray(x.dif) ? x.dif : []).slice(0, 4).filter((d) => d && CXA_ONDE[d.k] && n(d.v)).map((d) => ({ k: d.k, v: n(d.v), mot: String(d.mot || "").replace(/\s+/g, " ").trim().slice(0, 80) })),
  };
}
const CXA_CAIU = /cancel|devolv|estorn|recus|rejeit|n[ãa]o entreg|expirad|desconsiderad/i;
// cancelados e descontos do turno. O Linx só informa o valor do dia (sem quantidade nem quem fez)
function cxaCancDesc(doc, app, dia) {
  const e = doc.entradas || {}, lx = e.linx || null;
  const soma = (l, f) => r2(l.reduce((a, p) => a + (Number(f(p)) || 0), 0));
  const canc = [];
  const ze = (doc.pedidos || []).filter((p) => p && (p.x || CXA_CAIU.test(p.st || "")));
  if (ze.length) canc.push(`${ze.length} no Zé (${cxBrl(soma(ze, (p) => p.t))})`);
  const ifd = (doc.ifoodPedidos || []).filter((p) => p && p.cancel);
  if (ifd.length) canc.push(`${ifd.length} no iFood (${cxBrl(soma(ifd, (p) => p.pg ?? p.v))})`);
  const ap = (app && app.cancelados) || [];
  if (ap.length) {
    const por = [...new Set(ap.map((x) => (/O cliente cancelou/.test(x.porque) ? "pelo cliente" : (/Cancelado por (.+)$/.exec(x.porque) || [])[1] ? "por " + /Cancelado por (.+)$/.exec(x.porque)[1] : "")).filter(Boolean))];
    canc.push(`${ap.length} no nosso app (${cxBrl(soma(ap, (x) => x.total))}${por.length ? ", " + por.slice(0, 3).join(" e ") : ""})`);
  }
  const leu = lx && lx.lidoEm && !cxLeituraCedo(lx.lidoEm, dia), rd = (leu && lx.extras && lx.extras.resumoDia) || null;
  const cLx = rd && rd.cancelamentos != null ? Number(rd.cancelamentos) : null;
  if (cLx) canc.push(`${cxBrl(cLx)} no Linx`);
  const bal = e.balcao || {};
  const desc = bal.descontos != null ? Number(bal.descontos) : leu && lx.descontos != null ? Number(lx.descontos) : null;
  return [
    `Cancelados: ${canc.length ? canc.join(", ") : cLx == null ? "nenhum no Zé e no iFood" : "nenhum"}${cLx == null ? " (Linx sem leitura)" : ""}`,
    `Descontos no Linx: ${desc == null ? "sem leitura" : desc ? cxBrl(desc) : "nenhum"}`,
  ];
}
function cxaTextoFech(id, doc, a, app, corrigido) {
  const e = doc.entradas || {}, g = e.gaveta || {};
  const contou = g.contagem != null, falta = !contou || a.semBalcao || a.doisDias;
  // a maior diferença vai no título; as outras, na linha de baixo
  const d = [...a.dif].sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  const titulo = `Caixa fechado${corrigido ? " de novo" : ""}: ${d.length ? `${cxaDif(d[0].v)} ${CXA_ONDE[d[0].k]}` : falta ? "faltou conferir" : "tudo certo"}`;
  const em = String(doc.fechadoEm || "");
  const l = [`${cxDiaTxt(id)}, fechado às ${em.slice(11, 16)} por ${doc.fechadoPor || "alguém"}`];
  l.push(contou ? `Dinheiro na gaveta: ${cxBrl(g.contagem)}` : "A gaveta não foi contada");
  if (d.length) l.push(...d.map((x) => `Diferença: ${cxaDif(x.v)} ${CXA_ONDE[x.k]}${x.mot ? ` (${x.mot})` : ""}`));
  if (a.doisDias) l.push("O Linx juntou dois dias, a diferença não foi conferida");
  if (a.vendas != null) l.push(`Vendas do dia: ${cxBrl(a.vendas)}${a.semBalcao ? " (sem o balcão, o Linx não foi lido)" : ""}`);
  l.push(...cxaCancDesc(doc, app, id.slice(2)));
  return { titulo, linhas: l };
}
async function cxaFechou(env, origem, f) {
  const db = env.DB;
  const app = await vvLerApp(db, f.id.slice(2));
  const a = f.aviso ? cxaLimpa(f.aviso) : { vendas: null, dif: [], semBalcao: true };
  const t = (c) => cxaTextoFech(f.id, f.doc, a, app, c);
  // reabriu e fechou sem mudar nada: não repete (a hora e quem fechou não contam como mudança)
  const antes = await cxaVez(db, "caixa_aviso_fe", { id: f.id, x: JSON.stringify([t(false).titulo, t(false).linhas.slice(1)]) });
  if (!antes) return;
  const m = t(antes.id === f.id);
  await cxaMandar(env, origem, m.titulo, m.linhas, "/#turno-" + f.id.slice(2));
}
// ABERTURA: o valor chega do Linx (cxAberturaLinx) ou digitado por alguém. Confere com a gaveta contada no último fechamento, centavo por centavo.
function cxaTextoAbertura(id, ab, f, corrigido) {
  const hora = ab && (ab.hora || (ab.em ? new Date(Date.parse(ab.em) - 3 * 3600000).toISOString().slice(11, 16) : ""));
  const por = ab && cxaNome(ab.por);
  const fl = f ? `Fechou ${cxaDia(f.id)} com ${cxBrl(f.contado)}` : "Não achei o fechamento anterior para comparar";
  const sem = f && f.semContar.length ? [`Gaveta não contada em: ${f.semContar.map(cxaDia).reverse().join(", ")}`] : [];
  if (!ab) return { titulo: "Abertura do caixa: não consegui conferir", linhas: ["O Linx ainda não mostrou com quanto o caixa abriu hoje", fl, ...sem] };
  const abriu = `Abriu ${cxaDia(id)}${hora ? ` às ${hora}` : ""} com ${cxBrl(ab.contado)}${por ? `, por ${por}` : ""}`;
  const d = f ? r2(ab.contado - f.contado) : null, c = corrigido ? " (corrigido)" : "";
  if (d == null) return { titulo: `Caixa aberto com ${cxBrl(ab.contado)}${c}`, linhas: [abriu, fl] };
  if (!d) return { titulo: `Caixa aberto: igual ao fechamento${c}`, linhas: [abriu, fl, ...sem] };
  return { titulo: `⚠️ ATENÇÃO: caixa abriu com ${cxBrl(Math.abs(d))} a ${d > 0 ? "mais" : "menos"}${c}`, linhas: [fl, abriu, `Diferença: ${cxaDif(d)}`, ...sem, ...(ab.obs ? [`Observação: ${String(ab.obs).slice(0, 120)}`] : [])] };
}
let cxaChecado = 0;
async function cxaAbertura(env, origem) {
  cxaChecado = Date.now();
  try {
    const db = env.DB;
    if (!db) return;
    const a = agora(), dia = a.slice(0, 10), id = "t-" + dia;
    const min = Number(a.slice(11, 13)) * 60 + Number(a.slice(14, 16)) - cxHoraAbre(dia) * 60;
    if (min < -60) return; // pode abrir um pouco antes da hora
    const li = await db.prepare("SELECT json_extract(doc,'$.entradas.abertura') AS ab FROM turnos WHERE id=?").bind(id).first();
    let ab = li && li.ab ? JSON.parse(li.ab) : null;
    if (ab && ab.contado == null) ab = null;
    // o site tenta ler no Linx até 3h30 depois de abrir; passou disso sem valor, avisa uma vez
    if (!ab && min < 240) return;
    const ja = (await lerMeta(db, "caixa_aviso_ab")) || {};
    if (ja.id === id && (ab ? ja.v === Number(ab.contado) : true)) return;
    const f = await cxUltimoFech(db, id);
    const antes = await cxaVez(db, "caixa_aviso_ab", { id, v: ab ? Number(ab.contado) : null });
    if (!antes) return;
    const m = cxaTextoAbertura(id, ab, f, antes.id === id && antes.v != null);
    await cxaMandar(env, origem, m.titulo, m.linhas, "/#inicio");
  } catch (e) {
    console.log("aviso da abertura:", String((e && e.message) || e).slice(0, 200));
  }
}
async function cxWhatsApi(db, env, sessao, metodo, caminho, corpo) {
  if (metodo === "GET" && caminho === "/api/caixa-whats") {
    const { cfg, grupo } = await cxGrupoAbFe(db, env, (await lerMeta(db, "caixa_whats")) || {});
    return { ligado: cxWhatsLigado(env), grupo: grupo || null, grupoCaixa: cfg.grupo || null, envios: cfg.envios || {} };
  }
  if (metodo === "GET" && caminho === "/api/caixa-whats/abertura") {
    const a = agora();
    const id = "t-" + a.slice(0, 10);
    return { id, texto: cxTextoAbertura(id, await cxUltimoFech(db, id)) };
  }
  if (!cxWhatsLigado(env)) throw new Erro(400, "o WhatsApp ainda não foi configurado no Cloudflare (GREEN_ID_INSTANCE e GREEN_TOKEN)");
  if (metodo === "GET" && caminho === "/api/caixa-whats/grupos") {
    const r = await fetch(cxGreenUrl(env, "getContacts"));
    if (!r.ok) throw new Erro(502, "a Green API respondeu " + r.status);
    const l = await r.json().catch(() => []);
    return {
      grupos: (Array.isArray(l) ? l : [])
        .filter((c) => c && String(c.id || "").endsWith("@g.us"))
        .map((c) => ({ id: String(c.id), nome: String(c.name || c.contactName || c.id).slice(0, 80) }))
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    };
  }
  if (metodo === "POST" && caminho === "/api/caixa-whats/grupo") {
    const d = await corpo();
    const id = String(d.id || "").trim();
    if (!/^[\d-]+@g\.us$/.test(id)) throw new Erro(400, "grupo inválido");
    const cfg = (await lerMeta(db, "caixa_whats")) || {};
    cfg.grupo = { id, nome: String(d.nome || "").slice(0, 80) };
    await db.batch([sqlMeta(db, "caixa_whats", cfg), sqlRegistro(db, sessao.nome, null, "escolheu o grupo do WhatsApp do caixa", { nome: cfg.grupo.nome })]);
    return { ok: true, grupo: cfg.grupo };
  }
  if (metodo === "POST" && caminho === "/api/caixa-whats/enviar") {
    const d = await corpo();
    const tipo = String(d.tipo || "");
    if (!["abertura", "fechamento", "teste"].includes(tipo)) throw new Erro(400, "tipo inválido");
    const turno = String(d.turno || "");
    if (tipo !== "teste" && !/^t-\d{4}-\d{2}-\d{2}$/.test(turno)) throw new Erro(400, "turno inválido");
    const texto = String(d.texto || "").trim().slice(0, 6000);
    if (!texto) throw new Erro(400, "mensagem vazia");
    let { cfg, grupo, envW } = await cxGrupoAbFe(db, env, (await lerMeta(db, "caixa_whats")) || {});
    if (!grupo || !grupo.id) throw new Erro(400, "não achei o grupo Zé Delivery / Ifood nem o CAIXA no WhatsApp: o número da Green API precisa estar no grupo");
    cfg.envios = cfg.envios || {};
    const chave = turno + "|" + tipo;
    // automático só sai uma vez por turno; o botão pode mandar de novo
    if (d.auto && cfg.envios[chave]) return { ok: true, ja: true, envio: cfg.envios[chave] };
    // v2026.12.23a: o resumo do FECHAMENTO vai para 2 grupos: o dos superiores ("Zé Delivery / Ifood", e o CAIXA,
    // os dois pelo número da loja. Abertura e teste continuam num grupo só.
    const destinos = [{ grupo, envW }];
    if (tipo === "fechamento") {
      cfg = await cxAcharGrupo(db, env, cfg);
      if (cfg.grupo && cfg.grupo.id && cfg.grupo.id !== grupo.id) destinos.push({ grupo: cfg.grupo, envW: env });
    }
    const falhou = [];
    for (const dst of destinos) {
      const r = await fetch(cxGreenUrl(dst.envW, "sendMessage"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: dst.grupo.id, message: texto }),
      });
      if (!r.ok) falhou.push((dst.grupo.nome || "grupo") + " (Green API " + r.status + ")");
    }
    if (falhou.length === destinos.length) throw new Erro(502, "o WhatsApp não aceitou a mensagem: " + falhou.join(", "));
    if (tipo === "teste") return { ok: true };
    const envio = { em: agora(), por: sessao.nome, auto: !!d.auto, texto: texto.slice(0, 1500), grupos: destinos.map((x) => x.grupo.nome || ""), falhou };
    cfg.envios[chave] = envio;
    // guarda só os últimos 60 envios
    const ks = Object.keys(cfg.envios).sort();
    for (const k of ks.slice(0, Math.max(0, ks.length - 60))) delete cfg.envios[k];
    await db.batch([sqlMeta(db, "caixa_whats", cfg), sqlRegistro(db, sessao.nome, turno, tipo === "abertura" ? "enviou a abertura do caixa no WhatsApp" : "enviou o fechamento do caixa no WhatsApp", { auto: !!d.auto })]);
    return { ok: true, envio };
  }
  throw new Erro(404, "endereço não encontrado");
}
// v2027.01.01e: a extensão do iFood sem código se liga sozinha com QUALQUER pessoa logada (antes só com administrador, e no
// computador da loja quase sempre é a equipe). O código só vale nas rotas da extensão; ficam valendo os 12 últimos.
async function ifoodExtLigar(db, sessao) {
  const codigo = "if-" + tokenNovo();
  const antes = (await lerMeta(db, "ext_ifood_codigo")) || {};
  const auto = [...(antes.auto || []), { resumo: await resumoCodigo(codigo), em: agora(), por: sessao.nome }].slice(-12);
  await db.batch([sqlMeta(db, "ext_ifood_codigo", { ...antes, auto }), sqlRegistro(db, sessao.nome, null, "ligou a extensão do iFood ao site", {})]);
  return { codigo };
}
async function vigiaApi(db, env, sessao, metodo, caminho, corpo) {
  exigirAdmin(sessao);
  if (metodo === "GET" && caminho === "/api/vigia") {
    const est = (await vigiaChecar(db, env)) || (await vigiaEstado(db));
    const av = (await lerMeta(db, "vigia_aviso")) || {};
    return { ...est, whats: { ligado: vigiaWhatsLigado(env), ultimoEnvio: av.ultimoEnvio || null, erro: av.erro || null, erroEm: av.erroEm || null } };
  }
  if (metodo === "POST" && caminho === "/api/vigia/codigo-ifood") { // v2026.12.29j (vigiaApi já exige administrador)
    // pedido pela própria extensão (telas abertas antes da 01e): soma aos que já valem. Gerado à mão: desliga todos os anteriores
    if ((await corpo().catch(() => ({}))).auto === true) return ifoodExtLigar(db, sessao);
    const codigo = "if-" + tokenNovo();
    await db.batch([sqlMeta(db, "ext_ifood_codigo", { resumo: await resumoCodigo(codigo), em: agora(), por: sessao.nome }), sqlRegistro(db, sessao.nome, null, "gerou código da extensão do iFood", {})]);
    return { codigo };
  }
  if (metodo === "POST" && caminho === "/api/vigia/silenciar") {
    const d = await corpo();
    const id = String(d.id || "");
    if (!VIGIA_ROBOS.some((r) => r.id === id)) throw new Erro(400, "robô desconhecido");
    const cfg = (await lerMeta(db, "vigia_config")) || {};
    cfg.silencio = { ...(cfg.silencio || {}), [id]: !!d.silenciar };
    await db.batch([sqlMeta(db, "vigia_config", cfg), sqlRegistro(db, sessao.nome, null, d.silenciar ? "silenciou robô no vigia" : "voltou a vigiar robô", { id })]);
    return { ok: true };
  }
  if (metodo === "POST" && caminho === "/api/vigia/teste") {
    if (!vigiaWhatsLigado(env)) throw new Erro(400, "o WhatsApp do vigia ainda não foi configurado no Cloudflare (GREEN_ID_INSTANCE, GREEN_TOKEN e VIGIA_WHATS)");
    try {
      await vigiaMandarWhats(env, "✅ Teste do vigia dos robôs – Sertão Beer. Se um robô parar, o aviso chega aqui.");
    } catch (e) {
      throw new Erro(502, "o WhatsApp não aceitou a mensagem: " + ((e && e.message) || e));
    }
    return { ok: true };
  }
  throw new Erro(404, "endereço não encontrado");
}
// robôs sem outra rota (ex.: robô de pedidos do PC da loja) avisam que estão vivos
async function roboPulso(db, env, req, d) {
  exigirRobo(env, req);
  const id = String((d && d.robo) || "");
  if (!["pedidos"].includes(id)) throw new Erro(400, "robô desconhecido");
  await vigiaMarcar(db, id);
  return { ok: true };
}
// ------------------------------------------------------------ v2026.12.14p: botão "Buscar pedidos agora"
// Zé: o site busca direto no Seu Zé, pela mesma "porta" que a página Histórico de pedidos usa
// (seller-api.ze.delivery/graphql), com o login guardado como SEGREDO no Cloudflare (ZE_USUARIO e ZE_SENHA).
// A senha nunca vai para o navegador de ninguém nem aparece no site. Só LÊ: não aceita, não cancela, não muda nada.
// iFood: o login pede código, então quem lê é a extensão do iFood (navegador já logado): o site deixa um pedido,
// a extensão vê em até 1 minuto, abre a página Pedidos do portal, copia a lista e manda para cá.
const ZE_API = "https://seller-api.ze.delivery/graphql";
const ZE_LOGIN = "mutation sellerLogin($username: String!, $password: String!) { login(username: $username, password: $password) { accessToken } }";
// v2026.12.15: igual à consulta que o próprio portal do Zé usa (copiada do código do portal)
const ZE_HIST = `query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput! $search: OrderHistorySearchInput $filter: OrderHistoryFilterInput) {
  orderHistory(pagination: $pagination period: $period search: $search filter: $filter) {
    id number date customer { name } delivery { type deliveryDate { startDate endDate } } payment { type }
    charging { coupon { code } discount total } rating { value } status courierEmail } }`;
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

// forma de pagamento do Zé → código do site; null = não reconhecida (aí o site NÃO importa, para não estragar a conta)
function zePagamento(tipo) {
  const t = String(tipo || "").toUpperCase();
  if (ZE_PAGAMENTO[t]) return ZE_PAGAMENTO[t];
  if (/PIX/.test(t)) return "pix";
  if (/NU ?PAY|NUBANK/.test(t)) return "nubank";
  if (/ONLINE|IN_APP|APP_PAYMENT/.test(t)) return "credito_online";
  if (/CASH|DINHEIRO|MONEY/.test(t)) return "dinheiro";
  if (/DEBIT|CREDIT|CARD|CART/.test(t)) return "cartao";
  return null;
}
async function zeChamar(query, variables, token, cookies) {
  const cab = { "Content-Type": "application/json", Accept: "application/json", Origin: "https://seu.ze.delivery", Referer: "https://seu.ze.delivery/", withcredentials: "true" };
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
  // algumas recusas vêm dentro de "data", com "errors" vazio (ex.: "Alias disabled")
  if (j.data && j.data.error) throw new Erro(502, "o Seu Zé recusou: " + String(j.data.error.message || JSON.stringify(j.data.error)).slice(0, 200));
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
// v2026.12.15: se o Zé mandar "payment.type" vazio (aconteceu com os pedidos do turno recém-fechado), procura a forma
// de pagamento em outros campos do mesmo pedido; só aceita valor que o site reconhece
function zeAchaPagamento(o) {
  // o Zé manda "payment" como LISTA: [{"type":"CREDIT_CARD"}] (pagamento dividido tem mais de um item)
  const itens = Array.isArray(o.payment) ? o.payment : o.payment ? [o.payment] : [];
  const tipos = itens.map((x) => (x && typeof x === "object" ? x.type : x)).filter((t) => typeof t === "string" && t);
  const codigos = [...new Set(tipos.map((t) => zePagamento(t)))];
  if (tipos.length) {
    // mais de uma forma diferente (pagamento dividido) ou forma desconhecida: não decide por conta própria
    if (codigos.length === 1 && codigos[0]) return { p: codigos[0], pgBruto: tipos.join("+").slice(0, 40) };
    return { p: null, pgBruto: tipos.join("+").slice(0, 40) };
  }
  // sem "type": procura em outros campos do pedido; só aceita valor que o site reconhece
  for (const [k, v] of Object.entries(o)) {
    if (k === "payment" || !/pay|pagam|forma|method|metodo/i.test(k) || typeof v !== "string" || !v) continue;
    const c = zePagamento(v);
    if (c) return { p: c, pgBruto: v.slice(0, 40) };
  }
  return { p: null, pgBruto: "(vazio)" };
}
function zeParaSite(o) {
  const n = String(o.number || "").replace(/\D/g, "");
  const dt = zeHoraLocal(o.date);
  const total = Number(o.charging && o.charging.total);
  if (!n || !dt || !Number.isFinite(total)) return null;
  const v = Math.round(total * 100) / 100;
  return {
    n, dt, _num: String(o.number || ""), _pg: JSON.stringify(o.payment === undefined ? "(sem campo)" : o.payment).slice(0, 80),
    e: String(o.courierEmail || "").trim(),
    ...zeAchaPagamento(o),
    s: v, d: 0, f: 0, t: v,
    st: ZE_SITUACAO[o.status] || String(o.status || "Sem situação (confira no portal)"),
    en: ZE_ENTREGA[o.delivery && o.delivery.type] || "",
    cl: String((o.customer && o.customer.name) || "").slice(0, 60),
  };
}
// todos os pedidos do turno (dia D 06:00 até D+1 05:59, horário de Brasília)
// "vivo" (painel): usa o login que já está aberto e só a lista de pedidos, sem as tentativas e diagnósticos do botão
// "dia" (alimentar o turno): o mesmo login aberto, mas pergunta também a forma de pagamento que faltar
async function zeBuscarPedidos(env, dia, vivo, comForma) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ""))) throw new Erro(400, "dia inválido");
  const usuario = String(env.ZE_USUARIO || "").trim();
  const senha = String(env.ZE_SENHA || "").trim();
  if (!usuario || !senha) throw new Erro(400, "falta guardar o login do Seu Zé no Cloudflare (segredos ZE_USUARIO e ZE_SENHA). Peça ao administrador.");
  const cookies = [];
  let token = null;
  if (!vivo) {
    const login = await zeChamar(ZE_LOGIN, { username: usuario, password: senha }, null, cookies);
    token = login.login && login.login.accessToken;
    if (!token) throw new Erro(502, "o Seu Zé não aceitou o login guardado no Cloudflare (confira ZE_USUARIO e ZE_SENHA)");
    cookies.push("seu_ze_access_token=" + token); // o portal manda o login também em cookie (v2026.12.15c)
  }
  const chamar = vivo ? (q, v) => zvChamar(env, q, v) : (q, v) => zeChamar(q, v, token, cookies);
  const ini = Date.parse(`${dia}T06:00:00-03:00`);
  // período no mesmo formato do robô dos motoboys, que funciona: data e hora com o fuso de Brasília (-03:00)
  const diaSeg = new Date(ini + 24 * 3600000).toISOString().slice(0, 10);
  const period = { start: `${dia}T06:00:00-03:00`, end: `${diaSeg}T05:59:59.999000-03:00` };
  const POR = 50;
  // lê todas as páginas de um período; se o Zé não mandar nada com datas, tenta com data+hora (como a página do portal)
  const crus = new Map(); // como o Zé mandou, para o aviso de cancelado
  const lerPeriodo = async (periodo, consulta = ZE_HIST) => {
    const vistos = new Map();
    let lidos = 0, exemploData = null;
    // v2026.12.29i: no botão, pede 4 páginas de cada vez (dia cheio cai de vários segundos para poucos); a ordem de leitura é a mesma
    const JUNTAS = vivo ? 1 : 4;
    let fila = [];
    for (let pagina = 1; pagina <= 60; pagina++) {
      if (!fila.length) {
        const pedir = (n) => chamar(consulta, { pagination: { page: n, perPage: POR }, period: periodo });
        // a 1ª vai sozinha: dia pequeno não gasta chamada à toa
        const quantas = pagina === 1 ? 1 : Math.min(JUNTAS, 61 - pagina);
        fila = await Promise.all(Array.from({ length: quantas }, (_, k) => pedir(pagina + k).catch(() => pedir(pagina + k)).catch((erro) => ({ erro }))));
      }
      const resp = fila.shift();
      if (resp.erro) throw resp.erro; // só vale se a leitura chegou nesta página (as adiantadas podem passar do fim)
      const lote = resp.orderHistory || [];
      const antes = vistos.size;
      lidos += lote.length;
      if (lote[0] && exemploData == null) exemploData = String(lote[0].date).slice(0, 40);
      for (const o of lote) {
        const p = zeParaSite(o);
        if (p) vistos.set(p.n, p), crus.set(p.n, o);
      }
      if (!lote.length || vistos.size === antes) break; // para só quando a página vem vazia ou repetida (o Zé pode entregar menos de 50 por página)
    }
    return { vistos, lidos, exemploData };
  };
  let lido = await lerPeriodo(period);
  // nada? tenta os outros formatos de período (UTC e só a data)
  for (const outro of [{ start: new Date(ini).toISOString(), end: new Date(ini + 24 * 3600000 - 1000).toISOString() }, { start: dia, end: new Date(ini + 48 * 3600000).toISOString().slice(0, 10) }]) {
    if (lido.lidos || vivo) break;
    const l2 = await lerPeriodo(outro).catch(() => null);
    if (l2 && l2.lidos) { lido = l2; period.start = outro.start; period.end = outro.end; }
  }
  const { vistos, lidos, exemploData } = lido;
  // v2026.12.15: pedido sem forma de pagamento na lista? pergunta o detalhe do pedido (mesma consulta que o portal usa
  // ao abrir um pedido), em lotes de 40 pedidos por chamada
  let diagPag = null;
  const faltam = () => [...vistos.values()].filter((p) => !p.p);
  if ((!vivo || comForma) && vistos.size && faltam().length) {
    diagPag = { semPagamentoNaLista: faltam().length, achadosNoDetalhe: 0, amostraLista: [...new Set(faltam().slice(0, 5).map((p) => p._pg))] };
    try {
      const lista = faltam().slice(0, 240);
      for (let k = 0; k < lista.length; k += 40) {
        const lote = lista.slice(k, k + 40);
        const corpo = lote.map((p, n) => `a${n}: sellerOrderDetail(number: ${JSON.stringify(p._num || p.n)}) { payment { type } }`).join(" ");
        const r = await chamar(`query { ${corpo} }`, {});
        if (k === 0) diagPag.amostraDetalhe = JSON.stringify(r.a0 === undefined ? "(sem resposta)" : r.a0).slice(0, 80);
        lote.forEach((p, n) => {
          const d = r["a" + n];
          const r2 = d ? zeAchaPagamento(d) : null;
          if (r2 && r2.pgBruto !== "(vazio)") {
            p.pgBruto = r2.pgBruto;
            if (r2.p) { p.p = r2.p; diagPag.achadosNoDetalhe++; }
          }
        });
      }
    } catch (e) { diagPag.erro = String((e && e.message) || e).slice(0, 200); }
  }
  // nada em nenhum formato: diagnóstico curto para o Claude (a loja tem pedidos abertos agora? e nos últimos 7 dias?)
  let diag = null;
  if (!lidos && !vivo) {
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
  // formas de pagamento que vieram do Zé (para conferir) e as que o site não conhece
  const tipos = {};
  for (const p of pedidos) tipos[p.pgBruto] = (tipos[p.pgBruto] || 0) + 1;
  const desconhecidos = [...new Set(pedidos.filter((p) => !p.p).map((p) => p.pgBruto))];
  for (const p of pedidos) { delete p.pgBruto; delete p._num; delete p._pg; }
  await cancZe(env.DB, pedidos.map((p) => crus.get(p.n)));
  return { dia, lidos, exemploData, periodo: period, cookies: cookies.length, diag, diagPag, tipos, desconhecidos, pedidos, total: pedidos.length, entregues: pedidos.filter((p) => p.st === "Entregue").length, buscadoEm: agora() };
}

// ------------------------------------------------------------ v2027.01.02z (Tálisson, 02/01): todo pedido cancelado avisa no site (Zé, iFood e a nossa plataforma)
// O nosso já fica em vendas_montadas. Os do Zé e do iFood entram aqui quando uma leitura encontra, e a chave (z ou i + número) garante um aviso só por pedido.
// Sem cliente nem produtos do iFood: a extensão não lê dado de cliente.
let siteOrigem = "", cancTabelaOk = false;
const CANC_VALE = 12 * 3600000, CANC_TELA = 30 * 60000, CANC_ESPERA = 90000;
const CANC_ZE = {
  USER_CANCELLED: "O cliente cancelou", POC_ABANDONED: "A loja cancelou", POC_REJECT: "A loja rejeitou", POC_EXPIRED: "Expirou, a loja não aceitou a tempo", CS_CANCELLEDOC: "O Zé não diz quem cancelou",
  DM_CANCELLATION_REQUEST: "O entregador cancelou", DM_REJECT: "O entregador rejeitou", DM_EXPIRED: "Expirou, nenhum entregador aceitou", SUSPECT: "O Zé desconsiderou o pedido",
};
// destes o pedido pode voltar (outro entregador aceita): só avisa se continuar assim na leitura seguinte, um minuto e meio depois
const CANC_TALVEZ = ["DM_CANCELLATION_REQUEST", "DM_REJECT", "DM_EXPIRED", "SUSPECT"];
async function cancTabela(db) {
  if (cancTabelaOk) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS pedidos_cancelados (chave TEXT PRIMARY KEY, canal TEXT NOT NULL, numero TEXT, cliente TEXT, centavos INTEGER NOT NULL, quem TEXT, visto_ms INTEGER NOT NULL, avisou_ms INTEGER)"),
    db.prepare("CREATE INDEX IF NOT EXISTS canc_visto ON pedidos_cancelados(visto_ms)"),
    db.prepare("CREATE INDEX IF NOT EXISTS canc_avisou ON pedidos_cancelados(avisou_ms)"),
    // pedido feito antes de o aviso existir não é novidade
    db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('canc_desde', ?)").bind(JSON.stringify(Date.now())),
  ]);
  cancTabelaOk = true;
}
// lista = pedidos lidos agora: { chave, canal, numero, cliente, centavos, dt (hora do pedido, ms), quem ('' = não está cancelado), talvez }
async function cancGuardar(db, lista) {
  try {
    await cancTabela(db);
    const t = Date.now(), sei = new Map(((await db.prepare("SELECT chave, visto_ms, avisou_ms FROM pedidos_cancelados WHERE visto_ms>?").bind(t - 2 * CANC_VALE).all()).results || []).map((x) => [x.chave, x]));
    const desde = Math.max(Number(await lerMeta(db, "canc_desde")) || 0, t - CANC_VALE), novos = [];
    for (const p of lista) {
      const a = sei.get(p.chave);
      if (a && a.avisou_ms) continue;
      if (!p.quem) {
        if (a) await db.prepare("DELETE FROM pedidos_cancelados WHERE chave=? AND avisou_ms IS NULL").bind(p.chave).run();
        continue;
      }
      if (!(p.dt >= desde)) continue;
      // RETURNING: duas leituras ao mesmo tempo, só uma avisa
      if (!a) {
        const r = await db.prepare("INSERT OR IGNORE INTO pedidos_cancelados (chave, canal, numero, cliente, centavos, quem, visto_ms, avisou_ms) VALUES (?,?,?,?,?,?,?,?) RETURNING chave").bind(p.chave, p.canal, p.numero, p.cliente || "", p.centavos, p.quem, t, p.talvez ? null : t).first();
        if (r && !p.talvez) novos.push(p);
      } else if (!p.talvez || t - a.visto_ms >= CANC_ESPERA) {
        if (await db.prepare("UPDATE pedidos_cancelados SET avisou_ms=?, quem=?, centavos=? WHERE chave=? AND avisou_ms IS NULL RETURNING chave").bind(t, p.quem, p.centavos, p.chave).first()) novos.push(p);
      }
    }
    // mais de 5 de uma vez é leitura atrasada: o site mostra todos, o Windows só os 5 últimos
    for (const p of novos.slice(-5)) await pedidoPush(db, siteOrigem, { pedido: p.chave, cancelou: 1, canal: p.canal, n: p.numero, cliente: p.cliente || "", centavos: p.centavos, quem: p.quem });
  } catch (e) {
    console.log("aviso de cancelado:", String((e && e.message) || e).slice(0, 200)); // a leitura dos pedidos segue sem o aviso
  }
}
// pedidos como o Zé manda (orderHistory)
const cancZe = (db, lista) => cancGuardar(db, lista.flatMap((o) => {
  const n = String(o.number || "").replace(/\D/g, ""), dt = zeHoraLocal(o.date), st = String(o.status || "");
  if (!n || !dt) return [];
  return [{ chave: "z" + n, canal: "Zé Delivery", numero: n, cliente: String((o.customer && o.customer.name) || "").slice(0, 60), centavos: Math.round((Number(o.charging && o.charging.total) || 0) * 100), dt: msDe(dt), quem: CANC_ZE[st] || (/CANCEL|REJECT|EXPIRED|ABANDON/.test(st) ? "O Zé não diz quem cancelou" : ""), talvez: CANC_TALVEZ.includes(st) }];
}));
const cancIfood = (db, texto) => {
  let l = null;
  try { l = dcLerIfood(texto); } catch { /* lista em outro formato: sem aviso */ }
  return l && cancGuardar(db, l.map((p) => ({ chave: "i" + p.k, canal: "iFood", numero: p.n, centavos: Math.round((p.pg || p.it || 0) * 100), dt: msDe(p.dt), quem: p.cancel ? "O iFood não diz quem cancelou" : "" })));
};
// o que caiu na última meia hora, dos três lados, para o aviso do computador. "alterou" e "teste" não são cancelamento
async function cancelouAgora(db) {
  await cancTabela(db);
  const [nossos, fora] = await db.batch([
    db.prepare("SELECT id, cliente, centavos, por, mudou_em, mudou_por, papel FROM vendas_montadas INDEXED BY vendas_mudou WHERE mudou_em>=? AND status='cancelada' AND COALESCE(mudou_por,'')<>'o cliente alterou' AND COALESCE(mudou_por,'') NOT LIKE '% (alterou)' AND COALESCE(mudou_por,'') NOT LIKE '% (teste)' ORDER BY mudou_em DESC LIMIT 20").bind(depoisDe(-CANC_TELA)),
    db.prepare("SELECT chave, canal, numero, cliente, centavos, quem, avisou_ms FROM pedidos_cancelados WHERE avisou_ms>? ORDER BY avisou_ms DESC LIMIT 20").bind(Date.now() - CANC_TELA),
  ]);
  return [
    ...(nossos.results || []).map((v) => ({ em: msDe(v.mudou_em), k: v.id, n: String(v.id), canal: cancCanal(v.por), cliente: v.cliente || "", centavos: v.centavos, quem: cancQuem(v.mudou_por), ...(v.papel ? { papel: 1 } : {}) })),
    ...(fora.results || []).map((v) => ({ em: v.avisou_ms, k: v.chave, n: v.numero, canal: v.canal, cliente: v.cliente || "", centavos: v.centavos, quem: v.quem })),
  ].sort((a, b) => b.em - a.em);
}
const cancCanal = (por) => (por === "QR Code" ? "nosso app" : "Vender");
const cancQuem = (por) => (por === CLI_CANCELOU ? "O cliente cancelou" : por === "venceu sozinho" ? "Venceu, ninguém lançou em 3 horas" : "Cancelado por " + (por || "alguém da loja"));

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
// v2027.01.01u (Tálisson, 01/01): o site pede os "Em venda" de 30 em 30 min, das 8h à meia-noite. Só eles, nunca o catálogo inteiro: quem não está na
// lista está desativado. É o mesmo pedido do "Atualizar agora", então vale para a extensão que já está no computador da loja.
const IFOOD_LER_MIN = 29; // a extensão pergunta a cada 15 ou 30 s, então a leitura sai perto dos 30
async function ifoodHoraDeLer(db) {
  const h = Number(agora().slice(11, 13));
  if (h < 8) return false;
  const [lido, pediu] = [await lerMeta(db, "ifood_ativos"), await lerMeta(db, "ifood_auto_pedido")];
  const faz = (q) => !!q && Date.now() - msDe(q) < IFOOD_LER_MIN * 60000;
  if (faz(lido && lido.recebido) || faz(pediu && pediu.em)) return false;
  await db.batch([sqlMeta(db, "ifood_auto_pedido", { em: agora() })]);
  return true;
}
async function roboIfoodPedidosVer(db, env, req) {
  await exigirRoboIfood(db, env, req);
  const pedido = await lerMeta(db, "ifoodped_pedido");
  // a extensão está viva? (no máximo 1 gravação a cada 5 min)
  const visto = await lerMeta(db, "ifoodped_visto");
  if (!visto || Date.now() - msDe(visto.em) > 5 * 60000) await db.batch([sqlMeta(db, "ifoodped_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) })]);
  // v2026.12.29u: extensão 3.1 pergunta aqui a cada 30 s; assim o ligar/desligar começa logo, sem esperar os 5 min
  const lg = extDesliga(req.headers.get("x-extensao")) && (await db.prepare("SELECT id FROM ligar WHERE status='pedido' AND app='ifood' LIMIT 1").first());
  const at = extDesliga(req.headers.get("x-extensao"), 3) ? await atualAberto(db) : null;
  const produtos = (!!at && at.ifood === "pedido" && (await atualPassa(db, at, { ifood: "lendo" }))) || (extDesliga(req.headers.get("x-extensao"), 3) && (await ifoodHoraDeLer(db)));
  return { ok: true, ligar: !!lg, produtos, pedido: pedido && !pedido.atendidoEm && (Date.now() - msDe(pedido.em)) / 60000 < 10 ? pedido : null };
}
async function roboIfoodPedidosReceber(db, env, req, dados) {
  await exigirRoboIfood(db, env, req);
  const pedido = await lerMeta(db, "ifoodped_pedido");
  const pedidoEm = String(dados.pedidoEm || "").slice(0, 30);
  const marca = pedido && pedido.em === pedidoEm && !pedido.atendidoEm ? [sqlMeta(db, "ifoodped_pedido", { ...pedido, atendidoEm: agora() })] : [];
  if (dados.andamento) {
    await db.batch([...marca, sqlMeta(db, "ifoodped_andamento", { em: agora(), pedidoEm, texto: String(dados.andamento).slice(0, 200), ...(dados.login ? { login: true } : {}) })]);
    return { ok: true, cancelado: !!(pedido && pedido.em === pedidoEm && pedido.cancelado) };
  }
  if (dados.erro) {
    await db.batch([...marca, sqlMeta(db, "ifoodped_estado", { em: agora(), pedidoEm, erro: String(dados.erro).slice(0, 300) })]);
    if (pedido && pedido.em === pedidoEm && pedido.auto) await dcMarcar(db, pedido.dia, "ifood", { erro: String(dados.erro).slice(0, 200) });
    return { ok: true };
  }
  // cancelado no site ("Cancelar"): a extensão terminou depois, mas a lista não é usada
  if (pedido && pedido.em === pedidoEm && pedido.cancelado) return { ok: true, cancelado: true };
  const texto = String(dados.texto || "");
  if (texto.length < 20 || texto.length > 3000000) throw new Erro(400, "texto dos pedidos do iFood inválido");
  await cancIfood(db, texto); // v2027.01.02z
  // v2026.12.24e: leitura pedida pelo painel: guarda só a última lista, não lança nada nos turnos
  if (pedido && pedido.em === pedidoEm && pedido.auto) {
    await db.batch([
      ...marca,
      sqlMeta(db, "ifoodped_estado", { em: agora(), pedidoEm, chars: texto.length, paginas: Number(dados.paginas) || 1, auto: true }),
      sqlMeta(db, IV_CHAVE, { em: Date.now(), dia: pedido.dia, texto: texto.slice(0, 1000000) }),
    ]);
    await dcIfood(db, pedido.dia, texto).catch((e) => dcMarcar(db, pedido.dia, "ifood", { erro: dcErro(e) }));
    return { ok: true };
  }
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

// ------------------------------------------------------------ v2026.12.29o: o turno vai se enchendo durante o dia
// A cada 15 min o site guarda no turno aberto os pedidos do Zé (direto do Seu Zé) e do iFood (pela extensão, sem ninguém
// apertar nada). Quem acorda isto é qualquer acesso ao site, inclusive a pergunta que a extensão faz a cada 30 s.
// No fechamento o botão continua lendo tudo e o robô auditor confere: esta leitura nunca serve de prova para ele.
// Regras iguais às do botão: turno fechado não muda, o que foi corrigido à mão fica, e só grava se mudou alguma coisa.
const DC_CHAVE = "dia_caixa";
const DC_CADA = 15 * 60000;
let dcChecado = 0;
let estChecado = 0;
// v2026.12.29t: estoque do Linx sozinho, das 9h às 22h (pedido do Tálisson). O horário do GitHub atrasa horas,
// então quem chama é o próprio site (as extensões da loja falam com ele a cada minuto). Só quantidade: não manda WhatsApp.
const EST_CADA = 60 * 60000; // v2026.12.29zr: de hora em hora (era 30 min), e o botão "Atualizar agora" quando alguém quer na hora
async function estPorTras(env) {
  try {
    estChecado = Date.now();
    const db = env.DB;
    const h = Number(agora().slice(11, 13));
    if (!db || h < 9 || h >= 22) return;
    const [e, p, auto, caixa, notas] = await Promise.all(["estoque_valor", "estoque_pedido", "estoque_auto", "robo_disparo", "notas_disparo"].map((k) => lerMeta(db, k)));
    const t = Date.now();
    const novo = (s, ms) => !!s && t - msDe(s) < ms;
    if (novo(e && e.em, EST_CADA) || novo(p && p.em, EST_CADA) || (auto && t - auto.t < EST_CADA)) return;
    // o Linx pode derrubar quem já está dentro: não entra junto com o robô do caixa nem com o das notas
    if ([caixa, notas].some((x) => novo(x && x.em, 6 * 60000))) return;
    // reserva a vez: outra cópia do site não chama junto
    const vez = JSON.stringify({ t });
    const r = auto
      ? await db.prepare("UPDATE meta SET valor=? WHERE chave='estoque_auto' AND valor=?").bind(vez, JSON.stringify(auto)).run()
      : await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('estoque_auto', ?)").bind(vez).run();
    if (!(r && r.meta && r.meta.changes)) return;
    await chamarRobo(env, "estoque.yml", { avisar: "nao" });
    await db.batch([sqlMeta(db, "estoque_pedido", { em: agora(), por: "Automático" })]);
  } catch (_) {}
}
const dcErro = (e) => String((e && (e.texto || e.message)) || e).slice(0, 200);
async function dcCorte(db) {
  const c = await db.prepare("SELECT valor FROM config WHERE chave='corte'").first();
  return c ? Number(JSON.parse(c.valor)) || 0 : 6;
}
// guarda o andamento de um lado sem apagar o do outro (Zé e iFood podem terminar juntos)
async function dcMarcar(db, dia, qual, v) {
  // desde = primeira falha seguida (v2026.12.29zq); a leitura que dá certo apaga
  const novo = JSON.stringify({ tentou: agora(), erro: null, ...(v.em ? { desde: null } : {}), ...v });
  const base = JSON.stringify(v.erro ? { desde: agora() } : {});
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES (?, ?)").bind(DC_CHAVE, JSON.stringify({ dia })),
    db.prepare("UPDATE meta SET valor=json_object('dia', ?) WHERE chave=? AND json_extract(valor,'$.dia')<>?").bind(dia, DC_CHAVE, dia),
    // com erro, continua mostrando a última leitura que deu certo
    db.prepare(`UPDATE meta SET valor=json_set(valor,'$.${qual}',json_patch(json_patch(?,COALESCE(json_extract(valor,'$.${qual}'),'{}')),?)) WHERE chave=?`).bind(base, novo, DC_CHAVE),
  ]);
}
// junta a lista nova no turno; "juntar" devolve null quando não há nada para mudar
async function dcGravar(db, dia, oque, n, juntar) {
  const tid = "t-" + dia;
  return semAtropelar(async () => {
    const linha = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
    const doc = linha ? JSON.parse(linha.doc) : { data: dia, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
    if (doc.status === "fechado") return false;
    if (!juntar(doc, !linha)) return false;
    await gravarTurno(db, tid, linha, doc, [sqlRegistro(db, "Leitura do dia", tid, "importar" + (oque === "ifood" ? " ifood" : ""), { pedidos: n })]);
    return true;
  });
}
async function dcZe(db, env, dia) {
  const r = await zeBuscarPedidos(env, dia, true, true);
  const contou = (p) => /^\s*entregue/i.test(p.st || "");
  // pedido em andamento ainda sem a forma de pagamento espera a próxima leitura; entregue sem forma conhecida é problema
  const semForma = r.pedidos.filter((p) => !p.p && contou(p));
  if (semForma.length) throw new Erro(502, `o Zé mandou ${semForma.length} pedido(s) entregue(s) sem forma de pagamento conhecida`);
  const lista = r.pedidos.filter((p) => p.p);
  if (lista.length >= 15 && !lista.some((p) => ["pix", "nubank", "credito_online"].includes(p.p))) throw new Erro(502, "o Zé mandou os pedidos sem nenhum pago no app");
  if (lista.length)
    await dcGravar(db, dia, "ze", lista.length, (doc) => {
      const mapa = new Map((doc.pedidos || []).map((p) => [String(p.n), p]));
      const batem = lista.filter((p) => mapa.has(String(p.n))).length;
      if (mapa.size >= 10 && batem < Math.min(mapa.size, lista.length) * 0.5) throw new Erro(502, "os números dos pedidos do Zé vieram diferentes dos que já estão no turno");
      const antes = JSON.stringify(doc.pedidos || []);
      for (const p of lista) {
        const old = mapa.get(String(p.n));
        if (old && old.m) continue; // lançado à mão: quem decide é o botão, no fechamento
        const novo = { ...p };
        if (old && old.ea && !p.e) Object.assign(novo, { e: old.e, en: old.en, ea: true });
        if (old && old.x) novo.x = old.x;
        // mantém o objeto antigo quando nada mudou (a ordem dos campos não conta como mudança)
        if (!old || Object.keys(novo).some((k) => novo[k] !== old[k])) mapa.set(String(p.n), novo);
      }
      const pedidos = [...mapa.values()].sort((a, b) => (a.dt < b.dt ? -1 : 1));
      if (JSON.stringify(pedidos) === antes) return false;
      Object.assign(doc, { pedidos, arquivo: "Zé (leitura do dia)", importadoEm: new Date().toISOString() });
      return true;
    });
  await dcMarcar(db, dia, "ze", { em: agora(), n: lista.filter(contou).length });
}
// a mesma leitura do app.js (lerIfoodV3): só a lista da extensão 3.0, que traz os valores exatos
function dcLerIfood(texto) {
  const MARCA = "SB-IFOOD-3 ";
  if (!texto.startsWith(MARCA)) return null;
  const j = JSON.parse(texto.slice(MARCA.length));
  const local = (iso) => {
    const x = String(iso || "");
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(x)) return x.slice(0, 19);
    const t = Date.parse(x);
    return isNaN(t) ? "" : new Date(t - 3 * 3600000).toISOString().slice(0, 19);
  };
  const forma = (l) => {
    const naEntrega = (l || []).find((m) => m[1] && m[1] !== "IFOOD");
    if (!naEntrega) return "app";
    const m = String(naEntrega[0]).toUpperCase();
    return /CASH|DINHEIRO/.test(m) ? "din" : /DEBIT/.test(m) ? "deb" : /CREDIT/.test(m) ? "cre" : /PIX/.test(m) ? "pix" : /VOUCHER|MEAL|FOOD/.test(m) ? "vale" : "?";
  };
  return (j.pedidos || [])
    .map((o) => {
      const it = o.it == null ? null : r2(o.it), pg = o.pg == null ? it : r2(o.pg);
      const cancel = /CANCEL|REJECT|DECLIN/i.test(o.st || "");
      const v = o.liq != null && o.liq > 0 ? r2(o.liq) : it != null ? it : pg || 0;
      const p = { n: String(o.n), dt: local(o.dt), v: cancel ? 0 : v, cod: forma(o.m) };
      if (cancel) p.cancel = true;
      p.k = String(o.id);
      p.liq = v;
      if (pg != null) p.pg = pg;
      if (it != null) p.it = it;
      if (it != null && pg != null) p.en = Math.max(0, r2(pg - it));
      return p;
    })
    .filter((p) => p.dt && p.n);
}
async function dcIfood(db, dia, texto) {
  const lidos = dcLerIfood(texto);
  if (!lidos || !/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ""))) return;
  const corte = await dcCorte(db);
  const lista = lidos.filter((p) => turnoDaVenda(p.dt.slice(0, 16), corte) === dia);
  const cf = await db.prepare("SELECT valor FROM config WHERE chave='formas'").first();
  const gravadas = cf ? JSON.parse(cf.valor) : null;
  const formas = (gravadas && gravadas.length ? gravadas : FORMAS_PADRAO).filter((f) => f.ativo !== false);
  const idForma = (cod) => {
    if (!["din", "deb", "cre", "pix", "vale", "app"].includes(cod)) return null;
    const f = formas.find((x) => x.id === cod) || formas.find((x) => x.tipo === ({ din: "dinheiro", app: "online" }[cod] || "maquininha"));
    return f ? f.id : null;
  };
  if (lista.length)
    await dcGravar(db, dia, "ifood", lista.length, (doc, novoTurno) => {
      if (novoTurno && lista.every((p) => p.cancel)) return false;
      const mapa = new Map((doc.ifoodPedidos || []).map((p) => [p.k || p.n, p]));
      const antes = JSON.stringify(doc.ifoodPedidos || []);
      for (const p of lista) {
        let velha = p.k;
        if (!mapa.has(p.k)) {
          const igual = [...mapa].find(([, a]) => String(a.n) === p.n && !a.k && (!a.dt || Math.abs(Date.parse(a.dt) - Date.parse(p.dt)) < 12 * 3600000));
          if (igual) velha = igual[0];
        }
        const old = mapa.get(velha);
        if (old && old.man) continue; // corrigido à mão no site
        if (old && velha === p.k && Object.keys({ ...old, ...p }).every((k) => old[k] === p[k])) continue;
        if (velha !== p.k) mapa.delete(velha);
        mapa.set(p.k, p);
      }
      const todos = [...mapa.values()].sort((a, b) => ((a.dt || "") < (b.dt || "") ? -1 : 1));
      if (JSON.stringify(todos) === antes) return false;
      const vendas = {};
      for (const c of ["din", "deb", "cre", "pix", "vale", "app"]) if (idForma(c)) vendas[idForma(c)] = null;
      for (const p of todos) {
        const f = p.cancel ? null : idForma(p.cod);
        if (f) vendas[f] = r2((vendas[f] || 0) + p.v);
      }
      doc.ifoodPedidos = todos;
      mesclar(doc, { entradas: { ifood: { vendas, recebidoEm: new Date().toISOString(), auto: todos.filter((p) => !p.cancel).length, taxasApp: null, liqApp: null } } });
      return true;
    });
  await dcMarcar(db, dia, "ifood", { em: agora(), n: lista.filter((p) => !p.cancel).length });
}
async function dcPorTras(env) {
  try {
    dcChecado = Date.now();
    const db = env.DB;
    const a = agora(), h = Number(a.slice(11, 13));
    if (!db || (h >= 3 && h < 9)) return;
    const dia = turnoDaVenda(a.slice(0, 16), await dcCorte(db));
    const [est, li, pedidoCru, visto] = await Promise.all([
      lerMeta(db, DC_CHAVE),
      db.prepare("SELECT json_extract(doc,'$.status') AS st FROM turnos WHERE id=?").bind("t-" + dia).first(),
      db.prepare("SELECT valor FROM meta WHERE chave='ifoodped_pedido'").first(),
      lerMeta(db, "ifoodped_visto"),
    ]);
    if (li && li.st === "fechado") return;
    const e = est && est.dia === dia ? est : {};
    const t = Date.now();
    const passou = (x) => !x || !x.tentou || t - msDe(x.tentou) >= DC_CADA;
    // v2027.01.02z: o iFood de 5 em 5 min enquanto a leitura dá certo, para o cancelado avisar logo; com erro, volta aos 15.
    // iFood: deixa o pedido; a extensão pega na próxima pergunta. Nunca passa na frente de quem apertou o botão.
    const ped = pedidoCru ? JSON.parse(pedidoCru.valor) : null;
    // v2026.12.29zs: a última leitura dos pedidos falhou e, depois disso, a extensão leu os produtos: o iFood voltou, não espera os 15 min
    const at = e.ifood && e.ifood.erro && e.ifood.tentou ? await lerMeta(db, "ifood_ativos") : null;
    const voltou = !!at && msDe(at.recebido) > msDe(e.ifood.tentou);
    const viva = visto && t - msDe(visto.em) < 7 * 60000 && parseInt(visto.versao, 10) >= 3;
    const estIf = await lerMeta(db, "ifoodped_estado");
    const doBotao = ped && !ped.auto && !ped.cancelado && !(estIf && estIf.pedidoEm === ped.em) && t - msDe(ped.em) < 15 * 60000;
    if (viva && !doBotao && (voltou || passou(e.ifood) || (e.ifood && !e.ifood.erro && t - msDe(e.ifood.tentou) >= IV_CADA)) && !(ped && ped.auto && t - msDe(ped.em) < 5 * 60000)) {
      const novo = JSON.stringify({ em: a, por: "leitura do dia", dia, auto: true });
      // só troca se ninguém pediu nada nesse meio tempo
      if (pedidoCru) await db.prepare("UPDATE meta SET valor=? WHERE chave='ifoodped_pedido' AND valor=?").bind(novo, pedidoCru.valor).run();
      else await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('ifoodped_pedido', ?)").bind(novo).run();
    }
    if (zvLigado(env) && passou(e.ze)) {
      await dcMarcar(db, dia, "ze", {}); // reserva a vez: outra cópia do site não lê junto
      await dcZe(db, env, dia).catch((x) => dcMarcar(db, dia, "ze", { erro: dcErro(x) }));
    }
  } catch (_) {}
}
// GET /api/dia-caixa: o que já está guardado e se algum lado parou (qualquer pessoa logada)
async function dcVer(db) {
  const a = agora();
  const dia = turnoDaVenda(a.slice(0, 16), await dcCorte(db));
  const [est, visto] = await Promise.all([lerMeta(db, DC_CHAVE), lerMeta(db, "ifoodped_visto")]);
  const e = est && est.dia === dia ? est : {};
  return { agora: a, dia, ze: e.ze || null, ifood: e.ifood || null, visto: visto || null };
}

// ------------------------------------------------------------ rotas /api
async function api(req, env, url) {
  const db = env.DB;
  if (!db) throw new Erro(500, "o banco D1 não está ligado ao projeto (variável DB)");
  await iniciarBanco(db);
  await semMesInicio(db);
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
    return (await equipe(db, false)).map((f) => ({ id: f.id, nome: f.nome, admin: f.admin, senha: f.senha }));
  if (caminho === "/api/pedido" && (metodo === "GET" || metodo === "POST")) return pedidoCliente(db, env, req, metodo, corpo); // v2026.12.31b QR Code da loja, sem login
  if (caminho === "/api/pedido/conta" && (metodo === "GET" || metodo === "POST")) return pedidoConta(db, env, req, metodo, corpo); // v2027.01.01zc cadastro do cliente
  if (caminho === "/api/pedido/meus" && metodo === "GET") return pedidoMeus(db, req);
  if (caminho === "/api/pedido/cancelar" && metodo === "POST") return pedidoCancelar(db, req, corpo);
  if (caminho === "/api/pedido/andamento" && metodo === "GET") return pedidoAndamento(db, url);
  if (caminho.startsWith("/api/entrega/")) return entregaApi(db, env, req, metodo, caminho, corpo, url.origin); // v2027.01.01zb motoqueiros, com login próprio
  if (metodo === "POST" && caminho === "/api/login") return login(db, env, await corpo());
  if (metodo === "POST" && caminho === "/api/senha/cadastrar") return senhaCadastrar(db, req, await corpo()); // v2026.12.29a senha própria
  if (metodo === "POST" && caminho === "/api/senha/esqueci") return senhaEsqueci(db, await corpo());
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
  if (metodo === "POST" && caminho === "/api/robo/ze-status") return roboZeStatus(db, env, req, await corpo()); // v2026.12.14g desligado com estoque
  if (metodo === "POST" && caminho === "/api/inventario/estoque") return inventarioEstoque(db, env, req, await corpo()); // v2026.12.25b app Inventário
  if (metodo === "POST" && caminho.startsWith("/api/robo/vender/")) return venderPrograma(db, req, caminho, await corpo(), env); // v2026.12.29zf programinha do caixa
  if (metodo === "POST" && caminho === "/api/robo/estoque") return roboEstoque(db, env, req, await corpo()); // v2026.12.23i estoque em valor
  if (metodo === "POST" && caminho === "/api/robo/compras") return roboCompras(db, env, req, await corpo()); // v2026.12.28a Fazer compras
  if (metodo === "POST" && caminho === "/api/robo/compras/auto") return roboComprasAuto(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/compras/faturamento") return roboFaturamento(db, env, req, await corpo());
  if (metodo === "POST" && caminho === "/api/robo/compras/crescimento") return roboCrescimento(db, env, req, await corpo()); // v2026.12.29n
  if (metodo === "GET" && caminho === "/api/robo/compras/codigo") return roboComprasCodigo(db, env, req);
  if (metodo === "GET" && caminho === "/api/robo/notas-fotos") return roboNotasFotos(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/notas-fotos") return roboNotasResultado(db, env, req, await corpo());
  // v2026.12.21b: o robô das 6h só lê o Linx se ninguém já puxou aquele dia
  if (metodo === "GET" && caminho === "/api/robo/linx-lido") {
    exigirRobo(env, req);
    const dia = String(new URL(req.url).searchParams.get("dia") || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Erro(400, "dia inválido");
    const r = await db.prepare("SELECT doc FROM turnos WHERE id = ?").bind("t-" + dia).first();
    let lx = null;
    try { lx = r && r.doc ? (JSON.parse(r.doc).entradas || {}).linx || null : null; } catch (e) {}
    return { dia, lido: !!(lx && lx.lidoEm && !lx.semTurno), lidoEm: lx ? lx.lidoEm || null : null };
  }
  if (metodo === "GET" && caminho === "/api/robo/linx-produtos") { exigirRobo(env, req); const e = (await lerMeta(db, "estoque_linx")) || {}; return { quando: e.quando || null, itens: (e.itens || []).map((x) => [x[0], x[1]]) }; } // v2026.12.18a: robô de notas associa pelo nome
  if (metodo === "POST" && caminho === "/api/robo/gelar/chegadas") return roboGelarChegadas(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/gelar") return roboGelarLer(db, env, req);
  if (caminho === "/api/robo/ligar" && (metodo === "GET" || metodo === "POST")) return roboLigar(db, env, req, metodo, corpo); // v2026.12.29m
  if (metodo === "GET" && caminho === "/api/robo/ligar/espera") return roboLigarEspera(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/gelar") return roboGelarGravar(db, env, req, await corpo());
  if (metodo === "GET" && caminho === "/api/robo/gelar/ifood") return roboGelarIfoodPedidos(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/gelar/ifood") return roboGelarIfoodResultado(db, env, req, await corpo());
  if (caminho === "/api/robo/motoboys" && (metodo === "GET" || metodo === "POST")) return roboMotoboys(db, env, req, metodo, url, corpo);
  if (metodo === "POST" && caminho === "/api/robo/pulso") return roboPulso(db, env, req, await corpo()); // v2026.12.14v vigia
  // v2026.12.14p: extensão do iFood pergunta se tem pedido de "Buscar pedidos agora" e manda a lista
  if (metodo === "GET" && caminho === "/api/robo/ifood-pedidos") return roboIfoodPedidosVer(db, env, req);
  if (metodo === "POST" && caminho === "/api/robo/ifood-pedidos") return roboIfoodPedidosReceber(db, env, req, await corpo());

  const sessao = await sessaoAtual(db, req);
  const usuario = sessao.nome;

  if (caminho === "/api/eu") return { nome: sessao.nome, admin: sessao.admin, semMes: sessao.admin && (await semMesQuem(db)).includes(sessao.id) };
  if (metodo === "POST" && caminho === "/api/senha/trocar") return senhaTrocar(db, sessao, await corpo());
  if (caminho === "/api/vigia" || caminho.startsWith("/api/vigia/")) return vigiaApi(db, env, sessao, metodo, caminho, corpo); // v2026.12.14v
  if (caminho === "/api/caixa-whats" || caminho.startsWith("/api/caixa-whats/")) return cxWhatsApi(db, env, sessao, metodo, caminho, corpo); // v2026.12.17b
  if (metodo === "GET" && caminho === "/api/produtos/planilha") return produtosPlanilha(db);
  if (metodo === "POST" && caminho === "/api/produtos/enviar-grupo") return produtosEnviarGrupo(db, env, sessao); // v2026.12.17g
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
  if (metodo === "GET" && caminho === "/api/ze/vivo") return zeVivo(db, env); // v2026.12.24c; v2026.12.29p: a equipe também vê (só motoqueiros e metas, sem vendas)
  if (metodo === "GET" && caminho === "/api/vendas/app") { exigirAdmin(sessao); return vendasAppDias(db, sessao, url); } // v2027.01.02g
  if (metodo === "POST" && caminho === "/api/pedidos/atualizar") return pedidosPuxar(db, env, url); // v2027.01.02y
  if (metodo === "GET" && caminho === "/api/pedidos/agora") return pedidosAgora(db, url); // v2027.01.02x: a equipe também vê
  if (metodo === "GET" && caminho === "/api/vendas/vivo") { exigirAdmin(sessao); return vendasVivo(db, env, url); } // v2026.12.24e
  if (metodo === "POST" && caminho === "/api/ze/buscar") return zeBuscarPedidos(env, (await corpo()).dia);
  if (metodo === "POST" && caminho === "/api/ifood/buscar") return ifoodPedidosPedir(db, usuario, await corpo());
  if (metodo === "POST" && caminho === "/api/ifood/ligar-extensao") return ifoodExtLigar(db, usuario);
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
  // v2026.12.14g · tela "O que falta hoje": poucas linhas (notas que faltam, grupo ESTOQUE, comparação de produtos)
  if (metodo === "GET" && caminho === "/api/falta-hoje") return faltaHoje(db);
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

  if (caminho === "/api/ativado") return ativadoApi(db, sessao, metodo, corpo); // v2026.12.29r
  if (caminho === "/api/mudar-produtos" || caminho === "/api/mudar-produtos/lista" || caminho === "/api/mudar-produtos/atualizar") return mudarApi(db, env, sessao, metodo, caminho, corpo); // v2026.12.29t
  if (metodo === "POST" && caminho === "/api/loja/produto") return lojaProduto(db, sessao, corpo); // v2026.12.31d
  if (caminho === "/api/ligar") return ligarApi(db, env, sessao, metodo, corpo); // v2026.12.29m
  if (caminho === "/api/gelar" || caminho.startsWith("/api/gelar/")) return gelar(db, sessao, metodo, caminho, corpo);
  if (caminho === "/api/estoque-valor" || caminho.startsWith("/api/estoque-valor/")) return estoqueValor(db, env, sessao, metodo, caminho); // v2026.12.23i
  if (caminho === "/api/desligados" || caminho.startsWith("/api/desligados/")) return desligados(db, env, sessao, metodo, caminho, corpo); // v2026.12.14g
  if (caminho === "/api/compras" || caminho.startsWith("/api/compras/")) { // v2026.12.28a Fazer compras
    exigirAdmin(sessao);
    if (metodo === "GET" && caminho === "/api/compras") return comprasTela(db);
    if (metodo === "POST" && caminho === "/api/compras/fazer") return comprasFazer(db, env, usuario, await corpo());
    if (metodo === "POST" && caminho === "/api/compras/codigo") return comprasCodigo(db, usuario, await corpo());
    if (metodo === "POST" && caminho === "/api/compras/crescimento") return comprasCrescimento(db, env);
    if (metodo === "POST" && caminho === "/api/compras/medidor") return comprasMedidor(db, usuario, await corpo());
    if (metodo === "POST" && caminho === "/api/compras/lista") return comprasLista(db, await corpo());
    throw new Erro(404, "não encontrado");
  }
  if (caminho === "/api/vender" || caminho.startsWith("/api/vender/")) return venderApi(db, sessao, metodo, caminho, corpo, url.origin); // v2026.12.29zd
  if (caminho === "/api/pix" || caminho.startsWith("/api/pix/")) return pixApi(db, env, sessao, metodo, caminho, url, corpo); // v2026.12.24a
  if (caminho === "/api/devolucoes" || caminho.startsWith("/api/devolucoes/")) return devolucoes(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/vasilhames" || caminho.startsWith("/api/vasilhames/")) return vasilhames(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/entregadores") return entregadores(db, sessao, metodo, corpo); // v2027.01.01zb
  if (caminho === "/api/motoboys" || caminho.startsWith("/api/motoboys/")) return motoboys(db, env, sessao, metodo, caminho, corpo, url.origin);

  // equipe (só administrador)
  if (caminho === "/api/equipe" && metodo === "GET") {
    exigirAdmin(sessao);
    const [quem, sem] = [await mbQuem(db), await semMesQuem(db)];
    return (await equipe(db, true)).map((f) => ({ ...f, motoboys: quem.includes(f.id), semMes: f.admin && sem.includes(f.id) }));
  }
  if (caminho === "/api/equipe" && metodo === "POST") {
    exigirAdmin(sessao);
    const dados = await corpo();
    const nome = String(dados.nome ?? "").split(/\s+/).filter(Boolean).join(" ").slice(0, 60);
    if (nome.length < 2) throw new Erro(400, "digite o nome do funcionário");
    if (await db.prepare("SELECT 1 AS x FROM funcionarios WHERE nome=? COLLATE NOCASE").bind(nome).first())
      throw new Erro(400, "já existe um funcionário com esse nome");
    const adm = dados.admin ? 1 : 0;
    if (adm && (await semMesQuem(db)).includes(sessao.id)) throw new Erro(403, SEM_MES_NAO);
    return gravar(db, [
      db
        .prepare("INSERT INTO funcionarios (nome, pin_hash, sal, ativo, criado_em, admin) VALUES (?,?,?,1,?,?)")
        .bind(nome, senhaLivre(adm), aleatorioHex(16), agora(), adm),
      sqlRegistro(db, usuario, null, "cadastrou funcionário", { nome, admin: !!adm }),
    ]);
  }
  const mEq = /^\/api\/equipe\/(\d+)$/.exec(caminho);
  if (mEq && metodo === "PATCH") {
    exigirAdmin(sessao);
    const dados = await corpo();
    const fid = Number(mEq[1]);
    const f = await db.prepare("SELECT nome, admin FROM funcionarios WHERE id=?").bind(fid).first();
    if (!f) throw new Erro(404, "funcionário não encontrado");
    // quem não vê o mês também não muda quem vê: nem aqui, nem entrando na conta de outro administrador
    const sem = await semMesQuem(db);
    if (sem.includes(sessao.id) && ("semMes" in dados || dados.admin || (dados.liberarSenha && f.admin && fid !== sessao.id))) throw new Erro(403, SEM_MES_NAO);
    const cmds = [],
      mudou = {};
    if ("semMes" in dados) {
      if (fid === sessao.id) throw new Erro(400, "peça a outro administrador para mudar isso no seu acesso");
      const resto = sem.filter((x) => x !== fid);
      cmds.push(sqlMeta(db, "sem_mes", dados.semMes ? [...resto, fid] : resto));
      mudou.semFaturamentoDoMes = !!dados.semMes;
    }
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
    if ("motoboys" in dados) {
      const quem = (await mbQuem(db)).filter((x) => x !== fid);
      cmds.push(sqlMeta(db, "mb_quem", dados.motoboys ? [...quem, fid] : quem));
      mudou.entregasMotoboy = !!dados.motoboys;
    }
    if (dados.liberarSenha) {
      cmds.push(db.prepare("UPDATE funcionarios SET pin_hash=?, sal=? WHERE id=?").bind(senhaLivre(f.admin), aleatorioHex(16), fid));
      cmds.push(db.prepare("DELETE FROM sessoes WHERE func_id=?").bind(fid));
      cmds.push(db.prepare("DELETE FROM falhas WHERE id=?").bind(fid));
      cmds.push(...(await senhaPedidoTirar(db, fid)));
      mudou.senha = "liberada";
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
    if (caminho === "/api/estado") {
      const [e, motoboys, semMes, pedidosSenha] = await Promise.all([
        estado(db, String(url.searchParams.get("desde") || "")),
        mbPode(db, sessao),
        sessao.admin ? semMesQuem(db) : [],
        sessao.admin ? lerMeta(db, "senha_pedidos") : null,
      ]);
      e.eu = { id: sessao.id, nome: sessao.nome, admin: sessao.admin, semSenha: sessao.semSenha, motoboys, semMes: sessao.admin && semMes.includes(sessao.id) };
      if (sessao.admin) e.senhaPedidos = Object.values(pedidosSenha || {}).map((p) => p.nome);
      return e;
    }
    if (caminho === "/api/versao") {
      // v2026.12.29zm: o alerta de abastecer os freezers vem junto com a pergunta que o site já faz de 10 em 10 segundos
      const r = await db.prepare("SELECT chave, valor FROM meta WHERE chave IN ('versao','gelar_alerta')").all();
      const m = Object.fromEntries((r.results || []).map((x) => [x.chave, x.valor]));
      const alerta = gelarAlertaVivo(jsonOu(m.gelar_alerta, []));
      return { versao: Number(m.versao || 0), ...(alerta ? { alerta } : {}) };
    }
    if (caminho === "/api/dia-caixa") return dcVer(db); // v2026.12.29o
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
  // v2027.01.02f: os números que a tela calculou ao fechar, para o aviso do caixa; não ficam no turno
  let cxAviso = null;
  if (dados && typeof dados === "object" && "aviso" in dados) {
    cxAviso = dados.aviso;
    delete dados.aviso;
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
    return semAtropelar(async () => {
    // a tela acha que o turno é novo, mas o robô (ou outra pessoa) pode ter acabado de criá-lo: junta, não troca
    const ja = await db.prepare("SELECT doc FROM turnos WHERE id=?").bind(tid).first();
    let doc = dados;
    if (ja) {
      const veio = { ...dados };
      for (const k of ["pedidos", "ifoodPedidos"]) if (Array.isArray(veio[k]) && !veio[k].length) delete veio[k];
      for (const k of ["arquivo", "importadoEm"]) if (veio[k] == null) delete veio[k];
      delete veio.status; // turno que já existe só abre ou fecha pelo botão próprio
      delete veio.fechadoPor;
      delete veio.fechadoEm;
      doc = mesclar(JSON.parse(ja.doc), veio);
    }
    return gravarTurno(db, tid, ja, doc, [
      ...filaZe,
      manual && manual.acao === "abriu turno"
        ? sqlRegistro(db, usuario, tid, "abriu turno", null)
        : Array.isArray(dados.ifoodPedidos) && !(dados.pedidos || []).length
          ? sqlRegistro(db, usuario, tid, "importar ifood", { pedidos: dados.ifoodPedidos.length })
          : sqlRegistro(db, usuario, tid, "importar", { pedidos: (dados.pedidos || []).length, arquivo: dados.arquivo ?? null }),
    ]);
    });
  }
  // PATCH
  return semAtropelar(async () => {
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
  const salvo = await gravarTurno(db, tid, linha, doc, [...filaZe, reg]);
  return dados.status === "fechado" ? { ...salvo, _fechou: { id: tid, doc, aviso: cxAviso } } : salvo;
  });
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
const MB_FIXO = 5.5; // pago no próprio dia
const mbChave = (seg) => "motoboys_" + seg;
// v2026.12.25c: cronograma de fim de ano. O extra é pago no próprio dia, junto com o fixo: a tela só mostra, não soma no "Pagar".
// soMeta = pelo cronograma o extra só valeria batendo a meta (só para separar os dias na tela).
const MB_DIAS = {
  "2026-12-19": { extra: 1, soMeta: true },
  "2026-12-20": { extra: 1, soMeta: true },
  "2026-12-24": { extra: 3, soMeta: false },
  "2026-12-25": { extra: 3, soMeta: false },
  "2026-12-26": { extra: 1, soMeta: true, naSegunda: true },
  "2026-12-27": { extra: 1, soMeta: true, naSegunda: true },
  // virada de ano (v2026.12.28g): 31/12 e 01/01 o fixo é R$ 8,50, sem extra
  "2026-12-31": { fixo: 8.5 },
  "2027-01-01": { fixo: 8.5 },
  // naSegunda (v2026.12.28h): o extra não é pago no dia; entra no "Pagar" da segunda, junto com a meta, se bater
  "2027-01-02": { extra: 1, soMeta: true, naSegunda: true },
  "2027-01-03": { extra: 1, soMeta: true, naSegunda: true },
};
// junta os dias seguidos com o mesmo valor; semana sem nenhum dia com extra devolve null (conta normal)
function mbGrupos(seg) {
  const grupos = [];
  for (let i = 0; i < 7; i++) {
    const dia = new Date(Date.parse(seg + "T12:00:00Z") + i * 86400000).toISOString().slice(0, 10);
    const { fixo = MB_FIXO, extra = 0, soMeta = false, naSegunda = false } = MB_DIAS[dia] || {};
    const g = grupos[grupos.length - 1];
    if (g && g.fixo === fixo && g.extra === extra && g.soMeta === soMeta && g.naSegunda === naSegunda) g.dias.push(dia);
    else grupos.push({ chave: dia, dias: [dia], fixo, extra, soMeta, naSegunda });
  }
  return grupos.some((g) => g.extra || g.fixo !== MB_FIXO) ? grupos : null;
}
// v2026.12.28d: o site monta a semana sozinho, lendo o Seu Zé (7 dias + meta da semana), sem esperar o computador.
// "Lendo" = dias que ainda faltam; "incompleta" = ainda sem o total ou sem a meta da semana.
const mbMais = (dia, n) => new Date(Date.parse(dia + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const mbDias = (seg) => [0, 1, 2, 3, 4, 5, 6].map((i) => mbMais(seg, i));
// o dia só fecha às 6h do dia seguinte, para entrar a entrega que passou da meia-noite
const mbHojeAs6 = () => new Date(Date.now() - 9 * 3600000).toISOString().slice(0, 10);
function mbAnterior() {
  const h = mbHojeAs6();
  return mbMais(h, -((new Date(h + "T12:00:00Z").getUTCDay() + 6) % 7) - 7);
}
function mbNumero(seg) {
  const qui = mbMais(seg, 3); // semana ISO: a quinta-feira diz o ano
  return Math.floor((Date.parse(qui) - Date.parse(qui.slice(0, 4) + "-01-01")) / (7 * 86400000)) + 1;
}
// v2026.12.31zc: pagamento no fim do dia. O que se paga na hora é o fixo mais o extra que não ficou para a segunda.
function mbValorDia(dia) {
  const { fixo = MB_FIXO, extra = 0, naSegunda = false } = MB_DIAS[dia] || {};
  return { fixo, extra: naSegunda ? 0 : extra, ifood: MB_FIXO }; // entrega do iFood não tem extra
}
// entregas do Zé de um dia: a leitura definitiva (dia terminado) ou a última feita durante o próprio dia
const mbZeDoDia = (doc, dia) => (doc.zeDias || {})[dia] || ((doc.zeParcial || {})[dia] || {}).por || null;
// o iFood digitado por dia soma sozinho na semana (ou no grupo de dias). Quem teve o total corrigido à mão na semana fica como está.
function mbIfoodDoDia(doc, dia, k, n) {
  const seg = doc.segunda, grupos = mbGrupos(seg);
  const g = grupos ? grupos.find((x) => x.dias.includes(dia)) : { dias: mbDias(seg) };
  const soma = (p) => g.dias.reduce((t, d) => t + (((p || {})[d] || {})[k] || 0), 0);
  const por = { ...doc.ifoodPorDia, [dia]: { ...((doc.ifoodPorDia || {})[dia] || {}) } };
  if (n > 0) por[dia][k] = n;
  else delete por[dia][k];
  const out = { ...doc, ifoodPorDia: por };
  const troca = (o) => {
    const x = { ...o };
    if ((x[k] || 0) !== soma(doc.ifoodPorDia)) return x;
    if (soma(por)) x[k] = soma(por);
    else delete x[k];
    return x;
  };
  if (!grupos) return { ...out, ifood: troca(doc.ifood) };
  const dias = { ...(doc.ifoodDias || { [grupos[0].chave]: doc.ifood || {} }) };
  dias[g.chave] = troca(dias[g.chave]);
  const ifood = {};
  for (const o of Object.values(dias)) for (const [m, q] of Object.entries(o)) ifood[m] = (ifood[m] || 0) + q;
  return { ...out, ifoodDias: dias, ifood };
}
function mbSaida(doc) {
  const grupos = mbGrupos(doc.segunda);
  const valorDia = Object.fromEntries(mbDias(doc.segunda).map((d) => [d, mbValorDia(d)]));
  // semana em andamento: só faltam os dias que já terminaram; a de hoje é lida na hora
  if (doc.segunda > mbAnterior()) {
    const hoje = mbHojeAs6();
    return { ...doc, atual: true, ze: doc.ze || {}, ifood: doc.ifood || {}, grupos, valorDia, faltaDias: mbDias(doc.segunda).filter((d) => d < hoje && !(doc.zeDias || {})[d]) };
  }
  const incompleta = doc.liberacao == null || !doc.ze;
  return { ...doc, ze: doc.ze || {}, ifood: doc.ifood || {}, grupos, valorDia, incompleta, faltaDias: grupos || incompleta ? mbDias(doc.segunda).filter((d) => !(doc.zeDias || {})[d]) : [] };
}
const MB_META = `query sellerKpis($filters: KpiFilterInput) { kpis(filters: $filters) { general {
  tenMinutesDeliveryReleaseRate { value operationalIncentive { kpiLevels { target } } } } } }`;
async function mbLerMeta(env, seg, dia = mbMais(seg, 2)) {
  const r = await zvChamar(env, MB_META, { filters: { granularity: "WEEK", referenceDate: dia + "T00:00:00-03:00", includeOperationalIncentive: true } });
  const m = zvLerMetas(r.kpis && r.kpis.general)[0];
  if (!m || m.valor == null) throw new Erro(502, "o Seu Zé ainda não informou a liberação em 10min dessa semana");
  return m;
}
// entregas do Zé de um dia (00:00 a 23:59), por motoboy: mesma contagem do api.py (só entregue, com motoboy, sem retirada)
const MB_PEDIDOS = `query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) {
  orderHistory(pagination: $pagination period: $period) { id status courierEmail delivery { type } } }`;
async function mbLerDia(env, dia) {
  if (!env.ZE_USUARIO || !env.ZE_SENHA) throw new Erro(400, "falta guardar o login do Seu Zé no Cloudflare");
  const period = { start: `${dia}T00:00:00-03:00`, end: `${dia}T23:59:59.999000-03:00` };
  const vistos = new Set();
  const por = {};
  for (let pagina = 1; ; pagina++) {
    if (pagina > 40) throw new Erro(502, "o Seu Zé mandou páginas demais");
    const lote = (await zvChamar(env, MB_PEDIDOS, { pagination: { page: pagina, perPage: 50 }, period })).orderHistory || [];
    const antes = vistos.size;
    for (const p of lote) {
      if (vistos.has(p.id)) continue;
      vistos.add(p.id);
      const email = String(p.courierEmail || "").trim().toLowerCase();
      if (p.status === "DELIVERED" && email && !/PICK/i.test((p.delivery && p.delivery.type) || "")) por[email] = (por[email] || 0) + 1;
    }
    if (vistos.size === antes) break; // página vazia ou repetida
  }
  return por;
}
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
// v2026.12.25d: chave Pix de cada motoboy, em meta "pix_motoboys": { motoboy: { nome, chave } }. Só o administrador lê e grava.
// O registro de atividades guarda só de quem é o Pix, nunca a chave.
const MB_PIX = "pix_motoboys";
function mbCpf(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const dig = (n) => {
    let t = 0;
    for (let i = 0; i < n; i++) t += Number(d[i]) * (n + 1 - i);
    return ((t * 10) % 11) % 10;
  };
  return dig(9) === Number(d[9]) && dig(10) === Number(d[10]);
}
// deixa a chave do jeito que o banco aceita ao colar
function mbPixChave(v) {
  const c = String(v ?? "").trim();
  const invalida = new Erro(400, "confira a chave Pix: use CPF, CNPJ, celular com DDD, e-mail ou chave aleatória");
  if (c.includes("@")) {
    if (c.length > 77 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) throw invalida;
    return c.toLowerCase();
  }
  if (/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(c)) return c.toLowerCase();
  if (!/^\+?[\d\s().\/-]+$/.test(c)) throw invalida;
  const d = c.replace(/\D/g, "");
  if (c.startsWith("+")) {
    if (!/^55\d{10,11}$/.test(d)) throw invalida;
    return "+" + d;
  }
  if (d.length === 14) return d;
  if (d.length === 11 && !c.includes("(") && mbCpf(d)) return d;
  // escrito em grupos de CPF (000 000 000 00) e com dígito errado: é CPF digitado errado, não celular
  if (/^[1-9]\d9\d{8}$/.test(d) && !/^\d{3}[\s.]\d{3}[\s.]\d{3}[\s-]\d{2}$/.test(c)) return "+55" + d;
  throw invalida;
}
// v2026.12.31ze: além do administrador, usa a tela quem estiver liberado em Equipe (meta "mb_quem", lista de ids).
// Na primeira vez a lista nasce com a Juliana e o Tallyson (Tálisson, 31/12); nome repetido na equipe não entra sozinho.
async function mbQuem(db) {
  const salvo = await lerMeta(db, "mb_quem");
  if (Array.isArray(salvo)) return salvo;
  const pessoas = ((await db.prepare("SELECT id, nome FROM funcionarios WHERE ativo=1 AND admin=0").all()).results || []).map((f) => ({ id: f.id, p: venderPalavras(f.nome)[0] }));
  const ids = [];
  for (const nomes of [/^juliana$/, /^talison$/]) {
    const x = pessoas.filter((f) => nomes.test(f.p || ""));
    if (x.length === 1) ids.push(x[0].id);
  }
  await db.batch([sqlMeta(db, "mb_quem", ids)]);
  return ids;
}
const mbPode = async (db, sessao) => !!sessao.admin || (await mbQuem(db)).includes(sessao.id);
// duas pessoas marcando ao mesmo tempo: só grava se ninguém mexeu desde a leitura; se mexeu, refaz por cima do que está lá
// semPix: não grava se nesse meio-tempo alguém lançou o Pix do mesmo motoboy e dia
async function mbAlterar(db, seg, mudar, semPix = "") {
  for (let vez = 0; vez < 6; vez++) {
    const l = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(mbChave(seg)).first();
    const doc = await mudar(l ? JSON.parse(l.valor) : null);
    const r = l
      ? await db.prepare("UPDATE meta SET valor=? WHERE chave=? AND valor=? AND NOT EXISTS (SELECT 1 FROM pix_pagar WHERE motoboy=? AND status='pendente')").bind(JSON.stringify(doc), mbChave(seg), l.valor, semPix).run()
      : await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES (?,?)").bind(mbChave(seg), JSON.stringify(doc)).run();
    if (r && r.meta && r.meta.changes) return doc;
  }
  throw new Erro(409, "outra pessoa está mexendo nesta tela; tente de novo");
}
// v2026.12.31zf: Pix lançado para o administrador pagar. A verdade fica só em pix_pagar: marcou pago lá, o dia aparece pago aqui.
const mbPixRef = (dia, k) => dia + "|" + k;
// { dia: { motoboy: { pago, em, por, pend: { id, valor, em, por } } } }
async function mbPixLancado(db, de, ate) {
  const { results } = await db
    .prepare("SELECT id, motoboy, centavos, status, criado_em, por, pago_em, pago_por, rev FROM pix_pagar WHERE motoboy>=? AND motoboy<? AND status IN ('pendente','pago') ORDER BY id")
    .bind(de, mbMais(ate, 1))
    .all();
  const out = {};
  for (const p of results) {
    const dia = p.motoboy.slice(0, 10), k = p.motoboy.slice(11);
    const x = ((out[dia] = out[dia] || {})[k] = out[dia][k] || { pago: 0 });
    if (p.status === "pago") Object.assign(x, { pago: Math.round(x.pago * 100 + p.centavos) / 100, em: p.pago_em, por: p.pago_por });
    else x.pend = { id: p.id, rev: p.rev, valor: p.centavos / 100, em: p.criado_em, por: p.por };
  }
  return out;
}
// v2026.12.31zk: presente de ano novo (Tálisson, 31/12): R$ 50,00 para cada um destes seis, junto com o pagamento do dia.
// Acha pelo nome cadastrado na tela ou pelo login do Zé; cada pessoa recebe uma vez só, mesmo sem entrega no dia. Fora da meta.
const MB_PRESENTE = { "2026-12-31": { valor: 50, quem: [/pietro/, /raimundo/, /fell?ipe/, /pedro henrique/, /vic?tor|vitin/, /erivaldo/] } };
function mbPresenteDia(doc, dia, pix) {
  const p = MB_PRESENTE[dia], out = {};
  if (!p) return out;
  const texto = (k) => `${(pix[k] || {}).nome || ""} ${k.split("@")[0]}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");
  // quem está cadastrado vem primeiro, para a escolha não mudar durante o dia
  const ks = [...new Set([...Object.keys(pix).sort(), ...Object.keys({ ...mbZeDoDia(doc, dia), ...(doc.ifoodPorDia || {})[dia] }).sort()])];
  for (const q of p.quem) {
    const k = ks.find((x) => q.test(texto(x)));
    if (k) out[k] = p.valor;
  }
  return out;
}
const mbPresentes = (doc, pix) => Object.fromEntries(mbDias(doc.segunda).filter((d) => MB_PRESENTE[d]).map((d) => [d, mbPresenteDia(doc, d, pix)]));
// v2027.01.01zb: entregas do nosso app (pedido do cliente pelo site). Não ficam no documento da semana: são contadas de entrega_rota, uma linha por pedido, então não repetem.
// Valor (Tálisson, 01/01): R$ 5,50 no dia e R$ 1,50 na segunda se a semana bater a meta; sem extra, como o iFood
const MB_APP = { dia: 5.5, meta: 1.5, alvo: 82, limite: 600000 };
// v2027.01.01zp (Tálisson, 01/01): os R$ 1,50 dependem da liberação dos pedidos da LOJA, não da do Zé: % dos pedidos de entrega em que o motoqueiro saiu em até 10 min desde que o pedido chegou.
// Conta a 1ª saída. Pedido que passou dos 10 min sem ninguém sair já conta como atrasado; cancelado não conta. Dia = o da chegada, virando às 6h
async function mbLib(db, segs) {
  const t = Date.now(), zero = (d) => Date.parse(d + "T09:00:00Z"), out = {};
  let l = [];
  try {
    l = (await db.prepare(`SELECT date(t.chegou/1000-32400,'unixepoch') AS dia, t.motoboy AS k, COUNT(*) AS n, SUM(CASE WHEN t.saiu-t.chegou<=${MB_APP.limite} THEN 1 ELSE 0 END) AS bom FROM entrega_tempo t JOIN pedido_entrega p ON p.codigo=t.codigo JOIN vendas_montadas v ON v.id=p.id WHERE t.chegou>=? AND t.chegou<? AND v.status<>'cancelada' AND (t.saiu IS NOT NULL OR t.chegou<?) GROUP BY dia, k`).bind(zero(segs.reduce((a, b) => (a < b ? a : b))), zero(mbMais(segs.reduce((a, b) => (a > b ? a : b)), 7)), t - MB_APP.limite).all()).results || [];
  } catch (e) { if (!entSemTabela(e)) throw e; }
  for (const seg of segs) {
    const s = { n: 0, bom: 0, por: {} }, fim = mbMais(seg, 6);
    for (const x of l) if (x.dia >= seg && x.dia <= fim) {
      s.n += x.n; s.bom += x.bom;
      if (x.k) { const p = (s.por[x.k] = s.por[x.k] || { n: 0, bom: 0 }); p.n += x.n; p.bom += x.bom; }
    }
    // arredonda para baixo: nunca diz que bateu sem ter batido
    out[seg] = { ...s, valor: s.n ? Math.floor((s.bom * 1000) / s.n) / 10 : null, meta: MB_APP.alvo };
  }
  return out;
}
async function mbApp(db, de, ate) {
  const out = {};
  try {
    for (const x of (await db.prepare("SELECT dia, motoboy, COUNT(*) AS n FROM entrega_rota WHERE dia>=? AND dia<=? AND estado='entregue' GROUP BY dia, motoboy").bind(de, ate).all()).results || []) (out[x.dia] = out[x.dia] || {})[x.motoboy] = x.n;
  } catch (e) { if (!entSemTabela(e)) throw e; }
  return out;
}
const mbSaidaPix = async (db, doc) => ({ ...mbSaida(doc), appLib: (await mbLib(db, [doc.segunda]))[doc.segunda], appPorDia: await mbApp(db, doc.segunda, mbMais(doc.segunda, 6)), pixDia: await mbPixLancado(db, doc.segunda, mbMais(doc.segunda, 6)), presente: mbPresentes(doc, (await lerMeta(db, MB_PIX)) || {}) });
// quanto o motoboy tem a receber no dia: fixo e extra do Zé, o fixo do iFood e o adicional digitado em reais
function mbDevido(doc, dia, k, pix, app) {
  const ze = mbZeDoDia(doc, dia)[k] || 0, ifood = ((doc.ifoodPorDia || {})[dia] || {})[k] || 0, adicional = ((doc.adicPorDia || {})[dia] || {})[k] || 0, presente = mbPresenteDia(doc, dia, pix)[k] || 0, v = mbValorDia(dia);
  return { ze, ifood, app, adicional, presente, valor: Math.round((ze * (v.fixo + v.extra) + ifood * v.ifood + app * MB_APP.dia + adicional + presente) * 100) / 100 };
}
async function motoboys(db, env, sessao, metodo, caminho, corpo, origem) {
  if (!(await mbPode(db, sessao))) throw new Erro(403, "peça ao administrador para liberar as Entregas Motoboy para você");
  // mexer na chave Pix muda para onde vai o dinheiro: continua só com o administrador, assim como importar arquivo
  if (metodo === "POST" && (caminho === "/api/motoboys/pix" || caminho === "/api/motoboys/importar")) exigirAdmin(sessao);
  if (metodo === "GET" && caminho === "/api/motoboys") {
    const r = await db.prepare("SELECT valor FROM meta WHERE chave LIKE 'motoboys_%' ORDER BY chave DESC LIMIT 26").all();
    const semanas = r.results.map((x) => { try { return JSON.parse(x.valor); } catch { return null; } }).filter(Boolean);
    // a semana anterior sempre aparece, e também as 3 antes dela que não tenham chegado
    const anterior = mbAnterior();
    for (let i = 0; i < 4; i++) {
      const segunda = mbMais(anterior, -7 * i);
      if (!semanas.some((s) => s.segunda === segunda)) semanas.push({ segunda, numero: mbNumero(segunda) });
    }
    const atual = mbMais(anterior, 7);
    if (!semanas.some((s) => s.segunda === atual)) semanas.push({ segunda: atual, numero: mbNumero(atual) });
    semanas.sort((x, y) => (x.segunda < y.segunda ? 1 : -1));
    const lancado = await mbPixLancado(db, semanas[semanas.length - 1].segunda, mbMais(atual, 6));
    const doPix = (seg) => Object.fromEntries(mbDias(seg).filter((x) => lancado[x]).map((x) => [x, lancado[x]]));
    const pix = (await lerMeta(db, MB_PIX)) || {};
    const app = await mbApp(db, semanas[semanas.length - 1].segunda, mbMais(atual, 6)), doApp = (seg) => Object.fromEntries(mbDias(seg).filter((x) => app[x]).map((x) => [x, app[x]]));
    const lib = await mbLib(db, semanas.map((x) => x.segunda));
    return { app: MB_APP, semanas: semanas.map((x) => ({ ...mbSaida(x), appLib: lib[x.segunda], appPorDia: doApp(x.segunda), pixDia: doPix(x.segunda), presente: mbPresentes(x, pix) })), anterior, atual, hoje: mbHojeAs6(), extra: MB_EXTRA, pix };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/pix") {
    const d = await corpo();
    const k = String(d.motoboy ?? "").trim().toLowerCase().slice(0, 120);
    if (!k) throw new Erro(400, "motoboy inválido");
    const nome = String(d.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const chave = String(d.chave ?? "").trim() ? mbPixChave(d.chave) : "";
    const pix = (await lerMeta(db, MB_PIX)) || {};
    if (nome || chave) pix[k] = { nome, chave };
    else delete pix[k];
    // o que já foi lançado e ainda não foi pago passa a usar a chave nova
    if (chave) await db.prepare("UPDATE pix_pagar SET chave=?, rev=rev+1, alterado_em=?, alterado_por=? WHERE motoboy IS NOT NULL AND substr(motoboy,12)=? AND status='pendente' AND chave<>?").bind(chave, agora(), sessao.nome, k, chave).run();
    await db.batch([sqlMeta(db, MB_PIX, pix), sqlRegistro(db, sessao.nome, null, chave ? "entregas motoboy: Pix cadastrado" : "entregas motoboy: Pix retirado", { motoboy: k })]);
    return { ok: true, pix };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/importar") {
    const doc = await mbGravarZe(db, await corpo(), "arquivo importado", sessao.nome);
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/dia") {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const dia = String(d.dia || "");
    if (!mbDias(seg).includes(dia)) throw new Erro(400, "dia inválido");
    const hoje = mbHojeAs6();
    if (dia > hoje) throw new Erro(400, "esse dia ainda não chegou");
    const lido = await mbLerDia(env, dia);
    // dia em andamento: guarda à parte (a leitura definitiva é feita depois das 6h) e vê quem ainda está com pedido na rua
    let rua = null;
    if (dia === hoje) {
      try {
        rua = {};
        for (const o of (await zvChamar(env, ZV_ABERTOS, {})).activeOrders || []) {
          const q = String((o.delivery && o.delivery.courier && o.delivery.courier.email) || "").trim().toLowerCase();
          if (q && ["DM_ACCEPTED", "DM_PICKED_UP", "DM_EN_ROUTE"].includes(o.status)) rua[q] = (rua[q] || 0) + 1;
        }
      } catch (_) {
        rua = null; // sem essa informação a conta continua certa
      }
    }
    const doc = await mbAlterar(db, seg, (x) => {
      const ant = x || { segunda: seg, numero: mbNumero(seg) }, zeParcial = { ...ant.zeParcial };
      delete zeParcial[dia];
      return dia === hoje ? { ...ant, zeParcial: { ...zeParcial, [dia]: { por: lido, rua, em: agora() } } } : { ...ant, zeParcial, zeDias: { ...ant.zeDias, [dia]: lido } };
    });
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  // v2026.12.31zc: como está a meta da semana em andamento
  if (metodo === "POST" && caminho === "/api/motoboys/parcial") {
    const seg = mbMais(mbAnterior(), 7);
    const m = await mbLerMeta(env, seg, mbHojeAs6());
    const doc = await mbAlterar(db, seg, (x) => ({ ...(x || { segunda: seg, numero: mbNumero(seg) }), parcial: { valor: m.valor, meta: m.meta ?? 82, em: agora() } }));
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  // v2026.12.31zc: fim do dia: iFood de um motoboy naquele dia, e marcar (ou desfazer) que ele já recebeu
  if (metodo === "POST" && (caminho === "/api/motoboys/dia-ifood" || caminho === "/api/motoboys/dia-pago" || caminho === "/api/motoboys/dia-pix" || caminho === "/api/motoboys/dia-adicional")) {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const dia = String(d.dia || "");
    const k = String(d.motoboy ?? "").trim().toLowerCase().slice(0, 120);
    if (!mbDias(seg).includes(dia) || dia > mbHojeAs6()) throw new Erro(400, "dia inválido");
    if (!k) throw new Erro(400, "motoboy inválido");
    const lida = (ant) => {
      if (!ant || !mbZeDoDia(ant, dia)) throw new Erro(400, "leia primeiro as entregas do Zé desse dia");
      return ant;
    };
    if (caminho === "/api/motoboys/dia-ifood") {
      const n = Number(d.ifood);
      if (!Number.isInteger(n) || n < 0 || n > 500) throw new Erro(400, "número de entregas do iFood inválido");
      const doc = await mbAlterar(db, seg, (x) => mbIfoodDoDia(lida(x), dia, k, n));
      await db.batch([sqlRegistro(db, sessao.nome, null, "entregas motoboy: iFood do dia", { dia, motoboy: k, ifood: n })]);
      return { ok: true, semana: await mbSaidaPix(db, doc) };
    }
    // v2026.12.31zf: adicional de algumas entregas, em reais, digitado por dia. É pago no dia e não entra na meta.
    if (caminho === "/api/motoboys/dia-adicional") {
      const v = Math.round(Number(d.adicional) * 100) / 100;
      if (typeof d.adicional !== "number" || !(v >= 0) || v > 1000) throw new Erro(400, "confira o adicional: use um valor até R$ 1.000,00");
      const doc = await mbAlterar(db, seg, (x) => {
        const ant = lida(x), doDia = { ...((ant.adicPorDia || {})[dia] || {}) };
        if (v) doDia[k] = v;
        else delete doDia[k];
        return { ...ant, adicPorDia: { ...ant.adicPorDia, [dia]: doDia } };
      });
      await db.batch([sqlRegistro(db, sessao.nome, null, "entregas motoboy: adicional do dia", { dia, motoboy: k, adicional: v })]);
      return { ok: true, semana: await mbSaidaPix(db, doc) };
    }
    const doApp = async () => ((await mbApp(db, dia, dia))[dia] || {})[k] || 0;
    const doPix = async () => ((await mbPixLancado(db, dia, dia))[dia] || {})[k] || { pago: 0 };
    // lança (ou acerta) o Pix do que falta pagar; a chave e o valor saem do servidor, não da tela
    if (caminho === "/api/motoboys/dia-pix") {
      const l = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(mbChave(seg)).first();
      const ant = lida(l && JSON.parse(l.valor)), pix = (await lerMeta(db, MB_PIX)) || {}, c = mbDevido(ant, dia, k, pix, await doApp()), px = await doPix(), ja = ((ant.pagos || {})[dia] || {})[k];
      const quem = pix[k] || {}, nome = quem.nome || k.split("@")[0];
      if (!quem.chave) throw new Erro(400, "falta cadastrar a chave Pix dele; peça ao administrador");
      const jaPago = Math.round(((ja ? ja.valor : 0) + px.pago) * 100) / 100, falta = Math.round((c.valor - jaPago) * 100) / 100;
      if (Math.abs(c.valor - Number(d.valor)) > 0.001 || Math.abs(jaPago - (Number(d.jaPago) || 0)) > 0.001) throw new Erro(409, "o valor mudou; atualize e confira de novo");
      if (!(falta > 0)) throw new Erro(409, "não falta pagar nada a ele nesse dia");
      if (px.pend && px.pend.valor === falta) throw new Erro(409, `${px.pend.por} já lançou este Pix às ${px.pend.em.slice(11, 16)}`);
      const centavos = Math.round(falta * 100), detalhe = `Entregas de ${dia.slice(8)}/${dia.slice(5, 7)}: ${c.ze} Zé${c.ifood ? ` + ${c.ifood} iFood` : ""}${c.app ? ` + ${c.app} do nosso app` : ""}${c.adicional ? ` + ${pixBrl(Math.round(c.adicional * 100))} de adicional` : ""}${c.presente ? ` + ${pixBrl(c.presente * 100)} de ano novo` : ""}${jaPago ? ` (só a diferença, já recebeu ${pixBrl(Math.round(jaPago * 100))})` : ""}`;
      // só grava se as entregas e os pagamentos do dia continuam como foram lidos aqui em cima
      let r = null;
      try {
        r = px.pend
          ? await db.prepare("UPDATE pix_pagar SET empresa=?, chave=?, centavos=?, produtos=?, rev=rev+1, alterado_em=?, alterado_por=? WHERE id=? AND status='pendente' AND rev=? AND (SELECT valor FROM meta WHERE chave=?)=?").bind(nome, quem.chave, centavos, detalhe, agora(), sessao.nome, px.pend.id, px.pend.rev, mbChave(seg), l.valor).run()
          : await db.prepare("INSERT INTO pix_pagar (criado_em, por, empresa, chave, centavos, produtos, tipo, motoboy) SELECT ?,?,?,?,?,?,'pix',? WHERE (SELECT valor FROM meta WHERE chave=?)=?").bind(agora(), sessao.nome, nome, quem.chave, centavos, detalhe, mbPixRef(dia, k), mbChave(seg), l.valor).run();
      } catch (e) {
        if (!/unique/i.test(String((e && e.message) || e))) throw e;
      }
      if (!(r && r.meta && r.meta.changes)) throw new Erro(409, "outra pessoa mexeu agora neste pagamento; atualize e confira de novo");
      await db.batch([sqlRegistro(db, sessao.nome, null, px.pend ? "entregas motoboy: acertou o Pix do dia" : "entregas motoboy: lançou o Pix do dia", { dia, motoboy: k, valor: falta })]);
      const aviso = await pixAvisar(db, env, origem, px.pend ? "Pix de motoboy mudou de valor" : "Pix de motoboy a pagar", [`${pixBrl(centavos)} para ${nome}`, detalhe, `Lançado por ${sessao.nome}`], null, "pix").catch(() => null);
      return { ok: true, aviso, semana: await mbSaidaPix(db, ant) };
    }
    let valor = null;
    const doc = await mbAlterar(db, seg, async (x) => {
      const ant = lida(x), doDia = { ...((ant.pagos || {})[dia] || {}) };
      if (d.desfazer) delete doDia[k];
      else {
        const { ze, ifood, app, adicional, presente, valor: total } = mbDevido(ant, dia, k, (await lerMeta(db, MB_PIX)) || {}, await doApp()), ja = doDia[k], px = await doPix();
        if (px.pend) throw new Erro(409, `este pagamento já está no contas a pagar, lançado por ${px.pend.por}`);
        const antes = Math.round(((ja ? ja.valor : 0) + px.pago) * 100) / 100;
        valor = Math.round((total - px.pago) * 100) / 100; // a parte que não foi pelo Pix lançado
        if (ja && antes === total) throw new Erro(409, `${ja.por} já marcou este pagamento às ${ja.em.slice(11, 16)}`);
        // só marca o mesmo valor (e o mesmo já pago) que estava na tela
        if (Math.abs(total - Number(d.valor)) > 0.001 || Math.abs(antes - (Number(d.jaPago) || 0)) > 0.001 || valor <= 0) throw new Erro(409, "o valor mudou; atualize e confira de novo");
        doDia[k] = { ze, ifood, ...(app ? { app } : {}), ...(adicional ? { adicional } : {}), ...(presente ? { presente } : {}), valor, forma: "dinheiro", em: agora(), por: sessao.nome };
      }
      return { ...ant, pagos: { ...ant.pagos, [dia]: doDia } };
    }, d.desfazer ? "" : mbPixRef(dia, k));
    await db.batch([sqlRegistro(db, sessao.nome, null, d.desfazer ? "entregas motoboy: desfez o pagamento do dia" : "entregas motoboy: pagou o dia", { dia, motoboy: k, valor })]);
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  // com os 7 dias lidos: soma as entregas e lê se a semana bateu a meta
  if (metodo === "POST" && caminho === "/api/motoboys/fechar") {
    const seg = mbSegunda((await corpo()).segunda);
    if (seg > mbAnterior()) throw new Erro(400, "essa semana ainda não terminou");
    const ant = await lerMeta(db, mbChave(seg));
    if (!ant || mbSaida(ant).faltaDias.length) throw new Erro(400, "ainda falta ler algum dia da semana");
    const motoboysZe = {};
    for (const d of mbDias(seg)) for (const [k, n] of Object.entries((ant.zeDias || {})[d] || {})) motoboysZe[k] = (motoboysZe[k] || 0) + n;
    const m = await mbLerMeta(env, seg);
    const doc = await mbGravarZe(db, { segunda: seg, numero: mbNumero(seg), liberacao: m.valor, meta: m.meta ?? 82, motoboys: motoboysZe }, "site (Seu Zé)", sessao.nome);
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  // v2026.12.28j: o que os motoboys já receberam, por grupo de dias: { grupo: { fixo, extra, meta } }
  if (metodo === "POST" && caminho === "/api/motoboys/recebido") {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const ant = await lerMeta(db, mbChave(seg));
    if (!ant) throw new Erro(404, "semana não encontrada");
    const recebido = {};
    for (const g of mbGrupos(seg) || [{ chave: "semana" }]) {
      const m = d.recebido && d.recebido[g.chave];
      if (!m || ["fixo", "extra", "meta"].some((x) => typeof m[x] !== "boolean")) throw new Erro(400, "atualize a página e marque de novo");
      recebido[g.chave] = { fixo: m.fixo, extra: m.extra, meta: m.meta };
    }
    const doc = { ...ant, recebido };
    await db.batch([sqlMeta(db, mbChave(seg), doc), sqlRegistro(db, sessao.nome, null, "entregas motoboy: marcou o que já receberam", { segunda: seg, recebido })]);
    return { ok: true, recebido };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/ifood") {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const ant = await lerMeta(db, mbChave(seg));
    if (!ant) throw new Erro(404, "semana não encontrada");
    // semana com extra: o iFood vem separado pelos dias de mesmo valor; "ifood" continua sendo o total da semana
    const grupos = mbGrupos(seg);
    let ifood, porDias = {};
    if (grupos) {
      if (!d.ifoodDias) throw new Erro(400, "atualize a página: nesta semana o iFood é separado por dia");
      ifood = {};
      const ifoodDias = {};
      for (const g of grupos) {
        ifoodDias[g.chave] = mbContagem(d.ifoodDias[g.chave], "iFood");
        for (const [k, n] of Object.entries(ifoodDias[g.chave])) ifood[k] = (ifood[k] || 0) + n;
      }
      porDias = { ifoodDias };
    } else ifood = mbContagem(d.ifood, "iFood");
    const doc = { ...ant, ifood, ...porDias, ifoodPor: sessao.nome, ifoodEm: agora() };
    await db.batch([sqlMeta(db, mbChave(seg), doc), sqlRegistro(db, sessao.nome, null, "entregas motoboy: iFood digitado", { segunda: seg, ifood, ...porDias })]);
    return { ok: true, semana: await mbSaidaPix(db, doc) };
  }
  throw new Erro(404, "endereço não encontrado");
}

// ------------------------------------------------------------ v2026.12.24c: motoqueiros em rota e metas do Zé, ao vivo no painel
// Só LÊ, com o mesmo login do "Buscar pedidos agora" (ZE_USUARIO e ZE_SENHA) e as mesmas consultas do portal Seu Zé.
// v2026.12.28r: "na loja" = quem está em rota agora ou entregou pedido do Zé nos últimos 30 minutos. A hora da entrega vem do
// detalhe de cada pedido (statusHistories), porque a lista só traz a hora em que o cliente pediu. Lê no máximo 1 vez por minuto; as metas, a cada 20 min.
const ZV_CHAVE = "ze_vivo";
const ZV_JANELA = 30 * 60000;
const ZV_PEDIDOS_MS = 2 * 3600000; // olha os pedidos feitos nas últimas 2 horas (a entrega mais demorada vista levou 26 min)
const ZV_LISTA = `query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) {
  orderHistory(pagination: $pagination period: $period) { number date status courierEmail delivery { type } customer { name } charging { total } } }`;
const zvMs = (x) => {
  const s = String(x || "");
  return Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z"); // o Zé manda a hora em UTC, às vezes sem dizer
};
// pedidos entregues por motoqueiro há pouco: { número: [login, hora da entrega, hora em que saiu para ela] }. O detalhe de cada pedido é lido uma vez só.
async function zvEntregas(env, antes, t) {
  const hora = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 19) + "-03:00";
  const period = { start: hora(t - ZV_PEDIDOS_MS), end: hora(t + 60000) };
  const achados = new Map();
  for (let page = 1; page <= 10; page++) {
    const lote = (await zvChamar(env, ZV_LISTA, { pagination: { page, perPage: 50 }, period })).orderHistory || [];
    const n = achados.size;
    for (const o of lote) achados.set(String(o.number), o);
    if (!lote.length || achados.size === n) break;
  }
  await cancZe(env.DB, [...achados.values()]); // v2027.01.02z
  const out = {};
  const novos = [];
  for (const [num, o] of achados) {
    const q = String(o.courierEmail || "").trim().toLowerCase();
    if (!q || o.status !== "DELIVERED" || (o.delivery && o.delivery.type === "PICKUP")) continue;
    if (antes && antes[num]) out[num] = antes[num];
    else novos.push([num, q]);
  }
  // um pedido por chamada (o Zé não aceita vários na mesma), 5 por vez e no máximo 25 por leitura; o que faltar fica para a próxima
  let faltou = Math.max(0, novos.length - 25);
  const agoraLe = novos.slice(-25);
  for (let k = 0; k < agoraLe.length; k += 5) {
    await Promise.all(
      agoraLe.slice(k, k + 5).map(async ([num, q]) => {
        try {
          const r = await zvChamar(env, `query { sellerOrderDetail(number: ${JSON.stringify(num)}) { statusHistories { date status } } }`, {});
          const horas = (...st) => ((r.sellerOrderDetail || {}).statusHistories || []).filter((x) => st.includes(x.status)).map((x) => zvMs(x.date)).filter(Number.isFinite);
          const h = horas("DELIVERED");
          const saiu = horas("DM_PICKED_UP", "DM_EN_ROUTE");
          if (h.length) out[num] = [q, Math.max(...h), ...(saiu.length ? [Math.max(...saiu)] : [])];
          else faltou++;
        } catch (_) {
          faltou++;
        }
      }),
    );
    if (k === 0 && faltou >= 5 && !Object.keys(out).length) break; // o Zé está recusando: não insiste
  }
  return { out, faltou };
}
const ZV_ABERTOS = "query sellerActiveOrders { activeOrders { number status delivery { courier { email } } } }";
// v2027.01.02s: pedidos em separação no painel. Mesmos campos da tela Pedidos Pendentes do Seu Zé (elapsedTime = segundos desde que o pedido entrou)
const ZV_ABERTOS2 = "query sellerActiveOrders { activeOrders { number status date elapsedTime customer { name } delivery { type courier { email } } } }";
// v2027.01.02za: a mesma pergunta com os produtos do pedido (quadro do computador)
const ZV_ABERTOS3 = ZV_ABERTOS2.replace("customer { name }", "customer { name } items { name amount }");
const pdItens = (l) => (Array.isArray(l) ? l : []).slice(0, 60).map(([q, nome, cod]) => [Number(q) || 0, String(nome || "").trim().slice(0, 90), ...(cod ? [String(cod)] : [])]).filter((x) => x[0] > 0 && x[1]);
const ZV_EXPIRA = 59 * 60000; // retirada aceita: o Seu Zé mostra "até" 59 minutos depois do pedido
const ZV_NOVO = 3 * 60000; // pedido novo sem aceitar expira em 3 minutos
// só espelho: os novos, esperando aceitar, e os aceitos que ainda não saíram da loja (colunas "Novos" e "Em separação" do Seu Zé)
function zvSeparacao(abertos, t) {
  const sep = [];
  for (const o of abertos) {
    const nv = ["PENDING", "TRANSFERED"].includes(o.status);
    if (!nv && !["POC_ACCEPTED", "DM_ACCEPTED"].includes(o.status)) continue;
    const dt = zeHoraLocal(o.date), pedido = dt ? msDe(dt) : null, tipo = (o.delivery && o.delivery.type) || "";
    const de = o.elapsedTime != null && Number.isFinite(Number(o.elapsedTime)) ? t - Number(o.elapsedTime) * 1000 : pedido;
    sep.push({ n: String(o.number || ""), cl: String((o.customer && o.customer.name) || "").trim().split(/\s+/)[0].slice(0, 20), tipo: ZE_ENTREGA[tipo] || "", de, its: pdItens((o.items || []).map((i) => [i && i.amount, i && i.name])), ...(nv ? { nv: 1, ...(o.status === "PENDING" && pedido ? { ate: pedido + ZV_NOVO } : {}) } : tipo === "PICKUP" && pedido ? { ate: pedido + ZV_EXPIRA } : {}) });
  }
  const conta = (...l) => abertos.filter((o) => l.includes(o.status)).length;
  return { sep: sep.slice(0, 60), novos: conta("PENDING", "TRANSFERED"), rua: conta("DM_PICKED_UP", "DM_EN_ROUTE") };
}
const ZV_METAS = {
  tenMinutesDeliveryReleaseRate: "Liberação em 10 minutos",
  idealPortfolioRate: "Portfólio ideal",
  thirtyFiveMinutesDeliveryAccurateRate: "Entrega em até 35 minutos",
  deliveryTrackingAccuracyRate: "Rastreio das entregas",
  fillRate: "Pedidos aceitos",
  availabilityRate: "Loja disponível no aplicativo",
  orderRating: "Avaliação dos clientes",
};
const ZV_KPIS = `query sellerKpis($filters: KpiFilterInput) { kpis(filters: $filters) { general { ${Object.keys(ZV_METAS)
  .map((k) => k + " { type value operationalIncentive { kpiLevels { target } } }")
  .join(" ")} } } }`;
// v2026.12.29zt: a barra "Portfolio ideal" da tela Estoque de Produtos do Seu Zé (produtos ligados agora ÷ produtos da lista).
// É diferente da meta "Portfólio ideal", que é a média da semana.
const ZV_LISTAS = `query sellerRecommendedLists($isActive: Boolean!) { recommendedLists(isActive: $isActive) {
  id name insights { totalProducts totalActiveProducts activeProductsPercentage lastUpdatedAt } } }`;
function zvAcharPortfolio(listas) {
  const limpo = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
  return (listas || []).find((l) => limpo(l.name) === "portfolio ideal");
}
function zvLerPortfolio(listas) {
  const x = zvAcharPortfolio(listas);
  const i = x && x.insights;
  if (!i || i.activeProductsPercentage == null || !(Number(i.totalProducts) > 0)) return null;
  const pct = Number(i.activeProductsPercentage);
  return Number.isFinite(pct) ? { pct, ativos: Number(i.totalActiveProducts) || 0, total: Number(i.totalProducts) } : null;
}
// v2026.12.29zu: QUAIS são os produtos do portfólio ideal. É o mesmo filtro da tela Estoque de Produtos do Seu Zé quando se toca na barra
// (recommendedListId). A lista muda pouco: lê de 6 em 6 horas, quando alguém abre a tela, e guarda. Se falhar, fica a última lida.
const ZP_CHAVE = "ze_portfolio";
const ZP_CADA = 6 * 3600000;
const ZP_ITENS = `query sellerProductInventory($filters: ProductInventoryFiltersInput! $pagination: PaginationInput!) {
  productInventory(filters: $filters, pagination: $pagination) { items { productVariantId } paginationInfo { page perPage total } } }`;
// v2026.12.31zh: um de cada vez, sem dividir a mesma espera entre visitas. O Cloudflare descarta o que uma visita estava fazendo
// quando ela termina (ou a pessoa fecha a tela); quem esperasse por ela ficava travado para sempre ("This promise was created by a
// request that has since ended"). Aqui cada visita espera com o próprio relógio, confere de novo e, passado o limite, faz ela mesma.
const emUso = {};
async function umPorVez(nome, limiteMs, fazer) {
  while (emUso[nome] && Date.now() - emUso[nome].em < limiteMs) await new Promise((ok) => setTimeout(ok, 150));
  const eu = (emUso[nome] = { em: Date.now() });
  try {
    return await fazer();
  } finally {
    if (emUso[nome] === eu) delete emUso[nome];
  }
}
async function zpLer(db, env, antes) {
  const t = Date.now();
  let d;
  try {
    const lista = zvAcharPortfolio((await zvChamar(env, ZV_LISTAS, { isActive: true })).recommendedLists);
    if (!lista || !lista.id) throw new Error("o Zé não mandou a lista do portfólio ideal");
    const ids = new Set();
    let total = 0;
    for (let page = 1; page <= 20; page++) {
      const r = (await zvChamar(env, ZP_ITENS, { filters: { recommendedListId: lista.id }, pagination: { page, perPage: 50 } })).productInventory || {};
      const n = ids.size;
      for (const x of r.items || []) if (x && x.productVariantId != null) ids.add(String(x.productVariantId));
      total = Number(r.paginationInfo && r.paginationInfo.total) || 0;
      if (ids.size === n || ids.size >= total) break;
    }
    // lista pela metade, ou o estoque inteiro (filtro ignorado), pintaria produto errado
    const barra = Number(lista.insights && lista.insights.totalProducts) || 0;
    if (!ids.size || ids.size < total || (barra && ids.size > barra * 1.5)) throw new Error(`a lista do portfólio veio com ${ids.size} de ${total || barra}`);
    d = { ids: [...ids], em: t, erro: null, esperarAte: 0 };
  } catch (e) {
    d = { ...antes, erro: String((e && (e.texto || e.message)) || e).slice(0, 200), esperarAte: t + 10 * 60000 };
  }
  await sqlMeta(db, ZP_CHAVE, d).run();
  return d;
}
async function zvProdutosPortfolio(db, env) {
  const d = (await lerMeta(db, ZP_CHAVE)) || {};
  const t = Date.now();
  const sai = (x) => ({ ids: x.ids || null, em: x.em || null, erro: x.erro || null });
  if (!zvLigado(env) || t - (d.em || 0) < ZP_CADA || t < (d.esperarAte || 0)) return sai(d);
  const lendo = umPorVez("portfolio", 20000, async () => {
    const x = (await lerMeta(db, ZP_CHAVE)) || {}; // outra visita pode ter acabado de ler
    return Date.now() - (x.em || 0) < ZP_CADA || Date.now() < (x.esperarAte || 0) ? x : zpLer(db, env, x);
  });
  // o Zé demorando não segura a tela: ela abre com a última lista
  return sai(await Promise.race([lendo.catch(() => d), new Promise((ok) => setTimeout(() => ok(d), 8000))]));
}
let zvSessao = null, // login do Zé, só na memória do servidor (não vai para o banco)
  zvFundo = 0;
const zvNova = () => !zvSessao || Date.now() - zvSessao.em > 20 * 60000;
// motoqueiros e vendas pedem ao mesmo tempo: um login só
const zvEntrar = (env) =>
  umPorVez("login", 10000, async () => {
    if (!zvNova()) return; // outra visita acabou de entrar
    const cookies = [];
    const l = await zeChamar(ZE_LOGIN, { username: String(env.ZE_USUARIO).trim(), password: String(env.ZE_SENHA).trim() }, null, cookies);
    const token = l.login && l.login.accessToken;
    if (!token) throw new Erro(502, "o Seu Zé não aceitou o login guardado no Cloudflare");
    cookies.push("seu_ze_access_token=" + token);
    zvSessao = { token, cookies, em: Date.now() };
  });
async function zvChamar(env, query, variaveis) {
  for (let vez = 0; ; vez++) {
    const nova = zvNova();
    if (nova) await zvEntrar(env);
    const sessao = zvSessao;
    if (!sessao) continue; // outra visita acabou de descartar o login
    try {
      return await zeChamar(query, variaveis, sessao.token, sessao.cookies);
    } catch (e) {
      if (zvSessao === sessao) zvSessao = null;
      if (nova || vez) throw e; // login velho: entra de novo só uma vez
    }
  }
}
function zvLerMetas(g) {
  const out = [];
  for (const [k, nome] of Object.entries(ZV_METAS)) {
    const x = g && g[k];
    if (!x) continue;
    const pct = k !== "orderRating";
    const num = (v) => {
      const n = v == null || v === "" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.round((pct && n <= 1 ? n * 100 : n) * 100) / 100 : null;
    };
    const alvos = ((x.operationalIncentive && x.operationalIncentive.kpiLevels) || []).map((n) => num(n.target)).filter((n) => n != null);
    // a meta é o primeiro nível do incentivo; a de 10 minutos tem 82% como padrão (igual às Entregas Motoboy)
    const meta = alvos.length ? Math.min(...alvos) : k === "tenMinutesDeliveryReleaseRate" ? 82 : null;
    out.push({ id: k, nome, valor: num(x.value), meta, pct });
  }
  return out;
}
async function zvAtualizar(db, env, idadeMs) {
  const d = (await lerMeta(db, ZV_CHAVE)) || {};
  const t = Date.now();
  if (t - (d.em || 0) < idadeMs || t < (d.esperarAte || 0)) return d;
  try {
    // se o Zé recusar os campos novos, o quadro dos motoqueiros continua com a pergunta antiga
    let completo = true;
    const semItens = () => zvChamar(env, ZV_ABERTOS2, {}).catch(() => ((completo = false), zvChamar(env, ZV_ABERTOS, {})));
    // recusou os produtos: pergunta sem eles e só tenta de novo meia hora depois
    const r3 = t < (d.semIt || 0) ? null : await zvChamar(env, ZV_ABERTOS3, {}).catch(() => ((d.semIt = t + 30 * 60000), null));
    const abertos = (r3 || (await semItens())).activeOrders || [];
    d.pend = completo ? zvSeparacao(abertos, t) : null;
    const rota = {};
    for (const o of abertos) {
      const q = String((o.delivery && o.delivery.courier && o.delivery.courier.email) || "").trim().toLowerCase();
      if (q && ["DM_ACCEPTED", "DM_PICKED_UP", "DM_EN_ROUTE"].includes(o.status)) rota[q] = (rota[q] || 0) + 1;
    }
    const vistos = {};
    for (const [q, em] of Object.entries(d.vistos || {})) if (t - em <= ZV_JANELA) vistos[q] = em;
    for (const q of Object.keys(rota)) vistos[q] = t;
    delete d.desde;
    try {
      const r = await zvEntregas(env, d.entregas, t);
      d.entregas = r.out;
      d.entregasErro = r.faltou ? `faltou ler ${r.faltou} entrega(s)` : null;
    } catch (e) {
      d.entregasErro = String((e && (e.texto || e.message)) || e).slice(0, 200);
    }
    Object.assign(d, { em: t, rota, vistos, erro: null, esperarAte: 0 });
  } catch (e) {
    d.erro = String((e && (e.texto || e.message)) || e).slice(0, 200);
    d.esperarAte = t + 10 * 60000; // não fica insistindo no login
  }
  if (!d.erro && t - (d.metasEm || 0) > 20 * 60000 && t >= (d.metasEsperar || 0)) {
    try {
      const r = await zvChamar(env, ZV_KPIS, { filters: { granularity: "WEEK", referenceDate: new Date(t).toISOString(), includeOperationalIncentive: true } });
      const metas = zvLerMetas(r.kpis && r.kpis.general);
      if (!metas.length) throw new Error("o Zé não mandou as metas");
      Object.assign(d, { metas, metasEm: t, metasErro: null });
    } catch (e) {
      d.metasErro = String((e && (e.texto || e.message)) || e).slice(0, 200);
      d.metasEsperar = t + 10 * 60000;
    }
  }
  if (!d.erro && t - (d.portEm || 0) > 5 * 60000 && t >= (d.portEsperar || 0)) {
    try {
      const r = await zvChamar(env, ZV_LISTAS, { isActive: true });
      const port = zvLerPortfolio(r.recommendedLists);
      if (!port) throw new Error("o Zé não mandou a barra do portfólio ideal");
      Object.assign(d, { port, portEm: t, portErro: null });
    } catch (e) {
      d.portErro = String((e && (e.texto || e.message)) || e).slice(0, 200);
      d.portEsperar = t + 10 * 60000;
    }
  }
  await sqlMeta(db, ZV_CHAVE, d).run();
  return d;
}
// v2027.01.01c: onde está cada motoqueiro. Com pedido aberto = em rota. Sem pedido, o Zé não diz mais nada: o site supõe que a volta
// leva o mesmo tempo que a última ida (de 5 a 15 min; sem essa hora, 10) e depois disso conta como na loja.
function zvOnde(d, q, t) {
  if ((d.rota || {})[q]) return { onde: "rota", pedidos: d.rota[q] };
  let fim = (d.vistos || {})[q] || 0,
    volta = 10 * 60000,
    entregou = null;
  for (const [quem, em, saiu] of Object.values(d.entregas || {})) {
    if (quem !== q || em < (entregou || 0)) continue;
    entregou = em;
    volta = saiu && saiu < em ? Math.min(15 * 60000, Math.max(5 * 60000, em - saiu)) : 10 * 60000;
  }
  if (entregou) fim = entregou; // a hora da entrega é mais certa que a última vez visto em rota
  return { onde: t - fim < volta ? "voltando" : "loja", entregou };
}
const zvLigado = (env) => !!(String(env.ZE_USUARIO || "").trim() && String(env.ZE_SENHA || "").trim());
function zvUmaVez(db, env, idadeMs) {
  return umPorVez("vivo", 15000, () => zvAtualizar(db, env, idadeMs));
}
// GET /api/ze/vivo (qualquer pessoa logada: não tem valor de venda)
async function zeVivo(db, env, idadeMs = 55000) {
  if (!zvLigado(env)) return { ligado: false };
  const lido = await zvUmaVez(db, env, idadeMs);
  const t = Date.now();
  const d = await entNoVivo(db, lido, t);
  const velho = !d.em || t - d.em > 5 * 60000;
  // em rota agora + visto em rota + entregou, tudo nos últimos 30 minutos, cada pessoa uma vez
  const loja = [
    ...new Set([
      ...Object.keys(d.rota || {}),
      ...Object.keys(d.vistos || {}).filter((q) => t - d.vistos[q] <= ZV_JANELA),
      ...Object.values(d.entregas || {}).filter(([, em]) => t - em <= ZV_JANELA).map(([q]) => q),
    ]),
  ];
  const pix = (await lerMeta(db, MB_PIX)) || {}; // só o nome cadastrado nas Entregas Motoboy; a chave não sai daqui
  const nomeDe = (q) => String((pix[q] || pix[q.split("@")[0]] || {}).nome || "").trim() || null;
  return {
    ligado: true,
    em: d.em || null,
    velho,
    t,
    pend: velho ? null : d.pend || null, // v2027.01.02s: em separação agora (sem valor de venda)
    erro: d.erro || null,
    agora: velho ? [] : Object.keys(d.rota || {}),
    loja: velho ? [] : loja.map((q) => ({ q, nome: nomeDe(q), ...zvOnde(d, q, t) })),
    incompleto: !!d.entregasErro,
    dez: velho ? [] : loja, // telas abertas antes da v2026.12.28r ainda leem "dez" e "desde"
    desde: velho ? null : t - ZV_JANELA,
    metas: d.metas || null,
    metasEm: d.metasEm || null,
    metasErro: d.metasErro || null,
    portfolio: d.port && t - d.portEm < 30 * 60000 ? d.port : null, // número velho não aparece
    portfolioErro: d.portErro || null,
  };
}
// ------------------------------------------------------------ v2026.12.24e: vendas de hoje ao vivo no painel
// Só mostra: não importa pedidos nem mexe nos turnos. A conferência do caixa continua usando o que foi recebido.
// Zé: relê a lista de pedidos do dia no máximo 1 vez por minuto, com o painel aberto.
// iFood: quem lê é a extensão, no computador com o iFood aberto. O painel deixa um pedido a cada 5 min se ela estiver viva.
const VV_CHAVE = "vendas_vivo";
const IV_CHAVE = "ifood_vivo";
const IV_CADA = 5 * 60000;
const IV_JA = 15000; // v2027.01.02y: botão Atualizar do quadro; quem toca várias vezes seguidas não enche o iFood de leitura
const IV_LOGO = 2 * 60000; // v2027.01.02u: se a leitura anterior já voltou, pede outra em 2 min (pedidos novos no painel)
const VV_ANDAMENTO = ["POC_ACCEPTED", "POC_PICKED_UP", "DM_ACCEPTED", "DM_PICKED_UP", "DM_EN_ROUTE", "PENDING"].map((k) => ZE_SITUACAO[k]);
const VV_CANC = /cancel|rejeit|expirad|desconsiderad/i; // v2027.01.02i: os que não viraram venda, para a linha Cancelados
async function vvLerZe(db, env, dia) {
  const ant = (await lerMeta(db, VV_CHAVE)) || {};
  const d = ant.dia === dia ? ant : { dia };
  const t = Date.now();
  if (t - (d.em || 0) < 55000 || t < (d.esperarAte || 0)) return d;
  try {
    const { pedidos } = await zeBuscarPedidos(env, dia, true);
    const soma = (l) => ({ n: l.length, ret: l.filter((p) => p.en === ZE_ENTREGA.PICKUP).length, total: r2(l.reduce((a, p) => a + p.t, 0)) });
    Object.assign(d, {
      em: t,
      ...soma(pedidos.filter((p) => p.st === ZE_SITUACAO.DELIVERED)),
      andamento: soma(pedidos.filter((p) => VV_ANDAMENTO.includes(p.st))),
      canc: pedidos.filter((p) => VV_CANC.test(p.st)).map((p) => ({ n: p.n, dt: p.dt, t: p.t, st: p.st, en: p.en, cl: p.cl, e: p.e })),
      ents: pedidos.filter((p) => p.st === ZE_SITUACAO.DELIVERED && p.e).reduce((m, p) => ((m[p.e] = m[p.e] || [0, 0]), m[p.e][0]++, (m[p.e][1] = r2(m[p.e][1] + p.t)), m), {}), // v2027.01.02j
      erro: null,
      esperarAte: 0,
    });
  } catch (e) {
    d.erro = String((e && (e.texto || e.message)) || e).slice(0, 200);
    d.esperarAte = t + 5 * 60000;
  }
  await sqlMeta(db, VV_CHAVE, d).run();
  return d;
}
// v2027.01.01zm: vendas do nosso app (QR Code, página /pedido) no turno, separadas em retirada e delivery (pedido do Tálisson, 01/01).
// Conta o pedido na hora da baixa, com o valor que entra no Linx: a taxa de entrega entra na soma (v2027.01.01zn) e vai também em "taxas".
// Cancelado e entrega que voltou ficam em "cancelados", separados da venda; o que ainda espera a baixa vai em "abertos". por='QR Code' continua igual quando a loja altera o pedido.
const VV_COLS = "SELECT v.id, v.cliente, v.itens, v.centavos, v.status, v.mudou_em, v.mudou_por, e.id AS ent, r.estado, r.motivo FROM vendas_montadas v";
const VV_JUNTA = " LEFT JOIN pedido_entrega e ON e.id=v.id LEFT JOIN entrega_rota r ON r.id=v.id ";
// pedido alterado (pelo cliente ou pela loja) não é cancelamento: o novo ficou no lugar dele
const VV_CAIU = "((v.status='cancelada' AND COALESCE(v.mudou_por,'')<>'o cliente alterou' AND COALESCE(v.mudou_por,'') NOT LIKE '% (alterou)' AND COALESCE(v.mudou_por,'') NOT LIKE '% (teste)') OR (v.status='lancada' AND r.estado='voltou'))";
function vvCaiu(v) {
  const volta = v.estado === "voltou" ? "O motoqueiro voltou" + (v.motivo ? ": " + v.motivo : "") : "";
  const canc = v.status !== "cancelada" ? "" : v.mudou_por === "venceu sozinho" ? "Venceu, ninguém lançou em 3 horas" : v.mudou_por === CLI_CANCELOU ? "O cliente cancelou pelo aplicativo" : "Cancelado por " + (v.mudou_por || "alguém da loja");
  const quem = volta ? "voltou" : v.mudou_por === "venceu sozinho" ? "tempo" : v.mudou_por === CLI_CANCELOU ? "cliente" : "loja"; // v2027.01.02j
  return { id: v.id, em: v.mudou_em, quem, cliente: v.cliente || "", ent: !!v.ent, total: r2(v.centavos / 100), porque: [volta, canc].filter(Boolean).join(". "), itens: JSON.parse(v.itens).filter((x) => !ehTaxa(x)).map((x) => [x[2], x[1]]) };
}
async function vvLerApp(db, dia) {
  try {
    await venderTabela(db);
    const cr = await db.prepare("SELECT valor FROM config WHERE chave='corte'").first(), corte = cr ? Number(JSON.parse(cr.valor)) || 0 : 6;
    const vira = (d) => d + "T" + String(corte).padStart(2, "0") + ":00:00", fim = new Date(Date.parse(dia + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
    const noDia = VV_COLS + " INDEXED BY vendas_mudou" + VV_JUNTA + "WHERE v.mudou_em>=? AND v.mudou_em<? AND v.por='QR Code' AND ";
    const [feitos, abertos, cairam] = await db.batch([
      db.prepare(noDia + "v.status='lancada' AND COALESCE(r.estado,'')<>'voltou'").bind(vira(dia), vira(fim)),
      db.prepare(VV_COLS + VV_JUNTA + "WHERE v.status='esperando' AND v.por='QR Code'"),
      db.prepare(noDia + VV_CAIU + " ORDER BY v.mudou_em DESC LIMIT 200").bind(vira(dia), vira(fim)),
    ]);
    const soma = (l) => ({ n: l.length, total: r2(l.reduce((a, v) => a + v.centavos, 0) / 100) });
    const ok = feitos.results || [];
    return { em: Date.now(), ret: soma(ok.filter((v) => !v.ent)), del: soma(ok.filter((v) => v.ent)), taxas: r2(ok.reduce((a, v) => a + taxaForaDe(JSON.parse(v.itens)), 0) / 100), abertos: soma(abertos.results || []), cancelados: (cairam.results || []).map(vvCaiu) };
  } catch (e) {
    console.log("vendas do app no painel:", String((e && e.message) || e).slice(0, 200));
    return null; // o painel continua com o Zé e o iFood
  }
}
// v2027.01.02s: pedidos da nossa plataforma (QR Code e Vender) ainda não marcados como pagos. Fica de fora o que já está recebendo a baixa no caixa.
async function vvNaoPagos(db) {
  try {
    await venderTabela(db);
    const l = (await db.prepare("SELECT v.id, v.cliente, v.centavos, v.recebeu, v.criado_em, v.itens, e.id AS ent FROM vendas_montadas v LEFT JOIN pedido_entrega e ON e.id=v.id WHERE v.status='esperando' AND v.tipo='balcao' AND v.envio NOT IN ('bfila','bmontando') AND NOT (v.junto IS NOT NULL AND v.envio IN ('fila','montando')) ORDER BY v.id LIMIT 200").all()).results || [];
    return l.map((v) => {
      const ja = v.recebeu ? JSON.parse(v.recebeu).reduce((a, p) => a + p[1], 0) : 0;
      return { id: v.id, cl: String(v.cliente || "").slice(0, 40), ent: !!v.ent, falta: (v.centavos - ja) / 100, ja: ja / 100, de: msDe(v.criado_em), its: pdItens(JSON.parse(v.itens || "[]").filter((i) => !ehTaxa(i)).map((i) => [i[2], i[1], i[0]])) };
    }).filter((v) => v.falta > 0);
  } catch (e) {
    console.log("não pagos no painel:", String((e && e.message) || e).slice(0, 200));
    return null;
  }
}
// v2027.01.02g: GET /api/vendas/app?de=&ate= (só administrador): vendas do nosso app somadas por dia, para o filtro do painel. Mesmas regras de vvLerApp.
async function vendasAppDias(db, sessao, url) {
  const de = String(url.searchParams.get("de") || ""), ate = String(url.searchParams.get("ate") || "");
  const n = (Date.parse(ate + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86400000;
  if (![de, ate].every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) || !(n >= 0 && n <= 62)) throw new Erro(400, "período inválido");
  if (n > 7 && (await semMesQuem(db)).includes(sessao.id)) throw new Erro(403, "seu acesso não mostra o faturamento do mês");
  await venderTabela(db);
  const cr = await db.prepare("SELECT valor FROM config WHERE chave='corte'").first(), corte = cr ? Number(JSON.parse(cr.valor)) || 0 : 6;
  const vira = (d) => d + "T" + String(corte).padStart(2, "0") + ":00:00", fim = new Date(Date.parse(ate + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
  const feito = "(v.status='lancada' AND COALESCE(r.estado,'')<>'voltou')";
  const [l, cairam] = await db.batch([db.prepare(`SELECT date(v.mudou_em,'-${corte} hours') AS dia, CASE WHEN e.id IS NULL THEN 'ret' ELSE 'del' END AS tipo, COUNT(*) AS n, SUM(v.centavos) AS c FROM vendas_montadas v INDEXED BY vendas_mudou${VV_JUNTA}WHERE v.mudou_em>=? AND v.mudou_em<? AND v.por='QR Code' AND ${feito} GROUP BY 1, 2`).bind(vira(de), vira(fim)),
    // v2027.01.02i: os cancelados vêm um por um, para a lista do painel
    db.prepare(VV_COLS + " INDEXED BY vendas_mudou" + VV_JUNTA + "WHERE v.mudou_em>=? AND v.mudou_em<? AND v.por='QR Code' AND " + VV_CAIU).bind(vira(de), vira(fim))]);
  const dias = {};
  for (const x of l.results || []) (dias[x.dia] = dias[x.dia] || {})[x.tipo] = { n: x.n, total: r2(x.c / 100) };
  for (const v of cairam.results || []) {
    const d = new Date(Date.parse(v.mudou_em.slice(0, 19) + "Z") - corte * 3600000).toISOString().slice(0, 10), x = (dias[d] = dias[d] || {});
    (x.canc = x.canc || []).push(vvCaiu(v));
  }
  const nomes = {}; // só o nome cadastrado nas Entregas Motoboy; a chave Pix não sai daqui
  for (const [q, x] of Object.entries((await lerMeta(db, MB_PIX)) || {})) if (x && String(x.nome || "").trim()) nomes[q] = String(x.nome).trim();
  return { dias, nomes };
}
// pede à extensão da loja uma leitura nova da lista do iFood, se já está na hora. Devolve se a extensão está viva
// ja = alguém tocou em Atualizar: não espera os 2 minutos. espera = a resposta da extensão ainda vai chegar
async function ivPedir(db, dia, t, pedido, visto, estado, ja) {
  const vivo = !!visto && t - msDe(visto.em) < 7 * 60000;
  // v2026.12.29i: pedido de botão que ainda está sendo atendido não é trocado (antes, depois de 5 min o painel apagava o pedido da equipe)
  const doBotao = pedido && !pedido.auto && !pedido.cancelado && !(estado && estado.pedidoEm === pedido.em) && t - msDe(pedido.em) < 15 * 60000;
  // só encurta quando a anterior já respondeu: trocar o pedido no meio da leitura faria a resposta entrar como se fosse a do botão
  const respondeu = !!pedido && !!estado && estado.pedidoEm === pedido.em, voltou = respondeu && !estado.erro;
  const pede = vivo && !doBotao && (!pedido || t - msDe(pedido.em) >= (ja && (respondeu || pedido.cancelado) ? IV_JA : voltou ? IV_LOGO : IV_CADA));
  if (pede) await sqlMeta(db, "ifoodped_pedido", { em: agora(), por: "painel", dia, auto: true }).run();
  return { vivo, espera: pede || (vivo && !!pedido && !!pedido.auto && !respondeu && t - msDe(pedido.em) < IV_CADA) };
}
function vvDia(url) {
  const dia = String(url.searchParams.get("dia") || "");
  const dif = (msDe(agora().slice(0, 10) + "T12:00:00") - msDe(dia + "T12:00:00")) / 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || !(dif >= 0 && dif <= 1)) throw new Erro(400, "dia inválido");
  return dia;
}
// v2027.01.02x: pedidos do iFood ainda abertos. A lista do portal só diz Pendente, Confirmado, Concluído ou Cancelado, sem o nome do cliente
const IV_MARCA = "SB-IFOOD-3 ";
function ivAbertos(texto) {
  if (!String(texto).startsWith(IV_MARCA)) return [];
  try {
    return (JSON.parse(texto.slice(IV_MARCA.length)).pedidos || [])
      .filter((o) => o.st && !/CANCEL|REJECT|DECLIN|CONCLU|DELIVER|DISPATCH|FINISH|COMPLET|EXPIR/i.test(o.st))
      .map((o) => ({ n: String(o.n), de: Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(o.dt) ? o.dt : o.dt + "-03:00"), nv: /PEND|PLACED|CREATED|NEW/i.test(o.st) ? 1 : 0, its: pdItens(o.b) }))
      .filter((o) => o.de);
  } catch (_) {
    return [];
  }
}
// v2027.01.02x: GET /api/pedidos/agora?dia= (qualquer pessoa logada, pedido do Tálisson): só os pedidos abertos, nada de vendas do dia
async function pedidosAgora(db, url, ja) {
  const dia = vvDia(url);
  const [naoPagos, lista, pedido, visto, estado] = await Promise.all([vvNaoPagos(db), ...[IV_CHAVE, "ifoodped_pedido", "ifoodped_visto", "ifoodped_estado"].map((c) => lerMeta(db, c))]);
  const t = Date.now();
  const { vivo, espera } = await ivPedir(db, dia, t, pedido, visto, estado, ja);
  const l = lista && lista.dia === dia ? lista : null;
  return { t, naoPagos, ifood: { vivo, espera, em: l ? l.em : null, pend: l ? ivAbertos(l.texto) : [] } };
}
// v2027.01.02y: POST /api/pedidos/atualizar?dia= (botão Atualizar do quadro): lê o Zé na hora e pede o iFood à extensão da loja
async function pedidosPuxar(db, env, url) {
  const [ped, ze] = await Promise.all([pedidosAgora(db, url, true), zeVivo(db, env, 5000)]);
  return { ...ped, ze };
}
// GET /api/vendas/vivo?dia=AAAA-MM-DD&ifood=<última leitura que a tela já tem> (só administrador)
async function vendasVivo(db, env, url) {
  const dia = vvDia(url);
  const [naoPagos, app, ze, lista, pedido, visto, estado] = await Promise.all([vvNaoPagos(db), vvLerApp(db, dia), zvLigado(env) ? umPorVez("vendas", 20000, () => vvLerZe(db, env, dia)) : null, lerMeta(db, IV_CHAVE), lerMeta(db, "ifoodped_pedido"), lerMeta(db, "ifoodped_visto"), lerMeta(db, "ifoodped_estado")]);
  const t = Date.now();
  const { vivo } = await ivPedir(db, dia, t, pedido, visto, estado);
  const l = lista && lista.dia === dia ? lista : null;
  return {
    app,
    naoPagos,
    t,
    ze: ze && ze.dia === dia ? { em: ze.em || null, n: ze.n, ret: ze.ret, total: ze.total, andamento: ze.andamento, canc: ze.canc, ents: ze.ents, erro: ze.erro || null } : null,
    ifood: {
      vivo,
      visto: visto ? msDe(visto.em) : null,
      erro: estado && estado.erro && (!l || msDe(estado.em) > l.em) ? estado.erro : null,
      em: l ? l.em : null,
      pend: l ? ivAbertos(l.texto) : [],
      texto: l && String(l.em) !== url.searchParams.get("ifood") ? l.texto : undefined,
    },
  };
}
// com o site aberto na loja, vai olhando os pedidos abertos para os últimos 30 minutos já estarem certos ao abrir o painel
async function zvPorTras(env) {
  try {
    zvFundo = Date.now();
    const h = Number(agora().slice(11, 13));
    if (!env.DB || !zvLigado(env) || (h >= 3 && h < 9)) return;
    await zvUmaVez(env.DB, env, 55000); // v2027.01.02z: de 1 em 1 min (era 3), para o pedido cancelado avisar logo
  } catch (_) {}
}

// ------------------------------------------------------------ Vender (v2026.12.29zd), monta a venda e manda ao caixa
// Usam: administrador e os caixas marcados em "Quem pode vender" (meta vender_quem, lista de ids). Sem lista salva, valem os nomes que o Tálisson deu.
// Monta a venda (balcão ou iFood) com os produtos e preços lidos do Linx. O programinha do caixa registra o pedido na aba Delivery;
// nunca finaliza sozinho: a baixa só sai com o toque de quem está no caixa ("Recebi, dar baixa" ou "Lançar e dar baixa"). O preço é sempre o do servidor; "chave" evita gravar a mesma venda 2 vezes.
const VENDER_FORMAS = { balcao: ["Dinheiro", "Débito", "Crédito", "Pix"], ifood: ["Pago no app", "Dinheiro", "Débito", "Crédito", "Pix"] };
const VENDER_CAIXAS = /^(th?all?es|th?all?iss?on|juliana|moacir)\b/;
const venderPode = (quem, f) => !!f.admin || (Array.isArray(quem) ? quem.includes(f.id) : VENDER_CAIXAS.test(String(f.nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase()));
// v2026.12.30o: duas formas na mesma venda de balcão. pagos = [[forma, centavos], [forma, centavos]]; o troco sai só da parte em dinheiro
const venderEmDinheiro = (pagos, forma, centavos) => pagos ? (pagos.find((p) => p[0] === "Dinheiro") || [0, 0])[1] : forma === "Dinheiro" ? centavos : 0;
const venderReais = (c) => (c / 100).toFixed(2).replace(".", ",");
// v2026.12.29zl: quem vende pode mudar o preço de cada unidade em até 70 centavos (Tálisson, 29/12). Item = [código, nome, quantidade, preço do Linx, ajuste em centavos]
const VENDER_AJUSTE = 70, VENDER_ACRESCIMO = 9, VENDER_BAIXA = 9.7, VENDER_PAPEL = 10.5, VENDER_TODOS = 10.8, VENDER_QR = 11, VENDER_TAXA = 11.2, VENDER_MEIO = 11.3;
// v2026.12.30x: todos lançam, mas a baixa é só da Juliana e do Tallyson, com o caixa do Linx no nome de um dos dois (Tálisson, 30/12). O programinha lê o nome na tela "Caixa Livre" e confere de novo antes de cada baixa
const venderPalavras = (n) => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter((x) => x && !/^(d[aeo]s?|e)$/.test(x)).map((x) => x.replace(/th/g, "t").replace(/y/g, "i").replace(/(.)\1/g, "$1")); // Tallyson, Thalisson e Tálisson dão a mesma palavra
async function venderCaixa(db, sessao, ligado) {
  const linx = (ligado && ((await lerMeta(db, "vender_caixa")) || {}).nome) || "", a = venderPalavras(linx), b = venderPalavras(sessao.nome);
  if (!a.length) return { nome: "", linx: "", eu: false };
  // v2026.12.31h: a Juliana e o Tallyson usam um caixa só o dia todo, então os DOIS dão baixa, cada um com o próprio acesso,
  // esteja o Linx no nome de um ou do outro. Mais ninguém (Tálisson, 30/12 20h18). A transcrição às vezes escreve Thales
  const dupla = /^(juliana|tales|talison)$/, caixaDeles = dupla.test(a[0]);
  let eu = caixaDeles && b.length > 0 && dupla.test(b[0]);
  // outra pessoa com o mesmo primeiro nome não ganha a baixa: o administrador Tálisson fica de fora, e dois funcionários iguais só com o nome todo
  if (eu) {
    let xara = ((await db.prepare("SELECT id, nome, admin FROM funcionarios WHERE ativo=1").all()).results || []).filter((f) => venderPalavras(f.nome)[0] === b[0]);
    if (xara.some((f) => !f.admin)) xara = xara.filter((f) => !f.admin);
    eu = xara.some((f) => f.id === sessao.id) && (xara.length === 1 || (b.length > 1 && b.every((x) => a.includes(x))));
  }
  // v2027.01.01p: o Tálisson, administrador, também lança e dá baixa pelo próprio acesso (pedido dele, 01/01). Os outros administradores continuam de fora
  if (!eu && caixaDeles && sessao.admin && /^(tales|talison)$/.test(b[0] || "")) eu = true;
  return { nome: linx.split(" ")[0].replace(/^(.)(.*)$/, (_, x, y) => x.toUpperCase() + y.toLowerCase()), linx, eu, deles: caixaDeles };
}
// só Juliana e Tallyson, com o caixa do Linx no nome de um dos dois. Devolve o nome do caixa aberto
async function venderExigeBaixa(db, sessao) {
  if (((await lerMeta(db, "vender_versao")) || 0) < VENDER_BAIXA) throw new Erro(409, "para dar baixa por aqui, abra a versão 9.7 do programinha no computador do caixa");
  const cx = await venderCaixa(db, sessao, true);
  if (!cx.eu) throw new Erro(403, cx.deles ? "só Juliana e Tallyson dão baixa, cada um com o próprio acesso" : cx.nome ? `o caixa aberto no Linx é de ${cx.linx}. A baixa pelo site só funciona com o caixa de Juliana ou de Tallyson` : "não consegui ver no Linx quem está com o caixa aberto, deixe a tela em Caixa Livre e tente em 1 minuto");
  return cx.linx;
}
const venderAjustes = (itens) => itens.reduce((s, x) => { const a = (x[4] || 0) * x[2]; if (a < 0) s.desconto -= a; else s.acrescimo += a; return s; }, { desconto: 0, acrescimo: 0 });
let venderTabelaOk = false;
async function venderTabela(db) {
  if (venderTabelaOk) return;
  // v2026.12.31e: já está tudo criado? Então não repete a criação a cada vez que o servidor acorda
  try {
    await db.batch([db.prepare("SELECT origem, junto, papel, papel_ms, papel_det, alterou, quem, fone, veio, mudou_loja, vez, recebeu FROM vendas_montadas LIMIT 1"), db.prepare("SELECT id FROM vendas_montadas INDEXED BY vendas_veio WHERE veio=0 LIMIT 1"), ...["pedido_clientes", "pedido_sessoes", "pedido_falhas", "pedido_entrega", "pedido_cli_push", "entrega_rota", "entrega_tempo"].map((t) => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`)), db.prepare("SELECT id FROM vendas_montadas INDEXED BY vendas_quem WHERE quem=0 LIMIT 1"), db.prepare("SELECT id FROM vendas_montadas INDEXED BY vendas_lote WHERE lote=0 LIMIT 1"), db.prepare("SELECT id FROM vendas_montadas INDEXED BY vendas_mudou WHERE mudou_em>'9' LIMIT 1"), db.prepare("SELECT pago FROM pedido_push LIMIT 1")]);
    venderTabelaOk = true;
    return;
  } catch { /* falta alguma coisa: cria abaixo */ }
  await db.prepare("CREATE TABLE IF NOT EXISTS vendas_montadas (id INTEGER PRIMARY KEY AUTOINCREMENT, chave TEXT UNIQUE NOT NULL, criado_em TEXT, por TEXT, tipo TEXT NOT NULL, pedido TEXT, forma TEXT NOT NULL, itens TEXT NOT NULL, centavos INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'esperando', mudou_em TEXT, mudou_por TEXT)").run();
  // v2026.12.29zf: envio ao Linx. '' = não enviada, fila, montando, registrada, erro
  for (const col of ["envio TEXT NOT NULL DEFAULT ''", "envio_ms INTEGER NOT NULL DEFAULT 0", "envio_det TEXT", "recebido INTEGER NOT NULL DEFAULT 0", "envio_pct INTEGER NOT NULL DEFAULT 0", "envio_passo TEXT", "pagos TEXT", "cliente TEXT", "origem TEXT", "junto TEXT", "papel TEXT", "papel_ms INTEGER NOT NULL DEFAULT 0", "papel_det TEXT", "alterou INTEGER", "lote INTEGER", "quem INTEGER", "fone TEXT", "veio INTEGER", "mudou_loja TEXT", "vez INTEGER NOT NULL DEFAULT 0", "recebeu TEXT"]) {
    try { await db.prepare("ALTER TABLE vendas_montadas ADD COLUMN " + col).run(); } catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
  }
  for (const q of CLI_TABELAS) await db.prepare(q).run(); // v2027.01.01zc cadastro do cliente e entrega
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_veio ON vendas_montadas(veio)").run(); // v2027.01.01zj: pedido que a loja mudou aponta para o anterior
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_envio ON vendas_montadas(envio)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_papel ON vendas_montadas(papel)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_lote ON vendas_montadas(lote)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_origem ON vendas_montadas(origem)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_status ON vendas_montadas(status)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_mudou ON vendas_montadas(mudou_em)").run(); // v2026.12.31y: pedidos finalizados, por dia
  await db.prepare("CREATE TABLE IF NOT EXISTS pedido_push (endpoint TEXT PRIMARY KEY, func_id INTEGER NOT NULL, nome TEXT, p256dh TEXT NOT NULL, auth TEXT NOT NULL, criado_em TEXT)").run();
  // v2026.12.31zl: 1 = este computador também avisa conta e Pix pagos (só depois de baixar o sw-pedido.js que sabe mostrar isso)
  try { await db.prepare("ALTER TABLE pedido_push ADD COLUMN pago INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
  venderTabelaOk = true;
}
// forma de pagamento que veio da tela: uma só ou duas (só balcão), conferida
function venderPagamento(d, tipo) {
  const formas = VENDER_FORMAS[tipo], pagos = tipo === "balcao" && Array.isArray(d.pagos) ? d.pagos.map((p) => [String((p && p[0]) || ""), Number(p && p[1])]) : null;
  if (pagos ? pagos.length !== 2 || pagos[0][0] === pagos[1][0] || !pagos.every((p) => formas.includes(p[0]) && Number.isInteger(p[1]) && p[1] > 0) : !formas.includes(d.forma)) throw new Erro(400, "escolha a forma de pagamento");
  return { pagos, forma: pagos ? pagos.map((p) => p[0]).join(" + ") : d.forma };
}
// v2026.12.29zj: quanto o cliente deu em dinheiro (0 = não informado)
function venderRecebido(d, pagos, forma, centavos) {
  if (pagos && pagos[0][1] + pagos[1][1] !== centavos) throw new Erro(400, "as duas formas não somam o total");
  const emDinheiro = venderEmDinheiro(pagos, forma, centavos), recebido = emDinheiro ? Number(d.recebido || 0) : 0;
  if (!Number.isInteger(recebido) || recebido < 0 || recebido > 10000000) throw new Erro(400, "confira quanto o cliente deu");
  if (recebido && recebido < emDinheiro) throw new Erro(400, "o valor que o cliente deu é menor que a parte em dinheiro");
  return recebido;
}
// v2027.01.01zy (Tálisson, 01/01): o programinha (11.4) viu no Linx um preço diferente do nosso. O pedido feito entra pelo preço combinado, e os próximos já saem com o preço novo
async function venderPrecoNovo(db, txt) {
  const novo = new Map(String(txt).slice(0, 2000).split(";").map((x) => x.split("=")).filter((x) => x[0] && /^\d{1,6}$/.test(x[1] || "") && Number(x[1]) > 0));
  const m = novo.size ? await db.prepare("SELECT valor FROM meta WHERE chave='estoque_linx'").first() : null;
  if (!m) return;
  const e = JSON.parse(m.valor);
  for (const x of e.itens || []) if (novo.has(x[0])) x[3] = Number(novo.get(x[0])) / 100;
  // só grava se ninguém leu o Linx no meio do caminho
  await db.prepare("UPDATE meta SET valor=? WHERE chave='estoque_linx' AND valor=?").bind(JSON.stringify(e), m.valor).run();
}
// v2027.01.01zu (Tálisson, 01/01): o que o cliente já pagou, uma ou mais partes. recebeu = [[forma, valor, quanto deu em dinheiro (0 = certo), quem recebeu, hora]]
// O app do cliente, o papel e o motoqueiro leem daqui. Quando as partes fecham o total, a forma e o troco da venda passam a ser os recebidos, e é isso que vai para o Linx
function jaRecebeu(v) {
  const pagou = v.recebeu ? JSON.parse(v.recebeu).reduce((a, p) => a + p[1], 0) : 0;
  return pagou ? { pagou, pago: pagou >= v.centavos } : {};
}
function recebeuFecha(v, l) {
  if (l.reduce((a, p) => a + p[1], 0) !== v.centavos) return { forma: v.forma, pagos: v.pagos, recebido: v.recebido };
  const por = new Map();
  for (const p of l) por.set(p[0], (por.get(p[0]) || 0) + p[1]);
  const n = l.filter((p) => p[0] === "Dinheiro"), pagos = por.size > 1 ? [...por] : null;
  return { forma: [...por.keys()].join(" + "), pagos: pagos ? JSON.stringify(pagos) : null, recebido: n.some((p) => p[2]) ? n.reduce((a, p) => a + (p[2] || p[1]), 0) : 0 };
}
// Programinha no computador do caixa: pega um pedido por vez e REGISTRA (guarda na aba Delivery). Baixa só quando alguém toca em "Recebi, dar baixa" (v9.5 ou mais nova): envio bfila, bmontando e, no fim, baixada.
// Pedido que ninguém pegou em 5 min vence, para não ser montado depois de já lançado à mão. O que começou a ser montado nunca volta sozinho para a fila.
const VENDER_VENCE = 5 * 60000, VENDER_MONTA = 6 * 60000;
// v2027.01.01zr: "Lançar de novo" uma venda que o site achava que estava no Linx e a baixa não encontrou (venda 94, Tálisson, 01/01).
// O programinha guarda o número do que já registrou e não lança o mesmo número duas vezes, então cada nova vez vai com outro: 94, 100094, 200094. No site continua 94.
const VENDER_VEZ = 100000, VENDER_SUMIU = /ja pode ter sido baixada|nao vi nenhum pedido nela/i;
const numLinx = (v) => v.id + (v.vez || 0) * VENDER_VEZ;
async function venderVencer(db) {
  const t = Date.now();
  await db.batch([
    db.prepare("UPDATE vendas_montadas SET envio='erro', envio_det='O computador do caixa não pegou o pedido em 5 minutos.' WHERE envio='fila' AND lote IS NULL AND envio_ms<?").bind(t - VENDER_VENCE),
    db.prepare("UPDATE vendas_montadas SET envio='erro', envio_det='O programinha não respondeu. Veja na aba Delivery do Linx se o pedido já está lá antes de enviar de novo.' WHERE envio='montando' AND envio_ms<?").bind(t - VENDER_MONTA),
    db.prepare("UPDATE vendas_montadas SET envio='registrada', envio_det='O computador do caixa não pegou a baixa em 5 minutos.' WHERE envio='bfila' AND envio_ms<?").bind(t - VENDER_VENCE),
    db.prepare("UPDATE vendas_montadas SET envio='registrada', envio_det='O programinha não respondeu. Veja no Linx se a baixa foi feita.' WHERE envio='bmontando' AND envio_ms<?").bind(t - VENDER_MONTA),
    // v2027.01.02t: o pedido do QR Code não cancela mais sozinho depois de 3 horas (Tálisson, 02/01). Fica na lista até receber ou cancelar
  ]);
  return venderLote(db);
}
// v2027.01.01s: "Lançar e dar baixa em todos" (Tálisson, 01/01). Um por vez: lança, dá baixa e só então vai para o próximo. lote = o grupo.
// Se um der problema, os que ainda não começaram saem da fila e voltam como estavam: o Linx pode ter ficado com uma janela aberta, e insistir estragaria os outros.
async function venderLote(db, parar) {
  const m = await lerMeta(db, "vender_lote");
  if (!m) return null;
  if (m.fim) return Date.now() - m.fim.ms < 30 * 60000 ? m : null;
  const l = (await db.prepare("SELECT id, cliente, envio, envio_ms, envio_det, junto, status FROM vendas_montadas WHERE lote=? AND status<>'cancelada' ORDER BY envio_ms, id").bind(m.id).all()).results || [];
  const aberto = l.filter((x) => x.status === "esperando"), espera = aberto.filter((x) => x.envio === "fila"), ruim = aberto.find((x) => x.envio === "erro" || x.envio === "registrada"), anda = aberto.find((x) => /^b|montando/.test(x.envio));
  const r = { ...m, total: l.length, feitas: l.filter((x) => x.status === "lancada").length };
  let det = "";
  if (ruim) det = ruim.envio_det || "A baixa não terminou. Veja no Linx.";
  else if (espera.length && !anda) {
    const cx = ((await lerMeta(db, "vender_caixa")) || {}).nome;
    if (cx && cx !== espera[0].junto) det = "O caixa aberto no Linx mudou.";
    else if (Math.max(...l.map((x) => x.envio_ms)) < Date.now() - VENDER_VENCE) det = "O computador do caixa não pegou o próximo pedido em 5 minutos.";
  }
  if (!parar && !det && aberto.length) return r;
  const fim = { ...r, fim: { ms: Date.now(), ok: !parar && !det, quem: ruim ? ruim.cliente || "Venda " + ruim.id : "", det, voltaram: espera.length } };
  // duas telas conferindo juntas: só a primeira fecha o grupo
  const fechou = await db.prepare("UPDATE meta SET valor=? WHERE chave='vender_lote' AND valor=? RETURNING chave").bind(JSON.stringify(fim), JSON.stringify(m)).first();
  if (!fechou) return lerMeta(db, "vender_lote");
  await db.batch([
    db.prepare("UPDATE vendas_montadas SET envio='', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL, junto=NULL, lote=NULL WHERE lote=? AND envio='fila' AND status='esperando'").bind(Date.now(), m.id),
    db.prepare("UPDATE vendas_montadas SET lote=NULL WHERE lote=? AND envio IN ('erro','registrada') AND status='esperando'").bind(m.id),
  ]);
  return fim;
}
// v2026.12.31b: pedido que o próprio cliente monta pelo QR Code da loja (página /pedido, sem login; Tálisson, 30/12).
// A resposta pública leva só código, nome e o preço sugerido: nunca o estoque, o preço da loja nem outra venda. O pedido entra na lista do Vender com o nome do cliente
// e nada vai para o Linx sozinho. origem = resumo do endereço de internet, só para o limite (nunca sai do servidor); envio_ms = hora do pedido.
// PEDIDO_CONTA: para os limites de pedidos abertos só contam os das últimas 3 horas, senão pedido esquecido na lista barraria os novos
const PEDIDO_CONTA = 3 * 3600000, PEDIDO_ABERTOS = 200, PEDIDO_POR_REDE = 80, PEDIDO_POR_FONE = 5, PEDIDO_JANELA = 10 * 60000;
// fora da página do cliente (30/12): casco vazio e carne por quilo. "Vasilhame incluso" é cerveja e aparece.
// Cigarro aparece por decisão do Tálisson (30/12), avisado de que a RDC Anvisa 840/2023 proíbe oferecer pela internet. Para tirar: chavinha Loja de cada um, ou "cigarros?" de volta aqui
// v2027.01.02n (Tálisson, 02/01): "no site deixe apenas o gelo de 3kg". Os outros sacos de gelo não aparecem para o cliente nem no Vender
const GELO_FORA = /^(saco (de )?)?gelo\b(?!.*\b3 ?kg)/;
const semAcentoMin = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const PEDIDO_FORA = /^(vasilhame|casco|caucao|carne|picanha|fraldinha|maminha)\b|\b(teste|taxa|frete|entrega)\b|^(saco (de )?)?gelo\b(?!.*\b3 ?kg)/;
// mesma conta de "sugestao" no vender.js: real cheio, senão ,50, senão a dezena, sempre para cima e no máximo 30 centavos
function precoCheio(p) {
  return p % 50 === 0 ? p : [100, 50, 10].map((n) => Math.ceil(p / n) * n).find((c) => c - p <= 30) || p;
}
// v2027.01.02l (Tálisson, 02/01): "o valor do Zé é a nossa base, subindo ou baixando; 10% a mais em cima dele". Chegou a ser 15% fora da cerveja; na v2027.01.02o ele voltou tudo para 10%. Vale o preço do Zé SEM a promoção, que é paga pelo Zé.
// O Linx não muda: a diferença vai para lá no campo Desconto $ do item (menos na frente = acréscimo). iFood e produto sem par no Zé continuam no preço do Linx.
// Código do Linx sem zeros na frente (lojaCod): [código no Zé, preço em centavos lido em 02/01/2027]. Pares conferidos um a um. O preço novo entra sozinho, na leitura
// dos ativos do Zé de 15 em 15 min (meta ze_preco); o da tabela só vale até a primeira leitura
const PRECO_ZE = 10; // % acima do Zé
const PRECO_PAR = {
  "2800046895107":[9193,8489], "3000051108745":[9993,649], "3000053571103":[19154,799], "5000196001107":[9752,19809], "5000265101042":[9663,6319], "5000267014005":[9145,9319],
  "5000267023601":[9146,20139], "5000267105161":[9144,12029], "5000281004020":[9434,17029], "5000291023462":[15692,14419], "500329002537":[9277,13159], "5010106111956":[9249,9669],
  "50196081":[9540,8329], "50196135":[24057,6779], "5601096011915":[13783,9429], "5601096200319":[13782,9429], "5601096201309":[13785,9429], "5601096328303":[13781,9429],
  "5601096351301":[13784,9429], "70330662575":[9036,859], "7312040017034":[9156,13429], "7622210575630":[15872,1329], "7622210575975":[22656,1019], "7622210575999":[22657,1019],
  "7622210596413":[15792,2279], "7622210673831":[9702,1329], "7622210674432":[9701,1329], "7622210812636":[8428,149], "7622210833389":[9510,909], "7622210857255":[8430,149],
  "7622210857293":[8425,149], "7622210933461":[15852,289], "7798081667481":[13767,5479], "7798085640152":[12712,7949], "7798123970197":[12724,11739], "7804300003234":[9175,5479],
  "7804300123512":[9174,5479], "7804320116846":[9892,4819], "7804320116921":[9893,4819], "7804320302171":[9553,7819], "7804320747835":[22531,4819], "7804413000922":[12739,8439],
  "7890261005776":[10802,1059], "7891050000702":[9437,3409], "7891050000903":[9487,3589], "7891050004307":[9838,3409], "7891121031003":[18363,8309], "7891136051027":[24994,8429],
  "7891149000012":[10308,359], "7891149100019":[8513,409], "7891149100378":[8886,809], "7891149101689":[8504,409], "7891149102785":[8853,309], "7891149103119":[8502,359],
  "7891149103287":[8511,329], "7891149105151":[8729,299], "7891149105571":[8599,649], "7891149108732":[9870,799], "7891149200405":[8738,749], "7891149440603":[8851,309],
  "7891149441204":[10893,449], "7891991000833":[8855,309], "7891991001380":[8893,829], "7891991002141":[8522,409], "7891991002189":[8847,329], "7891991002240":[8857,379],
  "7891991002288":[8865,329], "7891991002479":[8890,979], "7891991002608":[15592,459], "7891991002974":[10597,529], "7891991003148":[8884,979], "7891991006125":[8610,449],
  "7891991008648":[10197,1009], "7891991012409":[9673,299], "7891991014779":[9303,639], "7891991015462":[9876,739], "7891991015493":[9746,519], "7891991016230":[9902,589],
  "7891991294942":[10266,459], "7891991295062":[17540,629], "7891991295192":[18084,309], "7891991296342":[8579,469], "7891991297431":[12884,529], "7891991297493":[12883,649],
  "7891991297547":[16652,909], "7891991297554":[13089,1009], "7891991298414":[16696,469], "7891991299619":[16570,709], "7891991302395":[15441,829], "7891991302418":[15440,829],
  "7891991306492":[27551,649], "7891991306577":[38645,1249], "7891991307185":[28878,649], "7891991307246":[28879,829], "7891991307512":[38282,629], "7891991308014":[98060,829],
  "7891991308243":[105143,499], "7891991308762":[110090,1269], "7891991308854":[111274,829], "7892840142124":[9676,429], "7892840800079":[8849,309], "7892840800246":[8885,919],
  "7892840800475":[10593,539], "7892840802691":[10592,949], "7892840802714":[8895,919], "7892840802745":[8863,309], "7892840808037":[8957,609], "7892840808051":[8952,609],
  "7892840808174":[8958,609], "7892840808471":[8955,609], "7892840808495":[8956,609], "7892840812447":[8959,479], "7892840812850":[8963,479], "7892840813444":[8891,919],
  "7892840813512":[8867,309], "7892840814724":[10170,909], "7892840814748":[12144,879], "7892840816254":[17138,499], "7892840817091":[13891,519], "7892840817107":[13889,519],
  "7892840819330":[18589,199], "7892840821043":[21654,469], "7892840822408":[25977,469], "7892840822446":[25903,1529], "7892840822590":[26001,309], "7892840822637":[26004,309],
  "7892840822644":[26005,309], "7892840822804":[25972,1059], "7892840823009":[106324,579], "7892840823467":[25902,1139], "7892840824648":[106325,579], "7892840824693":[106323,579],
  "7892840825126":[106288,549], "7893218000145":[105002,1059], "7893218000343":[9256,9309], "7893218000473":[9152,4759], "7893218002576":[9153,3759], "7893218003634":[15711,8309],
  "7893218003955":[15705,3279], "7893218003986":[53391,799], "7893218004099":[105003,799], "7893590579994":[8974,1249], "78939301":[9691,159], "7894321722016":[9389,309],
  "7895800201503":[9245,239], "7895800303313":[8424,149], "7895800304211":[9243,239], "7895800308721":[8429,149], "7895800309780":[9242,239], "7895800400142":[9240,239],
  "7896002100014":[9390,1639], "7896002110921":[9391,1819], "7896002111416":[11437,3919], "7896010002133":[9250,3199], "7896019602105":[9692,159], "7896023081514":[9257,2419],
  "7896023082634":[9519,6199], "7896023082993":[9311,6199], "7896023083938":[9202,6199], "7896037913146":[19924,2079], "7896045504831":[27292,399], "7896062800015":[10347,259],
  "7896383700704":[9583,5039], "7896383730107":[15780,7019], "7896383730114":[15781,8529], "7896383730152":[15706,1919], "7896383730374":[38363,3129], "7896383730510":[17748,11219],
  "7896445412903":[10528,199], "7896445472174":[10531,509], "7896445490086":[9570,219], "7896445490116":[10374,429], "7896445490550":[10533,239], "7896445490598":[10532,229],
  "7896607100174":[9526,2079], "7896685200193":[9426,2419], "7896685200643":[9422,2419], "7896685200681":[9427,2419], "7896685200711":[9425,2419], "7896756802660":[26379,3569],
  "7896756804923":[15330,3569], "7896828000017":[10589,539], "7896855901417":[9251,3949], "7896855903022":[9748,3129], "7897146100045":[22759,1999], "7897146100496":[22761,2289],
  "7897146100502":[22762,1579], "7897146101172":[22768,3089], "7897146105408":[22769,989], "7897395020101":[14717,319], "7897395099329":[27296,389], "7897639100033":[17739,1919],
  "7897916119567":[23596,3239], "7897916119642":[23597,1799], "7898012860537":[9544,1919], "7898043425019":[8973,829], "7898251890357":[25589,999], "7898904771606":[14997,339],
  "80686006398":[14324,12229], "9002490100193":[9995,1099], "9002490225094":[9996,1099], "9002490247386":[12306,1099],
};
// Preço fixo em centavos, não acompanha o Zé. Gelo 3kg: R$ 7,00 na v2027.01.02m e R$ 8,00 na v2027.01.02zb (Tálisson, 02/01)
const PRECO_FIXO = { "7893590579994": 800 };
async function precosSite(db) {
  const lido = (await lerMeta(db, "ze_preco")) || {};
  return { ...Object.fromEntries(Object.entries(PRECO_PAR).map(([cod, [ze, ini]]) => [cod, precoCheio(Math.round(((lido[ze] || ini) * (100 + PRECO_ZE)) / 100))])), ...PRECO_FIXO };
}
async function zePrecoGravar(db, lidos) {
  const antes = (await lerMeta(db, "ze_preco")) || {}, novo = { ...antes };
  for (const [ze, ini] of Object.values(PRECO_PAR)) {
    const c = lidos.get(String(ze)), era = antes[ze] || ini;
    // mais que o dobro ou menos que a metade de uma vez só é erro de leitura ou troca de embalagem: fica o que já valia
    if (c > 0 && c <= era * 2 && c >= era / 2) novo[ze] = c;
  }
  if (JSON.stringify(novo) !== JSON.stringify(antes)) await sqlMeta(db, "ze_preco", novo).run();
}
const pedidoPreco = (x, site) => site[lojaCod(x[0])] || precoCheio(Math.round(x[3] * 100));
let pedidoLista = { em: 0, l: [] };
async function pedidoProdutos(db) {
  if (Date.now() - pedidoLista.em < 30000) return pedidoLista.l;
  const l = (((await lerMeta(db, "estoque_linx")) || {}).itens || []).filter((x) => x[3] > 0 && !PEDIDO_FORA.test(String(x[1]).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()));
  pedidoLista = { em: Date.now(), l };
  return l;
}
// v2026.12.31d: produto desativado na Loja (acabou ou está quente) some da página do cliente. Uma linha por produto na meta, para dois toques ao mesmo tempo não se apagarem
const lojaCod = (c) => String(c || "").replace(/\D/g, "").replace(/^0+/, "") || String(c || "");
// v2027.01.02k: loja_on = ativado na Loja mesmo sem estoque no Linx. Vale até o estoque chegar; daí em diante volta a regra normal
async function lojaFora(db, qual = "off") {
  const r = await db.prepare("SELECT chave, valor FROM meta WHERE chave >= ? AND chave < ?").bind(`loja_${qual}:`, `loja_${qual};`).all();
  return Object.fromEntries((r.results || []).map((x) => [x.chave.slice(qual.length + 6), jsonOu(x.valor, {})]));
}
async function lojaChegou(db, itens) {
  const sim = await lojaFora(db, "on"), l = [...new Set(itens.filter((x) => x[2] > 0 && sim[lojaCod(x[0])]).map((x) => lojaCod(x[0])))];
  return l.map((c) => db.prepare("DELETE FROM meta WHERE chave=?").bind("loja_on:" + c));
}
async function lojaProduto(db, sessao, corpo) {
  const d = await corpo(), cod = lojaCod(String(d.cod || "").slice(0, 20)), nome = String(d.nome || "").slice(0, 160);
  if (!cod || typeof d.ativo !== "boolean") throw new Erro(400, "falta o produto");
  const tem = (((await lerMeta(db, "estoque_linx")) || {}).itens || []).filter((x) => lojaCod(x[0]) === cod).reduce((s, x) => s + (Number(x[2]) || 0), 0) > 0;
  await db.batch([
    // sem estoque o produto já nasce fora da Loja: desativar só desfaz o "ativado mesmo sem estoque"
    ...(d.ativo ? [db.prepare("DELETE FROM meta WHERE chave=?").bind("loja_off:" + cod)] : tem ? [sqlMeta(db, "loja_off:" + cod, { por: sessao.nome, em: agora() })] : []),
    d.ativo && !tem ? sqlMeta(db, "loja_on:" + cod, { por: sessao.nome, em: agora() }) : db.prepare("DELETE FROM meta WHERE chave=?").bind("loja_on:" + cod),
    sqlRegistro(db, sessao.nome, null, d.ativo ? "ativou produto na loja" : "desativou produto na loja", { nome }),
  ]);
  const [fora, sim] = await Promise.all([lojaFora(db), lojaFora(db, "on")]);
  return { ok: true, lojaFora: fora, lojaSim: sim };
}
// v2026.12.31e: notificação do sistema nos computadores de quem pode vender (sw-pedido.js). Vale 30 minutos: depois disso o pedido já não é novidade
// v2027.01.01n: o aviso leva os 5 primeiros produtos [código, nome, quantidade] e quantos são ao todo
const avisoItens = (tudo, nome, itens = tudo.filter((x) => !ehTaxa(x))) => ({ itens: itens.slice(0, 5).map((x) => [x[0], String(nome ? nome(x) : x[1]).slice(0, 80), x[2]]), tipos: itens.length });
async function pedidoPushQuem(db) {
  const [quem, l] = await Promise.all([lerMeta(db, "vender_quem"), db.prepare("SELECT p.*, f.id AS id, f.nome AS fnome, f.admin AS admin FROM pedido_push p LEFT JOIN funcionarios f ON f.id=p.func_id WHERE p.func_id=0 OR f.ativo=1").all()]);
  return (l.results || []).filter((s) => s.func_id === 0 || venderPode(quem, { id: s.id, nome: s.fnome, admin: s.admin }));
}
async function pedidoAvisar(db, env, origem, p) {
  const vao = await pedidoPushQuem(db);
  if (!vao.length) return;
  const nomes = await papelNomes(env, origem);
  const aviso = { pedido: p.id, cliente: p.cliente, ...(p.canal ? { canal: p.canal, n: String(p.id), quem: p.quem, papel: p.papel } : {}), un: p.un, centavos: p.centavos, forma: p.forma, alterou: p.alterou || 0, ...(p.cancelou ? { cancelou: 1 } : {}), ...(p.entrega ? { entrega: p.entrega } : {}), ...avisoItens(p.itens, (x) => papelNome(x, nomes)) };
  await pedidoPush(db, origem, aviso, vao);
}
async function pedidoPush(db, origem, aviso, vao) {
  await venderTabela(db);
  vao = vao || (await pedidoPushQuem(db));
  if (!vao.length) return;
  const chaves = await pixChavesPush(db);
  await Promise.allSettled(vao.map(async (s) => {
    const r = await pixPushUm(chaves, origem, s, aviso, 1800);
    if (r.status === 404 || r.status === 410) await db.prepare("DELETE FROM pedido_push WHERE endpoint=?").bind(s.endpoint).run();
  }));
}
// v2027.01.01q: o cliente altera o pedido que já enviou (Tálisson, 01/01). Entra um pedido novo, com número novo, e o antigo sai da lista na mesma gravação; alterou = número do antigo.
// Só enquanto ninguém do caixa mexeu: lançado, alterado ou cancelado pela loja, o cliente é mandado falar com o caixa
// com o motoqueiro (pegou, saiu ou entregou), o pedido não vence, não muda e não é cancelado
const NA_RUA = "EXISTS (SELECT 1 FROM entrega_rota er WHERE er.id=vendas_montadas.id AND er.estado<>'voltou')";
const PEDIDO_TROCA = "status='esperando' AND envio='' AND recebeu IS NULL AND origem IS NOT NULL AND NOT " + NA_RUA;
const pedidoTravado = (v) => (v && v.status === "esperando" ? "o caixa já começou a atender o seu pedido, para mudar fale com o caixa" : "esse pedido já não está na lista do caixa, fale com o caixa ou faça outro pedido");
// v2027.01.02e (Tálisson, 01/01): o cliente cancela o próprio pedido, na mesma regra de alterar: só enquanto a loja não lançou nem recebeu e o motoqueiro não pegou.
// Sem cadastro, pela chave que só o aparelho dele tem; com cadastro, pelo número. Se o papel já saiu, sai outro avisando que foi cancelado
const CLI_CANCELOU = "o cliente cancelou", PAPEL_CANC = 1e9;
async function pedidoCancelar(db, req, corpo) {
  const d = await corpo(), chave = /^[0-9a-f]{32}$/.test(String(d.chave || "")) ? d.chave : "";
  await venderTabela(db);
  const eu = chave ? null : await cliSessao(db, req);
  if (!chave && !eu) throw new Erro(401, "entre de novo com o seu celular e senha");
  const onde = chave ? "chave=?" : "id=? AND quem=" + Number(eu.id), qual = chave || Number(d.numero) || 0, t = Date.now();
  const v = await db.prepare(`UPDATE vendas_montadas SET status='cancelada', mudou_em=?, mudou_por='${CLI_CANCELOU}', papel_ms=?, papel=CASE WHEN papel IN ('ok','indo') THEN 'fila' ELSE NULL END WHERE ${onde} AND ${PEDIDO_TROCA} RETURNING *`).bind(agora(), t, qual).first();
  if (!v) {
    const x = await db.prepare("SELECT status, mudou_por FROM vendas_montadas WHERE " + onde).bind(qual).first();
    if (x && x.mudou_por === CLI_CANCELOU) return { ok: true }; // toque repetido com a internet ruim
    throw new Erro(409, x && x.status === "esperando" ? "a loja já começou a atender o seu pedido, para cancelar fale com a loja no WhatsApp" : "esse pedido já não está aberto na loja");
  }
  const itens = JSON.parse(v.itens);
  return { ok: true, _aviso: { id: v.id, cliente: v.cliente, un: itens.reduce((a, x) => a + (ehTaxa(x) ? 0 : x[2]), 0), centavos: v.centavos, forma: v.forma, itens, cancelou: 1, canal: cancCanal(v.por), quem: cancQuem(v.mudou_por), ...(v.papel ? { papel: 1 } : {}) } };
}
async function pedidoRede(env, req) {
  const ip = String(req.headers.get("cf-connecting-ip") || "").trim(), rede = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
  return "qr" + (await resumoCodigo((env.ROBO_TOKEN || "") + "|" + rede)).slice(0, 24);
}
// v2027.01.01zc: cerveja de garrafa retornável só sai com o casco vazio na troca (Tálisson, 01/01). Devolve o tamanho ("600 ml") ou ""
// Vale pelo nome do Linx. CASCO_NAO = vem com a garrafa ou é descartável; CASCO_SIM = retornável mesmo que o nome do Linx não mostre
const CASCO_NAO = new Set(["7891991297554", "7891991295239", "7891991308762", "7891991306577"]); // a última é a Corona 600, one way (Tálisson, 01/01)
const CASCO_SIM = { 78905276: "600 ml", 78905344: "600 ml", 78905351: "600 ml", 7891149010400: "600 ml", 7891149000142: "600 ml", 7891991010870: "600 ml", 7891149108442: "600 ml", 7891149200405: "600 ml", 7891991297547: "600 ml", 7891991295109: "600 ml", 7891991307390: "600 ml", 7891991012409: "300 ml", 7891149105151: "300 ml", 7891991295192: "300 ml", 7891149000012: "300 ml", 7891149105175: "300 ml" };
function cascoDe(cod, nome) {
  const c = String(cod).replace(/^0+/, ""), n = semAcento(nome);
  if (CASCO_NAO.has(c) || /\bone ?way\b|\bow\b|descart|vasilhame|casco|\blata\b|\bpet\b/.test(n)) return "";
  if (CASCO_SIM[c]) return CASCO_SIM[c];
  const m = /\b(300|600|990|1000) ?ml\b|\b1 ?(?:l|lt|litro)\b/.exec(n), cerveja = /\b(cerv\w*|brahma|skol|antarctica|bohemia|original|budweiser|bud|stella|spaten|heineken|amstel|eisenbahn|devassa|serramalte|itaipava|corona|litrao|litrinho)\b/.test(n) && !/\b(guarana|refri\w*|soda|tonica|agua|suco|beats|chopeira|copo|taca|vodka|whisky|gin|rum|cachaca|vinho)\b/.test(n);
  return m && cerveja ? (m[1] && m[1] !== "990" && m[1] !== "1000" ? m[1] + " ml" : "1 litro") : /\bretor\w*/.test(n) ? "garrafa retornável" : "";
}
// { n: 18, txt: "6 de 600 ml e 12 de 300 ml" } ou null
function cascosDe(itens) {
  const t = {}; let n = 0;
  for (const x of itens) { const c = cascoDe(x[0], x[1]); if (c) { t[c] = (t[c] || 0) + x[2]; n += x[2]; } }
  return n ? { n, txt: Object.entries(t).map(([c, q]) => `${q} de ${c}`).join(" e ") } : null;
}
async function pedidoCliente(db, env, req, metodo, corpo) {
  const fechada = !!(await lerMeta(db, "pedido_qr_off"));
  if (fechada && metodo === "POST") throw new Erro(423, "a loja está fechada agora, o seu pedido não foi enviado");
  // a página pergunta se ainda dá para alterar, pela chave que só o aparelho do cliente tem
  const qual = metodo === "GET" ? new URL(req.url).searchParams.get("altera") : null;
  let trava = null;
  if (/^[0-9a-f]{32}$/.test(qual || "")) {
    await venderTabela(db);
    await venderVencer(db);
    const v = await db.prepare(`SELECT status, (${PEDIDO_TROCA}) AS pode FROM vendas_montadas WHERE chave=?`).bind(qual).first();
    if (!v || !v.pode) trava = pedidoTravado(v);
  }
  const [fora, sim, todosP, site] = await Promise.all([lojaFora(db), lojaFora(db, "on"), pedidoProdutos(db), precosSite(db)]), naLoja = todosP.filter((x) => !fora[lojaCod(x[0])] && (x[2] > 0 || sim[lojaCod(x[0])]));
  if (metodo === "GET") return { aberto: true, loja: !fechada, produtos: naLoja.map((x) => { const c = cascoDe(x[0], x[1]); return [x[0], x[1], pedidoPreco(x, site), ...(c ? [c] : [])]; }), entrega: entregaPublica(await entregaCfg(db)), ...(trava ? { trava } : {}) };
  if (Number(req.headers.get("content-length") || 0) > 20000) throw new Erro(413, "pedido grande demais");
  const d = await corpo(), chave = String(d.chave || "");
  const troca = d.troca ? String(d.troca) : "";
  if (!/^[0-9a-f]{32}$/.test(chave) || (troca && (!/^[0-9a-f]{32}$/.test(troca) || troca === chave))) throw new Erro(400, "pedido inválido, abra a página de novo");
  await venderTabela(db);
  // com cadastro, o nome vem do perfil; entrega só com cadastro
  const eu = await cliSessao(db, req), nome = cliNome(eu ? eu.nome : d.nome, 24);
  if ((nome.match(/\p{L}/gu) || []).length < 2) throw new Erro(400, "escreva o seu nome");
  // celular obrigatório em todo pedido, para a loja ter como ligar (Tálisson, 01/01). Com cadastro, vem do perfil
  if (!eu && d.fone === undefined) throw new Erro(400, "agora o pedido pede o seu celular, abra a página de novo");
  const fone = eu ? eu.fone : cliFone(d.fone);
  // v2027.01.01g: o cliente paga em uma forma só (dividir em duas continua no Vender). Página antiga ainda aberta recebe o aviso
  if (d.pagos) throw new Erro(400, "o pagamento agora é em uma forma só, abra a página de novo");
  const { forma } = venderPagamento(d, "balcao");
  const pede = Array.isArray(d.itens) ? d.itens : [];
  if (!pede.length) throw new Erro(400, "escolha pelo menos um produto");
  if (pede.length > 40) throw new Erro(400, "pedido com produtos demais, chame a equipe");
  const lista = new Map(naLoja.map((x) => [x[0], x])), itens = [], vistos = new Set();
  let centavos = 0;
  for (const i of pede) {
    const cod = String((i && i[0]) || ""), q = Number(i && i[1]), x = lista.get(cod);
    if (!x) throw new Erro(409, "um produto do seu pedido acabou de sair da lista, confira o pedido");
    if (vistos.has(cod) || !Number.isInteger(q) || q < 1 || q > 99) throw new Erro(400, "confira a quantidade dos produtos");
    vistos.add(cod);
    const p = pedidoPreco(x, site);
    centavos += p * q;
    itens.push([cod, x[1], q, x[3], p - Math.round(x[3] * 100)]);
  }
  const cascos = cascosDe(itens);
  if (cascos && Number(d.cascos) !== cascos.n) throw new Erro(400, `tem cerveja retornável no pedido, confirme que você tem os cascos vazios: ${cascos.txt}`);
  const ent = d.entrega === true ? await entregaConfere(db, eu, d, forma, itens, centavos) : null;
  if (ent) centavos += ent.taxa;
  if (centavos !== Number(d.centavos)) throw new Erro(409, "um preço mudou agora, confira o total de novo");
  await venderVencer(db);
  const origem = await pedidoRede(env, req);
  const igual = (n) => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  // dois clientes com o mesmo nome: o segundo vira "João 2", para o caixa não trocar os pedidos. Limite e nome são conferidos na mesma gravação, então pedidos juntos não furam
  for (let vez = 0; vez < 40; vez++) {
    const ja = await db.prepare("SELECT v.id, v.cliente, v.centavos, v.origem, e.codigo, e.confirma FROM vendas_montadas v LEFT JOIN pedido_entrega e ON e.id=v.id WHERE v.chave=?").bind(chave).first();
    if (ja) { if (!ja.origem) throw new Erro(400, "pedido inválido, abra a página de novo"); return { ok: true, numero: ja.id, nome: ja.cliente, centavos: ja.centavos, ...(ja.codigo ? { codigo: ja.codigo, confirma: ja.confirma } : {}) }; }
    const velho = troca ? await db.prepare(`SELECT id, cliente, status, (${PEDIDO_TROCA}) AS pode FROM vendas_montadas WHERE chave=?`).bind(troca).first() : null, id0 = velho ? velho.id : 0;
    if (troca && !(velho && velho.pode)) throw new Erro(409, pedidoTravado(velho));
    const desde = Date.now() - PEDIDO_JANELA, conta = Date.now() - PEDIDO_CONTA;
    const n = await db.prepare("SELECT (SELECT COUNT(*) FROM vendas_montadas WHERE status='esperando' AND origem IS NOT NULL AND envio_ms>" + conta + ") AS abertos, (SELECT COUNT(*) FROM vendas_montadas WHERE origem=? AND envio_ms>?) AS rede, (SELECT COUNT(*) FROM vendas_montadas WHERE status='esperando' AND fone=? AND id<>? AND (origem IS NULL OR envio_ms>" + conta + ")) AS fone").bind(origem, desde, fone, id0).first();
    // teste de carga de 01/01: 25 abertos e 20 por internet barravam o movimento de um dia forte. Agora quem segura o exagero é o limite por celular
    if (n.fone >= PEDIDO_POR_FONE) throw new Erro(429, "você já tem " + PEDIDO_POR_FONE + " pedidos abertos, fale com a loja");
    if (n.abertos - (velho ? 1 : 0) >= PEDIDO_ABERTOS || n.rede >= PEDIDO_POR_REDE) throw new Erro(429, "tem muitos pedidos agora, tente de novo em alguns minutos ou fale com a loja");
    const usados = new Set(((await db.prepare("SELECT cliente FROM vendas_montadas WHERE status='esperando' AND cliente IS NOT NULL AND id<>?").bind(id0).all()).results || []).map((x) => igual(x.cliente)));
    // quem altera continua "João 2", para o caixa não perder o cliente de vista
    let cliente = velho && igual(String(velho.cliente).replace(/ \d+$/, "")) === igual(nome) ? velho.cliente : nome;
    // muita gente com o mesmo nome no mesmo segundo: depois de 3 tentativas pula para um número livre qualquer
    for (let k = vez > 2 ? 2 + Math.floor(Math.random() * vez * 8) : 2; usados.has(igual(cliente)); k++) cliente = nome + " " + k;
    const grava = db.prepare("INSERT INTO vendas_montadas (chave, criado_em, por, tipo, forma, pagos, itens, centavos, cliente, origem, envio_ms, alterou, quem, recebido, fone) SELECT ?,?,'QR Code','balcao',?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM vendas_montadas WHERE status='esperando' AND cliente=? AND id<>?) AND (SELECT COUNT(*) FROM vendas_montadas WHERE status='esperando' AND origem IS NOT NULL AND envio_ms>" + conta + ")<? AND (SELECT COUNT(*) FROM vendas_montadas WHERE origem=? AND envio_ms>?)<?" + (velho ? ` AND EXISTS (SELECT 1 FROM vendas_montadas WHERE id=${id0} AND ${PEDIDO_TROCA})` : "") + " ON CONFLICT(chave) DO NOTHING RETURNING id, cliente, centavos")
      .bind(chave, agora(), forma, null, JSON.stringify(itens), centavos, cliente, origem, Date.now(), velho ? id0 : null, eu ? eu.id : null, ent ? ent.troco : 0, fone, cliente, id0, PEDIDO_ABERTOS + (velho ? 1 : 0), origem, desde, PEDIDO_POR_REDE);
    // o antigo só sai se o novo entrou: as duas coisas valem juntas ou nenhuma vale
    // entrega: endereço e código entram na mesma gravação do pedido
    const cod = ent ? { codigo: entregaCodigo(), confirma: entregaConfirma(eu.nasc) } : null;
    const levar = ent ? [db.prepare("INSERT INTO pedido_entrega (id, codigo, confirma, fone, endereco, obs, taxa, troco) SELECT v.id,?,?,?,?,?,?,? FROM vendas_montadas v WHERE v.chave=? AND NOT EXISTS (SELECT 1 FROM pedido_entrega WHERE id=v.id)").bind(cod.codigo, cod.confirma, eu.fone, JSON.stringify(ent.endereco), ent.obs, ent.taxa, ent.troco, chave), db.prepare("INSERT OR IGNORE INTO entrega_tempo (codigo, chegou) SELECT codigo, ? FROM pedido_entrega WHERE codigo=?").bind(Date.now(), cod.codigo)] : [];
    const v = velho || ent
      ? ((await db.batch([grava, ...levar, ...(!velho ? [] : [db.prepare(`UPDATE vendas_montadas SET status='cancelada', mudou_em=?, mudou_por='o cliente alterou' WHERE id=? AND ${PEDIDO_TROCA} AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)`).bind(agora(), id0, chave)])]))[0].results || [])[0]
      : await grava.first();
    // v2027.01.01k: o papel do pedido sai sozinho na impressora do caixa (pedido do Tálisson, 01/01). Se der errado aqui, o pedido do cliente vale do mesmo jeito
    if (v && (await lerMeta(db, "vender_impressora")) !== "nao") await db.prepare("UPDATE vendas_montadas SET papel='fila', papel_ms=? WHERE id=?").bind(Date.now(), v.id).run().catch(() => {});
    if (v) return { ok: true, numero: v.id, nome: v.cliente, centavos: v.centavos, ...(cod || {}), _aviso: { id: v.id, cliente: v.cliente, un: itens.reduce((a, x) => a + (ehTaxa(x) ? 0 : x[2]), 0), centavos: v.centavos, forma, itens, alterou: id0, ...(ent ? { entrega: ent.endereco.rua + ", " + ent.endereco.numero } : {}) } };
  }
  throw new Erro(503, "não consegui guardar o pedido, tente de novo");
}
// ------------------------------------------------------------ cadastro do cliente e entrega (v2027.01.01zc, pedido do Tálisson, 01/01/2027)
// O cliente entra com celular e senha, sem mensagem paga. A sessão fica num cookie que o JavaScript da página não lê.
// pedido_entrega é lida também pelo app do motoqueiro (/entrega): mesmo id de vendas_montadas. confirma (4 números) só aparece para o cliente.
// v2027.01.01zp: relógio de cada entrega, pelo código do papel, que continua o mesmo quando a loja muda o pedido. chegou e saiu (1ª saída) em milissegundos
const ENT_TEMPO = "CREATE TABLE IF NOT EXISTS entrega_tempo (codigo TEXT PRIMARY KEY, chegou INTEGER NOT NULL, saiu INTEGER, motoboy TEXT)", ENT_TEMPO_I = "CREATE INDEX IF NOT EXISTS entrega_tempo_chegou ON entrega_tempo(chegou)";
const CLI_TABELAS = [
  "CREATE TABLE IF NOT EXISTS pedido_clientes (id INTEGER PRIMARY KEY AUTOINCREMENT, fone TEXT UNIQUE NOT NULL, nome TEXT NOT NULL, nasc TEXT NOT NULL, senha TEXT NOT NULL, sal TEXT NOT NULL, endereco TEXT, termos TEXT NOT NULL, termos_em TEXT NOT NULL, criado_em TEXT, criado_ms INTEGER NOT NULL, rede TEXT, erros INTEGER NOT NULL DEFAULT 0, trava INTEGER NOT NULL DEFAULT 0, codigo TEXT, codigo_ate INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS pedido_sessoes (resumo TEXT PRIMARY KEY, cliente INTEGER NOT NULL, expira INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS pedido_sessoes_cliente ON pedido_sessoes(cliente)",
  "CREATE TABLE IF NOT EXISTS pedido_falhas (rede TEXT PRIMARY KEY, n INTEGER NOT NULL, desde INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS pedido_entrega (id INTEGER PRIMARY KEY, codigo TEXT UNIQUE, confirma TEXT, fone TEXT, endereco TEXT, obs TEXT, taxa INTEGER, troco INTEGER)",
  // do app do motoqueiro; criada aqui também para as travas abaixo valerem desde o primeiro pedido (mesmas colunas de lá)
  "CREATE TABLE IF NOT EXISTS entrega_rota (id INTEGER PRIMARY KEY, motoboy TEXT NOT NULL, nome TEXT, estado TEXT NOT NULL, pegou_em INTEGER, saiu_em INTEGER, entregue_em INTEGER, dia TEXT, sem_codigo INTEGER NOT NULL DEFAULT 0, motivo TEXT, erros INTEGER NOT NULL DEFAULT 0, trava_ate INTEGER NOT NULL DEFAULT 0)",
  ENT_TEMPO, ENT_TEMPO_I,
  "CREATE TABLE IF NOT EXISTS pedido_cli_push (endpoint TEXT PRIMARY KEY, cliente INTEGER NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, aceitou_em TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS pedido_cli_push_cliente ON pedido_cli_push(cliente)",
  "CREATE INDEX IF NOT EXISTS vendas_quem ON vendas_montadas(quem)",
];
const TERMOS_VERSAO = "2027-01-01", CLI_DIAS = 180, CLI_COOKIE = "sbcliente", ENTREGA_TAXA = 700;
// v2027.01.01zn (pedido do Tálisson): a taxa faz parte do pedido no Linx, como acréscimo, igual ao iFood. Não precisa de produto cadastrado.
// Aqui ela é o item de código TAXA; o programinha 11.2 põe os R$ 7,00 no campo Desconto $ (com menos na frente) do produto de maior valor
const TAXA_FORA = "TAXA", TAXA_FORA_ITEM = [TAXA_FORA, "TAXA DE ENTREGA", 0, ENTREGA_TAXA / 100];
const PRECISA_TAXA = `Para a taxa de entrega entrar no Linx, abra a versão ${VENDER_TAXA} do programinha no computador do caixa.`;
const taxaForaDe = (itens) => itens.reduce((a, x) => a + (x[0] === TAXA_FORA ? Math.round(x[3] * 100) * x[2] : 0), 0);
// cigarro não vai em entrega: só retirada no balcão, com documento
const ENTREGA_FORA = /\b(cigarros?|palheiros?|charutos?|tabaco|fumo)\b/;
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const cliNome = (n, max) => String(n || "").normalize("NFC").replace(/[^\p{L} '-]/gu, "").replace(/\s+/g, " ").trim().slice(0, max).trim().toLowerCase().replace(/(^|[ '-])\p{L}/gu, (x) => x.toUpperCase()).replace(/ (Da|De|Do|Das|Dos|E)(?= )/g, (x) => x.toLowerCase());
const cliTexto = (t, max) => String(t || "").normalize("NFC").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
function cliFone(f) {
  const n = String(f || "").replace(/\D/g, "").replace(/^55(?=\d{11}$)/, "");
  if (!/^[1-9][1-9]9\d{8}$/.test(n)) throw new Erro(400, "escreva o celular com o DDD");
  return n;
}
function cliSenha(s) {
  if (typeof s !== "string" || s.length < 6 || s.length > 60) throw new Erro(400, "a senha precisa de pelo menos 6 letras ou números");
  return s;
}
function cliMaior(nasc) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(nasc || "")), d = m && new Date(nasc + "T00:00:00Z");
  if (!m || isNaN(d) || d.toISOString().slice(0, 10) !== nasc || Number(m[1]) < 1900) throw new Erro(400, "confira a data de nascimento");
  if (`${Number(m[1]) + 18}-${m[2]}-${m[3]}` > agora().slice(0, 10)) throw new Erro(403, "o aplicativo é só para maiores de 18 anos");
  return nasc;
}
const cliPublico = (c) => ({ nome: c.nome, fone: c.fone, nasc: c.nasc, endereco: c.endereco ? JSON.parse(c.endereco) : null });
async function cliSessao(db, req) {
  const t = new RegExp("(?:^|;\\s*)" + CLI_COOKIE + "=([\\w-]{43})").exec(req.headers.get("cookie") || "");
  return t ? db.prepare("SELECT c.* FROM pedido_sessoes s JOIN pedido_clientes c ON c.id=s.cliente WHERE s.resumo=? AND s.expira>?").bind(await resumoCodigo(t[1]), Date.now()).first() : null;
}
const cliCookie = (t, dias) => `${CLI_COOKIE}=${t}; Path=/api/pedido; Max-Age=${dias * 86400}; HttpOnly; Secure; SameSite=Lax`;
async function cliEntra(db, c) {
  const t = tokenNovo();
  await db.batch([db.prepare("DELETE FROM pedido_sessoes WHERE cliente=? AND expira<?").bind(c.id, Date.now()), db.prepare("INSERT INTO pedido_sessoes (resumo, cliente, expira) VALUES (?,?,?)").bind(await resumoCodigo(t), c.id, Date.now() + CLI_DIAS * 86400000)]);
  return { conta: cliPublico(c), _cookie: cliCookie(t, CLI_DIAS) };
}
// 5 erros no mesmo celular travam 10 minutos; 40 erros na mesma internet em 15 minutos também. A tentativa é contada ANTES de conferir, para várias juntas não furarem
async function cliTenta(db, env, req, fone, confere) {
  const t = Date.now(), rede = await pedidoRede(env, req);
  const f = await db.prepare("SELECT n FROM pedido_falhas WHERE rede=? AND desde>?").bind(rede, t - 900000).first();
  if (f && f.n >= 40) throw new Erro(429, "muitas tentativas, espere 15 minutos");
  const conta = "CASE WHEN trava>0 THEN 1 ELSE erros+1 END";
  const c = await db.prepare(`UPDATE pedido_clientes SET erros=${conta}, trava=CASE WHEN ${conta}>=5 THEN ? ELSE 0 END WHERE fone=? AND trava<=? RETURNING *`).bind(t + 600000, fone, t).first();
  if (!c && (await db.prepare("SELECT id FROM pedido_clientes WHERE fone=?").bind(fone).first())) throw new Erro(429, "muitas tentativas, espere 10 minutos ou peça ajuda na loja");
  if (c && (await confere(c))) {
    await db.prepare("UPDATE pedido_clientes SET erros=0, trava=0 WHERE id=?").bind(c.id).run();
    return c;
  }
  await db.prepare("INSERT INTO pedido_falhas (rede, n, desde) VALUES (?,1,?) ON CONFLICT(rede) DO UPDATE SET n=CASE WHEN desde>? THEN n+1 ELSE 1 END, desde=CASE WHEN desde>? THEN desde ELSE ? END").bind(rede, t, t - 900000, t - 900000, t).run();
  return null;
}
async function cliEndereco(db, e) {
  const cfg = await entregaCfg(db), x = e || {};
  const r = { cep: "", rua: cliTexto(x.rua, 90), numero: cliTexto(x.numero, 12), bairro: cliTexto(x.bairro, 50), cidade: cfg.cidade, complemento: cliTexto(x.complemento, 60), referencia: cliTexto(x.referencia, 90) };
  if (r.rua.length < 3) throw new Erro(400, "escreva a rua");
  if (!r.numero) throw new Erro(400, "escreva o número, ou S/N");
  if (r.bairro.length < 2) throw new Erro(400, "escreva o bairro");
  return r;
}
async function pedidoConta(db, env, req, metodo, corpo) {
  await venderTabela(db);
  const eu = await cliSessao(db, req);
  if (metodo === "GET") return { conta: eu ? cliPublico(eu) : null };
  if (Number(req.headers.get("content-length") || 0) > 5000) throw new Erro(413, "conteúdo grande demais");
  const d = await corpo();
  if (d.acao === "criar") {
    const nome = cliNome(d.nome, 60), fone = cliFone(d.fone), nasc = cliMaior(d.nasc), senha = cliSenha(d.senha);
    if (!/\p{L}{2,}.* \p{L}{2,}/u.test(nome)) throw new Erro(400, "escreva nome e sobrenome");
    if (d.termos !== TERMOS_VERSAO) throw new Erro(400, "para se cadastrar, aceite os Termos de Uso e a Política de Privacidade");
    const rede = await pedidoRede(env, req), t = Date.now();
    if ((await db.prepare("SELECT COUNT(*) AS n FROM pedido_clientes WHERE rede=? AND criado_ms>?").bind(rede, t - 3600000).first()).n >= 120) throw new Erro(429, "muitos cadastros agora, tente de novo mais tarde");
    const sal = aleatorioHex(16);
    const c = await db.prepare("INSERT INTO pedido_clientes (fone, nome, nasc, senha, sal, termos, termos_em, criado_em, criado_ms, rede) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fone) DO NOTHING RETURNING *").bind(fone, nome, nasc, await hashPin(senha, sal), sal, TERMOS_VERSAO, agora(), agora(), t, rede).first();
    if (!c) throw new Erro(409, "esse celular já tem cadastro, toque em Já tenho cadastro");
    return cliEntra(db, c);
  }
  if (d.acao === "entrar") {
    const c = await cliTenta(db, env, req, cliFone(d.fone), (x) => confereHash(String(d.senha || "").slice(0, 60), x.sal, x.senha));
    if (!c) throw new Erro(401, "celular ou senha não conferem");
    return cliEntra(db, c);
  }
  if (d.acao === "nova-senha") {
    const fone = cliFone(d.fone), senha = cliSenha(d.senha), veio = await resumoCodigo(fone + "|" + String(d.codigo || "").replace(/\D/g, ""));
    const c = await cliTenta(db, env, req, fone, (x) => !!x.codigo && x.codigo_ate > Date.now() && iguais(veio, x.codigo));
    if (!c) throw new Erro(401, "esse código não vale, peça outro na loja");
    const sal = aleatorioHex(16);
    await db.batch([db.prepare("UPDATE pedido_clientes SET senha=?, sal=?, codigo=NULL, codigo_ate=0 WHERE id=?").bind(await hashPin(senha, sal), sal, c.id), db.prepare("DELETE FROM pedido_sessoes WHERE cliente=?").bind(c.id)]);
    return cliEntra(db, c);
  }
  if (!eu) throw new Erro(401, "entre de novo com o seu celular e senha");
  if (d.acao === "salvar") {
    const nome = d.nome === undefined ? eu.nome : cliNome(d.nome, 60);
    if (!/\p{L}{2,}.* \p{L}{2,}/u.test(nome)) throw new Erro(400, "escreva nome e sobrenome");
    const endereco = d.endereco === undefined ? eu.endereco : JSON.stringify(await cliEndereco(db, d.endereco));
    return { conta: cliPublico(await db.prepare("UPDATE pedido_clientes SET nome=?, endereco=? WHERE id=? RETURNING *").bind(nome, endereco, eu.id).first()) };
  }
  // promoções no celular: cada aparelho aceita por si, e desligar apaga o endereço dele
  if (d.acao === "avisos") {
    if (!d.inscricao) return { chave: (await pixChavesPush(db)).pub };
    const s = d.inscricao, k = s.keys || {};
    if (!pixPushEndereco(s.endpoint) || !/^[\w-]{80,100}$/.test(k.p256dh || "") || !/^[\w-]{16,40}$/.test(k.auth || "")) throw new Erro(400, "este navegador não aceita notificações");
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO pedido_cli_push (endpoint, cliente, p256dh, auth, aceitou_em) VALUES (?,?,?,?,?)").bind(s.endpoint, eu.id, k.p256dh, k.auth, agora()),
      db.prepare("DELETE FROM pedido_cli_push WHERE cliente=? AND endpoint NOT IN (SELECT endpoint FROM pedido_cli_push WHERE cliente=? ORDER BY aceitou_em DESC LIMIT 5)").bind(eu.id, eu.id),
    ]);
    return { ok: true };
  }
  if (d.acao === "avisos-nao") {
    await db.prepare("DELETE FROM pedido_cli_push WHERE endpoint=? AND cliente=?").bind(String(d.endpoint || ""), eu.id).run();
    return { ok: true };
  }
  if (d.acao === "sair") {
    const t = new RegExp(CLI_COOKIE + "=([\\w-]{43})").exec(req.headers.get("cookie") || "");
    if (t) await db.prepare("DELETE FROM pedido_sessoes WHERE resumo=?").bind(await resumoCodigo(t[1])).run();
    return { conta: null, _cookie: cliCookie("", 0) };
  }
  // LGPD: apaga o cadastro e tira nome, celular e endereço dos pedidos. Produtos e valores ficam, sem dizer de quem são
  if (d.acao === "excluir") {
    // a loja pode dar baixa antes de o motoqueiro chegar: enquanto não entregar, o endereço não pode sumir
    if (!(await cliTenta(db, env, req, eu.fone, (x) => confereHash(String(d.senha || "").slice(0, 60), x.sal, x.senha)))) throw new Erro(401, "a senha não confere");
    if (await db.prepare("SELECT v.id FROM vendas_montadas v LEFT JOIN pedido_entrega e ON e.id=v.id LEFT JOIN entrega_rota r ON r.id=v.id WHERE v.quem=? AND (v.status='esperando' OR (v.status<>'cancelada' AND e.id IS NOT NULL AND (r.estado IN ('pegou','rota') OR (COALESCE(r.estado,'')<>'entregue' AND v.criado_em>?)))) LIMIT 1").bind(eu.id, depoisDe(-86400000)).first()) throw new Erro(409, "você tem um pedido em aberto, exclua o cadastro depois que ele terminar");
    await db.batch([
      db.prepare("UPDATE pedido_entrega SET fone=NULL, endereco=NULL, obs=NULL, confirma=NULL WHERE id IN (SELECT id FROM vendas_montadas WHERE quem=?)").bind(eu.id),
      db.prepare("UPDATE vendas_montadas SET cliente='Cliente', fone=NULL, quem=NULL WHERE quem=?").bind(eu.id),
      db.prepare("DELETE FROM pedido_sessoes WHERE cliente=?").bind(eu.id),
      db.prepare("DELETE FROM pedido_cli_push WHERE cliente=?").bind(eu.id),
      db.prepare("DELETE FROM pedido_clientes WHERE id=?").bind(eu.id),
    ]);
    return { conta: null, _cookie: cliCookie("", 0) };
  }
  throw new Erro(400, "pedido inválido, abra a página de novo");
}
// pedidos do próprio cliente. O nome sai da lista de nomes da página; o preço da loja, que fica guardado junto, nunca vai
async function pedidoMeus(db, req) {
  await venderTabela(db);
  const eu = await cliSessao(db, req);
  if (!eu) throw new Erro(401, "entre de novo com o seu celular e senha");
  const l = await db.prepare(CLI_PEDIDO + " WHERE v.quem=? AND COALESCE(v.mudou_por,'')<>'o cliente alterou' AND COALESCE(v.mudou_por,'') NOT LIKE '% (alterou)' AND COALESCE(v.mudou_por,'') NOT LIKE '% (teste)' ORDER BY v.id DESC LIMIT 20").bind(eu.id).all();
  const pode = new Set(((await db.prepare("SELECT id FROM vendas_montadas WHERE quem=? AND " + PEDIDO_TROCA).bind(eu.id).all()).results || []).map((x) => x.id));
  return { pedidos: (l.results || []).map((v) => ({ ...cliPedido(v), ...(pode.has(v.id) ? { pode: true } : {}) })) };
}
const CLI_PEDIDO = "SELECT v.id, v.chave, v.criado_em, v.recebeu, v.forma, v.itens, v.centavos, v.status, v.envio, v.mudou_por, v.mudou_loja, e.taxa, e.confirma, r.estado AS rota, r.nome AS moto, r.saiu_em, r.entregue_em FROM vendas_montadas v LEFT JOIN pedido_entrega e ON e.id=v.id LEFT JOIN entrega_rota r ON r.id=v.id";
// o pedido como o cliente vê. Entra aceito sozinho (Tálisson, 01/01). passo: 0 aceito, 1 com o motoqueiro, 2 em rota, 3 entregue; na retirada, 0 aceito e 1 finalizado
function cliPedido(v) {
  const ent = v.taxa !== null, itens = JSON.parse(v.itens), fim = v.status === "cancelada", cs = !fim && v.status !== "lancada" && v.rota !== "entregue" ? cascosDe(itens) : null;
  return {
    numero: v.id, em: v.criado_em, forma: v.forma, centavos: v.centavos, entrega: ent, taxa: v.taxa || 0,
    estado: fim ? "cancelado" : v.rota === "rota" || v.rota === "entregue" || v.rota === "voltou" ? v.rota : v.status === "lancada" && !ent ? "fim" : "preparo",
    ...(fim && v.mudou_por === CLI_CANCELOU ? { euCancelei: true } : {}),
    passo: ent ? { pegou: 1, rota: 2, entregue: 3 }[v.rota] || 0 : v.status === "lancada" ? 1 : 0,
    ...(ent && /^(pegou|rota|entregue)$/.test(v.rota || "") ? { moto: String(v.moto || "").trim().split(/\s+/)[0], saiu: v.saiu_em || 0, chegou: v.entregue_em || 0 } : {}),
    ...(fim ? {} : v.status === "lancada" ? { pago: true } : jaRecebeu(v)),
    ...(cs ? { cascos: cs.txt } : {}),
    ...(v.confirma && !fim && v.rota !== "entregue" && v.criado_em > depoisDe(-86400000) ? { confirma: v.confirma } : {}),
    ...(v.mudou_loja ? { mudou: JSON.parse(v.mudou_loja) } : {}),
    itens: itens.filter((x) => !ent || !ehTaxa(x)).map((x) => [x[0], x[1], x[2]]),
  };
}
// quem pediu sem cadastro acompanha pela chave, que só o aparelho dele tem. Se a loja mudou o pedido, segue para o que ficou no lugar
async function pedidoAndamento(db, url) {
  const chave = String(url.searchParams.get("chave") || "");
  if (!/^[0-9a-f]{32}$/.test(chave)) throw new Erro(400, "pedido inválido");
  await venderTabela(db);
  let v = await db.prepare(CLI_PEDIDO + " WHERE v.chave=?").bind(chave).first();
  for (let i = 0; v && v.status === "cancelada" && i < 10; i++) {
    const n = await db.prepare(CLI_PEDIDO + " WHERE v.veio=?").bind(v.id).first();
    if (!n) break;
    v = n;
  }
  if (!v) throw new Erro(404, "não encontrei esse pedido");
  const t = await db.prepare(`SELECT (${PEDIDO_TROCA}) AS pode FROM vendas_montadas WHERE id=?`).bind(v.id).first(), p = cliPedido(v);
  return { pedido: { ...p, chave: v.chave, pode: !!(t && t.pode), valores: JSON.parse(v.itens).filter((x) => !p.entrega || !ehTaxa(x)).map((x) => (Math.round(x[3] * 100) + (x[4] || 0)) * x[2]) } };
}
// o que a loja mudou: [código, nome, tinha, ficou]. Junta com a mudança anterior, para o cliente ver sempre contra o que ele pediu
function lojaMudou(velha, itens) {
  const m = new Map((velha.mudou_loja ? JSON.parse(velha.mudou_loja) : []).map((x) => [x[0], x])), antes = JSON.parse(velha.itens).filter((x) => !ehTaxa(x)), agora = itens.filter((x) => !ehTaxa(x));
  for (const x of [...antes, ...agora]) {
    const a = antes.find((y) => y[0] === x[0]), b = agora.find((y) => y[0] === x[0]), ja = m.get(x[0]), de = ja ? ja[2] : a ? a[2] : 0, para = b ? b[2] : 0;
    if (de === para) m.delete(x[0]); else m.set(x[0], [x[0], x[1], de, para]);
  }
  return m.size ? JSON.stringify([...m.values()]) : null;
}
const cliNomeProduto = (n) => String(n).toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
// Entrega: começa DESLIGADA até a loja estar pronta para receber (administrador liga). Taxa única, só em Crateús, sem pedido mínimo; o motoqueiro leva a maquininha (Tálisson, 01/01).
// Loja aberta ou fechada é o mesmo botão para tudo (meta pedido_qr_off): fechada, o cliente vê os produtos e não consegue enviar
const entregaCfg = async (db) => ({ ligada: false, cidade: "Crateús", ...((await lerMeta(db, "entrega_cfg")) || {}) });
const entregaPublica = (c) => (c.ligada && c.produto ? { taxa: ENTREGA_TAXA, cidade: c.cidade } : null);
async function entregaConfere(db, eu, d, forma, itens, produtos) {
  const cfg = await entregaCfg(db), p = entregaPublica(cfg);
  if (!eu) throw new Erro(401, "para entrega, entre com o seu celular e senha");
  if (!p) throw new Erro(409, "a entrega está desligada agora, escolha retirada na loja");
  if (!eu.endereco) throw new Erro(400, "coloque o endereço da entrega");
  const endereco = await cliEndereco(db, JSON.parse(eu.endereco));
  if (itens.some((x) => ENTREGA_FORA.test(semAcento(x[1])))) throw new Erro(400, "cigarro é só para retirada na loja, tire do pedido ou escolha retirada");
  const total = produtos + ENTREGA_TAXA, troco = forma === "Dinheiro" ? Number(d.troco || 0) : 0;
  if (!Number.isInteger(troco) || troco < 0 || troco > 1000000) throw new Erro(400, "confira o troco");
  if (troco && troco < total) throw new Erro(400, "o valor para o troco é menor que o total");
  const x = cfg.produto === TAXA_FORA ? TAXA_FORA_ITEM : (((await lerMeta(db, "estoque_linx")) || {}).itens || []).find((i) => i[0] === cfg.produto);
  if (!x || Math.round(x[3] * 100) !== ENTREGA_TAXA) throw new Erro(409, "a entrega está com um problema agora, escolha retirada ou ligue para a loja");
  itens.push([x[0], x[1], 1, x[3], 0]);
  return { taxa: ENTREGA_TAXA, endereco, obs: cliTexto(d.obs, 150), troco };
}
const ehTaxa = (x) => /\btaxa\b/.test(semAcento(x[1]));
async function entregaLigar(db, sessao, ligada) {
  let produto = null;
  if (ligada) {
    const l = (((await lerMeta(db, "estoque_linx")) || {}).itens || []).filter((x) => ehTaxa(x) && /\bentrega\b/.test(semAcento(x[1]))), x = l.find((i) => Math.round(i[3] * 100) === ENTREGA_TAXA);
    if (!x && l.length) throw new Erro(409, `no Linx, "${l[0][1]}" não está com o preço de R$ 7,00. Corrija e leia os preços de novo`);
    produto = x ? x[0] : TAXA_FORA;
    if (!x && ((await lerMeta(db, "vender_versao")) || 0) < VENDER_TAXA) throw new Erro(409, `antes de ligar, abra a versão ${VENDER_TAXA} do programinha no computador do caixa, é ela que põe a taxa de R$ 7,00 no Linx`);
  } else produto = ((await lerMeta(db, "entrega_cfg")) || {}).produto || null; // desligou: os pedidos abertos continuam com a taxa
  await db.batch([sqlMeta(db, "entrega_cfg", { ...((await lerMeta(db, "entrega_cfg")) || {}), ligada, produto }), sqlRegistro(db, sessao.nome, null, ligada ? "ligou a entrega no aplicativo do cliente" : "desligou a entrega no aplicativo do cliente", {})]);
  return { ok: true, ligada };
}
// o que a loja vê de cada pedido de entrega. Os 4 números do cliente (confirma) nunca entram aqui
async function entregasDe(db, ids) {
  if (!ids.length) return {};
  const l = (await db.prepare(`SELECT e.id, e.codigo, e.fone, e.endereco, e.obs, e.taxa, e.troco, r.estado, r.nome AS motoboy, t.chegou, t.saiu FROM pedido_entrega e LEFT JOIN entrega_rota r ON r.id=e.id LEFT JOIN entrega_tempo t ON t.codigo=e.codigo WHERE e.id IN (${ids.map(Number).join(",")})`).all()).results || [];
  return Object.fromEntries(l.map((x) => [x.id, { ...x, endereco: x.endereco ? JSON.parse(x.endereco) : null }]));
}
// QR Code do papel e da tela: versão 4, correção M, máscara 0. Serve para até 62 letras; o endereço tem 44
function qrLinhas(texto) {
  const N = 33, dados = new TextEncoder().encode(texto), bits = [];
  if (dados.length > 62) throw new Erro(500, "texto grande demais para o QR Code");
  const poe = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  poe(4, 4); poe(dados.length, 8); for (const b of dados) poe(b, 8); poe(0, 4);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join("").padEnd(8, "0"), 2));
  for (let i = 0; cw.length < 64; i++) cw.push(i % 2 ? 17 : 236);
  // correção de erro: Reed-Solomon, 2 blocos de 32 com 18 de correção
  const ex = [], lg = []; for (let i = 0, x = 1; i < 255; i++) { ex[i] = x; lg[x] = i; x = x * 2 ^ (x > 127 ? 285 : 0); }
  const mul = (a, b) => (a && b ? ex[(lg[a] + lg[b]) % 255] : 0);
  let g = [1]; for (let i = 0; i < 18; i++) { const n = [...g, 0]; g.forEach((c, j) => (n[j + 1] ^= mul(c, ex[i]))); g = n; }
  const bl = [cw.slice(0, 32), cw.slice(32)], ec = bl.map((b) => { const r = [...b, ...Array(18).fill(0)]; for (let i = 0; i < 32; i++) { const c = r[i]; if (c) g.forEach((y, j) => (r[i + j] ^= mul(y, c))); } return r.slice(32); });
  const fim = []; for (let i = 0; i < 32; i++) fim.push(bl[0][i], bl[1][i]); for (let i = 0; i < 18; i++) fim.push(ec[0][i], ec[1][i]);
  const m = Array.from({ length: N }, () => Array(N).fill(-1)), set = (y, x, v) => { if (y >= 0 && x >= 0 && y < N && x < N) m[y][x] = v ? 1 : 0; };
  for (const [a, b] of [[0, 0], [0, N - 7], [N - 7, 0]]) for (let y = -1; y < 8; y++) for (let x = -1; x < 8; x++) { const d = Math.max(Math.abs(y - 3), Math.abs(x - 3)); set(a + y, b + x, d !== 2 && d < 4); }
  for (let y = -2; y < 3; y++) for (let x = -2; x < 3; x++) set(26 + y, 26 + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
  for (let i = 8; i < N - 8; i++) { m[6][i] = m[i][6] = i % 2 ? 0 : 1; }
  // formato M com máscara 0 = 101010000010010
  const f = "101010000010010".split("").map(Number);
  for (let i = 0; i < 15; i++) { const [y, x] = i < 6 ? [8, i] : i < 8 ? [8, i + 1] : i === 8 ? [7, 8] : [14 - i, 8]; m[y][x] = f[i]; if (i < 7) m[N - 1 - i][8] = f[i]; else m[8][N - 15 + i] = f[i]; }
  m[N - 8][8] = 1;
  let k = 0;
  for (let c = N - 1, sobe = true; c > 0; c -= 2, sobe = !sobe) { if (c === 6) c--; for (let i = 0; i < N; i++) { const y = sobe ? N - 1 - i : i; for (const x of [c, c - 1]) if (m[y][x] < 0) { const b = k < 800 ? (fim[k >> 3] >> (7 - (k & 7))) & 1 : 0; k++; m[y][x] = b ^ ((y + x) % 2 ? 0 : 1); } } }
  return m.map((l) => l.join(""));
}
const entregaQr = (origem, codigo) => qrLinhas(origem + "/entrega?c=" + codigo);
// avisos no celular de quem ligou as notificações no aplicativo
async function cliPush(db, origem, l, aviso, vale) {
  const chaves = await pixChavesPush(db), fora = [];
  let foi = 0;
  await Promise.allSettled(l.map(async (s) => {
    const r = await pixPushUm(chaves, origem, s, aviso, vale);
    if (r.status === 404 || r.status === 410) fora.push(s.endpoint); else if (r.ok) foi++;
  }));
  if (fora.length) await db.batch(fora.map((e) => db.prepare("DELETE FROM pedido_cli_push WHERE endpoint=?").bind(e)));
  return foi;
}
// o motoqueiro tocou em "Saí para entrega": avisa os clientes daqueles pedidos
async function cliSaiu(db, origem, ids) {
  const l = (await db.prepare(`SELECT p.endpoint, p.p256dh, p.auth, v.id FROM vendas_montadas v JOIN pedido_cli_push p ON p.cliente=v.quem WHERE v.id IN (${ids.map(Number).join(",")}) LIMIT 40`).all()).results || [];
  for (const id of new Set(l.map((x) => x.id))) await cliPush(db, origem, l.filter((x) => x.id === id), { titulo: "Seu pedido saiu para entrega", texto: "Abra o aplicativo para ver o código de entrega. Tenha um documento com foto em mãos.", tag: "pedido" + id }, 3600);
}
// a loja tirou um produto, mudou ou cancelou o pedido: avisa o cliente no celular
async function cliMudou(db, origem, id) {
  const v = await db.prepare("SELECT id, quem, status, centavos, mudou_loja FROM vendas_montadas WHERE id=?").bind(id).first();
  if (!v || !v.quem) return;
  const l = (await db.prepare("SELECT endpoint, p256dh, auth FROM pedido_cli_push WHERE cliente=? LIMIT 10").bind(v.quem).all()).results || [], m = v.mudou_loja ? JSON.parse(v.mudou_loja) : [];
  if (!l.length) return;
  const falta = m.filter((x) => x[3] < x[2]).map((x) => cliNomeProduto(x[1]) + (x[3] ? ` (só tem ${x[3]})` : "")), total = "Novo total: R$ " + venderReais(v.centavos) + ".";
  await cliPush(db, origem, l, v.status === "cancelada" ? { titulo: "A loja cancelou o seu pedido", texto: "Abra o aplicativo para falar com a loja ou fazer outro pedido.", tag: "pedido" + id } : { titulo: falta.length ? "Faltou produto no seu pedido" : "A loja alterou o seu pedido", texto: (falta.length ? "Não tem agora: " + falta.join(", ").slice(0, 200) + ". " : "") + total, tag: "pedido" + id }, 3600);
}
const cliTemAviso = async (db, quem) => !!(quem && (await db.prepare("SELECT 1 AS n FROM pedido_cli_push WHERE cliente=? LIMIT 1").bind(quem).first()));
// promoção para todos, 40 aparelhos por vez (limite do Cloudflare); a tela chama de novo a partir de "proximo". Só o administrador
const PROMO_ESPERA = 10 * 60000;
async function promocao(db, sessao, metodo, corpo, origem) {
  await venderTabela(db);
  const ult = await lerMeta(db, "promo_ult");
  if (metodo === "GET") return { aparelhos: (await db.prepare("SELECT COUNT(*) AS n FROM pedido_cli_push").first()).n, ultima: ult ? { titulo: ult.titulo, em: ult.em, enviados: ult.enviados } : null };
  const d = await corpo(), chave = String(d.chave || ""), titulo = cliTexto(d.titulo, 50), texto = cliTexto(d.texto, 150);
  if (!/^[0-9a-f]{32}$/.test(chave)) throw new Erro(400, "abra a tela de novo");
  if (titulo.length < 3 || texto.length < 3) throw new Erro(400, "escreva o título e a mensagem");
  const segue = ult && ult.chave === chave;
  if (!segue && ult && Date.now() - ult.ms < PROMO_ESPERA) throw new Erro(429, "uma promoção acabou de ser enviada, espere 10 minutos para mandar outra");
  // o lugar onde parou fica no banco: toque repetido ou internet ruim não manda duas vezes para o mesmo aparelho
  const de = segue ? ult.ate : "";
  if (segue && ult.fim && !ult.leva) return { ok: true, enviados: ult.enviados, fim: true };
  // leva = hora da leva que está saindo agora; 0 = nenhuma
  if (segue && Date.now() - ult.leva < 30000) throw new Erro(425, "essa promoção já está sendo enviada");
  const l = (await db.prepare("SELECT endpoint, p256dh, auth FROM pedido_cli_push WHERE endpoint>? ORDER BY endpoint LIMIT 40").bind(de).all()).results || [];
  if (!segue && !l.length) throw new Erro(409, "nenhum cliente ligou as notificações ainda");
  const m = { chave, titulo, em: segue ? ult.em : agora(), ms: segue ? ult.ms : Date.now(), ate: l.length ? l[l.length - 1].endpoint : de, enviados: segue ? ult.enviados : 0, fim: l.length < 40, leva: Date.now() };
  const novo = JSON.stringify(m), pode = await db.prepare(ult ? "UPDATE meta SET valor=? WHERE chave='promo_ult' AND valor=? RETURNING chave" : "INSERT INTO meta (chave, valor) VALUES ('promo_ult', ?) ON CONFLICT(chave) DO NOTHING RETURNING chave").bind(...(ult ? [novo, JSON.stringify(ult)] : [novo])).first();
  if (!pode) throw new Erro(425, "essa promoção já está sendo enviada");
  if (!segue) await sqlRegistro(db, sessao.nome, null, "mandou promoção para os clientes", { titulo, texto }).run();
  m.enviados += await cliPush(db, origem, l, { titulo, texto, tag: "promo" + chave.slice(0, 8) }, 6 * 3600);
  m.leva = 0;
  await db.batch([sqlMeta(db, "promo_ult", m)]);
  return { ok: true, enviados: m.enviados, fim: m.fim };
}
const ENTREGA_LETRAS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 31 letras: sorteio sem puxar para nenhuma
function entregaCodigo() {
  let s = "";
  while (s.length < 6) for (const x of crypto.getRandomValues(new Uint8Array(12))) if (x < 248 && s.length < 6) s += ENTREGA_LETRAS[x % 31];
  return s;
}
// v2027.01.01zl: dia e ano do nascimento, 01/05/1993 = 0193, para o cliente saber de cabeça (Tálisson, 01/01). nasc = AAAA-MM-DD
const entregaConfirma = (nasc) => String(nasc).slice(8, 10) + String(nasc).slice(2, 4);
// Papel do pedido do cliente: o site monta as linhas e o programinha do caixa (10.5 ou mais nova) só desenha. Estados: fila, indo, ok, erro. Passou de 30 min sem imprimir, não sai mais
const PAPEL_VENCE = 30 * 60000;
let nomesBonitos = null;
async function papelNomes(env, origem) {
  if (!nomesBonitos) try {
    const t = await (await env.ASSETS.fetch(new Request(origem + "/pedido-nomes.js"))).text(), n = new Map();
    for (const m of t.matchAll(/^"(\d+)":(\[.*\]),?\r?$/gm)) n.set(m[1], JSON.parse(m[2])[0]);
    if (n.size) nomesBonitos = n;
  } catch { /* fica o nome do Linx */ }
  return nomesBonitos || new Map();
}
// mesma trava do pedido-nomes.js: o nome bonito só vale se tiver pelo menos uma palavra do nome do Linx
function papelNome(x, nomes) {
  const limpo = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(), n = nomes.get(String(x[0])), puro = limpo(x[1]);
  return n && limpo(n).split(/[^a-z0-9]+/).some((w) => w.length > 1 && !/^(\d+(ml|g|l)?|cerveja|lata|long|neck|vinho|de|do|da|com|sem)$/.test(w) && puro.includes(w)) ? n : x[1];
}
// v2027.01.01zt (Tálisson): papel do delivery pela metade. K = QR Code de 17 mm com o código ao lado, só a versão 11.3 desenha
function papelEntrega(v, nomes, e, qr, meio) {
  const itens = JSON.parse(v.itens), pagos = v.pagos ? JSON.parse(v.pagos) : [[v.forma, v.centavos]], rs = (c) => "R$ " + venderReais(c), un = itens.reduce((a, x) => a + (ehTaxa(x) ? 0 : x[2]), 0);
  const a = e.endereco || {}, f = e.fone || v.fone || "", rua = String(a.rua || "").trim(), num = String(a.numero || "").trim(), mudou = v.alterou || v.mudou_loja || v.veio;
  const l = [["T", (mudou ? "ALTERADO " : "ENTREGA ") + v.id, String(v.criado_em || "").replace(/^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d).*$/, "$2/$1 $3")], ["G", v.cliente || "Venda " + v.id, ""]];
  if (mudou) l.push(["N", "Jogue fora o papel anterior", ""]);
  // quem repete o número no fim da rua não sai com ele duas vezes
  l.push(["I", [rua, num && !rua.split(/[\s,]+/).slice(1).includes(num) ? num : "", a.bairro].filter(Boolean).join(", "), ""]);
  const ref = [a.complemento, a.referencia && "Ref.: " + a.referencia].filter(Boolean).join(". ");
  const fone = f && `(${f.slice(0, 2)}) ${f.slice(2, 7)}-${f.slice(7)}`;
  if (ref || fone) l.push(ref ? ["N", ref, fone] : ["N", "Celular: " + fone, ""]);
  if (e.obs) l.push(["I", "Obs.: " + e.obs, ""]);
  l.push(["H", "", ""]);
  for (const x of itens) l.push(ehTaxa(x) ? ["N", "Taxa de entrega", rs((Math.round(x[3] * 100) + (x[4] || 0)) * x[2])] : ["I", `${x[2]}x ${papelNome(x, nomes)}`, rs((Math.round(x[3] * 100) + (x[4] || 0)) * x[2])]);
  l.push(["H", "", ""], ["G", "Total", rs(v.centavos)]);
  pagos.forEach((p, i) => l.push(["I", "Pagamento: " + p[0], pagos.length > 1 ? rs(p[1]) : i ? "" : un + (un === 1 ? " item" : " itens")]));
  const jp = jaRecebeu(v);
  if (jp.pago) l.push(["G", "JÁ PAGO", "Não cobrar"]);
  else if (jp.pagou) l.push(["G", "Falta cobrar", rs(v.centavos - jp.pagou)]);
  else if (v.recebido) l.push(["I", "Levar troco para " + rs(v.recebido), "Troco " + rs(v.recebido - venderEmDinheiro(v.pagos ? pagos : null, v.forma, v.centavos))]);
  const cs = cascosDe(itens);
  if (cs) l.push(["I", `Receber ${cs.n} ${cs.n === 1 ? "casco" : "cascos"}: ${cs.txt}`, ""]);
  l.push(["H", "", ""]);
  if (qr && meio) l.push(["K", qr.join("/"), e.codigo + "|Motoqueiro: leia o QR ou digite|Só maiores de 18: ver documento"]);
  else l.push(["G", "Código " + e.codigo, ""], ...(qr ? [["Q", qr.join("/"), ""]] : []), ["N", "Só para maiores de 18: confira o documento", ""]);
  return l;
}
function papelLinhas(v, nomes, e, qr, meio) {
  if (v.status === "cancelada") return [["T", "PEDIDO CANCELADO", ""], ["C", v.cliente || "Venda " + v.id, ""], ["N", (e ? "Delivery, pedido " : "Retirada, pedido ") + v.id, "R$ " + venderReais(v.centavos)], ["H", "", ""], ["P", "O cliente cancelou", ""], ["N", "Jogue fora o papel deste pedido", ""], ["N", "e guarde os produtos.", ""]];
  if (e) return papelEntrega(v, nomes, e, qr, meio);
  const itens = JSON.parse(v.itens), pagos = v.pagos ? JSON.parse(v.pagos) : [[v.forma, v.centavos]], rs = (c) => "R$ " + venderReais(c), un = itens.reduce((a, x) => a + (ehTaxa(x) ? 0 : x[2]), 0);
  const l = [["T", v.alterou || v.mudou_loja || v.veio ? "PEDIDO ALTERADO" : v.origem ? "PEDIDO DO QR CODE" : v.tipo === "ifood" ? "PEDIDO DO IFOOD" : "PEDIDO DO BALCÃO", String(v.criado_em || "").replace(/^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d).*$/, "$2/$1 $3")], ["C", v.tipo === "ifood" ? "iFood " + v.pedido : v.cliente || "Venda " + v.id, ""], ...(v.origem ? [["N", "Pedido " + v.id, ""]] : []), ...(v.fone ? [["N", `Celular: (${v.fone.slice(0, 2)}) ${v.fone.slice(2, 7)}-${v.fone.slice(7)}`, ""]] : []), ...(v.alterou || v.mudou_loja || v.veio ? [["N", "Jogue fora o papel anterior", ""]] : []), ["H", "", ""]];
  for (const x of itens) l.push(["I", `${x[2]}x ${papelNome(x, nomes)}`, rs((Math.round(x[3] * 100) + (x[4] || 0)) * x[2])]);
  l.push(["H", "", ""], ["G", "Total", rs(v.centavos)], ["N", un + (un === 1 ? " unidade" : " unidades"), ""]);
  for (const p of pagos) l.push(["P", "Pagamento: " + p[0], pagos.length > 1 ? rs(p[1]) : ""]);
  const cs = v.por === "QR Code" ? cascosDe(itens) : null, jp = jaRecebeu(v);
  if (jp.pagou) l.push(["P", jp.pago ? "JÁ PAGO" : "Falta pagar", jp.pago ? "" : rs(v.centavos - jp.pagou)]);
  if (cs) l.push(["P", `Receber ${cs.n} ${cs.n === 1 ? "casco" : "cascos"}: ${cs.txt}`, ""]);
  if (v.recebido) l.push(["N", "Deu " + rs(v.recebido), "Troco " + rs(v.recebido - venderEmDinheiro(v.pagos ? pagos : null, v.forma, v.centavos))]);
  return l;
}
// v2027.01.01zo (pedido do Tálisson): o pedido de delivery sai na DELIVERY; sem ela no computador, sai junto com a retirada
function papelImpressoraEnt(i, quer, querRet) {
  const l = (i && i.l) || [];
  return l.find((x) => x === quer) || l.find((x) => /delivery/i.test(x)) || papelImpressora(i, querRet);
}
// impressora escolhida em Ajustes; sem escolha, a RETIRADA; sem ela, a padrão do Windows
function papelImpressora(i, quer) {
  const l = (i && i.l) || [];
  return l.find((x) => x === quer) || l.find((x) => /retirada/i.test(x)) || l.find((x) => x === i.padrao) || l[0] || "";
}
// tira um papel da fila. Cada papel só sai uma vez, mesmo com duas chamadas juntas
async function venderPapel(db, req, env, versao) {
  const pp = await db.prepare("UPDATE vendas_montadas SET papel='indo', papel_ms=?, papel_det=NULL WHERE papel='fila' AND id=(SELECT id FROM vendas_montadas WHERE papel='fila' AND papel_ms>? AND (status<>'cancelada' OR mudou_por='o cliente cancelou') ORDER BY papel_ms LIMIT 1) RETURNING *").bind(Date.now(), Date.now() - PAPEL_VENCE).first();
  if (!pp) return null;
  const [i, quer, querEnt, nomes] = await Promise.all([lerMeta(db, "vender_impressoras"), lerMeta(db, "vender_impressora"), lerMeta(db, "vender_impressora_ent"), papelNomes(env, new URL(req.url).origin)]), e = (await entregasDe(db, [pp.id]))[pp.id];
  return { id: pp.id + (pp.status === "cancelada" ? PAPEL_CANC : 0), impressora: e ? papelImpressoraEnt(i, querEnt, quer) : papelImpressora(i, quer), linhas: papelLinhas(pp, nomes, e, e && versao >= VENDER_QR ? entregaQr(new URL(req.url).origin, e.codigo) : null, versao >= VENDER_MEIO).map((x) => ({ e: x[0], a: x[1], b: x[2] })) };
}
async function venderPrograma(db, req, caminho, d, env) {
  const g = await lerMeta(db, "vender_pc"), veio = String(req.headers.get("x-vender-codigo") || "").trim().toUpperCase();
  if (!g || !g.resumo || !/^[A-Z2-9]{12}$/.test(veio) || !iguais(await resumoCodigo(veio), g.resumo)) throw new Erro(401, "código do programinha inválido");
  await venderTabela(db);
  if (caminho === "/api/robo/vender/pegar") {
    const visto = (await lerMeta(db, "vender_visto")) || 0;
    if (Date.now() - visto > 45000) await db.batch([sqlMeta(db, "vender_visto", Date.now())]);
    const versao = Math.round(Number(d.versao) * 10) / 10 || 0;
    if (versao !== (await lerMeta(db, "vender_versao"))) await db.batch([sqlMeta(db, "vender_versao", versao)]);
    if (typeof d.caixa === "string") {
      const nome = d.caixa.replace(/[^A-Za-z .'-]/g, "").trim().slice(0, 60);
      if (nome !== ((await lerMeta(db, "vender_caixa")) || {}).nome) await db.batch([sqlMeta(db, "vender_caixa", { nome, em: agora() })]);
    }
    // v2027.01.01k: as impressoras deste computador chegam quando o programinha liga
    if (Array.isArray(d.impressoras)) {
      const i = { l: d.impressoras.map((x) => String(x).slice(0, 120)).filter((x) => x && !/pdf|xps|onenote|\bfax\b/i.test(x)).slice(0, 20), padrao: String(d.padrao || "").slice(0, 120) };
      if (JSON.stringify(i) !== JSON.stringify(await lerMeta(db, "vender_impressoras"))) await db.batch([sqlMeta(db, "vender_impressoras", i)]);
    }
    await venderVencer(db);
    // v2026.12.30q: a partir da v9.0 o programinha fica esperando na linha até 8 segundos, então o pedido sai na hora e com menos chamadas no dia
    const esperar = d.espera === true, filas = versao >= VENDER_BAIXA ? "('fila','bfila')" : "('fila')";
    // v2027.01.02d: a partir da 11.7 quem busca o papel é outra tarefa do programinha, que não espera o lançamento nem a baixa
    const papeis = versao >= VENDER_PAPEL && d.papel !== false, vivo = Date.now() - PAPEL_VENCE;
    for (let i = 0; esperar && i < 14 && !(await db.prepare(`SELECT id FROM vendas_montadas WHERE envio IN ${filas} AND status='esperando' LIMIT 1`).first()) && !(papeis && (await db.prepare("SELECT id FROM vendas_montadas WHERE papel='fila' AND papel_ms>? AND (status<>'cancelada' OR mudou_por='o cliente cancelou') LIMIT 1").bind(vivo).first())); i++) await new Promise((ok) => setTimeout(ok, 600));
    // o papel vai antes: leva um segundo e a equipe confere os produtos enquanto o pedido é lançado
    const papel = papeis ? await venderPapel(db, req, env, versao) : null;
    if (papel) return { venda: null, esperou: true, papel };
    const v0 = await db.prepare(`UPDATE vendas_montadas SET envio=CASE envio WHEN 'bfila' THEN 'bmontando' ELSE 'montando' END, envio_ms=?, envio_det=NULL, envio_pct=10, envio_passo=NULL WHERE id=(SELECT id FROM vendas_montadas WHERE envio IN ${filas} AND status='esperando' ORDER BY envio='bfila' DESC, envio_ms, id LIMIT 1) AND envio IN ${filas} RETURNING *`).bind(Date.now()).first();
    if (!v0) return { venda: null, esperou: esperar };
    const v = v0, taxa = v.envio === "bmontando" ? 0 : taxaForaDe(JSON.parse(v.itens));
    if (taxa && versao < VENDER_TAXA) {
      await db.prepare("UPDATE vendas_montadas SET envio='erro', envio_det=?, envio_ms=? WHERE id=? AND envio='montando'").bind(PRECISA_TAXA, Date.now(), v.id).run();
      await venderLote(db);
      return { venda: null, esperou: false };
    }
    const puro = (s) => String(s).normalize("NFD").replace(/[^\x20-\x7e]/g, "");
    if (v.envio === "bmontando") return { venda: { id: numLinx(v), baixa: true, imprimir: false, caixa: ((await lerMeta(db, "vender_caixa")) || {}).nome || "", centavos: v.centavos, forma: puro(v.pagos ? JSON.parse(v.pagos).map((p) => `${p[0]} ${venderReais(p[1])}`).join(" + ") : v.forma), itens: [] } };
    // desconto e acréscimo vão no campo Desconto $ do Linx (acréscimo com menos na frente). Programinha antes da v9.0 não sabe pôr acréscimo: aí vai como recado para a hora da baixa
    const itens = JSON.parse(v.itens).filter((x) => x[0] !== TAXA_FORA), leva = taxa ? itens.reduce((m, x, i) => ((x[3] || 0) * x[2] > (itens[m][3] || 0) * itens[m][2] ? i : m), 0) : -1, sabe = versao >= VENDER_ACRESCIMO, aj = sabe ? { acrescimo: 0 } : venderAjustes(itens), pagos = v.pagos ? JSON.parse(v.pagos) : null;
    const troco = v.recebido ? ` ${pagos ? "deu " : ""}${venderReais(v.recebido)} troco ${venderReais(v.recebido - venderEmDinheiro(pagos, v.forma, v.centavos))}` : "";
    const paga = pagos ? pagos.map((p) => `${p[0]} ${venderReais(p[1])}${p[0] === "Dinheiro" ? troco : ""}`).join(" + ") : v.forma + troco;
    return { venda: { id: numLinx(v), tipo: v.tipo, obs: puro(`${aj.acrescimo ? "ACRESCIMO " + venderReais(aj.acrescimo) + " NA BAIXA - " : ""}${v.tipo === "ifood" ? "iFood " + v.pedido : "Balcao"}${taxa ? " - ENTREGA " + venderReais(taxa) : ""} - ${paga} - site ${numLinx(v)}`), nome: v.tipo === "ifood" ? "IFOOD " + v.pedido : "BALCAO", centavos: v.centavos - aj.acrescimo, itens: itens.map((x, i) => ({ cod: x[0], nome: puro(x[1]), q: x[2], linx: Math.round((x[3] || 0) * 100), desc: sabe ? -(x[4] || 0) : Math.max(0, -(x[4] || 0)), ...(i === leva ? { taxa } : {}) })) } };
  }
  if (caminho === "/api/robo/vender/pegar-papel") {
    const versao = Math.round(Number(d.versao) * 10) / 10 || 0;
    for (let i = 0; i < 18; i++) {
      if (await db.prepare("SELECT id FROM vendas_montadas WHERE papel='fila' AND papel_ms>? AND (status<>'cancelada' OR mudou_por='o cliente cancelou') LIMIT 1").bind(Date.now() - PAPEL_VENCE).first()) {
        const papel = await venderPapel(db, req, env, versao);
        if (papel) return { papel };
      }
      await new Promise((ok) => setTimeout(ok, 450));
    }
    return { papel: null };
  }
  if (caminho === "/api/robo/vender/papel") {
    const r = await db.prepare("UPDATE vendas_montadas SET papel=?, papel_det=?, papel_ms=? WHERE id=? AND papel='indo' RETURNING id").bind(d.ok === true ? "ok" : "erro", d.ok === true ? null : String(d.det || "A impressora não respondeu.").slice(0, 200), Date.now(), Number(d.id) % PAPEL_CANC).first();
    return { ok: !!r };
  }
  // v2026.12.29zl: barrinha do Vender. Só anda para a frente, porque os avisos podem chegar fora de ordem
  if (caminho === "/api/robo/vender/andamento") {
    const pct = Math.round(Number(d.pct));
    if (!(pct >= 0 && pct <= 99)) throw new Erro(400, "andamento inválido");
    await db.prepare("UPDATE vendas_montadas SET envio_pct=?, envio_passo=? WHERE id=? AND vez=? AND envio IN ('montando','bmontando') AND envio_pct<?").bind(pct, String(d.passo || "").slice(0, 60), Number(d.id) % VENDER_VEZ, Math.floor(Number(d.id) / VENDER_VEZ), pct).run();
    // v2026.12.31k: alguém tocou em "Parar a baixa". O programinha 9.8 pergunta enquanto procura e mais uma vez antes de cobrar
    const x = await db.prepare("SELECT envio FROM vendas_montadas WHERE id=? AND vez=?").bind(Number(d.id) % VENDER_VEZ, Math.floor(Number(d.id) / VENDER_VEZ)).first();
    return { ok: true, parar: !x || !/montando$/.test(x.envio) };
  }
  if (caminho === "/api/robo/vender/resultado") {
    const id = Number(d.id) % VENDER_VEZ, ok = d.registrada === true;
    let det = String(d.det || "").replaceAll(String(d.id), String(id)).slice(0, 300);
    // resposta atrasada de uma vez anterior não mexe na de agora
    if (!(await db.prepare("SELECT id FROM vendas_montadas WHERE id=? AND vez=?").bind(id, Math.floor(Number(d.id) / VENDER_VEZ)).first())) return { ok: false };
    if (d.baixa === true) {
      // deu certo: sai da lista. Não deu: volta para "falta dar baixa" com o motivo
      const r = await db.prepare(ok ? "UPDATE vendas_montadas SET status='lancada', envio='baixada', envio_det=NULL, envio_ms=?, mudou_em=? WHERE id=? AND status='esperando' AND envio IN ('bmontando','registrada') RETURNING id" : "UPDATE vendas_montadas SET envio='registrada', envio_ms=?, envio_det=? WHERE id=? AND envio='bmontando' RETURNING id").bind(Date.now(), ok ? agora() : det || "A baixa não terminou. Veja no Linx.", id).first();
      // o relatório da baixa fica guardado à parte, para um lançamento novo não apagar
      const rel = { em: agora(), id, texto: String(d.relatorio || "").slice(0, 60000) };
      await db.batch([sqlMeta(db, "vender_relatorio", rel), sqlMeta(db, "vender_relatorio_baixa", rel)]);
      // não achou a venda: guarda o relatório do lançamento dela junto, para descobrir por que não entrou
      if (!ok && VENDER_SUMIU.test(det)) { const la = await lerMeta(db, "vender_relatorio_lanca"); await db.batch([sqlMeta(db, "vender_relatorio_sumiu", { em: rel.em, id, lanca: la && la.id === id ? la.texto : "", baixa: rel.texto })]); }
      await venderLote(db);
      return { ok: !!r };
    }
    if (ok && !det && ((await lerMeta(db, "vender_versao")) || 0) < VENDER_ACRESCIMO) {
      const v = await db.prepare("SELECT itens FROM vendas_montadas WHERE id=?").bind(id).first(), a = v ? venderAjustes(JSON.parse(v.itens)).acrescimo : 0;
      if (a) det = `Na baixa, some R$ ${venderReais(a)}.`;
    }
    // v2027.01.01i: "Lançar e dar baixa". Entrou no Linx certinho e o caixa é o mesmo da hora do toque: a baixa entra na fila na mesma hora.
    // Com recado do Linx, caixa trocado ou resposta atrasada não baixa sozinho: fica em "falta dar baixa" com o motivo
    const x = ok ? await db.prepare("SELECT envio, junto FROM vendas_montadas WHERE id=?").bind(id).first() : null;
    let vai = false;
    if (x && x.junto && x.envio === "montando" && !det) {
      vai = ((await lerMeta(db, "vender_caixa")) || {}).nome === x.junto;
      if (!vai) det = "O pedido entrou no Linx, mas o caixa aberto mudou. Falta dar baixa.";
    }
    if (d.precos) await venderPrecoNovo(db, d.precos).catch(() => {});
    const r = await db.prepare(`UPDATE vendas_montadas SET envio=?, envio_det=?, envio_ms=?, envio_pct=CASE WHEN ? THEN 0 ELSE envio_pct END, envio_passo=NULL WHERE id=? AND envio IN (${vai ? "'montando'" : "'montando','erro'"}) RETURNING id`).bind(vai ? "bfila" : ok ? "registrada" : "erro", det || null, Date.now(), vai ? 1 : 0, id).first();
    const relL = { em: agora(), id, texto: String(d.relatorio || "").slice(0, 60000) };
    await db.batch([sqlMeta(db, "vender_relatorio", relL), sqlMeta(db, "vender_relatorio_lanca", relL)]);
    await venderLote(db);
    return { ok: !!r };
  }
  throw new Erro(404, "não encontrado");
}
async function venderApi(db, sessao, metodo, caminho, corpo, origemSite) {
  const quem = await lerMeta(db, "vender_quem");
  const pode = venderPode(quem, sessao);
  if (metodo === "GET" && caminho === "/api/vender/posso") return { pode };
  if (caminho === "/api/vender/quem") {
    exigirAdmin(sessao);
    const l = (await db.prepare("SELECT id, nome, admin FROM funcionarios WHERE ativo=1 ORDER BY nome COLLATE NOCASE").all()).results || [];
    if (metodo === "GET") return { pessoas: l.filter((f) => !f.admin).map((f) => ({ id: f.id, nome: f.nome, pode: venderPode(quem, f) })) };
    if (metodo === "POST") {
      const ids = (await corpo()).ids;
      if (!Array.isArray(ids)) throw new Erro(400, "lista inválida");
      const v = l.filter((f) => ids.includes(f.id));
      await db.batch([sqlMeta(db, "vender_quem", v.map((f) => f.id)), sqlRegistro(db, sessao.nome, null, "quem pode vender", { nomes: v.map((f) => f.nome).join(", ") })]);
      return { ok: true };
    }
  }
  if (!pode) throw new Erro(403, "peça ao administrador para liberar a tela Vender");
  await venderTabela(db);
  // papel do pedido: quem ficou sem resposta do programinha aparece como erro, para a pessoa imprimir de novo
  const comoPapel = (v) => (!v.papel ? {} : v.papel === "indo" && Date.now() - v.papel_ms > 60000 ? { papel: "erro", papel_det: "O computador do caixa não confirmou a impressão." } : v.papel === "fila" && Date.now() - v.papel_ms > 60000 ? { papel: "erro", papel_det: "O computador do caixa não pegou o papel. Veja se o programinha está aberto." } : { papel: v.papel, papel_det: v.papel_det });
  const ler = ({ origem, papel, papel_ms, papel_det, junto, veio, mudou_loja, vez, recebeu, ...v }) => ({ ...v, ...(recebeu ? { recebeu: JSON.parse(recebeu) } : {}), ...(mudou_loja ? { mudou_loja: JSON.parse(mudou_loja) } : {}), ...comoPapel({ papel, papel_ms, papel_det }), junto: !!junto, itens: JSON.parse(v.itens), ...(v.por === "QR Code" && cascosDe(JSON.parse(v.itens)) ? { cascos: cascosDe(JSON.parse(v.itens)) } : {}), pagos: v.pagos ? JSON.parse(v.pagos) : null });
  const pcLigado = async () => Date.now() - ((await lerMeta(db, "vender_visto")) || 0) < 120000;
  if (metodo === "POST" && caminho === "/api/vender/ligar-pc") {
    exigirAdmin(sessao);
    const a = crypto.getRandomValues(new Uint8Array(12)), letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const codigo = [...a].map((x) => letras[x % 32]).join("");
    await db.batch([sqlMeta(db, "vender_pc", { resumo: await resumoCodigo(codigo), em: agora() }), sqlMeta(db, "vender_visto", 0), sqlRegistro(db, sessao.nome, null, "gerou código do programinha do Vender", {})]);
    return { codigo };
  }
  // v2026.12.31d: pedidos do QR Code que ninguém abriu ainda, para o aviso com som no computador (avisos-pedido.js pergunta a cada 10 s)
  // v2027.01.01p: com o último número visto (/novos/123), espera na linha até 8 segundos e responde assim que entra pedido. MAX(id) lê uma linha só do banco
  const mN = /^\/api\/vender\/novos(?:\/(\d+))?$/.exec(caminho);
  if (metodo === "GET" && mN) {
    const ultimo = async () => ((await db.prepare("SELECT MAX(id) AS m FROM vendas_montadas").first()) || {}).m || 0;
    let max = await ultimo();
    for (let i = 0; mN[1] && i < 8 && max === Number(mN[1]); i++) { await new Promise((ok) => setTimeout(ok, 1000)); max = await ultimo(); }
    const l = await db.prepare("SELECT id, cliente, fone, forma, recebido, itens, centavos, alterou FROM vendas_montadas WHERE status='esperando' AND envio='' AND recebeu IS NULL AND origem IS NOT NULL AND veio IS NULL ORDER BY id LIMIT 200").all();
    // v2027.01.02e: o que o cliente cancelou na última meia hora, para a loja parar de separar
    const cancelados = ((await db.prepare("SELECT id, cliente, centavos FROM vendas_montadas INDEXED BY vendas_mudou WHERE mudou_em>=? AND mudou_por=? ORDER BY mudou_em DESC LIMIT 20").bind(depoisDe(-1800000), CLI_CANCELOU).all()).results || []);
    const caiu = await cancelouAgora(db); // v2027.01.02z: todos, de todos os canais ("cancelados" fica para a tela que ainda não atualizou)
    const levar = await entregasDe(db, (l.results || []).map((x) => x.id));
    const pedidos = (l.results || []).map((x) => { const itens = JSON.parse(x.itens), e = levar[x.id]; return { id: x.id, cliente: x.cliente, fone: x.fone || "", ...(e ? { entrega: e.endereco ? e.endereco.rua + ", " + e.endereco.numero + ", " + e.endereco.bairro : "Endereço no pedido" } : {}), un: itens.reduce((s, i) => s + (ehTaxa(i) ? 0 : i[2]), 0), centavos: x.centavos, forma: x.forma, ...(x.recebido ? { deu: x.recebido } : {}), alterou: x.alterou || 0, ...avisoItens(itens) }; });
    // v2027.01.01n: "Lançar e dar baixa" no próprio aviso, com a mesma regra do Vender (podeJunto)
    if (!pedidos.length) return { pedidos, max, cancelados, caiu, junto: false };
    // sem o botão, diz o motivo para quem costuma dar baixa (01p)
    const pc = await pcLigado(), cx = await venderCaixa(db, sessao, pc), novo = ((await lerMeta(db, "vender_versao")) || 0) >= VENDER_BAIXA, junto = pc && novo && cx.eu;
    const porque = junto || !(sessao.admin || /^(juliana|tales|talison)$/.test(venderPalavras(sessao.nome)[0] || "")) ? "" : !pc ? "Para dar baixa daqui, abra o programinha do caixa." : !novo ? "Para dar baixa daqui, abra a versão nova do programinha." : !cx.nome ? "Para dar baixa daqui, deixe o Linx em Caixa Livre." : !cx.deles ? "O caixa do Linx está no nome de " + cx.nome + ", por isso não dá baixa daqui." : "Este acesso não dá baixa. Entre como Juliana ou Tallyson.";
    return { pedidos, max, cancelados, caiu, junto, porque };
  }
  // v2026.12.31e: este computador recebe a notificação do sistema quando chega pedido, mesmo com o site fechado
  if (caminho === "/api/vender/avisos") {
    if (metodo === "GET") return { chave: (await pixChavesPush(db)).pub };
    if (metodo === "POST") {
      const c = await corpo();
      // teste do aviso (31j): manda só para este computador e devolve o que o serviço de notificação respondeu
      if (c.teste) {
        const eu = await db.prepare("SELECT * FROM pedido_push WHERE endpoint=?").bind(String(c.endpoint || "")).first();
        if (!eu) throw new Erro(404, "este computador ainda não está ligado ao aviso");
        const r = await pixPushUm(await pixChavesPush(db), origemSite, eu, { teste: Number(c.teste) || 1 }, 60);
        return { status: r.status };
      }
      const s = c.inscricao || {}, k = s.keys || {};
      if (!pixPushEndereco(s.endpoint)) throw new Erro(400, "este navegador não é aceito para notificações");
      if (!/^[\w-]{80,100}$/.test(k.p256dh || "") || !/^[\w-]{16,40}$/.test(k.auth || "")) throw new Erro(400, "o navegador mandou uma inscrição inválida");
      await db.prepare("INSERT OR REPLACE INTO pedido_push (endpoint, func_id, nome, p256dh, auth, criado_em, pago) VALUES (?,?,?,?,?,?,?)").bind(s.endpoint, sessao.id || 0, sessao.nome, k.p256dh, k.auth, agora(), c.pago === true ? 1 : 0).run();
      return { ok: true };
    }
  }
  // v2026.12.31b: liga e desliga os pedidos do cliente pelo QR Code
  if (metodo === "POST" && caminho === "/api/vender/qr") {
    const ligado = (await corpo()).ligado === true;
    await db.batch([sqlMeta(db, "pedido_qr_off", !ligado), sqlRegistro(db, sessao.nome, null, ligado ? "abriu a loja no aplicativo do cliente" : "fechou a loja no aplicativo do cliente", {})]);
    return { ok: true, qr: ligado };
  }
  if (metodo === "POST" && caminho === "/api/vender/entrega") { exigirAdmin(sessao); return entregaLigar(db, sessao, (await corpo()).ligada === true); }
  if (caminho === "/api/vender/promocao" && (metodo === "GET" || metodo === "POST")) { exigirAdmin(sessao); return promocao(db, sessao, metodo, corpo, origemSite); }
  const mQ = /^\/api\/vender\/(\d+)\/qr$/.exec(caminho);
  if (metodo === "GET" && mQ) {
    const e = (await entregasDe(db, [mQ[1]]))[mQ[1]];
    if (!e) throw new Erro(404, "esse pedido não é de entrega");
    return { qr: entregaQr(origemSite, e.codigo) };
  }
  // v2027.01.01zc: cliente esqueceu a senha do app; a loja confere que é ele e passa um código que vale 1 hora
  if (metodo === "POST" && caminho === "/api/vender/cliente-senha") {
    const fone = cliFone((await corpo()).fone), n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000, codigo = String(n).padStart(6, "0");
    const c = await db.prepare("UPDATE pedido_clientes SET codigo=?, codigo_ate=?, erros=0, trava=0 WHERE fone=? RETURNING nome").bind(await resumoCodigo(fone + "|" + codigo), Date.now() + 3600000, fone).first();
    if (!c) throw new Erro(404, "esse celular não tem cadastro no aplicativo");
    await db.batch([sqlRegistro(db, sessao.nome, null, "gerou código de senha para um cliente", { final: fone.slice(-4) })]);
    return { codigo, nome: c.nome };
  }
  if (metodo === "GET" && caminho === "/api/vender/relatorio") { exigirAdmin(sessao); return { relatorio: await lerMeta(db, "vender_relatorio"), baixa: await lerMeta(db, "vender_relatorio_baixa"), sumiu: await lerMeta(db, "vender_relatorio_sumiu") }; }
  // v2026.12.31y: pedidos finalizados (já baixados), 7 dias por vez, do dia pedido para trás. antes = último dia mais velho que ainda tem pedido
  const mF = /^\/api\/vender\/finalizados\/(\d{4}-\d{2}-\d{2})$/.exec(caminho);
  if (metodo === "GET" && mF) {
    const ate = Date.parse(mF[1] + "T00:00:00Z");
    if (!(ate > 0)) throw new Erro(400, "data inválida");
    const dia = (n) => new Date(ate + n * 86400000).toISOString().slice(0, 10), de = dia(-6);
    const [l, a] = await db.batch([
      db.prepare("SELECT id, criado_em, por, tipo, pedido, cliente, fone, forma, pagos, itens, centavos, recebido, mudou_em, mudou_por FROM vendas_montadas INDEXED BY vendas_mudou WHERE mudou_em>=? AND mudou_em<? AND status='lancada' ORDER BY mudou_em DESC").bind(de, dia(1)),
      db.prepare("SELECT mudou_em FROM vendas_montadas INDEXED BY vendas_mudou WHERE mudou_em<? AND status='lancada' ORDER BY mudou_em DESC LIMIT 1").bind(de),
    ]);
    const velho = (a.results || [])[0];
    return { hoje: agora().slice(0, 10), entregas: await entregasDe(db, (l.results || []).map((x) => x.id)), vendas: (l.results || []).map(ler), antes: velho ? velho.mudou_em.slice(0, 10) : null };
  }
  const mV = /^\/api\/vender\/(\d+)$/.exec(caminho);
  if (metodo === "GET" && mV) {
    await venderVencer(db);
    const v = await db.prepare("SELECT id, criado_em, por, tipo, pedido, cliente, fone, forma, pagos, itens, centavos, recebido, envio, envio_det, envio_pct, envio_passo, status, junto, papel, papel_ms, papel_det, recebeu FROM vendas_montadas WHERE id=?").bind(Number(mV[1])).first();
    if (!v) throw new Erro(404, "venda não encontrada");
    return { venda: ler(v) };
  }
  // v2027.01.01k: botão "Imprimir pedido" na tela do pedido, a qualquer hora
  const mI = /^\/api\/vender\/(\d+)\/imprimir$/.exec(caminho);
  if (metodo === "POST" && mI) {
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    if (((await lerMeta(db, "vender_versao")) || 0) < VENDER_PAPEL) throw new Erro(409, "para imprimir, abra a versão " + VENDER_PAPEL + " do programinha no computador do caixa");
    const r = await db.prepare("UPDATE vendas_montadas SET papel='fila', papel_ms=?, papel_det=NULL WHERE id=? AND status<>'cancelada' AND (papel IS NULL OR papel NOT IN ('fila','indo') OR papel_ms<?) RETURNING id").bind(Date.now(), Number(mI[1]), Date.now() - 60000).first();
    if (!r && !(await db.prepare("SELECT id FROM vendas_montadas WHERE id=? AND status<>'cancelada'").bind(Number(mI[1])).first())) throw new Erro(404, "venda não encontrada");
    return { ok: true };
  }
  // em qual impressora sai o papel; "nao" = o pedido do QR não imprime sozinho (o botão continua)
  if (metodo === "POST" && caminho === "/api/vender/impressora") {
    exigirAdmin(sessao);
    const b = await corpo(), q = String(b.impressora || ""), ent = b.entrega === true, i = await lerMeta(db, "vender_impressoras");
    if ((ent || q !== "nao") && !((i && i.l) || []).includes(q)) throw new Erro(400, "essa impressora não está no computador do caixa");
    await db.batch([sqlMeta(db, ent ? "vender_impressora_ent" : "vender_impressora", q), sqlRegistro(db, sessao.nome, null, ent ? "mudou a impressora do pedido de delivery" : "mudou a impressora do pedido do QR Code", { impressora: q === "nao" ? "não imprimir sozinho" : q })]);
    return { ok: true };
  }
  if (metodo === "POST" && caminho === "/api/vender/todos/parar") { await venderExigeBaixa(db, sessao); return { ok: true, lote: await venderLote(db, true) }; }
  // só entra o que nunca foi para o Linx: o que deu erro pode já estar lá, e uma pessoa precisa olhar antes
  if (metodo === "POST" && caminho === "/api/vender/todos") {
    const ids = [...new Set(((await corpo()).ids || []).map(Number))];
    if (!ids.length || ids.length > 50 || !ids.every((x) => Number.isInteger(x) && x > 0)) throw new Erro(400, "escolha os pedidos");
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    if (((await lerMeta(db, "vender_versao")) || 0) < VENDER_TODOS) throw new Erro(409, "para lançar todos, abra a versão " + VENDER_TODOS + " do programinha no computador do caixa");
    const linx = await venderExigeBaixa(db, sessao), antes = await venderLote(db), id = Date.now();
    if (antes && !antes.fim) throw new Erro(409, "já tem pedidos sendo lançados, espere terminar");
    await db.batch([...ids.map((x, i) => db.prepare("UPDATE vendas_montadas SET envio='fila', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL, junto=?, lote=?, mudou_por=? WHERE id=? AND status='esperando' AND envio='' AND tipo='balcao'").bind(id + i, linx, id, sessao.nome, x)), sqlMeta(db, "vender_lote", { id, por: sessao.nome }), sqlRegistro(db, sessao.nome, null, "lançar e dar baixa em todos", { vendas: ids.join(", ") })]);
    const lote = await venderLote(db);
    if (!lote || !lote.total) throw new Erro(409, "esses pedidos já foram enviados ou saíram da lista");
    return { ok: true, lote };
  }
  // junto = "Lançar e dar baixa" (v2027.01.01i, pedido do Tálisson): guarda o nome do caixa da hora do toque. Mesma regra de quem dá baixa; só balcão
  const mE = /^\/api\/vender\/(\d+)\/enviar(-e-baixar)?$/.exec(caminho);
  if (metodo === "POST" && mE) {
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    const antes = await db.prepare("SELECT itens FROM vendas_montadas WHERE id=?").bind(Number(mE[1])).first();
    if (antes && venderAjustes(JSON.parse(antes.itens)).desconto && ((await lerMeta(db, "vender_versao")) || 0) < 7) throw new Erro(409, "para lançar com desconto, abra a versão 7.0 do programinha no computador do caixa");
    const junto = mE[2] ? await venderExigeBaixa(db, sessao) : null;
    const v = await db.prepare(`UPDATE vendas_montadas SET envio='fila', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL, junto=?, lote=NULL, mudou_por=COALESCE(?, mudou_por) WHERE id=? AND status='esperando' AND envio IN ('','erro')${junto ? " AND tipo='balcao'" : ""} RETURNING *`).bind(Date.now(), junto, junto ? sessao.nome : null, Number(mE[1])).first();
    if (!v && (await db.prepare("SELECT id FROM vendas_montadas WHERE alterou=?").bind(Number(mE[1])).first())) throw new Erro(409, "o cliente acabou de alterar esse pedido, volte e abra o novo");
    if (!v) throw new Erro(409, "esse pedido já foi enviado ou saiu da lista");
    return { ok: true, venda: ler(v) };
  }
  // v2027.01.01zr: lança de novo a venda que a baixa não achou no Linx. Só nesse caso, e a tela pede antes para a pessoa olhar no Linx, para não vender duas vezes
  const mL = /^\/api\/vender\/(\d+)\/lancar-de-novo$/.exec(caminho);
  if (metodo === "POST" && mL) {
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    const x = await db.prepare("SELECT id, tipo, status, envio, envio_det FROM vendas_montadas WHERE id=?").bind(Number(mL[1])).first();
    if (!x || x.status !== "esperando" || x.envio !== "registrada" || !VENDER_SUMIU.test(x.envio_det || "")) throw new Erro(409, "essa venda mudou, volte e confira");
    const junto = (await corpo()).junto === true && x.tipo === "balcao" ? await venderExigeBaixa(db, sessao) : null;
    const v = await db.prepare("UPDATE vendas_montadas SET envio='fila', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL, junto=?, lote=NULL, vez=vez+1, mudou_por=? WHERE id=? AND status='esperando' AND envio='registrada' AND envio_det=? RETURNING *").bind(Date.now(), junto, sessao.nome, x.id, x.envio_det).first();
    if (!v) throw new Erro(409, "essa venda mudou, volte e confira");
    await sqlRegistro(db, sessao.nome, null, "lançou de novo no Linx", { venda: x.id }).run();
    return { ok: true, venda: ler(v) };
  }
  // v2026.12.30v: o cliente trocou a forma de pagamento com o pedido já no Linx. Muda só no site; a observação do Linx fica como estava, então o aviso vai junto para quem der baixa à mão
  const mP = /^\/api\/vender\/(\d+)\/pagamento$/.exec(caminho);
  if (metodo === "POST" && mP) {
    const d = await corpo(), x = await db.prepare("SELECT * FROM vendas_montadas WHERE id=?").bind(Number(mP[1])).first();
    if (!x || x.tipo !== "balcao") throw new Erro(404, "venda não encontrada");
    if (x.recebeu) throw new Erro(409, "essa venda já tem pagamento recebido, tire o pagamento e receba de novo");
    const { pagos, forma } = venderPagamento(d, x.tipo), recebido = venderRecebido(d, pagos, forma, x.centavos), some = /[^.]*some R\$ [\d.,]*\d\.?/.exec(x.envio_det || "");
    const det = VENDER_SUMIU.test(x.envio_det || "") ? x.envio_det : (some ? some[0].trim() + " " : "") + `Na baixa, use ${forma}: o cliente trocou o pagamento.`;
    const v = await db.prepare("UPDATE vendas_montadas SET forma=?, pagos=?, recebido=?, envio_det=?, junto=NULL, mudou_em=?, mudou_por=? WHERE id=? AND status='esperando' AND envio='registrada' RETURNING *").bind(forma, pagos ? JSON.stringify(pagos) : null, recebido, det, agora(), sessao.nome, x.id).first();
    if (!v) throw new Erro(409, "a baixa dessa venda já começou ou ela saiu da lista");
    return { ok: true, venda: ler(v) };
  }
  // v2027.01.01zu: recebe uma parte (ou tudo) e tira a que foi marcada errado. n = quantas partes a tela mostrava: dois toques ou duas telas não recebem duas vezes
  const mR = /^\/api\/vender\/(\d+)\/receber$/.exec(caminho);
  if (metodo === "POST" && mR) {
    const d = await corpo(), x = await db.prepare("SELECT * FROM vendas_montadas WHERE id=?").bind(Number(mR[1])).first();
    if (!x || x.tipo !== "balcao" || x.status !== "esperando") throw new Erro(404, "essa venda saiu da lista, volte e confira");
    if (!["", "erro", "registrada"].includes(x.envio)) throw new Erro(409, "o Linx está lançando essa venda, espere terminar");
    const l = x.recebeu ? JSON.parse(x.recebeu) : [], falta = x.centavos - l.reduce((a, p) => a + p[1], 0), quem = [sessao.nome, agora()];
    if (Number(d.n) !== l.length) throw new Erro(409, "o pagamento dessa venda mudou, volte e confira");
    if (d.tira !== undefined) {
      if (!Number.isInteger(d.tira) || !l[d.tira]) throw new Erro(400, "pagamento não encontrado");
      l.splice(d.tira, 1);
    } else if (falta <= 0) throw new Erro(409, "essa venda já está paga");
    else if (d.tudo === true) {
      if (l.length) throw new Erro(409, "essa venda já tem uma parte paga, abra o pedido");
      for (const p of x.pagos ? JSON.parse(x.pagos) : [[x.forma, x.centavos]]) l.push([p[0], p[1], p[0] === "Dinheiro" ? x.recebido || 0 : 0, ...quem]);
    } else {
      const forma = String(d.forma || ""), valor = Number(d.valor), deu = forma === "Dinheiro" ? Number(d.deu || 0) : 0;
      if (!VENDER_FORMAS.balcao.includes(forma)) throw new Erro(400, "escolha a forma de pagamento");
      if (!Number.isInteger(valor) || valor < 1 || valor > falta) throw new Erro(400, "o valor tem que ser até " + venderReais(falta));
      if (!Number.isInteger(deu) || deu < 0 || deu > 10000000 || (deu && deu < valor)) throw new Erro(400, "confira quanto o cliente deu");
      // o programinha dá baixa com até duas formas diferentes
      if (new Set([...l.map((p) => p[0]), forma]).size > 2) throw new Erro(400, "o Linx aceita até duas formas diferentes na mesma venda");
      if (l.length > 11) throw new Erro(400, "são partes demais nessa venda");
      l.push([forma, valor, deu, ...quem]);
    }
    const f = recebeuFecha(x, l), trocou = x.envio === "registrada" && (f.forma !== x.forma || (f.pagos || "") !== (x.pagos || "")) && !VENDER_SUMIU.test(x.envio_det || "");
    const some = /[^.]*some R\$ [\d.,]*\d\.?/.exec(x.envio_det || ""), det = trocou ? (some ? some[0].trim() + " " : "") + `Na baixa, use ${f.forma}: o cliente trocou o pagamento.` : x.envio_det;
    const v = await db.prepare("UPDATE vendas_montadas SET recebeu=?, forma=?, pagos=?, recebido=?, envio_det=? WHERE id=? AND status='esperando' AND envio=? AND centavos=? AND COALESCE(recebeu,'')=? RETURNING *").bind(l.length ? JSON.stringify(l) : null, f.forma, f.pagos, f.recebido, det, x.id, x.envio, x.centavos, x.recebeu || "").first();
    if (!v) throw new Erro(409, "essa venda mudou, volte e confira");
    await sqlRegistro(db, sessao.nome, null, d.tira !== undefined ? "tirou pagamento da venda" : "recebeu pagamento da venda", { venda: x.id, recebeu: l }).run();
    return { ok: true, venda: ler(v) };
  }
  const mB = /^\/api\/vender\/(\d+)\/baixar$/.exec(caminho);
  if (metodo === "POST" && mB) {
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    await venderExigeBaixa(db, sessao);
    const v = await db.prepare("UPDATE vendas_montadas SET envio='bfila', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL, mudou_por=? WHERE id=? AND status='esperando' AND envio='registrada' RETURNING *").bind(Date.now(), sessao.nome, Number(mB[1])).first();
    if (!v) throw new Erro(409, "a baixa dessa venda já começou ou ela saiu da lista");
    return { ok: true, venda: ler(v) };
  }
  // v2026.12.31a: /lista é a mesma resposta sem os produtos, para a tela do caixa se atualizar sozinha gastando pouco
  if (metodo === "GET" && (caminho === "/api/vender" || caminho === "/api/vender/lista")) {
    const so = caminho !== "/api/vender";
    const lote = await venderVencer(db);
    const caixa = pcLigado().then(async (pc) => ({ pc, cx: await venderCaixa(db, sessao, pc) }));
    const outros = so ? [] : Promise.all([lerMeta(db, "estoque_linx"), lerMeta(db, "pedido_qr_off"), lerMeta(db, "vender_pc"), lerMeta(db, "vender_versao"), lojaFora(db), lerMeta(db, "vender_impressoras"), lerMeta(db, "vender_impressora"), lerMeta(db, "vender_impressora_ent"), precosSite(db)]);
    const lista = db.prepare("SELECT id, criado_em, por, tipo, pedido, cliente, fone, forma, pagos, itens, centavos, recebido, envio, envio_det, papel, papel_ms, papel_det, alterou, lote, recebeu FROM vendas_montadas WHERE status='esperando' ORDER BY id DESC LIMIT 250").all();
    const [l, { pc, cx }, [e, qrOff, temPc, versaoPc, fora, imps, impQuer, impEnt, site]] = await Promise.all([lista, caixa, outros]);
    const entregas = await entregasDe(db, (l.results || []).map((x) => x.id));
    if (so) return { pc, lote, entregas, t: Date.now(), versaoPc: (await lerMeta(db, "vender_versao")) || 0, caixa: { nome: cx.nome, eu: cx.eu, deles: !!cx.deles }, esperando: (l.results || []).map(ler) };
    const cfgE = await entregaCfg(db), semLinx = cfgE.produto === TAXA_FORA;
    return { pc, lote, entregas, t: Date.now(), entrega: !!entregaPublica(cfgE), caixa: { nome: cx.nome, eu: cx.eu, deles: !!cx.deles }, qr: !qrOff, temPc: !!temPc, versaoPc: versaoPc || 0, papel: imps && imps.l.length ? { l: imps.l, usa: impQuer === "nao" ? "nao" : papelImpressora(imps, impQuer), ent: papelImpressoraEnt(imps, impEnt, impQuer) } : null, quando: (e && e.quando) || null, fora: Object.keys(fora), produtos: [...((e && e.itens) || []).filter((x) => !GELO_FORA.test(semAcentoMin(x[1]))), ...(semLinx ? [TAXA_FORA_ITEM] : [])].map((x) => [x[0], x[1], x[2], x[3] || null, ...(x[3] > 0 && site[lojaCod(x[0])] ? [site[lojaCod(x[0])]] : [])]), esperando: (l.results || []).map(ler) };
  }
  if (metodo === "POST" && caminho === "/api/vender") {
    const d = await corpo();
    const chave = String(d.chave || "");
    if (!/^[\w-]{16,60}$/.test(chave)) throw new Erro(400, "venda inválida, abra a tela de novo");
    const ja = await db.prepare("SELECT * FROM vendas_montadas WHERE chave=?").bind(chave).first();
    if (ja) return { ok: true, venda: ler(ja) };
    const formas = Object.hasOwn(VENDER_FORMAS, d.tipo) ? VENDER_FORMAS[d.tipo] : null;
    if (!formas) throw new Erro(400, "escolha balcão ou iFood");
    const { pagos, forma } = venderPagamento(d, d.tipo);
    const pedido = d.tipo === "ifood" ? String(d.pedido || "").replace(/\D/g, "").slice(0, 20) : "";
    const cliente = d.tipo === "balcao" ? String(d.cliente || "").replace(/[\x00-\x1f<>]/g, "").trim().slice(0, 40) : ""; // v2026.12.31a: o caixa acha o pedido pelo nome
    if (d.tipo === "ifood" && !pedido) throw new Erro(400, "digite o número do pedido do iFood");
    const pede = Array.isArray(d.itens) ? d.itens : [];
    if (!pede.length || pede.length > 100) throw new Erro(400, "coloque pelo menos um produto");
    const lista = new Map([TAXA_FORA_ITEM, ...(((await lerMeta(db, "estoque_linx")) || {}).itens || [])].map((x) => [x[0], x]));
    const itens = [], vistos = new Set(), site = d.tipo === "balcao" ? await precosSite(db) : {};
    let centavos = 0;
    for (const i of pede) {
      const cod = String((i && i[0]) || ""), q = Number(i && i[1]), aj = Number((i && i[2]) || 0), x = lista.get(cod);
      if (!x || vistos.has(cod)) throw new Erro(400, "um produto não está mais na lista do Linx, abra a tela de novo");
      if (!Number.isInteger(q) || q < 1 || q > 999) throw new Erro(400, `quantidade inválida: ${x[1]}`);
      if (!(x[3] > 0)) throw new Erro(400, `sem preço no Linx: ${x[1]}`);
      const dif = site[lojaCod(cod)] ? site[lojaCod(cod)] - Math.round(x[3] * 100) : 0; // os 70 centavos contam a partir do preço do Linx ou do preço do site
      if (!Number.isInteger(aj) || aj < Math.min(0, dif) - VENDER_AJUSTE || aj > Math.max(0, dif) + VENDER_AJUSTE || Math.round(x[3] * 100) + aj < 1) throw new Erro(400, `o preço só pode mudar até 70 centavos: ${x[1]}`);
      vistos.add(cod);
      centavos += (Math.round(x[3] * 100) + aj) * q;
      itens.push([cod, x[1], q, x[3], aj]);
    }
    if (centavos !== Number(d.centavos)) throw new Erro(409, "o preço mudou no Linx, confira o total de novo");
    // v2026.12.29zj: quanto o cliente deu em dinheiro (0 = não informado)
    const recebido = venderRecebido(d, pagos, forma, centavos);
    // v2027.01.02c (Tálisson, 01/01): o pedido que a equipe guarda também imprime sozinho, e o alterado sai de novo. Mesma chave do pedido do cliente em Ajustes
    const papel = (await lerMeta(db, "vender_impressora")) !== "nao" ? "fila" : null, papelMs = papel ? Date.now() : 0;
    // v2026.12.30y: continua no nome de quem fez a venda; quem alterou fica em mudou_por da antiga
    // v2026.12.30t: alterar uma venda que ainda não entrou no Linx = grava a nova e cancela a antiga, juntas. Número novo, para o programinha não confundir com a antiga
    if (d.troca) {
      const velha = Number(d.troca), pode = "id=? AND status='esperando' AND envio IN ('','erro') AND NOT " + NA_RUA, eraEntrega = await db.prepare("SELECT id FROM pedido_entrega WHERE id=?").bind(velha).first(), era = await db.prepare("SELECT por, quem, itens, mudou_loja FROM vendas_montadas WHERE id=?").bind(velha).first(), doCliente = !!era && era.por === "QR Code";
      if (eraEntrega && !itens.some(ehTaxa)) throw new Erro(400, "é um pedido de entrega, deixe a taxa de entrega na venda");
      const [n] = await db.batch([
        db.prepare("INSERT INTO vendas_montadas (chave, criado_em, por, tipo, pedido, forma, itens, centavos, recebido, pagos, cliente, mudou_loja, papel, papel_ms, veio, quem, fone, recebeu) SELECT ?,?,por,?,?,?,?,?,?,?,?,?,?,?,id,quem,fone,recebeu FROM vendas_montadas WHERE " + pode + " RETURNING *").bind(chave, agora(), d.tipo, pedido || null, forma, JSON.stringify(itens), centavos, recebido, pagos ? JSON.stringify(pagos) : null, cliente || null, doCliente ? lojaMudou(era, itens) : null, papel, papelMs, velha),
        db.prepare("UPDATE vendas_montadas SET status='cancelada', mudou_em=?, mudou_por=? WHERE " + pode).bind(agora(), sessao.nome + " (alterou)", velha),
        // o endereço e o código de entrega passam para o número novo: o papel que já saiu continua valendo para o motoqueiro
        db.prepare("UPDATE pedido_entrega SET id=(SELECT id FROM vendas_montadas WHERE chave=?), troco=CASE WHEN ?='Dinheiro' THEN ? ELSE 0 END WHERE id=? AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)").bind(chave, forma, recebido, velha, chave),
        db.prepare("DELETE FROM entrega_rota WHERE id=? AND estado='voltou' AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)").bind(velha, chave),
      ]);
      const v = (n.results || [])[0];
      if (!v) throw new Erro(409, "essa venda já foi para o Linx, está com o motoqueiro ou saiu da lista, volte e confira");
      return { ok: true, venda: ler(v), ...(doCliente && v.mudou_loja ? { _mudou: v.id } : {}) };
    }
    const v = await db
      .prepare("INSERT INTO vendas_montadas (chave, criado_em, por, tipo, pedido, forma, itens, centavos, recebido, pagos, cliente, papel, papel_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(chave) DO UPDATE SET chave=excluded.chave RETURNING *")
      .bind(chave, agora(), sessao.nome, d.tipo, pedido || null, forma, JSON.stringify(itens), centavos, recebido, pagos ? JSON.stringify(pagos) : null, cliente || null, papel, papelMs)
      .first();
    return { ok: true, venda: ler(v) };
  }
  // v2027.01.01zj: faltou produto na loja (Tálisson, 01/01). tem = { código: quanto tem }. Grava o pedido sem o que faltou no lugar do antigo, avisa o cliente e imprime o papel certo
  const mFalta = /^\/api\/vender\/(\d+)\/faltou$/.exec(caminho);
  if (metodo === "POST" && mFalta) {
    const id = Number(mFalta[1]), d = await corpo(), chave = String(d.chave || ""), tem = d.tem && typeof d.tem === "object" ? d.tem : {};
    if (!/^[0-9a-f]{32}$/.test(chave)) throw new Erro(400, "abra a tela de novo");
    const ja = await db.prepare("SELECT * FROM vendas_montadas WHERE chave=? AND veio=?").bind(chave, id).first();
    if (ja) return { ok: true, venda: ler(ja), avisa: await cliTemAviso(db, ja.quem) };
    const v = await db.prepare("SELECT * FROM vendas_montadas WHERE id=?").bind(id).first();
    if (!v || v.por !== "QR Code") throw new Erro(404, "não encontrei esse pedido do cliente");
    if (v.pagos) throw new Erro(409, "esse pedido tem duas formas de pagamento, use Alterar a venda");
    const itens = [];
    let mudou = false;
    for (const x of JSON.parse(v.itens)) {
      const q = !ehTaxa(x) && Object.hasOwn(tem, x[0]) ? Number(tem[x[0]]) : x[2];
      if (!Number.isInteger(q) || q < 0 || q > x[2]) throw new Erro(400, `confira a quantidade: ${x[1]}`);
      if (q !== x[2]) mudou = true;
      if (q) itens.push([x[0], x[1], q, ...x.slice(3)]);
    }
    if (!mudou) throw new Erro(400, "marque o que faltou");
    if (!itens.some((x) => !ehTaxa(x))) throw new Erro(409, "não sobrou produto no pedido, use Cancelar pedido");
    const centavos = itens.reduce((a, x) => a + (Math.round(x[3] * 100) + (x[4] || 0)) * x[2], 0), pode = "id=? AND itens=? AND status='esperando' AND envio IN ('','erro') AND NOT " + NA_RUA, papel = (await lerMeta(db, "vender_impressora")) !== "nao";
    const [n] = await db.batch([
      db.prepare("INSERT INTO vendas_montadas (chave, criado_em, por, tipo, pedido, forma, itens, centavos, recebido, cliente, quem, fone, origem, envio_ms, veio, mudou_loja, papel, papel_ms, recebeu) SELECT ?,criado_em,por,tipo,pedido,forma,?,?,recebido,cliente,quem,fone,origem,envio_ms,id,?,?,?,recebeu FROM vendas_montadas WHERE " + pode + " RETURNING *").bind(chave, JSON.stringify(itens), centavos, lojaMudou(v, itens), papel ? "fila" : null, papel ? Date.now() : 0, id, v.itens),
      db.prepare("UPDATE vendas_montadas SET status='cancelada', mudou_em=?, mudou_por=? WHERE " + pode + " AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)").bind(agora(), sessao.nome + " (alterou)", id, v.itens, chave),
      db.prepare("UPDATE pedido_entrega SET id=(SELECT id FROM vendas_montadas WHERE chave=?) WHERE id=? AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)").bind(chave, id, chave),
      db.prepare("DELETE FROM entrega_rota WHERE id=? AND estado='voltou' AND EXISTS (SELECT 1 FROM vendas_montadas WHERE chave=?)").bind(id, chave),
    ]);
    const nova = (n.results || [])[0];
    if (!nova) throw new Erro(409, "esse pedido já foi para o Linx, está com o motoqueiro ou saiu da lista, volte e confira");
    return { ok: true, venda: ler(nova), avisa: await cliTemAviso(db, nova.quem), _mudou: nova.id };
  }
  // v2026.12.31k: parar a baixa que ficou procurando (Tálisson, 30/12: já tinha dado baixa no Linx). Só antes de começar a cobrar (45%). ja = tira da lista como baixada
  const mS = /^\/api\/vender\/(\d+)\/parar-baixa$/.exec(caminho);
  if (metodo === "POST" && mS) {
    const id = Number(mS[1]), ja = (await corpo()).ja === true, x = await db.prepare("SELECT mudou_por FROM vendas_montadas WHERE id=?").bind(id).first();
    if (!sessao.admin && !(x && x.mudou_por === sessao.nome) && !(await venderCaixa(db, sessao, true)).eu) throw new Erro(403, "só Juliana e Tallyson param a baixa");
    const v = await db.prepare("UPDATE vendas_montadas SET envio='registrada', envio_ms=?, envio_pct=0, envio_passo=NULL, envio_det=?, status=?, mudou_em=?, mudou_por=? WHERE id=? AND status='esperando' AND (envio='bfila' OR (envio='bmontando' AND envio_pct<45)) RETURNING *").bind(Date.now(), ja ? null : "A baixa foi parada.", ja ? "lancada" : "esperando", agora(), sessao.nome, id).first();
    if (!v) throw new Erro(409, "não dá mais para parar: a baixa já começou no Linx ou já terminou");
    return { ok: true, venda: ler(v) };
  }
  // v2027.01.01zv (Tálisson, 01/01): apagar pedido de teste do nosso app, mesmo com o motoqueiro ou já entregue. Sai do motoqueiro (e da conta dele), do cliente e das vendas. Só o administrador; no Linx não mexe
  const mT = /^\/api\/vender\/(\d+)\/teste$/.exec(caminho);
  if (metodo === "POST" && mT) {
    exigirAdmin(sessao);
    const id = Number(mT[1]), r = await db.prepare("UPDATE vendas_montadas SET status='cancelada', mudou_em=?, mudou_por=? WHERE id=? AND por='QR Code' AND status IN ('esperando','lancada') AND envio NOT IN ('fila','montando','bfila','bmontando') RETURNING id").bind(agora(), sessao.nome + " (teste)", id).first();
    if (!r) throw new Erro(409, "esse pedido está indo para o Linx ou já saiu da lista, atualize a tela");
    const e = (await entregasDe(db, [id]))[id];
    if (e) await db.prepare("DELETE FROM entrega_rota WHERE id=?").bind(id).run();
    await sqlRegistro(db, sessao.nome, null, "apagou pedido de teste", { id, estado: (e && e.estado) || null, motoqueiro: (e && e.motoboy) || null }).run();
    return { ok: true };
  }
  const m = /^\/api\/vender\/(\d+)\/(lancada|cancelada)$/.exec(caminho);
  if (metodo === "POST" && m) {
    // "Já dei baixa" segue a mesma regra. Administrador pode, para corrigir a lista; sem saber de quem é o caixa, vale como antes
    if (m[2] === "lancada" && !sessao.admin) {
      const x = await db.prepare("SELECT envio FROM vendas_montadas WHERE id=?").bind(Number(m[1])).first(), cx = x && x.envio === "registrada" ? await venderCaixa(db, sessao, await pcLigado()) : null;
      if (cx && cx.nome && !cx.eu) throw new Erro(403, "só Juliana e Tallyson dão baixa");
    }
    const r = await db.prepare("UPDATE vendas_montadas SET status=?, mudou_em=?, mudou_por=? WHERE id=? AND status='esperando' AND envio NOT IN ('fila','montando','bfila','bmontando')" + (m[2] === "cancelada" ? " AND NOT " + NA_RUA : "") + " RETURNING *").bind(m[2], agora(), sessao.nome, Number(m[1])).first();
    if (r && m[2] === "cancelada") {
      const itens = JSON.parse(r.itens);
      return { ok: true, _mudou: r.id, _aviso: { id: r.id, cliente: r.cliente || "", un: itens.reduce((a, x) => a + (ehTaxa(x) ? 0 : x[2]), 0), centavos: r.centavos, forma: r.forma, itens, cancelou: 1, canal: cancCanal(r.por), quem: cancQuem(sessao.nome), ...(r.papel ? { papel: 1 } : {}) } };
    }
    if (!r) throw new Erro(409, m[2] === "cancelada" ? "essa venda está indo para o Linx, está com o motoqueiro ou já saiu da lista" : "essa venda está indo para o Linx ou já saiu da lista");
    return { ok: true };
  }
  throw new Erro(404, "não encontrado");
}

// ------------------------------------------------------------ Contas a pagar (Pix v2026.12.24a, contas v2026.12.28t)
// tipo 'pix' = pagamento na hora; tipo 'conta' = boleto com vencimento (o código de barras fica na coluna chave, só números).
// A equipe cadastra (empresa, chave, valor, nota e produtos); o administrador paga, marca como pago e anexa o comprovante.
// Qualquer pessoa logada vê tudo. Enquanto está pendente, quem cadastrou pode corrigir ou cancelar; o resto é só do administrador.
// Aviso ao cadastrar: WhatsApp (Green API do vigia, número escolhido na tela) e notificação do aparelho (Web Push).
// O valor fica em centavos. Fotos e PDFs ficam em pix_arquivos (o D1 aceita até 2 MB por linha).
const PIX_MAX_ARQ = 1900000;
const PIX_TIPOS_ARQ = ["nota", "boleto", "comprovante"];
function sqlPixTabelas(db) {
  return [
    db.prepare(
      "CREATE TABLE IF NOT EXISTS pix_pagar (id INTEGER PRIMARY KEY AUTOINCREMENT, criado_em TEXT, por TEXT, empresa TEXT NOT NULL, chave TEXT NOT NULL, centavos INTEGER NOT NULL, nota TEXT, produtos TEXT, status TEXT DEFAULT 'pendente', rev INTEGER DEFAULT 1, alterado_em TEXT, alterado_por TEXT, pago_em TEXT, pago_por TEXT)",
    ),
    db.prepare("CREATE INDEX IF NOT EXISTS pix_status ON pix_pagar(status, criado_em)"),
    db.prepare("CREATE TABLE IF NOT EXISTS pix_arquivos (id TEXT PRIMARY KEY, pix_id INTEGER NOT NULL, tipo TEXT NOT NULL, nome TEXT, mime TEXT, por TEXT, criado_em TEXT, dados TEXT NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS pix_arq ON pix_arquivos(pix_id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS pix_pago ON pix_pagar(status, pago_em)"), // v2026.12.31zl: pagos agora há pouco
    db.prepare("CREATE TABLE IF NOT EXISTS pix_push (endpoint TEXT PRIMARY KEY, func_id INTEGER, nome TEXT, p256dh TEXT, auth TEXT, criado_em TEXT, nao TEXT NOT NULL DEFAULT '')"),
  ];
}
// "1.250,00", "1250,5", "1250.50" e "1.250" (ponto de milhar) → centavos
function pixCentavos(v) {
  const s = String(v ?? "").replace(/[R$\s]/g, "");
  let n = NaN;
  if (/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(s)) n = Number(s.replace(/\./g, "").replace(",", "."));
  else if (/^\d+\.\d{1,2}$/.test(s)) n = Number(s);
  const c = Math.round(n * 100);
  if (!(c > 0) || c > 100000000) throw new Erro(400, "confira o valor (exemplo: 1.250,00)");
  return c;
}
function contaCampos(d, temFoto) {
  const empresa = String(d.empresa ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  if (empresa.length < 2) throw new Erro(400, "preencha qual é a conta");
  const vence = String(d.vence ?? "");
  const dt = new Date(vence + "T12:00:00Z");
  if (!/^20\d\d-\d\d-\d\d$/.test(vence) || isNaN(dt) || dt.toISOString().slice(0, 10) !== vence) throw new Erro(400, "confira a data de vencimento");
  // v2026.12.29j: conta que se paga por chave Pix (aluguel, prestador). Na tabela, código de barras é sempre 47 ou 48 números; o resto é Pix
  if (d.forma === "pix") {
    const pix = pixChave(d.chave);
    if (/^[\d\s.\-]+$/.test(pix) && /^\d{44,48}$/.test(pix.replace(/\D/g, ""))) throw new Erro(400, "isso é código de barras: escolha Boleto");
    return { empresa, chave: pix, pix: true, centavos: pixCentavos(d.valor), nota: null, produtos: null, vence };
  }
  const chave = String(d.chave ?? "").replace(/[\s.\-]/g, "");
  if (chave && !/^(\d{47}|\d{48})$/.test(chave)) throw new Erro(400, "o código de barras tem 47 ou 48 números: confira o que foi digitado");
  if (!chave && !temFoto && d.mensal !== true) throw new Erro(400, "coloque o código de barras ou a foto do boleto");
  return { empresa, chave, centavos: pixCentavos(d.valor), nota: null, produtos: null, vence };
}
function pixChave(v) {
  const chave = String(v ?? "").replace(/[\r\n\t]+/g, "").trim();
  if (chave.length < 5) throw new Erro(400, "preencha a chave Pix");
  if (chave.length > 600) throw new Erro(400, "a chave Pix está grande demais: cole só a chave ou o copia e cola");
  return chave;
}
function pixCampos(d) {
  const linha = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const empresa = linha(d.empresa, 100);
  if (empresa.length < 2) throw new Erro(400, "preencha a empresa");
  const chave = pixChave(d.chave);
  return { empresa, chave, centavos: pixCentavos(d.valor), nota: linha(d.nota, 60) || null, produtos: String(d.produtos ?? "").trim().slice(0, 1500) || null, vence: null };
}
function pixArquivos(lista) {
  if (lista == null) return [];
  if (!Array.isArray(lista) || lista.length > 4) throw new Erro(400, "mande no máximo 4 arquivos por vez");
  return lista.map((a) => {
    const dados = String((a && a.dados) || "");
    const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.exec(dados);
    if (!m) throw new Erro(400, "arquivo inválido: use foto ou PDF");
    if (dados.length > PIX_MAX_ARQ) throw new Erro(400, "arquivo grande demais: mande uma foto ou um PDF de até 1,3 MB");
    return { id: aleatorioHex(16), nome: String((a && a.nome) || "").replace(/[\u0000-\u001f<>"]/g, "").slice(0, 80) || "arquivo", mime: m[1], dados };
  });
}
const sqlPixArquivo = (db, pixId, tipo, a, usuario) =>
  db.prepare("INSERT INTO pix_arquivos (id, pix_id, tipo, nome, mime, por, criado_em, dados) VALUES (?,?,?,?,?,?,?,?)").bind(a.id, pixId, tipo, a.nome, a.mime, usuario, agora(), a.dados);
const pixBrl = (c) => "R$ " + (c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- aviso
async function pixWhats(env, numero, texto) {
  const r = await fetch(cxGreenUrl(env, "sendMessage"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: numero + "@c.us", message: texto }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error("Green API respondeu " + r.status);
}
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const juntar = (...ps) => {
  const out = new Uint8Array(ps.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of ps) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
// par de chaves do site para o Web Push: criado sozinho na primeira vez e guardado no banco (nunca sai pela API)
async function pixChavesPush(db) {
  const ja = await lerMeta(db, "pix_push_chaves");
  if (ja && ja.pub) return ja;
  const par = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const novo = { pub: b64u(await crypto.subtle.exportKey("raw", par.publicKey)), priv: await crypto.subtle.exportKey("jwk", par.privateKey) };
  // OR IGNORE: se dois aparelhos ativarem juntos, vale a primeira chave
  await db.prepare("INSERT OR IGNORE INTO meta (chave, valor) VALUES ('pix_push_chaves', ?)").bind(JSON.stringify(novo)).run();
  return lerMeta(db, "pix_push_chaves");
}
async function hkdf(ikm, salt, info, n) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8));
}
// cifra a mensagem para um aparelho (RFC 8291, aes128gcm)
async function pixCifrar(sub, texto) {
  const te = new TextEncoder();
  const ua = deB64u(sub.p256dh),
    segredo = deB64u(sub.auth);
  const par = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const as = new Uint8Array(await crypto.subtle.exportKey("raw", par.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const comum = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, par.privateKey, 256));
  const ikm = await hkdf(comum, segredo, juntar(te.encode("WebPush: info\0"), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(ikm, salt, te.encode("Content-Encoding: nonce\0"), 12);
  const chave = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, chave, juntar(te.encode(texto), new Uint8Array([2]))));
  return juntar(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, cifrado);
}
async function pixPushUm(chaves, origem, sub, aviso, vale = 86400) {
  const te = new TextEncoder();
  const cab = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const corpo = b64u(te.encode(JSON.stringify({ aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: origem })));
  const priv = await crypto.subtle.importKey("jwk", chaves.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const ass = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, te.encode(cab + "." + corpo)));
  return fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: `vapid t=${cab}.${corpo}.${ass}, k=${chaves.pub}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(vale), Urgency: "high" },
    body: await pixCifrar(sub, JSON.stringify(aviso)),
    signal: AbortSignal.timeout(8000),
  });
}
// só aceita endereços dos serviços de notificação dos navegadores
function pixPushEndereco(s) {
  try {
    const u = new URL(String(s));
    return u.protocol === "https:" && String(s).length < 1000 && /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}
// v2026.12.31x: cada aparelho escolhe o que quer receber; "nao" guarda os eventos desligados (vazio = recebe tudo)
const PIX_EVENTOS = ["conta", "pix", "vence", "pago", "caixa"]; // caixa: só para quem está em cxaQuem
function zapNumero(v) {
  let num = String(v || "").replace(/\D/g, "");
  if (num.length === 10 || num.length === 11) num = "55" + num;
  if (num && !/^55\d{10,11}$/.test(num)) throw new Erro(400, "confira o número: DDD e celular, só números");
  return num;
}
const pixNao = (v) => PIX_EVENTOS.filter((e) => Array.isArray(v) && v.includes(e)).join(",");
// manda para o WhatsApp e para os aparelhos; nunca dá erro: devolve o que conseguiu
// evento: só vai para os aparelhos que não o desligaram; endpoint: só para esse aparelho (teste)
async function pixAvisar(db, env, origem, titulo, linhas, soPara, onde = "pix", { evento = onde === "contas" ? "conta" : "pix", endpoint = "" } = {}) {
  const res = { whats: "desligado", aparelhos: 0, falhas: 0 };
  const cfg = (await lerMeta(db, "pix_avisos")) || {};
  const tarefas = [];
  if (soPara !== "aparelho" && cfg.whats && cxWhatsLigado(env))
    tarefas.push(
      pixWhats(env, cfg.whats, `*${titulo}*\n${linhas.join("\n")}\n\nAbrir: ${origem}/#${onde}`).then(
        () => (res.whats = "enviado"),
        (e) => {
          res.whats = "erro";
          res.erro = String((e && e.message) || e).slice(0, 150);
        },
      ),
    );
  if (soPara !== "whats") {
    // só para quem AINDA é administrador ativo (func_id 0 = Administrador principal)
    const todos = await db
      .prepare(`SELECT p.* FROM pix_push p LEFT JOIN funcionarios f ON f.id=p.func_id WHERE p.func_id=0 OR (f.ativo=1 AND ${endpoint ? "1" : "f.admin=1"})`) // o teste vale para qualquer pessoa
      .all();
    const results = todos.results.filter((s) => (endpoint ? s.endpoint === endpoint : !String(s.nao || "").split(",").includes(evento)));
    if (results.length) {
      const chaves = await pixChavesPush(db);
      for (const s of results)
        tarefas.push(
          pixPushUm(chaves, origem, s, { titulo, texto: linhas.slice(0, 3).join("\n"), url: "/#" + onde }).then(
            async (r) => {
              if (r.ok) res.aparelhos++;
              else res.falhas++;
              // o aparelho cancelou a permissão ou apagou o aplicativo
              if (r.status === 404 || r.status === 410) await db.prepare("DELETE FROM pix_push WHERE endpoint=?").bind(s.endpoint).run();
            },
            () => res.falhas++,
          ),
        );
    }
  }
  await Promise.allSettled(tarefas);
  return res;
}
const pixLinhas = (p, por) =>
  [`${pixBrl(p.centavos)} para ${p.empresa}`, p.vence ? `Vence em ${p.vence.slice(8, 10)}/${p.vence.slice(5, 7)}` : null, p.nota ? `Nota fiscal: ${p.nota}` : null, `Cadastrado por ${por}`, p.produtos ? `Produtos: ${p.produtos.replace(/\s*\n\s*/g, ", ").slice(0, 300)}` : null].filter(Boolean);

// v2026.12.31zl: conta ou Pix pago avisa a equipe inteira (pedido do Tálisson, 31/12). Vai para os aparelhos ligados em Notificações
// e para os computadores que já recebem o aviso de pedido do QR Code; "menos" é o aparelho de quem acabou de pagar
async function pagoAvisar(db, origem, p) {
  const titulo = `${p.conta ? "Conta paga" : "Pix pago"}: ${p.empresa}`,
    texto = `${pixBrl(p.centavos)}, pago por ${p.por}`;
  const [a, b] = await Promise.all([
    db.prepare("SELECT p.* FROM pix_push p LEFT JOIN funcionarios f ON f.id=p.func_id WHERE p.func_id=0 OR f.ativo=1").all(),
    // tabela ou coluna ainda não criada (ninguém abriu o site novo): fica só com a primeira lista
    db.prepare("SELECT p.* FROM pedido_push p LEFT JOIN funcionarios f ON f.id=p.func_id WHERE p.pago=1 AND (p.func_id=0 OR f.ativo=1)").all().catch(() => ({ results: [] })),
  ]);
  const vao = [
    ...a.results.filter((s) => s.endpoint !== p.menos && !String(s.nao || "").split(",").includes("pago")).map((s) => ["pix_push", s, { titulo, texto, url: "/#pagos", pago: p.id }]),
    ...b.results.map((s) => ["pedido_push", s, { pago: p.id, titulo, texto }]),
  ];
  if (!vao.length) return;
  const chaves = await pixChavesPush(db);
  await Promise.allSettled(vao.map(async ([tab, s, aviso]) => {
    const r = await pixPushUm(chaves, origem, s, aviso);
    if (r.status === 404 || r.status === 410) await db.prepare(`DELETE FROM ${tab} WHERE endpoint=?`).bind(s.endpoint).run();
  }));
}

// v2026.12.31x: um aviso por dia, de manhã, com as contas que vencem hoje e as que já passaram
let pixVencDia = "",
  pixVencChecado = 0;
async function pixVencendo(env, origem) {
  try {
    pixVencChecado = Date.now();
    const a = agora(),
      dia = a.slice(0, 10),
      h = Number(a.slice(11, 13));
    const db = env.DB;
    if (!db || h < 8 || h >= 20 || pixVencDia === dia) return;
    // só o primeiro que chega no dia grava a data e manda
    const g = await db.prepare("INSERT INTO meta (chave, valor) VALUES ('pix_venc_dia', ?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor WHERE valor<>excluded.valor").bind(JSON.stringify(dia)).run();
    pixVencDia = dia;
    if (!g.meta || !g.meta.changes) return;
    const { results: l } = await db.prepare("SELECT empresa, centavos, vence FROM pix_pagar WHERE status='pendente' AND tipo='conta' AND vence<=? ORDER BY vence DESC, id LIMIT 30").bind(dia).all();
    if (!l.length) return;
    const hoje = l.filter((x) => x.vence === dia).length,
      antes = l.length - hoje;
    const titulo = [hoje ? (hoje === 1 ? "1 conta vence hoje" : hoje + " contas vencem hoje") : "", antes ? (hoje ? antes + (antes === 1 ? " atrasada" : " atrasadas") : antes === 1 ? "1 conta atrasada" : antes + " contas atrasadas") : ""].filter(Boolean).join(" e ");
    const linhas = l.map((x) => `${x.empresa}: ${pixBrl(x.centavos)}`);
    await pixAvisar(db, env, origem, titulo, linhas.length > 3 ? [...linhas.slice(0, 2), `e mais ${linhas.length - 2}`] : linhas, "aparelho", "contas", { evento: "vence" });
  } catch (e) {}
}

async function pixResumo(db) {
  const { results } = await db
    .prepare("SELECT tipo, COUNT(*) AS n, COALESCE(SUM(centavos),0) AS centavos, COALESCE(SUM(vence<=?),0) AS urgentes FROM pix_pagar WHERE status='pendente' GROUP BY tipo")
    .bind(agora().slice(0, 10))
    .all();
  const de = (t) => {
    const r = results.find((x) => x.tipo === t);
    return { n: r ? r.n : 0, centavos: r ? r.centavos : 0, urgentes: r ? r.urgentes : 0 }; // urgentes = vencidas ou vencendo hoje
  };
  const conta = de("conta"),
    pix = de("pix");
  // v2026.12.29d: contas que vencem hoje ou já venceram, para a tela inicial
  const hoje = conta.urgentes
    ? (await db.prepare("SELECT empresa, centavos, vence FROM pix_pagar WHERE status='pendente' AND tipo='conta' AND vence<=? ORDER BY vence, id LIMIT 30").bind(agora().slice(0, 10)).all()).results
    : [];
  // v2026.12.31zl: pagos nas últimas 12 h, para o quadro amarelo que aparece no site aberto
  const pagos = (await db.prepare("SELECT id, tipo, empresa, centavos, pago_em, pago_por FROM pix_pagar WHERE status='pago' AND pago_em>=? ORDER BY pago_em DESC LIMIT 10").bind(depoisDe(-12 * 3600000)).all()).results;
  return { n: conta.n + pix.n, centavos: conta.centavos + pix.centavos, conta, pix, hoje, pagos, agora: agora() };
}
// v2026.12.29h: conta mensal. "mensal" guarda o dia do vencimento (31 continua 31 depois de passar por fevereiro)
function mesSeguinte(vence, dia) {
  const [a, m] = vence.split("-").map(Number);
  const ult = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(a, m, Math.min(dia, ult))).toISOString().slice(0, 10);
}
async function pixApi(db, env, sessao, metodo, caminho, url, corpo) {
  const usuario = sessao.nome;
  if (metodo === "GET" && caminho === "/api/pix/resumo") return pixResumo(db);
  if (metodo === "GET" && caminho === "/api/pix") {
    const pago = url.searchParams.get("status") === "pago";
    const tipo = url.searchParams.get("tipo") === "conta" ? "conta" : "pix";
    // Pagos mostra contas e Pix juntos
    const qual = pago ? "status='pago' ORDER BY pago_em DESC LIMIT 100" : `tipo='${tipo}' AND status='pendente' ORDER BY ${tipo === "conta" ? "vence, " : ""}criado_em LIMIT 300`;
    const [l, a] = await db.batch([
      db.prepare(`SELECT * FROM pix_pagar WHERE ${qual}`),
      db.prepare(`SELECT id, pix_id, tipo, nome, mime FROM pix_arquivos WHERE pix_id IN (SELECT id FROM pix_pagar WHERE ${qual}) ORDER BY criado_em`),
    ]);
    // a chave Pix do motoboy só aparece para quem usa a tela Entregas Motoboy
    const veMb = !l.results.some((p) => p.motoboy) || (await mbPode(db, sessao));
    return {
      lista: l.results.map((p) => ({ ...p, ...(p.motoboy && !veMb ? { chave: "guardada" } : {}), arquivos: a.results.filter((x) => x.pix_id === p.id).map(({ pix_id, ...x }) => x), meu: p.por === usuario })),
      resumo: await pixResumo(db),
    };
  }
  if (metodo === "POST" && caminho === "/api/pix") {
    const d = await corpo();
    const conta = d.tipo === "conta";
    const arqs = pixArquivos(d.arquivos);
    const c = conta ? contaCampos(d, arqs.length > 0) : pixCampos(d);
    if (!d.confirmar) {
      // evita pagar duas vezes: mesma chave e valor nos últimos 7 dias, ou mesma nota da mesma empresa
      // conta: mesmo código de barras, ou mesma conta com o mesmo valor e vencimento
      const igual = await (conta
        ? db
            .prepare("SELECT por, criado_em, status FROM pix_pagar WHERE tipo='conta' AND status IN ('pendente','pago') AND ((chave<>'' AND chave=?) OR (empresa=? COLLATE NOCASE AND centavos=? AND vence=?)) ORDER BY id DESC LIMIT 1")
            .bind(c.pix ? "" : c.chave, c.empresa, c.centavos, c.vence) // a chave Pix se repete todo mês, o código de barras não
        : db
            .prepare(
              "SELECT por, criado_em, status FROM pix_pagar WHERE tipo='pix' AND status IN ('pendente','pago') AND ((chave=? AND centavos=? AND criado_em>=?) OR (nota IS NOT NULL AND nota=? AND empresa=? COLLATE NOCASE)) ORDER BY id DESC LIMIT 1",
            )
            .bind(c.chave, c.centavos, depoisDe(-7 * 86400000), c.nota, c.empresa)
      ).first();
      if (igual)
        throw new Erro(409, `Parece repetido: ${igual.por} já cadastrou este pagamento em ${igual.criado_em.slice(8, 10)}/${igual.criado_em.slice(5, 7)} às ${igual.criado_em.slice(11, 16)}${igual.status === "pago" ? " e ele já foi pago" : ""}.`);
    }
    const novo = await db
      .prepare("INSERT INTO pix_pagar (criado_em, por, empresa, chave, centavos, nota, produtos, tipo, vence, mensal) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id")
      .bind(agora(), usuario, c.empresa, c.chave, c.centavos, c.nota, c.produtos, conta ? "conta" : "pix", c.vence, conta && d.mensal === true ? Number(c.vence.slice(8)) : null)
      .first();
    try {
      await db.batch([...arqs.map((a) => sqlPixArquivo(db, novo.id, conta ? "boleto" : "nota", a, usuario)), sqlRegistro(db, usuario, null, conta ? "cadastrou conta a pagar" : "cadastrou Pix a pagar", { id: novo.id, empresa: c.empresa, chave: c.chave, valor: c.centavos / 100, nota: c.nota })]);
    } catch (e) {
      await db.prepare("DELETE FROM pix_pagar WHERE id=?").bind(novo.id).run();
      throw e;
    }
    return { ok: true, id: novo.id, aviso: await pixAvisar(db, env, url.origin, conta ? "Nova conta a pagar" : "Novo Pix a pagar", pixLinhas(c, usuario), null, conta ? "contas" : "pix") };
  }

  // avisos: a equipe liga e desliga no próprio aparelho (só recebe o de pagamento feito); WhatsApp é do administrador
  if (caminho.startsWith("/api/pix/avisos")) {
    if (metodo === "GET" && caminho === "/api/pix/avisos") {
      if (!sessao.admin) return { whats: "", whatsLigado: false, chave: (await pixChavesPush(db)).pub };
      const cfg = (await lerMeta(db, "pix_avisos")) || {};
      const n = await db.prepare("SELECT COUNT(*) AS n FROM pix_push").first();
      const quem = await cxaQuem(db);
      let caixa = null;
      if (quem.some((f) => f.id === sessao.id)) {
        const zap = (await lerMeta(db, "caixa_aviso_zap")) || {}, ap = (await db.prepare("SELECT func_id, nao FROM pix_push").all()).results || [];
        caixa = quem.map((f) => ({ id: f.id, nome: f.nome, zap: zap[f.id] || "", aparelhos: ap.filter((s) => s.func_id === f.id && !String(s.nao || "").split(",").includes("caixa")).length }));
      }
      return { whats: cfg.whats || "", whatsLigado: cxWhatsLigado(env), aparelhos: n.n, chave: (await pixChavesPush(db)).pub, caixa };
    }
    const d = await corpo();
    // v2027.01.02f: WhatsApp particular de quem recebe o aviso do caixa; só os três veem e mudam
    if (metodo === "POST" && caminho === "/api/pix/avisos/caixa") {
      const quem = await cxaQuem(db), f = quem.find((x) => x.id === Number(d.id));
      if (!quem.some((x) => x.id === sessao.id) || !f) throw new Erro(403, "só quem recebe o aviso do caixa pode mudar isto");
      const num = zapNumero(d.numero), zap = (await lerMeta(db, "caixa_aviso_zap")) || {};
      if (num) zap[f.id] = num;
      else delete zap[f.id];
      await db.batch([sqlMeta(db, "caixa_aviso_zap", zap), sqlRegistro(db, usuario, null, "mudou o WhatsApp do aviso do caixa", { nome: f.nome, final: num.slice(-4) })]);
      return { ok: true, zap: num };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/whats") {
      exigirAdmin(sessao);
      const num = zapNumero(d.numero);
      await db.batch([sqlMeta(db, "pix_avisos", { whats: num, por: usuario, em: agora() }), sqlRegistro(db, usuario, null, "mudou o WhatsApp dos avisos de Pix", { final: num.slice(-4) })]);
      return { ok: true, whats: num };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho") {
      const s = d.inscricao || {},
        k = s.keys || {};
      if (!pixPushEndereco(s.endpoint)) throw new Erro(400, "este navegador não é aceito para notificações");
      if (!/^[\w-]{80,100}$/.test(k.p256dh || "") || !/^[\w-]{16,40}$/.test(k.auth || "")) throw new Erro(400, "o navegador mandou uma inscrição inválida");
      await db
        .prepare("INSERT OR REPLACE INTO pix_push (endpoint, func_id, nome, p256dh, auth, criado_em, nao) VALUES (?,?,?,?,?,?,?)")
        .bind(s.endpoint, sessao.id || 0, usuario, k.p256dh, k.auth, agora(), pixNao(d.nao))
        .run();
      return { ok: true };
    }
    // este aparelho ainda está na lista? (o navegador pode ter apagado a inscrição ou o servidor ter tirado)
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho/este") {
      const s = await db.prepare("SELECT func_id, nao FROM pix_push WHERE endpoint=?").bind(String(d.endpoint || "")).first();
      return { ligado: !!s && s.func_id === (sessao.id || 0), nao: s ? String(s.nao || "").split(",").filter(Boolean) : [] };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho/escolher") {
      const u = await db.prepare("UPDATE pix_push SET nao=? WHERE endpoint=?").bind(pixNao(d.nao), String(d.endpoint || "")).run();
      if (!u.meta.changes) throw new Erro(404, "a notificação não está mais ligada neste aparelho: ligue de novo");
      return { ok: true };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho/remover") {
      await db.prepare("DELETE FROM pix_push WHERE endpoint=?").bind(String(d.endpoint || "")).run();
      return { ok: true };
    }
    if (d.onde === "whats") exigirAdmin(sessao);
    if (metodo === "POST" && caminho === "/api/pix/avisos/teste")
      return { ok: true, aviso: await pixAvisar(db, env, url.origin, "Teste do Contas a pagar", ["Se você recebeu isto, o aviso está funcionando."], d.onde === "whats" ? "whats" : "aparelho", "contas", { endpoint: String(d.endpoint || "") }) };
  }

  const mA = /^\/api\/pix\/arquivo\/([a-f0-9]{32})$/.exec(caminho);
  if (mA && metodo === "GET") {
    const a = await db.prepare("SELECT nome, mime, dados FROM pix_arquivos WHERE id=?").bind(mA[1]).first();
    if (!a) throw new Erro(404, "arquivo não encontrado");
    return a;
  }
  const m = /^\/api\/pix\/(\d+)(?:\/(pagar|desfazer|arquivos))?$/.exec(caminho);
  if (!m) throw new Erro(404, "endereço não encontrado");
  const id = Number(m[1]);
  const atual = await db.prepare("SELECT * FROM pix_pagar WHERE id=?").bind(id).first();
  if (!atual || atual.status === "cancelado") throw new Erro(404, "esse pagamento não existe mais");
  const conta = atual.tipo === "conta",
    oque = conta ? "conta a pagar" : "Pix";
  const podeMexer = sessao.admin || atual.por === usuario;
  const mudou = (r) => {
    if (!(r.meta && r.meta.changes)) throw new Erro(409, "esse pagamento mudou agora há pouco. Confira de novo antes de continuar");
  };

  if (metodo === "POST" && m[2] === "pagar") {
    exigirAdmin(sessao);
    const d = await corpo();
    const arqs = pixArquivos(d.arquivos);
    if (atual.status === "pago") throw new Erro(409, "esse pagamento já está marcado como pago");
    // rev = a versão que estava na tela de quem pagou: se a chave ou o valor mudou no meio, não marca
    const pagar = db.prepare("UPDATE pix_pagar SET status='pago', pago_em=?, pago_por=? WHERE id=? AND status='pendente' AND rev=?").bind(agora(), usuario, id, Number(d.rev));
    let proxima = null;
    if (conta && atual.mensal) {
      // a do mês seguinte nasce junto com o pagamento (ou os dois gravam, ou nenhum); a chave Pix repete; o código de barras não, porque muda todo mês
      proxima = mesSeguinte(atual.vence, atual.mensal);
      const r = await db.batch([
        db
          .prepare("INSERT INTO pix_pagar (criado_em, por, empresa, chave, centavos, nota, produtos, tipo, vence, mensal, origem) SELECT ?, por, empresa, CASE WHEN length(chave) IN (47,48) AND chave NOT GLOB '*[^0-9]*' THEN '' ELSE chave END, centavos, nota, produtos, tipo, ?, mensal, id FROM pix_pagar WHERE id=? AND status='pendente' AND rev=? AND NOT EXISTS (SELECT 1 FROM pix_pagar f WHERE f.origem=? AND f.status<>'cancelado')")
          .bind(agora(), proxima, id, Number(d.rev), id),
        pagar,
      ]);
      mudou(r[1]);
    } else mudou(await pagar.run());
    await db.batch([...arqs.map((a) => sqlPixArquivo(db, id, "comprovante", a, usuario)), sqlRegistro(db, usuario, null, conta ? "marcou conta como paga" : "marcou Pix como pago", { id, empresa: atual.empresa, chave: atual.chave, valor: atual.centavos / 100, proxima: proxima || undefined })]);
    return { ok: true, proxima, _pago: { id, conta, empresa: atual.empresa, centavos: atual.centavos, por: usuario, menos: String(d.aparelho || "") } };
  }
  if (metodo === "POST" && m[2] === "desfazer") {
    exigirAdmin(sessao);
    if (atual.motoboy && (await db.prepare("SELECT 1 AS s FROM pix_pagar WHERE motoboy=? AND status='pendente'").bind(atual.motoboy).first())) throw new Erro(409, "esse motoboy já tem outro Pix pendente do mesmo dia. Cancele o outro antes");
    mudou(await db.prepare("UPDATE pix_pagar SET status='pendente', pago_em=NULL, pago_por=NULL, rev=rev+1 WHERE id=? AND status='pago'").bind(id).run());
    // a do mês seguinte sai, se ninguém mexeu nela (volta quando pagar de novo)
    await db.batch([db.prepare("UPDATE pix_pagar SET status='cancelado', rev=rev+1, alterado_em=?, alterado_por=? WHERE origem=? AND status='pendente' AND rev=1").bind(agora(), usuario, id), sqlRegistro(db, usuario, null, `voltou ${oque} para pendente`, { id, empresa: atual.empresa })]);
    return { ok: true };
  }
  if (metodo === "POST" && m[2] === "arquivos") {
    const d = await corpo();
    if (!PIX_TIPOS_ARQ.includes(d.tipo)) throw new Erro(400, "tipo de arquivo inválido");
    if (d.tipo === "comprovante") {
      exigirAdmin(sessao);
      if (atual.status !== "pago") throw new Erro(400, "marque como pago antes de anexar o comprovante");
    } else if (!podeMexer) throw new Erro(403, "só quem cadastrou ou o administrador pode anexar a nota");
    const arqs = pixArquivos(d.arquivos);
    if (!arqs.length) throw new Erro(400, "escolha um arquivo");
    await db.batch([...arqs.map((a) => sqlPixArquivo(db, id, d.tipo, a, usuario)), sqlRegistro(db, usuario, null, `anexou ${d.tipo} (${oque})`, { id, empresa: atual.empresa })]);
    return { ok: true };
  }
  if (m[2]) throw new Erro(404, "endereço não encontrado");
  if (!podeMexer) throw new Erro(403, "só quem cadastrou ou o administrador pode mudar este pagamento");
  if (atual.status !== "pendente") throw new Erro(400, "esse pagamento já foi feito e não pode mais ser mudado");
  if (metodo === "PATCH") {
    if (atual.motoboy) throw new Erro(400, "esse valor vem das entregas: corrija na tela Entregas Motoboy");
    const d = await corpo();
    const arqs = pixArquivos(d.arquivos);
    const mensal = conta && d.mensal === true ? (atual.mensal && d.vence === atual.vence ? atual.mensal : Number(String(d.vence || "").slice(8)) || null) : null;
    const temFoto = arqs.length > 0 || !!(conta && (await db.prepare("SELECT 1 AS s FROM pix_arquivos WHERE pix_id=? AND tipo='boleto' LIMIT 1").bind(id).first()));
    const c = conta ? contaCampos(d, temFoto) : pixCampos(d);
    const grave = c.vence !== atual.vence || c.chave !== atual.chave || c.centavos !== atual.centavos || c.empresa !== atual.empresa;
    mudou(
      await db
        .prepare("UPDATE pix_pagar SET empresa=?, chave=?, centavos=?, nota=?, produtos=?, vence=?, mensal=?, rev=rev+1, alterado_em=?, alterado_por=? WHERE id=? AND status='pendente' AND rev=?")
        .bind(c.empresa, c.chave, c.centavos, c.nota, c.produtos, c.vence, mensal, agora(), usuario, id, Number(d.rev))
        .run(),
    );
    const antes = { vence: atual.vence || undefined, empresa: atual.empresa, chave: atual.chave, valor: atual.centavos / 100 };
    await db.batch([...arqs.map((a) => sqlPixArquivo(db, id, conta ? "boleto" : "nota", a, usuario)), sqlRegistro(db, usuario, null, conta ? "alterou conta a pagar" : "alterou Pix a pagar", { id, antes, depois: { vence: c.vence || undefined, empresa: c.empresa, chave: c.chave, valor: c.centavos / 100 } })]);
    return { ok: true, aviso: grave ? await pixAvisar(db, env, url.origin, conta ? "Conta a pagar foi alterada" : "Pix a pagar foi alterado", pixLinhas(c, atual.por).concat(`Alterado por ${usuario}`), null, conta ? "contas" : "pix") : null };
  }
  if (metodo === "DELETE") {
    // não apaga: fica como cancelado, para o histórico
    mudou(await db.prepare("UPDATE pix_pagar SET status='cancelado', rev=rev+1, alterado_em=?, alterado_por=? WHERE id=? AND status='pendente'").bind(agora(), usuario, id).run());
    await db.batch([sqlRegistro(db, usuario, null, conta ? "cancelou conta a pagar" : "cancelou Pix a pagar", { id, empresa: atual.empresa, valor: atual.centavos / 100 })]);
    return { ok: true };
  }
  throw new Erro(404, "endereço não encontrado");
}

// ------------------------------------------------------------ v2027.01.01zb: motoqueiros da loja (página /entrega; Tálisson, 01/01)
// O motoqueiro entra com celular e senha, lê o QR do pedido de entrega (ou digita o código) e vê SÓ os pedidos que estão com ele.
// pedido_entrega (código, endereço, telefone, taxa, troco) é criada pelo pedido do cliente; aqui só se lê. O que é do motoqueiro fica em entrega_rota, com o mesmo id:
// estado 'pegou' (leu o QR, ainda na loja), 'rota', 'entregue' ou 'voltou' (não conseguiu entregar: outro pode pegar). Nada aqui lança nem dá baixa no Linx.
// motoboy = a mesma chave das Entregas Motoboy (login do Zé ou nome), para as entregas caírem na pessoa certa. Horas em milissegundos.
const ENT_SESSAO = 30 * 86400000, ENT_CONVITE = 48 * 3600000, ENT_TRAVA = 5 * 60000;
let entTabelaOk = false;
async function entTabela(db) {
  if (entTabelaOk) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS entrega_gente (motoboy TEXT PRIMARY KEY, nome TEXT NOT NULL, fone TEXT UNIQUE, senha TEXT, sal TEXT, convite TEXT, convite_ate INTEGER NOT NULL DEFAULT 0, erros INTEGER NOT NULL DEFAULT 0, trava_ate INTEGER NOT NULL DEFAULT 0, criado_em TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS entrega_sessao (token TEXT PRIMARY KEY, motoboy TEXT NOT NULL, expira INTEGER NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS entrega_rota (id INTEGER PRIMARY KEY, motoboy TEXT NOT NULL, nome TEXT, estado TEXT NOT NULL, pegou_em INTEGER, saiu_em INTEGER, entregue_em INTEGER, dia TEXT, sem_codigo INTEGER NOT NULL DEFAULT 0, motivo TEXT, erros INTEGER NOT NULL DEFAULT 0, trava_ate INTEGER NOT NULL DEFAULT 0)"),
    db.prepare("CREATE INDEX IF NOT EXISTS entrega_rota_quem ON entrega_rota(motoboy, estado)"),
    db.prepare("CREATE INDEX IF NOT EXISTS entrega_rota_estado ON entrega_rota(estado, entregue_em)"),
    db.prepare("CREATE INDEX IF NOT EXISTS entrega_rota_dia ON entrega_rota(dia)"),
    db.prepare(ENT_TEMPO), db.prepare(ENT_TEMPO_I),
  ]);
  // v2027.01.01zp: o motoqueiro entra com o e-mail (Tálisson, 01/01). Quem criou a senha com o celular continua entrando com ele
  try { await db.prepare("ALTER TABLE entrega_gente ADD COLUMN email TEXT").run(); } catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS entrega_gente_email ON entrega_gente(email)").run();
  entTabelaOk = true;
}
const entChave = (v) => String(v ?? "").trim().toLowerCase().slice(0, 120);
function entFone(v) {
  let n = String(v ?? "").replace(/\D/g, "");
  if (n.length === 13 && n.startsWith("55")) n = n.slice(2);
  if (!/^[1-9]\d9\d{8}$/.test(n)) throw new Erro(400, "escreva o celular com DDD, são 11 números");
  return n;
}
function entEmail(v) {
  const e = String(v ?? "").trim().toLowerCase();
  if (e.length > 120 || !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/.test(e)) throw new Erro(400, "confira o e-mail");
  return e;
}
// antes de existir o primeiro pedido de entrega, a tabela do cliente pode não estar criada
const entSemTabela = (e) => /no such table/i.test(String((e && e.message) || e));
const ENT_PEDIDO = "SELECT r.estado, r.pegou_em, r.saiu_em, r.entregue_em, r.sem_codigo, p.id, p.codigo, p.fone, p.endereco, p.obs, p.taxa, p.troco, v.cliente, v.forma, v.pagos, v.recebeu, v.itens, v.centavos, v.status, t.chegou, t.saiu AS saiu1 FROM entrega_rota r JOIN pedido_entrega p ON p.id=r.id JOIN vendas_montadas v ON v.id=r.id LEFT JOIN entrega_tempo t ON t.codigo=p.codigo ";
// depois de entregue, endereço e telefone do cliente somem da tela do motoqueiro
function entMostra(x, nomes) {
  const e = jsonOu(x.endereco, {}), b = { id: x.id, codigo: x.codigo, estado: x.estado, cliente: x.cliente || "Cliente", bairro: String(e.bairro || ""), total: x.centavos, forma: x.forma, ...jaRecebeu(x), pegou: x.pegou_em, saiu: x.saiu_em, entregue: x.entregue_em, cancelado: x.status === "cancelada" };
  if (x.estado === "entregue" || b.cancelado) return b;
  const t = (k) => String(e[k] || "").slice(0, 200), dinheiro = x.pagos ? 0 : x.forma === "Dinheiro" ? x.centavos : 0;
  return { ...b, chegou: x.saiu1 ? null : x.chegou || null, fone: String(x.fone || "").replace(/\D/g, ""), rua: t("rua"), numero: t("numero"), cidade: t("cidade"), cep: t("cep"), complemento: t("complemento"), referencia: t("referencia"), obs: String(x.obs || "").slice(0, 400), taxa: x.taxa || 0, pagos: x.pagos ? jsonOu(x.pagos, null) : null, recebe: dinheiro && x.troco > dinheiro ? x.troco : 0, cascos: cascosDe(jsonOu(x.itens, [])), itens: jsonOu(x.itens, []).filter((i) => !ehTaxa(i)).map((i) => [papelNome(i, nomes), i[2]]) };
}
// a semana dele, dia a dia, como no Zé Entregador: o nosso app na hora; Zé e iFood como estão nas Entregas Motoboy (null = a loja ainda não leu aquele dia)
async function entSemana(db, k, seg, hoje) {
  const [doc, app, lib] = await Promise.all([lerMeta(db, mbChave(seg)), mbApp(db, seg, mbMais(seg, 6)), mbLib(db, [seg])]), x = doc || {};
  const dias = mbDias(seg).map((dia) => {
    const ze = mbZeDoDia(x, dia);
    return { dia, app: (app[dia] || {})[k] || 0, ze: ze ? ze[k] || 0 : null, ifood: ((x.ifoodPorDia || {})[dia] || {})[k] || 0 };
  });
  const p = seg <= mbAnterior() ? { valor: x.liberacao, meta: x.meta } : x.parcial || {};
  const { por, ...loja } = lib[seg];
  return { dias, hoje, loja: { ...loja, eu: por[k] || null }, meta: p.valor == null ? null : { valor: p.valor, meta: p.meta ?? 82, em: p.em || null } };
}
async function entMeus(db, env, origem, eu) {
  const dia = mbHojeAs6(), atual = mbMais(mbAnterior(), 7);
  const [nomes, semana, passada] = await Promise.all([papelNomes(env, origem), entSemana(db, eu.motoboy, atual, dia), entSemana(db, eu.motoboy, mbMais(atual, -7), dia)]);
  let l = [];
  try {
    l = (await db.prepare(ENT_PEDIDO + "WHERE r.motoboy=? AND (r.estado IN ('pegou','rota') OR (r.estado='entregue' AND r.dia=?)) ORDER BY r.pegou_em").bind(eu.motoboy, dia).all()).results || [];
  } catch (e) { if (!entSemTabela(e)) throw e; }
  const m = l.map((x) => entMostra(x, nomes));
  return { ok: true, nome: eu.nome, t: Date.now(), limite: MB_APP.limite, semana, passada, pedidos: m.filter((x) => x.estado !== "entregue"), entregues: m.filter((x) => x.estado === "entregue").sort((a, b) => b.entregue - a.entregue) };
}
async function entEntrar(db, g) {
  const token = tokenNovo();
  await db.batch([
    db.prepare("UPDATE entrega_gente SET erros=0, trava_ate=0 WHERE motoboy=?").bind(g.motoboy),
    db.prepare("DELETE FROM entrega_sessao WHERE expira<?").bind(Date.now()),
    db.prepare("INSERT INTO entrega_sessao VALUES (?,?,?)").bind(await resumoCodigo(token), g.motoboy, Date.now() + ENT_SESSAO),
  ]);
  return { token, nome: g.nome };
}
async function entEu(db, req) {
  const t = String(req.headers.get("x-entrega") || "");
  const g = /^[\w-]{43}$/.test(t) ? await db.prepare("SELECT g.motoboy, g.nome, g.erros, g.trava_ate, s.token, s.expira FROM entrega_sessao s JOIN entrega_gente g ON g.motoboy=s.motoboy WHERE s.token=? AND s.expira>? AND g.senha IS NOT NULL").bind(await resumoCodigo(t), Date.now()).first() : null;
  if (!g) throw new Erro(401, "entre de novo");
  if (g.expira < Date.now() + ENT_SESSAO - 86400000) await db.prepare("UPDATE entrega_sessao SET expira=? WHERE token=?").bind(Date.now() + ENT_SESSAO, g.token).run();
  return g;
}
// 5 erros seguidos travam por 5 minutos. A conta soma no banco, então tentativas juntas não furam
async function entErrou(db, tabela, campo, qual, maximo) {
  await db.prepare(`UPDATE ${tabela} SET trava_ate=CASE WHEN erros+1>=${maximo} THEN ? ELSE trava_ate END, erros=CASE WHEN erros+1>=${maximo} THEN 0 ELSE erros+1 END WHERE ${campo}=?`).bind(Date.now() + ENT_TRAVA, qual).run();
}
async function entregaApi(db, env, req, metodo, caminho, corpo, origem) {
  await entTabela(db);
  if (metodo === "POST" && (caminho === "/api/entrega/convite" || caminho === "/api/entrega/cadastrar")) {
    const d = await corpo(), c = String(d.convite || "");
    const g = /^[0-9a-f]{32}$/.test(c) ? await db.prepare("SELECT motoboy, nome, convite FROM entrega_gente WHERE convite=? AND convite_ate>?").bind(await resumoCodigo(c), Date.now()).first() : null;
    if (!g) throw new Erro(410, "esse link já foi usado ou venceu, peça outro na loja");
    if (caminho.endsWith("convite")) return { ok: true, nome: g.nome, email: g.motoboy.includes("@") ? g.motoboy : "" };
    const email = entEmail(d.email), senha = validarSenhaNova(d.senha), sal = aleatorioHex(16), guarda = await hashPin(senha, sal);
    let r;
    try {
      r = await db.prepare("UPDATE entrega_gente SET email=?, fone=NULL, senha=?, sal=?, convite=NULL, convite_ate=0 WHERE motoboy=? AND convite=? RETURNING motoboy, nome").bind(email, guarda, sal, g.motoboy, g.convite).first();
    } catch (e) {
      if (/unique/i.test(String((e && e.message) || e))) throw new Erro(409, "esse e-mail já está no acesso de outro motoqueiro");
      throw e;
    }
    if (!r) throw new Erro(410, "esse link já foi usado, peça outro na loja");
    await db.batch([db.prepare("DELETE FROM entrega_sessao WHERE motoboy=?").bind(g.motoboy), sqlRegistro(db, g.nome, null, "motoqueiro criou a senha do app de entregas", null)]);
    return entEntrar(db, r);
  }
  if (metodo === "POST" && caminho === "/api/entrega/entrar") {
    const d = await corpo(), q = String(d.login ?? d.fone ?? ""), porFone = !q.includes("@") && /\d{8}/.test(q.replace(/\D/g, ""));
    const g = await db.prepare(`SELECT * FROM entrega_gente WHERE ${porFone ? "fone" : "email"}=? AND senha IS NOT NULL`).bind(porFone ? entFone(q) : entEmail(q)).first();
    if (g && g.trava_ate > Date.now()) throw new Erro(429, "muitas tentativas erradas, espere 5 minutos");
    if (!g || !(await confereHash(String(d.senha ?? "").trim(), g.sal, g.senha))) {
      if (g) await entErrou(db, "entrega_gente", "motoboy", g.motoboy, 5);
      throw new Erro(403, "e-mail ou senha incorretos");
    }
    return entEntrar(db, g);
  }
  const eu = await entEu(db, req), t = Date.now();
  const meus = () => entMeus(db, env, origem, eu);
  if (metodo === "GET" && caminho === "/api/entrega/eu") return meus();
  if (metodo !== "POST") throw new Erro(404, "endereço não encontrado");
  if (caminho === "/api/entrega/sair") {
    await db.prepare("DELETE FROM entrega_sessao WHERE token=?").bind(eu.token).run();
    return { ok: true };
  }
  if (caminho === "/api/entrega/ler") {
    if (eu.trava_ate > t) throw new Erro(429, "muitos códigos errados, espere 5 minutos");
    const codigo = String((await corpo()).codigo || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    let p = null;
    if (/^[A-Z2-9]{6}$/.test(codigo)) try {
      p = await db.prepare("SELECT p.id, v.status, r.estado, r.motoboy, r.nome FROM pedido_entrega p JOIN vendas_montadas v ON v.id=p.id LEFT JOIN entrega_rota r ON r.id=p.id WHERE p.codigo=?").bind(codigo).first();
    } catch (e) { if (!entSemTabela(e)) throw e; }
    if (!p) {
      await entErrou(db, "entrega_gente", "motoboy", eu.motoboy, 10);
      throw new Erro(404, "não achei pedido de entrega com esse código, confira no papel");
    }
    if (p.status === "cancelada") throw new Erro(409, "esse pedido foi cancelado, devolva os produtos no caixa");
    if (p.estado === "entregue") throw new Erro(409, "esse pedido já foi entregue");
    const meu = p.motoboy === eu.motoboy && (p.estado === "pegou" || p.estado === "rota");
    if (!meu) {
      // dois motoqueiros lendo o mesmo papel: só um fica com o pedido
      const r = await db.prepare("INSERT INTO entrega_rota (id, motoboy, nome, estado, pegou_em) VALUES (?,?,?,'pegou',?) ON CONFLICT(id) DO UPDATE SET motoboy=excluded.motoboy, nome=excluded.nome, estado='pegou', pegou_em=excluded.pegou_em, saiu_em=NULL, motivo=NULL, erros=0, trava_ate=0 WHERE entrega_rota.estado='voltou' RETURNING id").bind(p.id, eu.motoboy, eu.nome, t).first();
      if (!r) {
        const q = await db.prepare("SELECT nome FROM entrega_rota WHERE id=?").bind(p.id).first();
        throw new Erro(409, `esse pedido já está com ${(q && q.nome) || "outro motoqueiro"}`);
      }
      await sqlRegistro(db, eu.nome, null, "motoqueiro pegou a entrega", { id: p.id, codigo }).run();
    }
    if (eu.erros) await db.prepare("UPDATE entrega_gente SET erros=0 WHERE motoboy=?").bind(eu.motoboy).run();
    return { ...(await meus()), abre: p.id };
  }
  // saiu da loja: vale para todos os pedidos que ele já leu, como uma rota só
  if (caminho === "/api/entrega/saiu") {
    const r = (await db.prepare("UPDATE entrega_rota SET estado='rota', saiu_em=? WHERE motoboy=? AND estado='pegou' AND id IN (SELECT id FROM vendas_montadas WHERE status<>'cancelada') RETURNING id").bind(t, eu.motoboy).all()).results || [];
    // só a 1ª saída vale para a meta: pedido que voltou e saiu de novo não muda o tempo
    if (r.length) await db.prepare(`UPDATE entrega_tempo SET saiu=?, motoboy=? WHERE saiu IS NULL AND codigo IN (SELECT codigo FROM pedido_entrega WHERE id IN (${r.map((x) => Number(x.id)).join(",")}))`).bind(t, eu.motoboy).run();
    if (r.length) await sqlRegistro(db, eu.nome, null, "motoqueiro saiu para entrega", { pedidos: r.map((x) => x.id) }).run();
    return { ...(await meus()), ...(r.length ? { _saiu: r.map((x) => x.id) } : {}) };
  }
  const m = /^\/api\/entrega\/(\d{1,12})\/(entregue|voltou|devolver)$/.exec(caminho);
  if (!m) throw new Erro(404, "endereço não encontrado");
  const id = Number(m[1]), d = await corpo(), naoEMais = () => new Erro(409, "esse pedido não está mais com você, atualize a tela");
  const x = await db.prepare("SELECT r.estado, r.trava_ate, p.confirma, v.status FROM entrega_rota r JOIN pedido_entrega p ON p.id=r.id JOIN vendas_montadas v ON v.id=r.id WHERE r.id=? AND r.motoboy=?").bind(id, eu.motoboy).first();
  if (!x) throw naoEMais();
  if (m[2] === "entregue") {
    if (x.estado === "entregue") return meus(); // toque repetido com a internet ruim
    if (x.status === "cancelada") throw new Erro(409, "esse pedido foi cancelado, devolva os produtos no caixa");
    if (x.estado !== "rota") throw new Erro(409, "toque primeiro em Saí para entrega");
    const sem = d.semCodigo === true;
    if (x.confirma && !sem) {
      if (x.trava_ate > t) throw new Erro(429, "muitos números errados, espere 5 minutos");
      if (!iguais(String(d.confirma || "").replace(/\D/g, ""), String(x.confirma))) {
        await entErrou(db, "entrega_rota", "id", id, 5);
        throw new Erro(400, "os 4 números não conferem, peça de novo ao cliente");
      }
    }
    const r = await db.prepare("UPDATE entrega_rota SET estado='entregue', entregue_em=?, dia=?, sem_codigo=? WHERE id=? AND motoboy=? AND estado='rota' RETURNING id").bind(t, mbHojeAs6(), x.confirma && sem ? 1 : 0, id, eu.motoboy).first();
    if (!r) throw naoEMais();
    await sqlRegistro(db, eu.nome, null, sem && x.confirma ? "motoqueiro entregou sem o código do cliente" : "motoqueiro entregou", { id }).run();
    return meus();
  }
  if (m[2] === "devolver") {
    const r = await db.prepare("DELETE FROM entrega_rota WHERE id=? AND motoboy=? AND estado='pegou' RETURNING id").bind(id, eu.motoboy).first();
    if (!r) throw naoEMais();
    await sqlRegistro(db, eu.nome, null, "motoqueiro devolveu o pedido antes de sair", { id }).run();
    return meus();
  }
  const motivo = String(d.motivo || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!motivo) throw new Erro(400, "diga o que aconteceu");
  const r = await db.prepare("UPDATE entrega_rota SET estado='voltou', motivo=? WHERE id=? AND motoboy=? AND estado='rota' RETURNING id").bind(motivo, id, eu.motoboy).first();
  if (!r) throw naoEMais();
  await sqlRegistro(db, eu.nome, null, "motoqueiro não conseguiu entregar", { id, motivo }).run();
  return meus();
}
// tela da loja (Entregas Motoboy > App dos motoqueiros): quem tem acesso e o que está na rua. Criar e tirar acesso é só do administrador
async function entregadores(db, sessao, metodo, corpo) {
  if (!(await mbPode(db, sessao))) throw new Erro(403, "peça ao administrador para liberar as Entregas Motoboy para você");
  await venderTabela(db);
  await entTabela(db);
  let link = null;
  if (metodo === "POST") {
    const d = await corpo();
    if (d.acao === "soltar") {
      const id = Number(d.id) || 0, r = await db.prepare("UPDATE entrega_rota SET estado='voltou', motivo='a loja tirou do motoqueiro' WHERE id=? AND estado IN ('pegou','rota') RETURNING nome").bind(id).first();
      if (!r) throw new Erro(409, "esse pedido já não está com o motoqueiro");
      await sqlRegistro(db, sessao.nome, null, "tirou a entrega do motoqueiro", { id, motoqueiro: r.nome }).run();
    } else {
      exigirAdmin(sessao);
      const k = entChave(d.motoboy);
      if (!k) throw new Erro(400, "motoqueiro inválido");
      if (d.acao === "convite") {
        const nome = String(d.nome || "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (nome.length < 2) throw new Erro(400, "escreva o nome do motoqueiro");
        link = aleatorioHex(16);
        // acesso novo derruba o antigo: serve para quem esqueceu a senha ou trocou de celular
        await db.batch([
          db.prepare("INSERT INTO entrega_gente (motoboy, nome, convite, convite_ate, criado_em) VALUES (?,?,?,?,?) ON CONFLICT(motoboy) DO UPDATE SET nome=excluded.nome, fone=NULL, email=NULL, senha=NULL, sal=NULL, convite=excluded.convite, convite_ate=excluded.convite_ate, erros=0, trava_ate=0").bind(k, nome, await resumoCodigo(link), Date.now() + ENT_CONVITE, agora()),
          db.prepare("DELETE FROM entrega_sessao WHERE motoboy=?").bind(k),
          sqlRegistro(db, sessao.nome, null, "criou acesso de motoqueiro", { motoqueiro: nome }),
        ]);
      } else if (d.acao === "tirar") {
        await db.batch([
          db.prepare("DELETE FROM entrega_sessao WHERE motoboy=?").bind(k),
          db.prepare("DELETE FROM entrega_gente WHERE motoboy=?").bind(k),
          sqlRegistro(db, sessao.nome, null, "tirou acesso de motoqueiro", { motoqueiro: k.split("@")[0] }),
        ]);
      } else throw new Erro(400, "ação inválida");
    }
  } else if (metodo !== "GET") throw new Erro(404, "endereço não encontrado");
  const atual = mbMais(mbAnterior(), 7), dia = mbHojeAs6();
  const [pix, s1, s2, gente, rota, lib, loja] = await Promise.all([
    lerMeta(db, MB_PIX), lerMeta(db, mbChave(atual)), lerMeta(db, mbChave(mbMais(atual, -7))),
    db.prepare("SELECT motoboy, nome, fone, email, senha IS NOT NULL AS tem, convite_ate FROM entrega_gente").all(),
    db.prepare("SELECT r.id, r.nome, r.estado, r.pegou_em, r.saiu_em, r.entregue_em, r.sem_codigo, r.motivo, v.cliente, v.centavos, t.chegou, t.saiu FROM entrega_rota r JOIN vendas_montadas v ON v.id=r.id LEFT JOIN pedido_entrega p ON p.id=r.id LEFT JOIN entrega_tempo t ON t.codigo=p.codigo WHERE r.estado IN ('pegou','rota') OR (r.estado='voltou' AND r.pegou_em>?) OR (r.estado='entregue' AND r.dia=?) ORDER BY r.pegou_em DESC LIMIT 80").bind(Date.now() - 36 * 3600000, dia).all(),
    mbLib(db, [atual]),
    // pedido que nenhum motoqueiro colocou no celular ainda
    db.prepare("SELECT p.id, v.cliente, v.centavos, t.chegou FROM entrega_tempo t JOIN pedido_entrega p ON p.codigo=t.codigo JOIN vendas_montadas v ON v.id=p.id LEFT JOIN entrega_rota r ON r.id=p.id WHERE t.chegou>? AND v.status<>'cancelada' AND r.id IS NULL ORDER BY t.chegou").bind(Date.now() - 12 * 3600000).all(),
  ]);
  const g = new Map((gente.results || []).map((x) => [x.motoboy, x])), ks = new Set([...Object.keys(pix || {}), ...g.keys()]);
  for (const s of [s1, s2]) for (const por of [s && s.ze, ...Object.values((s && s.zeDias) || {}), ...Object.values((s && s.zeParcial) || {}).map((x) => x.por)]) for (const k of Object.keys(por || {})) ks.add(k);
  const lista = [...ks].map((k) => {
    const x = g.get(k) || {};
    return { motoboy: k, nome: ((pix || {})[k] || {}).nome || x.nome || "", login: k.includes("@") ? k.split("@")[0] : "", fone: x.fone || "", email: x.email || "", acesso: x.tem ? "sim" : x.convite_ate > Date.now() ? "convite" : "" };
  });
  return { ok: true, t: Date.now(), limite: MB_APP.limite, link, lista, loja: loja.results || [], lib: lib[atual], rota: rota.results || [], admin: !!sessao.admin };
}
// quadro Motoqueiros: quem está com entrega nossa também conta como em rota, junto com o que o Zé informa
async function entNoVivo(db, d, t) {
  let l = [];
  try { l = (await db.prepare("SELECT id, motoboy, estado, saiu_em, entregue_em FROM entrega_rota WHERE estado='rota' OR (estado='entregue' AND entregue_em>?)").bind(t - ZV_JANELA).all()).results || []; } catch (e) { if (!entSemTabela(e)) throw e; }
  if (!l.length) return d;
  const r = { ...d, rota: { ...d.rota }, entregas: { ...d.entregas } };
  for (const x of l) {
    if (x.estado === "rota") r.rota[x.motoboy] = (r.rota[x.motoboy] || 0) + 1;
    else r.entregas["app" + x.id] = [x.motoboy, x.entregue_em, x.saiu_em];
  }
  return r;
}

// ------------------------------------------------------------ entrada
const SEGURANCA = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
// v2026.12.31e: o navegador guarda os arquivos do site em vez de perguntar por todos a cada abertura.
// v2027.01.02a: cada arquivo tem o seu código (feito do conteúdo, na publicação: .github/versoes.mjs), então publicar uma tela não faz
// baixar de novo o site inteiro. Só guarda quando o ?v= da página é o do arquivo no ar, para a publicação nova valer na hora
const SITE_ARQUIVOS = {};
function guardaPor(url) {
  const v = url.searchParams.get("v");
  if (v && Object.hasOwn(SITE_ARQUIVOS, url.pathname) && v === SITE_ARQUIVOS[url.pathname]) return "public, max-age=31536000, immutable";
  if (/^\/(pedido-fotos|icones|zxing)\//.test(url.pathname) || url.pathname === "/xlsx.full.min.js") return "public, max-age=86400";
  return "no-cache";
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) {
      if (url.pathname === "/_worker.js") return new Response("não encontrado", { status: 404 });
      const r = await env.ASSETS.fetch(req);
      const h = new Headers(r.headers);
      h.set("Cache-Control", r.ok || r.status === 304 ? guardaPor(url) : "no-cache");
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    }
    try {
      const len = Number(req.headers.get("content-length") || 0);
      if (len > 50 * 1024 * 1024) throw new Erro(413, "arquivo grande demais");
      siteOrigem = url.origin;
      const r = await api(req, env, url);
      // v2026.12.31e: pedido novo do QR Code avisa os computadores, sem segurar a resposta do cliente
      if (r && r._aviso) {
        const aviso = pedidoAvisar(env.DB, env, url.origin, r._aviso).catch(() => {});
        delete r._aviso;
        if (ctx && ctx.waitUntil) ctx.waitUntil(aviso);
      }
      if (r && r._saiu) {
        const aviso = cliSaiu(env.DB, url.origin, r._saiu).catch(() => {});
        delete r._saiu;
        if (ctx && ctx.waitUntil) ctx.waitUntil(aviso);
      }
      if (r && r._mudou) {
        const aviso = cliMudou(env.DB, url.origin, r._mudou).catch(() => {});
        delete r._mudou;
        if (ctx && ctx.waitUntil) ctx.waitUntil(aviso);
      }
      if (r && r._pago) {
        const aviso = pagoAvisar(env.DB, url.origin, r._pago).catch(() => {});
        delete r._pago;
        if (ctx && ctx.waitUntil) ctx.waitUntil(aviso);
      }
      if (r && r._fechou) {
        const aviso = cxaFechou(env, url.origin, r._fechou).catch((e) => console.log("aviso do fechamento:", String((e && e.message) || e).slice(0, 200)));
        delete r._fechou;
        if (ctx && ctx.waitUntil) ctx.waitUntil(aviso);
      }
      const cookie = r && r._cookie;
      if (cookie) delete r._cookie;
      // v2026.12.14v vigia: robô falou com o site e deu certo → marca a hora (sem atrasar a resposta)
      if (url.pathname.startsWith("/api/robo/") && ctx && ctx.waitUntil && env.DB) ctx.waitUntil(vigiaDepoisRobo(env, req.method.toUpperCase(), url.pathname));
      if (ctx && ctx.waitUntil && Date.now() - cxAbChecado >= 5 * 60000) ctx.waitUntil(cxAberturaAuto(env)); // v2026.12.17f abertura sozinha
      if (ctx && ctx.waitUntil && Date.now() - cxLxChecado >= 3 * 60000) ctx.waitUntil(cxAberturaLinx(env)); // v2026.12.29g com quanto o caixa abriu
      if (ctx && ctx.waitUntil && Date.now() - cxaChecado >= 2 * 60000) ctx.waitUntil(cxaAbertura(env, url.origin)); // v2027.01.02f abertura × fechamento
      if (ctx && ctx.waitUntil && Date.now() - dcChecado >= 60000) ctx.waitUntil(dcPorTras(env)); // v2026.12.29o o turno se enche durante o dia
      if (ctx && ctx.waitUntil && Date.now() - estChecado >= 2 * 60000) ctx.waitUntil(estPorTras(env)); // v2026.12.29t estoque sozinho
      if (ctx && ctx.waitUntil && Date.now() - zeLeChecado >= 60000) ctx.waitUntil(zeLerPorTras(env)); // v2026.12.31zb o Zé lido de 15 em 15 min
      if (ctx && ctx.waitUntil && Date.now() - pixVencChecado >= 5 * 60000) ctx.waitUntil(pixVencendo(env, url.origin)); // v2026.12.31x contas que vencem hoje
      if (ctx && ctx.waitUntil && Date.now() - gelChecado >= 60000) ctx.waitUntil(gelarNaHora(env)); // v2026.12.29u "Gelando" marcado à mão
      if (ctx && ctx.waitUntil && Date.now() - igualChecado >= 60000) ctx.waitUntil(igualarPorTras(env)); // v2027.01.01za varredura: ativo no app, ativo na Loja
      if (ctx && ctx.waitUntil && url.pathname !== "/api/ze/vivo" && Date.now() - zvFundo >= 60000) ctx.waitUntil(zvPorTras(env)); // v2026.12.24c
      return new Response(JSON.stringify(r), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SEGURANCA, ...(cookie ? { "Set-Cookie": cookie } : {}) },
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

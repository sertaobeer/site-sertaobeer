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
const ESQUEMA = "2026.12.29v";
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
  for (const col of ["pix_pagar ADD COLUMN tipo TEXT NOT NULL DEFAULT 'pix'", "pix_pagar ADD COLUMN vence TEXT", "pix_pagar ADD COLUMN mensal INTEGER", "pix_pagar ADD COLUMN origem INTEGER", "ligar ADD COLUMN acao TEXT NOT NULL DEFAULT 'ligar'", "ligar ADD COLUMN conferido TEXT"]) {
    try {
      await db.prepare("ALTER TABLE " + col).run();
    } catch (e) {
      if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; // já existe: tudo certo
    }
  }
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
  const s = await db.prepare("SELECT func_id, nome, admin, expira_em FROM sessoes WHERE token=?").bind(token).first();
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
    const f = await db.prepare("SELECT ativo, admin, pin_hash FROM funcionarios WHERE id=?").bind(s.func_id).first();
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
  return { token, nome, admin };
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
// v2026.12.29j: código só da extensão do iFood (Robôs › Ligar em um computador). Vale apenas nas rotas do iFood; o ROBO_TOKEN
// continua valendo. No banco fica só o resumo (SHA-256): o código aparece uma vez, para copiar. Gerar outro desliga o anterior.
const resumoCodigo = async (c) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c)));
async function exigirRoboIfood(db, env, req) {
  const veio = String(req.headers.get("x-robo-token") || "").trim();
  if (/^if-[A-Za-z0-9_-]{40,60}$/.test(veio)) {
    const g = await lerMeta(db, "ext_ifood_codigo");
    if (g && g.resumo && iguais(await resumoCodigo(veio), g.resumo)) return;
  }
  exigirRobo(env, req);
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
async function ifoodPortfolio(db) {
  const d = await lerMeta(db, IFOOD_IDEAL);
  return d && d.ids && d.ids.length ? d : { ids: IFOOD_IDEAL_INICIAL.map((x) => x[0]), itens: IFOOD_IDEAL_INICIAL, em: null };
}
// a leitura do catálogo inteiro pode não ter chegado até o fim: os desativados do portfólio entram com o nome que veio na lista do portfólio
function ifoodCompletar(D, port) {
  if (!D.ifoodTodos) return D;
  const tem = new Set([...D.ifoodTodos.itens, ...((D.ifoodAtivos && D.ifoodAtivos.itens) || [])].map((x) => String(x[0])));
  D.ifoodTodos.itens.push(...(port.itens || []).filter((x) => x[1] && !tem.has(x[0])).map((x) => [x[0], x[1], x[2], false]));
  return D;
}
// nome de cada produto do iFood pelo código, com os do portfólio que ifoodCompletar mostra na tela: tudo que tem chavinha pode ser mudado (v2026.12.30k)
async function ifoodNomes(db) {
  const n = new Map(((await ifoodPortfolio(db)).itens || []).filter((x) => x[1]).map((x) => [String(x[0]), x[1]]));
  for (const m of ["todos", "ativos"]) for (const x of ((await lerIfood(db, m)) || { itens: [] }).itens) n.set(String(x.id), x.nome);
  return n;
}
const IFOOD_PEDACO = 1000; // itens por linha do banco (o D1 limita o tamanho de cada valor)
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
  const pedacos = [];
  for (let i = 0; i < itens.length; i += IFOOD_PEDACO) pedacos.push(itens.slice(i, i + IFOOD_PEDACO));
  const info = { modo, quando: String(dados.quando || "").slice(0, 30) || new Date().toISOString(), recebido: agora(), total: itens.length, ativos: itens.filter((x) => x[3] === 1).length, pedacos: pedacos.length, completo: dados.completo !== false };
  const cmds = [db.prepare("DELETE FROM meta WHERE chave LIKE ?").bind(`ifood_${modo}_%`)];
  pedacos.forEach((p, i) => cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}_${i}`, JSON.stringify(p))));
  cmds.push(db.prepare("INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)").bind(`ifood_${modo}`, JSON.stringify(info)));
  cmds.push(db.prepare("DELETE FROM meta WHERE chave='ifood_erro'"));
  await db.batch(cmds);
  const ligadosIf = itens.filter((x) => x[3] === 1 || (modo === "ativos" && x[3] == null)).map((x) => x[0]);
  await ativadoConferir(db, "ifood", info.quando, ligadosIf);
  // lista pela metade não prova que um produto está desligado
  await ligarConferir(db, "ifood", info.quando, new Set(ligadosIf), modo === "todos" ? new Set(itens.filter((x) => x[3] === 0).map((x) => x[0])) : info.completo ? null : new Set());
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
  const recente = (s) => !!s && Date.now() - msDe(s) < 20 * 60000;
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
  const itens = [];
  for (let i = 0; i < info.pedacos; i++) {
    const p = await db.prepare("SELECT valor FROM meta WHERE chave=?").bind(`ifood_${modo}_${i}`).first();
    if (p) for (const x of JSON.parse(p.valor)) itens.push({ id: x[0], nome: x[1], ean: x[2], ativo: x[3] === 1 ? true : x[3] === 0 ? false : null, preco: x[4] });
  }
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
  const info = await lerMeta(db, "produtos_info");
  const m = await db.prepare("SELECT valor FROM meta WHERE chave='produtos_mensagem'").first();
  const lista = (await lerMeta(db, "produtos_itens")) || [];
  const ativados = await ativadoLista(db);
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
    ...(Array.isArray(x && x[4]) && x[4].length ? [x[4].slice(0, 8).map((y) => String(y).slice(0, 60))] : []), // v2026.12.29u: códigos do mesmo produto no iFood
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
  return { ok: true, ...info };
}
async function desligadosDados(db) {
  const ze = await lerMeta(db, "ze_status");
  if (ze) {
    ze.itens = [];
    for (let i = 0; i < ze.pedacos; i++) ze.itens.push(...((await lerMeta(db, `ze_status_${i}`)) || []));
  }
  const so = (l) => (l ? { quando: l.quando, completo: l.completo, itens: l.itens.map((x) => [x.id, x.nome, x.ean, x.ativo]) } : null);
  // vendas dos últimos 30 turnos, somadas por produto dentro do próprio banco (sem abrir cada turno aqui)
  const d = new Date(Date.now() - 3 * 3600000 - 30 * 86400000).toISOString().slice(0, 10);
  const v = await db
    .prepare(
      "SELECT json_extract(i.value,'$[0]') AS p, SUM(json_extract(i.value,'$[1]')) AS q FROM turnos t, json_each(t.doc,'$.entradas.linx.vendas') v, json_each(v.value,'$.it') i WHERE t.id >= ? GROUP BY p",
    )
    .bind("t-" + d)
    .all();
  const dias = await db.prepare("SELECT COUNT(*) AS n, MIN(id) AS de FROM turnos WHERE id >= ? AND json_type(doc,'$.entradas.linx.vendas')='array'").bind("t-" + d).first();
  return {
    estoque: await lerMeta(db, "estoque_linx"),
    ze,
    ifoodTodos: so(await lerIfood(db, "todos")),
    ifoodAtivos: so(await lerIfood(db, "ativos")),
    vendas: { dias: (dias && dias.n) || 0, de: dias && dias.de ? String(dias.de).slice(2) : null, itens: (v.results || []).map((r) => [r.p, r.q]) },
    gelando: await gelandoLista(db),
    ocultos: (await lerMeta(db, "desligados_ocultos")) || {},
    ativados: await ativadoLista(db),
    pares: (await lerMeta(db, "produtos_pares")) || {},
    nomes: (await lerMeta(db, "produtos_nomes")) || {},
    desativados: await desligadosPeloSite(db),
    ...(await mudarDados(db)),
  };
}
async function desligados(db, env, sessao, metodo, caminho, corpo) {
  if (metodo === "GET" && caminho === "/api/desligados") {
    const port = await ifoodPortfolio(db);
    return { ...ifoodCompletar(await desligadosDados(db), port), portfolioZe: await zvProdutosPortfolio(db, env), portfolioIfood: { ids: port.ids, em: port.em } };
  }
  if (metodo === "POST" && caminho === "/api/desligados/estoque") {
    const dados = await corpo();
    const itens = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 5000).map((x) => [String((x && x[0]) || "").slice(0, 20), String((x && x[1]) || "").slice(0, 80), Number(x && x[2]) || 0, Number(x && x[3]) > 0 ? r2(Number(x[3])) : 0, String((x && x[4]) || "").trim().slice(0, 40)]).filter((x) => x[0] && x[1]);
    if (!itens.length) throw new Erro(400, "a planilha não tem produtos");
    const v = { quando: String(dados.quando || "").slice(0, 19) || agora(), em: agora(), por: sessao.nome, itens };
    await db.batch([sqlMeta(db, "estoque_linx", v), sqlRegistro(db, sessao.nome, null, "estoque do Linx", { produtos: itens.length })]);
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
  if (!lista || !(lista.quando > quando)) cmds.push(sqlMeta(db, "estoque_linx", { quando, em: agora(), por: "Robô do estoque", itens }));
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
  const r = await db
    .prepare("SELECT id, criado_em AS criadoEm, por, status FROM notas_fotos WHERE status IN ('nova','lida','esperando','ilegivel','erro','manual') AND criado_em >= ? ORDER BY id DESC LIMIT 30")
    .bind(limite)
    .all();
  const pa = await produtosAgora(db);
  return { notas: r.results || [], grupo: await lerMeta(db, "notas_grupo"), produtos: pa.info, desligados: await lerMeta(db, "desligados_resumo"), mudar: await mudarFalhas(db), agora: agora() };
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
// robô dos produtos: pega o que está gelando (para achar o par e, na hora, ligar)
async function roboGelarLer(db, env, req) {
  exigirRobo(env, req);
  const limite = new Date(Date.now() - 4 * 86400000).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T");
  const r = await db.prepare("SELECT * FROM gelar WHERE status IN ('gelando','sem_par') AND chave NOT LIKE 'mao:%' AND chegou_em >= ? ORDER BY liga_em LIMIT 400").bind(limite).all();
  const v = await db.prepare("SELECT * FROM gelar_vinculos").all();
  const vinculos = {};
  for (const x of v.results || []) vinculos[x.vkey] = { ze: jsonOu(x.ze, []), ifood: jsonOu(x.ifood, []) };
  return { agora: agora(), modo: await gelarModo(db), itens: (r.results || []).map(linhaGelar), vinculos, nomes: (await lerMeta(db, "produtos_nomes")) || {} };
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
  const r = await db.prepare("SELECT id, nome, ifood FROM gelar WHERE ifood_res='ligar' AND status<>'nao_ligar' AND liga_em >= ? ORDER BY liga_em LIMIT 30").bind(fmtBrasilia(Date.now() - 86400000)).all(); // mais de 1 dia parado: não liga mais sozinho
  const visto = { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) };
  const desliga = extDesliga(visto.versao);
  await db.batch([sqlMeta(db, "gelar_ifood_visto", visto), ...(desliga ? [sqlMeta(db, "ifood_ext_desliga", visto)] : [])]);
  await ligarVencer(db);
  // extensão antiga só sabe LIGAR: pedido de desativar nunca vai para ela
  const lg = await db.prepare(`SELECT id, nome, alvos, acao FROM ligar WHERE app='ifood' AND status IN ('pedido','ligando')${desliga ? "" : " AND acao='ligar'"} ORDER BY id LIMIT 10`).all();
  if ((lg.results || []).length) await db.batch(lg.results.map((x) => db.prepare("UPDATE ligar SET status='ligando', atualizado_em=? WHERE id=?").bind(agora(), x.id)));
  return {
    ok: true,
    pedidos: [
      ...(lg.results || []).map((x) => ({ id: LIGAR_BASE + x.id, nome: x.nome, acao: x.acao, alvos: jsonOu(x.alvos, []) })),
      ...(r.results || []).map((x) => ({ id: x.id, nome: x.nome, alvos: jsonOu(x.ifood, []) })),
    ],
  };
}
async function roboGelarIfoodResultado(db, env, req, dados) {
  await exigirRoboIfood(db, env, req);
  const cmds = [];
  const lista = (Array.isArray(dados.itens) ? dados.itens : []).slice(0, 30);
  const des = new Set();
  if (lista.some((x) => Number(x && x.id) > LIGAR_BASE)) for (const x of (await db.prepare("SELECT id FROM ligar WHERE app='ifood' AND acao='desligar' AND status IN ('pedido','ligando')").all()).results || []) des.add(LIGAR_BASE + x.id);
  for (const x of lista) {
    const id = Number(x.id) || 0;
    if (!id) continue;
    const p = des.has(id) ? "desligado" : "ligado";
    const res = x.ok ? (x.jaEstava ? "já estava " + p : p + " " + agora().slice(11, 16)) : "erro: " + String(x.detalhe || `não consegui ${p === "ligado" ? "ligar" : "desligar"}`).slice(0, 250);
    if (id > LIGAR_BASE) {
      await ligarAchou(db, id - LIGAR_BASE, "ifood", x.achou);
      cmds.push(sqlLigarFim(db, id - LIGAR_BASE, "ifood", !!x.ok, res));
      if (x.ok) cmds.push(...sqlLigarDepois(db, id - LIGAR_BASE, "ifood"));
      continue;
    }
    cmds.push(db.prepare("UPDATE gelar SET ifood_res=?, atualizado_em=? WHERE id=? AND ifood_res='ligar'").bind(res, agora(), id));
  }
  if (cmds.length) await db.batch(cmds);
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
async function ligarConferir(db, app, quando, ligados, desligados) {
  const t = Date.parse(quando);
  if (!t) return;
  const r = await db
    .prepare("SELECT id, acao, alvos FROM ligar WHERE app=? AND status='feito' AND (conferido IS NULL OR conferido='nao') AND atualizado_em BETWEEN ? AND ?")
    .bind(app, fmtBrasilia(t - 86400000), fmtBrasilia(t - ATIVADO_FOLGA))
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
    .prepare("SELECT l.app, json_extract(a.value,'$.id') AS id, l.por, l.acao, l.atualizado_em AS em FROM ligar l, json_each(l.alvos) a WHERE l.status='feito' AND l.atualizado_em >= ? ORDER BY l.id DESC")
    .bind(fmtBrasilia(Date.now() - 7 * 86400000))
    .all();
  const vi = new Set();
  return (r.results || []).filter((x) => !vi.has(x.app + x.id) && vi.add(x.app + x.id) && x.acao === "desligar").map((x) => ({ app: x.app, id: x.id, por: x.por, em: msDe(x.em) }));
}
const ligarLimite = (app) => fmtBrasilia(Date.now() - LIGAR_MIN[app] * 60000);
const sqlLigarFim = (db, id, app, ok, res) => db.prepare("UPDATE ligar SET status=?, res=?, atualizado_em=? WHERE id=? AND app=? AND (status IN ('pedido','ligando') OR (?='feito' AND status='erro' AND res LIKE '%' || ? || '%'))").bind(ok ? "feito" : "erro", String(res || "").slice(0, 300), agora(), id, app, ok ? "feito" : "erro", LIGAR_DEMOROU);
const LIGAR_DEMOROU = "não encontrei o produto no iFood a tempo"; // se a resposta boa chegar depois, ela vale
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
// De qualquer jeito, pedido com mais de 2 horas nunca é ligado.
async function ligarVencer(db) {
  await db.batch(
    ["ze", "ifood"].map((app) =>
      db
        .prepare(
          "UPDATE ligar SET status='erro', res=?1, atualizado_em=?2 WHERE app=?3 AND status IN ('pedido','ligando') AND (criado_em < ?5 OR MAX(criado_em, COALESCE((SELECT MAX(l.atualizado_em) FROM ligar l WHERE l.app=?3 AND (l.status='ligando' OR (l.status IN ('feito','erro') AND l.alvos<>'[]' AND l.res NOT LIKE '%não respondeu%' AND l.res NOT LIKE '%versão 3.1%'))), '')) < ?4)",
        )
        .bind(app === "ze" ? "erro: o robô do Zé não respondeu a tempo" : "erro: o computador da loja não respondeu. O Chrome precisa estar aberto e logado no iFood", agora(), app, ligarLimite(app), fmtBrasilia(Date.now() - 2 * 3600000)),
    ),
  );
  // iFood: a extensão procura cada produto por 1 minuto e meio e conta assim que termina. 4 minutos sem nenhuma notícia: avisa
  await db.batch([db.prepare("UPDATE ligar SET status='erro', res=?1, atualizado_em=?2 WHERE app='ifood' AND status='ligando' AND MAX(atualizado_em, COALESCE((SELECT MAX(l.atualizado_em) FROM ligar l WHERE l.app='ifood' AND l.status IN ('feito','erro') AND l.res NOT LIKE '%não respondeu%' AND l.res NOT LIKE '%a tempo%'), '')) < ?3").bind("erro: " + LIGAR_DEMOROU, agora(), fmtBrasilia(Date.now() - 4 * 60000))]);
}
async function ligarLista(db) {
  await ligarVencer(db);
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
  if (metodo === "GET") return ligarDados(db);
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
// põe na fila e chama quem faz. acao: 'ligar' ou 'desligar'
async function ligarCriar(db, env, sessao, d, acao) {
  const faz = acao === "ligar" ? "ligar" : "desativar";
  // um produto, ou vários de uma vez (lote do "Ativar todos").
  // o nome vem da última leitura de cada app, pelo código: o que está escrito na tela não é usado para ligar
  const lote = (Array.isArray(d.lote) ? d.lote : [d]).slice(0, 150).filter((x) => x && typeof x === "object");
  const limpos = (x, app) => [...new Set((Array.isArray(x[app]) ? x[app] : []).map((y) => String(y).slice(0, 60)))].slice(0, 8);
  const nomes = { ze: new Map(), ifood: new Map() };
  if (lote.some((x) => limpos(x, "ze").length)) {
    const z = await lerMeta(db, "ze_status");
    for (let i = 0; z && i < z.pedacos; i++) for (const x of (await lerMeta(db, `ze_status_${i}`)) || []) nomes.ze.set(String(x[0]), x[1]);
  }
  if (lote.some((x) => limpos(x, "ifood").length)) nomes.ifood = await ifoodNomes(db);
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
  const todos = await ligarLista(db);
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
  if (acao === "desligar" && novos.some((p) => p.app === "ifood") && !(await lerMeta(db, "ifood_ext_desliga")))
    for (let i = novos.length - 1; i >= 0; i--) if (novos[i].app === "ifood") falta.push({ ...novos.splice(i, 1)[0], res: "erro: falta atualizar a extensão do iFood no computador da loja (versão 3.1)" });
  // pedido novo resolve o aviso antigo do mesmo produto
  const mexe = new Set([...novos, ...falta].flatMap((p) => p.alvos.map((y) => chaveAlvo(p.app, y))));
  const velhos = todos.filter((x) => (x.status === "erro" || (x.status === "feito" && x.conferido === "nao")) && (x.id === Number(d.resolve) || x.alvos.some((y) => mexe.has(chaveAlvo(x.app, y)))));
  const hora = agora();
  await db.batch([
    ...velhos.map((x) => db.prepare("UPDATE ligar SET status='resolvido' WHERE id=?").bind(x.id)),
    ...[...novos, ...falta].map((p) => // duas pessoas tocando no mesmo produto ao mesmo tempo: só o primeiro pedido entra (v2026.12.29zr)
      db.prepare("INSERT INTO ligar (criado_em, por, nome, app, alvos, status, res, atualizado_em, acao) SELECT ?1,?2,?3,?4,?5,?6,?7,?1,?8 WHERE ?6='erro' OR NOT EXISTS (SELECT 1 FROM ligar l, json_each(l.alvos) a, json_each(?5) n WHERE l.app=?4 AND l.status IN ('pedido','ligando') AND COALESCE(NULLIF(json_extract(a.value,'$.id'),''),json_extract(a.value,'$.nome'))=COALESCE(NULLIF(json_extract(n.value,'$.id'),''),json_extract(n.value,'$.nome')))").bind(hora, sessao.nome, p.nome, p.app, JSON.stringify(p.alvos), p.res ? "erro" : "pedido", p.res || null, acao)),
    d.lote
      ? sqlRegistro(db, sessao.nome, null, "mandou ligar todos os produtos", { ze: nZe, ifood: novos.length - nZe })
      : sqlRegistro(db, sessao.nome, null, acao === "ligar" ? "mandou ligar produto" : "mandou desativar produto", { nome: (novos[0] || falta[0]).nome, onde: [...novos, ...falta.filter((p) => p.alvos.length)].map((p) => (p.app === "ze" ? "Zé" : "iFood")).join(" e ") }),
  ]);
  // já tem rodada chamada que ainda não pegou a fila: ela leva estes juntos (se escapar, o fim da rodada chama outra)
  if (nZe && !abertos.some((x) => x.app === "ze" && x.status === "pedido" && Date.now() - msDe(x.criadoEm) < 5 * 60000)) {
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
async function mudarDados(db) {
  return { pedidos: await ligarLista(db), atual: await atualVer(db), loja: await lojaVista(db), extDesliga: !!(await lerMeta(db, "ifood_ext_desliga")), agora: agora() };
}
async function mudarApi(db, env, sessao, metodo, caminho, corpo) {
  if (metodo === "GET" && caminho === "/api/mudar-produtos/lista") {
    const ze = await lerMeta(db, "ze_status");
    const itens = [];
    for (let i = 0; ze && i < ze.pedacos; i++) itens.push(...((await lerMeta(db, `ze_status_${i}`)) || []));
    const so = (l) => (l ? { quando: l.quando, completo: l.completo, itens: l.itens.map((x) => [x.id, x.nome, x.ean, x.ativo]) } : null);
    return {
      ze: ze && { quando: ze.quando, itens },
      ifoodTodos: so(await lerIfood(db, "todos")),
      ifoodAtivos: so(await lerIfood(db, "ativos")),
      pares: (await lerMeta(db, "produtos_pares")) || {},
      ativados: await ativadoLista(db),
      ...(await mudarDados(db)),
    };
  }
  if (metodo === "POST" && caminho === "/api/mudar-produtos/atualizar") {
    await atualPedir(db, env, sessao);
    return { ok: true, ...(await mudarDados(db)) };
  }
  if (caminho !== "/api/mudar-produtos") throw new Erro(404, "rota não encontrada");
  if (metodo === "GET") return mudarDados(db);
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
    return { ok: true, ...(await mudarDados(db)) };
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
  if (en.length && !d.acao) return { ok: true, nomes: (await lerMeta(db, "produtos_nomes")) || {}, ...(await mudarDados(db)) };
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
  return { ok: true, ...(en.length ? { nomes: (await lerMeta(db, "produtos_nomes")) || {} } : {}), ...(await mudarDados(db)) };
}
// quantos pedidos não deram certo e ninguém resolveu (aviso do "O que falta hoje")
async function mudarFalhas(db) {
  const r = await db.prepare("SELECT COUNT(DISTINCT nome) AS n FROM ligar WHERE criado_em >= ? AND (status='erro' OR (status='feito' AND conferido='nao'))").bind(fmtBrasilia(Date.now() - 86400000)).first();
  return (r && r.n) || 0;
}
// robô dos produtos (MODO=ligar): pega o que é para ligar no Zé e devolve o que fez
async function roboLigar(db, env, req, metodo, corpo) {
  exigirRobo(env, req);
  if (metodo === "GET") {
    await ligarVencer(db);
    // robô antigo só sabe LIGAR: pedido de desativar só vai para quem diz que sabe desligar
    const sabe = new URL(req.url).searchParams.get("desliga") === "1";
    const r = await db.prepare(`SELECT id, nome, alvos, acao FROM ligar WHERE app='ze' AND status IN ('pedido','ligando')${sabe ? "" : " AND acao='ligar'"} ORDER BY id LIMIT 30`).all();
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
  if (resta) await chamarRobo(env, "ligar.yml", {}).catch(() => {});
  return { ok: true };
}
// v2026.12.29u: "Gelando" marcado à mão na tela "Desligados com estoque" (chave 'mao:código'). A pessoa escolhe 3, 5 ou 8 horas
// e, na hora, gelarNaHora põe o produto na mesma fila do botão Ativar. O robô das notas não mexe nestas linhas.
const GELAR_OPCOES = [3, 5, 8];
async function gelandoLista(db) {
  const r = await db
    .prepare("SELECT id, nome, ean, liga_em, status, CASE WHEN chave LIKE 'mao:%' THEN 1 ELSE 0 END AS mao, ze, ifood, ze_res, por FROM gelar WHERE status IN ('gelando','sem_par') AND (chave NOT LIKE 'mao:%' OR liga_em >= ?) ORDER BY liga_em DESC LIMIT 400")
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
    if (nZe)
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
  for (const r of l.results || []) {
    let d = null;
    try {
      d = JSON.parse(r.doc);
    } catch (e) {}
    const e = (d && d.entradas) || {};
    const g = e.gaveta || {};
    if (g.contagem == null) continue;
    const ops = (e.linx && e.linx.operadores) || [];
    return { id: r.id, contado: Number(g.contagem), por: (e.caixaFechadoPor && e.caixaFechadoPor.por) || (ops.length ? ops[ops.length - 1].operador : "") || "" };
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
async function vigiaApi(db, env, sessao, metodo, caminho, corpo) {
  exigirAdmin(sessao);
  if (metodo === "GET" && caminho === "/api/vigia") {
    const est = (await vigiaChecar(db, env)) || (await vigiaEstado(db));
    const av = (await lerMeta(db, "vigia_aviso")) || {};
    return { ...est, whats: { ligado: vigiaWhatsLigado(env), ultimoEnvio: av.ultimoEnvio || null, erro: av.erro || null, erroEm: av.erroEm || null } };
  }
  if (metodo === "POST" && caminho === "/api/vigia/codigo-ifood") { // v2026.12.29j (vigiaApi já exige administrador)
    const codigo = "if-" + tokenNovo();
    const g = { resumo: await resumoCodigo(codigo), em: agora(), por: sessao.nome };
    await db.batch([sqlMeta(db, "ext_ifood_codigo", g), sqlRegistro(db, sessao.nome, null, "gerou código da extensão do iFood", {})]);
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
        if (p) vistos.set(p.n, p);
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
  return { dia, lidos, exemploData, periodo: period, cookies: cookies.length, diag, diagPag, tipos, desconhecidos, pedidos, total: pedidos.length, entregues: pedidos.filter((p) => p.st === "Entregue").length, buscadoEm: agora() };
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
  await exigirRoboIfood(db, env, req);
  const pedido = await lerMeta(db, "ifoodped_pedido");
  // a extensão está viva? (no máximo 1 gravação a cada 5 min)
  const visto = await lerMeta(db, "ifoodped_visto");
  if (!visto || Date.now() - msDe(visto.em) > 5 * 60000) await db.batch([sqlMeta(db, "ifoodped_visto", { em: agora(), versao: String(req.headers.get("x-extensao") || "").slice(0, 20) })]);
  // v2026.12.29u: extensão 3.1 pergunta aqui a cada 30 s; assim o ligar/desligar começa logo, sem esperar os 5 min
  const lg = extDesliga(req.headers.get("x-extensao")) && (await db.prepare("SELECT id FROM ligar WHERE status='pedido' AND app='ifood' LIMIT 1").first());
  const at = extDesliga(req.headers.get("x-extensao"), 3) ? await atualAberto(db) : null;
  const produtos = !!at && at.ifood === "pedido" && (await atualPassa(db, at, { ifood: "lendo" }));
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
    // iFood: deixa o pedido; a extensão pega na próxima pergunta. Nunca passa na frente de quem apertou o botão.
    const ped = pedidoCru ? JSON.parse(pedidoCru.valor) : null;
    // v2026.12.29zs: a última leitura dos pedidos falhou e, depois disso, a extensão leu os produtos: o iFood voltou, não espera os 15 min
    const at = e.ifood && e.ifood.erro && e.ifood.tentou ? await lerMeta(db, "ifood_ativos") : null;
    const voltou = !!at && msDe(at.recebido) > msDe(e.ifood.tentou);
    const viva = visto && t - msDe(visto.em) < 7 * 60000 && parseInt(visto.versao, 10) >= 3;
    const estIf = await lerMeta(db, "ifoodped_estado");
    const doBotao = ped && !ped.auto && !ped.cancelado && !(estIf && estIf.pedidoEm === ped.em) && t - msDe(ped.em) < 15 * 60000;
    if (viva && !doBotao && (voltou || passou(e.ifood)) && !(ped && ped.auto && t - msDe(ped.em) < 5 * 60000)) {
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
  if (metodo === "POST" && caminho.startsWith("/api/robo/vender/")) return venderPrograma(db, req, caminho, await corpo()); // v2026.12.29zf programinha do caixa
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

  if (caminho === "/api/eu") return { nome: sessao.nome, admin: sessao.admin };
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
  if (metodo === "GET" && caminho === "/api/vendas/vivo") { exigirAdmin(sessao); return vendasVivo(db, env, url); } // v2026.12.24e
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
  if (caminho === "/api/vender" || caminho.startsWith("/api/vender/")) return venderApi(db, sessao, metodo, caminho, corpo); // v2026.12.29zd
  if (caminho === "/api/pix" || caminho.startsWith("/api/pix/")) return pixApi(db, env, sessao, metodo, caminho, url, corpo); // v2026.12.24a
  if (caminho === "/api/devolucoes" || caminho.startsWith("/api/devolucoes/")) return devolucoes(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/vasilhames" || caminho.startsWith("/api/vasilhames/")) return vasilhames(db, sessao, metodo, caminho, url, corpo);
  if (caminho === "/api/motoboys" || caminho.startsWith("/api/motoboys/")) return motoboys(db, env, sessao, metodo, caminho, corpo);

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
    if (await db.prepare("SELECT 1 AS x FROM funcionarios WHERE nome=? COLLATE NOCASE").bind(nome).first())
      throw new Erro(400, "já existe um funcionário com esse nome");
    const adm = dados.admin ? 1 : 0;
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
      const e = await estado(db, String(url.searchParams.get("desde") || ""));
      e.eu = { id: sessao.id, nome: sessao.nome, semSenha: sessao.semSenha };
      if (sessao.admin) e.senhaPedidos = Object.values((await lerMeta(db, "senha_pedidos")) || {}).map((p) => p.nome);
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
  return gravarTurno(db, tid, linha, doc, [...filaZe, reg]);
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
function mbSaida(doc) {
  const grupos = mbGrupos(doc.segunda);
  const incompleta = doc.liberacao == null || !doc.ze;
  return { ...doc, ze: doc.ze || {}, ifood: doc.ifood || {}, grupos, incompleta, faltaDias: grupos || incompleta ? mbDias(doc.segunda).filter((d) => !(doc.zeDias || {})[d]) : [] };
}
const MB_META = `query sellerKpis($filters: KpiFilterInput) { kpis(filters: $filters) { general {
  tenMinutesDeliveryReleaseRate { value operationalIncentive { kpiLevels { target } } } } } }`;
async function mbLerMeta(env, seg) {
  const r = await zvChamar(env, MB_META, { filters: { granularity: "WEEK", referenceDate: mbMais(seg, 2) + "T00:00:00-03:00", includeOperationalIncentive: true } });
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
async function motoboys(db, env, sessao, metodo, caminho, corpo) {
  exigirAdmin(sessao);
  if (metodo === "GET" && caminho === "/api/motoboys") {
    const r = await db.prepare("SELECT valor FROM meta WHERE chave LIKE 'motoboys_%' ORDER BY chave DESC LIMIT 26").all();
    const semanas = r.results.map((x) => { try { return JSON.parse(x.valor); } catch { return null; } }).filter(Boolean);
    // a semana anterior sempre aparece, e também as 3 antes dela que não tenham chegado
    const anterior = mbAnterior();
    for (let i = 0; i < 4; i++) {
      const segunda = mbMais(anterior, -7 * i);
      if (!semanas.some((s) => s.segunda === segunda)) semanas.push({ segunda, numero: mbNumero(segunda) });
    }
    semanas.sort((x, y) => (x.segunda < y.segunda ? 1 : -1));
    return { semanas: semanas.map(mbSaida), anterior, extra: MB_EXTRA, pix: (await lerMeta(db, MB_PIX)) || {} };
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
    await db.batch([sqlMeta(db, MB_PIX, pix), sqlRegistro(db, sessao.nome, null, chave ? "entregas motoboy: Pix cadastrado" : "entregas motoboy: Pix retirado", { motoboy: k })]);
    return { ok: true, pix };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/importar") {
    const doc = await mbGravarZe(db, await corpo(), "arquivo importado", sessao.nome);
    return { ok: true, semana: mbSaida(doc) };
  }
  if (metodo === "POST" && caminho === "/api/motoboys/dia") {
    const d = await corpo();
    const seg = mbSegunda(d.segunda);
    const dia = String(d.dia || "");
    if (!mbDias(seg).includes(dia)) throw new Erro(400, "dia inválido");
    if (dia >= mbHojeAs6()) throw new Erro(400, "esse dia ainda não terminou");
    const lido = await mbLerDia(env, dia);
    const ant = (await lerMeta(db, mbChave(seg))) || { segunda: seg, numero: mbNumero(seg) };
    const doc = { ...ant, zeDias: { ...ant.zeDias, [dia]: lido } };
    await db.batch([sqlMeta(db, mbChave(seg), doc)]);
    return { ok: true, semana: mbSaida(doc) };
  }
  // com os 7 dias lidos: soma as entregas e lê se a semana bateu a meta
  if (metodo === "POST" && caminho === "/api/motoboys/fechar") {
    const seg = mbSegunda((await corpo()).segunda);
    const ant = await lerMeta(db, mbChave(seg));
    if (!ant || mbSaida(ant).faltaDias.length) throw new Erro(400, "ainda falta ler algum dia da semana");
    const motoboysZe = {};
    for (const d of mbDias(seg)) for (const [k, n] of Object.entries((ant.zeDias || {})[d] || {})) motoboysZe[k] = (motoboysZe[k] || 0) + n;
    const m = await mbLerMeta(env, seg);
    const doc = await mbGravarZe(db, { segunda: seg, numero: mbNumero(seg), liberacao: m.valor, meta: m.meta ?? 82, motoboys: motoboysZe }, "site (Seu Zé)", sessao.nome);
    return { ok: true, semana: mbSaida(doc) };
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
    return { ok: true, semana: mbSaida(doc) };
  }
  throw new Erro(404, "endereço não encontrado");
}

// ------------------------------------------------------------ v2026.12.24c: motoqueiros em rota e metas do Zé, ao vivo no painel
// Só LÊ, com o mesmo login do "Buscar pedidos agora" (ZE_USUARIO e ZE_SENHA) e as mesmas consultas do portal Seu Zé.
// v2026.12.28r: "na loja" = quem está em rota agora ou entregou pedido do Zé nos últimos 30 minutos. A hora da entrega vem do
// detalhe de cada pedido (statusHistories), porque a lista só traz a hora em que o cliente pediu. Lê no máximo 1 vez por minuto com o painel aberto e a cada 3 min no resto do tempo; as metas, a cada 20 min.
const ZV_CHAVE = "ze_vivo";
const ZV_JANELA = 30 * 60000;
const ZV_PEDIDOS_MS = 2 * 3600000; // olha os pedidos feitos nas últimas 2 horas (a entrega mais demorada vista levou 26 min)
const ZV_LISTA = `query sellerOrderHistory($pagination: PaginationInput! $period: PeriodInput!) {
  orderHistory(pagination: $pagination period: $period) { number status courierEmail delivery { type } } }`;
const zvMs = (x) => {
  const s = String(x || "");
  return Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s + "Z"); // o Zé manda a hora em UTC, às vezes sem dizer
};
// pedidos entregues por motoqueiro há pouco: { número: [login, hora da entrega] }. O detalhe de cada pedido é lido uma vez só.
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
          const h = ((r.sellerOrderDetail || {}).statusHistories || []).filter((x) => x.status === "DELIVERED").map((x) => zvMs(x.date)).filter(Number.isFinite);
          if (h.length) out[num] = [q, Math.max(...h)];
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
let zpRodando = null;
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
  if (!zpRodando) zpRodando = zpLer(db, env, d).finally(() => (zpRodando = null));
  // o Zé demorando não segura a tela: ela abre com a última lista
  return sai(await Promise.race([zpRodando.catch(() => d), new Promise((ok) => setTimeout(() => ok(d), 8000))]));
}
let zvSessao = null, // login do Zé, só na memória do servidor (não vai para o banco)
  zvRodando = null,
  zvFundo = 0;
let zvEntrando = null; // motoqueiros e vendas pedem ao mesmo tempo: um login só
function zvEntrar(env) {
  if (!zvEntrando)
    zvEntrando = (async () => {
      const cookies = [];
      const l = await zeChamar(ZE_LOGIN, { username: String(env.ZE_USUARIO).trim(), password: String(env.ZE_SENHA).trim() }, null, cookies);
      const token = l.login && l.login.accessToken;
      if (!token) throw new Erro(502, "o Seu Zé não aceitou o login guardado no Cloudflare");
      cookies.push("seu_ze_access_token=" + token);
      zvSessao = { token, cookies, em: Date.now() };
    })().finally(() => (zvEntrando = null));
  return zvEntrando;
}
async function zvChamar(env, query, variaveis) {
  for (let vez = 0; ; vez++) {
    const nova = !zvSessao || Date.now() - zvSessao.em > 20 * 60000;
    if (nova) await zvEntrar(env);
    const sessao = zvSessao;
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
    const abertos = (await zvChamar(env, ZV_ABERTOS, {})).activeOrders || [];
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
const zvLigado = (env) => !!(String(env.ZE_USUARIO || "").trim() && String(env.ZE_SENHA || "").trim());
function zvUmaVez(db, env, idadeMs) {
  if (!zvRodando) zvRodando = zvAtualizar(db, env, idadeMs).finally(() => (zvRodando = null));
  return zvRodando;
}
// GET /api/ze/vivo (qualquer pessoa logada: não tem valor de venda)
async function zeVivo(db, env) {
  if (!zvLigado(env)) return { ligado: false };
  const d = await zvUmaVez(db, env, 55000);
  const t = Date.now();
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
    erro: d.erro || null,
    agora: velho ? [] : Object.keys(d.rota || {}),
    loja: velho ? [] : loja.map((q) => ({ q, nome: nomeDe(q) })),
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
const VV_ANDAMENTO = ["POC_ACCEPTED", "POC_PICKED_UP", "DM_ACCEPTED", "DM_PICKED_UP", "DM_EN_ROUTE", "PENDING"].map((k) => ZE_SITUACAO[k]);
let vvRodando = null;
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
// GET /api/vendas/vivo?dia=AAAA-MM-DD&ifood=<última leitura que a tela já tem> (só administrador)
async function vendasVivo(db, env, url) {
  const dia = String(url.searchParams.get("dia") || "");
  const dif = (msDe(agora().slice(0, 10) + "T12:00:00") - msDe(dia + "T12:00:00")) / 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || !(dif >= 0 && dif <= 1)) throw new Erro(400, "dia inválido");
  if (zvLigado(env) && !vvRodando) vvRodando = vvLerZe(db, env, dia).finally(() => (vvRodando = null));
  const [ze, lista, pedido, visto, estado] = await Promise.all([zvLigado(env) ? vvRodando : null, lerMeta(db, IV_CHAVE), lerMeta(db, "ifoodped_pedido"), lerMeta(db, "ifoodped_visto"), lerMeta(db, "ifoodped_estado")]);
  const t = Date.now();
  const vivo = !!visto && t - msDe(visto.em) < 7 * 60000;
  // v2026.12.29i: pedido de botão que ainda está sendo atendido não é trocado (antes, depois de 5 min o painel apagava o pedido da equipe)
  const doBotao = pedido && !pedido.auto && !pedido.cancelado && !(estado && estado.pedidoEm === pedido.em) && t - msDe(pedido.em) < 15 * 60000;
  if (vivo && !doBotao && (!pedido || t - msDe(pedido.em) >= IV_CADA)) await sqlMeta(db, "ifoodped_pedido", { em: agora(), por: "painel", dia, auto: true }).run();
  const l = lista && lista.dia === dia ? lista : null;
  return {
    ze: ze && ze.dia === dia ? { em: ze.em || null, n: ze.n, ret: ze.ret, total: ze.total, andamento: ze.andamento, erro: ze.erro || null } : null,
    ifood: {
      vivo,
      visto: visto ? msDe(visto.em) : null,
      erro: estado && estado.erro && (!l || msDe(estado.em) > l.em) ? estado.erro : null,
      em: l ? l.em : null,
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
    await zvUmaVez(env.DB, env, 3 * 60000 - 5000);
  } catch (_) {}
}

// ------------------------------------------------------------ Vender (v2026.12.29zd), monta a venda e manda ao caixa
// Usam: administrador e os caixas marcados em "Quem pode vender" (meta vender_quem, lista de ids). Sem lista salva, valem os nomes que o Tálisson deu.
// Monta a venda (balcão ou iFood) com os produtos e preços lidos do Linx. O programinha do caixa registra o pedido na aba Delivery;
// nunca finaliza venda, quem dá baixa é a equipe. O preço é sempre o do servidor; "chave" evita gravar a mesma venda 2 vezes.
const VENDER_FORMAS = { balcao: ["Dinheiro", "Débito", "Crédito", "Pix"], ifood: ["Pago no app", "Dinheiro", "Débito", "Crédito", "Pix"] };
const VENDER_CAIXAS = /^(th?all?es|juliana|moacir)\b/;
const venderPode = (quem, f) => !!f.admin || (Array.isArray(quem) ? quem.includes(f.id) : VENDER_CAIXAS.test(String(f.nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase()));
const venderReais = (c) => (c / 100).toFixed(2).replace(".", ",");
// v2026.12.29zl: quem vende pode mudar o preço de cada unidade em até 70 centavos (Tálisson, 29/12). Item = [código, nome, quantidade, preço do Linx, ajuste em centavos]
const VENDER_AJUSTE = 70;
const venderAjustes = (itens) => itens.reduce((s, x) => { const a = (x[4] || 0) * x[2]; if (a < 0) s.desconto -= a; else s.acrescimo += a; return s; }, { desconto: 0, acrescimo: 0 });
let venderTabelaOk = false;
async function venderTabela(db) {
  if (venderTabelaOk) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS vendas_montadas (id INTEGER PRIMARY KEY AUTOINCREMENT, chave TEXT UNIQUE NOT NULL, criado_em TEXT, por TEXT, tipo TEXT NOT NULL, pedido TEXT, forma TEXT NOT NULL, itens TEXT NOT NULL, centavos INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'esperando', mudou_em TEXT, mudou_por TEXT)").run();
  // v2026.12.29zf: envio ao Linx. '' = não enviada, fila, montando, registrada, erro
  for (const col of ["envio TEXT NOT NULL DEFAULT ''", "envio_ms INTEGER NOT NULL DEFAULT 0", "envio_det TEXT", "recebido INTEGER NOT NULL DEFAULT 0", "envio_pct INTEGER NOT NULL DEFAULT 0", "envio_passo TEXT"]) {
    try { await db.prepare("ALTER TABLE vendas_montadas ADD COLUMN " + col).run(); } catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
  }
  await db.prepare("CREATE INDEX IF NOT EXISTS vendas_envio ON vendas_montadas(envio)").run();
  venderTabelaOk = true;
}
// Programinha no computador do caixa: pega um pedido por vez e só REGISTRA (guarda na aba Delivery). Quem dá baixa é a equipe.
// Pedido que ninguém pegou em 5 min vence, para não ser montado depois de já lançado à mão. O que começou a ser montado nunca volta sozinho para a fila.
const VENDER_VENCE = 5 * 60000, VENDER_MONTA = 6 * 60000;
async function venderVencer(db) {
  const t = Date.now();
  await db.batch([
    db.prepare("UPDATE vendas_montadas SET envio='erro', envio_det='O computador do caixa não pegou o pedido em 5 minutos.' WHERE envio='fila' AND envio_ms<?").bind(t - VENDER_VENCE),
    db.prepare("UPDATE vendas_montadas SET envio='erro', envio_det='O programinha não respondeu. Veja na aba Delivery do Linx se o pedido já está lá antes de enviar de novo.' WHERE envio='montando' AND envio_ms<?").bind(t - VENDER_MONTA),
  ]);
}
async function venderPrograma(db, req, caminho, d) {
  const g = await lerMeta(db, "vender_pc"), veio = String(req.headers.get("x-vender-codigo") || "").trim().toUpperCase();
  if (!g || !g.resumo || !/^[A-Z2-9]{12}$/.test(veio) || !iguais(await resumoCodigo(veio), g.resumo)) throw new Erro(401, "código do programinha inválido");
  await venderTabela(db);
  if (caminho === "/api/robo/vender/pegar") {
    const visto = (await lerMeta(db, "vender_visto")) || 0;
    if (Date.now() - visto > 45000) await db.batch([sqlMeta(db, "vender_visto", Date.now())]);
    const versao = Math.round(Number(d.versao) * 10) / 10 || 0;
    if (versao !== (await lerMeta(db, "vender_versao"))) await db.batch([sqlMeta(db, "vender_versao", versao)]);
    await venderVencer(db);
    const v = await db.prepare("UPDATE vendas_montadas SET envio='montando', envio_ms=?, envio_det=NULL, envio_pct=10, envio_passo=NULL WHERE id=(SELECT id FROM vendas_montadas WHERE envio='fila' AND status='esperando' ORDER BY envio_ms LIMIT 1) AND envio='fila' RETURNING *").bind(Date.now()).first();
    if (!v) return { venda: null };
    const puro = (s) => String(s).normalize("NFD").replace(/[^\x20-\x7e]/g, "");
    // o desconto vai no campo Desconto $ do Linx; acréscimo não tem campo nessa janela, vai como recado para a hora da baixa
    const itens = JSON.parse(v.itens), aj = venderAjustes(itens);
    return { venda: { id: v.id, tipo: v.tipo, obs: puro(`${aj.acrescimo ? "ACRESCIMO " + venderReais(aj.acrescimo) + " NA BAIXA - " : ""}${v.tipo === "ifood" ? "iFood " + v.pedido : "Balcao"} - ${v.forma}${v.recebido ? ` ${venderReais(v.recebido)} troco ${venderReais(v.recebido - v.centavos)}` : ""} - site ${v.id}`), nome: v.tipo === "ifood" ? "IFOOD " + v.pedido : "BALCAO", centavos: v.centavos - aj.acrescimo, itens: itens.map((x) => ({ cod: x[0], nome: puro(x[1]), q: x[2], desc: Math.max(0, -(x[4] || 0)) })) } };
  }
  // v2026.12.29zl: barrinha do Vender. Só anda para a frente, porque os avisos podem chegar fora de ordem
  if (caminho === "/api/robo/vender/andamento") {
    const pct = Math.round(Number(d.pct));
    if (!(pct >= 0 && pct <= 99)) throw new Erro(400, "andamento inválido");
    await db.prepare("UPDATE vendas_montadas SET envio_pct=?, envio_passo=? WHERE id=? AND envio='montando' AND envio_pct<?").bind(pct, String(d.passo || "").slice(0, 60), Number(d.id), pct).run();
    return { ok: true };
  }
  if (caminho === "/api/robo/vender/resultado") {
    const id = Number(d.id), ok = d.registrada === true;
    const det = String(d.det || "").slice(0, 300);
    const r = await db.prepare("UPDATE vendas_montadas SET envio=?, envio_det=?, envio_ms=? WHERE id=? AND envio IN ('montando','erro') RETURNING id").bind(ok ? "registrada" : "erro", det || null, Date.now(), id).first();
    await db.batch([sqlMeta(db, "vender_relatorio", { em: agora(), id, texto: String(d.relatorio || "").slice(0, 60000) })]);
    return { ok: !!r };
  }
  throw new Erro(404, "não encontrado");
}
async function venderApi(db, sessao, metodo, caminho, corpo) {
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
  const ler = (v) => ({ ...v, itens: JSON.parse(v.itens) });
  const pcLigado = async () => Date.now() - ((await lerMeta(db, "vender_visto")) || 0) < 120000;
  if (metodo === "POST" && caminho === "/api/vender/ligar-pc") {
    exigirAdmin(sessao);
    const a = crypto.getRandomValues(new Uint8Array(12)), letras = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const codigo = [...a].map((x) => letras[x % 32]).join("");
    await db.batch([sqlMeta(db, "vender_pc", { resumo: await resumoCodigo(codigo), em: agora() }), sqlMeta(db, "vender_visto", 0), sqlRegistro(db, sessao.nome, null, "gerou código do programinha do Vender", {})]);
    return { codigo };
  }
  if (metodo === "GET" && caminho === "/api/vender/relatorio") { exigirAdmin(sessao); return { relatorio: await lerMeta(db, "vender_relatorio") }; }
  const mV = /^\/api\/vender\/(\d+)$/.exec(caminho);
  if (metodo === "GET" && mV) {
    await venderVencer(db);
    const v = await db.prepare("SELECT id, tipo, pedido, forma, itens, centavos, recebido, envio, envio_det, envio_pct, envio_passo, status FROM vendas_montadas WHERE id=?").bind(Number(mV[1])).first();
    if (!v) throw new Erro(404, "venda não encontrada");
    return { venda: ler(v) };
  }
  const mE = /^\/api\/vender\/(\d+)\/enviar$/.exec(caminho);
  if (metodo === "POST" && mE) {
    if (!(await pcLigado())) throw new Erro(409, "o programinha do caixa está desligado, abra ele no computador do caixa");
    const antes = await db.prepare("SELECT itens FROM vendas_montadas WHERE id=?").bind(Number(mE[1])).first();
    if (antes && venderAjustes(JSON.parse(antes.itens)).desconto && ((await lerMeta(db, "vender_versao")) || 0) < 7) throw new Erro(409, "para lançar com desconto, abra a versão 7.0 do programinha no computador do caixa");
    const v = await db.prepare("UPDATE vendas_montadas SET envio='fila', envio_ms=?, envio_det=NULL, envio_pct=0, envio_passo=NULL WHERE id=? AND status='esperando' AND envio IN ('','erro') RETURNING *").bind(Date.now(), Number(mE[1])).first();
    if (!v) throw new Erro(409, "esse pedido já foi enviado ou saiu da lista");
    return { ok: true, venda: ler(v) };
  }
  if (metodo === "GET" && caminho === "/api/vender") {
    const e = (await lerMeta(db, "estoque_linx")) || {};
    await venderVencer(db);
    const l = await db.prepare("SELECT id, criado_em, por, tipo, pedido, forma, itens, centavos, recebido, envio, envio_det FROM vendas_montadas WHERE status='esperando' ORDER BY id DESC LIMIT 50").all();
    return { pc: await pcLigado(), temPc: !!(await lerMeta(db, "vender_pc")), versaoPc: (await lerMeta(db, "vender_versao")) || 0, quando: e.quando || null, produtos: (e.itens || []).map((x) => [x[0], x[1], x[2], x[3] || null]), esperando: (l.results || []).map(ler) };
  }
  if (metodo === "POST" && caminho === "/api/vender") {
    const d = await corpo();
    const chave = String(d.chave || "");
    if (!/^[\w-]{16,60}$/.test(chave)) throw new Erro(400, "venda inválida, abra a tela de novo");
    const ja = await db.prepare("SELECT * FROM vendas_montadas WHERE chave=?").bind(chave).first();
    if (ja) return { ok: true, venda: ler(ja) };
    const formas = Object.hasOwn(VENDER_FORMAS, d.tipo) ? VENDER_FORMAS[d.tipo] : null;
    if (!formas) throw new Erro(400, "escolha balcão ou iFood");
    if (!formas.includes(d.forma)) throw new Erro(400, "escolha a forma de pagamento");
    const pedido = d.tipo === "ifood" ? String(d.pedido || "").replace(/\D/g, "").slice(0, 20) : "";
    if (d.tipo === "ifood" && !pedido) throw new Erro(400, "digite o número do pedido do iFood");
    const pede = Array.isArray(d.itens) ? d.itens : [];
    if (!pede.length || pede.length > 100) throw new Erro(400, "coloque pelo menos um produto");
    const lista = new Map((((await lerMeta(db, "estoque_linx")) || {}).itens || []).map((x) => [x[0], x]));
    const itens = [], vistos = new Set();
    let centavos = 0;
    for (const i of pede) {
      const cod = String((i && i[0]) || ""), q = Number(i && i[1]), aj = Number((i && i[2]) || 0), x = lista.get(cod);
      if (!x || vistos.has(cod)) throw new Erro(400, "um produto não está mais na lista do Linx, abra a tela de novo");
      if (!Number.isInteger(q) || q < 1 || q > 999) throw new Erro(400, `quantidade inválida: ${x[1]}`);
      if (!(x[3] > 0)) throw new Erro(400, `sem preço no Linx: ${x[1]}`);
      if (!Number.isInteger(aj) || Math.abs(aj) > VENDER_AJUSTE || Math.round(x[3] * 100) + aj < 1) throw new Erro(400, `o preço só pode mudar até 70 centavos: ${x[1]}`);
      vistos.add(cod);
      centavos += (Math.round(x[3] * 100) + aj) * q;
      itens.push([cod, x[1], q, x[3], aj]);
    }
    if (centavos !== Number(d.centavos)) throw new Erro(409, "o preço mudou no Linx, confira o total de novo");
    // v2026.12.29zj: quanto o cliente deu em dinheiro (0 = não informado)
    const recebido = d.forma === "Dinheiro" ? Number(d.recebido || 0) : 0;
    if (!Number.isInteger(recebido) || recebido < 0 || recebido > 10000000) throw new Erro(400, "confira quanto o cliente deu");
    if (recebido && recebido < centavos) throw new Erro(400, "o valor que o cliente deu é menor que o total");
    const v = await db
      .prepare("INSERT INTO vendas_montadas (chave, criado_em, por, tipo, pedido, forma, itens, centavos, recebido) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(chave) DO UPDATE SET chave=excluded.chave RETURNING *")
      .bind(chave, agora(), sessao.nome, d.tipo, pedido || null, d.forma, JSON.stringify(itens), centavos, recebido)
      .first();
    return { ok: true, venda: ler(v) };
  }
  const m = /^\/api\/vender\/(\d+)\/(lancada|cancelada)$/.exec(caminho);
  if (metodo === "POST" && m) {
    const r = await db.prepare("UPDATE vendas_montadas SET status=?, mudou_em=?, mudou_por=? WHERE id=? AND status='esperando' AND envio NOT IN ('fila','montando') RETURNING id").bind(m[2], agora(), sessao.nome, Number(m[1])).first();
    if (!r) throw new Erro(409, "essa venda está indo para o Linx ou já saiu da lista");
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
    db.prepare("CREATE TABLE IF NOT EXISTS pix_push (endpoint TEXT PRIMARY KEY, func_id INTEGER, nome TEXT, p256dh TEXT, auth TEXT, criado_em TEXT)"),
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
async function pixPushUm(chaves, origem, sub, aviso) {
  const te = new TextEncoder();
  const cab = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const corpo = b64u(te.encode(JSON.stringify({ aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: origem })));
  const priv = await crypto.subtle.importKey("jwk", chaves.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const ass = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, te.encode(cab + "." + corpo)));
  return fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: `vapid t=${cab}.${corpo}.${ass}, k=${chaves.pub}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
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
// manda para o WhatsApp e para os aparelhos; nunca dá erro: devolve o que conseguiu
async function pixAvisar(db, env, origem, titulo, linhas, soPara, onde = "pix") {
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
    const { results } = await db
      .prepare("SELECT p.* FROM pix_push p LEFT JOIN funcionarios f ON f.id=p.func_id WHERE p.func_id=0 OR (f.ativo=1 AND f.admin=1)")
      .all();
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
  return { n: conta.n + pix.n, centavos: conta.centavos + pix.centavos, conta, pix, hoje };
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
    return {
      lista: l.results.map((p) => ({ ...p, arquivos: a.results.filter((x) => x.pix_id === p.id).map(({ pix_id, ...x }) => x), meu: p.por === usuario })),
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

  // avisos (só administrador)
  if (caminho.startsWith("/api/pix/avisos")) {
    exigirAdmin(sessao);
    if (metodo === "GET" && caminho === "/api/pix/avisos") {
      const cfg = (await lerMeta(db, "pix_avisos")) || {};
      const n = await db.prepare("SELECT COUNT(*) AS n FROM pix_push").first();
      return { whats: cfg.whats || "", whatsLigado: cxWhatsLigado(env), aparelhos: n.n, chave: (await pixChavesPush(db)).pub };
    }
    const d = await corpo();
    if (metodo === "POST" && caminho === "/api/pix/avisos/whats") {
      let num = String(d.numero || "").replace(/\D/g, "");
      if (num.length === 10 || num.length === 11) num = "55" + num;
      if (num && !/^55\d{10,11}$/.test(num)) throw new Erro(400, "confira o número: DDD e celular, só números");
      await db.batch([sqlMeta(db, "pix_avisos", { whats: num, por: usuario, em: agora() }), sqlRegistro(db, usuario, null, "mudou o WhatsApp dos avisos de Pix", { final: num.slice(-4) })]);
      return { ok: true, whats: num };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho") {
      const s = d.inscricao || {},
        k = s.keys || {};
      if (!pixPushEndereco(s.endpoint)) throw new Erro(400, "este navegador não é aceito para notificações");
      if (!/^[\w-]{80,100}$/.test(k.p256dh || "") || !/^[\w-]{16,40}$/.test(k.auth || "")) throw new Erro(400, "o navegador mandou uma inscrição inválida");
      await db
        .prepare("INSERT OR REPLACE INTO pix_push (endpoint, func_id, nome, p256dh, auth, criado_em) VALUES (?,?,?,?,?,?)")
        .bind(s.endpoint, sessao.id || 0, usuario, k.p256dh, k.auth, agora())
        .run();
      return { ok: true };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/aparelho/remover") {
      await db.prepare("DELETE FROM pix_push WHERE endpoint=?").bind(String(d.endpoint || "")).run();
      return { ok: true };
    }
    if (metodo === "POST" && caminho === "/api/pix/avisos/teste")
      return { ok: true, aviso: await pixAvisar(db, env, url.origin, "Teste do Contas a pagar", ["Se você recebeu isto, o aviso está funcionando."], d.onde === "whats" ? "whats" : "aparelho") };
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
    return { ok: true, proxima };
  }
  if (metodo === "POST" && m[2] === "desfazer") {
    exigirAdmin(sessao);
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

// ------------------------------------------------------------ entrada
const SEGURANCA = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
export default {
  async fetch(req, env, ctx) {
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
      // v2026.12.14v vigia: robô falou com o site e deu certo → marca a hora (sem atrasar a resposta)
      if (url.pathname.startsWith("/api/robo/") && ctx && ctx.waitUntil && env.DB) ctx.waitUntil(vigiaDepoisRobo(env, req.method.toUpperCase(), url.pathname));
      if (ctx && ctx.waitUntil && Date.now() - cxAbChecado >= 5 * 60000) ctx.waitUntil(cxAberturaAuto(env)); // v2026.12.17f abertura sozinha
      if (ctx && ctx.waitUntil && Date.now() - cxLxChecado >= 3 * 60000) ctx.waitUntil(cxAberturaLinx(env)); // v2026.12.29g com quanto o caixa abriu
      if (ctx && ctx.waitUntil && Date.now() - dcChecado >= 60000) ctx.waitUntil(dcPorTras(env)); // v2026.12.29o o turno se enche durante o dia
      if (ctx && ctx.waitUntil && Date.now() - estChecado >= 2 * 60000) ctx.waitUntil(estPorTras(env)); // v2026.12.29t estoque sozinho
      if (ctx && ctx.waitUntil && Date.now() - gelChecado >= 60000) ctx.waitUntil(gelarNaHora(env)); // v2026.12.29u "Gelando" marcado à mão
      if (ctx && ctx.waitUntil && url.pathname !== "/api/ze/vivo" && Date.now() - zvFundo >= 3 * 60000) ctx.waitUntil(zvPorTras(env)); // v2026.12.24c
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

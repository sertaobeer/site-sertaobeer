/*
 * Conferência de Caixa · Sertão Beer — programação da tela
 *
 * Partes deste arquivo (procure pelos títulos entre linhas tracejadas, como "---------- cálculo ----------"):
 *   cálculo       : esperado x lançado por motoboy, gaveta e situação do turno (função calc)
 *   render        : monta a tela a partir dos dados (função render)
 *   gravação      : envia o que foi digitado para o servidor (setEntrada)
 *   importação    : lê o Excel do Zé e separa os pedidos por turno (importar, parsePlanilha, parseHistorico)
 *   ajustes       : horário de corte, tolerância, seu nome, backup
 *   csv           : gera a planilha da conferência do turno
 *   eventos       : cliques, digitação e arrastar arquivo
 *   login/equipe  : entrada com nome e senha própria, troca de usuário, cadastro da equipe (administrador)
 *   início        : carregamento e atualização automática a cada 10 segundos
 */
(function () {
  const S = {
    online: false,
    sessao: "",
    usuario: null, // { nome, admin }
    equipe: [],
    versao: 0,
    hist: {},
    turnos: {},
    sel: null,
    cfg: { corte: 6, tol: 0.5 },
    filtro: { q: "", pg: "", ent: "", st: "" },
    verTodos: false,
    pending: false,
  };
  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const brl = (v) =>
    v == null || isNaN(v)
      ? "—"
      : "R$ " + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sgn = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + brl(Math.abs(v)).replace("R$ ", "R$ ");
  const r2 = (v) => Math.round(v * 100) / 100;
  const PG = {
    pix: "Online Pix",
    nubank: "Online Nubank",
    credito_online: "Online Crédito",
    cartao: "Cartão na entrega",
    dinheiro: "Dinheiro na entrega",
    outro: "Outro",
  };
  const ONLINE = ["pix", "nubank", "credito_online"];
  // Formas de pagamento do balcão e do iFood (o administrador muda em Equipe e ajustes)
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
  const TIPOS = {
    dinheiro: "Dinheiro · entra na gaveta",
    maquininha: "Maquininha · confere com a Stone",
    online: "Online · vem por repasse",
    outro: "Outro · só registra",
  };
  const formas = () => (S.cfg.formas && S.cfg.formas.length ? S.cfg.formas : FORMAS_PADRAO);
  // formas que a loja não usa: só aparecem num dia antigo que já tenha valor nelas
  const FORMAS_FORA = ["vale", "pixconta", "fiado"];
  const usaForma = (f, vals) => !FORMAS_FORA.includes(f.id) || (vals || {})[f.id] != null;
  const rotForma = (f) => (f.id === "pix" ? "Pix" : f.nome);
  // vendas só do balcão (sem os pedidos do Zé): um campo só, o total
  const LOJA = [["total", "Total das vendas do balcão"]];
  // Maquininhas Stone do balcão (o administrador renomeia em Equipe e ajustes → Maquininhas do balcão)
  const MAQS_PADRAO = [1, 2, 3, 4].map((i) => ({ id: "m" + i, nome: "Maquininha " + i, ativo: true }));
  // v21c: robô da Stone ainda não está ligado (falta o acesso ao portal). Mude para true quando a integração ficar pronta.
  const STONE_LIGADA = false;
  const maqs = () => (S.cfg.maquininhas && S.cfg.maquininhas.length ? S.cfg.maquininhas : MAQS_PADRAO);
  const nomeMaq = (id) => (maqs().find((m) => m.id === id) || MAQS_PADRAO.find((m) => m.id === id) || { nome: id }).nome;
  const nomeForma = (id) => (formas().find((f) => f.id === id) || FORMAS_PADRAO.find((f) => f.id === id) || { nome: id }).nome;
  // Maquininha do motoboy: débito, crédito e Pix separados; "car" guarda a soma
  const MAQ = [
    ["deb", "Débito"],
    ["cre", "Crédito"],
    ["pix", "Pix"],
  ];
  function carInf(inf) {
    const v = MAQ.map(([f]) => inf[f]).filter((x) => x != null);
    return v.length ? r2(v.reduce((a, b) => a + b, 0)) : inf.car != null ? inf.car : null;
  }
  function porTipo(vals) {
    const o = { dinheiro: 0, maquininha: 0, online: 0, outro: 0, n: 0, temDin: false };
    for (const [id, v] of Object.entries(vals || {})) {
      if (v == null) continue;
      const fm = formas().find((f) => f.id === id) || FORMAS_PADRAO.find((f) => f.id === id);
      const tp = fm ? fm.tipo : "outro";
      o[tp] += v;
      o.n++;
      if (tp === "dinheiro") o.temDin = true;
    }
    for (const k of Object.keys(TIPOS)) o[k] = r2(o[k]);
    o.total = r2(o.dinheiro + o.maquininha + o.online + o.outro);
    return o;
  }
  function pgCode(s) {
    s = String(s || "").toLowerCase();
    if (s.includes("pix")) return "pix";
    if (s.includes("nubank")) return "nubank";
    if (s.includes("online") && s.includes("cr")) return "credito_online";
    if (s.includes("cart")) return "cartao";
    if (s.includes("dinheiro")) return "dinheiro";
    return "outro";
  }
  function parseMoney(s) {
    if (s == null) return null;
    s = String(s).trim();
    if (!s) return null;
    s = s.replace(/[R$\s]/g, "");
    if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
    const v = parseFloat(s);
    return isNaN(v) ? null : r2(v);
  }
  const fmtIn = (v) =>
    v == null
      ? ""
      : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function nomeEnt(e) {
    if (!e) return "Sem entregador";
    const loc = e.split("@")[0];
    const p = loc.split(/[._\d]+/).filter(Boolean)[0] || loc;
    return p.charAt(0).toUpperCase() + p.slice(1);
  }
  function dLabel(id) {
    const [y, m, d] = id.slice(2).split("-");
    const dt = new Date(+y, +m - 1, +d);
    const nx = new Date(+y, +m - 1, +d + 1);
    const wd = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][dt.getDay()];
    return {
      curto: `${d}/${m}`,
      wd,
      prox: `${String(nx.getDate()).padStart(2, "0")}/${String(nx.getMonth() + 1).padStart(2, "0")}`,
      ano: y,
    };
  }
  function msg(html, kind) {
    const el = $("#msg");
    clearTimeout(S.msgTimer);
    el.innerHTML = html ? `<div class="banner ${kind || ""}">${html}<button class="banner-x" type="button" data-msg-x title="Fechar aviso" aria-label="Fechar aviso">×</button></div>` : "";
    // aviso verde (deu certo) sem botão some sozinho depois de 20 segundos
    if (html && kind === "ok" && !/<button/i.test(html)) S.msgTimer = setTimeout(() => { if ($("#msg") === el) el.innerHTML = ""; }, 20000);
  }
  async function api(met, url, body) {
    const r = await fetch(url, {
      method: met,
      headers: { "Content-Type": "application/json", "X-Sessao": encodeURIComponent(S.sessao || "") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && url !== "/api/login" && url !== "/api/senha/cadastrar") {
      const e = new Error(j.erro || "faça login");
      e.sessao = true;
      throw e;
    }
    if (!r.ok) throw new Error(j.erro || "erro " + r.status);
    if (j && j.versao) S.versao = j.versao;
    return j;
  }

  /* ---------- cálculo ---------- */
  const NAO_CONTA = /cancel|devolv|estorn|recus|rejeit|n[ãa]o entreg|expirad|desconsiderad/i;
  const entregue = (p) => !p.x && !NAO_CONTA.test(p.st || "") && (!p.st || /^\s*entregue/i.test(p.st));
  const hojeISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const situacao = (p) => (p.x ? "Excluído da conta" : (p.st && String(p.st).trim()) || "Entregue");
  const pillSit = (p) => (entregue(p) ? "p-ok" : p.x || /cancel/i.test(p.st) ? "p-dif" : "p-pend");
  // v2026.12.23c: COMO o iFood pago no app foi lançado no Linx (o Linx não tem a forma iFood). Até dez/2026 era como "Zé Delivery";
  // depois a loja passou a lançar como venda de balcão (Dinheiro, Pix...). O site descobre sozinho, sem ninguém marcar nada:
  // 1) relatório de formas do Linx: acha a venda "Consumidor Final" de cada pedido pelo valor e vê a forma dela;
  // 2) sem o relatório: vê em qual conta (Zé, gaveta ou maquininhas) está faltando/sobrando o total do iFood.
  // ze = pedidos dentro do Zé Delivery · por = valor em cada outra forma · fora = não achados no Linx
  function ifoodNoLinx(t, x) {
    const e = t.entradas || {};
    const val = (p) => (p.pg != null ? p.pg : p.v || 0);
    // v2026.12.29i: a equipe pode ter lançado com a entrega (pago pelo cliente) ou só os produtos: aceita os dois
    const bate = (y, p) => C(y.v) === C(val(p)) || (p.it != null && C(y.v) === C(p.it));
    const ped = (t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod === "app");
    const vazio = { ze: [], por: {}, notas: new Set(), fora: [], achados: [], como: "nada" };
    if (!ped.length) return vazio;
    if (e.ifoodNoLinx === true) return { ...vazio, ze: ped, como: "manual" };
    if (e.ifoodNoLinx === false) return { ...vazio, como: "manual" };
    // turno fechado antes de o site contar o iFood continua como foi fechado
    if (t.status === "fechado" && String(t.data || "") < "2026-12-07") return vazio;
    const C = (v) => Math.round((v || 0) * 100);
    const dia = String(t.data || "").slice(0, 10);
    const pag = pagLinx(t);
    const vs = pag ? pag.vendas.filter((y) => e.linxJunto || !y.ve || y.ve === dia).map((y) => ({ ...y, u: 0 })) : [];
    if (vs.length) {
      // as vendas dos pedidos do Zé (mesmo valor e nome parecido) não são iFood
      for (const p of (t.pedidos || []).filter(entregue)) {
        const y = vs.find((y) => !y.u && C(y.v) === C(p.t) && notaNome(y.cl, p.cl) > 0);
        if (y) y.u = 1;
      }
      const cand = vs.filter((y) => !y.u && ehCF(y) && ["ze", "din", "deb", "cre", "pix"].includes(formaDoRel(y.f)) || (!y.u && ehCF(y) && formaDoRel(y.f) === "vale"));
      const peso = {};
      let com = 0;
      for (const p of ped) {
        const fs = new Set(cand.filter((y) => bate(y, p)).map((y) => formaDoRel(y.f)));
        if (fs.size) com++;
        fs.forEach((f) => (peso[f] = (peso[f] || 0) + 1 / fs.size));
      }
      if (com && com >= ped.length * 0.4) {
        const ordem = Object.keys(peso).sort((a, b) => peso[b] - peso[a]);
        const pr = ordem[0];
        const r = { ze: [], por: {}, notas: new Set(), fora: [], achados: [], como: "relatorio", forma: pr };
        const usa = (p, y) => {
          y.u = 1;
          const f = formaDoRel(y.f);
          if (f === "ze") r.ze.push(p);
          else {
            r.por[f] = r2((r.por[f] || 0) + y.v);
            r.notas.add(y.d + "|" + y.f);
            r.achados.push({ p, y });
          }
        };
        const resto = [];
        for (const p of ped) {
          const y = ordem.map((f) => cand.find((y) => !y.u && formaDoRel(y.f) === f && bate(y, p))).find(Boolean);
          if (y) usa(p, y);
          else resto.push(p);
        }
        for (const p of resto) {
          // centavos de diferença na forma principal
          const y = cand.filter((y) => !y.u && formaDoRel(y.f) === pr && Math.abs(y.v - val(p)) < 1).sort((a, b) => Math.abs(a.v - val(p)) - Math.abs(b.v - val(p)))[0];
          if (y) usa(p, y);
          else if (pr === "ze") r.ze.push(p);
          else r.fora.push(p);
        }
        return r;
      }
    }
    // sem o relatório: o total do iFood falta no Zé? então não foi lançado como Zé
    const tot = r2(ped.reduce((a, p) => a + val(p), 0));
    const lim = Math.max(5, tot * 0.1);
    if (x.ze != null && tot > 0) {
      const semIf = Math.abs(x.ze), comIf = Math.abs(r2(x.ze - tot));
      if (semIf < comIf && semIf <= lim) {
        const r = { ...vazio, notas: new Set(), como: "conta" };
        if (x.gav != null && Math.abs(r2(x.gav + tot)) <= lim) r.por = { din: tot };
        else if (x.maq != null && Math.abs(r2(x.maq + tot)) <= lim) r.por = { pix: tot };
        else r.fora = ped;
        r.forma = Object.keys(r.por)[0] || null;
        return r;
      }
    }
    return { ...vazio, ze: ped, como: "padrao", forma: "ze" };
  }
  function calc(t) {
    const todos = t.pedidos || [];
    const ped = todos.filter(entregue);
    const fora = todos.filter((p) => !entregue(p));
    const e = t.entradas || {};
    const ents = {};
    const tot = { n: ped.length, total: 0, online: 0, entrega: 0 };
    const pg = {};
    const alerts = [];
    let madr = 0,
      mism = 0,
      semEnt = 0,
      retir = 0;
    for (const p of ped) {
      tot.total += p.t;
      pg[p.p] = pg[p.p] || { n: 0, v: 0 };
      pg[p.p].n++;
      pg[p.p].v += p.t;
      if (ONLINE.includes(p.p)) tot.online += p.t;
      else tot.entrega += p.t;
      const h = +p.dt.slice(11, 13);
      if (h < S.cfg.corte) madr++;
      if (Math.abs(p.s - p.d + p.f - p.t) > 0.01) mism++;
      if (!p.e) {
        retir++;
        if (!ONLINE.includes(p.p)) semEnt++;
        continue;
      }
      const x = (ents[p.e] = ents[p.e] || { n: 0, din: 0, car: 0, on: 0 });
      x.n++;
      if (p.p === "dinheiro") x.din += p.t;
      else if (p.p === "cartao") x.car += p.t;
      else x.on += p.t;
    }
    const tol = S.cfg.tol;
    const linhas = [];
    let preench = 0,
      precisa = 0,
      comDif = false,
      dinEntregueTot = 0;
    for (const [k, x] of Object.entries(ents).sort((a, b) => b[1].n - a[1].n)) {
      const inf = (e.entregadores || {})[k] || {};
      const ic = carInf(inf);
      // Pedido "pago na entrega" pode ser pago na maquininha ou em dinheiro/Pix na mão do motoboy:
      // o que ele traz (dinheiro + Stone) é comparado com tudo que o Zé diz que foi pago na entrega.
      const esp = r2(x.din + x.car);
      const lancou = inf.din != null || ic != null;
      const rec = lancou ? r2((inf.din || 0) + (ic || 0)) : null;
      const dT = lancou ? r2(rec - esp) : null;
      if (esp > 0) {
        precisa++;
        if (lancou) preench++;
      }
      if (dT != null && Math.abs(dT) > tol) comDif = true;
      dinEntregueTot += inf.din != null ? inf.din : x.din;
      linhas.push({ k, x, inf, ic, esp, rec, dT });
    }
    const g = e.gaveta || {};
    // saídas do caixa: cada sangria do Linx explicada (recolhimento ou despesa paga, com destino)
    const saidas = Array.isArray(e.saidas) ? e.saidas : [];
    const somaSaidas = r2(saidas.reduce((a, x) => a + (x.valor || 0), 0));
    const sangriaUsada = g.sangria != null ? g.sangria : saidas.length ? somaSaidas : 0;
    const semDestino = g.sangria != null && (g.sangria > 0 || saidas.length) ? r2(g.sangria - somaSaidas) : null;
    const bal = e.balcao || {};
    const ifd = e.ifood || {};
    const bT = porTipo(bal.vendas);
    const iT = porTipo(ifd.vendas);
    // turnos antigos tinham só o campo "balcão em dinheiro" dentro da gaveta
    const balDin = bT.temDin ? bT.dinheiro : g.balcao || 0;
    // Stone do balcão: soma das maquininhas (turnos antigos tinham um campo só, "maquininha")
    const mv = Object.values(bal.maqs || {}).filter((v) => v != null);
    // vendas importadas da Stone substituem o total digitado das maquininhas
    const stoneImp = e.stone && e.stone.total != null ? e.stone : null;
    const balStone = stoneImp ? stoneImp.total : mv.length ? r2(mv.reduce((a, b) => a + b, 0)) : bal.maquininha != null ? bal.maquininha : null;
    const linxDesc = bal.descontos != null ? bal.descontos : null;
    const linxZeQtd = bal.zeQtd != null ? bal.zeQtd : null;
    const lojaV = bal.loja || {};
    // "total" é o campo atual; din/pix/deb/cre vieram da versão de um dia (18/11) e ainda são somados se existirem
    const lojaKs = lojaV.total != null ? ["total"] : ["din", "pix", "deb", "cre"].filter((k) => lojaV[k] != null);
    const loja = lojaKs.length ? { vals: lojaV, total: r2(lojaKs.reduce((a, k) => a + lojaV[k], 0)) } : null;
    // Como o Linx registra: a forma "Zé Delivery" só tem os pedidos do Zé pagos pelo app.
    // Os pagos na entrega entram nas formas Dinheiro, Débito, Crédito e Pix, junto com o balcão.
    // Por isso: cartão/Pix do Linx = Stones do balcão + Stones dos motoboys; dinheiro do Linx já inclui o dos motoboys.
    const motoStoneLanc = linhas.some((l) => l.ic != null);
    const motoStone = r2(linhas.reduce((a, l) => a + (l.ic || 0), 0));
    const totStone = balStone == null && !motoStoneLanc ? null : r2((balStone || 0) + motoStone);
    const maqEsp0 = r2(bT.maquininha + iT.maquininha);
    const gavEsp0 = g.saldoInicial != null ? r2((g.saldoInicial || 0) + (bT.temDin ? 0 : dinEntregueTot) + balDin + iT.dinheiro - sangriaUsada) : null;
    // v23b: iFood pago no app lançado no Linx como balcão: esse dinheiro não entra na gaveta nem passa na maquininha da loja
    const ifL = ifoodNoLinx(t, {
      ze: bal.ze != null ? r2(bal.ze - tot.online) : null,
      gav: gavEsp0 != null && g.contagem != null ? r2(g.contagem - gavEsp0) : null,
      maq: totStone != null && bT.n ? r2(totStone - maqEsp0) : null,
    });
    const ifDin = r2(ifL.por.din || 0);
    const ifMaq = r2(["deb", "cre", "pix", "vale"].reduce((a, k) => a + (ifL.por[k] || 0), 0));
    const balMaqEsp = r2(maqEsp0 - ifMaq);
    // baixa = diferença já explicada, aceita por um administrador com motivo (fica registrada)
    const bx = (k) => {
      const b = k === "ze" ? e.zeBaixa : (e.baixas || {})[k];
      return b && b.valor != null ? b : null;
    };
    const maqBaixa = bx("maq");
    const balMaqDifBruto = totStone != null && bT.n ? r2(totStone - balMaqEsp) : null;
    const balMaqDif = balMaqDifBruto != null ? r2(balMaqDifBruto - (maqBaixa ? maqBaixa.valor : 0)) : null;
    if (balMaqDif != null && Math.abs(balMaqDif) > tol) comDif = true;
    const linxZe = bal.ze != null ? bal.ze : null;
    const zeBaixa = bx("ze");
    // iFood pago no app que está dentro do "Zé Delivery" do Linx: o valor que o cliente pagou, sem cancelados.
    const ifNoLinx = ifL.ze.length > 0;
    const ifLinx = r2(ifL.ze.reduce((a, p) => a + (p.pg != null ? p.pg : p.v || 0), 0));
    const ifLinxSemPg = ifL.ze.filter((p) => p.pg == null).length;
    const zeDifBruto = linxZe != null ? r2(linxZe - tot.online - ifLinx) : null;
    const zeDif = zeDifBruto != null ? r2(zeDifBruto - (zeBaixa ? zeBaixa.valor : 0)) : null;
    if (zeDif != null && Math.abs(zeDif) > tol) comDif = true;
    const linxDin = bT.temDin; // dinheiro do Linx lançado = já inclui o dinheiro dos motoboys
    const gBaixa = bx("gaveta");
    let gEsp = null,
      gDif = null,
      gDifBruto = null;
    if (g.saldoInicial != null) {
      gEsp = r2(gavEsp0 - ifDin);
      if (g.contagem != null) {
        gDifBruto = r2(g.contagem - gEsp);
        gDif = r2(gDifBruto - (gBaixa ? gBaixa.valor : 0));
      }
    }
    if (gDif != null && Math.abs(gDif) > tol) comDif = true;
    const tudo = preench === precisa && gDif != null;
    let status = "pend";
    if (comDif) status = "dif";
    else if (tudo) status = "ok";
    else if (preench > 0 || g.saldoInicial != null || bT.n || iT.n || linxZe != null) status = "parcial";
    if (semDestino != null && semDestino > tol)
      alerts.push({ k: "", t: `${brl(semDestino)} da sangria do Linx estão sem destino informado. Lance em "Saídas do caixa" para onde foi esse dinheiro.` });
    if (semDestino != null && semDestino < -tol)
      alerts.push({ k: "", t: `As saídas lançadas passam ${brl(-semDestino)} da sangria do Linx. Confira se alguma saída foi lançada duas vezes ou se falta sangria no Linx.` });
    if (fora.length) {
      const cc = fora.filter((p) => p.p === "cartao").length;
      alerts.push({
        k: "",
        t: `${fora.length} pedido(s) cancelados ou expirados ficaram fora da conta${cc ? `; ${cc} era(m) no cartão: confira se não houve cobrança na maquininha` : ""}.`,
      });
    }
    if (madr)
      alerts.push({
        k: "info",
        t: `${madr} pedido(s) feitos depois da meia-noite (antes das ${String(S.cfg.corte).padStart(2, "0")}:00) entraram neste turno.`,
      });
    if (mism)
      alerts.push({
        k: "",
        t: `${mism} pedido(s) com total diferente de subtotal − desconto + frete. Veja na lista de pedidos (marcados com !).`,
      });
    if (semEnt)
      alerts.push({
        k: "",
        t: `${semEnt} pedido(s) pagos na entrega (cartão ou dinheiro) sem entregador. Descubra quem levou.`,
      });
    if (todos.length && t.data && t.data < hojeISO()) {
      const ult = todos.reduce((a, p) => (p.dt > a ? p.dt : a), "");
      const h = +ult.slice(11, 13);
      if (ult.slice(0, 10) === t.data && h >= S.cfg.corte && h < 18)
        alerts.push({
          k: "",
          t: `O último pedido deste turno é das ${ult.slice(11, 16)}. Se a loja funcionou depois disso, o relatório importado está incompleto: importe um relatório mais recente do Zé ou adicione os pedidos que faltam.`,
        });
    }
    // mesmo cliente, mesmo valor, com poucos minutos de diferença: costuma ser pedido feito duas vezes e um cancelado
    const contam = ped.filter(entregue).sort((a, b) => (a.dt < b.dt ? -1 : 1));
    for (let i = 0; i < contam.length; i++)
      for (let j = i + 1; j < contam.length; j++) {
        const a = contam[i],
          b = contam[j];
        const min = (new Date(b.dt) - new Date(a.dt)) / 60000;
        if (min > 15) break;
        if (a.cl && a.cl.toLowerCase() === (b.cl || "").toLowerCase() && Math.abs(a.t - b.t) < 0.005)
          alerts.push({ k: "", t: `Possível pedido em dobro: ${nfPed(a.n)} e ${nfPed(b.n)} (${a.cl}, ${brl(a.t)}, ${a.dt.slice(11, 16)} e ${b.dt.slice(11, 16)}). Confira no portal do Zé se um foi cancelado; se foi, receba os pedidos de novo ou clique em Excluir.` });
      }
    if (ped.length && ped.every((p) => +p.dt.slice(11, 13) < S.cfg.corte))
      alerts.push({
        k: "",
        t: "Este turno só tem pedidos da madrugada. O relatório importado provavelmente começa depois do início do turno; importe o dia anterior para completar.",
      });
    // balcão pelo Linx = tudo do Linx fora a linha Zé − pedidos do Zé pagos na entrega
    const lojaLinx = bT.n ? r2(bT.total - tot.entrega - ifDin - ifMaq) : null;
    const lojaDif = loja && lojaLinx != null ? r2(loja.total - lojaLinx) : null;
    return { ifL, ifDin, ifMaq, loja, lojaLinx, lojaDif, stoneImp, linxDesc, linxZeQtd, maqBaixa, balMaqDifBruto, gBaixa, gDifBruto, tot, pg, linhas, retir, g, gEsp, gDif, status, alerts, bal, ifd, bT, iT, balDin, balStone, balMaqEsp, balMaqDif, dinMot: r2(dinEntregueTot), motoStone, totStone, linxZe, ifNoLinx, ifLinx, ifLinxSemPg, zeDif, zeDifBruto, zeBaixa, linxDin, saidas, somaSaidas, semDestino };
  }
  // v2026.12.29p: turno que ninguém fechou é sempre "Em aberto"; "Com diferença" só para o que foi FECHADO e não bateu
  const PILL = {
    aberto: ["p-pend", "Em aberto"],
    dif: ["p-dif", "Com diferença"],
    fech: ["p-fech", "Fechado"],
  };
  const sitTurno = (t, c) => (t.status !== "fechado" ? "aberto" : c.status === "dif" ? "dif" : "fech");
  function dcls(v) {
    if (v == null) return "d-na";
    if (Math.abs(v) <= S.cfg.tol) return "d-ok";
    return v < 0 ? "d-bad" : "d-sob";
  }
  function dtxt(v) {
    if (v == null) return "—";
    if (Math.abs(v) <= S.cfg.tol) return v === 0 ? "OK" : "OK (" + sgn(v) + ")";
    return (v < 0 ? "Falta " : "Sobra ") + brl(Math.abs(v));
  }

  /* ---------- render ---------- */
  function render() {
    renderBase();
    document.documentElement.classList.remove("abre"); // v2026.12.30zo: a partir daqui a tela certa já está montada
    atualizaFontes();
    pintaMarcas();
    atualizaFC();
    atualizaLembrete();
    pintaStoneStatus();
    if (S.usuario) cxwCarregar().then(cxwAutoFechamento); // v2026.12.17b
  }
  // A partir das 22h (até o corte da madrugada), lembra de fazer o "Fechar o turno" (depois de fechar o caixa no PDV)
  function atualizaLembrete() {
    const el = $("#lembrete");
    if (!el) return;
    const h = new Date().getHours();
    const noite = h >= 22 || h < (S.cfg.corte || 0);
    let mostrar = false;
    if (S.usuario && S.online && noite) {
      const t = S.turnos[turnoAgora()];
      const c = t ? calc(t) : null;
      const feito = t && (t.status === "fechado" || (c.g.contagem != null && c.linxZe != null));
      mostrar = !feito;
    }
    el.hidden = !mostrar;
    if (mostrar && !el.innerHTML)
      el.innerHTML = `<span><b>Hora de fechar o turno.</b> Primeiro feche o caixa no PDV e depois feche o turno aqui.</span><button class="btn small primary" type="button" data-act="fechar-caixa">Fechar o turno</button>`;
  }
  setInterval(atualizaLembrete, 60000);
  function renderBase() {
    const ae = document.activeElement;
    // não redesenha enquanto alguém digita um valor (a tela de login não conta: ao entrar ela precisa sumir)
    if (ae && ae.closest && ae.closest("#main") && !ae.closest("#f-login") && ae.matches("input, textarea, select")) {
      S.pending = true;
      return;
    }
    S.pending = false;
    const ids = Object.keys(S.turnos).sort().reverse();
    if (S.sel && !S.turnos[S.sel]) S.sel = null;
    if (!S.sel && ids.length) S.sel = ids[0];
    // o único movimento automático: ao trocar de turno, o conteúdo entra e a marca âmbar "enche"
    const trocou = S.sel !== S.ultimoSel;
    S.ultimoSel = S.sel;
    const adm = !!(S.usuario && S.usuario.admin);
    const painel = !!S.usuario && S.view !== "turno" && ids.length > 0;
    const caixaHome = !!S.usuario && !adm && S.view !== "turno";
    document.body.classList.toggle("modo-caixa", false);
    document.body.classList.toggle("em-painel", painel && adm); // v2026.12.24b: no celular o painel não mostra a tira de turnos
    $("#turnos").innerHTML = ids.length
      ? `<button class="tbtn tpainel" type="button" data-painel="1" aria-current="${painel}"><span class="d">${adm ? "Painel" : "Início"}</span><span class="s">${adm ? "Informações principais" : "Caixa, motoqueiros e produtos"}</span></button>` +
        '<div class="lbl">Turnos</div>' +
        ids
          .map((id) => {
            const t = S.turnos[id];
            const c = contaDe(t);
            const L = dLabel(id);
            const [pc, pl] = PILL[c.sit];
            const vd = c.v;
            const nApps = c.n + ((S.turnos[id].ifoodPedidos || []).filter((p) => !p.cancel).length);
            return `<button class="tbtn${id === S.sel && trocou ? " agora" : ""}" type="button" data-t="${id}" aria-current="${!painel && id === S.sel}"><span class="d">${L.wd} ${L.curto}</span><span class="pill ${pc}">${pl}</span><span class="s"${adm ? ` title="${vd.temLinx ? "Vendas do dia: Zé + iFood + balcão" : "Zé + iFood. O balcão entra quando o fechamento do Linx for lançado."}"` : ""}>${nApps} pedidos ${adm ? ` · ${brl(vd.total)}${vd.temLinx ? "" : " · sem balcão"}` : ""}</span></button>`;
          })
          .join("")
      : "";
    const m = $("#main");
    if (painel) {
      m.innerHTML = htmlPainel(ids);
      return;
    }
    // v2026.12.28t: enquanto os dados não chegam, mostra o painel carregando (antes aparecia "Nenhum turno ainda")
    if (!ids.length && S.usuario && !S.carregado) {
      m.innerHTML = S.falhou
        ? `<div class="pg"><section class="pg-card pg-espera"><p>Não consegui carregar o painel. Confira a internet.</p><button class="btn primary" type="button" data-pg-denovo>Tentar de novo</button></section></div>`
        : htmlAbrindo(adm);
      return;
    }
    if (!ids.length) {
      m.innerHTML = `<div class="empty"><h2>Nenhum turno ainda</h2>
    <p>Traga os pedidos do portal do Zé para começar. Cada pedido entra no turno do dia em que foi feito; os da madrugada, antes do horário de corte, ficam no turno da noite anterior.</p>
    <ol><li>Clique em <b>Receber pedidos</b> e instale o botão <b>Enviar ao caixa</b> na barra de favoritos (uma vez só).</li><li>No portal do Zé ou do iFood, abra a lista de pedidos do dia e clique no favorito.</li><li>Escolha o turno e lance os valores dos motoboys, do balcão, do iFood e da gaveta.</li></ol>
    <div class="actions"><button class="btn primary" type="button" id="btn-receber-vazio">Receber pedidos</button><button class="btn" type="button" id="btn-colar-vazio">Colar do Zé</button><button class="btn" type="button" data-act="importar">Importar planilha</button></div></div>`;
      return;
    }
    const t = S.turnos[S.sel];
    const c = calc(t);
    const L = dLabel(S.sel);
    const fech = t.status === "fechado";
    const dis = fech ? "disabled" : "";
    const [pc, pl] = PILL[sitTurno(t, c)];
    const e = t.entradas || {};
    const g = c.g;
    const cards = `<div class="stats">
    <div class="stat"><div class="k">Pedidos</div><div class="v">${c.tot.n}</div><div class="x">${c.retir} retiradas na loja</div></div>
    <div class="stat"><div class="k">Faturamento Zé</div><div class="v">${brl(c.tot.total)}</div><div class="x">soma do turno</div></div>
    <div class="stat"><div class="k">Pago na entrega</div><div class="v">${brl(c.tot.entrega)}</div><div class="x">cartão + dinheiro</div></div>
    <div class="stat"><div class="k">Pago online</div><div class="v">${brl(c.tot.online)}</div><div class="x">${c.tot.total ? Math.round((c.tot.online / c.tot.total) * 100) : 0}% · vem por repasse</div></div></div>`;
    const T = { esp: 0, din: 0, rec: 0, deb: 0, cre: 0, pix: 0 },
      F = {};
    const soma = (k, v) => {
      if (v != null) {
        T[k] += v;
        F[k] = true;
      }
    };
    const campoMoto = (k, f, l, v) =>
      `<td class="r"><input class="money" inputmode="decimal" aria-label="${l} de ${esc(nomeEnt(k))}" id="${f}-${esc(k)}" data-ent="${esc(k)}" data-f="${f}" value="${fmtIn(v)}" placeholder="R$" ${dis}></td>`;
    const rows = c.linhas
      .map(({ k, x, inf, ic, esp, rec, dT }) => {
        T.esp += esp;
        soma("din", inf.din);
        soma("rec", rec);
        for (const [f] of MAQ) soma(f, inf[f]);
        const legado = inf.car != null && !MAQ.some(([f]) => inf[f] != null);
        return `<tr><td class="who" title="${esc(k)}">${esc(nomeEnt(k))}<small>${x.n} pedidos${x.car + x.din > 0 ? " · " + brl(esp) + " na entrega" : ""}</small></td>
    <td class="r num gl"><b>${brl(esp)}</b></td>
    ${campoMoto(k, "din", "Dinheiro ou Pix na mão entregue por", inf.din)}${MAQ.map(([f, l]) => campoMoto(k, f, l + " na maquininha", inf[f])).join("")}
    <td class="r num gl"${legado ? ' title="Maquininha lançada como total, sem separar débito, crédito e Pix"' : ""}>${brl(rec)}</td><td class="r diff ${dcls(dT)}">${dtxt(dT)}</td></tr>`;
      })
      .join("");
    const motoboys = c.linhas.length
      ? `<div class="tablewrap"><table class="tab-moto"><thead><tr><th rowspan="2">Motoboy</th><th rowspan="2" class="r gl">Zé: pago na entrega</th><th rowspan="2" class="r">Dinheiro entregue</th><th colspan="3" class="grp">Maquininha Stone do motoboy</th><th rowspan="2" class="r gl">Recebido</th><th rowspan="2" class="r">Diferença</th></tr><tr><th class="r">Débito</th><th class="r">Crédito</th><th class="r">Pix</th></tr></thead>
    <tbody>${rows}</tbody><tfoot><tr><td>Total</td><td class="r num gl">${brl(T.esp)}</td><td class="r num">${F.din ? brl(T.din) : "—"}</td>${MAQ.map(([f]) => `<td class="r num">${F[f] ? brl(T[f]) : "—"}</td>`).join("")}<td class="r num gl">${F.rec ? brl(T.rec) : "—"}</td><td class="r diff ${dcls(F.rec ? r2(T.rec - T.esp) : null)}">${F.rec ? dtxt(r2(T.rec - T.esp)) : ""}</td></tr></tfoot></table></div>`
      : '<p class="lead">Nenhum pedido com entregador neste turno.</p>';
    const gf = (f, l) =>
      `<div class="field"><label for="g-${f}">${l}</label><input class="money" inputmode="decimal" id="g-${f}" data-g="${f}" value="${fmtIn(g[f])}" placeholder="R$" ${dis}></div>`;
    const gaveta = `<div class="gaveta">${gf("saldoInicial", "Saldo inicial (troco)")}${gf("sangria", "Sangria no Linx (total)")}${gf("contagem", "Contagem cega da gaveta")}
    ${
      c.linxDin
        ? `<div class="result"><span>Dinheiro no Linx (balcão + motoboys): <b>${brl(c.balDin)}</b></span><span>Dinheiro do iFood: <b>${brl(c.iT.dinheiro)}</b></span>${c.ifDin ? `<span>− iFood lançado como Dinheiro no Linx: <b>${brl(c.ifDin)}</b></span>` : ""}</div>
    <div class="result"><span>Esperado na gaveta: <b>${brl(c.gEsp)}</b></span><span>Diferença: <b class="${dcls(c.gDif)}">${dtxt(c.gDif)}</b></span>${c.g.contagem1 != null && Math.abs(c.g.contagem1 - (c.g.contagem || 0)) > 0.009 ? `<span class="foot" style="flex-basis:100%">1ª contagem: ${brl(c.g.contagem1)} (recontaram depois)</span>` : ""}${htmlBaixa("gaveta", c, dis)}${htmlMotivoAchado(t, c, "gaveta", dis)}</div></div>`
        : `<div class="result"><span>Dinheiro dos motoboys (Zé): <b>${brl(c.dinMot)}</b></span><span>Dinheiro do balcão: <b>${brl(c.balDin)}</b>${g.balcao != null ? " (lançado no campo antigo)" : ""}</span><span>Dinheiro do iFood: <b>${brl(c.iT.dinheiro)}</b></span>${c.ifDin ? `<span>− iFood lançado como Dinheiro no Linx: <b>${brl(c.ifDin)}</b></span>` : ""}</div>
    <div class="result"><span>Esperado na gaveta: <b>${brl(c.gEsp)}</b></span><span>Diferença: <b class="${dcls(c.gDif)}">${dtxt(c.gDif)}</b></span>${c.g.contagem1 != null && Math.abs(c.g.contagem1 - (c.g.contagem || 0)) > 0.009 ? `<span class="foot" style="flex-basis:100%">1ª contagem: ${brl(c.g.contagem1)} (recontaram depois)</span>` : ""}${htmlBaixa("gaveta", c, dis)}${htmlMotivoAchado(t, c, "gaveta", dis)}</div></div>`
    }`;
    const camposForma = (vals, pref, filtro) =>
      formas()
        .filter((f) => (f.ativo !== false || (vals || {})[f.id] != null) && usaForma(f, vals) && filtro(f))
        .map(
          (f) =>
            `<div class="field"><label for="${pref}-${esc(f.id)}">${esc(rotForma(f))}</label><input class="money" inputmode="decimal" id="${pref}-${esc(f.id)}" data-${pref}="${esc(f.id)}" value="${fmtIn((vals || {})[f.id])}" placeholder="R$" ${dis}></div>`,
        )
        .join("");
    const bT = c.bT,
      iT = c.iT;
    const balcao = `<div class="gaveta"><div class="subt subt-acao"><span>Total de cada forma no fechamento do Linx</span>${dis ? "" : `<span class="acao-dir">${e && e.linx && e.linx.lidoEm && !e.linx.semTurno ? `<span class="selo-lido">✓ Lido às ${horaLinx(e.linx.lidoEm)}</span>` : ""}<button class="btn small" type="button" data-act="puxar-linx" data-t="${S.sel}" title="Use depois de fechar o caixa no PDV: o robô lê o fechamento e as sangrias">Puxar do Linx</button></span>`}</div>${camposForma(c.bal.vendas, "bal", (f) => f.tipo !== "online")}<div class="field"><label for="bal-ze">Zé Delivery</label><input class="money" inputmode="decimal" id="bal-ze" data-balze="1" value="${fmtIn(c.bal.ze)}" placeholder="R$" ${dis}></div><p class="subt">Vendas do balcão · só o que foi vendido na loja, sem os pedidos do Zé</p>${LOJA.map(([k, n]) => `<div class="field"><label for="loja-${k}">${n}</label><input class="money" inputmode="decimal" id="loja-${k}" data-loja="${k}" value="${fmtIn(c.loja ? c.loja.total : null)}" placeholder="R$" ${dis}></div>`).join("")}
    <div class="subt subt-acao"><span>Maquininhas Stone · total do relatório de cada uma</span>${dis || !STONE_LIGADA ? "" : '<span class="acao-dir"><button class="btn small" type="button" data-act="puxar-stone" title="O notebook com a extensão da Stone lê o total de cada maquininha">Puxar da Stone</button></span>'}</div>${c.stoneImp ? `<p class="auto-tag linha-inteira">Vendas da Stone importadas: <b>${brl(c.stoneImp.total)}</b> em ${c.stoneImp.n} vendas${c.stoneImp.arquivo ? " (" + esc(c.stoneImp.arquivo) + ")" : ""}. Esse total substitui os campos das maquininhas.${dis ? "" : ' <button class="link" type="button" data-act="stone-remover">Remover importação</button>'}</p>` : ""}${dis ? "" : '<p class="linha-inteira foot stone-status"></p>'}${htmlStoneRobo(e)}${maqs()
      .filter((m) => m.ativo !== false || (c.bal.maqs || {})[m.id] != null)
      .map(
        (m) =>
          `<div class="field"><label for="bmq-${esc(m.id)}">${esc(m.nome)}</label><input class="money" inputmode="decimal" id="bmq-${esc(m.id)}" data-bmq="${esc(m.id)}" value="${fmtIn((c.bal.maqs || {})[m.id])}" placeholder="R$" ${dis}></div>`,
      )
      .join("")}${
      S.usuario && S.usuario.admin && !dis && maqs().length < 20
        ? `<div class="field"><label aria-hidden="true">&nbsp;</label><button class="btn add-maq" type="button" data-act="add-maq">+ Adicionar maquininha</button></div>`
        : ""
    }
    ${htmlConferido(t, false)}${htmlDifInformada(t, c)}${htmlResumoConf(t, c)}${htmlLinxDia(t, c, dis)}<div class="result"><span><b>1 · Zé pago pelo app</b></span><span>Zé Delivery no Linx: <b>${brl(c.linxZe)}</b></span><span>Pedidos do Zé pagos online: <b>${brl(c.tot.online)}</b></span>${c.ifNoLinx && c.ifLinx ? `<span>+ iFood lançado no Linx como Zé: <b>${brl(c.ifLinx)}</b></span>${c.ifLinxSemPg ? `<span class="d-bad" style="flex-basis:100%">${c.ifLinxSemPg} pedido(s) do iFood ainda estão sem o valor pago pelo cliente (o site está usando o líquido, que é menor). Envie a lista do iFood de novo, pelo "Enviar ao caixa", para trazer o valor certo.</span>` : ""}` : ""}<span>Diferença: <b class="${dcls(c.zeDif)}">${dtxt(c.zeDif)}</b></span>${htmlBaixa("ze", c, dis)}${htmlMotivoAchado(t, c, "ze", dis)}${htmlIfoodLinx(t, c, dis)}${diagnosticoZe(t, c) ? `<details class="diag-ze"><summary>🔎 Por que o Zé não bateu?</summary>${diagnosticoZe(t, c)}</details>` : ""}</div>
    <div class="result"><span><b>2 · Cartão e Pix</b></span><span>No Linx: <b>${brl(bT.maquininha)}</b></span><span>+ cartão do iFood: <b>${brl(iT.maquininha)}</b></span>${c.ifMaq ? `<span>− iFood lançado como ${esc(nomesFormaIf(c))}: <b>${brl(c.ifMaq)}</b></span>` : ""}<span>= esperado: <b>${brl(c.balMaqEsp)}</b></span><span>Stones do balcão: <b>${brl(c.balStone)}</b></span><span>+ Stones dos motoboys: <b>${brl(c.motoStone)}</b></span><span>= recebido: <b>${brl(c.totStone)}</b></span><span>Diferença: <b class="${dcls(c.balMaqDif)}">${dtxt(c.balMaqDif)}</b></span>${causaProvavel("maq", c.balMaqDif, t, c) ? `<span class="foot" style="flex-basis:100%">🔎 ${esc(causaProvavel("maq", c.balMaqDif, t, c))}</span>` : ""}${htmlBaixa("maq", c, dis)}${htmlMotivoAchado(t, c, "maq", dis)}</div>
    <div class="result"><span><b>3 · Dinheiro</b></span><span>Dinheiro no Linx: <b>${brl(bT.dinheiro)}</b></span>${c.ifDin ? `<span>− iFood lançado como Dinheiro (pago no app, não entra na gaveta): <b>${brl(c.ifDin)}</b></span>` : ""}</div>
    <div class="result"><span><b>4 · Vendas do balcão</b></span><span>Digitado: <b>${c.loja ? brl(c.loja.total) : "—"}</b></span><span>Pelo Linx (Linx sem o Zé − Zé pago na entrega): <b>${c.lojaLinx != null ? brl(c.lojaLinx) : "—"}</b></span>${c.lojaDif != null && Math.abs(c.lojaDif) > (S.cfg.tol || 0) ? `<span class="foot" style="flex-basis:100%">Só informação: diferença de ${brl(Math.abs(c.lojaDif))} aqui vem do Zé ou das maquininhas acima (lançamento em outra forma). Não precisa de baixa.</span>` : ""}</div></div>`;
    // iFood: a loja só recebe pago no app; outras formas só aparecem em dia antigo que já tenha valor nelas
    const ifood = `<div class="gaveta"><p class="subt">Total do iFood no portal (pago no app)</p>${camposForma(c.ifd.vendas, "ifd", (f) => f.tipo === "online" || (c.ifd.vendas || {})[f.id] != null)}
    <div class="result"><span>Total iFood: <b>${brl(iT.total)}</b></span><span>Pago no app (repasse do iFood): <b>${brl(iT.online)}</b></span>${iT.dinheiro || iT.maquininha || iT.outro ? `<span>Outras formas (dias antigos): <b>${brl(r2(iT.dinheiro + iT.maquininha + iT.outro))}</b></span>` : ""}</div></div>`;
    const on = ONLINE.filter((k) => c.pg[k])
      .map(
        (k) =>
          `<tr><td>${PG[k]}</td><td class="r num">${c.pg[k].n}</td><td class="r num">${brl(c.pg[k].v)}</td></tr>`,
      )
      .join("");
    const online = on
      ? `<div class="tablewrap"><table><thead><tr><th>Forma</th><th class="r">Pedidos</th><th class="r">Valor</th></tr></thead><tbody>${on}</tbody><tfoot><tr><td>Total online</td><td></td><td class="r num">${brl(c.tot.online)}</td></tr></tfoot></table></div>`
      : '<p class="lead">Sem pagamentos online neste turno.</p>';
    const alerts = c.alerts.length
      ? `<div class="alerts">${c.alerts.map((a) => `<div class="alert ${a.k}">${esc(a.t)}</div>`).join("")}</div>`
      : '<p class="lead">Nada fora do padrão neste turno.</p>';
    // pedidos
    const f = S.filtro;
    let ped = (t.pedidos || []).slice().sort((a, b) => (a.dt < b.dt ? -1 : 1));
    if (f.pg) ped = ped.filter((p) => p.p === f.pg);
    if (f.ent) ped = ped.filter((p) => (p.e || "-") === f.ent);
    if (f.st) ped = ped.filter((p) => situacao(p) === f.st);
    if (f.q) {
      const q = f.q.toLowerCase();
      ped = ped.filter(
        (p) =>
          String(p.n).includes(q.replace(/\s/g, "")) ||
          (p.e || "").toLowerCase().includes(q) ||
          (p.cl || "").toLowerCase().includes(q),
      );
    }
    const stOpts = [...new Set((t.pedidos || []).map(situacao))]
      .sort()
      .map((k) => `<option value="${esc(k)}" ${f.st === k ? "selected" : ""}>${esc(k)}</option>`)
      .join("");
    // relatório do histórico não traz subtotal/desconto/frete: só mostra essas colunas quando há valor
    const detalhe = (t.pedidos || []).some((p) => p.d || p.f || Math.abs(p.s - p.t) > 0.01);
    const nTot = ped.length;
    const lim = S.verTodos ? ped : ped.slice(0, 40);
    const entOpts = [...new Set((t.pedidos || []).map((p) => p.e || "-"))]
      .sort()
      .map(
        (k) =>
          `<option value="${esc(k)}" ${f.ent === k ? "selected" : ""}>${esc(k === "-" ? "Sem entregador" : nomeEnt(k))}</option>`,
      )
      .join("");
    const pgOpts = Object.keys(PG)
      .filter((k) => c.pg[k])
      .map((k) => `<option value="${k}" ${f.pg === k ? "selected" : ""}>${PG[k]}</option>`)
      .join("");
    const prow = lim
      .map((p) => {
        const bad = Math.abs(p.s - p.d + p.f - p.t) > 0.01;
        const quemLevou = p.e ? esc(nomeEnt(p.e)) : /retirada/i.test(p.en || "") ? "Retirada na loja" : "Sem entregador";
        const valores = detalhe
          ? `<td class="r num">${brl(p.s)}</td><td class="r num">${p.d ? brl(p.d) : "—"}</td><td class="r num">${p.f ? brl(p.f) : "—"}</td>`
          : "";
        const acoes = fech
          ? ""
          : p.m
            ? `<button class="btn small" type="button" data-ed-ped="${esc(p.n)}">Editar</button> <button class="btn small" type="button" data-rm-ped="${esc(p.n)}">Remover</button>`
            : p.x
              ? `<button class="btn small" type="button" data-vol-ped="${esc(p.n)}">Voltar a contar</button>`
              : (p.ea || (entregue(p) && !p.e && (p.p === "cartao" || p.p === "dinheiro") && !/retirada/i.test(p.en || ""))
                  ? `<button class="btn small" type="button" data-ed-ped="${esc(p.n)}">${p.e ? "Trocar entregador" : "Definir entregador"}</button> `
                  : "") + (entregue(p) ? `<button class="btn small danger" type="button" data-ex-ped="${esc(p.n)}">Excluir</button>` : "");
        const tagManual = p.m ? ` <span class="pill p-parcial" title="Lançado à mão${p.por ? " por " + esc(p.por) : ""}">manual</span>` : "";
        const nfmt = String(p.n).length === 9 ? String(p.n).replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3") : esc(p.n);
        const entrega = /retirada/i.test(p.en || "") ? "Retirada" : p.en ? esc(p.en) : p.e ? "Comum" : "—";
        return `<tr${entregue(p) ? "" : ' class="fora"'}>
          <td style="white-space:nowrap"><b class="mono">${nfmt}</b>${tagManual}<br><span class="foot mono">${p.dt.slice(8, 10)}/${p.dt.slice(5, 7)}/${p.dt.slice(0, 4)} - ${p.dt.slice(11, 16)}</span></td>
          <td><b>${p.cl ? esc(p.cl) : '<span class="foot">—</span>'}</b></td>
          <td><span class="pill ${pillSit(p)}">${esc(situacao(p))}</span><br><span class="foot">${p.x ? "por " + esc(p.x.por || "—") + (p.x.st ? " · no Zé: " + esc(p.x.st) : "") : quemLevou}</span></td>
          <td>${entrega}</td>
          <td>${PG[p.p] || esc(p.p)}</td>${valores}
          <td class="r num">${bad ? '<span title="Total diferente de subtotal − desconto + frete" class="d-bad">! </span>' : ""}${brl(p.t)}</td>
          ${fech ? "" : `<td class="r" style="white-space:nowrap">${acoes}</td>`}</tr>`;
      })
      .join("");
    const quem = fech && t.fechadoPor ? ` por ${esc(t.fechadoPor)}` : "";
    const aba = ["resumo", "saidas", "lancar", "pedidos"].includes(S.aba) ? S.aba : "resumo";
    const ABAS = [
      ["resumo", "Resumo"],
      ["saidas", "Sangrias e despesas"],
      ["lancar", "Lançar fechamento"],
      ["pedidos", "Pedidos"],
    ];
    const abas = `<nav class="abas" role="tablist">${ABAS.map(([k, n]) => `<button type="button" role="tab" class="aba${k === aba ? " on" : ""}" aria-selected="${k === aba}" data-aba="${k}">${n}${k === "saidas" && c.semDestino != null && c.semDestino > (S.cfg.tol || 0) ? ' <span class="aba-alerta" title="Saída sem destino">!</span>' : ""}</button>`).join("")}</nav>`;
    const conteudo = {
      resumo: htmlResumo(t, c) + htmlObsAuto(t, c) + (e.obs ? `<p class="r-obs"><b>Observação:</b> ${esc(e.obs)}</p>` : "") + htmlSangriasSemana(S.sel),
      saidas: `<section class="sec" id="sec-saidas"><h3>Saídas do caixa</h3><p class="lead">Tudo que saiu da gaveta: tipo, destino e comprovante. A soma tem que dar a sangria do Linx.</p>${htmlLinxSangrias(e, c.saidas || [], !!dis)}${htmlSaidas(c, dis)}</section>`,
      lancar: `<section class="sec"><h3>Fechamento do Linx</h3><p class="lead">${e.linx ? "Os valores do Linx chegam sozinhos pelo robô. Confira e digite o total de cada maquininha Stone." : "Digite os valores do fechamento do Linx e o total de cada maquininha Stone."}</p>${htmlLinxFechamento(e)}${balcao}</section><section class="sec"><h3 class="com-selo">${selo("ifood")}iFood</h3>${e.ifood && e.ifood.recebidoEm ? `<p class="auto-tag">${selo("ifood")}Preenchido com ${e.ifood.auto || 0} pedido(s) recebidos do iFood em ${new Date(e.ifood.recebidoEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}. Dá para corrigir qualquer valor à mão.</p>` : ""}${ifood}</section><section class="sec"><h3>Gaveta do caixa</h3>${gaveta}</section><section class="sec"><h3>Observações</h3><textarea id="obs" data-obs="1" rows="3" maxlength="5000" placeholder="Nenhuma observação" ${dis} style="width:100%;max-width:820px">${esc(e.obs || "")}</textarea></section><section class="sec"><h3>Alertas</h3>${alerts}</section><section class="sec"><details class="det-moto"><summary><h3 class="com-selo">${selo("ze")}Entregadores (opcional)</h3></summary>${motoboys}</details></section>`,
      pedidos: `${cards}<section class="sec"><h3 class="com-selo">${selo("ze")}Pago online · conferir com o repasse do Zé</h3><p class="lead">Esse dinheiro não passa pela loja. Ele deve aparecer no repasse do Zé; a conferência automática entra quando tivermos o relatório de repasses.</p>${online}</section><section class="sec"><h3 class="com-selo">${selo("ze")}Pedidos do turno</h3>
      <div class="toolbar"><input id="f-q" type="search" placeholder="Nº do pedido, cliente ou entregador" value="${esc(f.q)}" aria-label="Buscar pedido"><select id="f-pg" aria-label="Forma de pagamento"><option value="">Todas as formas</option>${pgOpts}</select><select id="f-ent" aria-label="Entregador"><option value="">Todos os entregadores</option>${entOpts}</select><select id="f-st" aria-label="Situação"><option value="">Todas as situações</option>${stOpts}</select><span class="foot">${nTot} pedido(s)</span>${fech ? "" : '<button class="btn small" type="button" data-act="novo-pedido">Adicionar pedido</button>'}</div>
      <div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Cliente</th><th>Status · entregador</th><th>Entrega</th><th>Pagamento</th>${detalhe ? '<th class="r">Subtotal</th><th class="r">Desconto</th><th class="r">Frete</th>' : ""}<th class="r">Valor</th>${fech ? "" : "<th></th>"}</tr></thead><tbody>${prow || `<tr><td colspan="10">Nenhum pedido com esse filtro.</td></tr>`}</tbody></table></div>
      ${nTot > 40 && !S.verTodos ? `<div><button class="btn small" type="button" data-act="todos">Mostrar os ${nTot} pedidos</button></div>` : ""}
      ${(t.pedidos || []).some((p) => p.m) ? '<p class="foot">Pedidos marcados como "manual" foram lançados à mão. Se um relatório do Zé importado depois trouxer o mesmo número, o pedido do relatório substitui o manual.</p>' : ""}
      <p class="foot">Importado de ${esc(t.arquivo || "relatório do Zé")}${t.importadoEm ? " em " + new Date(t.importadoEm).toLocaleString("pt-BR") : ""}.</p></section>${htmlPedidosIfood(t)}<section class="sec"><h3>Histórico de alterações</h3><p class="lead">Quem lançou ou mudou cada valor deste turno, e quando.</p><div id="hist"><p class="lead">Carregando…</p></div></section>`,
    }[aba];
    m.innerHTML = `<div class="head"><div><h2>Turno de ${L.wd} ${L.curto}/${L.ano}</h2><div class="sub"><span class="pill ${pc}">${pl}</span></div></div>
    <div class="actions">${S.usuario && S.usuario.admin ? `<button class="btn small" type="button" data-act="copiar-resumo" data-t="${S.sel}">Resumo do dia (WhatsApp)</button><button class="btn small" type="button" data-act="copiar-resumo" data-semana="1" data-t="${S.sel}">Resumo da semana (WhatsApp)</button>` : ""}<button class="btn small" type="button" data-act="csv">Baixar conferência (CSV)</button>${fech ? "" : `<button class="btn small" type="button" data-act="sangria-rapida">Registrar sangria</button><button class="btn small primary" type="button" data-act="fechar">Fechar o turno</button>`}${fech ? '<button class="btn small" type="button" data-act="reabrir">Reabrir o turno</button>' : ""}</div></div>
    ${fech ? `<div class="banner info">Turno fechado${quem}${t.fechadoEm ? " em " + new Date(t.fechadoEm).toLocaleString("pt-BR") : ""}. Reabra para corrigir algum valor.</div>` : ""}
    ${abas}
    <div class="aba-corpo${S.abaTroca || trocou ? " anima" : ""}">${conteudo}</div>`;
    S.abaTroca = false;
    m.classList.remove("entra");
    if (trocou) {
      void m.offsetWidth;
      m.classList.add("entra");
      contar(m);
    }
    loadHist(S.sel);
  }
  function baixar(nome, conteudo, tipo) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 800);
  }
  function baixarBackup() {
    const d = new Date();
    baixar(
      `backup-conferencia-${d.toISOString().slice(0, 10)}.json`,
      JSON.stringify({ turnos: S.turnos, config: S.cfg }, null, 1),
      "application/json",
    );
  }
  /* ---------- login/equipe ---------- */
  const campo = "width:100%;max-width:280px";
  // v2026.12.29a: o que aparece embaixo do nome: entrar com a senha, cadastrar a primeira ou pedir liberação
  const campoSenha = (id, rotulo) => `<label class="pin"><span>${rotulo}</span><input id="${id}" type="password" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="60"></label>`;
  const VER_SENHA = `<label class="ver-senha"><input type="checkbox" data-ver-senha> Mostrar a senha</label>`;
  function htmlSenha(p) {
    if (!p) return "";
    const nome = esc(p.nome);
    if (p.senha === "ok" || p.senha === "chave")
      return `${campoSenha("l-senha", p.senha === "ok" ? "Sua senha" : "Chave de emergência")}
        <button class="btn primary" type="submit">Entrar</button>
        ${p.senha === "ok" ? `<button type="button" class="reserva" data-esqueci>Esqueci a senha</button>` : ""}`;
    if (p.senha === "pedir")
      return `<h4>${nome}, sua senha precisa ser liberada</h4><p class="lead">Peça a um administrador. Depois volte aqui e cadastre uma senha nova.</p>
        <button class="btn primary" type="button" data-esqueci>Pedir liberação</button>`;
    return `<h4>${nome}, cadastre sua senha</h4><p class="lead">Crie uma senha só sua. Use pelo menos 6 caracteres, com letras e números.</p>
        ${p.senha === "confirmar" ? campoSenha("l-atual", "PIN antigo (só desta vez)") : ""}
        ${campoSenha("l-nova", "Senha nova")}${campoSenha("l-nova2", "Repita a senha nova")}${VER_SENHA}
        <button class="btn primary" type="submit">Cadastrar e entrar</button>
        ${p.senha === "confirmar" ? `<button type="button" class="reserva" data-esqueci>Não lembro o PIN antigo</button>` : ""}
        ${p.conectado ? `<button type="button" class="reserva" data-nao-sou>Não sou ${nome}</button>` : ""}`;
  }
  // v2027.01.01zk: entrada com a logomarca oficial; escolheu o nome, os outros somem e fica só a senha
  const ENT_MARCA = '<div class="ent-marca"><img src="/icones/caneco.svg" alt="Sertão Beer" width="200" height="200"></div>';
  function entTitulo() {
    const t = $("#l-tit");
    const p = t && (S.pessoas || []).find((x) => x.id === $("#l-quem").value);
    if (t) t.textContent = !p ? "Quem vai entrar?" : p.senha === "ok" ? "Digite sua senha" : p.senha === "chave" ? "Digite a chave" : "Falta a sua senha";
  }
  const focaSenha = () => {
    const i = document.querySelector(".login .pin input");
    if (i) i.focus();
  };
  function erroSenha(texto) {
    const c = $("#l-corpo");
    if (!c) return;
    let e = $("#l-erro");
    if (!e) {
      e = document.createElement("p");
      e.id = "l-erro";
      e.className = "aviso";
      e.setAttribute("role", "alert");
      c.insertBefore(e, c.querySelector(".btn.primary"));
    }
    e.textContent = texto ? texto.charAt(0).toUpperCase() + texto.slice(1) + "." : "";
  }
  // confere no navegador antes de mandar (o servidor confere de novo)
  function problemaSenha(a, b) {
    if (a.length < 6) return "A senha precisa ter pelo menos 6 caracteres";
    if (!/\p{L}/u.test(a) || !/\d/.test(a)) return "A senha precisa ter letras e números";
    if (a !== b) return "As duas senhas estão diferentes";
    return "";
  }
  // quem continuou conectado do tempo do PIN cria a senha assim que abre o site
  function telaCriarSenha(id, nome) {
    const p = { id: String(id), nome, senha: "cadastrar", conectado: true };
    S.online = false;
    S.turnos = {};
    S.pessoas = [p];
    S.usuario = null; // esconde o menu; a sessão continua valendo para provar quem é
    $("#turnos").innerHTML = "";
    $("#cfg").hidden = true;
    fecharModal();
    document.body.classList.remove("em-ajustes");
    mostrarUsuario();
    $("#main").innerHTML = `<div class="entrada ent-b so-senha">${ENT_MARCA}<form class="login tem" id="f-login" autocomplete="off"><input type="hidden" id="l-quem" value="${p.id}"><div class="l-corpo" id="l-corpo">${htmlSenha(p)}</div></form></div>`;
  }
  async function enviarLogin() {
    const id = $("#l-quem").value;
    const p = (S.pessoas || []).find((x) => x.id === id);
    if (!p) return telaLogin("Toque no seu nome antes de entrar.");
    S.ultimoQuem = id;
    const v = (q) => ($(q) ? $(q).value.trim() : "");
    if (p.senha === "ok" || p.senha === "chave") {
      if (!v("#l-senha")) return erroSenha("Digite a sua senha");
      return entrar("/api/login", { id: Number(id), senha: v("#l-senha") });
    }
    if (p.senha === "pedir") return;
    if (p.senha === "confirmar" && !v("#l-atual")) return erroSenha("Digite o PIN antigo");
    const ruim = problemaSenha(v("#l-nova"), v("#l-nova2"));
    if (ruim) return erroSenha(ruim);
    return entrar("/api/senha/cadastrar", { id: Number(id), senha: v("#l-nova"), atual: v("#l-atual") });
  }
  async function esqueciSenha() {
    const id = $("#l-quem").value;
    S.ultimoQuem = id;
    try {
      await api("POST", "/api/senha/esqueci", { id: Number(id) });
      telaLogin("Pedido enviado. Avise um administrador para ele liberar. Depois volte aqui e toque no seu nome.", true);
    } catch (err) {
      erroSenha(err.message);
    }
  }
  function abrirMinhaSenha() {
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="ms-t" style="max-width:460px"><h3 id="ms-t">Trocar minha senha</h3>
      <form id="f-minha-senha" class="minha-senha" autocomplete="off">${campoSenha("ms-atual", "Senha atual")}${campoSenha("ms-nova", "Senha nova")}${campoSenha("ms-nova2", "Repita a senha nova")}${VER_SENHA}
      <p class="d-bad" id="ms-erro" role="alert"></p><button class="btn primary" type="submit">Salvar senha nova</button></form></div>`;
    document.body.appendChild(div);
    $("#ms-atual").focus();
  }
  async function salvarMinhaSenha() {
    const v = (q) => $(q).value.trim();
    const ruim = v("#ms-atual") ? problemaSenha(v("#ms-nova"), v("#ms-nova2")) : "Digite a senha atual";
    if (ruim) return void ($("#ms-erro").textContent = ruim + ".");
    try {
      await api("POST", "/api/senha/trocar", { atual: v("#ms-atual"), senha: v("#ms-nova") });
      fecharModal();
      msg("Senha trocada. Nos outros aparelhos, entre de novo com a senha nova.", "ok");
    } catch (err) {
      if ($("#ms-erro")) $("#ms-erro").textContent = err.message.charAt(0).toUpperCase() + err.message.slice(1) + ".";
    }
  }
  async function telaLogin(aviso, avisoOk) {
    S.online = false;
    S.turnos = {};
    $("#turnos").innerHTML = "";
    $("#cfg").hidden = true;
    document.body.classList.remove("em-ajustes");
    mostrarUsuario();
    let lista = [];
    try {
      lista = await api("GET", "/api/equipe-publica");
    } catch (_) {}
    // a chave reserva ("Administrador") só aparece se ainda não há administrador cadastrado,
    // ou se alguém clicar em "Acesso de emergência"
    const temAdmin = lista.some((f) => f.admin);
    const comReserva = !temAdmin || S.reserva;
    const pessoas = lista.map((f) => ({ id: String(f.id), nome: f.nome, senha: f.senha || "ok" }));
    if (comReserva) pessoas.push({ id: "0", nome: "Administrador", senha: "chave" });
    const so1 = pessoas.length === 1;
    const marcado = so1 ? "0" : pessoas.some((p) => p.id === S.ultimoQuem) ? S.ultimoQuem : "";
    S.pessoas = pessoas;
    const chips = pessoas
      .map(
        (p) =>
          `<button type="button" class="chip" data-quem="${esc(p.id)}" aria-pressed="${p.id === marcado ? "true" : "false"}"><i aria-hidden="true">${esc(p.nome.charAt(0).toUpperCase())}</i><span>${esc(p.nome)}</span></button>`,
      )
      .join("");
    const vazio = !lista.length
      ? `<p class="lead">Nenhum funcionário cadastrado ainda. O administrador entra primeiro e cadastra a equipe no menu, em <b>Equipe e ajustes</b>.</p>`
      : "";
    $("#main").innerHTML = `<div class="entrada ent-b">
      ${ENT_MARCA}
      <form class="login${marcado ? " tem" : ""}" id="f-login" autocomplete="off">
        <h2 id="l-tit">${marcado ? "Digite sua senha" : "Quem vai entrar?"}</h2>
        ${vazio}${aviso ? `<p class="aviso${avisoOk ? " bom" : ""}" role="status">${esc(aviso)}</p>` : ""}
        <input type="hidden" id="l-quem" value="${marcado}">
        <div class="nomes" role="group" aria-label="Seu nome">${chips}${so1 ? "" : `<button type="button" class="l-troca" data-l-troca>Trocar</button>`}</div>
        <div class="l-corpo" id="l-corpo">${htmlSenha(pessoas.find((p) => p.id === marcado))}</div>
        ${comReserva ? "" : `<button type="button" class="reserva emerg" data-reserva>Acesso de emergência</button>`}
      </form>
    </div>`;
    entTitulo();
    setTimeout(() => {
      if (marcado !== "" && document.querySelector(".login .pin input")) focaSenha();
    }, 50);
  }
  function mostrarUsuario() {
    const el = $("#quem");
    const bt = $("#btn-sair");
    if (!el || !bt) return;
    if (S.usuario) {
      el.innerHTML = `<span><b>${esc(S.usuario.nome)}</b></span>`;
      el.title = S.usuario.admin ? "Usando agora · administrador" : "Usando agora";
      el.hidden = false;
      bt.hidden = false;
    } else {
      el.hidden = true;
      bt.hidden = true;
    }
    $("#btn-importar").hidden = !S.usuario;
    const admM = !!(S.usuario && S.usuario.admin);
    $("#btn-novo-turno").hidden = !admM;
    $("#btn-colar").hidden = !admM;
    $("#btn-config").hidden = !admM;
    if ($("#btn-minha-senha")) $("#btn-minha-senha").hidden = !S.usuario || S.usuario.nome === "Administrador"; // v2026.12.29a
    $("#btn-importar").hidden = !admM;
    $("#btn-online").hidden = !(S.usuario && S.usuario.admin);
    if ($("#btn-resultados")) $("#btn-resultados").hidden = !admM;
    if ($("#btn-lucro")) $("#btn-lucro").hidden = !admM;
    $("#btn-notas-robo").hidden = true; // virou o "Lançar notas fiscais" (um caminho só para todo mundo)
    const logado = !!S.usuario;
    $("#btn-menu").hidden = !logado;
    $("#btn-fontes").hidden = !logado;
    $("#btn-receber").hidden = !logado;
    $("#btn-sangrias").hidden = !admM;
    if ($("#btn-devolucoes")) $("#btn-devolucoes").hidden = !admM;
    if ($("#btn-gelar")) $("#btn-gelar").hidden = !logado;
    if ($("#btn-estoque-valor")) $("#btn-estoque-valor").hidden = !admM; // v2026.12.23i
    if ($("#btn-compras")) $("#btn-compras").hidden = !admM; // v2026.12.28a
    if ($("#btn-conc-stone")) $("#btn-conc-stone").hidden = !(S.usuario && S.usuario.admin);
    if ($("#btn-vasilhames")) $("#btn-vasilhames").hidden = !logado;
    if ($("#btn-motoboys")) $("#btn-motoboys").hidden = !mbPosso();
    $("#btn-fechar-caixa").hidden = !logado;
    $("#btn-sangria-rapida").hidden = !logado;
    $("#btn-produtos").hidden = !logado;
    if ($("#btn-mudar")) $("#btn-mudar").hidden = !logado; // v2026.12.29v
    if ($("#btn-nota-foto")) $("#btn-nota-foto").hidden = !logado;
    const mq = $("#menu-quem");
    if (mq)
      mq.innerHTML = logado
        ? `<span class="av" aria-hidden="true">${esc((S.usuario.nome || "?").charAt(0).toUpperCase())}</span><span><b>${esc(S.usuario.nome)}</b><small>${S.usuario.admin ? "Administrador" : "Equipe do caixa"}</small></span>`
        : "";
    if (!logado) fecharMenu();
  }
  function guardarSessao() {
    try {
      if (S.sessao) localStorage.setItem("conf-sessao", JSON.stringify({ t: S.sessao, u: S.usuario }));
      else localStorage.removeItem("conf-sessao");
    } catch (_) {}
    if (!S.sessao) gtApaga();
  }
  /* v2027.01.02a: os turnos que já vieram ficam guardados no aparelho, e ao abrir o site pede só os que mudaram (o mesmo pedido que a aba
     aberta já faz). Uma vez por dia baixa tudo de novo. Sair da conta apaga. Qualquer falha aqui = baixa tudo, como sempre foi */
  const gtBanco = (fazer) => new Promise((ok) => {
    const fim = setTimeout(() => ok(null), 700); // navegador que trava aqui não segura a abertura
    const r = (v) => { clearTimeout(fim); ok(v); };
    try {
      const a = indexedDB.open("conf-turnos", 1);
      a.onupgradeneeded = () => a.result.createObjectStore("t");
      a.onerror = a.onblocked = () => r(null);
      a.onsuccess = () => {
        try {
          const tx = a.result.transaction("t", "readwrite"), q = fazer(tx.objectStore("t"));
          tx.oncomplete = () => { a.result.close(); r(q ? q.result : true); };
          tx.onerror = tx.onabort = () => { a.result.close(); r(null); };
        } catch (_) { a.result.close(); r(null); }
      };
    } catch (_) { r(null); }
  });
  const gtApaga = () => gtBanco((l) => void l.clear());
  async function gtLer() {
    const g = await gtBanco((l) => l.get("tudo"));
    return g && g.marca && g.dia === hojeISO() && g.turnos ? g : null;
  }
  const gtGuarda = (turnos, marca, dia) => marca && gtBanco((l) => void (S.sessao && l.put({ turnos, marca, dia }, "tudo")));
  async function entrar(url, dados) {
    const bt = document.querySelector("#l-corpo .btn.primary");
    if (bt) bt.disabled = true;
    try {
      const r = await api("POST", url, dados);
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      S.sessao = r.token;
      S.usuario = { nome: r.nome, admin: r.admin, semMes: !!r.semMes };
      S.view = "painel";
      guardarSessao();
      mostrarUsuario();
      msg(`Olá, ${esc(r.nome)}. Na troca de turno, toque em <b>Trocar usuário</b> no Menu.`, "ok");
      await carregar();
      if (r.admin) {
        let eq = [];
        try {
          eq = await api("GET", "/api/equipe-publica");
        } catch (_) {}
        if (!eq.length)
          msg(
            `Nenhum funcionário cadastrado ainda. Cadastre a equipe para que cada um escolha o próprio nome na tela de entrada. <button class="btn small primary" type="button" data-act="abrir-equipe">Cadastrar funcionários</button>`,
            "info",
          );
      }
    } catch (err) {
      if (bt) bt.disabled = false;
      if (!$("#l-corpo")) return telaLogin(err.message);
      erroSenha(err.message);
      focaSenha();
    }
  }
  async function sair() {
    try {
      await api("POST", "/api/logout");
    } catch (_) {}
    S.sessao = "";
    S.usuario = null;
    S.ultimoQuem = ""; // trocar usuário mostra todos os nomes
    S.roboChecado = false;
    guardarSessao();
    msg("");
    telaLogin();
  }
  // v2027.01.01a: administrador que vê tudo, menos o faturamento do mês e do mês passado (liga e desliga em Equipe).
  // Nas telas de período ele escolhe no máximo 7 dias: a data que não foi mexida acompanha a outra.
  const semMes = () => !!(S.usuario && S.usuario.semMes);
  const passa7 = (de, ate) => (new Date(ate + "T12:00:00") - new Date(de + "T12:00:00")) / 864e5 > 6.5;
  function limita7(a, b) {
    if (!semMes() || !a.value || !b.value || !passa7(a.value, b.value)) return;
    const vai = (x, n) => { const d = new Date(x + "T12:00:00"); d.setDate(d.getDate() + n); return isoD(d); };
    if (document.activeElement === a) b.value = vai(a.value, 6);
    else a.value = vai(b.value, -6);
  }
  async function renderEquipe() {
    const el = $("#equipe");
    if (!el || !S.usuario || !S.usuario.admin) return;
    try {
      S.equipe = await api("GET", "/api/equipe");
    } catch (err) {
      el.innerHTML = `<p class="d-bad">${esc(err.message)}</p>`;
      return;
    }
    const dt = (v) => (v ? new Date(v).toLocaleString("pt-BR") : "—");
    const sSenha = (f) =>
      f.pediuSenha
        ? '<span class="pill p-dif">Esqueceu a senha</span>'
        : f.senha === "ok"
          ? '<span class="pill p-ok">Cadastrada</span>'
          : f.senha === "pedir"
            ? '<span class="pill p-pend">Prazo venceu</span>'
            : `<span class="pill p-pend">Falta cadastrar</span>${f.livreAte ? `<small class="foot" style="display:block">até ${new Date(f.livreAte).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</small>` : ""}`;
    const linhas = S.equipe
      .map(
        (f) => `<tr><td class="who">${esc(f.nome)}</td><td>${f.ativo ? '<span class="pill p-ok">Ativo</span>' : '<span class="pill p-pend">Desativado</span>'}</td>
        <td>${f.admin ? '<span class="pill p-fech">Administrador</span>' + (f.semMes ? '<small class="foot" style="display:block">sem o faturamento do mês</small>' : "") : `<span class="foot">Funcionário${f.motoboys ? "<br>+ Entregas Motoboy" : ""}</span>`}</td>
        <td>${sSenha(f)}</td>
        <td class="mono" style="white-space:nowrap">${dt(f.ultimo_acesso)}</td>
        <td><div class="actions"><button class="btn small${f.pediuSenha ? " primary" : ""}" type="button" data-eq-senha="${f.id}">Liberar senha nova</button>
        <button class="btn small" type="button" data-eq-admin="${f.id}" data-v="${f.admin ? 0 : 1}">${f.admin ? "Tirar administrador" : "Tornar administrador"}</button>
        ${f.admin && !semMes() && f.nome !== S.usuario.nome ? `<button class="btn small" type="button" data-eq-mes="${f.id}" data-v="${f.semMes ? 0 : 1}">${f.semMes ? "Mostrar faturamento do mês" : "Esconder faturamento do mês"}</button>` : ""}
        ${f.admin ? "" : `<button class="btn small" type="button" data-eq-moto="${f.id}" data-v="${f.motoboys ? 0 : 1}">${f.motoboys ? "Tirar Entregas Motoboy" : "Liberar Entregas Motoboy"}</button>`}
        <button class="btn small" type="button" data-eq-ativo="${f.id}" data-v="${f.ativo ? 0 : 1}">${f.ativo ? "Desativar" : "Reativar"}</button>
        <button class="btn small" type="button" data-eq-hist="${esc(f.nome)}">Ver o que fez</button>
        ${f.lancou ? "" : `<button class="btn small" type="button" data-eq-excluir="${f.id}">Excluir</button>`}</div></td></tr>`,
      )
      .join("");
    el.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Funcionário</th><th>Situação</th><th>Acesso</th><th>Senha</th><th>Último acesso</th><th></th></tr></thead>
      <tbody>${linhas || '<tr><td colspan="6">Nenhum funcionário cadastrado.</td></tr>'}</tbody></table></div>
      <form class="toolbar" id="f-novo" autocomplete="off"><input id="n-nome" placeholder="Nome do funcionário" aria-label="Nome do funcionário" style="max-width:220px">
      <label class="foot" style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="n-admin"> Administrador</label>
      <button class="btn small primary" type="submit">Cadastrar</button></form>
      <p class="foot">Cada pessoa cria a própria senha ao tocar no nome dela na tela de entrada. Se alguém esquecer, use "Liberar senha nova": a pessoa tem 48 horas para cadastrar outra (administrador, 2 horas).</p>
      <p class="foot">Administrador cadastra e desativa a equipe, muda formas de pagamento e maquininhas, confere o online e vê o histórico geral. "Excluir" só aparece para quem ainda não lançou nada nos turnos (por exemplo, cadastrado por engano). Quem já lançou valores só pode ser desativado, para não perder o registro de quem fez o quê.</p>`;
  }
  async function renderHistGeral(pessoa) {
    const el = $("#hist-geral");
    if (!el) return;
    el.innerHTML = '<p class="lead">Carregando…</p>';
    try {
      const l = await api("GET", "/api/historico" + (pessoa ? "?pessoa=" + encodeURIComponent(pessoa) : ""));
      const nomes = ["", "Administrador", ...S.equipe.map((f) => f.nome)];
      const sel = `<div class="toolbar"><label class="foot" for="hg-pessoa">Pessoa</label><select id="hg-pessoa">${nomes
        .map((n) => `<option value="${esc(n)}" ${n === (pessoa || "") ? "selected" : ""}>${n ? esc(n) : "Todas"}</option>`)
        .join("")}</select><span class="foot">${l.length} registro(s), os mais recentes primeiro</span></div>`;
      el.innerHTML =
        sel +
        (l.length
          ? `<div class="tablewrap"><table><thead><tr><th>Quando</th><th>Quem</th><th>Turno</th><th>O quê</th><th>Detalhe</th></tr></thead><tbody>${l
              .map(
                (h) =>
                  `<tr><td class="mono" style="white-space:nowrap">${esc(new Date(h.quando).toLocaleString("pt-BR"))}</td><td>${esc(h.usuario)}</td><td class="mono">${h.turno ? esc(dLabel(h.turno).curto) : "—"}</td><td>${esc(ACAO[h.acao] || h.acao)}</td><td class="foot">${esc(descreve(h))}</td></tr>`,
              )
              .join("")}</tbody></table></div>`
          : '<p class="lead">Nenhum registro.</p>');
    } catch (err) {
      el.innerHTML = `<p class="d-bad">${esc(err.message)}</p>`;
    }
  }
  const ACAO = {
    lançamento: "Lançamento",
    importar: "Importação",
    "fechar turno": "Fechou o turno",
    "reabrir turno": "Reabriu o turno",
    "excluir turno": "Excluiu o turno",
    "carga inicial": "Carga inicial",
    entrou: "Entrou no sistema",
    "cadastrou a própria senha": "Cadastrou a senha",
    "trocou a própria senha": "Trocou a senha",
    "esqueceu a senha": "Esqueceu a senha",
    saiu: "Saiu do sistema",
    ajustes: "Mudou os ajustes",
    restaurar: "Restaurou backup",
    "cadastrou funcionário": "Cadastrou funcionário",
    "alterou funcionário": "Alterou funcionário",
    "conferência do online": "Conferência do online",
    "excluiu funcionário": "Excluiu funcionário",
    "pedido manual": "Pedido",
    "abriu turno": "Abriu o turno",
    "importar ifood": "Pedidos do iFood",
  };
  function descreve(h) {
    try {
      const d = JSON.parse(h.detalhe || "null");
      if (!d) return "";
      if (d.pedidos != null) return `${d.pedidos} pedidos${d.arquivo ? " · " + d.arquivo : ""}`;
      if (h.acao === "cadastrou funcionário" || h.acao === "excluiu funcionário") return d.nome || "";
      if (h.acao === "pedido manual")
        return d.acao === "entregador"
          ? `Definiu o entregador do pedido ${d.n || ""}: ${d.e || "—"}`
          : d.acao === "excluiu" || d.acao === "voltou"
            ? `${d.acao === "excluiu" ? "Excluiu da conta" : "Voltou a contar"} o pedido ${d.n || ""}${d.cl ? " · " + d.cl : ""}${d.t != null ? " · " + brl(d.t) : ""}`
            : `${d.acao === "removeu" ? "Removeu" : d.acao === "editou" ? "Editou" : "Adicionou"} o pedido ${d.n || ""}${d.cl ? " · " + d.cl : ""}${d.t != null ? " · " + brl(d.t) : ""}`;
      if (h.acao === "alterou funcionário")
        return `${d.nome || ""}${d.pin ? " · PIN trocado" : ""}${d.senha ? " · senha nova liberada" : ""}${d.ativo === false ? " · desativado" : d.ativo === true ? " · reativado" : ""}`;
      if (h.acao === "ajustes" && d.maquininhas)
        return `maquininhas do balcão: ${d.maquininhas
          .filter((m) => m.ativo !== false)
          .map((m) => m.nome)
          .join(", ")}`;
      if (h.acao === "ajustes")
        return d.formas
          ? `formas de pagamento: ${d.formas
              .filter((f) => f.ativo !== false)
              .map((f) => f.nome)
              .join(", ")}`
          : `corte ${d.corte ?? "—"}h · tolerância ${brl(d.tol)}`;
      const ent = d.entradas || {};
      const out = [];
      const vv = (x) => (x == null ? "apagado" : brl(x));
      const fl = { din: "dinheiro", deb: "Stone débito", cre: "Stone crédito", pix: "Stone Pix", car: "Stone total" };
      for (const [k, v] of Object.entries(ent.entregadores || {})) {
        const separado = MAQ.some(([f]) => f in v);
        for (const [f, x] of Object.entries(v)) {
          if (f === "car" && separado) continue;
          out.push(`${nomeEnt(k)} · ${fl[f] || f}: ${vv(x)}`);
        }
      }
      for (const [id, x] of Object.entries((ent.balcao || {}).vendas || {})) out.push(`Balcão · ${nomeForma(id)}: ${vv(x)}`);
      if (ent.balcao && "maquininha" in ent.balcao) out.push(`Balcão · maquininha Stone: ${vv(ent.balcao.maquininha)}`);
      for (const [id, x] of Object.entries((ent.balcao || {}).maqs || {})) out.push(`Balcão · ${nomeMaq(id)}: ${vv(x)}`);
      for (const [id, x] of Object.entries((ent.ifood || {}).vendas || {})) out.push(`iFood · ${nomeForma(id)}: ${vv(x)}`);
      if ("obs" in ent) out.push(ent.obs ? `Observação: ${String(ent.obs).slice(0, 120)}` : "Observação apagada");
      const gl = {
        saldoInicial: "saldo inicial",
        balcao: "balcão em dinheiro",
        sangria: "sangrias",
        contagem: "contagem",
      };
      for (const [f, x] of Object.entries(ent.gaveta || {}))
        out.push(`Gaveta · ${gl[f] || f}: ${x == null ? "apagado" : brl(x)}`);
      return out.join("; ");
    } catch (_) {
      return "";
    }
  }
  async function loadHist(id) {
    const el = $("#hist");
    if (!el) return;
    const key = id + ":" + S.versao;
    if (S.hist[key]) {
      el.innerHTML = S.hist[key];
      return;
    }
    try {
      const l = await api("GET", "/api/historico?turno=" + encodeURIComponent(id));
      const html = l.length
        ? `<div class="tablewrap"><table><thead><tr><th>Quando</th><th>Quem</th><th>O quê</th><th>Detalhe</th></tr></thead><tbody>${l
            .slice(0, 60)
            .map(
              (h) =>
                `<tr><td class="mono" style="white-space:nowrap">${esc(new Date(h.quando).toLocaleString("pt-BR"))}</td><td>${esc(h.usuario)}</td><td>${esc(ACAO[h.acao] || h.acao)}</td><td class="foot">${esc(descreve(h))}</td></tr>`,
            )
            .join("")}</tbody></table></div>`
        : '<p class="lead">Nenhuma alteração registrada neste turno.</p>';
      S.hist = { [key]: html };
      if (S.sel === id) {
        const e2 = $("#hist");
        if (e2) e2.innerHTML = html;
      }
    } catch (_) {}
  }

  /* ---------- pedido manual ---------- */
  const SITUACOES = ["Entregue", "Cancelado: usuário", "Cancelado: PDV", "Cancelado: entregador", "Expirado"];
  function fecharModal() {
    const m = $("#modal");
    if (m) m.remove();
    S.fs = null;
  }
  function abrirNovoPedido(nEdit) {
    const id = S.sel;
    const t = S.turnos[id];
    if (!t || t.status === "fechado") return;
    fecharModal();
    const ex = nEdit != null ? (t.pedidos || []).find((x) => String(x.n) === String(nEdit)) : null;
    if (nEdit != null && !ex) return;
    const imp = ex && !ex.m; // veio do relatório do Zé: só o entregador muda
    const emails = [...new Set(Object.values(S.turnos).flatMap((x) => (x.pedidos || []).map((p) => p.e).filter(Boolean)))].sort(
      (a, b) => nomeEnt(a).localeCompare(nomeEnt(b)),
    );
    const L = dLabel(id);
    const st = campo.replace("max-width:280px;", "");
    const sel = (a, b) => (a === b ? " selected" : "");
    const opt = (v, l, s) => `<option value="${esc(v)}"${s ? " selected" : ""}>${esc(l)}</option>`;
    const dis = imp ? " disabled" : "";
    const eAtual = ex ? (ex.e ? ex.e : /retirada/i.test(ex.en || "") ? "__ret" : "") : "";
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-pedido" autocomplete="off">
      <input type="hidden" id="np-orig" value="${ex ? esc(ex.n) : ""}">
      <h3>${ex ? (imp ? "Entregador do pedido " + esc(ex.n) : "Editar o pedido " + esc(ex.n)) : `Adicionar pedido ao turno de ${L.wd} ${L.curto}`}</h3>
      <p class="foot">${
        imp
          ? "Este pedido veio do relatório do Zé, então só o entregador pode ser mudado aqui. A mudança fica no histórico com o seu nome e é mantida se o relatório for importado de novo."
          : 'Use para uma venda que não veio no relatório do Zé. Ela fica marcada como "manual", com o seu nome, e entra na conferência como as outras.'
      }</p>
      <div class="mgrid">
        <div class="field"><label for="np-n">Nº do pedido</label><input id="np-n" inputmode="numeric" style="${st}" value="${ex ? esc(ex.n) : ""}" required${dis}></div>
        <div class="field"><label for="np-dt">Data e hora</label><input id="np-dt" type="datetime-local" value="${ex ? ex.dt.slice(0, 16) : id.slice(2) + "T12:00"}" style="${st}" required${dis}></div>
        <div class="field"><label for="np-cl">Cliente</label><input id="np-cl" style="${st}" maxlength="60" value="${ex ? esc(ex.cl || "") : ""}"${dis}></div>
        <div class="field"><label for="np-e">Entregador</label><select id="np-e" style="${st}">${opt("", "Sem entregador", eAtual === "")}${opt("__ret", "Retirada na loja", eAtual === "__ret")}${emails.map((e) => opt(e, nomeEnt(e), eAtual === e)).join("")}</select></div>
        <div class="field"><label for="np-p">Pagamento</label><select id="np-p" style="${st}"${dis}>${Object.entries(PG)
          .map(([k, v]) => `<option value="${k}"${sel(ex && ex.p, k)}>${esc(v)}</option>`)
          .join("")}</select></div>
        <div class="field"><label for="np-st">Situação</label><select id="np-st" style="${st}"${dis}>${[...new Set([...(ex ? [situacao(ex)] : []), ...SITUACOES])]
          .map((s) => opt(s, s, ex && situacao(ex) === s))
          .join("")}</select></div>
        <div class="field"><label for="np-t">Valor total (R$)</label><input id="np-t" inputmode="decimal" placeholder="0,00" style="${st}" value="${ex ? fmtIn(ex.t) : ""}" required${dis}></div>
      </div>
      <p class="d-bad" id="np-erro"></p>
      <div class="actions"><button class="btn" type="button" data-act="cancelar-pedido">Cancelar</button><button class="btn primary" type="submit">${ex ? "Salvar" : "Adicionar pedido"}</button></div>
    </form>`;
    document.body.appendChild(div);
    (imp ? $("#np-e") : $("#np-n")).focus();
  }
  function salvarNovoPedido() {
    const id = S.sel;
    const t = S.turnos[id];
    const erro = (x) => {
      $("#np-erro").textContent = x;
    };
    if (!t || t.status === "fechado") return erro("Este turno está fechado. Reabra para mudar os pedidos.");
    const orig = $("#np-orig").value;
    const ex = orig ? (t.pedidos || []).find((x) => String(x.n) === orig) : null;
    const ev = $("#np-e").value;
    if (ex && !ex.m) {
      // pedido do relatório: só o entregador
      const novo = Object.assign({}, ex, {
        e: ev === "__ret" ? "" : ev,
        en: ev === "__ret" ? "Retirada" : /retirada/i.test(ex.en || "") ? "" : ex.en || "",
        ea: true,
      });
      const pedidos = (t.pedidos || []).map((x) => (x === ex ? novo : x));
      S.turnos[id] = Object.assign({}, t, { pedidos });
      fecharModal();
      render();
      const quem = ev === "__ret" ? "Retirada na loja" : nomeEnt(ev);
      msg(`Entregador do pedido ${esc(ex.n)}: ${esc(quem)}.`, "ok");
      write(id, () => api("PATCH", "/api/turnos/" + id, { pedidos, manual: { acao: "entregador", n: ex.n, e: quem, t: ex.t } }));
      return;
    }
    const n = $("#np-n").value.replace(/\s/g, "");
    if (!/^\d{3,20}$/.test(n)) return erro("Digite o número do pedido, só com números.");
    if ((t.pedidos || []).some((p) => String(p.n) === n && p !== ex)) return erro("Já existe um pedido com esse número neste turno.");
    const dtv = $("#np-dt").value;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dtv)) return erro("Preencha a data e a hora do pedido.");
    const dt = dtv + ":00";
    if (turnoDe(dt) !== id) return erro(`Essa data e hora pertence ao turno de ${dLabel(turnoDe(dt)).curto}, não a este.`);
    const total = parseMoney($("#np-t").value);
    if (total == null || !(total > 0)) return erro("Digite o valor total do pedido.");
    const ped = {
      n,
      dt,
      e: ev === "__ret" ? "" : ev,
      en: ev === "__ret" ? "Retirada" : "",
      p: $("#np-p").value,
      s: r2(total),
      d: 0,
      f: 0,
      t: r2(total),
      st: $("#np-st").value,
      cl: $("#np-cl").value.trim().slice(0, 60),
      m: true,
      por: ex ? ex.por : S.usuario ? S.usuario.nome : "",
      em: ex ? ex.em : new Date().toISOString(),
    };
    const pedidos = [...(t.pedidos || []).filter((x) => x !== ex), ped].sort((a, b) => (a.dt < b.dt ? -1 : 1));
    S.turnos[id] = Object.assign({}, t, { pedidos });
    fecharModal();
    render();
    msg(`Pedido ${esc(n)} ${ex ? "alterado" : "adicionado ao turno"}.`, "ok");
    write(id, () =>
      api("PATCH", "/api/turnos/" + id, { pedidos, manual: { acao: ex ? "editou" : "adicionou", n, t: ped.t, cl: ped.cl, p: ped.p } }),
    );
  }
  /* ---------- conferência do online (repasses do Zé e do iFood) ---------- */
  function vendasOnline(plat, de, ate) {
    const tipos = {};
    let total = 0,
      n = 0,
      taxasPl = 0,
      liqPl = 0,
      diasPl = 0;
    for (const [id, t] of Object.entries(S.turnos)) {
      const dia = id.slice(2);
      if (dia < de || dia > ate) continue;
      if (plat === "ze") {
        for (const p of (t.pedidos || []).filter(entregue)) {
          if (!ONLINE.includes(p.p)) continue;
          tipos[PG[p.p]] = r2((tipos[PG[p.p]] || 0) + p.t);
          total += p.t;
          n++;
        }
      } else {
        for (const [fid, v] of Object.entries(((t.entradas || {}).ifood || {}).vendas || {})) {
          const fm = formas().find((f) => f.id === fid) || FORMAS_PADRAO.find((f) => f.id === fid);
          if (v == null || !fm || fm.tipo !== "online") continue;
          tipos[fm.nome] = r2((tipos[fm.nome] || 0) + v);
          total += v;
          n++;
        }
        const ii = (t.entradas || {}).ifood || {};
        if (ii.taxasApp != null) {
          taxasPl += ii.taxasApp;
          liqPl += ii.liqApp || 0;
          diasPl++;
        }
      }
    }
    return { tipos, total: r2(total), n, taxasPl: r2(taxasPl), liqPl: r2(liqPl), diasPl };
  }
  function salvarRepasses(l) {
    S.cfg = Object.assign({}, S.cfg, { repasses: l });
    write("config", () => api("PUT", "/api/config", { repasses: l }));
  }
  function abrirOnline() {
    fecharModal();
    const hoje = hojeISO();
    const seg = new Date();
    seg.setDate(seg.getDate() - ((seg.getDay() + 6) % 7) - 7);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const de0 = iso(seg);
    const ate0 = iso(new Date(seg.getTime() + 6 * 864e5));
    const dd = (x) => x.slice(8, 10) + "/" + x.slice(5, 7);
    const lista = (S.cfg.repasses || [])
      .filter((r) => !semMes() || !passa7(r.de, r.ate))
      .sort((a, b) => (a.de < b.de ? 1 : -1))
      .map((r) => {
        const esp = r2((r.vendas || 0) - (r.taxas || 0));
        const dif = r.recebido == null ? null : r2(r.recebido - esp);
        return `<tr><td>${r.plataforma === "ze" ? "Zé Delivery" : "iFood"}</td><td class="num">${dd(r.de)} a ${dd(r.ate)}</td><td class="r num">${brl(r.vendas)}</td><td class="r num">${brl(r.taxas)}</td><td class="r num">${brl(r.recebido)}</td><td class="r diff ${dcls(dif)}">${dtxt(dif)}</td><td class="foot">${esc(r.por || "")}${r.obs ? " · " + esc(r.obs) : ""}</td><td><button class="btn small" type="button" data-rm-rep="${esc(r.id)}">Apagar</button></td></tr>`;
      })
      .join("");
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-online" autocomplete="off" style="max-width:920px">
      <h3>Conferência do pagamento online</h3>
      <p class="foot">O site soma as vendas pagas pelo app no período (Zé: Pix, Nubank e crédito online dos pedidos entregues; iFood: formas do tipo online lançadas nos turnos). Digite as taxas e o valor que caiu na conta, tirados do extrato de repasses da plataforma. Diferença = recebido − (vendas − taxas).</p>
      <div class="mgrid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
        <div class="field"><label for="on-plat">Plataforma</label><select id="on-plat"><option value="ze">Zé Delivery</option><option value="ifood">iFood</option></select></div>
        <div class="field"><label for="on-de">De</label><input id="on-de" type="date" value="${de0}" max="${hoje}"></div>
        <div class="field"><label for="on-ate">Até</label><input id="on-ate" type="date" value="${ate0}" max="${hoje}"></div>
        <div class="field"><label for="on-taxas">Taxas e comissões (R$)</label><input id="on-taxas" class="money" inputmode="decimal" placeholder="0,00"></div>
        <div class="field"><label for="on-rec">Recebido na conta (R$)</label><input id="on-rec" class="money" inputmode="decimal" placeholder="0,00"></div>
      </div>
      <div class="field"><label for="on-obs">Observação</label><input id="on-obs" maxlength="300" placeholder="Ex.: repasse do dia 12/11, extrato do portal"></div>
      <div class="result" id="on-res" style="border-top:0;padding-top:0"></div>
      <div class="actions"><button class="btn" type="button" data-act="cancelar-pedido">Fechar</button><button class="btn primary" type="submit">Salvar conferência</button></div>
      <div class="tablewrap"><table><thead><tr><th>Plataforma</th><th>Período</th><th class="r">Vendas online</th><th class="r">Taxas</th><th class="r">Recebido</th><th class="r">Diferença</th><th>Quem e observação</th><th></th></tr></thead>
      <tbody>${lista || '<tr><td colspan="8" class="foot">Nenhuma conferência salva ainda.</td></tr>'}</tbody></table></div>
    </form>`;
    document.body.appendChild(div);
    atualizaOnline();
  }
  function atualizaOnline() {
    const el = $("#on-res");
    if (!el) return;
    limita7($("#on-de"), $("#on-ate"));
    const plat = $("#on-plat").value,
      de = $("#on-de").value,
      ate = $("#on-ate").value;
    if (!de || !ate || ate < de) {
      el.innerHTML = '<span class="d-bad">Escolha um período válido.</span>';
      return;
    }
    const v = vendasOnline(plat, de, ate);
    const txDig = parseMoney($("#on-taxas").value);
    // sem taxas digitadas, usa as taxas da planilha do iFood (quando todos os turnos do período vieram dela)
    const tx = txDig == null && plat === "ifood" && v.diasPl ? v.taxasPl : txDig || 0;
    const rec = parseMoney($("#on-rec").value);
    const esp = r2(v.total - tx);
    const dif = rec == null ? null : r2(rec - esp);
    const det = Object.entries(v.tipos)
      .map(([k, x]) => `${esc(k)}: <b>${brl(x)}</b>`)
      .join("</span><span>");
    el.innerHTML = `<span>Vendas online no período: <b>${brl(v.total)}</b>${plat === "ze" ? ` (${v.n} pedidos)` : ""}</span>${det ? `<span>${det}</span>` : ""}${plat === "ifood" && v.diasPl ? `<span class="foot">Pela planilha do iFood (${v.diasPl} turno(s)): taxas e comissões ${brl(v.taxasPl)} · valor líquido ${brl(v.liqPl)}</span>` : ""}<span>Esperado na conta: <b>${brl(esp)}</b></span><span>Diferença: <b class="${dcls(dif)}">${dtxt(dif)}</b></span>${
      v.n ? "" : '<span class="foot">Nenhuma venda online encontrada nesse período. Confira se os turnos foram importados.</span>'
    }`;
  }
  function salvarOnline() {
    const plat = $("#on-plat").value,
      de = $("#on-de").value,
      ate = $("#on-ate").value;
    if (!de || !ate || ate < de) return msg("Escolha um período válido.");
    const rec = parseMoney($("#on-rec").value);
    if (rec == null) return msg("Digite o valor que caiu na conta.");
    const v = vendasOnline(plat, de, ate);
    const r = {
      id: "r" + Date.now().toString(36),
      plataforma: plat,
      de,
      ate,
      vendas: v.total,
      taxas: parseMoney($("#on-taxas").value) || 0,
      recebido: rec,
      obs: $("#on-obs").value.trim(),
      por: S.usuario ? S.usuario.nome : "",
      em: new Date().toISOString(),
    };
    salvarRepasses([...(S.cfg.repasses || []), r]);
    msg("Conferência do online salva.", "ok");
    abrirOnline();
  }
  function abrirNovoTurno() {
    fecharModal();
    const st = campo.replace("max-width:280px;", "");
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-turno" autocomplete="off">
      <h3>Abrir um turno sem relatório do Zé</h3>
      <p class="foot">Use quando precisar lançar o caixa de um dia cujo relatório do Zé ainda não foi importado. Quando o relatório chegar, é só importar: os pedidos entram neste mesmo turno e os valores lançados continuam.</p>
      <div class="field"><label for="nt-d">Dia do turno</label><input id="nt-d" type="date" value="${hojeISO()}" style="${st}" required></div>
      <p class="d-bad" id="nt-erro"></p>
      <div class="actions"><button class="btn" type="button" data-act="cancelar-pedido">Cancelar</button><button class="btn primary" type="submit">Abrir turno</button></div>
    </form>`;
    document.body.appendChild(div);
    $("#nt-d").focus();
  }
  async function salvarNovoTurno() {
    const d = $("#nt-d").value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      $("#nt-erro").textContent = "Escolha o dia.";
      return;
    }
    const id = "t-" + d;
    fecharModal();
    if (!S.turnos[id]) {
      const body = { data: d, pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
      S.turnos[id] = body;
      await write(id, () => api("PUT", "/api/turnos/" + id, Object.assign({ manual: { acao: "abriu turno" } }, body)));
      msg(`Turno de ${dLabel(id).curto} aberto.`, "ok");
    } else msg(`O turno de ${dLabel(id).curto} já existe; ele foi selecionado.`, "info");
    S.sel = id;
    S.verTodos = false;
    render();
  }
  function removerPedido(n) {
    const id = S.sel;
    const t = S.turnos[id];
    const p = (t.pedidos || []).find((x) => String(x.n) === String(n));
    if (!p || !p.m || t.status === "fechado") return;
    if (!confirm(`Remover o pedido manual ${n}${p.cl ? " (" + p.cl + ")" : ""}, de ${brl(p.t)}?`)) return;
    const pedidos = (t.pedidos || []).filter((x) => x !== p);
    S.turnos[id] = Object.assign({}, t, { pedidos });
    render();
    msg(`Pedido ${esc(n)} removido.`, "ok");
    write(id, () => api("PATCH", "/api/turnos/" + id, { pedidos, manual: { acao: "removeu", n: p.n, t: p.t, cl: p.cl } }));
  }

  // tira (ou devolve) um pedido da conta sem apagá-lo: fica na lista, riscado, e reimportar não o traz de volta
  function excluirPedido(n, volta) {
    const id = S.sel;
    const t = S.turnos[id];
    const p = (t.pedidos || []).find((x) => String(x.n) === String(n));
    if (!p || t.status === "fechado") return;
    const quem = `${nfPed(p.n)}${p.cl ? " (" + p.cl + ")" : ""}, de ${brl(p.t)}`;
    if (volta) {
      if (!confirm(`Voltar a contar o pedido ${quem}?`)) return;
    } else if (!confirm(`Excluir o pedido ${quem} da conta do caixa?\n\nUse para pedido cancelado que o site mostra como entregue. Ele continua na lista, riscado, e não entra mais nos totais.`)) return;
    const novo = Object.assign({}, p);
    if (volta) delete novo.x;
    else novo.x = { por: S.usuario ? S.usuario.nome : "", em: new Date().toISOString(), st: p.st || "" };
    const pedidos = (t.pedidos || []).map((x) => (x === p ? novo : x));
    S.turnos[id] = Object.assign({}, t, { pedidos });
    render();
    msg(volta ? `Pedido ${esc(nfPed(n))} voltou a contar.` : `Pedido ${esc(nfPed(n))} excluído da conta.`, "ok");
    write(id, () => api("PATCH", "/api/turnos/" + id, { pedidos, manual: { acao: volta ? "voltou" : "excluiu", n: p.n, t: p.t, cl: p.cl } }));
  }

  /* ---------- conferência pedido por pedido: lançado no Linx, descontos e Stone ---------- */
  // forma de pagamento que o pedido do Zé deve ter no Linx
  function formaLinx(p) {
    if (ONLINE.includes(p.p)) return "No Linx: Zé Delivery";
    if (p.p === "dinheiro") return "No Linx: Dinheiro";
    return "No Linx: como pagou (cartão, Pix ou dinheiro)";
  }
  const nfPed = (n) => (String(n).length === 9 ? String(n).replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3") : String(n));
  function dicaDesconto(c) {
    if (!(c.linxDesc > 0)) return "";
    const z = c.zeDifBruto;
    if (z != null && z < 0 && Math.abs(Math.abs(z) - c.linxDesc) <= Math.max(5, c.linxDesc * 0.05))
      return `A falta do Zé (${brl(Math.abs(z))}) é quase igual aos descontos dados no Linx (${brl(c.linxDesc)}): provavelmente foi dado desconto em pedido do Zé pago pelo app.`;
    return `Teve ${brl(c.linxDesc)} de desconto no Linx. Pedido do Zé pago pelo app não pode ter desconto no Linx.`;
  }
  // cruza os pedidos do Zé pagos na entrega com as vendas da Stone (mesmo valor, até 4h depois do pedido)
  function cruzarStone(t, c) {
    if (!c.stoneImp || !Array.isArray(c.stoneImp.trans)) return null;
    const trans = c.stoneImp.trans.map((x) => ({ ...x, usada: false }));
    const semPar = [];
    for (const p of (t.pedidos || []).filter((p) => entregue(p) && p.p === "cartao").sort((a, b) => (a.dt < b.dt ? -1 : 1))) {
      const ini = new Date(p.dt).getTime() - 30 * 60000,
        fim = new Date(p.dt).getTime() + 4 * 3600000;
      const x = trans.find((x) => !x.usada && Math.round(x.v * 100) === Math.round(p.t * 100) && (!x.dt || (new Date(x.dt).getTime() >= ini && new Date(x.dt).getTime() <= fim)));
      if (x) x.usada = true;
      else semPar.push(p);
    }
    return { semPar, comPar: (t.pedidos || []).filter((p) => entregue(p) && p.p === "cartao").length - semPar.length };
  }

  /* ---------- vendas da Stone (planilha do portal ou texto da página) ---------- */
  const SEM_VENDA = /cancel|estorn|negad|recusad|n[ãa]o autoriz|desfeit|chargeback|contesta|falh/i;
  function dataHoraStone(v, hora) {
    let d = null;
    if (v instanceof Date && !isNaN(v)) d = v;
    else if (typeof v === "number" && v > 30000 && v < 80000) d = new Date(Math.round((v - 25569) * 86400000) + new Date().getTimezoneOffset() * 60000);
    else if (v != null) {
      const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/) || String(v).match(/(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
      if (m) {
        const iso = /^\d{4}/.test(m[1]);
        const [y, mo, da] = iso ? [+m[1], +m[2], +m[3]] : [(m[3].length === 2 ? 2000 : 0) + +m[3], +m[2], +m[1]];
        d = new Date(y, mo - 1, da, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
      }
    }
    if (!d) return null;
    if (hora != null) {
      const h = hora instanceof Date ? [hora.getHours(), hora.getMinutes()] : typeof hora === "number" ? [Math.floor(hora * 24), Math.round((hora * 1440) % 60)] : (String(hora).match(/(\d{1,2}):(\d{2})/) || []).slice(1).map(Number);
      if (h.length === 2 && !isNaN(h[0])) d.setHours(h[0], h[1], 0);
    }
    const p2 = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:00`;
  }
  function numStone(v) {
    if (typeof v === "number") return v;
    if (v == null) return null;
    const t = String(v).replace(/R\$|\s/g, "");
    if (!/\d/.test(t)) return null;
    const n = /,\d{1,2}$/.test(t) ? parseFloat(t.replace(/\./g, "").replace(",", ".")) : parseFloat(t.replace(/,/g, ""));
    return isNaN(n) ? null : n;
  }
  // planilha exportada do portal da Stone: procura as colunas pelo nome
  function parseStonePlanilha(rows) {
    const norm = (x) => String(x == null ? "" : x).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    for (let hi = 0; hi < Math.min(rows.length, 20); hi++) {
      const H = (rows[hi] || []).map(norm);
      const achar = (re, nao) => H.findIndex((h) => re.test(h) && !(nao && nao.test(h)));
      const ehStone = H.some((h) => /stonecode|stone|numero de serie|n.? de serie|serial|terminal|bandeira|nsu|autoriza|meio de captura/.test(h));
      let cV = achar(/valor bruto/);
      if (cV < 0) cV = achar(/^valor$|valor da venda|valor da transa|valor total|valor/, /liquid|taxa|desconto|tarifa|parcela|antecip|mdr/);
      const cD = achar(/data e hora|data da venda|data da transa|^data|data/, /pagamento|recebimento|vencimento|previs|liquida|credito em/);
      if (!ehStone || cV < 0 || cD < 0) continue;
      const cH = achar(/^hora|hora da venda|horario/);
      const cS = achar(/status|situa/);
      const cT = achar(/tipo|produto|modalidade|forma/);
      const cM = achar(/numero de serie|n.? de serie|serial|terminal|maquin/);
      const out = [];
      for (const r of rows.slice(hi + 1)) {
        if (!r) continue;
        const v = numStone(r[cV]);
        const dt = dataHoraStone(r[cD], cH >= 0 ? r[cH] : null);
        if (v == null || !dt || v <= 0) continue;
        if (cS >= 0 && SEM_VENDA.test(String(r[cS] || ""))) continue;
        out.push({ dt, v: r2(v), tp: cT >= 0 ? String(r[cT] || "").slice(0, 30) : "", m: cM >= 0 ? String(r[cM] || "").slice(0, 40) : "" });
      }
      if (out.length) return out;
    }
    return null;
  }
  // botão "Puxar da Stone": o site deixa um pedido; a extensão do computador da loja vê em até 1 minuto,
  // lê a tela Vendas da Stone e manda as vendas. Aqui a tela espera a resposta e recarrega.
  async function puxarStone() {
    // o aviso fica ao lado do botão (e sobrevive quando a tela é redesenhada)
    const status = (t, ruim) => {
      S.stoneStatus = t ? { t, ruim: !!ruim } : null;
      pintaStoneStatus();
    };
    if (S.stonePuxando) return;
    S.stonePuxando = true;
    const fimP = (t, ruim) => {
      S.stonePuxando = false;
      status(t, ruim);
    };
    const hm = (iso) => (iso ? String(iso).slice(11, 16) : "");
    try {
      const r = await api("POST", "/api/stone/pedir", {});
      const em = r.pedido.em;
      // o notebook com a extensão da Stone está ligado? se não, nem adianta esperar
      const e0 = await api("GET", "/api/stone/estado").catch(() => null);
      if (e0 && !(e0.visto && Date.parse(String(e0.agora) + "-03:00") - Date.parse(String(e0.visto.em) + "-03:00") < 4 * 60000))
        return fimP(`O notebook com a extensão da Stone está desligado agora${e0.visto ? ` (último contato às ${hm(e0.visto.em)})` : ""}. Digite o total de cada maquininha: a Stone é lida sozinha de manhã e confere estes valores.`, true);
      const inicio = Date.now();
      let avisouParado = false;
      status("Pedido enviado. Esperando o notebook ler a Stone (1 a 3 min)…");
      while (Date.now() - inicio < 5 * 60000) {
        await new Promise((ok) => setTimeout(ok, 5000));
        const e = await api("GET", "/api/stone/estado").catch(() => null);
        if (!e || !e.pedido || e.pedido.em !== em) continue;
        const seg = Math.round((Date.now() - inicio) / 1000);
        const vivo = e.visto && Date.parse(String(e.agora) + "-03:00") - Date.parse(String(e.visto.em) + "-03:00") < 4 * 60000;
        if (!e.pedido.atendidoEm) {
          if (seg > 100 && !vivo) {
            avisouParado = true;
            status(`O notebook com a extensão da Stone parou de responder${e.visto ? ` (último contato às ${hm(e.visto.em)})` : ""}. Continuo esperando…`, true);
          } else if (!avisouParado) {
            const an = e.andamento && e.andamento.em >= em ? e.andamento : null;
            status(`Pedido enviado há ${seg} s. ${an ? "Notebook: " + esc(an.texto) + ` (às ${hm(an.em)})` : vivo ? "O notebook está ligado; esperando ele pegar o pedido…" : "Esperando o notebook…"}`);
          }
          continue;
        }
        const st = e.estado || {};
        await carregar();
        atualizaFC();
        if (st.erro && st.erroEm && st.erroEm >= em) return fimP(`<b>A Stone não foi lida:</b> ${esc(st.erro)}`, true);
        const t = S.turnos[S.sel];
        const sr = t && t.entradas && t.entradas.stoneRobo;
        return fimP(
          `Stone lida às ${hm(st.em)}: ${st.vendas || 0} vendas na tela${st.turnos && st.turnos.length ? `, turnos ${st.turnos.map((d) => d.slice(8, 10) + "/" + d.slice(5, 7)).join(", ")}` : ", <b>nenhum turno completo</b>"}.${sr ? "" : " <b>Nada entrou neste turno</b>: clique na extensão → Copiar diagnóstico e mande ao Claude."}`,
          !sr,
        );
      }
      fimP("O notebook com a extensão da Stone não respondeu em 5 minutos. Digite o total de cada maquininha: a Stone é lida sozinha de manhã e confere estes valores.", true);
    } catch (err) {
      fimP("Não consegui pedir a leitura da Stone: " + esc(err.message || String(err)), true);
    }
  }
  function pintaStoneStatus() {
    const x = S.stoneStatus;
    document.querySelectorAll(".stone-status").forEach((el) => {
      el.innerHTML = x ? x.t : "";
      el.classList.toggle("d-bad", !!(x && x.ruim));
    });
    document.querySelectorAll('[data-act="puxar-stone"]').forEach((b) => (b.disabled = !!S.stonePuxando));
  }
  // vendas das maquininhas lidas pela extensão da Stone (navegador da loja): aviso em cima dos campos
  function htmlStoneRobo(e, curto) {
    const sr = e && e.stoneRobo;
    const st = S.roboStone;
    const quando = (iso) => new Date(String(iso).replace(" ", "T") + "-03:00").toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    let h = "";
    if (sr && sr.lidoEm) {
      const mq = (e.balcao || {}).maqs || {};
      // campos que a Stone não preencheu (alguém digitou ou o turno já estava fechado) e que não batem com a Stone
      const dif = maqs().filter((m) => !(sr.gravou && sr.gravou[m.id] != null) && Math.abs((mq[m.id] || 0) - ((sr.tot || {})[m.id] || 0)) > 0.009);
      const totS = Object.values(sr.tot || {}).reduce((a, b) => a + b, 0);
      h += `<p class="auto-tag linha-inteira">Stone lida em ${quando(sr.lidoEm)}: <b>${brl(totS)}</b> em ${sr.vendas || 0} vendas aprovadas.${sr.depoisDeFechado ? " O turno já estava fechado: os campos não mudaram." : " O robô só preenche campo vazio."}${
        dif.length ? ` <b>Diferente da Stone:</b> ${dif.map((m) => `${esc(m.nome)} (digitado ${brl(mq[m.id] || 0)}, Stone ${brl((sr.tot || {})[m.id] || 0)})`).join("; ")}.` : " Tudo bate com a Stone."
      }</p>`;
    }
    if (st && st.erro && st.erroEm && (!st.em || st.erroEm > st.em)) {
      const horas = (Date.now() - Date.parse(String(st.erroEm) + "-03:00")) / 3600000;
      if (STONE_LIGADA && horas < 12) h += `<p class="d-bad foot linha-inteira"><b>A leitura da Stone parou</b> (${quando(st.erroEm)}): ${esc(st.erro)}${curto ? "" : " No notebook com a extensão, abra o portal da Stone, entre de novo e aprove no celular."}</p>`;
    }
    if (!curto && st && st.semMapa && Object.keys(st.semMapa).length)
      h += `<p class="foot linha-inteira">Vendas na Stone de maquininha sem campo no site: ${Object.entries(st.semMapa).map(([k, v]) => `${esc(k)} (${brl(v)})`).join(", ")}. Confira a lista de maquininhas na extensão da Stone.</p>`;
    return h;
  }
  // texto da página de vendas do portal (favorito "Enviar ao caixa"): cada venda tem data/hora e valor
  function parseStoneTexto(txt) {
    const L = String(txt || "").replace(/\u00a0/g, " ").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const out = [];
    let cur = null;
    const fecha = () => {
      if (cur && cur.v != null && !cur.cancel) out.push({ dt: cur.dt, v: r2(cur.v), tp: cur.tp || "", m: "" });
      cur = null;
    };
    for (const l of L) {
      const md = l.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})\D{1,6}(\d{1,2}:\d{2})/);
      if (md) {
        fecha();
        cur = { dt: dataHoraStone(md[1] + " " + md[2]), v: null, cancel: false, tp: "" };
      }
      if (!cur) continue;
      if (SEM_VENDA.test(l)) cur.cancel = true;
      if (/d[ée]bito|cr[ée]dito|pix|voucher/i.test(l) && !cur.tp) cur.tp = (l.match(/d[ée]bito|cr[ée]dito|pix|voucher/i) || [""])[0];
      const mv = l.match(/R\$\s*-?[\d.]+,\d{2}/);
      if (mv && cur.v == null) cur.v = numStone(mv[0]);
    }
    fecha();
    return out.filter((x) => x.dt);
  }
  function abrirStone(lista, origem) {
    fecharModal();
    const grupos = {};
    for (const x of lista) (grupos[turnoDe(x.dt)] = grupos[turnoDe(x.dt)] || []).push(x);
    const ids = Object.keys(grupos).sort();
    const linhas = ids
      .map((id) => {
        const L = dLabel(id);
        const t = S.turnos[id];
        const tot = r2(grupos[id].reduce((a, x) => a + x.v, 0));
        const obs = !t ? "turno não existe no site" : t.status === "fechado" ? "turno fechado: não muda" : t.entradas && t.entradas.stone ? "substitui a importação anterior" : "";
        return `<tr><td>${L.wd} ${L.curto}</td><td class="r num">${grupos[id].length}</td><td class="r num">${brl(tot)}</td><td class="foot">${obs}</td></tr>`;
      })
      .join("");
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-stone" style="max-width:640px">
      <h3>Vendas da Stone</h3>
      <p class="foot">Li <b>${lista.length}</b> vendas aprovadas (canceladas e estornadas ficam de fora). Cada venda vai para o turno do horário dela, com o corte das ${S.cfg.corte || 0}h.</p>
      <div class="tablewrap"><table><thead><tr><th>Turno</th><th class="r">Vendas</th><th class="r">Total</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div>
      <p class="foot">O total importado <b>substitui</b> os valores digitados nas maquininhas desses turnos. Confira se ele bate com o total do portal da Stone.</p>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="submit">Importar</button></div>
    </form>`;
    document.body.appendChild(div);
    $("#f-stone").addEventListener("submit", (ev) => {
      ev.preventDefault();
      let n = 0;
      for (const id of ids) {
        const t = S.turnos[id];
        if (!t || t.status === "fechado") continue;
        const tr = grupos[id];
        setEntradas(id, [[["stone"], { total: r2(tr.reduce((a, x) => a + x.v, 0)), n: tr.length, trans: tr, arquivo: String(origem || "").slice(0, 80), em: new Date().toISOString(), por: (S.usuario && S.usuario.nome) || "" }]]);
        n++;
      }
      fecharModal();
      msg(n ? `Vendas da Stone importadas em ${n} turno(s).` : "Nenhum turno aberto recebeu as vendas.", n ? "ok" : "info");
    });
  }

  /* ---------- tela do caixa (equipe) e visão geral (administradores) ---------- */
  // v2027.01.02a: a conta de cada turno era refeita a cada desenho da tela (várias vezes por minuto, em todos os dias). Quem muda um turno
  // troca o turno inteiro (S.turnos[id] = outro), então o resumo vale enquanto for o mesmo turno e os mesmos ajustes
  const contaFeita = new WeakMap();
  function contaDe(t) {
    const g = contaFeita.get(t);
    if (g && g.cfg === S.cfg && g.st === t.status && g.dia === hojeISO()) return g;
    const c = calc(t);
    const n = { cfg: S.cfg, st: t.status, dia: hojeISO(), sit: sitTurno(t, c), v: Object.freeze(vendasDia(c)), n: c.tot.n, ze: c.tot.total, ret: (t.pedidos || []).filter((p) => entregue(p) && (p.en ? /retirada/i.test(p.en) : !p.e)).length, ifd: c.iT.total, zeC: pgZeCanc(t.pedidos), zeE: pgZeEnts(t.pedidos), ifC: pgIfCanc(t.ifoodPedidos) };
    contaFeita.set(t, n);
    return n;
  }
  function vendasDia(c) {
    const temLinx = c.bT.n > 0 || !!c.loja;
    const balcao = c.loja ? c.loja.total : temLinx ? r2(c.bT.total - c.tot.entrega - c.ifDin - c.ifMaq) : null;
    return { temLinx, balcao, total: r2(c.tot.total + c.iT.total + (balcao || 0)) };
  }
  // v2026.12.29n: venda da loja (Zé, iFood e balcão) num período, para o medidor de compras (compras.js)
  window.vendaDaLoja = (de, ate) => {
    const r = { total: 0, dias: 0, semBalcao: 0 };
    for (const k of Object.keys(S.turnos)) {
      const dia = k.slice(2);
      if (dia < de || dia > ate) continue;
      const v = contaDe(S.turnos[k]).v;
      if (!v.total) continue;
      r.total = r2(r.total + v.total);
      r.dias++;
      if (!v.temLinx) r.semBalcao++;
    }
    return r;
  };
  const difTxt = (v) => `${v > 0 ? "sobra" : "falta"} de ${brl(Math.abs(v))}`;
  function pendencias(t, c) {
    const tol = S.cfg.tol || 0;
    const fora = (v) => v != null && Math.abs(v) > tol;
    const p = [];
    if (!c.bT.n) p.push(["pend", "falta o cupom do Linx"]);
    if (fora(c.zeDif)) p.push(["bad", "Zé: " + difTxt(c.zeDif)]);
    if (fora(c.balMaqDif)) p.push(["bad", "Cartão: " + difTxt(c.balMaqDif)]);
    if (c.bT.n && c.g.contagem == null) p.push(["pend", "gaveta não contada"]);
    if (fora(c.gDif)) p.push(["bad", "Gaveta: " + difTxt(c.gDif)]);
    if (c.semDestino != null && c.semDestino > tol) p.push(["bad", `${brl(c.semDestino)} de sangria sem destino`]);
    if (c.semDestino != null && c.semDestino < -tol) p.push(["bad", "saídas lançadas a mais"]);
    return p;
  }
  function saidasPorTipo(c) {
    let cofre = 0,
      gasto = 0;
    for (const x of c.saidas || []) (x.cat === "recolhimento" ? (cofre += x.valor) : (gasto += x.valor));
    return { cofre: r2(cofre), gasto: r2(gasto) };
  }
  // ícones dos atalhos em quadradinhos da tela inicial
  const IC_INI = {
    lucro: '<path d="M3 20h18" /><path d="M6 16v-4M11 16V8M16 16v-6" /><path d="M5 9l5-4 4 3 5-4" />',
    rec: '<path d="M4 13h4l2 3h4l2-3h4" /><path d="M5.5 6.5 4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5l-1.5-6.5A2 2 0 0 0 16.6 5H7.4a2 2 0 0 0-1.9 1.5Z" />',
    ped: '<path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1.2" /><circle cx="4" cy="12" r="1.2" /><circle cx="4" cy="18" r="1.2" />',
    res: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />',
    est: '<path d="M3 7l9-4 9 4v10l-9 4-9-4z" /><path d="M3 7l9 4 9-4M12 11v10" />',
    cp: '<path d="M3 4h2.5l2.3 11h10.4l2-8H6.4" /><circle cx="9.5" cy="19" r="1.5" /><circle cx="16.5" cy="19" r="1.5" />',
    inv: '<rect x="5" y="4.5" width="14" height="16.5" rx="2" /><path d="M9 3h6v3.5H9z" /><path d="M8.5 11.5l1.2 1.2 2-2.2M14 11.5h2M8.5 16.5l1.2 1.2 2-2.2M14 16.5h2" />',
    sg: '<rect x="3" y="6" width="18" height="12" rx="2" /><path d="M12 9v6M9 12h6" />',
    fc: '<rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h5M9 16.5l2 2 4-4" />',
    lx: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" /><path d="M18 3v4h-4M6 21v-4h4" />',
    prod: '<rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16M3 10h18M6.5 14.5l1.5 1.5 2.5-3M14.5 15.5h4" />',
    desp: '<rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M7 15.5h.01M17 8.5h.01" />',
    onl: '<rect x="7" y="2.5" width="10" height="19" rx="2.2" /><path d="M10.5 18.5h3M9.5 9.5l2 2 3.5-3.5" />',
    nf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" />',
    wpp: '<path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.2A8.5 8.5 0 1 1 21 12Z" /><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" />',
    aj: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" />',
  };
  const cardIni = (attr, n, ic, tit, sub, cls) =>
    `<button class="sx-card ${cls || ""}" type="button" ${attr}><span class="sx-n">${n}</span><span class="sx-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg></span><b>${tit}</b><small>${sub}</small></button>`;
  /* ---------- v2026.12.14g/h: "O que falta hoje" ----------
     Junta numa tela só o que está pendente: caixa (diferença ou passo que falta), sangria sem destino,
     turno de ontem sem fechar, notas fiscais, produtos Zé × iFood e robô parado. Cada linha tem o botão
     para resolver. Embaixo, o "Resumo do dia" pronto só para COPIAR (o site não envia nada sozinho).
     O caixa usa os dados que já estão na tela; o resto vem de /api/falta-hoje (no máximo 1 vez a cada 10 min). */
  const FH = { dados: null, em: 0, buscando: false };
  function fhBuscar(forcar) {
    if (!S.usuario || FH.buscando) return;
    if (!forcar && FH.em && Date.now() - FH.em < 600000) return;
    FH.buscando = true;
    return api("GET", "/api/falta-hoje")
      .then((r) => (FH.dados = r))
      .catch(() => {})
      .then(() => {
        FH.em = Date.now();
        FH.buscando = false;
        fhPintar();
      });
  }
  // motivo que o site já achou sozinho (quadro "Motivo encontrado"), só para dizer "achei, dê a baixa"
  function fhMotivo(t, c, k) {
    try {
      const dia = String(t.data || "").slice(0, 10);
      const tAnt = S.turnos[idDiaAntes("t-" + dia)];
      const dP = new Date(dia + "T12:00:00Z");
      dP.setUTCDate(dP.getUTCDate() + 1);
      const tProx = S.turnos["t-" + dP.toISOString().slice(0, 10)];
      const r = k === "ze" ? motivoZe(t, c, tAnt, tProx) : motivoCartao(t, c);
      return r && !r.semDia && r.fecha ? r : null;
    } catch (_) {
      return null;
    }
  }
  const fhPl = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  // lista de pendências: { nv: "bad" (vermelho) | "pend" (amarelo, falta fazer) | "info", tit, sub, bt: [texto, atributos] }
  function fhItens() {
    const L = [];
    const tol = S.cfg.tol || 0;
    const fora = (v) => v != null && Math.abs(v) > tol;
    const id = turnoAgora();
    const t = S.turnos[id];
    const abrir = (tid) => ["Abrir o caixa", `data-fh-turno="${tid}"`];
    if (t && t.status !== "fechado") {
      const c = calc(t);
      const e = t.entradas || {};
      if (!c.bT.n) L.push({ nv: "pend", tit: "Puxar do Linx", sub: "Depois de fechar o caixa no PDV", bt: ["Puxar do Linx", `data-fh-act="puxar-linx" data-fh-t="${id}"`] });
      // v2026.12.29zp: "Fechar o turno" não entra mais nas pendências (pedido do Tálisson); o botão continua no menu e na tela da equipe
      const dif = (nome, v, k) => {
        if (!fora(v)) return;
        const m = k ? fhMotivo(t, c, k) : null;
        L.push({ nv: "bad", tit: `${nome}: ${difTxt(v)}`, sub: m ? "O site achou o motivo: abra e dê a baixa" : "Sem motivo ainda", bt: abrir(id) });
      };
      dif("Zé", c.zeDif, "ze");
      dif("Cartão e Pix", c.balMaqDif, "maq");
      dif("Gaveta", c.gDif, null);
      if (c.semDestino != null && c.semDestino > tol) L.push({ nv: "bad", tit: `Sangria sem destino: ${brl(c.semDestino)}`, sub: "Saiu da gaveta no Linx e não foi dito para onde foi", bt: abrir(id) });
      if (c.semDestino != null && c.semDestino < -tol) L.push({ nv: "bad", tit: `Saídas lançadas a mais: ${brl(-c.semDestino)}`, sub: "O site tem mais saídas que a sangria do Linx", bt: abrir(id) });
    }
    // v2026.12.29p: só o turno de ontem que ficou sem fechar. Os mais antigos ficam "Em aberto" na lista, sem cobrar (pedido do Tálisson)
    const ontem = idDiaAntes(id);
    if (S.turnos[ontem] && S.turnos[ontem].status !== "fechado") {
      const D = dLabel(ontem);
      L.push({ nv: "pend", tit: `${D.wd} ${D.curto}: em aberto`, sub: "O turno não foi fechado", bt: ["Abrir o dia", `data-fh-turno="${ontem}"`] });
    }
    const d = FH.dados || {};
    const notas = d.notas || [];
    const acao = notas.filter((n) => ["ilegivel", "erro", "manual"].includes(n.status));
    const robo = notas.filter((n) => ["nova", "lida", "esperando"].includes(n.status));
    const verNotas = ["Ver as notas", 'data-fh-act="nota-foto"'];
    if (acao.length) {
      const q = (st) => acao.filter((n) => n.status === st).length;
      const partes = [q("erro") && fhPl(q("erro"), "o robô não conseguiu lançar", "o robô não conseguiu lançar"), q("ilegivel") && fhPl(q("ilegivel"), "foto ilegível", "fotos ilegíveis"), q("manual") && fhPl(q("manual"), "de consumidor: lançar à mão", "de consumidor: lançar à mão")].filter(Boolean);
      L.push({ nv: "bad", tit: fhPl(acao.length, "nota fiscal precisa de você", "notas fiscais precisam de você"), sub: partes.join(" · "), bt: verNotas });
    }
    if (robo.length) L.push({ nv: "info", tit: fhPl(robo.length, "nota com o robô", "notas com o robô"), sub: "Lançando ou esperando o XML", bt: verNotas });
    // v2026.12.14h: robôs parados vêm do vigia (vigia.js, só admin); sem vigia, os 2 avisos de antes
    const vg = window.vigiaEstado && Array.isArray(window.vigiaEstado.robos) ? window.vigiaEstado.robos : null;
    const vgIds = vg ? vg.map((r) => r.id) : [];
    if (vg)
      for (const r of vg.filter((r) => r.cor === "vermelho" && !r.silenciado))
        L.push({ nv: "bad", tit: "Robô parado: " + r.nome, sub: r.motivo || r.fazer || "", bt: ["Ver robôs", 'data-fh-menu="btn-vigia"'] });
    const g = d.grupo;
    const ult = g && g.ultima ? new Date(g.ultima) : null;
    if (!vgIds.includes("grupo") && g && ((g.avisos || []).length || (ult && Date.now() - ult.getTime() > 2 * 86400000)))
      L.push({ nv: "bad", tit: "Robô de notas não está recebendo as fotos do grupo ESTOQUE", sub: ult ? "Última foto lida em " + ult.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + " · envie a foto pelo site" : "Envie a foto pelo site", bt: ["Enviar foto", 'data-fh-act="nota-foto"'] });
    const st = S.roboStone;
    if (STONE_LIGADA && !vgIds.includes("stone") && st && st.erro && st.erroEm && (!st.em || st.erroEm > st.em) && (Date.now() - Date.parse(String(st.erroEm) + "-03:00")) / 3600000 < 12)
      L.push({ nv: "bad", tit: "A leitura da Stone parou", sub: "No notebook com a extensão: abra o portal da Stone, entre de novo e aprove no celular", bt: null });
    // v2026.12.14h: desligados com estoque (conta salva na última vez que alguém abriu a tela)
    const dd = d.desligados;
    if (dd && dd.n > 0)
      L.push({ nv: "pend", tit: fhPl(dd.n, "produto com estoque desligado no Zé/iFood", "produtos com estoque desligados no Zé/iFood"), sub: "Venda perdida · conferido em " + new Date(String(dd.em).replace(" ", "T") + "-03:00").toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }), bt: ["Ver a lista", 'data-fh-menu="btn-mudar"'] });
    if (d.mudar > 0) L.push({ nv: "bad", tit: fhPl(d.mudar, "produto não mudou como pedido", "produtos não mudaram como pedido"), sub: "Ativar/desativar: não deu certo em algum app, ou o produto foi ativado fora do site", bt: ["Ver", 'data-fh-menu="btn-mudar"'] });
    const pr = d.produtos;
    if (pr && pr.diferencas > 0) {
      const q = pr.quando ? new Date(pr.quando) : null;
      L.push({ nv: "pend", tit: fhPl(pr.diferencas, "produto diferente entre Zé e iFood", "produtos diferentes entre Zé e iFood"), sub: "Ligado num app e desligado no outro" + (q && !isNaN(q) ? " · conferido às " + hhmm(q.toISOString()) : ""), bt: ["Baixar a planilha", 'data-fh-act="produtos"'] });
    }
    return L;
  }
  // faixa curta no alto da tela inicial (admin e equipe)
  function htmlFaltaFaixa() {
    fhBuscar(false);
    const L = fhItens().filter((x) => x.nv !== "info");
    const ruim = L.some((x) => x.nv === "bad");
    const txt = L.length ? `<b>${fhPl(L.length, "coisa falta hoje", "coisas faltam hoje")}</b><span>${esc(L.slice(0, 3).map((x) => x.tit.split(":")[0]).join(" · "))}${L.length > 3 ? " …" : ""}</span>` : "<b>Nada pendente agora ✓</b><span>Caixa, notas e produtos em dia</span>";
    return `<button class="fh-faixa ${L.length ? (ruim ? "ruim" : "pend") : "ok"}" type="button" data-act="falta-hoje"><span class="fh-ic">${L.length ? (ruim ? "!" : "…") : "✓"}</span><span class="fh-tx">${txt}</span><span class="fh-ver">O que falta hoje ›</span></button>`;
  }
  function textoFaltaResumo() {
    const id = turnoAgora();
    const t = S.turnos[id];
    const D = dLabel(id);
    const l = [`📋 *Resumo do dia · ${D.wd} ${D.curto}*`, ""];
    const tol = S.cfg.tol || 0;
    if (t) {
      const c = calc(t);
      const v = vendasDia(c);
      const nIf = (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
      l.push(`💰 Vendas: *${brl(v.total)}*`);
      l.push(`   Zé ${brl(c.tot.total)} · iFood ${brl(c.iT.total)} · Loja ${v.temLinx ? brl(v.balcao) : "falta o Linx"}`);
      l.push(`📦 Pedidos: Zé ${c.tot.n} · iFood ${nIf}`);
      const linha = (nome, bruto, bx) => {
        if (bruto == null) return null;
        if (Math.abs(bruto) <= tol) return null;
        return bx && Math.abs(r2(bruto - bx.valor)) <= tol ? `✅ ${nome}: ${difTxt(bruto)}, explicada` : `⚠️ ${nome}: ${difTxt(bruto)}, sem motivo ainda`;
      };
      const cx = [linha("Zé", c.zeDifBruto, c.zeBaixa), linha("Cartão e Pix", c.balMaqDifBruto, c.maqBaixa), linha("Gaveta", c.gDifBruto, c.gBaixa)].filter(Boolean);
      const conferido = c.gDifBruto != null || c.balMaqDifBruto != null || c.zeDifBruto != null;
      if (cx.length) l.push("🧾 Caixa:", ...cx.map((x) => "   " + x));
      else l.push(conferido ? "🧾 Caixa: ✅ tudo bateu" : "🧾 Caixa: ainda não conferido");
      const sg = somaSangrias([id]);
      if (sg.total || sg.semDest) l.push(`💸 Sangrias: ${brl(sg.total)} (cofre ${brl(sg.dep)} · despesas ${brl(sg.desp)})${sg.semDest ? ` · ⚠️ sem destino ${brl(sg.semDest)}` : ""}`);
    } else l.push("Caixa do dia ainda sem dados.");
    const P = fhItens().filter((x) => x.nv !== "info" && !/^(Zé|Cartão e Pix|Gaveta|Sangria sem destino):/.test(x.tit));
    if (P.length) l.push("", "⏳ *Falta:*", ...P.map((x) => "• " + x.tit));
    else l.push("", "✅ Nada pendente");
    return l.join("\n");
  }
  function htmlFaltaCorpo() {
    const L = fhItens();
    const adm = !!(S.usuario && S.usuario.admin);
    const linhas = L.length
      ? L.map(
          (x) =>
            `<div class="fh-item ${x.nv}"><span class="fh-pt"></span><div class="fh-it"><b>${esc(x.tit)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</div>${x.bt ? `<button class="btn small${x.nv === "bad" ? " primary" : ""}" type="button" ${x.bt[1]}>${esc(x.bt[0])}</button>` : ""}</div>`,
        ).join("")
      : '<div class="fh-item ok"><span class="fh-pt"></span><div class="fh-it"><b>Tudo em dia ✓</b><small>Nada pendente no caixa, nas notas e nos produtos</small></div></div>';
    const quando = FH.em ? `atualizado às ${hhmm(new Date(FH.em).toISOString())}` : "buscando notas e produtos…";
    const resumo = adm
      ? `<h4 class="fh-sub">Resumo do dia</h4><p class="foot">Pronto para copiar e colar onde quiser. O site não envia sozinho.</p>
        <textarea id="fh-tx" class="rs-tx" rows="11" readonly>${esc(textoFaltaResumo())}</textarea>
        <div class="fs-nav"><button class="btn primary fs-btn" type="button" id="fh-copiar">📋 Copiar resumo</button></div>`
      : "";
    const D = dLabel(turnoAgora());
    return `<p class="foot">Caixa de ${D.wd} ${D.curto} · ${quando} <button class="link" type="button" data-fh-atualizar="1">atualizar</button></p>
      <div class="fh-lista">${linhas}</div>${resumo}`;
  }
  function abrirFaltaHoje() {
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal fs-modal fh-modal";
    div.innerHTML = `<div class="modal-box fs-box" role="dialog" aria-modal="true" aria-label="O que falta hoje"><h3 class="fs-tit">O que falta hoje</h3><div id="fh-corpo">${htmlFaltaCorpo()}</div>
      <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Fechar</button></div></div>`;
    document.body.appendChild(div);
    fhBuscar(true);
  }
  // redesenha a faixa e a tela aberta quando chegam as notas/produtos
  function fhPintar() {
    document.querySelectorAll(".fh-faixa").forEach((el) => (el.outerHTML = htmlFaltaFaixa()));
    pbPintar();
    const corpo = $("#fh-corpo");
    if (corpo && !(document.activeElement && document.activeElement.id === "fh-tx")) corpo.innerHTML = htmlFaltaCorpo();
  }
  document.addEventListener("vigia:estado", () => fhPintar());
  // v2026.12.14h: guarda no site quantos desligados com estoque a tela achou (1 gravação só quando o número muda)
  function fhDceSalvar(n, estoque) {
    const a = FH.dados && FH.dados.desligados;
    if (a && a.n === n && a.estoque === estoque) return;
    api("POST", "/api/desligados/resumo", { n, estoque })
      .then((r) => {
        FH.dados = Object.assign({}, FH.dados || {}, { desligados: r.resumo });
        fhPintar();
      })
      .catch(() => {});
  }
  (function fhEstilo() {
    const s = document.createElement("style");
    s.textContent = `.fh-faixa{display:flex;align-items:center;gap:12px;width:100%;margin:0 0 14px;padding:12px 16px;border-radius:16px;border:1px solid var(--line,#ddd);background:#fff;cursor:pointer;text-align:left;font:inherit;color:inherit}
.ini-topo+.fh-faixa{margin:-24px 0 -20px}
.fh-faixa:hover{box-shadow:0 10px 24px -14px rgba(14,14,16,.25)}
.fh-faixa .fh-ic{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:50%;font-weight:800;font-size:18px;color:#fff;background:#16843e}
.fh-faixa.ruim{background:#fdf0ee;border-color:#efc4bd}.fh-faixa.ruim .fh-ic{background:#c02828}
.fh-faixa.pend{background:#fff8e1;border-color:#f1dc9c}.fh-faixa.pend .fh-ic{background:#e5a000}
.fh-faixa.ok{background:#eef8f1;border-color:#c5e6cf}
.fh-faixa .fh-tx{flex:1;display:flex;flex-direction:column;gap:2px;min-width:0}.fh-faixa .fh-tx b{font-size:16px}.fh-faixa .fh-tx span{font-size:13.5px;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fh-faixa .fh-ver{flex:none;font-weight:700;font-size:14px;white-space:nowrap}
.fh-lista{display:flex;flex-direction:column;gap:8px;margin:10px 0 16px}
.fh-item{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--line,#ddd);border-radius:14px;background:#fff}
.fh-item .fh-pt{flex:none;width:12px;height:12px;border-radius:50%;background:#16843e}
.dif-mot{margin:.6rem 0}.dif-mot p{margin:0 0 .4rem;font-size:.95rem}.dif-mot div{display:flex;flex-wrap:wrap;gap:.45rem}.dif-mot button{min-height:44px;padding:.5rem .9rem;border:1px solid #111;border-radius:999px;background:#fff;color:#111;font:inherit;font-size:.95rem;cursor:pointer}.dif-mot button[aria-pressed=true]{background:#111;color:#fff}.dif-mot button:focus-visible{outline:3px solid #f5b800;outline-offset:2px}
.dif-inf{background:#fff8e1;border:1px solid #f1dc9c;border-radius:12px;padding:.8rem 1rem;margin:.6rem 0;flex-basis:100%;grid-column:1/-1}.dif-inf p{margin:0}.dif-inf ul{margin:.4rem 0 0;padding-left:1.1rem}.dif-inf li{margin:.35rem 0}
.fh-item.bad .fh-pt{background:#c02828}.fh-item.pend .fh-pt{background:#e5a000}.fh-item.info .fh-pt{background:#9aa0a6}
.fh-item .fh-it{flex:1;display:flex;flex-direction:column;gap:2px;min-width:0}.fh-item .fh-it small{opacity:.75}
.fh-item .btn{flex:none}
.fh-sub{margin:18px 0 4px}
@media (max-width:560px){.fh-faixa .fh-ver{display:none}.fh-item{flex-wrap:wrap}.fh-item .btn{margin-left:24px}}`;
    document.head.appendChild(s);
  })();
  // botões da tela: fecha a tela e chama o botão de sempre (Puxar do Linx, Fechar o turno, Notas fiscais, Produtos)
  document.addEventListener(
    "click",
    (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest("button") : null;
      if (!b) return;
      if (b.dataset.act === "falta-hoje") {
        ev.stopPropagation();
        if (typeof fecharMenu === "function") fecharMenu();
        abrirFaltaHoje();
        return;
      }
      if (b.dataset.fhAtualizar) {
        ev.stopPropagation();
        fhBuscar(true);
        return;
      }
      if (b.id === "fh-copiar") {
        ev.stopPropagation();
        const tx = textoFaltaResumo();
        copiarTexto(tx).then((ok) => {
          b.textContent = ok ? "Copiado ✓" : "Selecione e copie (Ctrl+C)";
          if (!ok && $("#fh-tx")) $("#fh-tx").select();
        });
        return;
      }
      if (b.dataset.fhTurno) {
        ev.stopPropagation();
        fecharModal();
        S.view = "turno";
        S.sel = b.dataset.fhTurno;
        S.aba = "resumo";
        S.abaTroca = true;
        S.verTodos = false;
        S.filtro = { q: "", pg: "", ent: "", st: "" };
        render();
        window.scrollTo({ top: 0 });
        return;
      }
      if (b.dataset.fhMenu) {
        ev.stopPropagation();
        fecharModal();
        const m = document.getElementById(b.dataset.fhMenu);
        if (m) m.click();
        return;
      }
      if (b.dataset.fhAct) {
        ev.stopPropagation();
        fecharModal();
        const x = document.createElement("button");
        x.type = "button";
        x.hidden = true;
        x.dataset.act = b.dataset.fhAct;
        if (b.dataset.fhT) x.dataset.t = b.dataset.fhT;
        document.body.appendChild(x);
        x.click();
        x.remove();
      }
    },
    true,
  );
  // v2026.12.24a: cartão do Pix a pagar (a tela e a contagem ficam no pix.js)
  const IC_PIX = '<path d="M12 3l9 9-9 9-9-9z" /><path d="M8.5 12h7M12 8.5v7" />';
  const pixCartao = () => (window.pixCartao ? window.pixCartao() : { sub: "Cadastrar e ver comprovantes", cls: "" });
  // v2026.12.29p: situação dos passos do dia, para os blocos da tela inicial da equipe
  const IC_ABR = '<rect x="3" y="7" width="18" height="13" rx="2" /><path d="M7 7V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2M12 11v5M9.5 13.5h5" />'; // v2026.12.17b
  function passosEquipe(id) {
    const t = S.turnos[id];
    const c = t ? calc(t) : null;
    const e = (t && t.entradas) || {};
    const nZe = c ? c.tot.n : 0;
    const nIf = t ? (t.ifoodPedidos || []).filter((p) => !p.cancel).length : 0;
    const ult = [t && t.importadoEm, e.ifood && e.ifood.recebidoEm].filter(Boolean).sort().pop();
    const fechado = !!(t && t.status === "fechado");
    const feito = fechado ? e.caixaFechadoPor : null;
    const noite = new Date().getHours() >= 20 || new Date().getHours() < (S.cfg.corte || 0);
    const difs = c ? difsDoDia(t, c, false) : [];
    const subFc = feito
      ? `Feito por ${esc(feito.por || "")} às ${hhmm(feito.em)}${difs.some((d) => !d.inf) ? ", falta dizer o motivo da diferença" : difs.length ? ", com diferença" : ""}`
      : fechado ? "Tudo certo por aqui" : noite ? "Hora de fechar: primeiro o caixa no PDV" : "Só as maquininhas e a gaveta";
    const lido = e.linx && e.linx.lidoEm && !e.linx.semTurno ? horaLinx(e.linx.lidoEm) : "";
    const envios = (S.cxw && S.cxw.envios) || {};
    const abEnv = envios[turnoHojeCal() + "|abertura"];
    const fcEnv = envios[id + "|fechamento"];
    const hAbre = CX_ABRE_H[new Date().getDay()];
    return {
      nZe, nIf, fechado, subFc, lido,
      subRec: `Zé: ${nZe} · iFood: ${nIf}${ult ? ` · último às ${hhmm(ult)}` : ""}`,
      faltaSg: faltaSangria(t, c),
      semWpp: !!(S.cxw && (!S.cxw.ligado || !S.cxw.grupo)),
      abEnv: abEnv ? hhmm(abEnv.em) : "",
      subAbr: new Date().getHours() < hAbre ? `sai às ${hAbre}h no grupo CAIXA` : "vai sozinha para o grupo CAIXA",
      envFech: fcEnv ? hhmm(fcEnv.em) : "",
    };
  }
  const faltaSangria = (t, c) => !!(t && t.status !== "fechado" && c && c.semDestino != null && c.semDestino > (S.cfg.tol || 0) && t.entradas && t.entradas.linx && (t.entradas.linx.sangrias || []).length);
  // sangrias lidas no Linx que a equipe ainda precisa lançar: só aparece quando falta
  function htmlEquipeSangrias() {
    const id = turnoAgora();
    const t = S.turnos[id];
    const c = t ? calc(t) : null;
    return faltaSangria(t, c) ? `<section class="cx-card"><h3>Sangrias do Linx: confira e aperte Lançar</h3>${htmlLinxSangrias(t.entradas, c.saidas || [], false, id)}</section>` : "";
  }
  /* ---------- v2026.12.24b: painel gerencial (primeira tela do administrador) ----------
     Só leitura: usa os turnos que já estão na tela. Motoqueiros em rota e metas do Zé vêm de /api/ze/vivo;
     as vendas de hoje, de /api/vendas/vivo (só para mostrar aqui: não entram na conferência). */
  const PG_ADM = { vivo: null, em: 0, buscando: false, quem: "" };
  const PG_VD_ZERO = { id: null, r: null, ifood: null, falhou: false, pedidoEm: 0, html: "" };
  const PG_VD = { ...PG_VD_ZERO, buscando: false, quem: "" };
  // a tela se redesenha sozinha: lembra se o quadro de sangrias estava aberto
  document.addEventListener("toggle", (ev) => ev.target.matches && ev.target.matches(".pg-mais") && (PG_ADM.sg = ev.target.open), true);
  // motoqueiros em rota e metas do Zé: 1 vez por minuto, só com o painel na tela
  function pgBuscarVivo() {
    const quem = S.sessao;
    if (PG_ADM.quem !== quem) Object.assign(PG_ADM, { vivo: null, em: 0, quem });
    if (S.usuario && S.usuario.admin) pgBuscarVendas(quem), pgBuscarApp();
    else if (S.usuario) pgBuscarPedidos(quem);
    if (PG_ADM.buscando || document.hidden || !S.online || Date.now() - PG_ADM.em < 58000) return;
    PG_ADM.buscando = true;
    PG_ADM.em = Date.now();
    api("GET", "/api/ze/vivo")
      .then((r) => {
        if (S.sessao === quem) PG_ADM.vivo = r, r.t && (PG_ADM.rel = r.t - Date.now());
      })
      .catch((e) => {
        if (S.sessao === quem) PG_ADM.vivo = { ligado: true, velho: true, erro: e.message, metas: (PG_ADM.vivo || {}).metas };
      })
      .finally(() => {
        PG_ADM.buscando = false;
        pbPintar();
      });
  }
  // v2026.12.30a: valor do estoque do Linx no painel, só para administrador (o servidor também recusa quem não é).
  // Fica preso à sessão: se outra pessoa entrar no mesmo aparelho, o valor some da memória.
  const PG_EV = { quem: "", e: null, em: 0, buscando: false, falhou: false };
  function pgBuscarValor() {
    const quem = S.sessao;
    if (PG_EV.quem !== quem) Object.assign(PG_EV, { quem, e: null, em: 0, falhou: false });
    if (!(S.usuario && S.usuario.admin) || PG_EV.buscando || document.hidden || !S.online || Date.now() - PG_EV.em < (PG_EV.falhou ? 58000 : 5 * 60000)) return;
    PG_EV.buscando = true;
    PG_EV.em = Date.now();
    api("GET", "/api/estoque-valor")
      .then((r) => S.sessao === quem && Object.assign(PG_EV, { e: r.estoque || null, falhou: false }))
      .catch(() => S.sessao === quem && (PG_EV.falhou = true))
      .finally(() => {
        PG_EV.buscando = false;
        pbPintar();
      });
  }
  function htmlPbValor() {
    const e = PG_EV.quem === S.sessao ? PG_EV.e : null;
    const q = e && new Date(e.quando + "-03:00");
    const velho = q && Date.now() - q > 24 * 3600000;
    const sub = !e ? (PG_EV.falhou ? "não consegui ler, tento de novo em 1 minuto" : PG_EV.em && !PG_EV.buscando ? "ainda não lido" : "lendo") : velho ? `lido ${atHora(q.getTime())}` : "a preço de custo";
    return pnLin('data-act="estoque-valor"', "Estoque", sub, e ? brl(e.totais.custo) : "—", velho);
  }
  // v2027.01.02x: a equipe vê o quadro de pedidos, mas não recebe nenhuma venda do dia (o servidor também não manda)
  function pgBuscarPedidos(quem) {
    const id = turnoAgora();
    if (PG_VD.quem !== quem || PG_VD.id !== id) Object.assign(PG_VD, { ...PG_VD_ZERO, quem, id });
    if (PG_VD.buscando || document.hidden || !S.online || Date.now() - PG_VD.pedidoEm < 58000) return;
    PG_VD.buscando = true;
    PG_VD.pedidoEm = Date.now();
    api("GET", `/api/pedidos/agora?dia=${id.slice(2)}`)
      .then((r) => S.sessao === quem && Object.assign(PG_VD, { r, falhou: false }) && (PG_ADM.rel = r.t - Date.now()))
      .catch(() => S.sessao === quem && (PG_VD.falhou = true))
      .finally(() => {
        PG_VD.buscando = false;
        if (S.sessao === quem) pbPintar();
      });
  }
  // v2027.01.02y: botão Atualizar do quadro de pedidos (pedido do Tálisson). O Zé e os nossos voltam na hora; o iFood depende do
  // computador da loja, que pergunta ao site a cada 15 ou 30 s: a tela espera até 75 s e troca sozinha quando a lista chega
  const PG_PX = { on: false, msg: "" };
  async function pdPuxar() {
    const quem = S.sessao, id = turnoAgora(), vale = () => S.sessao === quem && turnoAgora() === id;
    if (PG_PX.on || !S.usuario) return;
    const poe = (r) => {
      PG_ADM.rel = r.t - Date.now();
      if (r.ze) Object.assign(PG_ADM, { vivo: r.ze, em: Date.now(), quem });
      // o administrador só troca os pedidos: as vendas do dia dele continuam as que já estavam na tela
      if (PG_VD.r && PG_VD.id === id) PG_VD.r = { ...PG_VD.r, t: r.t, naoPagos: r.naoPagos, ifood: { ...PG_VD.r.ifood, ...r.ifood } };
      else if (!S.usuario.admin) Object.assign(PG_VD, { ...PG_VD_ZERO, quem, id, r });
      pbPintar();
    };
    Object.assign(PG_PX, { on: true, msg: "Atualizando" });
    pbPintar();
    try {
      let r = await api("POST", `/api/pedidos/atualizar?dia=${id.slice(2)}`);
      if (!vale()) return;
      const antes = r.ifood.em, ate = Date.now() + 75000;
      PG_PX.msg = r.ifood.espera ? "Buscando o iFood" : "";
      poe(r);
      while (r.ifood.espera && r.ifood.em === antes && Date.now() < ate) {
        await new Promise((ok) => setTimeout(ok, 4000));
        if (!vale()) return;
        r = await api("GET", `/api/pedidos/agora?dia=${id.slice(2)}`).catch(() => r);
        if (!vale()) return;
        poe(r);
      }
      PG_PX.msg = r.ifood.espera && r.ifood.em === antes ? "O iFood está demorando. Ele entra sozinho quando chegar" : "";
      if (S.usuario.admin) (PG_VD.pedidoEm = 0), pgBuscarVendas(quem);
    } catch (_) {
      PG_PX.msg = "Não consegui atualizar agora";
    } finally {
      PG_PX.on = false;
      if (S.sessao !== quem) PG_PX.msg = "";
      else if (PG_PX.msg) setTimeout(() => PG_PX.on || ((PG_PX.msg = ""), pbPintar()), 20000);
      pbPintar();
    }
  }
  function pgBuscarVendas(quem) {
    if (PG_VD.quem !== quem) Object.assign(PG_VD, { ...PG_VD_ZERO, quem });
    if (PG_VD.buscando || document.hidden || !S.online || Date.now() - PG_VD.pedidoEm < 58000) return;
    const id = turnoAgora();
    if (PG_VD.id !== id) Object.assign(PG_VD, { ...PG_VD_ZERO, quem, id });
    PG_VD.buscando = true;
    PG_VD.pedidoEm = Date.now();
    api("GET", `/api/vendas/vivo?dia=${id.slice(2)}&ifood=${PG_VD.ifood ? PG_VD.ifood.em : ""}`)
      .then((r) => {
        if (S.sessao !== quem) return;
        if (r.ifood.texto) PG_VD.ifood = pgLerIfood(id, r.ifood.texto, r.ifood.em);
        PG_VD.r = r;
        PG_ADM.rel = r.t - Date.now();
        PG_VD.falhou = false;
      })
      .catch(() => (PG_VD.falhou = true))
      .finally(() => {
        PG_VD.buscando = false;
        const el = $("#pg-grade");
        if (!el || S.sessao !== quem) return;
        const novo = htmlPgGrade(pgDias());
        if (novo !== PG_VD.html) el.innerHTML = PG_VD.html = novo;
        pbPintar();
      });
  }
  // lista do iFood lida pela extensão: soma só os pedidos do turno, sem os cancelados (o mesmo valor líquido da conferência)
  function pgLerIfood(id, texto, em) {
    const antes = [S.ifDia, S.ifPortal];
    S.ifDia = isoLocal(new Date(em)).slice(0, 10);
    const todos = lerIfood(texto);
    [S.ifDia, S.ifPortal] = antes;
    const doDia = todos.filter((p) => p.dt && turnoDe(p.dt) === id), l = doDia.filter((p) => !p.cancel);
    return { em, leu: todos.length > 0, canc: pgIfCanc(doDia), n: l.length, total: r2(l.reduce((s, p) => s + p.v, 0)) };
  }
  // v2027.01.02g: filtro do quadro de vendas (Hoje, Ontem, Semana, Mês, Mês passado), pedido do Tálisson. Sempre pelo calendário;
  // de manhã, antes de abrir, o quadro começa em Ontem. As vendas do nosso app nos dias que já passaram vêm de uma leitura só, de hora em hora.
  const PG_FL = { k: "", em: "" };
  const PG_FLS = [["hoje", "Hoje"], ["ontem", "Ontem"], ["semana", "Semana"], ["mes", "Mês"], ["passado", "Mês passado"]];
  const PG_MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
  const pgFls = () => PG_FLS.filter(([k]) => !semMes() || (k !== "mes" && k !== "passado"));
  // a escolha vale enquanto for o mesmo turno: no dia seguinte volta sozinho para o dia
  const pgFl = () => (PG_FL.k && PG_FL.em === turnoAgora() && pgFls().some(([k]) => k === PG_FL.k) ? PG_FL.k : turnoAgora() === turnoHojeCal() ? "hoje" : "ontem");
  function pgFaixaDias(k) {
    const hoje = turnoHojeCal().slice(2);
    const [y, m, d] = hoje.split("-").map(Number);
    const iso = (a, b, c) => isoLocal(new Date(a, b, c, 12)).slice(0, 10);
    if (k === "hoje") return [hoje, hoje];
    if (k === "ontem") return [iso(y, m - 1, d - 1), iso(y, m - 1, d - 1)];
    if (k === "semana") return [iso(y, m - 1, d - ((new Date(y, m - 1, d, 12).getDay() + 6) % 7)), hoje];
    if (k === "mes") return [iso(y, m - 1, 1), hoje];
    return [iso(y, m - 2, 1), iso(y, m - 1, 0)];
  }
  const PG_AP = { quem: "", chave: "", dias: null, em: 0, buscando: false, falhou: false };
  function pgBuscarApp() {
    const quem = S.sessao;
    if (PG_AP.quem !== quem) Object.assign(PG_AP, { quem, chave: "", dias: null, em: 0, falhou: false });
    if (!(S.usuario && S.usuario.admin) || PG_AP.buscando || document.hidden || !S.online) return;
    const ate = pgFaixaDias("hoje")[0], de = semMes() ? [pgFaixaDias("semana")[0], pgFaixaDias("ontem")[0]].sort()[0] : pgFaixaDias("passado")[0];
    const chave = `${de} ${ate} ${turnoAgora()}`;
    if (chave === PG_AP.chave && Date.now() - PG_AP.em < (PG_AP.falhou ? 58000 : 3600000)) return;
    Object.assign(PG_AP, { buscando: true, chave, em: Date.now() });
    api("GET", `/api/vendas/app?de=${de}&ate=${ate}`)
      .then((r) => S.sessao === quem && Object.assign(PG_AP, { dias: r.dias, nomes: r.nomes || {}, de, ate, falhou: false }))
      .catch(() => S.sessao === quem && (PG_AP.falhou = true))
      .finally(() => {
        PG_AP.buscando = false;
        pbPintar();
      });
  }
  function pgAppDia(id) {
    const dia = id.slice(2);
    if (PG_AP.quem !== S.sessao || !PG_AP.dias || dia < PG_AP.de || dia > PG_AP.ate) return null;
    const x = PG_AP.dias[dia] || {}, zero = { n: 0, total: 0 };
    return { em: PG_AP.em, ret: x.ret || zero, del: x.del || zero, taxas: 0, abertos: zero, cancelados: x.canc || [] };
  }
  // soma dos dias do filtro, cada dia com a mesma conta do quadro de um dia só
  function pgSoma(k) {
    const [de, ate] = pgFaixaDias(k);
    const r = { de, ate, ze: { n: 0, ret: 0, total: 0 }, ifd: { n: 0, total: 0 }, ret: { n: 0, total: 0 }, del: { n: 0, total: 0 }, loja: 0, temLinx: false, semLinx: 0, canc: [], ents: {}, dias: 0, total: 0, temZe: false, temIf: false, temApp: false };
    const mais = (a, b) => ((a.n += b.n), (a.total = r2(a.total + b.total)));
    const ids = new Set(Object.keys(S.turnos));
    if (PG_VD.id) ids.add(PG_VD.id);
    for (const d of Object.keys((PG_AP.quem === S.sessao && PG_AP.dias) || {})) ids.add("t-" + d);
    for (const id of ids) {
      const dia = id.slice(2);
      if (!id.startsWith("t-") || dia < de || dia > ate) continue;
      const q = pgVendas(id);
      mais(r.ze, q.ze), (r.ze.ret += q.ze.ret || 0), mais(r.ifd, q.ifd);
      if (q.app) mais(r.ret, q.app.ret), mais(r.del, q.app.del), (r.temApp = true), r.canc.push(...pgAppCanc(q.app.cancelados));
      r.canc.push(...q.ze.canc, ...q.ifd.canc);
      for (const [e, [n, v]] of Object.entries(q.ze.ents)) (r.ents[e] = r.ents[e] || [0, 0]), (r.ents[e][0] += n), (r.ents[e][1] = r2(r.ents[e][1] + v));
      if (q.ze.em || q.ze.n) r.temZe = true;
      if (q.ifd.em || q.ifd.n) r.temIf = true;
      if (q.temLinx) (r.temLinx = true), (r.loja = r2(r.loja + (q.balcao || 0)));
      else if (q.total && id < turnoAgora()) r.semLinx++;
      if (q.total) r.dias++;
      r.total = r2(r.total + q.total);
    }
    if (PG_AP.quem === S.sessao && PG_AP.dias && !(de === ate && "t-" + de === turnoAgora())) r.temApp = true;
    r.n = r.ze.n + r.ifd.n + r.ret.n + r.del.n;
    r.canc.sort((a, b) => (a.em < b.em ? 1 : -1));
    return r;
  }
  // tocar nos canais com Semana, Mês ou Mês passado: entregues e retirados do Zé e o valor médio de cada canal
  function htmlPgPeriodo(k, s) {
    const med = (x) => (x.n ? `média de ${brl(r2(x.total / x.n))} por pedido` : "");
    const lin = (nome, sub, v) => `<div class="pg-li"><span>${nome} <small>${sub}</small></span><b>${v}</b></div>`;
    const br = (d) => `${d.slice(8)}/${d.slice(5, 7)}`, mil = (n) => n.toLocaleString("pt-BR");
    return `<section class="pg-card"><div class="pg-li pg-li-g"><h3>De ${br(s.de)} a ${br(s.ate)}, ${s.dias} ${s.dias === 1 ? "dia" : "dias"} com venda</h3><b>${mil(s.n)} ${s.n === 1 ? "pedido" : "pedidos"}</b></div>${lin("Zé, entregues", "", mil(s.ze.n - s.ze.ret))}${lin("Zé, retirados na loja", "", mil(s.ze.ret))}${lin("Zé", med(s.ze), mil(s.ze.n))}${lin("iFood", med(s.ifd), mil(s.ifd.n))}${lin("Retirada", med(s.ret), mil(s.ret.n))}${lin("Delivery", med(s.del), mil(s.del.n))}${s.semLinx ? `<p class="pg-nota">${s.semLinx === 1 ? "1 dia" : `${s.semLinx} dias`} sem a venda da loja no Linx.</p>` : ""}</section>`;
  }
  // vendas de um turno para o painel: usa a leitura ao vivo quando ela é mais nova que os pedidos já recebidos
  function pgVendas(id) {
    const t = S.turnos[id];
    const c = t ? contaDe(t) : null;
    const v = c ? c.v : { balcao: null, temLinx: false };
    const e = (t && t.entradas) || {};
    const ms = (x) => (x ? Date.parse(x) || 0 : 0);
    const ze = { n: c ? c.n : 0, ret: c ? c.ret : 0, total: c ? c.ze : 0, em: ms(t && t.importadoEm), canc: c ? c.zeC : [], ents: c ? c.zeE : {} };
    const ifd = { n: t ? (t.ifoodPedidos || []).filter((p) => !p.cancel).length : 0, total: c ? c.ifd : 0, em: ms(e.ifood && e.ifood.recebidoEm), canc: c ? c.ifC : [] };
    if (PG_VD.id === id && !(t && t.status === "fechado")) {
      const z = PG_VD.r && PG_VD.r.ze;
      const i = PG_VD.ifood;
      if (z && z.em > ze.em) Object.assign(ze, { n: z.n, ret: z.ret, total: z.total, em: z.em, andamento: z.andamento, canc: z.canc ? pgZeCanc(z.canc) : ze.canc, ents: z.ents || ze.ents });
      if (i && i.leu && i.em > ifd.em) Object.assign(ifd, { n: i.n, total: i.total, em: i.em, canc: i.canc });
    }
    // v2026.12.29l: caixa ainda aberto no Linx = venda da loja pela metade (chegava a dar negativo); só vale depois do fechamento
    // v2027.01.02h: isso é só do turno de agora. Dia que já passou vale o que está no fechamento, igual ao Histórico (a 02g tirava esses dias da soma do mês)
    const passou = id < turnoAgora();
    const meio = !passou && ((e.linx && e.linx.semTurno) || v.balcao < 0);
    // v2027.01.01zm: vendas do nosso app. Depois do fechamento elas já vêm dentro da venda da loja no Linx: saem da Loja para não contar duas vezes
    const app = PG_VD.id === id ? (PG_VD.r && PG_VD.r.app) || null : pgAppDia(id);
    const doApp = app ? r2(app.ret.total + app.del.total) : 0;
    const balcao = meio || v.balcao == null ? null : passou ? r2(v.balcao - doApp) : Math.max(0, r2(v.balcao - doApp));
    return { ze, ifd, app, doApp, balcao, temLinx: v.temLinx && !meio, total: r2(ze.total + ifd.total + doApp + (balcao || 0)) };
  }
  setInterval(() => $("#pb") && S.usuario && (pgBuscarVivo(), pgBuscarEst(), pgBuscarValor(), document.hidden || pbPintar()), 15000); // pbPintar: os minutos dos pedidos andam
  // marcou "Já pagou" no Vender: o quadro "Não pagos" lê de novo na hora
  document.addEventListener("vender-recebeu", () => { PG_VD.pedidoEm = 0; if ($("#pb") && S.usuario) (S.usuario.admin ? pgBuscarVendas : pgBuscarPedidos)(S.sessao); });
  document.addEventListener("visibilitychange", () => !document.hidden && $("#pb") && pgBuscarVivo());
  // primeiro nome de quem está cadastrado nas Entregas Motoboy; sem cadastro, o começo do login. Nome repetido ganha o segundo nome.
  const pgPessoas = (v) => {
    const curto = (x, p) => (x.nome ? x.nome.split(/\s+/).slice(0, p).join(" ") : nomeEnt(x.q));
    return ((v && v.loja) || []).map((x, _, l) => ({ ...x, n: esc(curto(x, l.filter((y) => curto(y, 1) === curto(x, 1)).length > 1 ? 2 : 1)) })).sort((a, b) => a.n.localeCompare(b.n, "pt-BR"));
  };
  // v2027.01.01c: onde está cada motoqueiro (o servidor calcula, ver zvOnde no _worker.js)
  const PG_ONDE = [["loja", "Na loja"], ["voltando", "Voltando"], ["rota", "Em rota"]];
  const pgOnde = (v) => { const l = pgPessoas(v); return PG_ONDE.map(([k, tit]) => ({ k, tit, l: l.filter((x) => x.onde === k) })).filter((g) => g.l.length); };
  function htmlPgOnde(v) {
    const det = (x) => (x.onde === "rota" ? (x.pedidos === 1 ? "1 pedido" : `${x.pedidos} pedidos`) : x.entregou ? `entregou às ${hhmm(new Date(x.entregou).toISOString())}` : "sem pedido");
    const gs = pgOnde(v);
    return gs.map((g) => g.l.map((x) => `<div class="pg-li"><span>${x.n} <small>${det(x)}</small></span><b>${g.tit}</b></div>`).join("")).join("") + (gs.some((g) => g.k !== "rota") ? '<p class="pg-nota">"Voltando" é uma estimativa: começa quando ele entrega o último pedido e dura o tempo que levou para ir.</p>' : "");
  }
  const pgFora = (v) => ((v && v.metas) || []).filter((x) => x.valor != null && x.meta != null && x.valor < x.meta);
  // v2026.12.29zt: amarelo = está batendo, mas com até 3 pontos de folga (na nota dos clientes, que vai até 5, até 0,1)
  const pgFolga = (x) => Math.round((x.valor - x.meta) * 100) / 100;
  const pgPerto = (v) => ((v && v.metas) || []).filter((x) => x.valor != null && x.meta != null && pgFolga(x) >= 0 && pgFolga(x) <= (x.pct ? 3 : 0.1) && x.valor < (x.pct ? 100 : 5));
  const pgMetasTit = (fora, perto) => (fora.length && perto.length ? "Metas para cuidar" : fora.length ? (fora.length === 1 ? "Meta que não bate" : "Metas que não batem") : perto.length === 1 ? "Meta quase no limite" : "Metas quase no limite");
  const pgMetaTx = (x, val) => (x.pct ? mbPctTx(Math.round(val * 10) / 10) : String(val).replace(".", ","));
  // v2026.12.29zt: embaixo da meta do portfólio, a mesma barra "Portfolio ideal" da tela de produtos do Seu Zé (ligados agora)
  function htmlPgPort(x, v) {
    if (x.id !== "idealPortfolioRate") return "";
    const p = v && v.portfolio;
    if (!p) return v && v.portfolioErro ? `<span class="pg-port">Não consegui ler os produtos ativos agora.</span>` : "";
    return `<span class="pg-port"><span>Ativos agora<small>${p.ativos} de ${p.total}</small></span><i><u style="width:${Math.max(0, Math.min(100, p.pct))}%"></u></i><b>${mbPctTx(p.pct)}</b></span>`;
  }
  function htmlPgVivo() {
    const v = PG_ADM.vivo;
    const caixa = (x) => `<section class="pg-card pg-agora" id="pg-vivo">${x}</section>`;
    const moto = (num, txt) => `<div class="pg-li pg-li-g"><h3>${num === 1 ? "Motoqueiro trabalhando" : "Motoqueiros trabalhando"}</h3><b>${num}</b></div><p class="pg-nota">${txt}</p>`;
    if (!v) return caixa(moto("—", "Lendo os pedidos do Zé"));
    if (!v.ligado) return caixa(moto("—", "Falta guardar o login do Seu Zé no Cloudflare."));
    const n = v.loja ? v.loja.length : 0;
    const emRota = v.agora ? v.agora.length : 0;
    let h = v.velho
      ? moto("—", `Não consegui ler o Zé agora${v.em ? `. Última leitura às ${hhmm(new Date(v.em).toISOString())}` : ""}.`)
      : moto(n, `Últimos 30 minutos · ${emRota} em rota agora${v.incompleto ? "<br>Não consegui ler as entregas concluídas agora; pode ter mais gente." : ""}`) + htmlPgOnde(v);
    // metas: só aparece a que NÃO está batendo. Se não deu para ler, avisa, para o vazio não parecer que está tudo certo.
    const fmt = pgMetaTx;
    const fora = pgFora(v);
    const perto = pgPerto(v);
    if (fora.length || perto.length)
      h += `<p class="pg-nota pg-sep">${pgMetasTit(fora, perto)} na semana</p>${[...fora, ...perto]
        .map((x) => `<div class="pg-li ${fora.includes(x) ? "bad" : "perto"}"><span>${esc(x.nome)}</span><span><b>${fmt(x, x.valor)}</b> <small>meta ${fmt(x, x.meta)}</small></span></div>${htmlPgPort(x, v)}`)
        .join("")}`;
    const semLer = ["tenMinutesDeliveryReleaseRate", "idealPortfolioRate"].map((k) => (v.metas || []).find((x) => x.id === k)).filter((x) => x && (x.valor == null || x.meta == null));
    if (!v.metas || Date.now() - v.metasEm > 2 * 3600000) h += `<p class="pg-nota pg-semler">Ainda não consegui ler as metas do Zé.</p>`;
    else if (semLer.length) h += `<p class="pg-nota pg-semler">O Zé ainda não informou nesta semana: ${semLer.map((x) => esc(x.nome)).join(" e ")}.</p>`;
    return caixa(h);
  }
  document.addEventListener("pix-resumo", () => {
    pbPintar();
  });
  // caixa: com quanto fechou o último turno contado e com quanto o de agora abriu
  // v2026.12.29g: a abertura vem sozinha do Linx (o servidor chama o robô depois da hora de abrir); digitar à mão fica de reserva
  function htmlAbriuPe(e, abriu, id) {
    const a = e.abertura && e.abertura.contado != null ? e.abertura : null;
    const bt = (t) => `<button class="link" type="button" data-act="cx-abriu-outro">${t}</button>`;
    if (abriu == null) return `<p class="pg-aviso">O site lê no Linx sozinho, a partir de 20 minutos depois das ${CX_ABRE_H[new Date(id.slice(2) + "T12:00:00").getDay()]}h. ${bt("Informar o valor")}</p>`;
    if (!a) return "";
    const nome = String(a.por || "").toLowerCase().replace(/(^|\s)(?!d[aeo]s?\s)\S/g, (x) => x.toUpperCase());
    if (a.fonte === "linx") return `<p class="pg-aviso">Lido no Linx${a.hora ? `: aberto às ${esc(a.hora)}` : ""}${nome ? ` por ${esc(nome)}` : ""}. ${bt("Corrigir")}</p>`;
    return `<p class="pg-aviso">Informado${a.por ? " por " + esc(a.por) : ""}${a.em ? ` às ${hhmm(a.em)}` : ""}. ${bt("Corrigir")}</p>`;
  }
  async function guardarAbriu(id, v) {
    const f = ultimoFech(id);
    await garantirTurno(id);
    setEntradas(id, [[["abertura"], { contado: v, fonte: "pessoa", hora: "", por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString(), fechou: f ? { id: f.id, contado: f.contado, por: f.por } : null }]]);
    render();
  }
  function abrirAbriuOutro() {
    fecharModal();
    const id = turnoAgora();
    const a = ((S.turnos[id] || {}).entradas || {}).abertura;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" role="dialog" aria-modal="true" aria-labelledby="oa-t" style="max-width:440px" autocomplete="off"><h3 id="oa-t">Com quanto dinheiro o caixa abriu?</h3>
      <div class="field"><label for="oa-val">Dinheiro na gaveta (R$)</label><input class="money" inputmode="decimal" id="oa-val" placeholder="0,00" value="${a && a.contado != null ? brl(a.contado).replace(/[^\d.,]/g, "") : ""}"></div>
      <p class="cxw-st erro" id="oa-erro" role="alert" hidden>Digite o valor contado. Exemplo: 1.000,00</p>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="submit">Salvar</button></div></form>`;
    document.body.appendChild(div);
    $("#oa-val").focus();
    $("form", div).addEventListener("submit", (ev) => {
      ev.preventDefault();
      const v = parseMoney($("#oa-val").value);
      if (v == null || v < 0) return void ($("#oa-erro").hidden = false);
      fecharModal();
      guardarAbriu(id, v);
    });
  }
  function pgCaixaD(id) {
    const e = (S.turnos[id] || {}).entradas || {};
    const ant = ultimoFech(id);
    const abriu = e.abertura && e.abertura.contado != null ? e.abertura.contado : e.linx && e.linx.suprimento != null ? e.linx.suprimento : e.gaveta && e.gaveta.saldoInicial != null ? e.gaveta.saldoInicial : null;
    let av = ["", ""];
    // dia sem a gaveta contada entre o último fechamento e hoje: diz qual é, para não parecer que o painel pulou o dia
    const sem = Object.keys(S.turnos).filter((k) => ant && k > ant.id && k < id).sort();
    const curto = (k) => `${dLabel(k).wd} ${dLabel(k).curto}`;
    let dif = null;
    if (sem.length) av = ["bad", `Falta contar a gaveta de ${sem.length > 3 ? `${sem.length} dias` : sem.map(curto).join(" e ")}. Por isso o último fechamento é o de ${curto(ant.id)}.`];
    else if (!ant) av = ["", "Nenhum fechamento anterior com a gaveta contada."];
    else if (abriu != null) {
      const d = (dif = r2(abriu - ant.contado));
      av = Math.abs(d) <= (S.cfg.tol || 0) ? ["ok", "Abriu com o mesmo valor que fechou."] : ["bad", `Abriu com ${brl(Math.abs(d))} a ${d > 0 ? "mais" : "menos"} do que fechou.`];
    }
    return { e, ant, abriu, sem, dif, av };
  }
  function htmlPgCaixa(id) {
    const { e, ant, abriu, av } = pgCaixaD(id);
    const dia = (k) => `${dLabel(k).wd} ${dLabel(k).curto} · dinheiro`;
    const lin = (nome, sub, val) => `<div class="pg-li"><span>${nome} <small>${sub}</small></span><b>${val}</b></div>`;
    return `<section class="pg-card pg-caixa">${lin("Caixa fechou", ant ? dia(ant.id) : "sem registro", ant ? brl(ant.contado) : "—")}${lin("Caixa abriu", dia(id), abriu == null ? '<span class="pg-semv">ainda sem valor</span>' : brl(abriu))}
      ${av[1] ? `<p class="pg-aviso ${av[0]}">${av[1]}</p>` : ""}${htmlAbriuPe(e, abriu, id)}</section>`;
  }
  // despesas de hoje = sangrias do dia menos o depósito no cofre
  // sangrias do turno de agora: valor e quem pegou (nas antigas, sem esse campo, quem lançou)
  function pgSaidasD(id) {
    const t = S.turnos[id];
    const c = t ? calc(t) : null;
    const l = c ? c.saidas || [] : [];
    const falta = c && c.semDestino != null && c.semDestino > (S.cfg.tol || 0) ? c.semDestino : 0;
    const total = r2(l.reduce((s, x) => s + (x.valor || 0), 0) + falta);
    return { l, falta, total, gasto: c ? saidasPorTipo(c).gasto : 0 };
  }
  function htmlPgSangrias(id) {
    const { l, falta, total, gasto } = pgSaidasD(id);
    // cada saída aparece uma vez: o depósito embaixo das sangrias, o resto embaixo das despesas (com o motivo)
    const linha = (x) => {
      const quem = x.recebeu ? `pegou: ${esc(x.recebeu)}` : x.por ? `lançou: ${esc(x.por)}` : "";
      const sub = [x.em ? hhmm(x.em) : "", x.desc ? esc(x.desc) : "", quem].filter(Boolean).join(" · ");
      return `<div class="pg-li pg-sg"><span>${esc(curtoCat(x.cat))}<small>${sub}</small></span><b>${brl(x.valor)}</b></div>`;
    };
    const lista = (f) => l.filter(f).reverse().map(linha).join("");
    return `<div class="pg-li pg-li-g"><h3>Sangrias de hoje</h3><b>${total ? brl(total) : "Nenhuma"}</b></div>${lista((x) => x.cat === "recolhimento")}${
      falta ? `<div class="pg-li bad"><span>Falta dizer para onde foi</span><b>${brl(falta)}</b></div>` : ""
    }<div class="pg-li pg-li-g"><h3>Despesas de hoje</h3><b>${gasto ? brl(gasto) : "Nenhuma"}</b></div>${lista((x) => x.cat !== "recolhimento")}`;
  }
  // faturamento do mês; a comparação usa os mesmos dias do mês passado, até ontem (hoje ainda está vendendo)
  function pgMesD(id) {
    const [y, m, d] = id.slice(2).split("-").map(Number);
    const pre = (a, b) => `t-${a}-${String(b).padStart(2, "0")}-`;
    const atual = pre(y, m);
    const antes = m === 1 ? pre(y - 1, 12) : pre(y, m - 1);
    const soma = (p, ate) => {
      const r = { total: 0, apps: 0, dias: 0, semLinx: 0 };
      for (const k of Object.keys(S.turnos)) {
        if (!k.startsWith(p) || +k.slice(-2) > ate) continue;
        const v = contaDe(S.turnos[k]).v;
        if (!v.total) continue;
        r.total += v.total;
        r.apps += v.total - (v.balcao || 0);
        r.dias++;
        if (!v.temLinx) r.semLinx++;
      }
      return r;
    };
    const mes = soma(atual, d);
    mes.total = pgSoma("mes").total; // v2027.01.02g: a mesma conta do filtro, com as vendas do nosso app
    const a = soma(atual, d - 1);
    const b = soma(antes, d - 1);
    const nomes = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
    const nAnt = nomes[(m + 10) % 12];
    let comp = "",
      curta = "";
    // só compara se os dois meses têm praticamente os mesmos dias lançados; sem o balcão completo, compara só os apps
    if (a.dias && b.dias && Math.abs(a.dias - b.dias) <= 1) {
      const soApps = a.semLinx > 0 || b.semLinx > 0;
      const va = soApps ? a.apps : a.total;
      const vb = soApps ? b.apps : b.total;
      if (vb > 0) {
        const pc = Math.round((va / vb - 1) * 100);
        curta = pc === 0 ? `igual a ${nAnt}` : `${Math.abs(pc)}% ${pc > 0 ? "acima" : "abaixo"} de ${nAnt}`;
        comp = `<p class="pg-aviso ${pc >= 0 ? "ok" : "bad"}">${pc === 0 ? "Igual a" : `${Math.abs(pc)}% ${pc > 0 ? "acima de" : "abaixo de"}`} ${nAnt}${soApps ? ", só Zé e iFood" : ""} (dias 1 a ${d - 1}).</p>`;
      }
    }
    // mês passado inteiro; se faltam dias lançados, diz quantos entraram na soma
    const bt = { ...soma(antes, 31), total: pgSoma("passado").total };
    const noMes = new Date(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1, 0).getDate();
    const cap = (s) => s[0].toUpperCase() + s.slice(1);
    const lin = (nome, sub, val) => `<div class="pg-li"><span>${nome} <small>${sub}</small></span><b>${val}</b></div>`;
    const html = `<section class="pg-card pg-mes">${lin(cap(nomes[m - 1]), "até agora", brl(r2(mes.total)))}${lin(cap(nAnt), !bt.dias ? "sem registro" : bt.dias < noMes ? `${bt.dias} de ${noMes} dias` : "mês inteiro", bt.dias ? brl(r2(bt.total)) : "—")}${comp}${mes.semLinx || bt.semLinx ? `<p class="pg-nota">Dias sem as vendas do balcão: ${[mes.semLinx ? `${mes.semLinx} em ${nomes[m - 1]}` : "", bt.semLinx ? `${bt.semLinx} em ${nAnt}` : ""].filter(Boolean).join(", ")}.</p>` : ""}</section>`;
    return { html, nome: cap(nomes[m - 1]), total: r2(mes.total), curta, ant: cap(nAnt), antSub: !bt.dias ? "sem registro" : bt.dias < noMes ? `${bt.dias} de ${noMes} dias` : "mês inteiro", antTotal: bt.dias ? r2(bt.total) : null };
  }
  // v2027.01.02i: cancelados de todos os canais no período do filtro, com valor e lista (pedido do Tálisson). Tocar em Cancelados abre; mostra de 30 em 30
  // v2027.01.02j: resumo de quem cancelou, por entregador e por cliente (pedido do Tálisson). Tocar numa linha do resumo filtra a lista
  const PG_CA_0 = { mais: 30, f: "", ents: false };
  const PG_CA = { ...PG_CA_0 };
  const PG_QUEM = [["cliente", "Clientes"], ["entregador", "Entregadores"], ["loja", "Loja"], ["voltou", "Entregas que voltaram"], ["rejeitado", "Rejeitados, loja ou entregador"], ["tempo", "Ninguém aceitou a tempo"], ["ze", "Desconsiderados pelo Zé"], ["", "Sem informar quem"]];
  // o Zé só manda a situação do pedido; "Rejeitado" pode ser da loja ou do entregador, e "Cancelado" sozinho não diz quem foi
  const pgZeQuem = (st) => (/usu[áa]rio|cliente/i.test(st) ? "cliente" : /entregador/i.test(st) ? "entregador" : /pdv|loja/i.test(st) ? "loja" : /rejeit|recus/i.test(st) ? "rejeitado" : /expirad/i.test(st) ? "tempo" : /desconsiderad/i.test(st) ? "ze" : "");
  const pgZeCanc = (l) => (l || []).filter((p) => NAO_CONTA.test(p.st || "")).map((p) => ({ canal: "Zé", tipo: /retirada/i.test(p.en || "") ? "Zé, retirada" : "Zé", em: p.dt, n: p.n, cliente: p.cl || "", total: p.t, porque: p.st, quem: pgZeQuem(p.st), e: p.e || "" }));
  const pgIfCanc = (l) => (l || []).filter((p) => p.cancel).map((p) => ({ canal: "iFood", tipo: "iFood", em: p.dt || "", n: p.n, cliente: "", total: p.pg || p.v || 0, porque: "Cancelado no iFood", quem: "", e: "" }));
  const pgAppCanc = (l) => (l || []).map((x) => ({ canal: x.ent ? "Delivery" : "Retirada", tipo: x.ent ? "Delivery" : "Retirada", em: x.em, n: x.id, cliente: x.cliente, total: x.total, porque: x.porque, itens: x.itens, quem: x.quem || "", e: "" }));
  const pgTot = (l) => r2(l.reduce((a, x) => a + x.total, 0));
  // pedidos do Zé entregues por cada entregador: { login: [quantos, valor] }
  const pgZeEnts = (l) => (l || []).reduce((m, p) => (entregue(p) && p.e && ((m[p.e] = m[p.e] || [0, 0]), m[p.e][0]++, (m[p.e][1] = r2(m[p.e][1] + p.t))), m), {});
  const pgNomeEnt = (e) => { const n = (PG_AP.quem === S.sessao && PG_AP.nomes) || {}; return n[e] || n[e.split("@")[0]] || nomeEnt(e); };
  const pgNomeCli = (n) => String(n || "").trim().replace(/\s+/g, " ").toLowerCase();
  function htmlPgCancelados(s) {
    const l = s.canc, ped = (n) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "pedido" : "pedidos"}`;
    if (!l.length) return '<section class="pg-card"><p class="pg-nota">Nenhum cancelado neste período.</p></section>';
    const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
    const ordem = (a, b) => b.l.length - a.l.length || pgTot(b.l) - pgTot(a.l);
    const junta = (x, k) => { const m = new Map(); for (const p of x) m.set(k(p), [...(m.get(k(p)) || []), p]); return [...m].map(([id, l]) => ({ id, l })).sort(ordem); };
    const res = (k, nome, sub, x) => `<button class="pg-li cc-b" type="button" data-cc="${esc(k)}" aria-pressed="${PG_CA.f === k}"><span>${nome}${sub ? `<small>${sub}</small>` : ""}</span><span class="cc-v"><b>${x.length}</b><small>${brl(pgTot(x))}</small></span></button>`;
    const quem = PG_QUEM.map(([k, nome]) => ({ k: "q:" + k, nome, l: l.filter((x) => x.quem === k) })).filter((g) => g.l.length);
    const canais = junta(l, (x) => x.canal);
    // entregadores: quantos cada um cancelou, quantos caíram com ele por outro motivo e quantos entregou
    const ents = [...new Set([...Object.keys(s.ents), ...l.filter((x) => x.e).map((x) => x.e)])]
      .map((e) => ({ e, nome: esc(pgNomeEnt(e)), l: l.filter((x) => x.e === e && x.quem === "entregador"), fora: l.filter((x) => x.e === e && x.quem !== "entregador").length, fez: s.ents[e] || [0, 0] }))
      .sort((a, b) => ordem(a, b) || b.fez[0] - a.fez[0]);
    const semNome = l.filter((x) => x.quem === "entregador" && !x.e);
    const lider = ents[0] && ents[0].l.length ? ents.filter((x) => x.l.length === ents[0].l.length) : [];
    const vEnts = PG_CA.ents ? ents : ents.slice(0, 6);
    const cli = junta(l.filter((x) => x.quem === "cliente" && pgNomeCli(x.cliente)), (x) => pgNomeCli(x.cliente)).filter((g) => g.l.length > 1).slice(0, 10);
    const bloco = (t, h) => `<section><h4>${t}</h4>${h}</section>`;
    const f = PG_CA.f, [ft, fk] = [f.slice(0, 2), f.slice(2)];
    const lista = !f ? l : l.filter((x) => (ft === "q:" ? x.quem === fk : ft === "k:" ? x.canal === fk : ft === "e:" ? x.e === fk && x.quem === "entregador" : x.quem === "cliente" && pgNomeCli(x.cliente) === fk));
    const fNome = !f ? "" : ft === "q:" ? (PG_QUEM.find(([k]) => k === fk) || [])[1] : ft === "e:" ? pgNomeEnt(fk) : ft === "c:" ? (lista[0] || {}).cliente || "" : fk;
    const lin = (x) => `<div class="pg-li pg-canc"><span>${x.tipo}${x.cliente ? `, ${esc(x.cliente)}` : ""} <small>${[x.em ? `${s.de === s.ate ? "" : br(x.em) + " "}${x.em.slice(11, 16)}` : "", `pedido ${esc(String(x.n))}`, x.e ? `entregador ${esc(pgNomeEnt(x.e))}` : ""].filter(Boolean).join(" · ")}</small><small class="pg-pq">${esc(x.porque)}</small>${x.itens && x.itens.length ? `<small>${x.itens.map(([n, nome]) => `${n} ${esc(nome)}`).join(", ")}</small>` : ""}</span><b>${brl(x.total)}</b></div>`;
    return `<section class="pg-card cc"><div class="pg-li pg-li-g"><h3>Cancelados, ${s.de === s.ate ? br(s.de) : `${br(s.de)} a ${br(s.ate)}`}<small>${ped(l.length)}</small></h3><b>${brl(pgTot(l))}</b></div><div class="cc-g">${bloco("Quem cancelou", quem.map((g) => res(g.k, g.nome, "", g.l)).join(""))}${
      ents.length || semNome.length
        ? bloco("Entregadores do Zé", `<p class="pg-nota">${lider.length ? `Quem mais cancelou: <b>${lider.slice(0, 3).map((x) => x.nome).join(", ")}</b>, ${ped(lider[0].l.length)}${lider.length > 1 ? " cada" : ""}` : "Nenhum entregador com nome cancelou"}</p>${vEnts.map((x) => res("e:" + x.e, x.nome, `entregou ${x.fez[0].toLocaleString("pt-BR")}, ${brl(x.fez[1])}${x.fora ? `<br>${x.fora} com ele, ${x.fora === 1 ? "cancelado" : "cancelados"} por outro motivo` : ""}`, x.l)).join("")}${semNome.length ? `<p class="pg-nota">${ped(semNome.length)} de entregador sem o nome no Zé, ${brl(pgTot(semNome))}</p>` : ""}${ents.length > 6 ? `<button class="link" type="button" data-cc-ents>${PG_CA.ents ? "Ver menos" : `Ver os ${ents.length} entregadores`}</button>` : ""}`)
        : ""
    }${cli.length ? bloco("Clientes que cancelaram mais de uma vez", cli.map((g) => res("c:" + g.id, esc(g.l[0].cliente), "", g.l)).join("")) : ""}${canais.length > 1 ? bloco("Por canal", canais.map((g) => res("k:" + g.id, g.id, "", g.l)).join("")) : ""}</div><h4 class="cc-l">${f ? `${esc(fNome)}, ${ped(lista.length)}<button class="link" type="button" data-cc="">Ver todos</button>` : "Cada pedido"}</h4>${lista.slice(0, PG_CA.mais).map(lin).join("") || '<p class="pg-nota">Nenhum.</p>'}${lista.length > PG_CA.mais ? `<button class="btn small" type="button" data-pg-canc>Ver mais ${Math.min(30, lista.length - PG_CA.mais)}</button>` : ""}</section>`;
  }
  function htmlPgHoje(id) {
    const v = pgVendas(id);
    const fechado = (S.turnos[id] || {}).status === "fechado";
    const r = (PG_VD.id === id && PG_VD.r) || {};
    const ped = (n) => `${n} ${n === 1 ? "pedido" : "pedidos"}`;
    const L = dLabel(id);
    const as = (ms) => {
      const x = isoLocal(new Date(ms));
      return `${turnoDe(x) === id ? "" : `${x.slice(8, 10)}/${x.slice(5, 7)} `}${x.slice(11, 16)}`;
    };
    const lin = (cls, nome, sub, val) => `<li><span class="pg-cor ${cls}"></span><span>${nome}<small>${sub}</small></span><b>${val}</b></li>`;
    // sem nenhuma leitura mostra "—": R$ 0,00 só quando a lista chegou e não teve venda
    const canal = (cls, nome, x, espera) =>
      lin(cls, nome, x.em ? `${ped(x.n)} · ${as(x.em)}` : espera, x.em ? brl(x.total) : "—");
    const avisos = [];
    const and = v.ze.andamento;
    // v2026.12.29c: pedidos do Zé separados em entrega e retirada (concluídos até agora; o que está em andamento vai ao lado)
    const zeTipo = (nome, n, falta) => `<li class="pg-tipo"><span></span><span>${nome}${falta ? `<small>mais ${falta} em andamento</small>` : ""}</span><b>${n}</b></li>`;
    const aRet = and && and.ret != null ? and.ret : 0;
    const tipos = v.ze.em && v.ze.ret != null ? zeTipo("Entregues", v.ze.n - v.ze.ret, and && and.ret != null ? and.n - aRet : 0) + zeTipo("Retirados na loja", v.ze.ret, aRet) : "";
    if (and && and.n) avisos.push(`Fora da soma: ${and.n} do Zé em andamento, ${brl(and.total)}.`);
    if (!fechado) {
      if (PG_VD.falhou) avisos.push("Não consegui atualizar agora. Tento de novo em 1 minuto.");
      else if (r.ze && r.ze.erro) avisos.push("O Seu Zé não respondeu na última leitura. Tento de novo em alguns minutos.");
      const i = r.ifood;
      if (i && !i.vivo) avisos.push(`iFood parado: o computador que lê o iFood ${i.visto ? `não responde desde ${as(i.visto)}` : "ainda não respondeu"}. Ligue e deixe o navegador aberto no iFood.`);
      else if (i && i.erro) avisos.push(`iFood: ${esc(i.erro)}.`);
      else if (PG_VD.ifood && !PG_VD.ifood.leu) avisos.push("iFood: a lista chegou, mas não reconheci os pedidos.");
    }
    const a = v.app;
    if (a && a.abertos.n) avisos.push(`Fora da soma: ${a.abertos.n} do nosso app sem baixa ainda, ${brl(a.abertos.total)}.`);
    if (a && a.taxas) avisos.push(`Já na soma: ${brl(a.taxas)} de taxa de entrega do nosso app.`);
    const doApp = (cls, nome, x) => canal(cls, nome, { ...x, em: a && a.em }, PG_VD.r || PG_VD.falhou ? "sem leitura" : "lendo");
    const chegou = v.ze.em || v.ifd.em || v.temLinx || v.doApp > 0;
    return `<section class="pg-card pg-hoje"><div class="pg-li pg-li-g"><h3>Vendas de ${id === turnoHojeCal() ? "hoje" : `${L.wd} ${L.curto}`}</h3><b>${chegou ? brl(v.total) : "—"}</b></div>
      ${v.total > 0 ? `<div class="pg-split" aria-hidden="true">${[["ze", v.ze.total], ["if", v.ifd.total], ["ar", a ? a.ret.total : 0], ["ad", a ? a.del.total : 0], ["ba", v.balcao]].map(([k, x]) => (x > 0 ? `<i class="${k}" style="flex-grow:${x}"></i>` : "")).join("")}</div>` : ""}
      <ul class="pg-leg">${canal("ze", "Zé", v.ze, PG_VD.r || PG_VD.falhou ? "sem leitura" : "lendo")}${tipos}${canal("if", "iFood", v.ifd, r.ifood && r.ifood.vivo ? "lendo" : "sem leitura")}${doApp("ar", "App, retirada", (a || {}).ret)}${doApp("ad", "App, delivery", (a || {}).del)}${lin("ba", "Loja", v.temLinx ? (v.doApp ? "fechamento do Linx, sem o nosso app" : "fechamento do Linx") : "entra no fechamento", v.temLinx ? brl(v.balcao) : "—")}</ul>
      ${avisos.map((x) => `<p class="pg-nota">${x}</p>`).join("")}
      ${chegou ? "" : `<button class="btn small" type="button" data-act="receber">Receber pedidos</button>`}</section>`;
  }
  function htmlPgDias(dias) {
    const max = Math.max(...dias.map((d) => d.v.total), 1);
    return `<section class="pg-card pg-dias"><div class="pg-lin"><h3>Últimos ${dias.length} dias</h3><button class="link" type="button" data-ver="dias">Todos os dias</button></div>${dias
      .map((d) => {
        const L = dLabel(d.id);
        const st = sitTurno(d.t, d.c);
        const difs = d.p.filter(([k]) => k === "bad").map(([, x]) => esc(x));
        const sit = st === "aberto" ? "Em aberto" : st === "dif" ? "Com diferença" + (difs.length ? ": " + difs.join(", ") : "") : "";
        return `<button class="pg-dia" type="button" data-t="${d.id}"><span class="pg-dd">${L.wd} <small>${L.curto}</small></span><span class="pg-bar"><i style="width:${d.v.total ? Math.max(2, Math.round((d.v.total / max) * 100)) : 0}%"></i></span><b>${brl(d.v.total)}</b>${sit ? `<small class="pg-sit ${st === "dif" ? "bad" : ""}">${sit}</small>` : ""}</button>`;
      })
      .join("")}</section>`;
  }
  // v2026.12.28n: em cima só o que importa agora (motoqueiros, metas que não batem, vendas do dia e caixa),
  // embaixo os botões dos grupos do menu; os últimos dias e as sangrias da semana abrem no botão Histórico
  // v2026.12.29k: a tela inicial em blocos (o Tálisson escolheu o desenho 2B). Cada bloco mostra o número;
  // tocar abre embaixo o detalhe de sempre (nomes, quem pegou, entregues e retirados, corrigir a abertura)
  const pbTam = (tx) => (tx.length > 12 ? " p2" : tx.length > 9 ? " p1" : "");
  const dm2 = (q) => `${isoLocal(q).slice(8, 10)}/${isoLocal(q).slice(5, 7)}`;
  // o leitor de planilhas (900 KB) só vem quando alguém envia uma planilha (v2026.12.31e)
  let xlsxVem = null;
  function comXlsx() {
    if (window.XLSX) return Promise.resolve();
    return (xlsxVem = xlsxVem || new Promise((ok, nao) => {
      const s = document.createElement("script");
      s.src = "xlsx.full.min.js";
      s.onload = ok;
      s.onerror = () => { xlsxVem = null; s.remove(); nao(new Error("não consegui abrir o leitor de planilhas, tente de novo")); };
      document.head.appendChild(s);
    }));
  }
  /* v2026.12.29zb: uma tela só para produtos. A base é o estoque da loja (Linx); o Zé e o iFood entram na frente de cada produto. */
  const PG_EST = { em: 0, buscando: false, D: null, cz: null, falhou: false };
  // refaz a conta com o que já está aqui (depois de mudar um produto não precisa baixar o catálogo de novo)
  function pgContarEst(salvar) {
    const D = PG_EST.D;
    PG_EST.cz = D.estoque ? dceCruzar(D, Date.parse(String(D.agora || "") + "-03:00") || Date.now()) : null;
    ldUsar(D);
    if (salvar && PG_EST.cz) fhDceSalvar(PG_EST.cz.lista.length, D.estoque.quando);
  }
  async function pgLer() {
    PG_EST.buscando = true;
    try {
      PG_EST.D = await api("GET", "/api/desligados");
      PG_EST.falhou = false;
      PG_EST.em = Date.now();
      pgContarEst(false);
      ldMapa();
    } finally {
      PG_EST.buscando = false;
    }
  }
  // v2027.01.01za: conta ao site qual produto do Linx é qual no Zé e no iFood, para a varredura de 30 em 30 min. Só manda quando mudou
  function ldMapa() {
    const l = (LD.S || []).filter((x) => x.ze.length || x.ifood.length).map((x) => [x.cod, x.nome, x.ze.map((p) => p.id).sort(), x.ifood.map((p) => p.id).sort()]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (!l.length) return;
    let n = 5381;
    for (const c of JSON.stringify(l)) n = (n * 33 + c.charCodeAt(0)) >>> 0;
    const h = l.length + "-" + n.toString(36);
    if (h === PG_EST.D.mapaH) return;
    api("POST", "/api/desligados/mapa", { h, itens: l }).then(() => (PG_EST.D.mapaH = h), () => {}); // não deu: tenta na próxima leitura
  }
  function pgBuscarEst() {
    if (PG_EST.buscando || !S.usuario || document.hidden || Date.now() - PG_EST.em < 30 * 60000) return;
    pgLer()
      .catch(() => {
        PG_EST.falhou = true;
        PG_EST.em = Date.now();
      })
      .then(() => {
        pbPintar();
        if ($("#ld-corpo")) ldPintar();
      });
  }
  // barra de pesquisa: digita o produto e aperta Pesquisar (ou Enter)
  const ldBarra = (id) => `<form class="ld-barra" data-ld-barra role="search"><input id="${id}" class="ld-q" type="search" placeholder="Digite o produto" aria-label="Digite o produto" autocomplete="off" enterkeyhint="search"><button class="ld-ir" type="submit">Pesquisar</button></form>`;
  // v2027.01.01w: embaixo da pesquisa ficam as categorias (Cervejas, Refrigerantes...); tocou em uma, abrem as logomarcas dela
  // (marcas.js). Tocou na logomarca, aparecem só os produtos da marca; outro toque limpa. Marca sem produto no estoque não aparece
  function ldMarcasLe() {
    if (LD.mcDe === LD.S) return LD.mc;
    const F = window.PRODUTO_FOTO, M = window.MARCAS, n = {};
    if (!F || !M) return [];
    LD.mcK = new Map();
    for (const x of LD.S) {
      const f = F.ficha(x.cod, x.nome), t = F.tipoM(f);
      const m = t === "tabacaria" ? "" : [f.nome, x.nome, ...x.ze.map((p) => p.nome), ...x.ifood.map((p) => p.nome)].reduce((r, s) => r || M.de(s || ""), "");
      if (!m) continue;
      LD.mcK.set(x.k, m);
      (n[t] = n[t] || {})[m] = (n[t][m] || 0) + 1;
    }
    LD.mc = F.TIPOS_M.filter(([t]) => n[t]).map(([t, nome]) => ({ t, nome, l: Object.keys(n[t]).sort((a, b) => M.logo(b) - M.logo(a) || n[t][b] - n[t][a] || M.ordem.indexOf(a) - M.ordem.indexOf(b)) }));
    LD.mcDe = LD.S;
    return LD.mc;
  }
  function ldMarcas(q) {
    if (!LD.S || !LD.S.length) return "";
    if (LD.mcT === undefined) LD.mcT = "cervejas"; // já entra com as cervejas abertas (v2027.01.01x)
    const cs = ldMarcasLe(), c = cs.find((y) => y.t === LD.mcT);
    if (!cs.length) return "";
    return `<div class="ld-cts" role="group" aria-label="Categorias">${cs.map((y) => `<button type="button" data-ld-ct="${y.t}" aria-expanded="${y === c}">${y.nome}</button>`).join("")}</div>${c ? `<div class="ld-marcas" role="group" aria-label="Marcas de ${esc(c.nome)}">${c.l.map((m) => `<button type="button" data-ld-marca="${esc(m)}" aria-pressed="${LD.mcQ === m && q === m}">${window.MARCAS.html(m)}</button>`).join("")}</div>` : ""}`;
  }
  const ldMarcasDiv = (id, q) => `<div class="ld-mv" id="${id}">${ldMarcas(q)}</div>`;
  // a categoria aberta e a marca escolhida ficam à vista nas fileiras que correm para o lado
  const ldMarcaVista = () => document.querySelectorAll(".ld-cts, .ld-marcas").forEach((c) => { const b = c.querySelector('[aria-pressed="true"], [aria-expanded="true"]'); if (b) c.scrollLeft = b.offsetLeft - c.offsetLeft - (c.clientWidth - b.offsetWidth) / 2; });
  const ldMarcasPinta = () => { for (const [id, q] of [["#pb-mc", LD.pbq || ""], ["#ld-mc", LD.q]]) { const e = $(id); if (e) e.innerHTML = e._h = ldMarcas(q); } ldMarcaVista(); };
  // o toque na categoria ou na marca não tira o cursor da pesquisa (no celular a tela fecharia antes do toque valer)
  document.addEventListener("mousedown", (ev) => { if (ev.target.closest && ev.target.closest("[data-ld-marca], [data-ld-ct], #pb-at [data-ld-atualizar]")) ev.preventDefault(); });
  document.addEventListener("click", (ev) => {
    const c = ev.target.closest && ev.target.closest("[data-ld-ct]");
    if (c) {
      const on = "#" + c.closest(".ld-mv").id, t = c.dataset.ldCt;
      LD.mcT = LD.mcT === t ? "" : t;
      ldMarcasPinta();
      const b = $(`${on} [data-ld-ct="${t}"]`);
      if (b && !ev.detail) b.focus({ preventScroll: true });
      return;
    }
    const b = ev.target.closest && ev.target.closest("[data-ld-marca]");
    if (!b) return;
    const q = b.getAttribute("aria-pressed") === "true" ? "" : b.dataset.ldMarca, tela = !!b.closest("#ld-corpo"), i = $(tela ? "#ld-q" : "#pb-q");
    LD.mcQ = q;
    if (i) i.value = q;
    LD.conf = LD.busca = null;
    LD.erro = LD.erroK = "";
    clearTimeout(LD.tq);
    if (!tela) { LD.pbq = q; pbPintar(); if ($("#pb-q")) $("#pb-q").blur(); return ldMarcasPinta(); }
    Object.assign(LD, { q, lado: "", max: 80 });
    if (i) i.blur();
    ldPintar();
    ldMarcasPinta();
    const m = $("#modal"), t = m && m.querySelector(".ld-topo"), res = $("#ld-res");
    if (m && res && res.getBoundingClientRect().top < t.getBoundingClientRect().bottom) m.scrollTop += res.getBoundingClientRect().top - t.getBoundingClientRect().bottom;
  });
  // contagem dos produtos e a hora da última leitura: no alto (computador) e ao abrir a pesquisa (celular)
  function pbConta(at) {
    const D = PG_EST.D, L = LD.S;
    const n = (c) => L.filter((x) => ldClasse(x) === c).length;
    const conta = !D ? (PG_EST.falhou ? "Não consegui ler o estoque agora" : "Conferindo o estoque da loja") : !L || !L.length ? "O estoque do Linx ainda não chegou" : `<b>${n("off")}</b> ${n("off") === 1 ? "desativado" : "desativados"}, <b>${n("um")}</b> em um app só`;
    return `<p class="pn-ct"><small>${conta}</small><small class="pn-ats">${LD.erro && LD.erro.startsWith("Não consegui atualizar") ? `<span class="ruim">${esc(LD.erro)}</span>` : ""}${at.tx}</small></p>`;
  }
  function htmlPbMudar() {
    const ruim = (FH.dados && FH.dados.mudar) || 0, at = ldAtual();
    const D = PG_EST.D;
    const parado = !D ? [] : [["Estoque", D.estoque && new Date(D.estoque.quando + "-03:00")], ["Zé", D.ze && new Date(D.ze.quando)], ["iFood", ldLei("ifood") && new Date(ldLei("ifood"))]].filter(([, q]) => !q || Date.now() - q > 36 * 3600000);
    return `<section class="pn-p"><div class="pn-pt"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="7" width="19" height="10" rx="5" /><circle cx="16.5" cy="12" r="2.6" /></svg><div><h3>Produtos</h3>${pbConta(at)}</div></div>${ldBarra("pb-q")}<span class="pn-at" id="pb-at">${at.bt("pn-todo", "Atualizar")}</span><button class="pn-todo" type="button" data-act="mudar-produtos">Ver todo o estoque</button>${ldMarcasDiv("pb-mc", LD.pbq)}<button class="pn-fx" type="button" data-pn-fx>Fechar</button>${pbResultados()}${parado.length || ruim ? `<p class="pn-av">${parado.map(([k, q]) => `<span>${k} ${q ? `lido pela última vez em ${dm2(q)}` : "ainda não lido"}</span>`).join("")}${ruim ? `<button class="pb-ruim" type="button" data-act="mudar-produtos">${ruim === 1 ? "1 produto não mudou" : `${ruim} produtos não mudaram`} como pedido. Ver</button>` : ""}</p>` : ""}</section>`;
  }
  // resultados da busca direto no painel: digita o nome e já aparecem as chavinhas Zé/iFood/nos dois/Gelar (v2026.12.30ze)
  function pbResultados() {
    const q = (LD.pbq || "").trim();
    if (q.replace(/\s/g, "").length < 2) return "";
    if (!LD.M || !LD.S) return '<div class="pb-r" id="pb-r"><p class="foot">Carregando o estoque…</p></div>';
    const pr = ldProcura(q), l = pr ? [...pr.casa, ...pr.fora] : []; // 31d: primeiro o da loja, que tem a chavinha da Loja
    if (!l.length) return '<div class="pb-r" id="pb-r"><p class="foot">Não achei esse produto no estoque.</p><button class="pb-todo" type="button" data-act="mudar-produtos">Ver todo o estoque</button></div>';
    return `<div class="pb-r" id="pb-r">${ldHtmlExt()}<div class="ld-cab" aria-hidden="true"><span></span><span>Gelar</span><span>Zé</span><span>iFood</span><span>Loja</span></div><ul class="lg-ul pb-lista">${l.slice(0, 15).map(ldHtmlLinha).join("")}</ul>${l.length > 15 ? `<button class="pb-todo" type="button" data-act="mudar-produtos">Ver todos os ${l.length}</button>` : ""}</div>`;
  }
  /* ---------- ligar um produto no Zé ou no iFood (v2026.12.29m) ---------- */
  const LG_NOME = { ze: "Zé", ifood: "iFood" };
  // floco de neve do "Gelando" (v2026.12.29x): cinza para marcar, azul enquanto está gelando
  const FLOCO = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M3.3 7l17.4 10M20.7 7 3.3 17M9 3.5l3 3 3-3M9 20.5l3-3 3 3M2.9 11l4.1-1.1L5.9 5.8M21.1 13 17 14.1l1.1 4.1M21.1 11 17 9.9l1.1-4.1M2.9 13 7 14.1l-1.1 4.1"/></svg>';
  // chavinha igual à do Seu Zé (v2026.12.29w): verde ligado, cinza desligado. "indo" = pedido em andamento, amarelo até o app confirmar (29zf)
  const chave = (on, nome, attrs, rot, indo) => `<button class="ch${indo ? " indo" : ""}" type="button" role="switch" aria-checked="${on ? "true" : "false"}" aria-label="${esc(nome)}"${indo ? " disabled" : ` ${attrs}`}>${rot ? `<span>${rot}</span>` : ""}<i></i></button>`;
  const atHora = (ms) => { const q = new Date(ms); return `${isoLocal(q).slice(0, 10) === isoLocal(new Date()).slice(0, 10) ? "" : `${dm2(q)} `}às ${hhmm(q.toISOString())}`; };
  const atAviso = (v) => `<span class="lg-s lg-ruim">${v.como === "site" ? "O site ligou" : "Você marcou"} ${atHora(v.em)}, mas o ${LG_NOME[v.app]} lido ${atHora(v.leitura)} ainda mostra desligado</span>`;
  // a extensão dá sinal a cada 5 min no máximo: mais de 7 sem nada é computador ou Chrome fechado
  function lojaTexto(D) {
    const v = D && D.loja, agoraMs = Date.parse(String((D && D.agora) || "") + "-03:00") || Date.now();
    const ms = v ? Date.parse(v.em + "-03:00") : 0;
    if (!v) return { ruim: true, tx: "O computador da loja ainda não respondeu. O Chrome precisa estar aberto lá, com a extensão do iFood" };
    if (agoraMs - ms > 7 * 60000) return { ruim: true, tx: `O computador da loja não responde desde ${atHora(ms).replace(/^às |às /, "")}. Confira se o Chrome está aberto lá` };
    return { ruim: !v.desliga, tx: `O computador da loja está respondendo (extensão ${v.versao || "antiga"}${v.desliga ? "" : ", falta atualizar para a 3.1"})` };
  }
  // o site só manda ativar das 9h à meia-noite
  const gelHora = (s) => (Number(String(s).slice(11, 13)) < 9 ? String(s).slice(0, 11) + "09:00" : String(s).slice(0, 16));
  const gelDaqui = (h) => gelHora(new Date(Date.now() + h * 3600000).toLocaleString("sv-SE", { timeZone: "America/Fortaleza" }).replace(" ", "T"));
  const gelTexto = (s) => (s.slice(0, 10) === new Date().toLocaleDateString("sv-SE", { timeZone: "America/Fortaleza" }) ? "hoje" : `${s.slice(8, 10)}/${s.slice(5, 7)}`) + ` às ${s.slice(11, 16)}`;
  /* ---------- "Ativar/desativar produtos" (v2026.12.29v), para todos ----------
     A pessoa pesquisa e manda mudar no Zé e no iFood de uma vez. O par entre os dois apps vem, nesta ordem: do que alguém já
     confirmou aqui, do robô dos produtos, do código de barras e, por último, do nome (aí a tela pede para conferir). */
  const LD = { D: null, M: null, S: null, ordem: null, f: "", cat: "", max: 80, r: null, q: "", conf: null, busca: null, bl: null, semC: null, troca: new Set(), lado: "", erro: "", falhou: "", ocupado: 0, vez: [], indo: new Map(), erroK: "", t: 0, meus: new Set(), andou: new Set(), porNome: new Set(), html: "" };
  const ldNorm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/([a-z])-([a-z])/g, "$1 $2").replace(/(\d)[,.](\d)/g, "$1.$2").replace(/(\d)\s+(ml|l|g|kg)\b/g, "$1$2");
  const ldMs = (s) => Date.parse(String(s || "") + "-03:00");
  const ldAndando = (p) => p.status === "pedido" || p.status === "ligando";
  const CONFIRMA_MS = 4000; // mostra "Ativado"/"Desativado" por um instante antes da linha sair (v2026.12.30zd)
  let ldIgnorarFeito = false; // true só enquanto calcula o bloco de origem, para segurar a linha no lugar
  // o que o site desativou e voltou a ficar ativo tem linha própria (ldHtmlRelig)
  const ldReligDe = (p) => p.acao === "desligar" && ((LD.r && LD.r.religados) || []).some((x) => x.app === p.app && p.alvos.some((y) => String(y.id) === String(x.id)));
  const ldRuim = (p) => p.status === "erro" || (p.status === "feito" && p.conferido === "nao" && !ldReligDe(p));
  // junta os dois catálogos com o que foi mudado depois da última leitura
  // v2027.01.02k: cadastros que vendem no Zé ou no iFood com código de barras ou nome diferente do Linx, conferidos um a um em 02/01/2027.
  // código de barras (ou nome, quando o Zé não tem código) no app → código no Linx. O que a loja ensina na tela vale mais que isto
  const LD_PAR_LINX = { 7891991301114: "7891991302395", 7891991307208: "7891991307246", 7891149105564: "7891149105571", 7891991301138: "7891991302418", 201070431: "78939301", 7892840816803: "7892840824976", 78938854: "7895800308721", 7804300128838: "7804300122805", 7896023081538: "7896023081514", 4017959001022: "7891991297554", 201056376: "7891991297547", 751320178626: "7893590579994", 201072063: "7893590579994", 7892840822965: "7892840823009", 7892840255046: "7892840823009", 7892840820480: "7892840823467", 78938816: "7895800303313", 2800002924827: "7896607100174", 7898149108718: "7891149108732", 7898441300833: "7894900060010", 7312040014040: "7312040017034", 201072000: "7898074180024", 5601096208308: "5601096201309", 7896371002094: "78909045", 7777716458267: "7894900530032", 7891991010481: "7891991296342", 7895800304228: "7895800400142", 7891991303347: "7891991303354", 7890000039673: "78934115", 17894900681106: "7894900681000", 7894900701517: "7894900709926", 5010106119563: "5010106111956", "cachaca 51 mel 740ml": "7896002111416", "cachaca ypioca 5 chaves 700ml": "7896383730510", "vinho tinto carmenere casillero del diablo 750ml": "7804320087016", "saco de gelo em cubos - 3kg": "7893590579994", "gatorade morango maracuja 500ml": "7892840808174", "isotonico de morango e maracuja gatorade 500ml": "7892840808174", "whisky buchanan's deluxe 750ml": "50196388", "whisky 12 anos deluxe buchanan's 750ml": "50196388", 5019638800000: "50196388",
    // cadastro repetido no Linx, sem preço: vale o outro, que é o que a loja usa
    7891991016223: "7891991016230", 78939318: "7896019602105", 78949000398490: "7894900030013", 7891991008655: "7891991008648", 5000196001640: "50196081", 7894900027013: "7894900019926", 7891991307505: "7891991307512", 792840823467: "7892840823467", 406460037233: "7896002100014", 7804320303178: "7804320302171" };
  const ldParFixo = (ean, nome) => LD_PAR_LINX[ldNorm(nome).trim()] || LD_PAR_LINX[semZero(ean)] || "";
  const LD_EMB = (s) => { const n = ldNorm(s); return /\b(ln|long ?neck)\b/.test(n) ? "ln" : /\b(lt|lata|latao)\b/.test(n) ? "lata" : ""; };
  const LD_TIPO = (s) => ((ldNorm(s).match(/\b(vodka|gin|whisky|cachaca|aguardente|rum|licor|conhaque|tequila|vinho|espumante|aperitivo)\b/) || [])[1] || "").replace("aguardente", "cachaca");
  // o cadastro do Linx de qualquer linha da tela, mesmo sem estoque: o que a loja ensinou, o código de barras, os pares fixos e, por último, o nome
  function ldLinx(x) {
    if (!LD.linx) return null;
    if (x.est) return LD.linx.get(semZero(x.cod) || x.nome) || null;
    LD.ljC = LD.ljC || new Map();
    if (LD.ljC.has(x.k)) return LD.ljC.get(x.k);
    const ps = [...x.ze, ...x.ifood];
    let l = null;
    for (const p of ps) if ((l = LD.linx.get(LD.ensId.get(p.app + p.id)))) break;
    for (const p of l ? [] : ps) if ((l = LD.linx.get(ldParFixo(p.ean, p.nome)) || (semZero(p.ean) && LD.linx.get(semZero(p.ean))))) break;
    for (const p of l ? [] : ps) {
      LD.lxL = LD.lxL || [...LD.linx.values()].map((y) => [y.cod, dceNomeLinx(y.nome), y]);
      LD.lxP = LD.lxP || LD.lxL.filter((y) => y[2].preco);
      let c = (ligaPorNome(p.nome, LD.lxL) || [])[2];
      // cadastro repetido no Linx: fica o que tem preço, se a embalagem for a mesma
      if (!c) { c = (ligaPorNome(p.nome, LD.lxP) || [])[2]; if (c && LD_EMB(c.nome) !== LD_EMB(p.nome)) c = null; }
      if (!c || c.qtd >= 1) continue; // com estoque, a tela já comparou os nomes e não aceitou
      const a = LD_EMB(c.nome), b = LD_EMB(p.nome), t = LD_TIPO(c.nome), u = LD_TIPO(p.nome);
      if ((a && b && a !== b) || (t && u && t !== u)) continue;
      l = c;
      break;
    }
    LD.ljC.set(x.k, l || null);
    return l || null;
  }
  const ldNaoTem = (x, app) => (x.est ? !!x.nao[app] : !!(((LD.D && LD.D.nomes) || {})[semZero((ldLinx(x) || {}).cod)] || {})[app]?.nao);
  // qual dos três falta: não achei no app, sem cadastro ou sem preço no Linx. Casco, carne por quilo e o que a loja marcou "não tem" não contam
  function ldFalta3(x) {
    if (x.oculto) return [];
    const l = ldLinx(x), f = ["ze", "ifood"].filter((app) => !x[app].length && !ldNaoTem(x, app));
    if (!l || (!l.preco && !ldNunca(l.nome))) f.push("loja");
    return f;
  }
  function ldMontar(D) {
    const todos = (D.ifoodTodos && D.ifoodTodos.itens) || [];
    const at = D.ifoodAtivos;
    const atNovo = at && (!D.ifoodTodos || String(at.quando) >= String(D.ifoodTodos.quando));
    // v2026.12.31e: "lido" = até que hora a situação deste produto vale. A leitura do catálogo inteiro do iFood demora e só marca a hora em
    // que acabou, então conta 1 hora antes; e a leitura "Em venda" pela metade não diz nada de quem não apareceu nela
    const lidoTodos = (Date.parse((D.ifoodTodos && D.ifoodTodos.quando) || "") || 0) - 3600000, lidoAt = Date.parse((at && at.quando) || "") || 0;
    const ifood = new Map(todos.map((x) => { const saiu = atNovo && at.completo !== false; return [String(x[0]), { app: "ifood", id: String(x[0]), nome: x[1], ean: x[2], ativo: saiu ? false : x[3] === true, lido: saiu ? lidoAt : lidoTodos, preco: x[4] || "" }]; }));
    for (const x of (at && at.itens) || []) { const a = ifood.get(String(x[0])); if (atNovo || !a) ifood.set(String(x[0]), { app: "ifood", id: String(x[0]), nome: x[1], ean: x[2] || (a || {}).ean, ativo: atNovo ? true : x[3] === true, lido: lidoAt, preco: x[4] || (a || {}).preco || "" }); }
    const ze = new Map(((D.ze && D.ze.itens) || []).map((x) => [String(x[0]), { app: "ze", id: String(x[0]), nome: x[1], ean: x[3], ativo: x[2] === 1, par: Array.isArray(x[4]) ? x[4] : [], preco: x[5] || "" }]));
    const marca = atMarca(D);
    for (const [app, m] of [["ze", ze], ["ifood", ifood]]) for (const p of m.values()) { p.n = ldNorm(p.nome); marca(app, p); }
    const porEan = new Map();
    for (const p of ifood.values()) { const e = semZero(p.ean); if (e.length >= 7 && !porEan.has(e)) porEan.set(e, p); }
    for (const p of ifood.values()) { const c = ldParFixo(p.ean, p.nome); if (c && (!porEan.has(c) || (p.ativo && !porEan.get(c).ativo))) porEan.set(c, p); } // 02k: pelo código do Linx
    const M = { ze, ifood, dono: new Map(), lista: { ze: [...ze.values()].map((p) => [p.id, p.nome, p]), ifood: [...ifood.values()].map((p) => [p.id, p.nome, p]) } };
    const lei = atLeituras(D);
    M.leitura = lei;
    // o que a loja ensinou por código do Linx também liga o Zé ao iFood quando o produto está sem estoque
    LD.ensId = new Map();
    const ensPar = new Map(), doCod = (m, cod) => [...m.values()].filter((p) => semZero(p.ean) === cod || ldParFixo(p.ean, p.nome) === cod);
    for (const [cod, n] of Object.entries(D.nomes || {})) {
      const pega = (app, m) => (n[app] && n[app].ids ? n[app].ids.map((i) => m.get(String(i))).filter(Boolean) : null);
      const zs = pega("ze", ze), fs = pega("ifood", ifood);
      for (const p of [...(zs || []), ...(fs || [])]) LD.ensId.set(p.app + p.id, cod);
      if (!zs && !fs) continue;
      const a = zs || doCod(ze, cod), b = fs || doCod(ifood, cod);
      if (b.length) for (const z of a) ensPar.set(z.id, b);
    }
    for (const z of ze.values()) {
      const mao = ((D.pares || {})[z.id] || []).map((i) => ifood.get(String(i))).filter(Boolean);
      const rob = z.par.map((i) => ifood.get(String(i))).filter(Boolean);
      const c = ldParFixo(z.ean, z.nome), e = (c && porEan.get(c)) || porEan.get(semZero(z.ean));
      const ens = ensPar.get(z.id);
      if (mao.length || ens) Object.assign(z, { ifs: ens || mao, como: "mao", talvez: [] });
      else if (rob.length) Object.assign(z, { ifs: [rob[0]], como: "robo", talvez: rob.slice(1) });
      else if (e) Object.assign(z, { ifs: [e], como: "ean", talvez: [] });
      else Object.assign(z, { ifs: null, como: "", talvez: [] }); // pelo nome só na hora de mostrar (é conta demorada)
      for (const f of z.ifs || []) if (!M.dono.has(f.id)) M.dono.set(f.id, z);
    }
    return M;
  }
  // situação de agora: vale a última mudança feita pelo site, até o app ser lido de novo
  function ldAtivo(p) {
    const u = ((LD.r && LD.r.pedidos) || []).find((x) => x.app === p.app && x.status === "feito" && x.alvos.some((y) => String(y.id) === p.id));
    if (u && ldIgnorarFeito) return p.ativo; // segura a linha no bloco de origem durante a confirmação
    const lido = p.lido === undefined ? LD.M.leitura[p.app] : p.lido;
    if (u) return !(lido >= ldMs(u.atualizadoEm) + AT_FOLGA) ? u.acao === "ligar" : p.ativo;
    // desativado pelo site há mais de um dia (a lista de pedidos só tem as últimas 24 h) e o app ainda não foi lido de novo
    const off = p.ativo && !p.marcado && LD.des && LD.des.get(p.app + p.id);
    return off && !(lido >= off + AT_FOLGA) ? false : p.ativo;
  }
  // pedido que ACABOU de terminar (mostra "Ativado"/"Desativado" por um instante)
  const ldRecemFeito = (x, app) => ((LD.r && LD.r.pedidos) || []).find((p) => (!app || p.app === app) && p.status === "feito" && !ldRuim(p) && Date.now() - ldMs(p.atualizadoEm) < CONFIRMA_MS && p.alvos.some((y) => ldDoAlvo(x, p.app, y)));
  function ldLinhaDe(z) {
    if (z.ifs === null) {
      const f = (ligaPorNome(z.nome, LD.M.lista.ifood) || [])[2];
      const livre = f && !LD.M.dono.has(f.id) ? f : null;
      z.ifs = livre ? [livre] : [];
      z.como = livre ? "nome" : "";
      if (livre) LD.M.dono.set(livre.id, z);
    }
    return { k: "z" + z.id, ze: [z], ifood: z.ifs, talvez: z.talvez, como: z.como };
  }
  function ldAchar(q, app) {
    const pal = ldNorm(q).split(/\s+/).filter(Boolean);
    if (!pal.length || pal.join("").length < 2) return null;
    const cod = /^\d{7,}$/.test(q.trim()) ? semZero(q) : "";
    const bate = (p) => (cod ? semZero(p.ean) === cod : pal.every((w) => p.n.includes(w)));
    if (app) return [...LD.M[app].values()].filter(bate).sort((a, b) => ldAtivo(b) - ldAtivo(a) || a.nome.localeCompare(b.nome));
    const L = new Map();
    const poe = (x) => L.has(x.k) || L.set(x.k, x);
    const zs = [...LD.M.ze.values()].filter(bate), fs = [...LD.M.ifood.values()].filter(bate);
    const ord = (l) => l.sort((a, b) => ldAtivo(b) - ldAtivo(a) || a.n.indexOf(pal[0]) - b.n.indexOf(pal[0]) || a.nome.localeCompare(b.nome));
    for (const z of ord(zs).slice(0, 60)) poe(ldLinhaDe(z));
    for (const f of ord(fs).slice(0, 60)) {
      const d = LD.M.dono.get(f.id) || (ligaPorNome(f.nome, LD.M.lista.ze) || [])[2];
      const x = d && ldLinhaDe(d);
      poe(x && x.ifood.includes(f) ? x : { k: "i" + f.id, ze: [], ifood: [f], talvez: [], como: "" });
    }
    const lig = (x) => [...x.ze, ...x.ifood].some(ldAtivo);
    return [...L.values()].sort((a, b) => lig(b) - lig(a));
  }
  const ldSit = (l) => (l.length ? l.some(ldAtivo) : null); // null = não achei neste app
  const ldPedidoDe = (x, app) => ((LD.r && LD.r.pedidos) || []).find((p) => ldAndando(p) && (!app || p.app === app) && p.alvos.some((y) => ldDoAlvo(x, p.app, y)));
  // o pedido é deste produto? Pelo código do app ou, quando a pessoa colou o nome, pelo código do Linx
  const ldDoAlvo = (x, app, y) => (y.id ? x[app].some((z) => z.id === String(y.id)) : !!y.cod && y.cod === x.cod);
  const ldNaoAchou = (p) => p.status === "erro" && (!p.alvos.length || /não (achei|encontrei) (o|este) produto/i.test(p.res || ""));
  const ldPara = (p) => p.status === "pedido" || (p.app === "ifood" && p.status === "ligando");
  const ldNome = (x) => x.nome || (x.ze[0] || x.ifood[0]).nome;
  const ldLei = (app) => atLeituras(PG_EST.D || {})[app];
  // o estoque da loja inteiro, cada produto com o que ele é no Zé e no iFood
  function ldUsar(D) {
    S.dce = D;
    LD.D = D;
    if (!LD.r || String(D.agora) > String(LD.r.agora)) LD.r = { pedidos: D.pedidos || [], religados: D.religados || [], loja: D.loja, agora: D.agora };
    LD.M = ldMontar(D);
    LD.ljC = LD.lxL = LD.lxP = null;
    LD.des = new Map((D.desativados || []).map((x) => [x.app + x.id, x.em]));
    const ids = (l) => (l && l.ids && l.ids.length ? new Set(l.ids.map(String)) : null);
    LD.port = { ze: ids(D.portfolioZe), ifood: ids(D.portfolioIfood) };
    const cz = PG_EST.cz;
    LD.S = ((cz && cz.com) || []).map((l) => {
      const pega = (app) => l[app].map((p) => LD.M[app].get(String(p.id))).filter(Boolean);
      return { k: "s" + l.cod, cod: l.cod, est: true, nome: l.nome, cat: ldCat(l.nome, l.art), qtd: l.qtd, vendeu: l.vendeu, oculto: !!(D.ocultos || {})[l.cod], gelL: l.gelL || [], nao: l.nao || {}, ens: l.ens || [], erro: l.erro || null, ze: pega("ze"), ifood: pega("ifood"), talvez: [], como: "" };
    });
    LD.ordem = null;
    LD.semC = null;
  }
  // gelando de verdade: ainda falta tempo, ou a hora passou e o app ainda não mudou
  function ldGel(x) {
    const l = (x.est ? x.gelL : ((LD.D && LD.D.gelando) || []).filter((g) => g.ean === ldCod(x))).filter((g) => g.status === "gelando" && (g.mao || ldMs(g.liga_em) > Date.now()));
    return ldFalta(x, "ligar").length ? l.sort((a, b) => (a.liga_em < b.liga_em ? 1 : -1))[0] : null;
  }
  const ldCod = (x) => x.cod || "p:" + x.k;
  // quanto do tempo de gelar já passou, de 0 a 100: o floco vai ficando azul em volta e fecha na hora de ativar (v2026.12.30m)
  function ldGelou(g) {
    const ini = ldMs(g.chegou_em), fim = ldMs((g.mao ? gelHora(g.liga_em) : g.liga_em).slice(0, 16) + ":00");
    return fim > ini ? Math.max(0, Math.min(100, Math.floor(((Date.now() - ini) / (fim - ini)) * 100))) : 100;
  }
  setInterval(() => { if (!document.hidden && S.usuario && $("#ld-res") && $("#ld-res .floco.on")) ldPintar(); }, 30000);
  /* categoria (v2026.12.29ze): o nome manda quando é claro, porque no cadastro do Linx tem cigarro em "Tênis" e vinho em "Ninhos";
     no resto vale o Artigo do cadastro, que vem no mesmo relatório de estoque */
  const LD_CATS = ["Cerveja", "Bebida quente", "Vinho e espumante", "Drinks prontos", "Refrigerante", "Energético", "Água", "Suco e isotônico", "Salgados e doces", "Cigarro", "Outros"];
  const LD_CAT_NOME = [
    [/\b(cigarro|seda|isqueiro|charuto|palheiro|tabaco)\b/, "Cigarro"],
    [/\b(ice|beats?|brutal fruit|mixed|drink pronto|xeque mate|cabare)\b/, "Drinks prontos"],
    [/\b(amendoi[mn]|batata|salgadinho|chocolate|bala|balas|bombom|bis|chiclete|doritos|cheetos|cebolitos|ruffles|lacta|halls|mentos|trident|elma|oreo|lays|pipoca|torcida|todynho)\b/, "Salgados e doces"],
    [/\b(energ\w*|red bull|monster|tnt|night power|fusion)\b/, "Energético"],
    [/\b(isot\w*|gatorade|powerade|sucos?|del valle|nectar|bebida adocada)\b/, "Suco e isotônico"],
    [/\b(vodka|gin|whisky|whiskey|cachaca|aguardente|rum|licor|conhaque|tequila|aperitivo|campari|bourbon|vermouth|pitu|ypioca|caninha|gordons|jim beam)\b/, "Bebida quente"],
    [/\b(refrigerante|refri|ref|guarana|pepsi|coca|fanta|sprite|schweppes|h2oh|tonica|soda|sukita)\b/, "Refrigerante"],
    [/\b(vinhos?|vh|vin|espumante|sidra|cidra|lambrusco|frisante|casillero)\b/, "Vinho e espumante"],
    [/^agua\b/, "Água"],
    [/\b(cerveja|cerv|heineken|brahma|budweiser|skol|antarctica|stella|corona|spaten|amstel|itaipava|bohemia|eisenbahn|original|becks)\b/, "Cerveja"],
  ];
  const LD_CAT_ARTIGO = [
    [/cerv/, "Cerveja"], [/destilad|brancas|licor/, "Bebida quente"], [/vinho|espumante/, "Vinho e espumante"], [/mista/, "Drinks prontos"], [/refrig/, "Refrigerante"],
    [/energ/, "Energético"], [/^aguas?$/, "Água"], [/suco|isoton/, "Suco e isotônico"], [/entrada|snack|doce|chocolate/, "Salgados e doces"], [/charuto|fumador/, "Cigarro"],
  ];
  function ldCat(nome, art) {
    const n = ldNorm(nome), a = ldNorm(art).trim();
    const x = LD_CAT_NOME.find(([re]) => re.test(n)) || (a && LD_CAT_ARTIGO.find(([re]) => re.test(a)));
    return x ? x[1] : "Outros";
  }
  // produto do portfólio ideal do Zé e do portfólio do iFood (bolinha amarela e vermelha ao lado do nome)
  const ldPort = (x, app) => { const s = LD.port && LD.port[app]; return !!s && x[app].some((p) => s.has(p.id)); };
  // situação (LD.f, as abas), portfólio (LD.po) e categoria (LD.cat) somam. "Erro de cadastro" é marca, não situação
  const ldNoFiltro = (x, c) => (!LD.po || ldPort(x, LD.po)) && (!LD.f || (LD.f === "erro" ? !!x.erro : LD.f === "loja" ? !!x.est && ldNaLoja(x) === false : LD.f === "falta" ? ldFalta3(x).length > 0 : LD.f === "lj" ? !!x.est && !!ldNaLoja(x) && ldClasse(x) === "off" : (c || ldClasse(x)) === LD.f));
  // os do portfólio que não têm estoque no Linx: não estão na lista da loja, mas contam no Seu Zé
  function ldPortFora(app) {
    const s = LD.port && LD.port[app];
    if (!s) return [];
    const daLoja = new Set(LD.S.flatMap((x) => x[app].map((p) => p.id)));
    return [...s].filter((id) => !daLoja.has(id)).map((id) => LD.M[app].get(id)).filter(Boolean).map((p) => ({ ...(app === "ze" ? ldLinhaDe(p) : { k: "i" + p.id, ze: [], ifood: [p], talvez: [], como: "" }), cat: ldCat(p.nome) })).sort((a, b) => ldNome(a).localeCompare(ldNome(b)));
  }
  const LD_CLASSES = [["off", "Desativados"], ["um", "Em um app só"], ["gel", "Gelando"], ["on", "Ativos"], ["na", "Fora dos apps"]];
  function ldClasse(x) {
    const a = ldSit(x.ze), b = ldSit(x.ifood);
    if (!x.est && (a || b)) return "sem";
    if (x.oculto && !a && !b) return "na";
    if (a === null && b === null) return "na";
    if (a !== false && b !== false) return "on";
    if (ldGel(x)) return "gel";
    return a || b ? "um" : "off";
  }
  // ativo no Zé ou no iFood, mas sem estoque no Linx (v2026.12.30h)
  function ldSem() {
    if (LD.semC) return LD.semC;
    const loja = new Set(LD.S.flatMap((x) => [...x.ze, ...x.ifood].map((p) => p.app + p.id))), L = new Map();
    const fica = (p, k) => ldAtivo(p) || (LD.bl && LD.bl.get(k) === "sem");
    const poe = (x) => { if (!L.has(x.k) && ![...x.ze, ...x.ifood].some((p) => loja.has(p.app + p.id))) L.set(x.k, { ...x, cat: ldCat(ldNome(x)) }); };
    for (const z of LD.M.ze.values()) if (fica(z, "z" + z.id)) poe(ldLinhaDe(z));
    for (const f of LD.M.ifood.values()) if (fica(f, "i" + f.id)) { const d = LD.M.dono.get(f.id); poe(d ? ldLinhaDe(d) : { k: "i" + f.id, ze: [], ifood: [f], talvez: [], como: "" }); }
    return (LD.semC = [...L.values()].sort((a, b) => ldNome(a).localeCompare(ldNome(b))));
  }
  // os blocos da lista, na ordem em que aparecem: primeiro o que precisa de alguém (pedido do Tálisson, 29/12)
  const LD_BLOCOS = [
    // v2026.12.31e: a Loja (página do cliente) entra na conta dos grupos (pedido do Tálisson, 30/12)
    ["off", "Desativados nos 3", "Têm estoque, mas não vendem no Zé, no iFood nem na Loja"],
    ["lj", "Ativados só na Loja", "Desativados no Zé e no iFood"],
    ["fz", "Desativados só no Zé", "Ativados no iFood e na Loja"],
    ["fi", "Desativados só no iFood", "Ativados no Zé e na Loja"],
    ["umi", "Ativados só no iFood", "Desativados no Zé e na Loja"],
    ["umz", "Ativados só no Zé", "Desativados no iFood e na Loja"],
    ["lx", "Desativados só na Loja", "Vendem no Zé ou no iFood, mas o cliente da Loja não vê"],
    ["sem", "Ativados sem estoque", "Estão vendendo no app, mas não achei estoque no Linx. Confira antes de desativar"],
    ["gel", "Gelando", "Ativam sozinhos na hora marcada"],
    ["on", "Ativados nos 3", "Tudo certo. Casco vazio e carne por quilo nunca aparecem na Loja"],
    ["oni", "Ativados no iFood, não achei no Zé", "Toque em \"não achei\" para dizer qual é no Zé"],
    ["onz", "Ativados no Zé, não achei no iFood", "Toque em \"não achei\" para dizer qual é no iFood"],
    ["na", "Fora dos apps", "Têm estoque na loja, mas não achei no Zé nem no iFood, ou alguém marcou que não vende lá"],
    ["fora", "Desativados e sem estoque", "Não têm estoque no Linx"],
  ];
  // o bloco também fica parado enquanto a pessoa mexe, como a ordem
  const ldBlocoCru = (x) => {
    const c = ldClasse(x), a = ldSit(x.ze), b = ldSit(x.ifood), lj = x.est ? ldNaLoja(x) : null;
    if (x.est && c === "off" && lj) return "lj";
    if (x.est && c === "um" && lj) return a ? "fi" : "fz";
    if (x.est && c === "on" && lj === false) return "lx";
    return !x.est && c !== "sem" ? "fora" : c === "um" ? (a ? "umz" : "umi") : c === "on" && b === null ? "onz" : c === "on" && a === null ? "oni" : c;
  };
  function ldBloco(x) {
    LD.bl = LD.bl || new Map();
    if (LD.bl.has(x.k)) return LD.bl.get(x.k);
    LD.fb = LD.fb || new Map(); // linhas que acabaram de mudar: ficam no bloco de origem por um instante
    const pin = LD.fb.get(x.k);
    let v;
    if (pin && Date.now() < pin.ate) v = pin.bloco;
    else {
      if (pin) LD.fb.delete(x.k);
      v = ldBlocoCru(x);
      if (!pin && ldRecemFeito(x)) {
        ldIgnorarFeito = true;
        const origem = ldBlocoCru(x); // o bloco onde estava antes de mudar
        ldIgnorarFeito = false;
        if (origem !== v) {
          LD.fb.set(x.k, { bloco: origem, ate: Date.now() + CONFIRMA_MS });
          v = origem;
          setTimeout(() => { if ($("#ld-corpo")) ldPintar(); }, CONFIRMA_MS + 80); // depois deixa a linha sair
        }
      }
    }
    LD.bl.set(x.k, v);
    return v;
  }
  // a ordem fica parada enquanto a pessoa mexe, para o produto não fugir do dedo
  function ldOrdem() {
    if (LD.ordem) return LD.ordem;
    if (!LD.guarda) { LD.bl = new Map(); LD.semC = null; }
    const g = new Map(LD_CLASSES.map(([c]) => [c, []]));
    for (const x of LD.S) g.get(ldClasse(x)).push(x);
    // do maior estoque para o menor (pedido do Tálisson, 29/12)
    for (const l of g.values()) l.sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome));
    return (LD.ordem = g);
  }
  // o que falta mudar em cada app para chegar na ação pedida
  const ldFalta = (x, acao) => ["ze", "ifood"].filter((app) => x[app].some((p) => ldAtivo(p) !== (acao === "ligar")));
  const ldNos = (l) => (l.length > 1 ? "nos dois" : `no ${LG_NOME[l[0]]}`);
  const ldVerbo = (acao) => (acao === "ligar" ? "Ativar" : "Desativar");
  const ldNum = (n) => String(n).replace(".", ",");
  const LD_CEL = matchMedia("(max-width: 600px)");
  const LD_PC = matchMedia("(min-width: 1001px)"); // no computador as situações ficam de lado (v2026.12.30j)
  for (const m of [LD_CEL, LD_PC]) m.addEventListener("change", () => { if ($("#ld-corpo")) ldPintar(); });
  const SETA = '<svg class="ld-seta" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  // o Linx manda tudo em maiúsculas: "CERV HEINEKEN LN 330ML" vira "Cerv Heineken LN 330ml"
  const ldBonito = (t) => (/[a-z]/.test(t) ? t : t.toLowerCase().replace(/[a-zà-ÿ]+/g, (w, i, o) => (/^(ln|lt|pet|ow|kg)$/.test(w) && !/\d/.test(o[i - 1] || "") ? w.toUpperCase() : /\d/.test(o[i - 1] || "") ? (w === "l" ? "L" : w) : /^(de|da|do|das|dos|e|com)$/.test(w) && i ? w : w[0].toUpperCase() + w.slice(1))));
  // casco vazio, carne por quilo, taxa: nunca aparecem para o cliente
  const ldNunca = (nome) => !LD.D || !LD.D.lojaNunca || new RegExp(LD.D.lojaNunca).test(String(nome).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
  // true/false = aparece ou não para o cliente do QR Code; null = não dá para vender lá (sem cadastro ou sem preço no Linx, ou nunca aparece).
  // v2027.01.02k: sem estoque nasce desativado; quem ativar faz aparecer assim mesmo, até o estoque chegar e voltar à regra normal
  function ldNaLoja(x) {
    const l = ldLinx(x);
    if (!l || !l.preco || ldNunca(l.nome)) return null;
    const k = semZero(l.cod) || l.cod;
    return !(LD.D.lojaFora || {})[k] && (l.qtd > 0 || !!(LD.D.lojaSim || {})[k]);
  }
  async function ldLoja(x, ativo) {
    LD.lojaIndo = LD.lojaIndo || new Set();
    if (LD.lojaIndo.has(x.k)) return;
    const nt = { st: "indo" };
    ntLado(x.k, ldNome(x), ativo ? "ligar" : "desligar", "loja", nt);
    LD.lojaIndo.add(x.k); LD.erro = LD.erroK = ""; ldPintar();
    const l = ldLinx(x);
    try { const r = await api("POST", "/api/loja/produto", { cod: l.cod, nome: l.nome, ativo }); LD.D.lojaFora = r.lojaFora; LD.D.lojaSim = r.lojaSim || {}; nt.st = "ok"; } catch (e) { nt.st = "erro"; nt.por = e.message; LD.erro = `Não consegui mudar na Loja: ${e.message}`; LD.erroK = x.k; }
    LD.lojaIndo.delete(x.k); ldPintar();
  }
  function ldHtmlLinha(x) {
    const nome = ldNome(x), adm = !!(S.usuario && S.usuario.admin);
    const outro = !x.est && x.ze.length && x.ifood.length ? x.ifood.map((f) => f.nome).filter((n) => ldNorm(n) !== ldNorm(nome)) : [];
    const ps = Object.fromEntries(["ze", "ifood"].map((app) => [app, ldPedidoDe(x, app)]));
    const vai = LD.indo.get(x.k), indo = (app) => !!(vai && (vai[app] || []).length);
    const on = (app) => (ps[app] ? ps[app].acao === "ligar" : indo(app) ? vai.acao === "ligar" : ldSit(x[app]));
    const apps = ["ze", "ifood"].filter((app) => x[app].length || ps[app]);
    const guarda = (app) => app === "ifood" && !!ps.ifood && ps.ifood.status === "pedido" && ldSemIfood(); // v2027.01.01d: esperando o iFood conectar, sem ficar girando
    const anda = !!vai || apps.some((app) => ps[app]);
    const gel = ldGel(x), falta = ldFalta(x, "ligar");
    const c = LD.conf && LD.conf.k === x.k;
    const cel = LD_CEL.matches, lx = ldLinx(x);
    // uma chavinha para cada app, sempre na mesma coluna. Fora do estoque e sem par, a chavinha também procura no outro app
    const ch = (app) => (x[app].length || ps[app] ? chave(on(app), `${nome} no ${LG_NOME[app]}`, `data-ld-faz="${on(app) ? "desligar" : "ligar"}" data-ld-k="${esc(x.k)}"${!x.est && apps.length < 2 ? "" : ` data-ld-so="${app}"`}`, LG_NOME[app], !!ps[app] || indo(app)).replace('class="ch', `class="ch ch-${app}${guarda(app) ? " guarda" : ""}`) : x.est ? `<button class="ch-na" type="button" data-ld-ens="${app}" data-ld-k="${esc(x.k)}" aria-label="${esc(nome)}: dizer qual é no ${LG_NOME[app]}"><span>${LG_NOME[app]}</span><small>${x.nao[app] ? "não tem" : "não achei"}</small></button>` : lx ? `<button class="ch-na" type="button" data-ld-ens="${app}" data-ld-k="${esc(x.k)}" aria-label="${esc(nome)}: dizer qual é no ${LG_NOME[app]}"><span>${LG_NOME[app]}</span><small>${ldNaoTem(x, app) ? "não tem" : "não achei"}</small></button>` : `<span class="ch-na"><span>${LG_NOME[app]}</span><small>não achei</small></span>`);
    const floco = gel ? `<span class="floco on" role="img" aria-label="Gelando: ${ldGelou(gel)}% do tempo" title="Gelando: ${ldGelou(gel)}% do tempo" style="--gel:${ldGelou(gel)}%">${FLOCO}${FLOCO}</span>` : falta.length && !anda ? `<button class="floco" type="button" data-gel-k="${esc(x.k)}" aria-pressed="${!!(c && LD.conf.tipo === "gel")}" aria-label="Gelando: ${esc(nome)}" title="Gelando: ativar sozinho daqui a algumas horas">${FLOCO}</button>` : '<span class="floco-na"></span>';
    const marca = [...x.ze, ...x.ifood].filter((p) => p.marcado && ldAtivo(p)).map((p) => ((LD.D && LD.D.ativados) || []).find((m) => m.app === p.app && String(m.id) === p.id)).filter((m) => m && m.como !== "site");
    const link = (attr, tx) => `<button class="ld-lk" type="button" ${attr}>${tx}</button>`;
    const lks = !adm || c ? "" : [falta.length && !anda && !gel ? link(`data-at-k="${esc(x.k)}"`, "Já ativei") : "", marca.length ? link(`data-at-desfazer="${esc(x.k)}"`, "Desfazer Já ativei") : "", x.oculto ? link(`data-dce-voltar="${esc(x.cod)}"`, "Voltar para a lista") : x.est && (!apps.length || (falta.length && !gel)) ? link(`data-dce-ocultar="${esc(x.cod)}"`, "Não vende") : ""].join("");
    const ens = c || anda || !x.est ? "" : x.ens.map((app) => link(`data-ld-ens="${app}" data-ld-k="${esc(x.k)}"`, `Trocar o nome do ${LG_NOME[app]}`)).join("");
    const info = x.est ? `<button class="ld-info${x.erro ? " on" : ""}" type="button" data-ld-erro="${esc(x.k)}" aria-label="${x.erro ? "Ver o erro de cadastro" : "Marcar erro de cadastro"}: ${esc(nome)}" title="Erro de cadastro no Linx"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 11v6M12 7.2v.1"/></svg>${cel ? "Erro de cadastro" : ""}</button>` : "";
    const est = x.est ? `${ldNum(x.qtd)} un.${x.vendeu ? `, vendeu ${ldNum(x.vendeu)} no mês` : ""}` : "sem estoque no Linx";
    // preço em cada app, para a loja conferir se é o mesmo produto antes de ativar (v2026.12.30zc)
    const precoNum = (s) => { let t = String(s).replace(/[^\d.,]/g, ""); if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", "."); return parseFloat(t) || 0; };
    const precoApp = (app) => { const p = (x[app] || []).find((q) => q.preco); const n = p ? precoNum(p.preco) : 0; return n ? brl(n) : ""; };
    const precoLinxEan = () => { if (!LD.precoLinx) return 0; for (const e of [x.cod, ...(x.ze || []).map((p) => p.ean), ...(x.ifood || []).map((p) => p.ean)]) { const v = e && LD.precoLinx.get(semZero(e)); if (v) return v; } return 0; };
    const precoLojaN = (lx && lx.preco) || precoLinxEan();
    // v2026.12.31i: o selo da Loja mostra o preço sugerido, sem centavo quebrado (Tálisson, 30/12). Mesma conta do Vender: real cheio, senão ,50, senão a dezena, para cima e no máximo 30 centavos
    const precoCheio = (reais) => { const p = Math.round(reais * 100); return (p % 50 === 0 ? p : [100, 50, 10].map((n) => Math.ceil(p / n) * n).find((c) => c - p <= 30) || p) / 100; };
    const precoSite = (lx && lx.preco ? [lx.cod] : [x.cod, ...(x.ze || []).map((p) => p.ean), ...(x.ifood || []).map((p) => p.ean)]).map((e) => (LD.precoSite || {})[semZero(e)]).find(Boolean); // v2027.01.02l: 10% acima do Zé
    const precoLoja = precoLojaN ? brl(precoSite ? precoSite / 100 : precoCheio(precoLojaN)) : "";
    const PZ_NOME = { ze: "Zé", ifood: "iFood", loja: "Loja" };
    const precos = [["ze", precoApp("ze")], ["ifood", precoApp("ifood")], ["loja", precoLoja]].filter(([, v]) => v);
    const precoTx = precos.length ? `<small class="ld-precos">${precos.map(([app, v]) => `<b class="ld-pz ${app}">${PZ_NOME[app]} ${esc(v).replace(/^R\$\s*/, "<i>R$ </i>")}</b>`).join("")}</small>` : "";
    const volta = [...x.ze, ...x.ifood].find((p) => p.volta && !ldAtivo(p));
    const sit = apps.map((app) => {
      const p = ps[app];
      if (!p && indo(app)) return `<span class="lg-s ld-indo ${app}">${LG_NOME[app]}: enviando</span>`;
      if (p) {
        const q = p.acao === "ligar" ? "ativando" : "desativando";
        return `<span class="lg-s ld-indo ${app}${guarda(app) ? " guarda" : ""}">${guarda(app) ? `iFood: ${p.acao === "ligar" ? "ativa" : "desativa"} ao conectar` : `${LG_NOME[app]}: ${q}${ldEspera(p)}`}${ldPara(p) ? `<button class="ld-lk" type="button" data-ld-cancelar="${p.id}" aria-label="Parar: ${esc(nome)} no ${LG_NOME[app]}">Parar</button>` : ""}</span>`;
      }
      const feito = ldRecemFeito(x, app);
      if (feito) return `<span class="lg-s ld-ok ${app}">${LG_NOME[app]}: ${feito.acao === "ligar" ? "Ativado" : "Desativado"}<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg></span>`;
      const u = ((LD.r && LD.r.pedidos) || []).find((y) => y.app === app && y.alvos.some((z) => ldDoAlvo(x, app, z)));
      if (u && ldNaoAchou(u)) return LD.busca && LD.busca.k === x.k ? "" : `<span class="lg-s lg-ruim">Não encontrei no ${LG_NOME[app]}. <button class="ld-lk" type="button" data-ld-ens="${app}" data-ld-k="${esc(x.k)}">Colar o nome que está lá</button></span>`;
      return u && ldRuim(u) ? `<span class="lg-s lg-ruim">${LG_NOME[app]}: não consegui ${u.acao === "ligar" ? "ativar" : "desativar"}, veja o motivo em "Precisa de você"</span>` : "";
    }).join("");
    // o site desativou um cadastro, mas o app tem outro do mesmo produto ainda ativado: diz qual, senão parece que a mudança não pegou
    const saiuPeloSite = (p) => !ldAtivo(p) && ((LD.des && LD.des.has(p.app + p.id)) || ((LD.r && LD.r.pedidos) || []).some((u) => u.app === p.app && u.status === "feito" && u.acao === "desligar" && u.alvos.some((y) => String(y.id) === p.id)));
    const parte = anda ? "" : apps.map((app) => { const l = x[app].filter(ldAtivo); return l.length && x[app].some(saiuPeloSite) ? `<span class="lg-s ld-lf">O ${LG_NOME[app]} tem outro cadastro deste produto ainda ativado: ${l.map((p) => esc(ldBonito(p.nome))).join(", ")}</span>` : ""; }).join("");
    const pt = ["ze", "ifood"].filter((app) => ldPort(x, app)).map((app) => `<i class="ld-pi ${app}" role="img" aria-label="Portfólio do ${LG_NOME[app]}" title="Portfólio do ${LG_NOME[app]}"></i>`).join("");
    // v2026.12.31d: a Loja (página do cliente, QR Code) muda na hora, sem robô. v2027.01.02k: toda linha tem a Loja, com ou sem estoque; quando não dá, diz por quê
    const lo = ldNaLoja(x);
    const loCh = lo !== null ? chave(lo, `${nome} na Loja`, `data-ld-loja="${lo ? "0" : "1"}" data-ld-k="${esc(x.k)}"`, "Loja", !!LD.lojaIndo && LD.lojaIndo.has(x.k)).replace('class="ch', 'class="ch ch-loja')
      : !lx ? `<button class="ch-na" type="button" data-ld-ens="loja" data-ld-k="${esc(x.k)}" aria-label="${esc(nome)}: dizer qual é no Linx"><span>Loja</span><small>não achei</small></button>`
      : `<span class="ch-na" title="${ldNunca(lx.nome) ? "Não aparece para o cliente" : "Falta o preço de venda no Linx"}"><span>Loja</span><small>${ldNunca(lx.nome) ? (/carne|picanha|fraldinha|maminha/i.test(lx.nome) ? "por quilo" : "casco") : "sem preço"}</small></span>`;
    // v2026.12.31e: muda tudo de uma vez e diz onde. Só aparece o que ainda falta: tudo desativado mostra Ativar, tudo ativado mostra Desativar
    const alvos = [...apps, ...(lo === true || lo === false ? ["loja"] : [])], ligado = (a) => (a === "loja" ? lo : !!on(a));
    const onde = `nos ${alvos.length}`, quais = alvos.map((a) => (a === "loja" ? "na Loja" : `no ${LG_NOME[a]}`)).join(", ").replace(/, ([^,]+)$/, " e $1");
    const bt3 = (acao) => `<button type="button" data-ld-faz="${acao}" data-ld-tudo="1" data-ld-k="${esc(x.k)}" aria-label="${ldVerbo(acao)} ${esc(nome)} ${quais}" title="${ldVerbo(acao)} ${quais}">${ldVerbo(acao)}<span> ${onde}</span></button>`;
    const n3 = alvos.length < 2 || anda || c ? "" : `<span class="ld-n3${alvos.some(ligado) && !alvos.every(ligado) ? " dois" : ""}"><b>${onde[0].toUpperCase() + onde.slice(1)}</b>${alvos.every(ligado) ? "" : bt3("ligar")}${alvos.some(ligado) ? bt3("desligar") : ""}</span>`;
    const nm = `<span class="ld-nm">${esc(ldBonito(nome))}</span>`, no2 = outro.map((n) => `<small>No iFood: ${esc(ldBonito(n))}</small>`).join("");
    // no celular (v2026.12.30c) a linha tem nome, estoque, floco e chavinhas; o resto abre ao tocar no nome
    const aberto = cel && LD.pts === x.k;
    const mais = !aberto ? "" : `<div class="ld-mx">${lks}${info}${ens}</div>`;
    const esq = cel
      ? `<button class="lg-n ld-ab" type="button" data-ld-pts="${esc(x.k)}" aria-expanded="${aberto}">${nm}${no2}<small class="ld-sb">${est}${pt}${SETA}</small>${precoTx}</button>`
      : `<span class="lg-n">${nm}${pt}${no2}<span class="ld-lks"><small>${est}</small>${info}${lks}${ens}</span>${precoTx}</span>`;
    return `<li class="ld-li${aberto ? " aberto" : ""}"><div class="ld-l">${esq}<span class="ld-dr"><span class="ld-cs">${floco}${ch("ze")}${ch("ifood")}${loCh}</span>${n3}</span></div>${lo === false && x.est ? '<span class="lg-s ld-lf">Desativado na Loja, o cliente não vê</span>' : lo && lx.qtd <= 0 ? '<span class="lg-s ld-lf">Ativado na Loja mesmo sem estoque no Linx</span>' : ""}${parte}${LD.erro && LD.erroK === x.k ? `<span class="lg-s lg-ruim" role="alert">${esc(LD.erro)}</span>` : ""}${mais}${gel ? ldHtmlGel(x, gel) : ""}${volta ? atAviso(volta.volta) : ""}${x.erro && !(c && LD.conf.tipo === "erro") ? `<span class="lg-s ld-err">Erro de cadastro no Linx${x.erro.obs ? `: ${esc(x.erro.obs)}` : ""}. <small>${esc(x.erro.por || "")}</small></span>` : ""}${sit}${LD.busca && LD.busca.k === x.k ? ldHtmlProcurar() : ""}${c ? (LD.conf.tipo === "gel" ? ldHtmlGelar(x) : LD.conf.tipo === "erro" ? ldHtmlErro(x) : LD.conf.tipo === "at" ? ldHtmlJa() : ldHtmlConf(x)) : ""}</li>`;
  }
  function ldHtmlGel(x, g) {
    const s = g.mao ? gelHora(g.liga_em) : g.liga_em;
    const min = Math.ceil((Date.parse(s.slice(0, 16) + ":00-03:00") - Date.now()) / 60000), h = Math.floor(min / 60);
    const onde = ldFalta(x, "ligar").filter((app) => !g.mao || g[app]).map((app) => LG_NOME[app]).join(" e no ") || "app";
    const tx = min > 0 ? `Gelando. Ativa sozinho no ${onde} ${gelTexto(s)}, ${min === 1 ? "falta" : "faltam"} ${h ? `${h} h${min % 60 ? ` ${min % 60} min` : ""}` : `${min} min`}` : g.ze_res || !g.ze ? "Gelou. O iFood espera o Chrome do computador da loja abrir" : "Gelou, ativando em instantes";
    return `<span class="lg-s ld-gl">${tx}. <button class="ld-lk" type="button" data-gel-nao="${g.id}" aria-label="Cancelar gelando: ${esc(ldNome(x))}">Cancelar</button></span>`;
  }
  const ldOps = (l) => l.map((p) => `<label class="lg-op"><input type="checkbox" data-ld-op value="${esc(p.app + p.id)}"${LD.conf.marcado.has(p.app + p.id) ? " checked" : ""}><span><small>${LG_NOME[p.app]}</small>${esc(p.nome)}</span></label>`).join("");
  // "Gelando": a pessoa escolhe 3, 5 ou 8 horas e o site ativa sozinho na hora, onde estiver desativado
  function ldHtmlGelar(x) {
    const falta = ldFalta(x, "ligar"), duvida = falta.some((app) => x[app].length > 1);
    return `<div class="lg-conf"><p><b>Ativar sozinho daqui a quanto tempo?</b> ${duvida ? "Tem mais de um cadastro no app: marque quais ativar." : `Vai ativar no ${falta.map((app) => LG_NOME[app]).join(" e no ")}.`}</p>${duvida ? ldOps(falta.flatMap((app) => x[app])) : ""}<div class="lg-bts lg-horas">${[3, 5, 8].map((h) => `<button class="btn" type="button" data-gel-h="${h}"${LD.conf.marcado.size ? "" : " disabled"}><b>${h} horas</b><small>${gelTexto(gelDaqui(h))}</small></button>`).join("")}<button class="btn" type="button" data-ld-nao>Cancelar</button></div></div>`;
  }
  const ldHtmlErro = (x) => `<div class="lg-conf"><label class="ld-rot" for="ld-obs"><b>O que está errado no cadastro do Linx?</b> Por exemplo: falta o sabor.</label><input id="ld-obs" class="ld-q" type="text" maxlength="120" value="${esc(LD.conf.obs)}" autocomplete="off"><div class="lg-bts"><button class="btn primary" type="button" data-ld-erro-sim>${x.erro ? "Salvar" : "Marcar erro"}</button>${x.erro ? '<button class="btn" type="button" data-ld-erro-nao>Já corrigi no Linx</button>' : ""}<button class="btn" type="button" data-ld-nao>Fechar</button></div></div>`;
  const ldHtmlJa = () => `<div class="lg-conf"><p>Onde você já ativou?</p><div class="lg-bts"><button class="btn" type="button" data-at-em="ze ifood">Nos dois</button><button class="btn" type="button" data-at-em="ze">Só no Zé</button><button class="btn" type="button" data-at-em="ifood">Só no iFood</button><button class="btn" type="button" data-ld-nao>Cancelar</button></div></div>`;
  function ldHtmlConf(x) {
    const { acao, marcado, so } = LD.conf;
    const l = [...x.ze, ...x.ifood, ...x.talvez].filter((p) => (!so || p.app === so) && ldAtivo(p) !== (acao === "ligar"));
    const onde = ["ze", "ifood"].filter((app) => l.some((p) => p.app === app && marcado.has(p.app + p.id)));
    return `<div class="lg-conf"><p>${x.est ? "Tem mais de um cadastro no app. <b>Marque só o que é este produto.</b> Vou guardar a sua escolha." : x.como === "nome" ? "Liguei os dois só pelo nome. <b>É o mesmo produto?</b> Desmarque o que não for." : "O iFood tem outro cadastro parecido. <b>Marque só o que é o mesmo produto.</b>"}</p>${ldOps(l)}<div class="lg-bts"><button class="btn primary" type="button" data-ld-sim${onde.length ? "" : " disabled"}>${onde.length ? `${ldVerbo(acao)} ${LD.conf.loja && onde.length > 1 ? "nos 3" : ldNos(onde) + (LD.conf.loja ? " e na Loja" : "")}` : "Marque pelo menos um"}</button><button class="btn" type="button" data-ld-nao>Cancelar</button></div></div>`;
  }
  // "Ativar todos" leva só quem não tem dúvida: um cadastro só no app, sem pedido, sem gelar e sem ter sido desativado no site
  const ldLote = (app) => (LD.S || []).filter((x) => (!LD.cat || x.cat === LD.cat) && ldNoFiltro(x) && !x.oculto && x[app].length === 1 && ldSit(x[app]) === false && !ldPedidoDe(x, app) && !ldGel(x) && !((LD.D && LD.D.desativados) || []).some((d) => d.app === app && String(d.id) === x[app][0].id) && !((LD.r && LD.r.pedidos) || []).some((p) => p.app === app && p.acao === "desligar" && p.alvos.some((y) => String(y.id) === x[app][0].id)));
  function ldHtmlTodos() {
    if (!S.usuario || !S.usuario.admin) return "";
    const apps = ["ze", "ifood"].map((app) => [app, ldLote(app)]).filter(([, l]) => l.length);
    const v = apps.find(([app]) => app === LD.todos);
    if (!v) return apps.length ? `<div class="lg-dois">${apps.map(([app, l]) => `<button class="ld-dois" type="button" data-lg-todos="${app}">Ativar todos no ${LG_NOME[app]} (${l.length})</button>`).join("")}</div>` : "";
    const fora = LD.S.filter((x) => (!LD.cat || x.cat === LD.cat) && ldNoFiltro(x) && !x.oculto && ldSit(x[v[0]]) === false && !v[1].includes(x)).length;
    return `<div class="lg-conf"><p><b>Ativar ${v[1].length === 1 ? "1 produto" : `${v[1].length} produtos`} no ${LG_NOME[v[0]]} de uma vez?</b> Todos têm estoque na loja.${fora ? ` ${fora === 1 ? "1 fica" : `${fora} ficam`} de fora, para ativar um por um: gelando, já pedido, desativado por alguém no site ou com mais de um cadastro no app.` : ""}</p><div class="lg-bts"><button class="btn primary" type="button" data-lg-todos-sim>Ativar ${v[1].length}</button><button class="btn" type="button" data-ld-nao>Cancelar</button></div></div>`;
  }
  // v2027.01.01za: o que a varredura de 30 em 30 min fez, e um toque para igualar o Zé e o iFood
  function ldHtmlVar() {
    const v = LD.D && LD.D.igualar;
    if (!v || !LD.S) return "";
    const adm = !!(S.usuario && S.usuario.admin), g = [LD.f, LD.po, LD.cat];
    [LD.f, LD.po, LD.cat] = ["um", "", ""];
    const falta = ["ze", "ifood"].map((app) => [app, ldLote(app).length]).filter(([, n]) => n);
    [LD.f, LD.po, LD.cat] = g;
    const f = v.feitos || [], nomes = (l) => l.slice(0, 4).map((x) => esc(ldBonito(x.nome))).join(", ") + (l.length > 4 ? ` e mais ${l.length - 4}` : "");
    const fez = ["Loja", "Zé", "iFood"].map((em) => [em, f.filter((x, i) => x.em === em && f.findIndex((y) => y.em === em && y.nome === x.nome) === i)]).filter(([, l]) => l.length).map(([em, l]) => `<small><b>${em === "Loja" ? "Ativei na Loja" : `Mandei ativar no ${em}`}:</b> ${nomes(l)}</small>`).join("");
    const bt = adm && !v.auto ? falta.map(([app, n]) => `<button class="ld-dois" type="button" data-ld-igualar="${app}">Ativar ${n} no ${LG_NOME[app]}</button>`).join("") : "";
    return `<section class="ld-var" aria-label="Varredura de 30 em 30 minutos"><div><b>Varredura de 30 em 30 min</b><small>${v.t ? `Última ${atHora(v.t)}. ` : ""}Ativo no Zé ou no iFood, ativo na Loja${v.auto ? ". Zé e iFood também se igualam" : ""}.</small>${fez}</div>${adm ? `<span class="ld-vb">${bt}<label>${chave(v.auto, "Igualar o Zé e o iFood sozinho", 'data-ld-auto="1"')}Zé e iFood sozinhos</label></span>` : ""}</section>`;
  }
  const LD_ABAS = [["", "Todos"], ["off", "Desativados"], ["um", "Em um só"], ["on", "Ativos"]];
  const LD_OUTROS = [["falta", "Falta Zé, iFood ou Loja"], ["lj", "Ativados só na Loja"], ["loja", "Desativados na Loja"], ["sem", "Ativos sem estoque"], ["gel", "Gelando"], ["erro", "Erro de cadastro"], ["na", "Fora dos apps"]];
  // os produtos da tela antes da aba: estoque da loja (ou o resultado da pesquisa) e, no filtro do portfólio, também os sem estoque, para a conta bater com a do app
  function ldBase(l) {
    const casa = l ? l.casa : [...ldOrdem().values()].flat();
    const fora = l ? l.fora.map((x) => ({ ...x, cat: ldCat(ldNome(x)) })) : LD.po ? ldPortFora(LD.po) : ldSem();
    return { casa, fora, todos: [...casa, ...fora] };
  }
  const ldConta = (l, f, po, cat) => {
    const a = [LD.f, LD.po, LD.cat];
    [LD.f, LD.po, LD.cat] = [f, po, cat];
    const n = l.filter((x) => (!cat || x.cat === cat) && ldNoFiltro(x)).length;
    [LD.f, LD.po, LD.cat] = a;
    return n;
  };
  const ldAtivosPort = (app) => { const l = [...LD.port[app]].map((id) => LD.M[app].get(id)).filter(Boolean); return [l.filter(ldAtivo).length, LD.port[app].size]; };
  // meta do portfólio: a do Zé vem do próprio Zé; a do iFood é 90%, dita pelo Tálisson (29/12), porque o iFood não informa uma
  const LD_META = 90;
  const ldMeta = (app) => { const m = app === "ze" && PG_ADM.vivo && (PG_ADM.vivo.metas || []).find((x) => x.id === "idealPortfolioRate"); return (m && m.meta) || LD_META; };
  // quanto do portfólio ideal está ativo agora; tocar mostra só os produtos dele
  // v2026.12.31t: a tela diz qual extensão está no computador da loja e, se for antiga, troca os arquivos dela com um toque
  const EXT_PRECISA = { ze: 1.1, ifood: 4.6 }; // 4.6: produtos dos pedidos no painel
  const ldExt = (app) => {
    const r = LD.r || {};
    if (app === "ze") return r.extZe && r.extZe.viva ? { v: r.extZe.versao || "1.0" } : null;
    return r.loja && !lojaTexto(r).ruim ? { v: r.loja.versao } : null;
  };
  const ldExtNova = (app) => { const e = ldExt(app); return !!e && parseFloat(e.v) >= EXT_PRECISA[app]; };
  const ldZeDemora = () => ((LD.r || {}).zeDireto || ldExtNova("ze") ? ", poucos segundos" : ldExt("ze") ? ", leva até 1 min" : ", leva uns 3 min");
  function ldHtmlExt() {
    if (!S.usuario || !LD.r) return "";
    // extensão do iFood instalada neste computador, mas sem ligação com o site: liga sozinha com alguém logado
    const solta = (S.semCodigo || {}).ifood ? '<div class="ld-ext" role="status"><b>A extensão do iFood deste computador não está ligada ao site</b><span>O iFood não muda enquanto isso. Atualize esta página (F5). Ela liga sozinha.</span></div>' : "";
    if (!S.usuario.admin) return solta;
    // o Zé o próprio site muda (v2026.12.31w): a extensão dele só importa se esse caminho falhar
    return (LD.r.zeDireto ? ["ifood"] : ["ze", "ifood"]).map((app) => {
      const e = ldExt(app), st = (LD.ext || {})[app] || {}, nome = LG_NOME[app];
      if (!e || ldExtNova(app)) return "";
      const aqui = (S.extAqui || {})[app] && window.showDirectoryPicker;
      const faz = st.ok
        ? `<span>Arquivos trocados. Agora abra <b>chrome://extensions</b> e clique na setinha de recarregar da extensão do ${nome}.</span><button type="button" data-ld-extcopia>Copiar o endereço</button>`
        : aqui
          ? `<span>Clique em Trocar agora e escolha a pasta da extensão. Para saber qual é: chrome://extensions, Detalhes, Origem.</span><button type="button" data-ld-ext="${app}"${st.indo ? " disabled" : ""}>${st.indo ? "Trocando" : "Trocar agora"}</button>`
          : "<span>Abra esta tela no Chrome do computador da loja para trocar com um toque.</span>";
      return `<div class="ld-ext" role="status"><b>Extensão do ${nome} antiga (${esc(e.v)}). ${app === "ifood" && parseFloat(e.v) >= 4.4 ? "A nova mostra os produtos dos pedidos no painel" : "Por isso demora"}</b>${st.erro ? `<span class="ruim">${esc(st.erro)}</span>` : ""}${faz}</div>`;
    }).join("");
  }
  async function ldTrocaExt(app) {
    const st = ((LD.ext = LD.ext || {})[app] = {}), nome = LG_NOME[app];
    try {
      let pasta = await window.showDirectoryPicker({ mode: "readwrite", id: "ext-" + app });
      // só mexe na pasta que é mesmo desta extensão (ela, ou uma pasta logo abaixo da escolhida)
      const serve = async (d) => { try { const m = JSON.parse(await (await (await d.getFileHandle("manifest.json")).getFile()).text()); return (app === "ze" ? "Sertão Beer - Ligar produtos no Zé" : "Sertão Beer - Ler produtos do iFood") === m.name; } catch (e) { return false; } };
      if (!(await serve(pasta))) {
        const dentro = [];
        for await (const d of pasta.values()) if (d.kind === "directory" && (await serve(d))) dentro.push(d);
        if (dentro.length !== 1) throw new Error(dentro.length ? `Tem mais de uma extensão do ${nome} aí dentro. Escolha a pasta que aparece em Origem.` : `Essa pasta não é a da extensão do ${nome}. Nada foi mudado.`);
        pasta = dentro[0];
      }
      st.indo = true;
      ldPintar();
      const pega = async (u) => { const r = await fetch("/extensoes/" + u, { cache: "no-store" }); if (!r.ok) throw new Error("Não consegui baixar a extensão nova. Tente de novo."); return r.text(); };
      const { arquivos } = JSON.parse(await pega("lista.json"))[app];
      const novos = await Promise.all(arquivos.map(async (a) => [a, await pega(app + "/" + a)])); // baixa tudo antes de gravar
      // o e-mail da conta do iFood fica só no computador da loja: passa do arquivo velho para o novo
      if (app === "ifood") {
        const velho = await (await (await pasta.getFileHandle("background.js")).getFile()).text(), conta = (velho.match(/^const CONTA = "[^"]*";/m) || [])[0];
        const bg = novos.find((x) => x[0] === "background.js");
        if (conta) bg[1] = bg[1].replace(/^const CONTA = "[^"]*";/m, () => conta);
      }
      novos.sort((a, b) => (a[0] === "manifest.json") - (b[0] === "manifest.json")); // o número da versão por último
      for (const [a, t] of novos) { const w = await (await pasta.getFileHandle(a, { create: true })).createWritable(); await w.write(t); await w.close(); }
      st.ok = true;
      window.postMessage({ sbExtRecarregar: app }, location.origin); // da próxima versão em diante ela recarrega sozinha
    } catch (e) {
      if (e.name !== "AbortError") st.erro = e.name === "NotAllowedError" ? "O Chrome não deixou gravar na pasta. Tente de novo e clique em Permitir." : e.message || String(e);
    }
    st.indo = false;
    ldPintar();
  }
  function ldHtmlConectar() {
    const c = LD.r && LD.r.conectar;
    if (!c || !c.fora) return "";
    const fila = c.esperando ? `<b class="ld-fila">${c.esperando} ${c.esperando === 1 ? "ativação guardada" : "ativações guardadas"}</b> — ${c.esperando === 1 ? "vai acontecer" : "vão acontecer"} sozinha${c.esperando === 1 ? "" : "s"} assim que reconectar.` : "";
    if (c.saiu) {
      return `<div class="ld-conectar" role="alert"><b>Reconecte o iFood</b><span>O iFood saiu da conta no computador da loja. ${fila}</span><ol class="ld-passos"><li>No computador da loja, abra o <b>iFood Parceiros</b> (a tela do iFood já abre sozinha).</li><li>Abra o <b>e-mail da loja</b> e copie o <b>código</b> que o iFood acabou de mandar.</li><li>Digite o código no iFood. Pronto.</li></ol><small>Não precisa clicar em "Acessar" nem digitar senha — a extensão faz isso. Só o código do e-mail.</small></div>`;
    }
    return `<div class="ld-conectar" role="alert"><b>Ligue o iFood</b><span>O computador da loja não está respondendo. ${fila}</span><ol class="ld-passos"><li>No computador da loja, deixe o <b>Chrome aberto</b>.</li><li>Abra o <b>site da loja</b> nesse Chrome, logado como administrador.</li></ol></div>`;
  }
  function ldHtmlBarras() {
    return ["ze", "ifood"].filter((app) => LD.port && LD.port[app]).map((app) => {
      const [a, t] = ldAtivosPort(app);
      const meta = ldMeta(app), bate = (100 * a) / t >= meta, falta = Math.ceil((meta * t) / 100) - a;
      const pc = a === t ? 100 : Math.min(bate ? 99 : Math.ceil(meta) - 1, Math.round((100 * a) / t)); // o arredondado nunca diz que bateu sem ter batido
      const tx = `Meta ${ldNum(meta)}%: ${bate ? "batendo" : `${falta === 1 ? "falta" : "faltam"} ${falta}`}`;
      return t ? `<button class="ld-pb2 ${app}" type="button" data-ld-po="${LD.po === app ? "" : app}" aria-pressed="${LD.po === app}" aria-label="Portfólio do ${LG_NOME[app]}: ${pc}%, ${a} de ${t} ativos. ${tx}"><span>Portfólio ${LG_NOME[app]}<b>${pc}%</b></span><i><i style="width:${(100 * a) / t}%"></i><u style="left:${meta}%"></u></i><small>${a} de ${t} ativos</small><small class="${bate ? "ok" : "nao"}">${tx}</small></button>` : "";
    }).join("");
  }
  const ldHtmlAbas = (b) => LD_ABAS.map(([c, tx]) => `<button type="button" data-ld-f="${c}" aria-pressed="${LD.f === c}">${tx} <b>${ldConta(b.todos, c, LD.po, LD.cat)}</b></button>`).join("");
  function ldHtmlFolha(b) {
    const op = (attr, on, tx, n) => `<button class="ld-op2" type="button" ${attr} aria-pressed="${on}">${tx}${n === "" ? "" : ` <span>${n}</span>`}</button>`;
    const ports = ["ze", "ifood"].filter((app) => LD.port && LD.port[app]);
    const cats = LD_CATS.map((c) => [c, ldConta(b.todos, LD.f, LD.po, c)]).filter(([c, n]) => n || c === LD.cat);
    const outros = LD_OUTROS.map(([c, tx]) => [c, tx, ldConta(b.todos, c, LD.po, LD.cat)]).filter(([c, , n]) => n || c === LD.f);
    const n = ldConta(b.todos, LD.f, LD.po, LD.cat);
    return `<div class="ld-fbox" role="dialog" aria-modal="true" aria-label="Filtrar produtos"><div class="ld-fh"><b>Filtrar</b><button type="button" data-ld-limpar>Limpar</button></div>${ports.length ? `<h5>Portfólio ideal</h5><div class="ld-ops tres">${op('data-ld-po=""', !LD.po, "Todos", "")}${ports.map((app) => op(`data-ld-po="${app}"`, LD.po === app, `<i class="ld-pi ${app}"></i>${LG_NOME[app]}`, ldAtivosPort(app).join("/"))).join("")}</div>` : ""}<h5>Categoria</h5><div class="ld-ops">${op('data-ld-cat=""', !LD.cat, "Todas", ldConta(b.todos, LD.f, LD.po, ""))}${cats.map(([c, q]) => op(`data-ld-cat="${c}"`, LD.cat === c, c, q)).join("")}</div>${outros.length ? `<h5>Outros</h5><div class="ld-ops">${outros.map(([c, tx, q]) => op(`data-ld-f="${LD.f === c ? "" : c}"`, LD.f === c, tx, q)).join("")}</div>` : ""}<button class="ld-ver" type="button" data-ld-folha>Ver ${n === 1 ? "1 produto" : `${n} produtos`}</button></div>`;
  }
  // o que está filtrado aparece em cima da lista e sai com um toque
  function ldHtmlFiltrado() {
    const l = [LD.po && [`data-ld-po=""`, `Portfólio do ${LG_NOME[LD.po]}`], LD.cat && [`data-ld-cat=""`, LD.cat], LD_OUTROS.some(([c]) => c === LD.f) && [`data-ld-f=""`, LD_OUTROS.find(([c]) => c === LD.f)[1]]].filter(Boolean);
    return l.length ? `<div class="ld-tira">${l.map(([a, tx]) => `<button type="button" ${a} aria-label="Tirar o filtro ${tx}">${tx}<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`).join("")}</div>` : "";
  }
  function ldHtmlLista(b, busca) {
    const passa = (l) => l.filter((x) => (!LD.cat || x.cat === LD.cat) && ldNoFiltro(x));
    const casa = passa(b.casa), fora = passa(b.fora), total = casa.length + fora.length;
    if (!total) return `<p class="foot">${busca && !b.todos.length ? "Nenhum produto com esse nome. Tente só uma palavra, por exemplo a marca." : "Nenhum produto com esse filtro."}</p>${b.todos.length ? '<button class="btn" type="button" data-ld-limpar>Limpar filtros</button>' : ""}`;
    const falta = LD.po && !LD.f && !LD.cat && !busca ? [...LD.port[LD.po]].filter((id) => !LD.M[LD.po].has(id)).length : 0;
    const g = new Map(LD_BLOCOS.map(([c]) => [c, []]));
    for (const x of [...casa, ...fora]) g.get(ldBloco(x)).push(x);
    const puro = !busca && !LD.f && !LD.po && !LD.cat;
    let resta = LD.max, some = 0;
    const mexe = (l) => l.some((x) => (LD.conf && LD.conf.k === x.k) || (LD.busca && LD.busca.k === x.k));
    // computador: a pessoa escolhe a situação à esquerda e os produtos aparecem à direita. Com pesquisa ou filtro, aparecem todos até escolher uma
    const pc = LD_PC.matches, tem = LD_BLOCOS.filter(([c]) => g.get(c).length);
    const sel = !pc ? "" : g.get(LD.lado) && g.get(LD.lado).length ? LD.lado : puro ? tem[0][0] : "";
    const lado = !pc ? "" : `<nav class="ld-lado" aria-label="Situação dos produtos">${tem.map(([c, tit]) => `<button class="${c}" type="button" data-ld-lado="${c}" aria-pressed="${sel === c}"><span>${tit}</span><b>${g.get(c).length}</b></button>`).join("")}</nav>`;
    const blocos = LD_BLOCOS.map(([c, tit, sub]) => {
      const l = g.get(c), ch = (puro ? "+" : "-") + c;
      // sem filtro os blocos vêm fechados (pedido do Tálisson, 29/12); com pesquisa ou filtro, abertos. O que a pessoa está mexendo nunca some
      const fecha = (pc ? !!sel && sel !== c : LD.troca.has(ch) !== puro) && !mexe(l);
      if (!l.length || (pc && fecha)) return "";
      const v = fecha ? [] : l.slice(0, resta);
      resta -= v.length;
      if (!fecha) some += l.length - v.length;
      if (pc) return `<section class="ld-bl ${c}"><h4><span>${tit}</span><b>${l.length}</b><small>${sub}</small></h4>${v.length ? `<ul class="lg-ul">${v.map(ldHtmlLinha).join("")}</ul>` : ""}</section>`;
      return `<section class="ld-bl ${c}"><h4><button type="button" data-ld-bl="${ch}" aria-expanded="${!fecha}"><span>${tit}</span><b>${l.length}</b><small>${sub}</small>${SETA}</button></h4>${v.length ? `<ul class="lg-ul">${v.map(ldHtmlLinha).join("")}</ul>` : ""}</section>`;
    }).join("");
    return `${lado}${pc ? '<div class="ld-dir">' : ""}<div class="ld-cab" aria-hidden="true"><span>${LD.port && (LD.port.ze || LD.port.ifood) ? 'Portfólio: <i class="ld-pi ze"></i>Zé <i class="ld-pi ifood"></i>iFood' : ""}</span><span>Gelar</span><span>Zé</span><span>iFood</span><span>Loja</span></div>${blocos}${falta ? `<p class="foot">${falta === 1 ? "Mais 1 produto do portfólio não aparece" : `Mais ${falta} produtos do portfólio não aparecem`} na última leitura do ${LG_NOME[LD.po]}.</p>` : ""}${some ? `<button class="btn ld-mais" type="button" data-ld-mais>Mostrar mais ${Math.min(150, some)} de ${some}</button>` : ""}${pc ? "</div>" : ""}`;
  }
  // pesquisa: primeiro o que tem na loja; embaixo, o que só existe nos apps
  function ldProcura(q = LD.q) {
    // marca escolhida pela logomarca: só os produtos dela ("Sol" não traz solúvel)
    if (LD.mcQ && q === LD.mcQ && LD.S && LD.M) {
      ldMarcasLe();
      const nossos = new Set(LD.S.flatMap((x) => [...x.ze, ...x.ifood].map((p) => p.app + p.id)));
      return { casa: [...ldOrdem().values()].flat().filter((x) => LD.mcK.get(x.k) === q), fora: (ldAchar(q) || []).filter((x) => window.MARCAS.de(x.nome) === q && ![...x.ze, ...x.ifood].some((p) => nossos.has(p.app + p.id))) };
    }
    const l = ldAchar(q);
    if (!l) return null;
    const pal = ldNorm(q).split(/\s+/).filter(Boolean), cod = /^\d{7,}$/.test(q.trim()) ? semZero(q) : "";
    const ids = new Set(l.flatMap((x) => [...x.ze, ...x.ifood].map((p) => p.app + p.id)));
    // vale o nome do Linx e também o nome do produto no app
    const casa = [...ldOrdem().values()].flat().filter((x) => (cod && semZero(x.cod) === cod) || (!cod && pal.every((w) => ldNorm(x.nome).includes(w))) || [...x.ze, ...x.ifood].some((p) => ids.has(p.app + p.id) && (cod ? semZero(p.ean) === cod : pal.every((w) => p.n.includes(w)))));
    const daLoja = new Set((LD.S || []).flatMap((x) => [...x.ze, ...x.ifood].map((p) => p.app + p.id)));
    return { casa, fora: l.filter((x) => ![...x.ze, ...x.ifood].some((p) => daLoja.has(p.app + p.id))) };
  }
  function ldHtmlRodape() {
    const D = LD.D;
    if (!D) return "";
    const e = D.estoque, velho = !e || Date.now() - ldMs(e.quando) > 2 * 86400000;
    const q = (app) => (ldLei(app) ? `${LG_NOME[app]} lido ${atHora(ldLei(app))}` : `<b class="d-bad">${LG_NOME[app]} ainda não lido</b>`);
    return `${velho ? `<div class="field"><p class="foot d-bad"><b>${e ? "A leitura do estoque parou." : "O estoque do Linx ainda não chegou."}</b> Enquanto isso, envie o arquivo do Linx: Relatórios → Estoque → Posição → Sintético → Download.</p><div><label class="btn" for="dce-arq" style="display:inline-flex;cursor:pointer">Escolher o Excel do estoque</label><input id="dce-arq" type="file" accept=".xlsx,.xls,.csv" hidden></div></div>` : ""}<p class="foot">Estoque do Linx de ${e ? dceDM(e.quando) : "nunca"}. ${q("ze")}. ${q("ifood")}. O iFood é lido sozinho de 30 em 30 minutos, só os produtos em venda. O estoque, de hora em hora, das 9h às 22h.</p>`;
  }
  // pedidos do mesmo toque ficam juntos, para dizer numa frase só o que deu certo e o que não deu
  function ldGrupos() {
    const g = new Map();
    for (const p of (LD.r && LD.r.pedidos) || []) {
      if (p.status === "resolvido") continue;
      const k = [p.criadoEm, p.nome, p.acao, p.por].join("|");
      if (!g.has(k)) g.set(k, { k, nome: p.nome, acao: p.acao, por: p.por, em: p.criadoEm, l: [] });
      g.get(k).l.push(p);
    }
    const l = [...g.values()];
    for (const x of l) x.l.sort((a, b) => (a.app === "ze" ? -1 : 1) - (b.app === "ze" ? -1 : 1));
    return l;
  }
  const ldMai = (s) => (/^iFood/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1));
  const ldMotivo = (p) => (ldNaoAchou(p) ? `não encontrei no ${LG_NOME[p.app]}` : p.status === "erro" ? String(p.res || "não consegui").replace(/^erro: /, "") : `mudei às ${hhmm(p.atualizadoEm)}, mas a leitura seguinte ainda mostra ${p.acao === "ligar" ? "desativado" : "ativo"}`);
  function ldFrase(g) {
    const ok = g.l.filter((p) => p.status === "feito" && !ldRuim(p)).map((p) => LG_NOME[p.app]);
    const nao = g.l.filter(ldRuim);
    const vai = g.l.filter(ldAndando);
    const v = g.acao === "ligar" ? ["Ativei", "ativar", "Ativando"] : ["Desativei", "desativar", "Desativando"];
    const f = [];
    if (ok.length) f.push(`${v[0]} no ${ok.join(" e no ")}`);
    if (nao.length) f.push(`${ok.length ? "mas não" : "Não"} consegui ${v[1]} no ${nao.map((p) => LG_NOME[p.app]).join(" nem no ")}`);
    const espera = vai.map((p) => `${v[2]} no ${LG_NOME[p.app]}${p.status === "ligando" ? "" : p.app === "ze" ? ldZeDemora() : ", guardado para quando o iFood conectar"}`);
    const motivos = nao.map((p) => (nao.length > 1 ? `${LG_NOME[p.app]}: ` : "") + ldMotivo(p));
    return { ok: f.join(", "), espera, motivos, ruim: nao.length > 0, fim: !vai.length };
  }
  function ldHtmlPedido(g) {
    const ruins = g.l.filter(ldRuim);
    const semPar = ruins.find(ldNaoAchou);
    const denovo = ruins.filter((p) => p.alvos.length);
    const cancela = g.l.filter(ldPara);
    const ids = (l) => l.map((p) => p.id).join(",");
    const b = (attr, tx) => `<button class="ld-pb" type="button" ${attr}>${tx}</button>`;
    // uma linha por produto (v2026.12.29zf): nome, situação em cada app e o que dá para fazer
    const quem = g.acao === "ligar" ? ["ativando", "ativar", "ativo"] : ["desativando", "desativar", "desativado"];
    const st = g.l.map((p) => (ldRuim(p) ? `<span class="ld-pt ruim">${ldNaoAchou(p) ? `Não encontrei no ${LG_NOME[p.app]}` : `Não consegui ${quem[1]} no ${LG_NOME[p.app]}: ${esc(ldMotivo(p))}`}</span>` : `<span class="ld-pt ${ldAndando(p) ? "indo" : "ok"}">${LG_NOME[p.app]}: ${ldAndando(p) ? quem[0] + (p.status === "ligando" ? " agora" : "") : quem[2]}</span>`)).join("");
    const bts = [
      cancela.length ? b(`data-ld-cancelar="${ids(cancela)}"`, "Parar") : "",
      semPar && !(LD.busca && LD.busca.id === semPar.id) ? b(`data-ld-procurar="${semPar.id}" data-ld-app="${semPar.app}"`, "Colar o nome") : "",
      denovo.length ? b(`data-ld-denovo="${ids(denovo)}"`, "Tentar de novo") : "",
      ruins.length ? b(`data-ld-resolvido="${ids(ruins)}"`, "Já resolvi") : "",
    ].join("");
    return `<li class="ld-p"><div class="ld-pl"><b>${esc(ldBonito(g.nome))}</b><span class="ld-ps">${st}</span><small>${esc(g.por || "")}, ${atHora(ldMs(g.em)).replace(/^às /, "")}</small>${bts ? `<span class="ld-pbs">${bts}</span>` : ""}</div>${LD.busca && !LD.busca.k && semPar && LD.busca.id === semPar.id ? ldHtmlProcurar() : ""}</li>`;
  }
  // desativado aqui, mas a leitura de depois mostra ativo: alguém ativou direto no app (v2026.12.31zb)
  function ldRelig() {
    const m = new Map();
    for (const x of (LD.r && LD.r.religados) || []) m.set(x.nome, [...(m.get(x.nome) || []), x]);
    return [...m.values()];
  }
  function ldHtmlRelig(l) {
    const x = l[0], onde = l.map((y) => LG_NOME[y.app]).join(" e no "), ks = esc(l.map((y) => y.app + y.id).join(","));
    return `<li class="ld-p"><div class="ld-pl"><b>${esc(ldBonito(x.nome))}</b><span class="ld-ps"><span class="ld-pt ruim">Voltou a ficar ativo no ${onde}, sem ninguém ativar pelo site. Visto ${atHora(Math.max(...l.map((y) => y.leitura)))}</span></span><small>${esc(x.por || "")} desativou ${atHora(x.em)}</small><span class="ld-pbs"><button class="ld-pb" type="button" data-ld-redes="${ks}">Desativar de novo</button><button class="ld-pb" type="button" data-ld-certo="${ks}">Está certo</button></span></div></li>`;
  }
  // não achei o par: a pessoa mostra qual é, e da próxima vez o site já sabe
  function ldHtmlProcurar() {
    const { app, q, id, cod, k } = LD.busca, onde = LG_NOME[app];
    if (app === "loja") return `<div class="lg-conf ld-ens"><label class="ld-rot" for="ld-q2">Qual é este produto no Linx?</label><input id="ld-q2" class="ld-q" type="search" value="${esc(q)}" placeholder="Nome ou código no Linx" autocomplete="off"><div id="ld-r2">${ldHtmlR2()}</div><div class="lg-bts"><button class="btn" type="button" data-ld-nao>Fechar</button></div></div>`;
    const x = k && (LD.S || []).find((y) => y.k === k);
    return `<div class="lg-conf ld-ens"><label class="ld-rot" for="ld-q2">${id ? `<b>Não encontrei no ${onde}.</b> ` : ""}Procure no ${onde}, copie o nome e cole aqui:</label><input id="ld-q2" class="ld-q" type="search" value="${esc(q)}" placeholder="Nome que está no ${onde}" autocomplete="off"><div id="ld-r2">${ldHtmlR2()}</div><div class="lg-bts">${cod && !(x ? x.nao[app] : (((LD.D.nomes || {})[semZero(cod)] || {})[app] || {}).nao) ? `<button class="btn" type="button" data-ld-naotem>Não tem no ${onde}</button>` : ""}${(x ? x.nao[app] || x.ens.includes(app) : ((LD.D.nomes || {})[semZero(cod)] || {})[app]) ? '<button class="btn" type="button" data-ld-desens>Esquecer o que ensinei</button>' : ""}<button class="btn" type="button" data-ld-nao>Fechar</button></div></div>`;
  }
  const ldIguais = (q, app) => { const n = ldNorm(q).trim(); return LD.M && n ? [...LD.M[app].values()].filter((p) => p.n.trim() === n) : []; };
  // achados na última leitura do app; se o nome colado não está lá, dá para mandar procurar direto no app
  // os nomes do app mais parecidos com o do Linx, para a pessoa só confirmar (v2026.12.30m). Tamanho diferente nunca entra,
  // nem produto que já é de outro item do estoque. É só sugestão: quem decide é a pessoa.
  function ldParecidos(x, app) {
    // "sem açúcar" e "zero" são a mesma coisa, e "com"/"sem" sozinhos não dizem nada
    const ch = (n) => { const k = chaveNome(/\bsem a[cç][uú]car/i.test(n) ? n.replace(/\bsem a[cç][uú]car(es)?/i, "zero") : n); for (const w of ["zero", "sem", "com", "acucar", "acucares"]) k.pal.delete(w); return k; };
    const a = ch(dceNomeLinx(x.nome));
    if (!a.pal.size || !LD.M) return [];
    const usado = new Set((LD.S || []).flatMap((y) => (y === x ? [] : y[app].map((p) => p.id))));
    const out = [];
    for (const p of LD.M[app].values()) {
      const b = p._k2 || (p._k2 = ch(p.nome));
      if (usado.has(p.id) || (a.vol && b.vol && a.vol !== b.vol) || a.tipo !== b.tipo) continue;
      let com = 0;
      for (const w of a.pal) if (b.pal.has(w)) com++;
      if (!com || com / a.pal.size < 0.5) continue;
      out.push([com / a.pal.size + com / (a.pal.size + b.pal.size - com) + (a.vol && a.vol === b.vol ? 0.3 : 0), p]);
    }
    return out.sort((m, n) => n[0] - m[0] || ldAtivo(n[1]) - ldAtivo(m[1])).slice(0, 4).map((m) => m[1]);
  }
  // produtos do Linx para a pessoa dizer qual é: sem nada escrito, os mais parecidos pelo nome
  function ldHtmlLinx() {
    const q = LD.busca.q.trim(), pal = ldNorm(q).split(/\s+/).filter(Boolean), cod = /^\d{7,}$/.test(q) ? semZero(q) : "";
    let l = [...LD.linx.values()].filter((y) => !ldNunca(y.nome));
    if (q) l = l.filter((y) => (cod ? semZero(y.cod) === cod : pal.every((w) => ldNorm(y.nome + " " + dceNomeLinx(y.nome)).includes(w)))).sort((a, b) => !!b.preco - !!a.preco || b.qtd - a.qtd);
    else {
      const a = chaveNome(LD.busca.nome), nota = (y) => { const b = chaveNome(dceNomeLinx(y.nome)); if (a.vol && b.vol && a.vol !== b.vol) return 0; let n = 0; for (const w of b.pal) if (a.pal.has(w)) n++; return n ? n / (a.pal.size + b.pal.size - n) + (a.vol && a.vol === b.vol ? 0.2 : 0) : 0; };
      l = l.map((y) => [nota(y), y]).filter((m) => m[0] >= 0.35).sort((m, n) => n[0] - m[0] || !!n[1].preco - !!m[1].preco).slice(0, 4).map((m) => m[1]);
      if (!l.length) return '<p class="foot">Não achei nenhum parecido. Escreva uma parte do nome. Se não existe no Linx, precisa cadastrar lá primeiro.</p>';
    }
    return `${q ? "" : '<p class="ld-parec">Parecidos no Linx. É um destes?</p>'}${l.length ? `<ul class="lg-ul">${l.slice(0, 12).map((y) => `<li><div class="lg-l"><span class="lg-n">${esc(ldBonito(y.nome))}<small>${y.preco ? brl(y.preco) : "sem preço"}, ${y.qtd > 0 ? `${ldNum(y.qtd)} un.` : "sem estoque"}</small></span><button class="lg-b" type="button" data-ld-este="${esc(y.cod)}" aria-label="É este: ${esc(y.nome)}">É este</button></div></li>`).join("")}</ul>` : '<p class="foot">Nada com esse nome no Linx. Tente só uma palavra.</p>'}`;
  }
  function ldHtmlR2() {
    if (LD.busca.app === "loja") return ldHtmlLinx();
    const xp = !LD.busca.q.trim() && LD.busca.k && ((LD.S || []).find((y) => y.k === LD.busca.k) || (LD.busca.cod && { nome: LD.busca.nome })), par = xp ? ldParecidos(xp, LD.busca.app) : [];
    if (par.length) return `<p class="ld-parec">Parecidos no ${LG_NOME[LD.busca.app]}. É um destes?</p>${ldHtmlAchados(par)}`;
    const { app, q } = LD.busca, l = LD.M && ldAchar(q, app), v = LD.busca.acao === "desligar" ? "desativar" : "ativar";
    if (!l) return '<p class="foot">Pode colar o nome todo ou escrever uma parte dele.</p>';
    const direto = q.trim().length >= 6 && !ldIguais(q, app).length;
    const bt = direto ? `<div class="lg-bts"><button class="btn${l.length ? "" : " primary"}" type="button" data-ld-direto>Procurar este nome no ${LG_NOME[app]} e ${v}</button></div>` : "";
    return l.length ? ldHtmlAchados(l) + bt : `<p class="foot">Esse nome não está na última leitura do ${LG_NOME[app]}.</p>${bt || '<p class="foot">Escreva mais do nome.</p>'}`;
  }
  const ldHtmlAchados = (l) => (!l ? '<p class="foot">Escreva o nome ou uma parte dele.</p>' : !l.length ? '<p class="foot">Nada com esse nome. Tente só uma palavra.</p>' : `<ul class="lg-ul">${l.slice(0, 12).map((p) => `<li><div class="lg-l"><span class="lg-n">${esc(p.nome)}<small>${ldAtivo(p) ? "ativo" : "desativado"}</small></span><button class="lg-b" type="button" data-ld-este="${esc(p.id)}" aria-label="É este: ${esc(p.nome)}">É este</button></div></li>`).join("")}</ul>${l.length > 12 ? `<p class="foot">Mais ${l.length - 12}. Escreva mais do nome.</p>` : ""}`);
  // v2026.12.29zr: "Atualizar agora" lê o Linx, o Zé e o iFood na hora, sem esperar a leitura de hora em hora
  const ldLendo = () => { const t = LD.r && LD.r.atual; return !!t && [t.linx, t.ze, t.ifood].includes("lendo"); };
  // botão e horas da última leitura: na tela cheia (#ld-atual) e no quadro Produtos da tela inicial (v2027.01.01x)
  function ldAtual() {
    const t = LD.r && LD.r.atual, D = PG_EST.D, anda = ldLendo();
    const lado = (nome, st, ms) => (st === "lendo" ? `<span class="indo">${nome} lendo</span>` : st && st !== "ok" ? `<span class="ruim">${nome}: ${esc(st)}</span>` : `<span>${nome} ${ms ? atHora(ms) : "ainda não lido"}</span>`);
    const e = D && D.estoque, espera = t && !anda && Date.now() - ldMs(t.em) < 10 * 60000;
    return {
      bt: (classe, nome) => `<button class="${classe}" type="button" data-ld-atualizar aria-label="Atualizar Loja, Zé e iFood"${anda || espera || LD.pedindo ? " disabled" : ""}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg><span>${anda || LD.pedindo ? "Atualizando" : nome}</span></button>`,
      tx: !D ? "" : `${anda ? "" : "<span>Lido:</span>"}${lado("Loja", t && t.linx, e && ldMs(e.quando))}${lado("Zé", t && t.ze, ldLei("ze"))}${lado("iFood", t && t.ifood, ldLei("ifood"))}${anda ? "<small>Leva uns 3 a 5 minutos. Pode continuar usando.</small>" : espera ? `<small>Dá para atualizar de novo ${atHora(ldMs(t.em) + 10 * 60000)}</small>` : ""}`,
    };
  }
  function ldPintarAtual() {
    if ($("#pb-at")) pbPintar();
    const el = $("#ld-atual");
    if (!el) return;
    const v = ldAtual(), h = `${v.bt("ld-at", "Atualizar agora")}<span class="ld-ats">${v.tx}</span>`;
    if (el._h !== h) el.innerHTML = el._h = h;
  }
  async function ldAtualizar() {
    if (LD.pedindo) return;
    LD.pedindo = true;
    LD.erro = LD.erroK = "";
    ldPintarAtual();
    try {
      ldReceber(await api("POST", "/api/mudar-produtos/atualizar", {}));
      window.postMessage({ sbIfoodAgora: 1 }, location.origin); // site aberto no computador da loja: a extensão já começa
    } catch (e) {
      LD.erro = "Não consegui atualizar: " + (e.message || e);
    }
    LD.pedindo = false;
    ldPintar();
    clearTimeout(LD.t);
    LD.t = setTimeout(ldBuscar, 6000);
    clearTimeout(LD.tAt);
    LD.tAt = setTimeout(ldPintarAtual, 10 * 60000 + 3000); // passou o tempo: o botão volta
  }
  document.addEventListener("click", (ev) => { const b = ev.target.closest && ev.target.closest("#pb-at [data-ld-atualizar]"); if (b) { ev.stopPropagation(); ldAtualizar(); } }, true);
  function ldPintar() {
    ldPintarAtual();
    if ($("#pb-r")) pbPintar(); // mantém a busca do painel em dia depois de cada ação
    const a = $("#ld-ped"), el = $("#ld-res");
    ntVer();
    if (!a || !el) return;
    // quem está escrevendo na busca do par não perde o que digitou
    const f = document.activeElement;
    const dig = f && (f.id === "ld-q2" || f.id === "ld-obs") ? [f.selectionStart, f.selectionEnd] : null;
    // em cima só o que está andando e o que deu errado; o que deu certo sai daqui e fica no fim da tela
    const novo3 = (g) => g.l.some((p) => ldAndando(p) || ldRuim(p));
    const todosG = ldGrupos(), Gv = todosG.filter((g) => !novo3(g));
    let G = todosG.filter(novo3);
    const lote = G.filter((g) => g.l.every(ldAndando));
    let fila = "";
    if (lote.length > 3) {
      G = G.filter((g) => !lote.includes(g));
      fila = `<p class="lg-fila"><span><b>${lote.length} produtos na fila</b>. Muda um de cada vez. Pode sair desta tela.</span>${S.usuario.admin && lote.some((g) => g.acao === "ligar" && g.l.some((p) => p.status === "pedido")) ? '<button class="lg-b2" type="button" data-lg-parar>Parar</button>' : ""}</p>`;
    }
    const nRuim = G.filter((g) => g.l.some(ldRuim)).length, nA = G.length - nRuim, relig = ldRelig(), nR = nRuim + relig.length;
    const loja = todosG.some((g) => g.l.some((p) => ldAndando(p) && p.app === "ifood")) ? lojaTexto(LD.r) : null;
    // fica tudo em uma linha só, que abre ao tocar (v2026.12.30e)
    const nFila = lote.length > 3 ? lote.length : 0, mud = nA + nFila;
    const abre = LD.av || !!(LD.busca && !LD.busca.k);
    const ped = !G.length && !fila && !relig.length ? "" : `<button class="ld-av${nR ? " ruim" : ""}" type="button" data-ld-av aria-expanded="${abre}">${nR ? `<b>${nR}</b><span>Precisa de você</span>` : ""}${mud ? `<small>${mud} ${nFila ? "na fila" : "mudando agora"}</small>` : ""}${SETA}</button>${abre ? `<div class="ld-avs">${fila}${loja && loja.ruim ? `<p class="lg-ruim">${esc(loja.tx)}.</p>` : ""}${G.length || relig.length ? `<ul class="ld-ul">${relig.slice(0, 30).map(ldHtmlRelig).join("")}${G.sort((x, y) => y.l.some(ldRuim) - x.l.some(ldRuim)).slice(0, 30).map(ldHtmlPedido).join("")}</ul>` : ""}</div>` : ""}`;
    const velhos = Gv.length ? `<div class="lg"><h4>Mudados nas últimas 24 horas</h4><ul class="lg-ul">${Gv.slice(0, 15).map((g) => `<li><div class="lg-l"><span class="lg-n">${esc(g.nome)}<small>${esc(ldFrase(g).ok)}. ${esc(g.por || "")}, ${hhmm(g.em)}</small></span></div></li>`).join("")}</ul></div>` : "";
    if (a._h !== ped) {
      a.innerHTML = a._h = ped;
      if (dig && $("#" + f.id)) { $("#" + f.id).focus({ preventScroll: true }); $("#" + f.id).setSelectionRange(...dig); }
    }
    const l = LD.M && ldProcura(), b = LD.M && (l || LD.S.length) ? ldBase(l) : null;
    const poe = (id, t) => { const e = $(id); if (e._h !== t) { const k = e.contains(document.activeElement) ? [...e.querySelectorAll("button")].indexOf(document.activeElement) : -1; e.innerHTML = e._h = t; if (k >= 0) (e.querySelectorAll("button")[k] || e).focus({ preventScroll: true }); } };
    poe("#ld-conect", ldHtmlConectar() + ldHtmlExt() + ldHtmlVar());
    poe("#ld-bars", b ? ldHtmlBarras() : "");
    poe("#ld-mc", ldMarcas(LD.q));
    poe("#ld-abas", b ? ldHtmlAbas(b) : "");
    poe("#ld-folha", b && LD.folha ? ldHtmlFolha(b) : "");
    $("#ld-folha").hidden = !(b && LD.folha);
    const nF = !!LD.po + !!LD.cat + LD_OUTROS.some(([c]) => c === LD.f);
    $("#ld-ft").classList.toggle("on", !!nF);
    $("#ld-ft b").textContent = nF || "";
    $("#ld-ft").setAttribute("aria-label", nF ? `Filtrar, ${nF} ${nF === 1 ? "filtro ligado" : "filtros ligados"}` : "Filtrar");
    const h = LD.falhou && !LD.M ? `<p class="lg-ruim" role="alert">Não consegui carregar os produtos: ${esc(LD.falhou)}</p>` : !LD.M ? '<p class="foot">Carregando o estoque da loja</p>' : !b ? '<p class="foot">O estoque da loja aparece aqui quando o Linx for lido. Enquanto isso, pesquise o produto.</p>' : ldHtmlFiltrado() + (!l && (LD.f === "off" || LD.f === "um") ? ldHtmlTodos() : "") + ldHtmlLista(b, !!l);
    const pe = ldHtmlRodape();
    const el0 = (k, t) => t.includes(`data-ld-k="${esc(k)}"`); // o aviso já está na linha do produto
    const novo = (LD.erro && !(LD.erroK && el0(LD.erroK, h)) ? `<p class="lg-ruim" role="alert">${esc(LD.erro)}</p>` : "") + h + (l ? "" : velhos) + pe;
    if (el._h !== novo) {
      el.innerHTML = el._h = novo;
      if (dig && $("#" + f.id)) { $("#" + f.id).focus({ preventScroll: true }); $("#" + f.id).setSelectionRange(...dig); }
    }
  }
  /* v2027.01.01r (pedido do Tálisson): aviso de lado na tela com a chavinha, o nome do produto e onde mudou, "Ativado nos 3", "Desativado no iFood".
     Um aviso por produto: os lados que terminam depois entram no mesmo aviso. Deu certo, some sozinho; não deu, fica até fechar. */
  const NT_MS = 6000, NT_LADO = { ze: "no Zé", ifood: "no iFood", loja: "na Loja" };
  const ntNome = (n) => ldBonito(String(n || "Produto")).replace(/^(cerv|refrig|ref)\.? +/i, "");
  // junta no aviso que ainda está andando para o mesmo produto e a mesma ação, ou começa outro
  function ntLado(k, nome, acao, app, lado) {
    LD.nts = LD.nts || [];
    let n = LD.nts.find((y) => y.k === k && y.acao === acao && (Object.values(y.lados).some((l) => l.st === "indo") || y.tudo === "abrindo"));
    if (!n) {
      LD.nts = LD.nts.filter((y) => y.k !== k); // o aviso antigo deste produto já não vale
      LD.nts.push((n = { id: (LD.ntN = (LD.ntN || 0) + 1), k, nome: ntNome(nome), acao, lados: {}, tx: "", ate: 0 }));
    }
    if (app) n.lados[app] = lado;
    return n;
  }
  // "Ativar nos 3": o lado que já estava certo também conta, e o que não existe no app é dito
  function ntTudo(x, acao) {
    const liga = acao === "ligar", n = ntLado(x.k, ldNome(x), acao);
    n.tudo = "abrindo";
    for (const app of ["ze", "ifood"]) if (!x[app].length) n.falta = [...(n.falta || []), app]; else if (!x[app].some((p) => ldAtivo(p) !== liga)) n.lados[app] = { st: "ok", ja: 1 };
    if (ldNaLoja(x) === liga) n.lados.loja = { st: "ok", ja: 1 };
    return n;
  }
  // os pedidos que este toque manda ao Zé e ao iFood
  function ntPedido(c, k) {
    if (!c.acao) return [];
    const quais = { ze: c.ze || [], ifood: c.ifood || [] }, l = [];
    for (const app of ["ze", "ifood"]) if (quais[app].length || (c.sem || []).includes(app) || (c.porNome && c.porNome.app === app)) {
      const lado = { st: "indo", ids: new Set(quais[app].map(String)), cod: c.cod || "", nome: c.nome };
      ntLado(k || (c.cod ? "s" + c.cod : "n" + c.nome), c.nome, c.acao, app, lado);
      l.push(lado);
    }
    return l;
  }
  function ntTexto(n) {
    const liga = n.acao === "ligar", de = (st) => ["ze", "ifood", "loja"].filter((a) => n.lados[a] && n.lados[a].st === st), junta = (l) => l.map((a) => NT_LADO[a]).join(", ").replace(/, ([^,]*)$/, " e $1");
    const ok = de("ok"), nao = de("erro"), vai = de("indo"), guardado = vai.includes("ifood") && n.lados.ifood.guarda, obs = [];
    // ainda não terminou nada do que foi pedido: espera para falar
    if (vai.length && !nao.length && !guardado && ok.every((a) => n.lados[a].ja)) return { tx: "", ruim: false, fim: false };
    const tit = nao.length ? `Não ${liga ? "ativou" : "desativou"} ${junta(nao)}` : vai.length && !ok.some((a) => !n.lados[a].ja) ? (liga ? "Ativando" : "Desativando") : `${liga ? "Ativado" : "Desativado"} ${ok.length === 3 ? "nos 3" : junta(ok)}`;
    for (const a of nao) if (n.lados[a].por) obs.push(ldMai(n.lados[a].por));
    if (n.tudo && n.falta) obs.push(`Não achei ${junta(n.falta)}`);
    if (guardado) obs.push(`iFood ${liga ? "ativa" : "desativa"} quando conectar`);
    const resto = vai.filter((a) => !(a === "ifood" && guardado));
    if (resto.length) obs.push(`Falta ${junta(resto)}`);
    return { tit, obs: obs.join(". "), tx: [tit, ...obs].join(". "), ruim: nao.length > 0, fim: !vai.length };
  }
  const ntAnda = () => (LD.nts || []).some((n) => Object.values(n.lados).some((l) => l.st === "indo"));
  function ntVer() {
    LD.nts = LD.nts || [];
    LD.ntVi = LD.ntVi || new Set();
    const ps = (LD.r && LD.r.pedidos) || [];
    const poe = (l, p) => { l.pid = p.id; LD.ntVi.add(p.id); l.guarda = p.app === "ifood" && p.status === "pedido" && ldSemIfood(); l.st = ldAndando(p) ? "indo" : ldRuim(p) ? "erro" : "ok"; l.por = l.st !== "erro" ? "" : ldNaoAchou(p) ? "não achei o produto" : ldMotivo(p); };
    for (const n of LD.nts) for (const [app, l] of Object.entries(n.lados)) {
      if (l.st !== "indo" || !l.foi) continue; // só depois que o site respondeu ao toque
      const p = l.pid ? ps.find((y) => y.id === l.pid) : ps.filter((y) => y.app === app && y.acao === n.acao && y.status !== "resolvido" && ((y.alvos || []).some((a) => l.ids.has(String(a.id)) || (l.cod && a.cod === l.cod)) || y.nome === l.nome)).sort((a, b) => b.id - a.id)[0];
      if (p) { l.sumiu = 0; poe(l, p); }
      else if (Date.now() - (l.sumiu = l.sumiu || Date.now()) > 12000) delete n.lados[app]; // apertaram Parar (espera um pouco: pode ser só uma resposta atrasada)
    }
    LD.nts = LD.nts.filter((n) => Object.keys(n.lados).length);
    // pedido meu que já estava andando antes de abrir esta página
    if (!LD.ocupado) for (const g of ldGrupos().filter((y) => LD.meus.has(y.k) && ldFrase(y).fim)) {
      LD.meus.delete(g.k);
      if (g.l.some((p) => LD.ntVi.has(p.id))) continue;
      for (const p of g.l) { const l = {}; ntLado("g" + g.k, g.nome, g.acao, p.app, l).tudo = "abrindo"; poe(l, p); }
    }
    for (const n of LD.nts) {
      if (n.tudo === "abrindo") n.tudo = n.falta ? "sim" : "";
      const t = ntTexto(n);
      if (t.tx === n.tx) continue;
      Object.assign(n, t, { ate: t.ruim ? Infinity : Date.now() + NT_MS });
    }
    ntPintar();
  }
  function ntPintar() {
    const ja = Date.now();
    LD.nts = (LD.nts || []).filter((n) => !n.fim || !n.tx || n.ate > ja);
    const l = LD.nts.filter((n) => n.tx && n.ate > ja).slice(LD_CEL.matches ? -1 : -3); // no celular, um por vez para não cobrir a busca
    let el = $("#ld-nts");
    if (!l.length) { if (el) el.replaceChildren(); return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "ld-nts";
      el.className = "ld-nts";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    for (const c of [...el.children]) if (!l.some((n) => String(n.id) === c.dataset.nt)) c.remove();
    for (const n of l) {
      let c = el.querySelector(`[data-nt="${n.id}"]`);
      if (!c) { c = document.createElement("div"); c.dataset.nt = n.id; el.appendChild(c); }
      if (c._t === n.tx) continue;
      c._t = n.tx;
      const liga = n.acao === "ligar";
      c.className = `ld-nt ${liga ? "liga" : "desl"}${n.ruim ? " ruim" : n.fim ? " ok" : ""}`;
      // a chavinha vai para o lado novo na frente da pessoa; embaixo, cada lugar com o seu sinal
      const SINAL = { ok: "M5 12.5l4.5 4.5L19 7.5", erro: "M6.5 6.5l11 11M17.5 6.5l-11 11", indo: "M12 3.5a8.5 8.5 0 1 0 8.5 8.5" };
      const lados = ["ze", "ifood", "loja"].filter((a) => n.lados[a]).map((a) => `<i class="nt-${a} ${n.lados[a].st}"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="${SINAL[n.lados[a].st]}"/></svg>${{ ze: "Zé", ifood: "iFood", loja: "Loja" }[a]}</i>`).join("");
      c.innerHTML = `<div class="nt-ic" aria-hidden="true">${n.ruim ? '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 6v7.5M12 18v.1"/></svg>' : "<u></u>"}</div><div class="nt-tx"><strong>${esc(n.tit)}</strong><b>${esc(n.nome)}</b>${n.obs ? `<small>${esc(n.obs)}</small>` : ""}<span class="nt-ld">${lados}</span></div>${n.ruim && !$("#ld-corpo") ? '<button type="button" data-act="mudar-produtos">Ver</button>' : ""}<button type="button" data-ld-fechar="${n.id}" aria-label="Fechar aviso"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    }
    clearTimeout(LD.ntT);
    const prox = Math.min(...l.map((n) => n.ate));
    if (prox < Infinity) LD.ntT = setTimeout(ntPintar, prox - ja + 30);
  }
  function ldReceber(r) {
    LD.r = r;
    for (const p of r.pedidos || []) if (ldAndando(p)) LD.andou.add(p.id);
    if (ldGrupos().some((g) => g.l.some(ldAndando) && g.por === (S.usuario && S.usuario.nome))) for (const g of ldGrupos()) if (g.l.some(ldAndando) && g.por === S.usuario.nome) LD.meus.add(g.k);
    if (FH.dados) fhBuscar(true);
  }
  async function ldBuscar() {
    clearTimeout(LD.t);
    const naTela = $("#ld-corpo") || $("#pb-at");
    if (!S.usuario || (!$("#ld-corpo") && !LD.meus.size && !ntAnda() && !(naTela && ldLendo()))) return;
    try {
      LD.r = await api("GET", "/api/mudar-produtos");
    } catch (e) {} // sem internet por um instante: tenta de novo daqui a pouco
    const antes = LD.meus.size, ps = (LD.r && LD.r.pedidos) || [];
    // um lado terminou de ler: busca a lista nova (sem trocar a ordem se a pessoa está escolhendo algo)
    const at = LD.r && LD.r.atual, chegou = at ? ["linx", "ze", "ifood"].filter((k) => at[k] === "ok").map((k) => at.em + k).join() : "";
    if (chegou !== (LD.chegou || "")) {
      LD.chegou = chegou;
      if (chegou && naTela) await api("GET", "/api/desligados").then((D) => { PG_EST.D = D; PG_EST.em = Date.now(); LD.mudou = true; ldRefaz(false); }).catch(() => { LD.chegou = ""; });
    }
    // achou pelo nome colado: o site já aprendeu, relê para a chavinha aparecer certa
    if (ps.some((p) => p.status === "feito" && LD.porNome.has(p.id))) { LD.porNome.clear(); await api("GET", "/api/desligados").then((D) => { PG_EST.D = D; PG_EST.em = Date.now(); ldRefaz(false); }).catch(() => {}); }
    for (const p of ps) if (ldAndando(p) && p.alvos.some((y) => y.porNome)) LD.porNome.add(p.id);
    // não encontrou: já abre o campo para colar o nome (uma vez só, sem atropelar quem está mexendo)
    const nao = $("#ld-corpo") && !LD.busca && !LD.conf && ps.find((p) => LD.andou.has(p.id) && ldNaoAchou(p));
    // terminou: o produto vai sozinho para o grupo certo (ativo nos dois sai de Desativados), menos se a pessoa está escolhendo algo
    if (ps.some((p) => LD.andou.has(p.id) && p.status === "feito")) LD.mudou = true;
    if (LD.mudou && !LD.conf && !LD.busca) { LD.ordem = null; LD.mudou = false; }
    LD.andou = new Set(ps.filter(ldAndando).map((p) => p.id));
    if (nao) ldAbrirEns(nao, nao.app, null), (LD.busca.cod = (ldDono(nao) || {}).cod || "");
    ldPintar();
    if (antes && !LD.meus.size) fhBuscar(true);
    if (LD.meus.size || ntAnda() || (naTela && ldLendo()) || ldGrupos().some((g) => g.l.some(ldAndando))) LD.t = setTimeout(ldBuscar, Date.now() - (LD.mandou || 0) < 45000 ? 2000 : $("#ld-corpo") ? 8000 : 20000); // acabou de pedir: olha de 2 em 2 s
  }
  // a loja ensinou um nome: junta de novo, sem mexer na ordem da tela
  function ldAprendeu(nomes) {
    if (!PG_EST.D) return;
    PG_EST.D.nomes = nomes;
    ldRefaz(false);
  }
  function ldRefaz(salvar) {
    const pos = LD.ordem && [...LD.ordem].map(([c, l]) => [c, l.map((x) => x.k)]);
    LD.guarda = !!pos;
    try { pgContarEst(salvar); } finally { LD.guarda = false; }
    if (!pos) return;
    const m = new Map(LD.S.map((x) => [x.k, x]));
    LD.ordem = new Map(pos.map(([c, l]) => [c, l.map((k) => m.get(k)).filter(Boolean)]));
  }
  // de quem é este pedido no estoque da loja (para o site guardar o nome no produto certo)
  const ldDono = (p) => (LD.S || []).find((x) => p.alvos.some((y) => (y.cod && y.cod === x.cod) || ldDoAlvo(x, p.app, y)));
  function ldAbrirEns(p, app, x) {
    LD.conf = null;
    LD.busca = { k: x ? x.k : "", id: p ? p.id : 0, app, q: "", cod: x ? x.cod : "", nome: x ? ldNome(x) : p.nome, acao: p ? p.acao : "" };
    if (x && !x.est) Object.assign(LD.busca, { cod: (ldLinx(x) || {}).cod || "", ids: { ze: x.ze.map((y) => y.id), ifood: x.ifood.map((y) => y.id) } });
  }
  // a pessoa disse qual é no app. Se veio de um pedido que falhou, já muda também
  function ldEscolher(este) {
    if (LD.busca.app === "loja") {
      // soma ao que este produto do Linx já tem em cada app, para não soltar nenhum cadastro
      const c = semZero(este), s = (LD.S || []).find((y) => semZero(y.cod) === c), nm = ((LD.D.nomes || {})[c] || {}), b = LD.busca;
      const ensina = ["ze", "ifood"].filter((app) => b.ids[app].length).map((app) => ({ cod: este, app, ids: [...new Set([...b.ids[app], ...((nm[app] || {}).ids || []).map(String), ...(s ? s[app].map((p) => p.id) : []), ...[...LD.M[app].values()].filter((p) => semZero(p.ean) === c).map((p) => p.id)])].slice(0, 8), nome: b.nome }));
      return ldMandar({ ensina, nome: b.nome });
    }
    const { id, app, cod, nome, acao } = LD.busca, o = LD.M[app].get(String(este));
    if (cod) {
      const muda = acao && !(o && ldAtivo(o) === (acao === "ligar"));
      return ldMandar({ ensina: { cod, app, id: este, nome: o ? o.nome : "" }, nome, cod, resolve: id, ...(muda ? { acao, [app]: [este] } : {}) });
    }
    const p = ((LD.r && LD.r.pedidos) || []).find((y) => y.id === id);
    if (!p) return;
    const irmao = LD.r.pedidos.find((y) => y.app !== app && y.criadoEm === p.criadoEm && y.nome === p.nome && y.alvos.length);
    const corpo = { acao: p.acao, nome: p.nome, [app]: [este], resolve: p.id };
    const z = app === "ze" ? este : irmao && String(irmao.alvos[0].id), i = app === "ifood" ? [este] : irmao ? irmao.alvos.map((y) => String(y.id)) : [];
    if (z && i.length) {
      corpo.par = { ze: z, ifood: i };
      const zz = LD.M.ze.get(z);
      if (zz) { Object.assign(zz, { ifs: i.map((y) => LD.M.ifood.get(y)).filter(Boolean), como: "mao", talvez: [] }); for (const y of zz.ifs) LD.M.dono.set(y.id, zz); }
    }
    ldMandar(corpo);
  }
  // v2027.01.01d: cada toque vai na hora, até 4 ao mesmo tempo (antes um esperava o outro terminar)
  async function ldMandar(corpo, k) {
    if (k && (LD.indo.has(k) || LD.vez.some((y) => y[1] === k)) && !corpo._vez) return;
    const nts = corpo._nt || ntPedido(corpo, k);
    if (LD.ocupado >= 4) {
      LD.vez.push([{ ...corpo, _vez: 1, _nt: nts }, k]);
      if (k) { LD.indo.set(k, corpo); ldPintar(); }
      return;
    }
    LD.ocupado++;
    LD.erro = LD.erroK = "";
    const { _vez, _nt, ...vai } = corpo;
    if (k) { LD.indo.set(k, vai); ldPintar(); }
    const saiu = (LD.nMandou = (LD.nMandou || 0) + 1);
    try {
      const r = await api("POST", "/api/mudar-produtos", vai);
      for (const l of nts) l.foi = true;
      // respostas podem chegar fora de ordem: a mais antiga não apaga o que a mais nova já mostrou
      if (saiu > (LD.nChegou || 0)) { LD.nChegou = saiu; ldReceber(r); } else ldReceber(ldJunta(LD.r, r));
      if (r.nomes) ldAprendeu(r.nomes);
      if (!k || !LD.conf || LD.conf.k === k) LD.conf = null;
      if (!k || !LD.busca || LD.busca.k === k) LD.busca = null;
      LD.mandou = Date.now();
      // se o site está aberto no computador da loja, a extensão já começa
      window.postMessage({ sbIfoodAgora: 1 }, location.origin);
    } catch (e) {
      for (const l of nts) Object.assign(l, { st: "erro", por: e.message || String(e) });
      LD.erro = "Não consegui: " + (e.message || e);
      LD.erroK = k || "";
    }
    LD.ocupado--;
    if (k) LD.indo.delete(k);
    ldPintar();
    pbPintar();
    if (LD.vez.length) ldMandar(...LD.vez.shift());
    clearTimeout(LD.t);
    LD.t = setTimeout(ldBuscar, 1500);
  }
  // fica com a situação mais nova de cada pedido
  function ldJunta(nova, velha) {
    const m = new Map(velha.pedidos.map((p) => [p.id, p]));
    const fim = (p) => (ldAndando(p) ? (p.status === "ligando" ? 1 : 0) : 2);
    for (const p of nova.pedidos || []) { const o = m.get(p.id); if (!o || fim(p) >= fim(o)) m.set(p.id, p); }
    return { ...nova, pedidos: [...m.values()].sort((a, b) => b.id - a.id) };
  }
  // o que muda a lista sem ser um pedido novo: gelando, já ativei, não vende e ativar todos. A ordem na tela não mexe
  async function ldGravar(bt, rota, corpo, depois) {
    if (bt.disabled) return;
    bt.disabled = true;
    LD.erro = LD.erroK = "";
    try {
      const r = await api("POST", rota, corpo);
      const D = PG_EST.D;
      if (r.gelando) D.gelando = r.gelando;
      if (r.ativados) D.ativados = r.ativados;
      if (r.desativados) D.desativados = r.desativados;
      if (depois) depois();
      ldRefaz(true);
      LD.conf = null;
      LD.todos = "";
      if (FH.dados && r.produtos) FH.dados = Object.assign({}, FH.dados, { produtos: r.produtos });
      fhPintar();
      pbPintar();
    } catch (e) {
      LD.erro = "Não consegui: " + (e.message || e);
      bt.disabled = false;
    }
    ldPintar();
    if (LD.erro) $("#ld-res").scrollIntoView({ block: "nearest" });
    ldBuscar();
  }
  // a pessoa marcou qual cadastro é o produto: guarda, para não perguntar de novo. O que não apareceu na pergunta continua junto
  function ldAprende(x, marcado, acao, so) {
    return ["ze", "ifood"].filter((app) => (!so || so === app) && x[app].length > 1 && x[app].some((p) => marcado.has(app + p.id))).map((app) => {
      const fica = x[app].filter((p) => marcado.has(app + p.id) || ldAtivo(p) === (acao === "ligar"));
      return { cod: x.cod, app, ids: fica.map((p) => p.id), nome: fica[0].nome };
    });
  }
  // o iFood faz um produto por vez, na ordem em que foram pedidos: diz quantos vêm antes
  const ldSemIfood = () => !!LD.r && (lojaTexto(LD.r).ruim || !!(LD.r.conectar && LD.r.conectar.fora));
  function ldEspera(p) {
    if (p.app === "ze") return p.status === "ligando" ? " agora" : ldZeDemora();
    const fila = ((LD.r && LD.r.pedidos) || []).filter((y) => y.app === "ifood" && /^(pedido|ligando)$/.test(y.status));
    const antes = fila.filter((y) => y.id < p.id).length;
    if (antes) return `, na fila (${antes} antes)`;
    return p.status === "ligando" ? " agora" : ldExtNova("ifood") ? ", poucos segundos" : ", começa em até 1 min";
  }
  function ldPedir(x, acao, marcado, so) {
    const l = [...x.ze, ...x.ifood, ...(marcado ? x.talvez : [])].filter((p) => (!so || p.app === so) && ldAtivo(p) !== (acao === "ligar") && (!marcado || marcado.has(p.app + p.id)));
    const ids = (app) => l.filter((p) => p.app === app).map((p) => p.id);
    const corpo = { acao, nome: ldNome(x), cod: x.cod, ze: ids("ze"), ifood: ids("ifood") };
    // o app onde não achei o produto entra no aviso; se a pessoa desmarcou, foi escolha dela
    corpo.sem = so || x.est ? [] : ["ze", "ifood"].filter((app) => !x[app].length);
    if (marcado && x.est) corpo.ensina = ldAprende(x, marcado, acao, so);
    if (marcado && !x.est && x.ze[0] && ids("ifood").length) corpo.par = { ze: x.ze[0].id, ifood: x.como === "nome" ? ids("ifood") : [...new Set([...x.ifood.map((p) => p.id), ...ids("ifood")])] };
    if (corpo.par) { x.ze[0].ifs = corpo.par.ifood.map((i) => LD.M.ifood.get(i)); x.ze[0].como = "mao"; x.ze[0].talvez = []; }
    ldMandar(corpo, x.k);
  }
  async function abrirMudar(q, avisos) {
    fecharModal();
    Object.assign(LD, { lado: "", troca: new Set(), q: q || "", f: "", po: "", cat: "", folha: false, av: !!avisos, max: 80, pts: "", ordem: null, todos: "", conf: null, busca: null, erro: "", falhou: "" });
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box lg" role="dialog" aria-modal="true" aria-labelledby="ld-t" style="max-width:1000px"><h3 id="ld-t">Produtos</h3><div id="ld-corpo"><div id="ld-atual" class="ld-atual" aria-live="polite"></div><div id="ld-conect" class="ld-conect" aria-live="polite"></div><div id="ld-bars" class="ld-bars" role="group" aria-label="Portfólio ideal"></div><div class="ld-topo">${ldBarra("ld-q").replace(/<button class="ld-ir".*<\/button>/, '<button id="ld-ft" class="ld-ft" type="button" data-ld-folha><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg><span>Filtrar</span><b></b></button>')}${ldMarcasDiv("ld-mc", "")}<div id="ld-abas" class="ld-abas" role="group" aria-label="Situação"></div></div><div id="ld-folha" class="ld-folha" hidden></div><div id="ld-ped" aria-live="polite"></div><div id="dce-msg"></div><div id="ld-res"></div></div><div class="actions"><button class="btn" type="button" data-dce-copiar>Copiar desativados</button><button class="btn" type="button" data-act="produtos">Mensagem e planilha Zé × iFood</button></div></div>`;
    document.body.appendChild(div);
    $("#ld-q").value = LD.q;
    ldPintar(); // já mostra o que tem aqui e atualiza por trás
    if (!PG_EST.D || Date.now() - PG_EST.em > 3 * 60000)
      try {
        await pgLer();
        if (PG_EST.cz) fhDceSalvar(PG_EST.cz.lista.length, PG_EST.D.estoque.quando);
      } catch (e) {
        LD.falhou = String(e.message || e);
      }
    ldPintar();
    pbPintar();
    ldBuscar();
  }
  document.addEventListener("input", (ev) => {
    const id = ev.target && ev.target.id;
    if (id === "ld-q") {
      LD.q = ev.target.value;
      LD.lado = "";
      LD.conf = null;
      LD.erro = LD.erroK = "";
      clearTimeout(LD.tq);
      LD.tq = setTimeout(ldPintar, 150);
    } else if (id === "pb-q") {
      LD.pbq = ev.target.value;
      LD.conf = LD.busca = null;
      clearTimeout(LD.tq);
      LD.tq = setTimeout(pbPintar, 150);
    } else if (id === "ld-obs" && LD.conf) LD.conf.obs = ev.target.value;
    else if (id === "ld-q2" && LD.busca) {
      LD.busca.q = ev.target.value;
      clearTimeout(LD.tq);
      LD.tq = setTimeout(() => { if ($("#ld-r2") && LD.busca) $("#ld-r2").innerHTML = ldHtmlR2(); }, 150);
      // colou o nome igualzinho: não precisa escolher nada
      if (ev.inputType === "insertFromPaste") { const l = ldIguais(LD.busca.q, LD.busca.app); if (l.length === 1) ldEscolher(l[0].id); }
    }
  });
  document.addEventListener("submit", (ev) => {
    if (!ev.target.matches || !ev.target.matches("[data-ld-barra]")) return;
    ev.preventDefault();
    const i = ev.target.querySelector("input"), q = i.value.trim();
    if (!q) return void i.focus();
    LD.todos = "";
    if (i.id === "pb-q") { LD.pbq = q; LD.conf = LD.busca = null; pbPintar(); return void i.blur(); }
    clearTimeout(LD.tq);
    LD.q = q;
    LD.conf = null;
    ldPintar();
    i.blur(); // fecha o teclado do celular para mostrar o resultado
  });
  document.addEventListener("change", (ev) => {
    if (!ev.target.matches || !ev.target.matches("[data-ld-op]") || !LD.conf) return;
    const v = ev.target.value;
    LD.conf.marcado[ev.target.checked ? "add" : "delete"](v);
    ldPintar();
    const n = [...document.querySelectorAll("[data-ld-op]")].find((x) => x.value === v);
    if (n) n.focus({ preventScroll: true });
  });
  const ldFechaFolha = () => { LD.folha = false; ldPintar(); if ($("#ld-ft")) $("#ld-ft").focus({ preventScroll: true }); };
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !LD.folha || !$("#ld-folha")) return;
    ev.stopImmediatePropagation();
    ldFechaFolha();
  }, true);
  document.addEventListener("click", (ev) => {
    if (ev.target.id === "ld-folha") return void ldFechaFolha();
    const b = ev.target.closest && ev.target.closest("button");
    if (!b || b.disabled) return;
    const d = b.dataset;
    if (d.act === "mudar-produtos" || b.id === "btn-mudar") {
      fecharMenu();
      return void abrirMudar("", b.classList.contains("pb-ruim")); // veio de "não mudaram como pedido": já abre a lista deles
    }
    if (d.ldFechar !== undefined) { LD.nts = LD.nts.filter((n) => String(n.id) !== d.ldFechar); return void ntPintar(); }
    // a busca do painel (sem o modal aberto) também mexe nas chavinhas (v2026.12.30ze)
    const noModal = !$("#ld-corpo");
    if (noModal && !$("#pb-r")) return;
    const achaX = (k) => (LD.S || []).find((x) => x.k === k) || (ldAchar(noModal ? LD.pbq : LD.q) || []).find((x) => x.k === k) || (noModal ? null : (LD.po ? ldPortFora(LD.po) : ldSem()).find((x) => x.k === k));
    const conf = (c, foco) => {
      LD.conf = c;
      LD.erro = LD.erroK = "";
      ldPintar();
      const s = $(foco);
      if (s) s.focus({ preventScroll: true });
    };
    const pedidos = (s) => ((LD.r && LD.r.pedidos) || []).filter((p) => s.split(",").includes(String(p.id)));
    if (d.ldLoja) {
      const x = achaX(d.ldK);
      if (x) ldLoja(x, d.ldLoja === "1");
    } else if (d.ldFaz) {
      const x = achaX(d.ldK);
      if (!x) return;
      const acao = d.ldFaz, so = d.ldSo || "", liga = acao === "ligar";
      const lojaMuda = !!d.ldTudo && ldNaLoja(x) === !liga;
      // só pergunta quando há dúvida: par feito pelo nome, ou outro cadastro parecido no iFood na situação contrária
      const muda = (app) => (so && so !== app ? 0 : x[app].filter((p) => ldAtivo(p) !== (acao === "ligar")).length);
      const duvida = x.est ? muda("ze") > 1 || muda("ifood") > 1 : so === "ze" ? false : (x.como === "nome" && ldFalta(x, acao).includes("ifood")) || x.talvez.some((p) => ldAtivo(p) !== (acao === "ligar"));
      if (!duvida) {
        if (d.ldTudo) ntTudo(x, acao);
        if (lojaMuda) ldLoja(x, liga);
        if (!d.ldTudo || ldFalta(x, acao).length) ldPedir(x, acao, null, so);
        else ntVer();
        return;
      }
      // do estoque, só vem marcado o app que tem um cadastro só; nos outros a pessoa escolhe
      conf({ k: x.k, acao, so, loja: lojaMuda, tudo: !!d.ldTudo, marcado: new Set(["ze", "ifood"].filter((app) => !x.est || muda(app) === 1).flatMap((app) => x[app].map((p) => p.app + p.id))) }, "[data-ld-sim]");
    } else if (d.ldF !== undefined || d.ldCat !== undefined || d.ldPo !== undefined || d.ldLimpar !== undefined) {
      const muda = d.ldLimpar !== undefined ? { f: "", po: "", cat: "" } : d.ldF !== undefined ? { f: d.ldF } : d.ldCat !== undefined ? { cat: d.ldCat } : { po: d.ldPo };
      Object.assign(LD, muda, { lado: "", max: 80, ordem: null, conf: null, todos: "", pts: "" });
      ldPintar();
      // rolou a lista e trocou o filtro: volta para o começo dela
      const m = $("#modal"), t = m && m.querySelector(".ld-topo"), res = $("#ld-res");
      if (m && res && res.getBoundingClientRect().top < t.getBoundingClientRect().bottom) m.scrollTop += res.getBoundingClientRect().top - t.getBoundingClientRect().bottom;
    } else if (d.ldFolha !== undefined) {
      LD.folha = !LD.folha;
      ldPintar();
      const f = $(LD.folha ? "#ld-folha [aria-pressed]" : "#ld-ft");
      if (f) f.focus({ preventScroll: true });
    } else if (d.ldLado) {
      LD.lado = LD.lado === d.ldLado && (LD.q || LD.f || LD.po || LD.cat) ? "" : d.ldLado;
      LD.max = 80;
      LD.conf = LD.busca = null;
      ldPintar();
      const m = $("#modal"), t = $(".ld-dir"), f = $(`[data-ld-lado="${d.ldLado}"]`);
      if (f) f.focus({ preventScroll: true });
      if (m && t && t.getBoundingClientRect().top < m.getBoundingClientRect().top) m.scrollTop += t.getBoundingClientRect().top - m.getBoundingClientRect().top - 12;
    } else if (d.ldBl) {
      LD.troca.has(d.ldBl) ? LD.troca.delete(d.ldBl) : LD.troca.add(d.ldBl);
      ldPintar();
      const f = $(`[data-ld-bl="${d.ldBl}"]`);
      if (f) f.focus({ preventScroll: true });
    } else if (d.ldAv !== undefined) {
      const abre = b.getAttribute("aria-expanded") !== "true";
      LD.av = abre;
      if (!abre && LD.busca && !LD.busca.k) LD.busca = null;
      ldPintar();
      const f = $("[data-ld-av]");
      if (f) f.focus({ preventScroll: true });
    } else if (d.ldPts) {
      LD.pts = LD.pts === d.ldPts ? "" : d.ldPts;
      ldPintar();
      const f = $(`[data-ld-pts="${CSS.escape(d.ldPts)}"]`);
      if (f) f.focus({ preventScroll: true });
    } else if (d.ldMais !== undefined) {
      LD.max += 150;
      ldPintar();
    } else if (d.ldErro) {
      const x = achaX(d.ldErro);
      if (!x) return;
      if (LD.conf && LD.conf.k === x.k && LD.conf.tipo === "erro") { LD.conf = null; return void ldPintar(); }
      LD.busca = null;
      conf({ k: x.k, tipo: "erro", obs: x.erro ? x.erro.obs : "", marcado: new Set() }, "#ld-obs");
    } else if (d.ldErroSim !== undefined || d.ldErroNao !== undefined) {
      const x = achaX(LD.conf.k);
      if (x) ldMandar({ ensina: { cod: x.cod, erro: d.ldErroSim !== undefined, obs: LD.conf.obs }, nome: x.nome });
    } else if (d.gelK) {
      const x = achaX(d.gelK);
      if (!x) return;
      // tocou de novo no floco: fecha
      if (LD.conf && LD.conf.k === x.k && LD.conf.tipo === "gel") { LD.conf = null; return void ldPintar(); }
      conf({ k: x.k, tipo: "gel", marcado: new Set(ldFalta(x, "ligar").filter((app) => x[app].length === 1).map((app) => app + x[app][0].id)) }, "[data-gel-h]:not([disabled])");
    } else if (d.gelH) {
      const x = achaX(LD.conf.k), m = LD.conf.marcado;
      const ids = (app) => x[app].filter((p) => m.has(app + p.id)).map((p) => p.id);
      const en = x.est ? ldAprende(x, m, "ligar", "") : [];
      if (en.length) api("POST", "/api/mudar-produtos", { ensina: en, nome: x.nome }).then((r) => { ldAprendeu(r.nomes); ldPintar(); }).catch(() => {});
      ldGravar(b, "/api/gelar/marcar", { cod: ldCod(x), nome: ldNome(x), horas: Number(d.gelH), ze: ids("ze"), ifood: ids("ifood") });
    } else if (d.gelNao) ldGravar(b, "/api/gelar/marcar", { nome: b.getAttribute("aria-label").replace("Cancelar gelando: ", ""), cancelar: [Number(d.gelNao)] });
    else if (d.atK || d.atEm || d.atDesfazer) {
      const x = achaX(d.atK || d.atDesfazer || LD.conf.k);
      if (!x) return;
      const falta = ldFalta(x, "ligar");
      if (d.atK && falta.length > 1) return void conf({ k: x.k, tipo: "at", marcado: new Set() }, "[data-at-em]");
      const l = d.atDesfazer ? [...x.ze, ...x.ifood].filter((p) => p.marcado) : (d.atEm ? d.atEm.split(" ") : falta).flatMap((app) => x[app]);
      ldGravar(b, "/api/ativado", { nome: ldNome(x), itens: l.map((p) => ({ app: p.app, id: p.id })), desfazer: !!d.atDesfazer });
    } else if (d.dceOcultar || d.dceVoltar) {
      const cod = d.dceOcultar || d.dceVoltar, x = achaX("s" + cod);
      ldGravar(b, "/api/desligados/ocultar", { cod, nome: x ? x.nome : "", ocultar: !!d.dceOcultar }, () => {
        const o = (PG_EST.D.ocultos = PG_EST.D.ocultos || {});
        if (d.dceOcultar) o[cod] = { nome: x ? x.nome : "" };
        else delete o[cod];
      });
    } else if (d.ldIgualar) {
      Object.assign(LD, { f: "um", po: "", cat: "", q: "", lado: "", max: 80, ordem: null, conf: null, pts: "", todos: d.ldIgualar });
      if ($("#ld-q")) $("#ld-q").value = "";
      ldPintar();
      const sim = $("[data-lg-todos-sim]");
      if (sim) { sim.scrollIntoView({ block: "center" }); sim.focus({ preventScroll: true }); }
    } else if (d.ldAuto) {
      const auto = !LD.D.igualar.auto;
      ldGravar(b, "/api/desligados/igualar", { auto }, () => (PG_EST.D.igualar.auto = auto));
    } else if (d.lgTodos) {
      LD.todos = d.lgTodos;
      conf(null, "[data-lg-todos-sim]");
    } else if (d.lgTodosSim !== undefined) {
      const app = LD.todos;
      ldGravar(b, "/api/ligar", { lote: ldLote(app).map((x) => ({ nome: x.nome, [app]: [x[app][0].id] })) });
    } else if (d.lgParar !== undefined) ldGravar(b, "/api/ligar", { parar: true });
    else if (d.dceCopiar !== undefined) {
      navigator.clipboard.writeText(dceTexto()).then(() => (b.textContent = "Copiado"), () => (b.textContent = "Não copiou")).then(() => setTimeout(() => (b.textContent = "Copiar desativados"), 2500));
    } else if (d.ldSim !== undefined) {
      const x = achaX(LD.conf.k);
      const cf = LD.conf;
      if (x && cf.tudo) ntTudo(x, cf.acao);
      if (x && cf.loja) ldLoja(x, cf.acao === "ligar");
      if (x) ldPedir(x, cf.acao, cf.marcado, cf.so);
    } else if (d.ldNao !== undefined) {
      LD.todos = "";
      LD.conf = LD.busca = null;
      ldPintar();
    } else if (d.ldExt !== undefined) ldTrocaExt(d.ldExt);
    else if (d.ldExtcopia !== undefined) navigator.clipboard.writeText("chrome://extensions").then(() => { b.textContent = "Copiado"; }, () => {});
    else if (d.ldAtualizar !== undefined) ldAtualizar();
    else if (d.ldCancelar) ldMandar({ cancelar: true, ids: d.ldCancelar.split(",") });
    else if (d.ldCerto) ldMandar({ certo: d.ldCerto.split(",") });
    else if (d.ldRedes) {
      const ks = d.ldRedes.split(","), l = ((LD.r && LD.r.religados) || []).filter((x) => ks.includes(x.app + x.id));
      const ids = (app) => l.filter((x) => x.app === app).map((x) => x.id);
      if (l.length) ldMandar({ acao: "desligar", nome: l[0].nome, cod: l[0].cod, ze: ids("ze"), ifood: ids("ifood") });
    }
    else if (d.ldResolvido) ldMandar({ resolvido: true, ids: d.ldResolvido.split(",") });
    else if (d.ldDenovo) {
      const l = pedidos(d.ldDenovo);
      if (l.length) ldMandar({ acao: l[0].acao, nome: l[0].nome, cod: (l[0].alvos[0] || {}).cod, resolve: l[0].id, ...Object.fromEntries(l.filter((p) => p.alvos[0].id).map((p) => [p.app, p.alvos.map((y) => y.id)])), ...(l.some((p) => p.alvos[0].porNome) ? { porNome: { app: l.find((p) => p.alvos[0].porNome).app, nome: l.find((p) => p.alvos[0].porNome).alvos[0].nome } } : {}) });
    } else if (d.ldProcurar) {
      const p = pedidos(d.ldProcurar)[0];
      if (!p) return;
      ldAbrirEns(p, d.ldApp, null);
      LD.busca.cod = (ldDono(p) || {}).cod || "";
      ldPintar();
      $("#ld-q2").focus({ preventScroll: true });
    } else if (d.ldEste) ldEscolher(d.ldEste);
    else if (d.ldEns) {
      const x = achaX(d.ldK);
      if (!x) return;
      if (LD.busca && LD.busca.k === x.k && LD.busca.app === d.ldEns) { LD.busca = null; return void ldPintar(); }
      ldAbrirEns(((LD.r && LD.r.pedidos) || []).find((p) => p.app === d.ldEns && ldNaoAchou(p) && p.alvos.some((y) => ldDoAlvo(x, p.app, y))), d.ldEns, x);
      ldPintar();
      if ($("#ld-q2")) $("#ld-q2").focus({ preventScroll: true });
    } else if (d.ldNaotem !== undefined) {
      const { cod, app, nome, id } = LD.busca;
      ldMandar({ ensina: { cod, app, nao: true }, nome, resolve: id });
    } else if (d.ldDesens !== undefined) {
      const { cod, app, nome } = LD.busca;
      ldMandar({ ensina: { cod, app }, nome });
    } else if (d.ldDireto !== undefined) {
      const { cod, app, nome, id, acao, q } = LD.busca;
      ldMandar({ acao: acao || "ligar", nome, cod, resolve: id, porNome: { app, nome: q.trim() } });
    }
  });
  // v2026.12.30zh: tela inicial "menu ao lado" (o Tálisson escolheu a opção 2 e pediu o Ativar/desativar em destaque no alto).
  // pnNum: um número da faixa de cima. pnLin: uma linha dos quadros. O visual está no inicio.css
  const pnNum = (attr, tit, val, sub, ruim) => `<button class="pn-n" type="button" ${attr}><span>${tit}</span><b class="${pbTam(val).trim()}">${val}</b>${sub ? `<small${ruim ? ' class="r"' : ""}>${sub}</small>` : ""}</button>`;
  const pnLin = (attr, nome, sub, val, ruim) => `<button class="pn-l" type="button" ${attr}><span>${nome}${sub ? `<small${ruim ? ' class="r"' : ""}>${sub}</small>` : ""}</span>${val ? `<b>${val}</b>` : ""}</button>`;
  const pnAb = (k) => `data-pb="${k}" aria-expanded="${PG_ADM.ab === k}"`;
  function pnDinheiro(id, extra = "") {
    // contas do dia (Contas a pagar), sangrias e despesas
    const r = window.pixResumo && window.pixResumo();
    const lc = (r && r.hoje) || [];
    const hoje = turnoHojeCal().slice(2);
    const venc = lc.filter((x) => x.vence < hoje);
    const dm = (x) => `${x.vence.slice(8, 10)}/${x.vence.slice(5, 7)}`;
    const vc = !r ? "—" : lc.length ? brl(lc.reduce((s, x) => s + x.centavos, 0) / 100) : "Nenhuma";
    const sc = lc.length === 1 ? `${esc(lc[0].empresa)}${venc.length ? `, venceu ${dm(lc[0])}` : ""}` : lc.length ? `${lc.length} contas${venc.length ? `, ${venc.length} ${venc.length === 1 ? "vencida" : "vencidas"}` : ""}` : "";
    const s = pgSaidasD(id);
    const quem = (l) => [...new Set(l.map((x) => x.recebeu || x.por).filter(Boolean))].map(esc).join(", ");
    return `<section class="pn-k"><h3>Dinheiro</h3>${pnLin('id="pg-contas" data-act="pix"', "Contas hoje", sc, vc, venc.length > 0)}${pnLin(pnAb("saidas"), "Sangrias", s.falta > 0 ? "falta o destino" : quem(s.l), s.total ? brl(s.total) : "Nenhuma", s.falta > 0)}${pnLin(pnAb("saidas"), "Despesas", quem(s.l.filter((x) => x.cat !== "recolhimento")), s.gasto ? brl(s.gasto) : "Nenhuma")}${extra}</section>`;
  }
  // o portfólio ativo agora fica sempre à vista (v2026.12.30zn, pedido do Tálisson); embaixo, só as metas que não batem ou estão quase no limite
  function pnMetas(v) {
    if (!v || !v.ligado) return "";
    const fora = pgFora(v), perto = pgPerto(v), P = "idealPortfolioRate";
    const pos = (x, val) => Math.max(0, Math.min(100, x.pct ? val : val * 20));
    const m = (x, nome, sub, val, cor) => `<button class="pn-m" type="button" ${pnAb("vivo")}><span class="pn-mt"><span>${nome}<small>${sub}</small></span><b class="${cor}">${pgMetaTx(x, val)}</b></span><i style="--a:${pos(x, val)}%;--t:${x.meta == null ? -9 : pos(x, x.meta)}%"></i></button>`;
    const ideal = (v.metas || []).find((x) => x.id === P) || { id: P, pct: true, meta: null, valor: null };
    const temMeta = ideal.meta != null, p = v.portfolio;
    const meta = temMeta ? `meta ${pgMetaTx(ideal, ideal.meta)}` : "";
    const cuidar = [...fora, ...perto];
    // sem a leitura de agora, mostra a média da semana, que é o número da meta
    const topo = p
      ? m(ideal, "Portfólio ativo agora", `${p.ativos} de ${p.total}${temMeta ? `, ${meta}` : ""}`, p.pct, temMeta && p.pct < ideal.meta ? "r" : "")
      : ideal.valor != null && !cuidar.includes(ideal) ? m(ideal, "Portfólio ideal", `na semana${temMeta ? `, ${meta}` : ""}`, ideal.valor, "") : "";
    const l = topo + cuidar.map((x) => m(x, esc(x.nome), `${x.id === P ? "na semana, " : ""}meta ${pgMetaTx(x, x.meta)}`, x.valor, fora.includes(x) ? "r" : "am")).join("");
    return `<section class="pn-k"><h3>Metas do Zé</h3>${l || '<p class="pn-v">Ainda não consegui ler.</p>'}</section>`;
  }
  function pnMoto(v) {
    const leu = v && v.ligado && !v.velho;
    const gs = leu ? pgOnde(v) : []; // v2027.01.01c: primeiro nome de cada um e onde está (pedido do Tálisson)
    return pnNum(pnAb("vivo"), "Motoqueiros", leu ? String((v.loja || []).length) : "—", leu ? gs.map((g) => `<span class="pn-nm">${g.tit}: <b>${g.l.map((x) => x.n).join(", ")}</b></span>`).join("") || "0 em rota" : !v ? "Lendo o Zé" : v.ligado ? "Zé não respondeu" : "Falta o login");
  }
  const pnSaidas = (id) => `<section class="pg-card pg-caixa pg-saidas">${htmlPgSangrias(id)}</section>`;
  // v2026.12.29p: tela inicial da equipe com os mesmos quadros do administrador, sem nenhum valor de venda (pedido do Tálisson).
  // No lugar das vendas entram os passos do dia: fechar o turno, receber pedidos, puxar do Linx, abertura e mensagem.
  function htmlPbEquipe(id, det, v) {
    const x = passosEquipe(id);
    const L = dLabel(id);
    return `${pnFaixa('data-act="fechar-caixa"', `Caixa de ${L.wd} ${L.curto}`, x.fechado ? "Fechado" : "Fechar o turno", x.subFc, "", 'data-act="receber"', [["Pedidos do Zé", x.nZe, x.nZe ? "recebidos" : "toque para receber"], ["Pedidos do iFood", x.nIf, x.nIf ? "recebidos" : "toque para receber"]])}
      <div class="pd-g">${htmlPdZe(v)}${htmlPdNossos()}<div class="pn-tr">${pnNum(`data-act="puxar-linx" data-t="${id}"`, "Puxar do Linx", x.faltaSg ? "Falta lançar" : x.lido ? `Lido às ${x.lido}` : "Não lido", x.faltaSg ? "as sangrias, no fim da tela" : x.lido ? "" : "depois de fechar no PDV", x.faltaSg)}${pnMoto(v)}${escalaHoje(pnAb("escala"))}</div></div>
      ${det("vivo", htmlPgVivo)}${det("escala", escalaDetalhe)}
      <div class="pn-d">${pnMetas(v)}${pnDinheiro(id)}<section class="pn-k"><h3>Mensagens do caixa</h3>${pnLin('data-act="abrir-caixa"', "Abertura", x.abEnv || x.semWpp ? "" : x.subAbr, x.abEnv ? `Enviada às ${x.abEnv}` : x.semWpp ? "Copiar" : "Automática")}${pnLin(`data-act="copiar-resumo" data-t="${id}"`, "Fechamento", x.envFech || x.semWpp ? "" : "sai ao fechar o turno", x.envFech ? `Enviada às ${x.envFech}` : x.semWpp ? "Copiar" : "Automática")}</section></div>${det("saidas", () => pnSaidas(id))}`;
  }
  // v2026.12.29zd: Vender fica escondido até o vender.js confirmar que a pessoa pode vender
  const pnTopo = (L) => `<div class="pn-h"><span class="pn-logo">sertão beer</span><h2>${{ dom: "Domingo", seg: "Segunda", ter: "Terça", qua: "Quarta", qui: "Quinta", sex: "Sexta", sáb: "Sábado" }[L.wd]}, ${L.curto}</h2>${pbConta(ldAtual())}<button class="pg-at" type="button" data-recarrega aria-label="Atualizar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg></button></div><div class="pn-ac">${htmlPbMudar()}<button class="pn-vender" type="button" data-vender><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" /></svg>Vender</button></div>`;
  // v2027.01.01zq: faixa preta do dia (layout 2, escolhido pelo Tálisson em 01/01). Canal = [nome, valor, embaixo, classe]
  const pnCanal = ([n, v, s, c, x]) => `<span class="pn-cn${c ? " " + c : ""}"><span>${n}</span><b>${v}</b><small>${s || ""}</small>${x ? `<small class="pn-cx">${x}</small>` : ""}</span>`;
  const pnFls = (on) => `<div class="pn-fl" role="group" aria-label="Período das vendas">${pgFls().map(([k, t]) => `<button type="button" data-pn-fl="${k}" aria-pressed="${k === on}"${on ? "" : " disabled"}>${t}</button>`).join("")}</div>${on ? `<label class="pn-fs"><span>${(pgFls().find((x) => x[0] === on) || ["", ""])[1]}</span><select data-pn-fs aria-label="Período das vendas">${pgFls().map(([k, t]) => `<option value="${k}"${k === on ? " selected" : ""}>${t}</option>`).join("")}</select></label>` : ""}`; // no celular o período é uma lista (2027.01.02s)
  const pnFaixa = (attr, tit, val, sub, mes, attrCanais, canais, ruim, fls, canc) => `<section class="pn-vf"><div class="pn-vt">${fls || ""}<button class="pn-tt" type="button" ${attr}><span>${tit}</span><b>${val}</b>${sub ? `<small${ruim ? ' class="ruim"' : ""}>${sub}</small>` : ""}</button>${mes}</div>${canais.length ? `<div class="pn-cg" style="--n:${canais.length}"><button class="pn-cs" type="button" ${attrCanais}>${canais.map(pnCanal).join("")}</button>${canc ? `<button class="pn-cs pn-cc" type="button" ${pnAb("canc")}>${pnCanal(canc)}</button>` : ""}</div>` : ""}</section>`;
  // v2026.12.30zo: o aplicativo já abre na tela principal; os números entram quando chegam (pedido do Tálisson).
  // Nunca mostra número guardado: no lugar dele fica um traço cinza. O index.html repete esta mesma tela antes de o app.js chegar.
  function htmlAbrindo(adm) {
    const L = dLabel(turnoAgora());
    const os = '<i class="pn-os"></i>';
    const num = (t) => `<div class="pn-n"><span>${t}</span><b>${os}</b><small>${os}</small></div>`;
    const quadro = (t, n) => `<section class="pn-k"><h3>${t}</h3>${`<div class="pn-l"><span>${os}</span><b>${os}</b></div>`.repeat(n)}</section>`;
    const faixa = adm ? pnFaixa("", "Vendas de hoje", os, "", semMes() ? "" : `<span class="pn-mes">${os}</span>`, "", ["Zé", "iFood", "Retirada", "Delivery"].map((n) => [n, os, os]), false, pnFls("")) : pnFaixa("", `Caixa de ${L.wd} ${L.curto}`, os, os, "", "", ["Pedidos do Zé", "Pedidos do iFood"].map((n) => [n, os, os]));
    const h = `<div class="pg pb-tela abrindo" aria-busy="true"><div class="pn">${pnTopo(L)}${faixa}<div class="pn-tr">${[adm ? "Caixa abriu" : "Puxar do Linx", "Motoqueiros"].map(num).join("")}${escalaHoje("disabled", true)}</div>
      <div class="pn-d">${quadro("Metas do Zé", 4)}${quadro("Dinheiro", adm ? 4 : 3)}${adm ? "" : quadro("Mensagens do caixa", 2)}</div></div><div>${htmlPgGrupos()}</div></div>`;
    try {
      localStorage.setItem("conf-abertura", JSON.stringify({ q: S.usuario.nome + "|" + adm, cel: window.innerWidth <= 1000, dia: new Date().toDateString(), h }));
    } catch (_) {}
    return h;
  }
  // v2027.01.02s: pedidos na frente do painel (layout 2, escolhido pelo Tálisson em 02/01): Zé em separação (só espelho) e os nossos ainda não pagos.
  // Entrega do Zé e pedido nosso: minutos desde que entrou, a volta fecha em 10. Retirada do Zé: quanto falta para expirar. O nosso não expira.
  const PD_MAX = 6;
  const pdMin = (ms) => Math.max(0, Math.floor(ms / 60000));
  const pdTempo = (m) => (m < 100 ? [m, "min"] : m < 2880 ? [Math.floor(m / 60), "h"] : [Math.floor(m / 1440), "dias"]);
  const pdVolta = (m, parte, ruim, fala) => { const [n, u] = pdTempo(m); return `<span class="pd-v${ruim ? " r" : ""}" style="--p:${Math.round(Math.max(0, Math.min(1, parte)) * 100)}" role="img" aria-label="${fala}"><b>${n}</b><small>${u}</small></span>`; };
  const pdDez = (de, t) => { const m = pdMin(t - de); return pdVolta(m, (t - de) / 600000, m >= 10, `há ${pdTempo(m).join(" ")}`); };
  const pdExpira = (ate, t, total = 59) => { const m = Math.max(0, Math.ceil((ate - t) / 60000)); return pdVolta(m, (ate - t) / (total * 60000), m <= 10, m ? `expira em ${m} min` : "expirou"); };
  // v2027.01.02za: produtos ao lado de cada pedido, só no computador, com botão de ocultar que fica lembrado (layout 1, escolhido pelo Tálisson)
  const pdSemQ = () => { try { return (localStorage.getItem("pd-sem-q") || "").split(",").filter(Boolean); } catch (e) { return PG_ADM.semQ || []; } };
  const pdProd = (its) => `<span class="pd-q">${its && its.length ? its.map(([q, n, c]) => `<span><b>${String(q).replace(".", ",")}x</b>${esc(c && window.PRODUTO_FOTO ? window.PRODUTO_FOTO.ficha(c, n).nome : n)}</span>`).join("") : "<small>Produtos ainda não lidos</small>"}</span>`;
  const pdBotaoQ = (k, l) => { if (!l.some((x) => x.its && x.its.length)) return ""; const f = pdSemQ().includes(k), tx = `${f ? "Mostrar" : "Ocultar"} produtos`; return `<button class="pd-bq" type="button" data-pd-q="${k}" aria-label="${tx}" title="${tx}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>${f ? "" : '<path d="M4 4l16 16"/>'}</svg><u>${tx}</u></button>`; };
  function pdQuadro(k, tit, n, dir, linhas, vazio, avisos = [], at = "") {
    const tudo = PG_ADM.pdTudo === k, sobra = linhas.length - PD_MAX;
    return `<section class="pd pd-${k}${pdSemQ().includes(k) ? " sq" : ""}"><h3>${tit}${n == null ? "" : ` <i>${n}</i>`}${dir ? `<span>${dir}</span>` : ""}${at}</h3>${linhas.length ? (tudo ? linhas : linhas.slice(0, PD_MAX)).join("") : `<p>${vazio}</p>`}${sobra > 0 ? `<button class="pd-m" type="button" data-pd-tudo="${k}">${tudo ? "Ver menos" : `Ver mais ${sobra}`}</button>` : ""}${avisos.map((a) => `<p class="pd-av">${a}</p>`).join("")}</section>`;
  }
  // v2027.01.02u: no mesmo quadro, os novos (esperando aceitar) em cima e o iFood junto do Zé (pedido do Tálisson, 02/01)
  // v2027.01.02w: ícone amarelo do Zé e vermelho do iFood em cada pedido (opção 2, escolhida por ele)
  const PD_IF_VELHO = 15 * 60000;
  function htmlPdZe(v) {
    const t = Date.now() + (PG_ADM.rel || 0), p = v && v.pend, r = PG_VD.r, i = r && r.ifood.em ? r.ifood : null;
    const ifOk = !!i && t - i.em < PD_IF_VELHO;
    const l = [
      ...(p ? p.sep : []).map((x) => ({ ...x, pl: "ze", tit: x.cl || "Cliente", sub: x.nv ? esc(x.tipo) : x.ate ? `Retira <span>até </span>${hhmm(new Date(x.ate).toISOString())}` : esc(x.tipo), rod: String(x.n) })),
      ...(ifOk ? i.pend : []).map((x) => ({ ...x, pl: "ifood", tit: `Nº ${x.n}`, sub: x.nv ? hhmm(new Date(x.de).toISOString()) : `Confirmado <span>${hhmm(new Date(x.de).toISOString())}</span>`, rod: "" })),
    ]
      .map((x) => ({ ...x, resta: (x.ate || (x.de || t) + 600000) - t }))
      .sort((a, b) => (b.nv || 0) - (a.nv || 0) || a.resta - b.resta);
    const novos = l.filter((x) => x.nv).length;
    const dir = [novos ? `<b>${novos} ${novos === 1 ? "novo" : "novos"}</b>` : "", p && p.rua ? `${p.rua} a caminho` : ""].filter(Boolean).join(", ");
    const avisos = PG_PX.msg ? [PG_PX.msg] : [
      p ? "" : !v ? "Lendo o Zé" : v.ligado === false ? "Falta o login do Seu Zé" : "Não consegui ler o Zé agora",
      ifOk ? `iFood lido às ${hhmm(new Date(i.em).toISOString())}` : !r ? (PG_VD.falhou ? "Não consegui ler o iFood agora" : "Lendo o iFood") : r.ifood.vivo ? "iFood sem leitura nova" : "iFood sem sinal do computador da loja",
    ].filter(Boolean);
    const at = `<button class="pd-at${PG_PX.on ? " on" : ""}" type="button" data-pd-at aria-label="Atualizar os pedidos"${PG_PX.on ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6"/></svg><u>Atualizar</u></button>`;
    return pdQuadro("ze", "Zé e iFood", p || ifOk ? l.length : null, dir, l.map((x) => `<div class="pd-l pl-${x.pl}${x.nv ? " nv" : ""}"><img src="/marcas/${x.pl}-icone.png" alt="${x.pl === "ze" ? "Zé" : "iFood"}" width="30" height="30"><span><b>${esc(x.tit)}</b><small>${x.nv ? `<em>Novo</em>${x.sub ? " " + x.sub : ""}` : x.sub}</small>${x.rod ? `<small>${esc(x.rod)}</small>` : ""}</span>${pdProd(x.its)}${x.ate ? pdExpira(x.ate, t, x.nv ? 3 : 59) : x.de ? pdDez(x.de, t) : ""}</div>`),
      p && ifOk ? "Nenhum pedido agora" : p ? "Nenhum do Zé agora" : ifOk ? "Nenhum do iFood agora" : "Sem leitura agora", avisos, pdBotaoQ("ze", l) + at);
  }
  function htmlPdNossos() {
    const t = Date.now() + (PG_ADM.rel || 0), l = PG_VD.r && PG_VD.r.naoPagos;
    const toca = document.body.classList.contains("vd-pode"), tag = toca ? "button" : "div"; // só abre no Vender quem pode vender
    const num = (x) => brl(x).replace(/^R\$\s*/, "");
    return pdQuadro("np", "Não pagos", l ? l.length : null, l && l.length && S.usuario && S.usuario.admin ? `a receber <b>${num(l.reduce((a, x) => a + x.falta, 0))}</b>` : "", (l || []).map((x) => `<${tag} class="pd-l"${toca ? ` type="button" data-pd-abre="${x.id}"` : ""}><span><b>${esc(x.cl || `Venda ${x.id}`)}</b><small><b>${num(x.falta)}</b> ${x.ent ? "delivery" : "retirada"}</small>${x.ja ? `<small>já pagou ${num(x.ja)}</small>` : ""}</span>${pdProd(x.its)}${pdDez(x.de, t)}</${tag}>`),
      l ? "Tudo pago" : PG_VD.r || PG_VD.falhou ? "Não consegui ler agora" : "Lendo os pedidos", [], pdBotaoQ("np", l || []));
  }
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("[data-pd-tudo], [data-pd-abre], [data-pd-at], [data-pd-q]");
    if (!b) return;
    if (b.dataset.pdQ) {
      const k = b.dataset.pdQ, l = pdSemQ(), n = l.includes(k) ? l.filter((x) => x !== k) : [...l, k];
      PG_ADM.semQ = n;
      try { localStorage.setItem("pd-sem-q", n.join(",")); } catch (e) {}
      return pbPintar();
    }
    if ("pdAt" in b.dataset) return void pdPuxar();
    if (b.dataset.pdAbre) return void (window.venderAbrePedido && window.venderAbrePedido(Number(b.dataset.pdAbre)));
    PG_ADM.pdTudo = PG_ADM.pdTudo === b.dataset.pdTudo ? "" : b.dataset.pdTudo;
    pbPintar();
  });
  document.addEventListener("focusin", (ev) => ev.target.matches && ev.target.matches("[data-pn-fs]") && (PG_ADM.fs = Date.now()));
  document.addEventListener("change", (ev) => {
    if (!ev.target.matches || !ev.target.matches("[data-pn-fs]")) return;
    ev.target.blur();
    Object.assign(PG_FL, { k: ev.target.value, em: turnoAgora() });
    Object.assign(PG_CA, PG_CA_0);
    pbPintar();
  });
  function htmlPb() {
    fhBuscar(false); // conta os produtos que não mudaram, avisados na pesquisa (o quadro "Para resolver" saiu, pedido do Tálisson, 01/01)
    const id = turnoAgora();
    const det = (k, html) => (PG_ADM.ab === k ? `<div class="pb-det" id="pb-det">${html()}</div>` : "");
    const v = PG_ADM.vivo;
    const L = dLabel(id);
    const dia = (k) => `${dLabel(k).wd} ${dLabel(k).curto}`;
    const topo = pnTopo(L);
    if (!(S.usuario && S.usuario.admin)) return topo + htmlPbEquipe(id, det, v);
    // v2027.01.02g: o quadro soma o período escolhido. Uma linha por canal, com o faturamento e quantos pedidos saíram (Zé só concluídos, iFood sem os cancelados)
    const fl = pgFl(), q = pgSoma(fl), umDia = fl === "hoje" || fl === "ontem";
    const chegou = q.temZe || q.temIf || q.temLinx || q.ret.n + q.del.n > 0;
    const ped = (n) => (n === 1 ? "pedido" : "pedidos"), mil = (n) => n.toLocaleString("pt-BR"), num = (t) => brl(t).replace(/^R\$\s*/, "");
    const linhaC = (n, tem, x, falta) => [n, tem ? num(x.total) : "—", tem ? `${mil(x.n)} ${ped(x.n)}` : falta];
    const appFalta = PG_VD.falhou || PG_AP.falhou ? "não consegui ler" : "lendo";
    const zeTipos = q.temZe && q.ze.n ? `${mil(q.ze.n - q.ze.ret)} ${q.ze.n - q.ze.ret === 1 ? "entregue" : "entregues"}, ${mil(q.ze.ret)} ${q.ze.ret === 1 ? "retirada" : "retiradas"}` : ""; // v2027.01.02h, pedido do Tálisson
    const canal = [[...linhaC("Zé", q.temZe, q.ze, "sem pedidos"), "", zeTipos], linhaC("iFood", q.temIf, q.ifd, "sem pedidos"), linhaC("Retirada", q.temApp, q.ret, appFalta), linhaC("Delivery", q.temApp, q.del, appFalta), ...(q.temLinx ? [["Loja", num(q.loja), !umDia && q.semLinx ? `falta${q.semLinx > 1 ? "m" : ""} ${q.semLinx} ${q.semLinx > 1 ? "dias" : "dia"}` : ""]] : [])];
    const canc = q.canc.length ? ["Cancelados", num(pgTot(q.canc)), `${mil(q.canc.length)} ${ped(q.canc.length)}`, "ruim"] : null;
    const c = pgCaixaD(id);
    const n = c.sem.length;
    const ruimDif = c.dif != null && Math.abs(c.dif) > (S.cfg.tol || 0);
    const fechou = c.ant ? `fechou ${brl(c.ant.contado)} ${dia(c.ant.id)}` : "sem fechamento antes";
    const caixa = pnNum(pnAb("caixa"), "Caixa abriu", c.abriu == null ? "—" : brl(c.abriu), n ? `${fechou}, ${n === 1 ? "falta 1 dia" : `faltam ${n} dias`}` : ruimDif ? `${brl(Math.abs(c.dif))} a ${c.dif > 0 ? "mais" : "menos"} que fechou` : c.dif != null ? "igual ao que fechou" : fechou, n > 0 || ruimDif);
    const m = semMes() ? null : pgMesD(turnoHojeCal()), doMes = fl === "mes" || fl === "passado";
    const mes = !m || doMes ? "" : `<button class="pn-mes" type="button" ${pnAb("mes")}>${m.nome} <b>${num(m.total)}</b>, ${m.ant} ${m.antTotal == null ? "—" : num(m.antTotal)}</button>`;
    const tit = fl === "hoje" ? "Vendas de hoje" : fl === "ontem" ? `Vendas de ontem, ${dia("t-" + q.de)}` : fl === "semana" ? `Vendas da semana, desde ${dia("t-" + q.de)}` : `Vendas de ${PG_MESES[+q.de.slice(5, 7) - 1].toLowerCase()}`;
    const faixa = pnFaixa(pnAb(doMes ? "mes" : "vendas"), tit, chegou ? brl(q.total) : "—", chegou ? `${mil(q.n)} ${ped(q.n)}` : "ainda sem pedidos", mes, pnAb("vendas"), canal, false, pnFls(fl), canc);
    return `${topo}${faixa}${det("vendas", () => (umDia ? htmlPgHoje("t-" + q.de) : htmlPgPeriodo(fl, q)))}${det("canc", () => htmlPgCancelados(q))}${m ? det("mes", () => m.html) : ""}<div class="pd-g">${htmlPdZe(v)}${htmlPdNossos()}<div class="pn-tr">${caixa}${pnMoto(v)}${escalaHoje(pnAb("escala"))}</div></div>${det("caixa", () => htmlPgCaixa(id))}${det("vivo", htmlPgVivo)}${det("escala", escalaDetalhe)}
      <div class="pn-d">${pnMetas(v)}${pnDinheiro(id, htmlPbValor())}</div>${det("saidas", () => pnSaidas(id))}`;
  }
  // só troca o que está na tela quando mudou, e devolve o foco ao mesmo bloco
  function pbPintar() {
    const el = $("#pb");
    if (!el) return;
    if (document.activeElement && document.activeElement.matches("[data-pn-fs]") && Date.now() - PG_ADM.fs < 20000) return; // lista do período aberta no celular: redesenhar fecharia
    const novo = htmlPb();
    if (novo === PG_VD.topo) return;
    const f = document.activeElement;
    const i = f && el.contains(f) ? [...el.querySelectorAll("button")].indexOf(f) : -1;
    // quem está digitando na barra de pesquisa não perde o que escreveu
    const bq = $("#pb-q"), dig = bq && [bq.value, f === bq, bq.selectionStart, bq.selectionEnd];
    const mcX = [".ld-cts", ".ld-marcas"].map((c) => { const e = el.querySelector(c); return [c, e ? e.scrollLeft : 0]; });
    el.innerHTML = PG_VD.topo = novo;
    for (const [c, x] of mcX) if (x && el.querySelector(c)) el.querySelector(c).scrollLeft = x;
    if (dig && $("#pb-q")) {
      $("#pb-q").value = dig[0];
      if (dig[1]) { $("#pb-q").focus({ preventScroll: true }); $("#pb-q").setSelectionRange(dig[2], dig[3]); }
    }
    const b = i >= 0 && el.querySelectorAll("button")[i];
    if (b) b.focus({ preventScroll: true });
  }
  function htmlPainelAdm(dias) {
    setTimeout(pgBuscarVivo, 0);
    setTimeout(pgBuscarValor, 0);
    setTimeout(pgBuscarEst, 400); // depois do resto: a conta lê o catálogo inteiro
    const adm = !!(S.usuario && S.usuario.admin);
    PG_VD.html = adm ? htmlPgGrade(dias) : "";
    PG_VD.topo = htmlPb();
    return `<div class="pg pb-tela">
      ${htmlCxwFaixa()}
      <div class="pn" id="pb">${PG_VD.topo}</div>
      ${adm ? "" : htmlEquipeSangrias()}
      <div id="pg-grupos">${htmlPgGrupos()}</div>
      ${adm ? '<button class="pn-hist" type="button" data-pg-hist>Últimos 7 dias e sangrias da semana</button>' : ""}
      ${adm ? `<section class="pg-res" id="pg-res"${PG_ADM.hist ? "" : " hidden"}>
        <div class="pg-grade" id="pg-grade">${PG_VD.html}</div>
        <details class="pg-card pg-mais"${PG_ADM.sg ? " open" : ""}><summary>Sangrias do dia e da semana, com resumo para o WhatsApp</summary>${htmlSangriasSemana(dias.length ? dias[0].id : null)}</details>
      </section>` : ""}
    </div>`;
  }
  // botões dos grupos: saem do próprio menu, então respeitam o que cada pessoa pode ver
  const pgGrupos = () =>
    [...document.querySelectorAll("#menu .menu-g")]
      .map((g) => ({ nome: g.getAttribute("aria-label"), itens: [...g.querySelectorAll(".mi:not([hidden])")] }))
      .filter((g) => g.itens.some((el) => el.id !== "btn-pix")); // Contas a pagar tem botão próprio
  // telas que não estão no menu e continuam à mão aqui
  const pgExtras = (nome) => {
    const id = turnoAgora();
    const ult = Object.keys(S.turnos).sort().pop();
    const x = (attr, ic, tit) => `<button class="pg-gi" type="button" ${attr}><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg><span>${tit}</span></button>`;
    const adm = !!(S.usuario && S.usuario.admin);
    if (nome === "Caixa" && !adm) return x(`data-act="puxar-linx" data-t="${id}"`, IC_INI.lx, "Puxar do Linx") + x('data-act="abrir-caixa"', IC_ABR, "Abertura do caixa") + x(`data-act="copiar-resumo" data-t="${id}"`, IC_INI.wpp, "Mensagem do fechamento");
    if (nome === "Produtos no Zé e iFood") return x('data-act="desativado"', IC_DES, "Avisar produto desativado");
    if (nome === "Caixa") return x(`data-act="puxar-linx" data-t="${id}"`, IC_INI.lx, "Puxar do Linx") + x('data-ver="resumo"', IC_INI.res, "Resumo de hoje");
    if (nome === "Pedidos e entregas") return x('data-ver="pedidos"', IC_INI.ped, "Ver pedidos");
    if (nome === "Financeiro") return ult ? x(`data-act="copiar-resumo" data-semana="1" data-t="${ult}"`, IC_INI.wpp, "Resumo da semana") : "";
    if (nome === "Compras e estoque" && adm)
      return `<a class="pg-gi" href="https://inventario-sertao.nobrelar.workers.dev" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true">${IC_INI.inv}</svg><span>Inventário</span></a>`;
    return "";
  };
  // grupo com uma tela só abre direto; em Ajustes o botão Robôs entra um pouco depois, então ele sempre mostra a lista
  const pgDireto = (g) => g.itens.length === 1 && g.nome !== "Ajustes" && !pgExtras(g.nome);
  const PN_CASA = '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />';
  const PG_CURTO = { "Pedidos e entregas": "Pedidos", "Compras e estoque": "Compras", "Produtos no Zé e iFood": "Produtos" };
  function htmlPgGrupos() {
    const G = pgGrupos();
    const pix = $("#btn-pix .px-n");
    const svg = (el) => (el.querySelector("svg") || {}).outerHTML || "";
    const nome = (el) => esc((el.querySelector("b") || el).firstChild.textContent.trim());
    const ab = G.find((g) => g.nome === PG_ADM.grupo);
    const lista = ab ? `<div class="pg-gl" role="group" aria-label="${esc(ab.nome)}">${ab.itens.filter((el) => el.id !== "btn-pix").map((el) => `<button class="pg-gi" type="button" data-pg-mi="${el.id}">${svg(el)}<span>${nome(el)}</span></button>`).join("")}${pgExtras(ab.nome)}</div>` : "";
    // v2026.12.29g: Contas a pagar tem botão próprio (pedido do Tálisson), com o número de contas em aberto
    const bp = $("#btn-pix");
    const contas = !bp || bp.hidden ? "" : `<button class="pg-gb" type="button" data-pg-mi="btn-pix" aria-label="Contas a pagar"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9.5 8h5M9.5 12h5" /></svg><span class="px-n"${pix && !pix.hidden ? "" : " hidden"}>${pix ? esc(pix.textContent) : ""}</span></i><span>Contas a pagar</span></button>`;
    const antes = (G.find((g) => g.nome === "Financeiro") || G.find((g) => g.nome === "Compras e estoque") || {}).nome;
    // computador: menu fixo na esquerda, os grupos abrem ali mesmo. Celular: barra embaixo com o que mais se usa
    const cel = window.innerWidth <= 1000;
    const sv = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
    if (cel) {
      const ic = (id) => svg($("#" + id));
      return `${ab ? `<div class="pn-fecha" data-pn-fecha></div><div class="pn-folha">${lista}</div>` : ""}<nav class="pn-bar" aria-label="Principal"><button type="button" class="on" data-pn-inicio>${sv(PN_CASA)}Início</button><button type="button" data-pg-g="Caixa" aria-expanded="${!!ab}">${ic("btn-fechar-caixa")}Caixa</button><button type="button" class="pn-vd" data-vender>${sv('<path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" />')}Vender</button><button type="button" data-pg-mi="btn-mudar">${ic("btn-mudar")}Produtos</button><button type="button" data-pn-menu>${sv('<path d="M4 7h16M4 12h16M4 17h16" />')}Menu</button></nav>`;
    }
    const conta = PG_ADM.grupo === "conta";
    const mi = (id, tx) => { const el = $("#" + id); return el && !el.hidden ? `<button class="pg-gi" type="button" data-pg-mi="${id}"><span>${tx}</span></button>` : ""; };
    return `<nav class="pn-lado" aria-label="Menu"><button class="pn-logo" type="button" data-pn-inicio aria-label="sertão beer, ir para o início">sertão beer</button><button class="pg-gb on" type="button" data-pn-inicio><i>${sv(PN_CASA)}</i><span>Início</span></button>${G.map((g) => {
      return `${g.nome === antes ? contas : ""}<button class="pg-gb" type="button" data-pg-g="${esc(g.nome)}"${pgDireto(g) ? "" : ` aria-expanded="${g === ab}"`} aria-label="${esc(g.nome)}"><i>${svg(g.itens[g.nome === "Ajustes" ? g.itens.length - 1 : 0])}</i><span>${esc(PG_CURTO[g.nome] || g.nome)}</span></button>${g === ab ? lista : ""}`;
    }).join("")}<button class="pg-gb" type="button" data-pn-turnos><i>${sv('<rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 3v4M16 3v4M4 10h16" />')}</i><span>Turnos</span></button>${!(S.usuario && S.usuario.admin) ? "" : `<button class="pg-gb" type="button" data-pg-hist aria-expanded="${!!PG_ADM.hist}"><i>${sv('<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4M12 8v4.5l3 1.8" />')}</i><span>Histórico</span></button>`}<div class="pn-pe"><button class="pg-gb" type="button" data-app-cliente><i>${sv('<path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" />')}</i><span>App do cliente</span></button><button class="pg-gb" type="button" data-pg-g="conta" aria-expanded="${conta}"><i>${sv('<circle cx="12" cy="8" r="3.5" /><path d="M5 20c.6-4 3.3-6 7-6s6.4 2 7 6" />')}</i><span>${esc((S.usuario && S.usuario.nome) || "")}</span></button>${conta ? `<div class="pg-gl">${mi("btn-minha-senha", "Trocar minha senha")}${mi("btn-instalar", "Instalar aplicativo")}${mi("btn-sair", "Trocar usuário")}<small>${esc(($("#menu .versao") || {}).textContent || "")}</small></div>` : ""}</div></nav>`;
  }
  document.addEventListener("click", (ev) => {
    if (ev.target.closest && ev.target.closest("[data-pg-canc]")) return (PG_CA.mais += 30), pbPintar();
    const cc = ev.target.closest && ev.target.closest("[data-cc], [data-cc-ents]");
    if (cc) {
      if (cc.hasAttribute("data-cc-ents")) PG_CA.ents = !PG_CA.ents;
      else Object.assign(PG_CA, { f: PG_CA.f === cc.dataset.cc ? "" : cc.dataset.cc, mais: 30 });
      pbPintar();
      const t = PG_CA.f && cc.dataset.cc && $(".cc-l");
      if (t) t.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return;
    }
    const fl = ev.target.closest && ev.target.closest("[data-pn-fl]");
    if (fl) {
      Object.assign(PG_FL, { k: fl.dataset.pnFl, em: turnoAgora() });
      Object.assign(PG_CA, PG_CA_0);
      return pbPintar();
    }
    if (ev.target.closest && ev.target.closest("[data-pg-hist]")) {
      PG_ADM.hist = !PG_ADM.hist;
      PG_ADM.grupo = "";
      $("#pg-grupos").innerHTML = htmlPgGrupos();
      $("#pg-res").hidden = !PG_ADM.hist;
      $("[data-pg-hist]").focus({ preventScroll: true });
      if (PG_ADM.hist) $("#pg-res").scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    // v2026.12.30zp: no celular a pesquisa de produtos abre em tela cheia; Fechar limpa e volta ao início
    if (ev.target.closest && ev.target.closest("[data-pn-fx]")) {
      const q = $("#pb-q");
      LD.pbq = "";
      LD.conf = LD.busca = null;
      if (q) { q.value = ""; q.blur(); }
      return pbPintar();
    }
    // v2026.12.30zh: menu ao lado (computador) e barra de baixo (celular)
    const pn = ev.target.closest && ev.target.closest("[data-pn-inicio], [data-pn-menu], [data-pn-turnos], [data-pn-fecha], .pn-folha .pg-gi");
    if (pn) {
      if (pn.hasAttribute("data-pn-inicio")) return irInicio();
      if (pn.hasAttribute("data-pn-turnos")) return $("#aba-turnos").click();
      if (pn.hasAttribute("data-pn-menu")) setTimeout(() => $("#btn-menu").click(), 0);
      PG_ADM.grupo = "";
      setTimeout(() => $("#pg-grupos") && ($("#pg-grupos").innerHTML = htmlPgGrupos()), 0);
      if (!pn.matches(".pg-gi")) return;
    }
    const bl = ev.target.closest && ev.target.closest("[data-pb]");
    if (bl) {
      PG_ADM.ab = PG_ADM.ab === bl.dataset.pb ? "" : bl.dataset.pb;
      pbPintar();
      const d = $("#pb-det");
      if (d) d.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      return;
    }
    const g = ev.target.closest && ev.target.closest("[data-pg-g]");
    const m = ev.target.closest && ev.target.closest("[data-pg-mi]");
    if (m) {
      const el = document.getElementById(m.dataset.pgMi);
      if (el && !el.hidden) el.click();
    } else if (g) {
      const nome = g.dataset.pgG;
      const x = pgGrupos().find((y) => y.nome === nome);
      if (x && window.innerWidth > 1000 && pgDireto(x)) return x.itens[0].click();
      PG_ADM.grupo = PG_ADM.grupo === nome ? "" : nome;
      $("#pg-grupos").innerHTML = htmlPgGrupos();
      const f = [...document.querySelectorAll("[data-pg-g]")].find((y) => y.dataset.pgG === nome);
      if (f) f.focus({ preventScroll: true });
      const l = $(".pg-gl");
      if (l) l.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  });
  // girou a tela ou mudou o tamanho da janela: troca entre o menu ao lado e a barra de baixo
  matchMedia("(max-width: 1000px)").addEventListener("change", () => { if ($("#pg-grupos")) $("#pg-grupos").innerHTML = htmlPgGrupos(); pbPintar(); });
  // os cartões; quando chega leitura nova só esta parte é redesenhada
  function htmlPgGrade(dias) {
    const id = turnoAgora();
    dias = dias.map((d) => (d.id === id ? { ...d, v: { ...d.v, total: pgVendas(id).total } } : d));
    const soma = (f) => r2(dias.reduce((a, d) => a + f(d), 0));
    const semDest = soma((d) => (d.c.semDestino > 0 ? d.c.semDestino : 0));
    const mal = semDest > (S.cfg.tol || 0);
    const item = (rot, val, cls) => `<li class="${cls || ""}"><span>${rot}</span><b>${val}</b></li>`;
    return `        ${htmlPgDias(dias)}
        <section class="pg-card pg-din"><h3>Dinheiro que saiu do caixa</h3><p class="pg-nota">Soma dos últimos ${dias.length} dias.</p><ul>${item("Guardado no cofre", brl(soma((d) => d.s.cofre)))}${item("Despesas pagas", brl(soma((d) => d.s.gasto)))}${item("Sangria sem destino", brl(semDest), mal ? "bad" : "")}</ul><button class="btn small" type="button" data-act="sangrias">Ver sangrias e despesas</button></section>`;
  }
  const pgDias = (ids = Object.keys(S.turnos).sort().reverse()) =>
    ids.slice(0, 7).map((id) => {
      const t = S.turnos[id];
      const c = calc(t);
      return { id, t, c, v: vendasDia(c), p: pendencias(t, c), s: saidasPorTipo(c) };
    });
  function htmlPainel(ids) {
    const dias = pgDias(ids);
    return htmlPainelAdm(dias);
  }
  // dados do dia e da semana para a equipe: só vendas e formas de pagamento, sem as diferenças da conferência
  function htmlCaixaDados(id, t, c, soDia) {
    const barra = (nome, sub, v, tot) =>
      `<div class="r-linha"><div class="r-nome">${nome}${sub ? `<small>${sub}</small>` : ""}</div><div class="r-barra"><i style="--p:${tot > 0 && v > 0 ? Math.max(2, Math.round((v / tot) * 100)) : 0}%"></i></div><div class="r-v">${v == null ? "—" : brl(v)}</div></div>`;
    let hoje = '<p class="foot">Ainda não chegou nenhum pedido hoje.</p>';
    let pagou = '<p class="foot">Aparece quando os pedidos chegarem.</p>';
    if (c) {
      const v = vendasDia(c);
      const nIf = (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
      const nPed = c.tot.n + nIf;
      const Lx = quebraFormas(c.bal.vendas),
        If = quebraFormas(c.ifd.vendas);
      const online = r2(c.tot.online + If.online);
      const ticket = nPed ? r2((c.tot.total + c.iT.total) / nPed) : 0;
      hoje = `<div class="cx-num">${brl(v.total)}</div><p class="foot">${nPed} pedidos pelos apps${nPed ? ` · ticket médio ${brl(ticket)}` : ""}${v.temLinx ? "" : " · o balcão entra no fechamento"}</p>
        ${barra(`${selo("ze")}Zé Delivery`, `${c.tot.n} pedidos`, c.tot.total, v.total)}
        ${barra(`${selo("ifood")}iFood`, `${nIf} pedidos`, c.iT.total, v.total)}
        ${barra(`<span class="tile tile-loja"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v9h16v-9M3 10l2-5h14l2 5M3 10h18M9 19v-5h6v5"/></svg></span>Balcão`, v.temLinx ? "compras na loja" : "no fechamento", v.balcao, v.total)}`;
      const totP = r2(online + (v.temLinx ? Lx.cartao + Lx.pix + Lx.din + If.cartao + If.pix + If.din : c.tot.entrega));
      pagou = v.temLinx
        ? barra("Pago no app", "Zé e iFood", online, totP) + barra("Cartão", "", r2(Lx.cartao + If.cartao), totP) + barra("Pix", "", r2(Lx.pix + If.pix), totP) + barra("Dinheiro", "", r2(Lx.din + If.din), totP)
        : barra("Pago no app", "Zé e iFood", online, totP) + barra("Pago na entrega", "Zé: cartão, Pix ou dinheiro", c.tot.entrega, totP) + '<p class="foot">Cartão, Pix e dinheiro do balcão aparecem depois do cupom do Linx.</p>';
    }
    const ids = Object.keys(S.turnos).sort().reverse().slice(0, 7).reverse();
    const vals = ids.map((d) => ({ d, v: contaDe(S.turnos[d]).v.total }));
    const max = Math.max(...vals.map((x) => x.v), 1);
    const semana = vals.length
      ? `<div class="cx-semana">${vals
          .map(({ d, v }) => {
            const L = dLabel(d);
            return `<div class="cx-dia${d === id ? " hoje" : ""}"><span class="cx-dia-v">${v ? brl(v).replace("R$ ", "") : "—"}</span><span class="cx-dia-b"><i style="height:${v ? Math.max(3, Math.round((v / max) * 100)) : 0}%"></i></span><span class="cx-dia-l">${d === id ? "hoje" : L.wd}<small>${L.curto}</small></span></div>`;
          })
          .join("")}</div><p class="foot">Vendas de cada dia (Zé + iFood + balcão). Dias sem o fechamento do Linx aparecem sem o balcão.</p>`
      : '<p class="foot">Sem dias anteriores ainda.</p>';
    const dia = `<div class="cx-grid">
        <section class="cx-card"><h3>Vendas de hoje</h3>${hoje}</section>
        <section class="cx-card"><h3>Como os clientes pagaram</h3>${pagou}</section>
      </div>`;
    return soDia ? dia : `${dia}<section class="cx-card"><h3>Últimos 7 dias</h3>${semana}</section>`;
  }
  function htmlCaixa() {
    const id = turnoAgora();
    const t = S.turnos[id];
    const c = t ? calc(t) : null;
    const L = dLabel(id);
    const tol = S.cfg.tol || 0;
    const nZe = c ? c.tot.n : 0;
    const nIf = t ? (t.ifoodPedidos || []).filter((p) => !p.cancel).length : 0;
    const e = (t && t.entradas) || {};
    const saidas = c ? c.saidas || [] : [];
    const somaS = r2(saidas.reduce((a, x) => a + x.valor, 0));
    const linxOk = c && c.bT.n && c.linxZe != null && c.g.saldoInicial != null && c.g.sangria != null;
    const contou = c && c.g.contagem != null;
    const fora = (v) => v != null && Math.abs(v) > tol;
    const temDif = c && (fora(c.zeDif) || fora(c.balMaqDif) || fora(c.gDif) || (c.semDestino != null && Math.abs(c.semDestino) > tol));
    const fechado = t && t.status === "fechado";
    const estado = fechado ? ["ok", "Turno fechado"] : linxOk && contou ? (temDif ? ["bad", "Com diferença"] : ["ok", "Tudo certo"]) : ["pend", "Ainda não feito"];
    const ult = [t && t.importadoEm, e.ifood && e.ifood.recebidoEm].filter(Boolean).sort().pop();
    const ic = {
      rec: '<path d="M4 13h4l2 3h4l2-3h4" /><path d="M5.5 6.5 4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5l-1.5-6.5A2 2 0 0 0 16.6 5H7.4a2 2 0 0 0-1.9 1.5Z" />',
      sg: '<rect x="3" y="6" width="18" height="12" rx="2" /><path d="M12 9v6M9 12h6" />',
      fc: '<rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h5M9 16.5l2 2 4-4" />',
      lx: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" /><path d="M18 3v4h-4M6 21v-4h4" />',
    };
    const tile = (act, icone, tit, sub, extra, tid) =>
      `<button class="cx-tile ${extra || ""}" type="button" data-act="${act}"${tid ? ` data-t="${tid}"` : ""}><span class="cx-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${icone}</svg></span><b>${tit}</b><small>${sub}</small></button>`;
    const passo = (feito, txt, det) => `<li class="${feito ? "ok" : ""}"><span class="cx-check" aria-hidden="true">${feito ? "✓" : ""}</span><span>${txt}${det ? `<small>${det}</small>` : ""}</span></li>`;
    const noite = new Date().getHours() >= 20 || new Date().getHours() < (S.cfg.corte || 0);
    return `<div class="cx">
      <div class="cx-topo"><div><h2>Caixa de hoje</h2><p class="lead">${L.wd} ${L.curto} · Olá, ${esc((S.usuario && S.usuario.nome) || "")}.</p></div>
        <nav class="cx-nav" aria-label="Ver mais"><button class="btn small" type="button" data-ver="pedidos">Pedidos de hoje</button><button class="btn small" type="button" data-ver="dias">Todos os dias</button></nav></div>
      <div class="cx-tiles">
        ${tile("receber", ic.rec, "Receber pedidos", `Zé: ${nZe} · iFood: ${nIf}${ult ? ` · último às ${hhmm(ult)}` : ""}`)}
        ${tile("sangria-rapida", ic.sg, "Registrar sangria", saidas.length ? `Hoje: ${brl(somaS)} em ${saidas.length} ${saidas.length === 1 ? "saída" : "saídas"}` : "Cada dinheiro que sai da gaveta")}
        ${tile("fechar-caixa", ic.fc, "Fechar o turno", `<span class="r-st ${estado[0]}">${estado[1]}</span>`, noite && !fechado ? "destaque" : "")}
        ${tile("puxar-linx", ic.lx, "Puxar do Linx", e.linx && e.linx.lidoEm && !e.linx.semTurno ? `Lido às ${horaLinx(e.linx.lidoEm)} ✓` : "Depois de fechar o caixa no PDV", "", id)}
      </div>
      ${htmlCaixaDados(id, t, c)}
      <div class="cx-grid">
        <section class="cx-card"><h3>Andamento de hoje</h3><ol class="cx-passos">
          ${passo(nZe > 0, "Pedidos do Zé recebidos", nZe ? `${nZe} pedidos` : "use o Enviar ao caixa no portal do Zé")}
          ${passo(nIf > 0, "Pedidos do iFood recebidos", nIf ? `${nIf} pedidos` : "se teve iFood hoje, envie pelo Portal do Parceiro")}
          ${passo(saidas.length > 0 && !(c && c.semDestino != null && c.semDestino > tol), "Sangrias registradas", saidas.length ? `${saidas.length} ${saidas.length === 1 ? "saída" : "saídas"} · ${brl(somaS)}${c && c.semDestino > tol ? ` · faltam ${brl(c.semDestino)}` : ""}` : "nenhuma ainda")}
          ${passo(!!linxOk, "Cupom do Linx lançado", linxOk ? "" : "no fim do dia, em Fechar o turno")}
          ${passo(!!contou, "Gaveta contada", contou ? "" : "no fim do dia, em Fechar o turno")}
          ${passo(!!(linxOk && contou && !temDif) || fechado, "Tudo conferido", linxOk && contou && temDif ? "tem diferença: abra o Fechar o turno" : "")}
        </ol></section>
        <section class="cx-card"><h3>Saídas de hoje</h3>${
          saidas.length
            ? `<ul class="cx-saidas">${saidas
                .slice()
                .reverse()
                .map((x) => `<li><span><b>${esc(nomeCat(x.cat))}</b><small>${x.em ? hhmm(x.em) : ""}${x.por ? " · " + esc(x.por) : ""}${x.desc ? " · " + esc(x.desc) : ""}</small></span><span class="cx-v">${brl(x.valor)}${x.foto ? ` <button class="link" type="button" data-foto="${esc(x.foto)}">foto</button>` : ""}</span></li>`)
                .join("")}</ul>`
            : '<p class="foot">Nenhuma saída registrada hoje. Saiu dinheiro da gaveta? Clique em <b>Registrar sangria</b>.</p>'
        }</section>
      </div>
    </div>`;
  }

  /* ---------- modo simples da equipe do caixa: uma pergunta por tela ---------- */
  // Passos do fechamento na mesma ordem do cupom "Informações do caixa" do Linx.
  // caminho no Linx para fechar o turno (mostrado na tela do fechamento)
  const LINX_FECHAR = "no PDV, fechamento do caixa";
  const PASSOS_FC = [
    { k: "din", rot: "DINHEIRO", onde: "No cupom do Linx, em FORMAS DE PAGAMENTO, a linha <b>DINHEIRO</b>.", cam: ["balcao", "vendas", "din"] },
    { k: "cre", rot: "CRÉDITO", onde: "No cupom, a linha <b>CRÉDITO</b>.", cam: ["balcao", "vendas", "cre"] },
    { k: "deb", rot: "DÉBITO", onde: "No cupom, a linha <b>DÉBITO</b>.", cam: ["balcao", "vendas", "deb"] },
    { k: "pix", rot: "PIX", onde: "No cupom, a linha <b>PIX</b>.", cam: ["balcao", "vendas", "pix"] },
    { k: "ze", rot: "ZÉ DELIVERY", onde: "No cupom, a linha <b>ZÉ DELIVERY</b> (o valor em reais).", cam: ["balcao", "ze"] },
    { k: "troco", rot: "TROCO INICIAL", onde: "No cupom, em CAIXA → Entradas, a linha <b>Troco inicial</b>.", cam: ["gaveta", "saldoInicial"] },
    { k: "sang", rot: "SANGRIA", onde: "No cupom, em CAIXA → Saídas, a linha <b>Sangria dinheiro</b>.", cam: ["gaveta", "sangria"] },
    { k: "maqs", rot: "MAQUININHAS", maqs: true },
    { k: "loja", rot: "o TOTAL DO BALCÃO", onde: "O <b>total</b> do que foi vendido na loja, sem os pedidos do Zé.", cam: ["balcao", "loja", "total"] },
    { k: "gaveta", rot: "GAVETA", onde: "Conte as notas e as moedas da gaveta com calma. O site <b>não mostra</b> quanto deveria ter: digite só o que você contou. A 1ª contagem fica registrada.", cam: ["gaveta", "contagem"], gaveta: true },
  ];
  const lerCam = (t, cam) => cam.reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), (t && t.entradas) || {});
  // v2026.12.23d: fechar COM diferença. A diferença não trava mais o caixa: quem fecha toca num motivo (ou "Não sei"),
  // fica guardado quem/quando/quanto em entradas.difInformada e o administrador confere depois.
  const MOTIVOS_DIF = {
    gaveta: ["Troco errado", "Sangria não registrada", "Venda lançada em outra forma", "Abriu com valor diferente", "Não sei"],
    ze: ["Pedido não lançado no Linx", "Pedido lançado em outra forma", "iFood lançado como Zé", "Pedido cancelado ficou no Linx", "Não sei"],
    maq: ["Venda lançada em outra forma", "Faltou digitar uma maquininha", "Valor digitado errado", "Não sei"],
    balcao: ["iFood lançado como balcão", "Venda lançada em outra forma", "Valor digitado errado", "Não sei"],
  };
  const NOME_DIF = { gaveta: "Gaveta", ze: "Zé pago pelo app", maq: "Maquininhas", balcao: "Vendas do balcão" };
  const difInformada = (t, k, v) => {
    const x = (((t && t.entradas) || {}).difInformada || {})[k];
    // se o valor mudou (contou de novo, lançou o que faltava), o motivo antigo não vale mais
    return x && x.mot && v != null && Math.abs(x.v - v) < 0.01 ? x : null;
  };
  // diferenças do dia que pedem um motivo. Com o Linx de 2 dias juntos os números não são reais: não pergunta.
  function difsDoDia(t, c, comMaq) {
    const tol = S.cfg.tol || 0;
    if (linxDiaProblemas(t, c).length) return [];
    return [["gaveta", c.gDif], ["ze", c.tot.n ? c.zeDif : null], ["maq", comMaq ? c.balMaqDif : null], ["balcao", c.lojaDif]]
      .filter(([, v]) => v != null && Math.abs(v) > tol)
      .map(([k, v]) => ({ k, v, inf: difInformada(t, k, v) }));
  }
  const htmlMotivosDif = (d) =>
    `<div class="dif-mot"><p>O que aconteceu? <b>Toque em um:</b></p><div role="group" aria-label="Motivo: ${NOME_DIF[d.k]}">${MOTIVOS_DIF[d.k].map((m) => `<button type="button" data-difmot="${esc(m)}" data-k="${d.k}" aria-pressed="${!!(d.inf && d.inf.mot === m)}">${esc(m)}</button>`).join("")}</div></div>`;
  // "Fechar o turno" do administrador: em vez do aviso do navegador, a mesma tela de motivos
  function abrirFecharDif(id, falta) {
    fecharModal();
    S.fdif = { id, falta };
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal fs-modal";
    document.body.appendChild(div);
    desenhaFecharDif();
  }
  function desenhaFecharDif() {
    const { id, falta } = S.fdif;
    const t = S.turnos[id];
    const ds = difsDoDia(t, calc(t), true);
    $("#modal").innerHTML = `<div class="modal-box fs-box" role="dialog" aria-label="Fechar o turno" data-fdif="1"><div class="fs-fim"><h3 class="fs-tit">${ds.length ? "Fechar com diferença" : "Fechar o turno?"}</h3>
      ${ds.length ? '<p class="fs-txt">Pode fechar assim mesmo. O valor fica registrado e o resumo vai sozinho para os grupos.</p>' : ""}
      ${falta.length ? `<p class="fs-txt">⚠️ Atenção: ${esc(falta.join(", "))}.</p>` : ""}
      <ul class="fs-res">${ds.map((d) => `<li class="bad"><span class="fs-ic" aria-hidden="true">!</span><span><b>${NOME_DIF[d.k]}: ${d.v > 0 ? "sobrando" : "faltando"} ${brl(Math.abs(d.v))}</b>${htmlMotivosDif(d)}</span></li>`).join("")}</ul>
      <p class="fs-erro" id="fs-obs-erro" hidden></p>
      <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Voltar</button><button class="btn primary fs-btn" type="button" data-difok="1">Fechar o turno</button></div></div></div>`;
  }
  function faltaMotivo(ds) {
    const f = ds.filter((d) => !d.inf);
    const er = $("#fs-obs-erro");
    if (!f.length || !er) return false;
    er.hidden = false;
    er.textContent = `Toque em um motivo para: ${f.map((d) => NOME_DIF[d.k]).join(" e ")}. Se não souber, toque em "Não sei".`;
    er.scrollIntoView({ block: "center" });
    return true;
  }
  function cliqueDif(b) {
    const noFS = !b.closest("[data-fdif]");
    const id = noFS ? S.fs && S.fs.id : S.fdif && S.fdif.id;
    const t = S.turnos[id];
    if (!t) return;
    const ds = difsDoDia(t, calc(t), true);
    if (b.dataset.difok) {
      if (faltaMotivo(ds)) return;
      if (fecharTurno(id, true)) {
        fecharModal();
        render();
      }
      return;
    }
    const d = ds.find((x) => x.k === b.dataset.k);
    if (!d) return;
    if (noFS && $("#fs-obs")) S.fs.obs = $("#fs-obs").value;
    const y = ($("#modal .modal-box") || {}).scrollTop || 0;
    setEntradas(id, [[["difInformada", d.k], { v: d.v, mot: b.dataset.difmot, por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString() }]]);
    noFS ? desenhaFS() : desenhaFecharDif();
    if ($("#modal .modal-box")) $("#modal .modal-box").scrollTop = y;
  }
  // o que a equipe informou ao fechar, para o administrador aceitar (dá baixa) ou investigar
  function htmlDifInformada(t, c) {
    const ds = difsDoDia(t, c, true).filter((d) => d.inf);
    if (!ds.length) return "";
    const adm = S.usuario && S.usuario.admin;
    return `<div class="dif-inf"><p><b>Diferença informada no fechamento</b></p><ul>${ds
      .map((d) => `<li>${NOME_DIF[d.k]}: ${d.v > 0 ? "sobra" : "falta"} de <b>${brl(Math.abs(d.v))}</b>. ${esc(d.inf.por || "A equipe")} informou: <b>${esc(d.inf.mot)}</b>${adm && d.k !== "balcao" ? ` <button class="btn small" type="button" data-act="baixa-auto" data-k="${d.k}" data-motivo="${esc(`${d.inf.mot} (informado por ${d.inf.por || "equipe"})`)}">Aceitar e dar baixa</button>` : ""}</li>`)
      .join("")}</ul></div>`;
  }
  function abrirFechamentoSimples(i, outro) {
    fecharModal();
    const id = outro || turnoAgora();
    S.fs = { id, i: i == null ? 0 : i };
    // v23b: fechou só no dia seguinte? o site oferece o caixa de ontem primeiro
    const ao = idDiaAntes(id), to = S.turnos[ao];
    if (!outro && to && to.status !== "fechado" && (to.pedidos || []).length) S.fs.ontem = ao;
    garantirTurno(id).then(() => {
      S.sel = id;
      // se o Linx já foi puxado, os números do cupom já estão no site: só pergunta maquininhas e gaveta
      const t0 = S.turnos[id];
      const lido = !!(t0 && t0.entradas && t0.entradas.linx && t0.entradas.linx.lidoEm);
      S.fs.lido = lido && !t0.entradas.linx.semTurno;
      // v2026.12.21b: ordem do fechamento: 1) fechar no Linx e mandar o robô ler, 2) contar a gaveta às cegas, 3) maquininhas.
      // O cupom do Linx não é mais digitado (o robô traz); só se o robô falhar a pessoa escolhe "Digitar o cupom à mão".
      const g = PASSOS_FC.find((p) => p.gaveta), mq = PASSOS_FC.find((p) => p.maqs);
      S.fs.passos = [g, mq];
      // v23e: já contou a gaveta e o Linx já foi lido (saiu no meio): volta direto ao resultado
      if (i == null && !S.fs.ontem && S.fs.lido && t0.status !== "fechado" && lerCam(t0, ["gaveta", "contagem"]) != null) S.fs.i = S.fs.passos.length + 1;
      desenhaFS();
    });
  }
  function desenhaFS() {
    const { id, i } = S.fs;
    const t = S.turnos[id];
    if (!t) return;
    let m = $("#modal");
    if (!m) {
      m = document.createElement("div");
      m.id = "modal";
      m.className = "modal fs-modal";
      document.body.appendChild(m);
    }
    const PF = S.fs.passos || PASSOS_FC;
    const total = PF.length;
    const barra = (n) => `<div class="fs-prog" aria-label="Passo ${n} de ${total}"><i style="width:${Math.round((n / total) * 100)}%"></i></div><p class="fs-passo">Passo ${n} de ${total}</p>`;
    const nav = (prox, extra) =>
      `<div class="fs-nav"><button class="btn fs-btn" type="button" data-fs="voltar">‹ Voltar</button>${extra || ""}<button class="btn primary fs-btn" type="button" data-fs="${prox}">Próximo ›</button></div>`;
    let corpo = "";
    if (t.status === "fechado") {
      const on = S.fs.ontem;
      corpo = `<div class="fs-fim"><h3 class="fs-tit">✓ O turno de ${ddmm(id.slice(2))} já está fechado</h3><p class="fs-txt">Não precisa fazer mais nada.</p>
        ${on ? `<p class="fs-txt">⚠️ O turno de ${ddmm(on.slice(2))} ainda está aberto no site. <button class="btn small" type="button" data-fs="ontem">Fechar o de ${ddmm(on.slice(2))}</button></p>` : ""}
        <div class="fs-nav"><button class="btn fs-btn" type="button" data-fs="reabrir">Reabrir para corrigir</button><button class="btn primary fs-btn" type="button" data-act="fechar-modal">Pronto</button></div></div>`;
    } else if (i === 0) {
      const ontem = S.fs.ontem ? `<p class="fs-txt foot">⚠️ O turno de ${ddmm(S.fs.ontem.slice(2))} ainda não foi fechado no site. <button class="btn small" type="button" data-fs="ontem">Fechar o de ${ddmm(S.fs.ontem.slice(2))} primeiro</button></p>` : "";
      corpo = ontem + `<p class="fs-passo">Turno de ${ddmm(id.slice(2))}</p>`;
      corpo += S.fs.lido
        ? `<h3 class="fs-tit">Vamos fechar o turno</h3><p class="fs-txt">O caixa do Linx já foi lido. ✓</p><p class="fs-txt">Agora são <b>2 coisas</b>:</p><ul class="fs-lista"><li>contar o <b>dinheiro da gaveta</b>;</li><li>o <b>total de cada maquininha</b>.</li></ul>
          ${avisoZeAtrasado(t)}
          <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Agora não</button><button class="btn primary fs-btn" type="button" data-fs="prox">Começar ›</button></div>`
        : `<h3 class="fs-tit">Vamos fechar o turno</h3>
          <ol class="fs-lista fs-ordem"><li><b>Pare de vender</b> neste caixa.</li><li><b>Feche o caixa no PDV agora</b>.</li><li>Toque no botão abaixo: o robô lê o fechamento no Linx enquanto você conta a gaveta.</li></ol>
          ${avisoZeAtrasado(t)}
          <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Agora não</button><button class="btn primary fs-btn" type="button" data-fs="linx">Já fechei o caixa no PDV ›</button></div>`;
    } else if (i <= total) {
      const p = PF[i - 1];
      if (p.maqs) {
        const ms = maqs().filter((x) => x.ativo !== false);
        const vals = (t.entradas && t.entradas.balcao && t.entradas.balcao.maqs) || {};
        corpo = `${barra(i)}<h3 class="fs-tit">Quanto deu cada <b>MAQUININHA</b>?</h3>
          <p class="fs-onde">Digite o <b>total do dia</b> de cada maquininha Stone, inclusive as que ficaram com os motoboys. A que não foi usada: deixe em branco.</p>
          <div class="fs-maqs">${ms
            .map((x) => `<label class="fs-maq"><span>${esc(x.nome)}</span><input class="money fs-in" inputmode="decimal" data-fsmaq="${esc(x.id)}" value="${fmtIn(vals[x.id])}" placeholder="R$ 0,00"></label>`)
            .join("")}</div>
          <p class="fs-soma">Total das maquininhas: <b id="fs-soma">${brl(r2(ms.reduce((a, x) => a + (vals[x.id] || 0), 0)))}</b></p>
          ${nav("prox")}`;
      } else if (p.loja) {
        const vals = (t.entradas && t.entradas.balcao && t.entradas.balcao.loja) || {};
        corpo = `${barra(i)}<h3 class="fs-tit">Quanto deram as <b>VENDAS DO BALCÃO</b>?</h3>
          <p class="fs-onde">Só o que foi vendido <b>na loja</b>, sem os pedidos do Zé. Forma que não teve: deixe em branco.</p>
          <div class="fs-maqs">${LOJA.map(([k, n]) => `<label class="fs-maq"><span>${n}</span><input class="money fs-in" inputmode="decimal" data-fsloja="${k}" value="${fmtIn(vals[k])}" placeholder="R$ 0,00"></label>`).join("")}</div>
          <p class="fs-soma">Total do balcão: <b id="fs-soma-loja">${brl(r2(LOJA.reduce((a, [k]) => a + (vals[k] || 0), 0)))}</b></p>
          ${nav("prox")}`;
      } else {
        const v = lerCam(t, p.cam);
        corpo = `${barra(i)}<h3 class="fs-tit">${p.gaveta ? "Quanto dinheiro tem <b>na gaveta</b>?" : `Quanto deu <b>${p.rot}</b>?`}</h3>
          <p class="fs-onde">${p.onde}</p>
          <input id="fs-in" class="money fs-in fs-grande" inputmode="${p.inteiro ? "numeric" : "decimal"}" autocomplete="off" value="${v == null ? "" : p.inteiro ? v : fmtIn(v)}" placeholder="${p.inteiro ? "0" : "R$ 0,00"}">
          <p class="fs-erro" id="fs-erro" hidden></p>
          ${nav("prox", `<button class="btn fs-btn" type="button" data-fs="zero">${p.pular || (p.gaveta ? "Gaveta vazia" : "Não teve")}</button>`)}`;
      }
    } else {
      corpo = htmlResultadoFS(t);
    }
    m.innerHTML = `<div class="modal-box fs-box" role="dialog" aria-label="Fechar o turno">${corpo}</div>`;
    const inp = $("#fs-in") || $(".fs-in");
    if (inp) {
      inp.focus();
      inp.select && inp.select();
    }
  }
  // a sangria aberta de dentro do fechamento devolve a pessoa ao mesmo ponto
  function voltaFS() {
    const f = S.fsVolta;
    S.fsVolta = null;
    if (!f) return;
    S.fs = f;
    desenhaFS();
  }
  function htmlResultadoFS(t) {
    const e0 = t.entradas || {};
    const lx0 = e0.linx || {};
    const rodando = S.pl && S.pl.fase === "rodando" && S.pl.id === S.fs.id;
    const lidoDepois = lx0.lidoEm && (!S.fs.esperaLinx || Date.parse(lx0.lidoEm) >= S.fs.esperaLinx - 60000);
    // v23c: o robô falhou (não é culpa da equipe): avisa e deixa tentar de novo
    const pl = S.pl && S.pl.id === S.fs.id ? S.pl : null;
    const falhou = pl && !lidoDepois && (pl.fase === "erro" || pl.fase === "fim");
    if (falhou) {
      return `<div class="fs-fim"><h3 class="fs-tit">⚠️ O robô não conseguiu ler o Linx</h3><p class="fs-txt">Foi um <b>erro do robô</b>, não da loja. O que você digitou (gaveta e maquininhas) já está salvo.</p>
        ${pl.erro ? `<p class="fs-txt foot">Detalhe: ${esc(pl.erro)}</p>` : ""}
        <p class="fs-txt">Toque em <b>Tentar de novo</b>. Se falhar outra vez, avise o administrador.</p>
        <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Fechar e voltar depois</button><button class="btn primary fs-btn" type="button" data-fs="linx">Tentar de novo</button></div></div>`;
    }
    if (!S.fs.manual && (rodando || (S.fs.esperaLinx && !lidoDepois))) {
      return `<div class="fs-fim"><h3 class="fs-tit">Lendo o Linx… ⏳</h3><p class="fs-txt">O robô está lendo o Linx, o Zé e o iFood ao mesmo tempo. Esta tela muda sozinha quando terminar.</p><div id="pl-mini">${rodando ? plAndando() : ""}</div>
        <div class="fs-nav"><button class="btn fs-btn" type="button" data-fs="voltar">‹ Voltar</button><button class="btn fs-btn" type="button" data-act="fechar-modal">Fechar e voltar depois</button></div></div>`;
    }
    if (!S.fs.manual && lx0.semTurno) {
      return `<div class="fs-fim"><h3 class="fs-tit">⛔ O caixa ainda não está fechado no PDV</h3><p class="fs-txt">O robô não achou no Linx o caixa de hoje <b>fechado</b>. Sem isso, nenhuma conta bate.</p>
        <ol class="fs-lista"><li>Feche o caixa no PDV. Se já fechou, espere 1 minuto (o PDV demora um pouco para mandar ao Linx).</li><li>Toque em <b>Tentar de novo</b>.</li></ol>
        <p class="fs-txt foot">O que você digitou (gaveta e maquininhas) já está salvo.</p>
        <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Fechar e voltar depois</button><button class="btn primary fs-btn" type="button" data-fs="linx">Tentar de novo</button></div></div>`;
    }
    const c = calc(t);
    const tol = S.cfg.tol || 0;
    const ok = (v) => v != null && Math.abs(v) <= tol;
    const item = (bom, tit, txt, acao) => `<li class="${bom ? "ok" : "bad"}"><span class="fs-ic" aria-hidden="true">${bom ? "✓" : "!"}</span><span><b>${tit}</b>${txt ? `<small>${txt}</small>` : ""}${acao || ""}</span></li>`;
    const lst = [];
    const difs = difsDoDia(t, c, false);
    const mot = (k) => { const d = difs.find((x) => x.k === k); return d ? htmlMotivosDif(d) : ""; };
    const lxd = linxDiaProblemas(t, c);
    if (lxd.length || (t.entradas || {}).linxJunto) lst.push(`<li class="${lxd.length ? "bad" : "ok"}" style="display:block">${htmlLinxDia(t, c, false)}</li>`);
    for (const a of auditar(S.fs.id)) if (a.st === "ruim" && a.q !== "Linx") lst.push(item(false, `${a.q}: não puxou tudo`, esc(a.txt), '<button class="btn small" type="button" data-fs="linx">Puxar de novo</button>'));
    const za = zeAtrasado(t);
    if (za)
      lst.push(item(false, "Pedidos do Zé: receba de novo", `${za.nunca ? "Ainda não foram recebidos." : `Recebidos às ${hhmm(za.em)}.`} Assim os pedidos cancelados saem da conta.`, '<button class="btn small" type="button" data-act="receber">Receber pedidos agora</button>'));
    if (c.gDif != null)
      lst.push(
        ok(c.gDif)
          ? item(true, "Dinheiro da gaveta: certo")
          : item(false, `Dinheiro da gaveta: ${c.gDif > 0 ? "sobrando" : "faltando"} ${brl(Math.abs(c.gDif))}`, causaProvavel("gaveta", c.gDif, t, c), `${mot("gaveta")}<button class="btn small" type="button" data-fs="ir" data-i="${(S.fs.passos || PASSOS_FC).findIndex((p) => p.gaveta) + 1}">Contar de novo</button>`),
      );
    // v2026.12.21b: a equipe só informa as maquininhas (o site não diz se bateu: quem confere é o administrador)
    if (c.balStone != null) lst.push(item(true, `Maquininhas: total ${brl(c.balStone)}`));
    if (c.linxZe != null) {
      if (!c.tot.n)
        lst.push(item(false, "Zé: os pedidos não foram recebidos", "Sem os pedidos do Zé o site não confere a linha Zé Delivery do Linx.", '<button class="btn small" type="button" data-act="receber">Receber pedidos agora</button>'));
      else if (ok(c.zeDif)) lst.push(item(true, "Zé pago pelo app: certo", c.zeBaixa && c.zeBaixa.motivo ? "Baixa dada · " + esc(c.zeBaixa.motivo) : ""));
      else
        lst.push(
          item(
            false,
            `Zé pago pelo app: ${c.zeDif < 0 ? "faltam" : "sobram"} ${brl(Math.abs(c.zeDif))} no Linx`,
            c.zeDif < 0
              ? "O Linx tem MENOS na forma Zé Delivery do que os pedidos pagos no app. Algum pedido não foi lançado no Linx, ou foi lançado como dinheiro, cartão ou Pix. Compare a lista abaixo com o Linx, lance o que faltar e aperte Puxar do Linx de novo."
              : "O Linx tem MAIS na forma Zé Delivery do que os pedidos pagos no app: pedido lançado duas vezes, venda do balcão finalizada como Zé, ou pedido cancelado que ficou no Linx.",
            mot("ze") + (htmlMotivoAchado(t, c, "ze", false) || htmlMotivosLinx(t, c) || "") + (diagnosticoZe(t, c) ? `<details class="diag-ze"><summary>Ver mais pistas</summary>${diagnosticoZe(t, c)}</details>` : ""),
          ),
        );
    }
    if (difs.some((d) => d.k === "balcao")) lst.push(item(false, `Vendas do balcão: digitado ${c.lojaDif > 0 ? "a mais" : "a menos"} ${brl(Math.abs(c.lojaDif))}`, `Digitado ${brl(c.loja.total)}, pelo Linx ${brl(c.lojaLinx)}. Não muda o dinheiro da gaveta.`, mot("balcao")));
    const sd = c.semDestino;
    if (c.g.sangria != null)
      lst.push(
        sd == null || Math.abs(sd) <= tol
          ? item(true, "Sangrias: todas registradas")
          : sd > 0
            ? item(false, `Sangrias: faltam ${brl(sd)} sem destino`, "Registre para onde foi esse dinheiro.", '<button class="btn small" type="button" data-act="sangria-rapida">Registrar sangria</button>')
            : item(false, "Sangrias: registradas a mais que no Linx", "Confira se alguma sangria foi registrada duas vezes."),
      );
    const tudo = lst.length && !lst.some((x) => x.startsWith('<li class="bad"'));
    const e = t.entradas || {};
    return `<div class="fs-fim">
      <h3 class="fs-tit">${tudo ? "Tudo certo! ✓" : "Pode fechar com diferença"}</h3>
      <p class="fs-txt">${tudo ? "Pode fechar. O resumo do dia vai sozinho para os grupos do WhatsApp." : "A diferença não impede fechar. " + (difs.length ? "Toque no motivo de cada uma; se não souber, toque em <b>Não sei</b>. " : "") + "O resumo vai sozinho para os grupos e o administrador confere depois."}</p>
      <ul class="fs-res">${lst.join("")}</ul>
      ${tudo ? "" : `<label class="fs-obs"><span>Quer explicar melhor? <span class="opc">(opcional)</span></span><textarea id="fs-obs" rows="3" maxlength="5000" placeholder="Ex.: procurei no Linx e faltou lançar 2 pedidos do Zé das 23h">${esc(S.fs.obs != null ? S.fs.obs : e.obs || "")}</textarea></label><p class="fs-erro" id="fs-obs-erro" hidden></p>`}
      <div class="fs-nav"><button class="btn fs-btn" type="button" data-fs="voltar">‹ Voltar</button><button class="btn primary fs-btn" type="button" data-fs="concluir">${tudo ? "Fechar o turno" : "Fechar com diferença"}</button></div>
    </div>`;
  }
  // salva o valor da tela atual e avança
  function salvaFS(acao) {
    const { id, i } = S.fs;
    const p = (S.fs.passos || PASSOS_FC)[i - 1];
    if (acao === "prox" && p && !p.maqs && !p.loja) {
      const inp = $("#fs-in");
      const txt = (inp.value || "").trim();
      if (!txt) {
        const er = $("#fs-erro");
        er.hidden = false;
        er.textContent = `Digite o valor ou toque em "${p.pular || (p.gaveta ? "Gaveta vazia" : "Não teve")}".`;
        inp.focus();
        return false;
      }
      const v = p.inteiro ? parseInt(txt.replace(/\D/g, ""), 10) : parseMoney(txt);
      if (v == null || isNaN(v) || v < 0) {
        const er = $("#fs-erro");
        er.hidden = false;
        er.textContent = "Esse valor não parece certo. Digite só números, por exemplo 655,77.";
        inp.focus();
        return false;
      }
      const muda = [[p.cam, v]];
      // v2026.12.21b: a 1ª contagem da gaveta fica guardada (recontar não apaga o que foi contado primeiro)
      if (p.gaveta && lerCam(S.turnos[id], ["gaveta", "contagem1"]) == null) muda.push([["gaveta", "contagem1"], v], [["gaveta", "contagem1Em"], new Date().toISOString()]);
      setEntradas(id, muda);
    }
    if (acao === "zero" && p) setEntradas(id, [[p.cam, p.pular ? null : 0]]);
    if (p && p.loja) {
      const muda = [...document.querySelectorAll("[data-fsloja]")].map((el) => [["balcao", "loja", el.dataset.fsloja], el.value.trim() ? parseMoney(el.value) : null]);
      if (muda.length) setEntradas(id, muda);
    }
    if (p && p.maqs) {
      const muda = [...document.querySelectorAll("[data-fsmaq]")].map((el) => [["balcao", "maqs", el.dataset.fsmaq], el.value.trim() ? parseMoney(el.value) : null]);
      if (muda.length) setEntradas(id, muda);
    }
    return true;
  }
  async function cliqueFS(b) {
    const a = b.dataset.fs;
    if (a === "ontem") return abrirFechamentoSimples(0, S.fs.ontem);
    if (a === "reabrir") {
      const id = S.fs.id;
      const patch = { status: "aberto" };
      S.turnos[id] = Object.assign({}, S.turnos[id], patch);
      write(id, () => api("PATCH", "/api/turnos/" + id, patch));
      render();
      return abrirFechamentoSimples(null, id);
    }
    if (a === "linx") {
      // manda o robô ler o Linx (em segundo plano) e segue para a gaveta
      S.pl = { id: S.fs.id, dia: S.fs.id.slice(2), fase: "confirma", doFS: true };
      plIniciar();
      S.fs.esperaLinx = Date.now();
      if (S.fs.i === 0) S.fs.i = 1;
      return desenhaFS();
    }
    if (a === "manual") {
      S.fs.manual = true;
      S.fs.passos = PASSOS_FC.filter((p) => !p.gaveta && !p.maqs).concat(S.fs.passos);
      S.fs.i = 1;
      return desenhaFS();
    }
    if (a === "voltar") {
      S.fs.i = S.fs.reconta ? (S.fs.passos || PASSOS_FC).length + 1 : Math.max(0, S.fs.i - 1);
      S.fs.reconta = false;
      return desenhaFS();
    }
    if (a === "ir") {
      S.fs.i = +b.dataset.i;
      S.fs.reconta = true;
      return desenhaFS();
    }
    if (a === "concluir") {
      const t = S.turnos[S.fs.id];
      const obs = $("#fs-obs");
      // v23d: com diferença só pede um toque no motivo (o texto é opcional)
      if (t && faltaMotivo(difsDoDia(t, calc(t), false))) return;
      const cc = t ? calc(t) : null;
      const tolC = S.cfg.tol || 0;
      const pend = cc ? [["gaveta", cc.gDif], ["ze", cc.tot.n ? cc.zeDif : null]].filter(([, v]) => v != null && Math.abs(v) > tolC).map(([k, v]) => ({ k, v, mot: (difInformada(t, k, v) || {}).mot || null })) : [];
      const mud = [[["caixaFechadoPor"], { por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString(), pend }]];
      if (obs) mud.push([["obs"], obs.value.trim().slice(0, 5000)]);
      if (t) setEntradas(S.fs.id, mud);
      // v23e: um botão só: fecha o dia e manda o resumo nos grupos no mesmo toque
      if (!t || !fecharTurno(S.fs.id, true)) return;
      S.fs = null;
      fecharModal();
      render();
      return;
    }
    if (!salvaFS(a)) return;
    S.fs.i = S.fs.reconta ? (S.fs.passos || PASSOS_FC).length + 1 : S.fs.i + 1;
    S.fs.reconta = false;
    desenhaFS();
  }
  // sangria em tela simples: tipo em botões grandes, valor, detalhes opcionais
  function abrirSangriaSimples() {
    fecharModal();
    const id = S.fsVolta ? S.fsVolta.id : turnoAgora();
    S.fcAlvo = id;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal fs-modal";
    div.innerHTML = `<form class="modal-box fs-box" id="f-sr" autocomplete="off">
      <h3 class="fs-tit">Registrar sangria</h3>
      <p class="fs-onde">Para onde foi o dinheiro?</p>
      <input type="hidden" id="sr-cat" value="">
      <div class="fs-tipos">${CAT_SAIDA.map(([k, n]) => `<button class="fs-tipo" type="button" data-srcat="${k}">${esc(n)}</button>`).join("")}</div>
      <p class="fs-onde">Quanto?</p>
      <input id="sr-valor" class="money fs-in fs-grande" inputmode="decimal" placeholder="R$ 0,00">
      <label class="fs-campo"><span class="fs-rot">Quem pegou o dinheiro</span><input id="sr-rec" maxlength="60" placeholder="Nome da pessoa"></label>
      <label class="fs-campo"><span class="fs-rot">Motivo</span><input id="sr-desc" maxlength="300" placeholder="Ex.: pagamento do motoboy Raimundo, compra de gelo"></label>
      <label class="fs-campo"><span class="fs-rot">Nº do comprovante</span><input id="sr-doc" maxlength="60" placeholder="Nº da sangria no Linx ou do recibo"></label>
      <label class="fs-campo"><span class="fs-rot">Foto do recibo <span class="opc">(opcional)</span></span><input type="file" id="sr-foto" accept="image/*" capture="environment"></label>
      <p class="fs-erro" id="sr-erro" hidden></p>
      <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary fs-btn" type="button" data-act="add-saida" data-pre="sr">Registrar</button></div>
    </form>`;
    document.body.appendChild(div);
    garantirTurno(id).then(render);
  }
  function htmlCaixaSimples() {
    const id = turnoAgora();
    const t = S.turnos[id];
    const c = t ? calc(t) : null;
    const L = dLabel(id);
    const e = (t && t.entradas) || {};
    const nZe = c ? c.tot.n : 0;
    const nIf = t ? (t.ifoodPedidos || []).filter((p) => !p.cancel).length : 0;
    const ult = [t && t.importadoEm, e.ifood && e.ifood.recebidoEm].filter(Boolean).sort().pop();
    const saidas = c ? c.saidas || [] : [];
    const somaS = r2(saidas.reduce((a, x) => a + x.valor, 0));
    const feito = t && t.status === "fechado" ? e.caixaFechadoPor : null;
    const fechado = t && t.status === "fechado";
    const noite = new Date().getHours() >= 20 || new Date().getHours() < (S.cfg.corte || 0);
    const IC = {
      rec: '<path d="M4 13h4l2 3h4l2-3h4" /><path d="M5.5 6.5 4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5l-1.5-6.5A2 2 0 0 0 16.6 5H7.4a2 2 0 0 0-1.9 1.5Z" />',
      ped: '<path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1.2" /><circle cx="4" cy="12" r="1.2" /><circle cx="4" cy="18" r="1.2" />',
      sg: '<rect x="3" y="6" width="18" height="12" rx="2" /><path d="M12 9v6M9 12h6" />',
      fc: '<rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h5M9 16.5l2 2 4-4" />',
      lx: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" /><path d="M18 3v4h-4M6 21v-4h4" />',
    };
    const subLx = e.linx && e.linx.lidoEm && !e.linx.semTurno ? `Linx lido às ${horaLinx(e.linx.lidoEm)} ✓ · aperte de novo se mudou algo` : "Depois de fechar o caixa no PDV, aperte aqui";
    const card = (attr, n, ic, tit, sub, cls) =>
      `<button class="sx-card ${cls || ""}" type="button" ${attr}><span class="sx-n">${n}</span><span class="sx-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg></span><b>${tit}</b><small>${sub}</small></button>`;
    const subRec = nZe || nIf ? `Zé: ${nZe} · iFood: ${nIf}${ult ? ` · último às ${hhmm(ult)}` : ""}` : "Nenhum pedido recebido hoje";
    const faltaSg = !fechado && !!(c && c.semDestino != null && c.semDestino > (S.cfg.tol || 0) && e.linx && (e.linx.sangrias || []).length);
    const difsAg = c ? difsDoDia(t, c, false) : [];
    const difAgora = difsAg.some((d) => !d.inf);
    const subFc = fechado ? "Turno fechado ✓" : feito ? (difAgora ? `⚠️ Feito por ${esc(feito.por || "")} às ${hhmm(feito.em)}, falta dizer o motivo da diferença` : `Feito por ${esc(feito.por || "")} às ${hhmm(feito.em)}${difsAg.length ? ", com diferença" : ""} ✓`) : noite ? "Hora de fechar: primeiro o caixa no PDV" : "No fim do dia, depois de fechar o caixa no PDV";
    // v2026.12.17b: abertura do caixa e envio da mensagem do fechamento no grupo
    const idAb = turnoHojeCal();
    const abEnv = S.cxw && S.cxw.envios && S.cxw.envios[idAb + "|abertura"];
    const abCx = abEnv || ((S.turnos[idAb] || {}).entradas || {}).abertura;
    const hAbre = CX_ABRE_H[new Date().getDay()];
    const subAbr = abEnv ? `Enviada no grupo às ${hhmm(abEnv.em)} ✓` : new Date().getHours() < hAbre ? `Sai sozinha às ${hAbre}h no grupo CAIXA` : "Vai sozinha para o grupo CAIXA";
    const envFech = S.cxw && S.cxw.envios && S.cxw.envios[id + "|fechamento"];
    const subMsgCx = envFech ? `Enviada no grupo às ${hhmm(envFech.em)} ✓` : "Sai sozinha ao fechar o turno";
    return `<div class="sx">
      <div class="sx-topo"><h2>Olá, ${esc((S.usuario && S.usuario.nome) || "")}</h2><p class="lead">Caixa de ${L.wd} ${L.curto}</p></div>
      ${htmlFaltaFaixa()}
      ${htmlCxwFaixa()}
      <div class="sx-grade">
        ${card('data-act="abrir-caixa"', 1, IC_ABR, "Abertura do caixa", subAbr, abCx ? "feito" : "")}
        ${card('data-act="receber"', 2, IC.rec, "Receber pedidos", subRec, !nZe ? "chama" : "")}
        ${card(`data-act="puxar-linx" data-t="${id}"`, 3, IC.lx, "Puxar do Linx", faltaSg ? "Agora lance as sangrias aqui embaixo ↓" : e.linx && e.linx.lidoEm && !e.linx.semTurno ? subLx : "Depois de fechar o caixa no PDV", e.linx && e.linx.lidoEm && !e.linx.semTurno && !faltaSg ? "feito" : noite || faltaSg ? "destaque" : "")}
        ${card('data-act="fechar-caixa"', 4, IC.fc, "Fechar o turno", fechado || feito ? subFc : "Só as maquininhas e a gaveta", feito && !fechado && difAgora ? "destaque" : fechado || feito ? "feito" : noite && e.linx && e.linx.lidoEm && !e.linx.semTurno && !faltaSg ? "destaque" : "")}
        ${card(`data-act="copiar-resumo" data-t="${id}"`, 5, IC_INI.wpp, "Mensagem do fechamento", subMsgCx, feito && !fechado && !faltaSg ? "destaque" : "")}
        ${card('data-act="desativado"', 6, IC_DES, "Avisar produto desativado", "Mensagem pronta para o grupo DESATIVADOS", "meio")}
        ${card('data-act="nota-foto"', 7, IC_INI.nf, "Notas fiscais", "Ver se as notas do grupo já foram lançadas", "meio")}
        ${card('data-act="vasilhames"', 8, IC_VAS, "Vasilhames", "Caixas e cascos devendo", "meio")}
        ${card('data-act="pix"', "R$", IC_PIX, "Contas a pagar", pixCartao().sub, "meio " + pixCartao().cls)}
        ${card('data-ver="pedidos"', 9, IC.ped, "Ver pedidos", nZe || nIf ? `${nZe + nIf} pedidos hoje` : "Aparecem depois de receber", "meio")}
        ${card('data-act="produtos"', 10, IC_INI.prod, "Status dos produtos", "Zé × iFood: mensagem e planilha", "meio")}
      </div>
      ${faltaSg ? `<section class="cx-card"><h3>Sangrias do Linx: confira e aperte Lançar</h3>${htmlLinxSangrias(e, saidas, false, id)}</section>` : ""}
      <h3 class="sx-sec">Resumo de hoje</h3>
      ${htmlCaixaDados(id, t, c, true)}
      <section class="cx-card"><h3>Sangrias de hoje</h3>${
        saidas.length
          ? `<ul class="cx-saidas">${saidas
              .slice()
              .reverse()
              .map((x) => `<li><span><b>${esc(nomeCat(x.cat))}</b><small>${x.em ? hhmm(x.em) : ""}${x.por ? " · " + esc(x.por) : ""}${x.desc ? " · " + esc(x.desc) : ""}</small></span><span class="cx-v">${brl(x.valor)}</span></li>`)
              .join("")}</ul><p class="foot">Total: <b>${brl(somaS)}</b></p>`
          : '<p class="foot">Nenhuma sangria registrada hoje.</p>'
      }</section>
      <p class="sx-links"><button class="link" type="button" data-ver="dias">Ver dias anteriores</button></p>
    </div>`;
  }

  /* ---------- fechar o turno (passo a passo) e sangria rápida ---------- */
  const isoLocal = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:00`;
  // A loja abre às 10h e fecha à meia-noite (fim de semana até 1h/1h30). Depois do corte da madrugada e
  // antes da abertura não existe turno de hoje: o turno "de agora" ainda é o de ontem (o que falta fechar).
  const ABERTURA = 10;
  const turnoAgora = () => {
    const d = new Date();
    if (d.getHours() >= S.cfg.corte && d.getHours() < ABERTURA) {
      d.setDate(d.getDate() - 1);
      d.setHours(12, 0, 0, 0);
    }
    return turnoDe(isoLocal(d));
  };
  const diaAntes = (id) => {
    const [y, m, dd] = id.slice(2).split("-").map(Number);
    const p = new Date(y, m - 1, dd - 1);
    return `t-${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, "0")}-${String(p.getDate()).padStart(2, "0")}`;
  };
  async function garantirTurno(id) {
    if (S.turnos[id]) return;
    const body = { data: id.slice(2), pedidos: [], arquivo: null, importadoEm: null, status: "aberto", entradas: { entregadores: {}, gaveta: {} } };
    S.turnos[id] = body;
    await write(id, () => api("PUT", "/api/turnos/" + id, Object.assign({ manual: { acao: "abriu turno" } }, body)));
  }
  function opcoesTurno(sel) {
    const agora = turnoAgora();
    const ids = [...new Set([agora, ...Object.keys(S.turnos).filter((id) => S.turnos[id].status !== "fechado")])].sort().reverse().slice(0, 8);
    return ids.map((id) => `<option value="${id}" ${id === sel ? "selected" : ""}>${dLabel(id).wd} ${dLabel(id).curto}${id === agora ? " (agora)" : ""}</option>`).join("");
  }
  function chip(cls, txt) {
    return `<span class="r-st ${cls}">${txt}</span>`;
  }
  function chipDif(v, falta) {
    if (v == null) return chip("pend", falta);
    return Math.abs(v) <= (S.cfg.tol || 0) ? chip("ok", "OK") : chip("bad", dtxt(v));
  }
  // pedidos do Zé recebidos há muito tempo: um cancelamento feito depois disso ainda não chegou ao site
  const ZE_VELHO_MIN = 30;
  function zeAtrasado(t) {
    if (!t) return null;
    const temZe = (t.pedidos || []).length || (t.entradas && t.entradas.balcao && t.entradas.balcao.ze > 0);
    if (!temZe) return null;
    if (!t.importadoEm) return { nunca: true };
    const min = Math.round((Date.now() - new Date(t.importadoEm).getTime()) / 60000);
    return min > ZE_VELHO_MIN ? { min, em: t.importadoEm } : null;
  }
  const avisoZeAtrasado = (t) => {
    const a = zeAtrasado(t);
    if (!a) return "";
    return `<div class="fs-alerta"><b>Receba os pedidos do Zé de novo antes de fechar.</b><span>${a.nunca ? "Os pedidos do Zé ainda não foram recebidos." : `Os pedidos foram recebidos às ${hhmm(a.em)}.`} Pedido cancelado depois disso ainda aparece como entregue e atrapalha a conta.</span><button class="btn small primary" type="button" data-act="receber">Receber pedidos agora</button></div>`;
  };
  const horaLinx = (s) => String(s || "").slice(11, 16); // o servidor grava o horário de Brasília já pronto
  const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "");
  async function abrirFechamento(id) {
    fecharModal();
    if (!id) {
      const agora = turnoAgora();
      id = S.turnos[agora] || !(S.sel && S.turnos[S.sel] && S.turnos[S.sel].status !== "fechado") ? agora : S.sel;
    }
    await garantirTurno(id);
    S.fcAlvo = id;
    S.sel = id;
    S.aba = "resumo";
    render();
    const t = S.turnos[id];
    if (t.status === "fechado") {
      msg(`O turno de ${dLabel(id).curto} já está fechado. Para mudar algo, toque em Reabrir o turno.`, "info");
      return;
    }
    const c = calc(t);
    const g = c.g;
    const campo = (attr, idc, label, val) =>
      `<div class="field"><label for="${idc}">${label}</label><input class="money" inputmode="decimal" id="${idc}" ${attr} value="${fmtIn(val)}" placeholder="R$"></div>`;
    const principais = ["din", "cre", "deb", "pix"];
    const fs = formas().filter((f) => f.tipo !== "online" && (f.ativo !== false || (c.bal.vendas || {})[f.id] != null) && usaForma(f, c.bal.vendas));
    const cf = (f) => campo(`data-bal="${esc(f.id)}"`, "fc-bal-" + esc(f.id), esc(f.id === "pix" ? "Pix" : f.nome), (c.bal.vendas || {})[f.id]);
    const outras = fs.filter((f) => !principais.includes(f.id));
    const linx =
      principais.map((k) => fs.find((f) => f.id === k)).filter(Boolean).map(cf).join("") +
      campo('data-balze="1"', "fc-bal-ze", "Zé Delivery", c.bal.ze) +
      campo('data-g="saldoInicial"', "fc-g-si", "Troco inicial", g.saldoInicial) +
      campo('data-g="sangria"', "fc-g-sg", "Sangria (total)", g.sangria) +
      `<p class="subt linha-inteira">Vendas do balcão · só o que foi vendido na loja, sem os pedidos do Zé</p>` +
      LOJA.map(([k, n]) => campo(`data-loja="${k}"`, "fc-loja-" + k, n, c.loja ? c.loja.total : null)).join("");
    const maqsH = maqs()
      .filter((m) => m.ativo !== false || (c.bal.maqs || {})[m.id] != null)
      .map((m) => campo(`data-bmq="${esc(m.id)}"`, "fc-bmq-" + esc(m.id), esc(m.nome), (c.bal.maqs || {})[m.id]))
      .join("");
    const AJUDA = {
      1: `<p><b>Zé:</b> no portal do Zé, abra <b>Histórico de pedidos</b>, escolha o dia e clique no favorito <b>Enviar ao caixa</b> (na barra de favoritos, embaixo do endereço do site).</p><p><b>iFood:</b> no <b>Portal do Parceiro</b> (no navegador, não no App Separador), abra <b>Pedidos</b>, escolha o <b>Período</b> e clique em <b>Enviar ao caixa</b>.</p>`,
      2: `<p>No Linx, encerre o caixa e pegue o cupom <b>Informações do caixa</b>. Copie as linhas marcadas:</p>
        <div class="cupom" aria-label="Exemplo do cupom do Linx">
          <div class="c-tit">FORMAS DE PAGAMENTO</div>
          <div class="c-l hl"><span>1. DINHEIRO ........</span><i>→ Dinheiro</i></div>
          <div class="c-l hl"><span>2. CREDITO .........</span><i>→ Crédito</i></div>
          <div class="c-l hl"><span>3. DEBITO ..........</span><i>→ Débito</i></div>
          <div class="c-l hl"><span>4. PIX .............</span><i>→ Pix</i></div>
          <div class="c-l hl"><span>5. ZE DELIVERY .....</span><i>→ Zé Delivery</i></div>
          <div class="c-tit">CAIXA</div>
          <div class="c-l hl"><span>1 - Troco inicial ..</span><i>→ Troco inicial</i></div>
          <div class="c-l hl"><span>1 - Sangria dinheiro</span><i>→ Sangria (total)</i></div>
          <div class="c-l"><span>Valor em caixa .....</span><i>não precisa digitar</i></div>
        </div><p><b>Vendas do balcão:</b> o total do que foi vendido na loja, sem os pedidos do Zé. Se der diferença, não impede fechar o turno.</p>`,
      3: `<p>Em cada maquininha Stone, abra o <b>relatório do dia</b> e digite o <b>total</b>. Inclua as maquininhas que ficaram com os motoboys. Não precisa separar débito, crédito e Pix: o site soma tudo.</p><p>Ou, mais fácil: baixe as vendas do dia no portal da Stone e clique em <b>Importar vendas da Stone</b>. O site soma tudo sozinho e confere os pedidos do Zé pagos com cartão.</p>`,
      4: `<p>Conte as notas e as moedas da gaveta <b>antes</b> de olhar o sistema e digite o total. O site compara com o que deveria ter: troco + dinheiro do Linx − sangria.</p>`,
      5: `<p>Cada dinheiro que saiu da gaveta durante o dia precisa estar registrado: cofre, motoboys, compra, vale… A soma das saídas tem que dar a <b>Sangria</b> do cupom. Se faltar alguma, lance aqui.</p>`,
    };
    const NUM = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 };
    const passo = (n, tit, corpo) =>
      `<li class="fc-passo"><div class="fc-cab"><span class="fc-n">${NUM[n]}</span><b>${tit}</b><span class="fc-st" id="fc-st${n}"></span></div><details class="fc-ajuda"><summary>Onde acho isso?</summary>${AJUDA[n]}</details>${corpo}</li>`;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box fc" id="f-fc" autocomplete="off">
      <div class="fc-topo"><h3>Fechar o turno</h3><select id="fc-turno" aria-label="Turno">${opcoesTurno(id)}</select></div>
      <ol class="fc-passos">
        ${passo(1, "Enviar os pedidos do Zé e do iFood", `<p class="foot" id="fc-ped"></p><div id="fc-ze-velho"></div><p class="foot">Envie de novo logo antes de fechar, para pegar os últimos pedidos e os cancelamentos.</p>`)}
        ${passo(2, "Digitar o cupom do Linx", `<div class="fc-grid">${linx}</div><div><button class="btn small primary" type="button" data-act="puxar-linx" data-t="${id}" title="Use depois de fechar o caixa no PDV: o robô lê o fechamento e as sangrias">Puxar do Linx</button></div>${outras.length ? `<details class="fc-mais"><summary>Outras formas do cupom</summary><div class="fc-grid">${outras.map(cf).join("")}</div></details>` : ""}`)}
        ${passo(3, "Total de cada maquininha Stone", `<p class="foot" id="fc-stone"></p><div class="fc-grid" id="fc-maqs">${maqsH}</div><div><button class="btn small primary" type="button" data-act="puxar-stone"${STONE_LIGADA ? "" : " hidden"}>Puxar da Stone</button> <button class="btn small" type="button" data-act="importar-stone">Importar planilha da Stone</button> <span class="foot stone-status"></span></div>`)}
        ${passo(4, "Contar o dinheiro da gaveta", `<p class="foot">Conte sem olhar o sistema e digite o valor.</p><div class="fc-grid">${campo('data-g="contagem"', "fc-g-ct", "Dinheiro contado", g.contagem)}</div>`)}
        ${passo(5, "Sangrias: para onde foi o dinheiro", `<p class="foot" id="fc-sg"></p><details class="fc-mais"><summary>Lançar uma saída</summary>${htmlFormSaida("fc", "Adicionar saída")}</details>`)}
      </ol>
      <div class="fc-res" id="fc-res" aria-live="polite"></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Salvar e continuar depois</button><button class="btn primary" type="button" data-act="fc-fechar">Fechar o turno e enviar o resumo</button></div>
    </form>`;
    document.body.appendChild(div);
    atualizaFC();
    pintaStoneStatus();
  }
  function atualizaFC() {
    if (!$("#f-fc")) return;
    const id = S.fcAlvo;
    const t = S.turnos[id];
    if (!t) return;
    const c = calc(t);
    const e = t.entradas || {};
    const g = c.g;
    const tol = S.cfg.tol || 0;
    const nIf = (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
    $("#fc-ped").innerHTML = `Zé: <b>${c.tot.n} pedidos</b>${t.importadoEm ? ` · recebidos às ${hhmm(t.importadoEm)}` : ""} &nbsp;·&nbsp; iFood: <b>${nIf} pedidos</b>${e.ifood && e.ifood.recebidoEm ? ` · recebidos às ${hhmm(e.ifood.recebidoEm)}` : ""}`;
    const za = zeAtrasado(t);
    $("#fc-st1").innerHTML = za ? chip("pend", za.nunca ? "falta o Zé" : "receba de novo") : c.tot.n ? chip("ok", "recebido") : chip("pend", "falta o Zé");
    const fa = $("#fc-ze-velho");
    if (fa) fa.innerHTML = za ? `<p class="d-bad foot"><b>Receba os pedidos do Zé de novo antes de fechar</b>${za.nunca ? "" : ` (recebidos às ${hhmm(za.em)})`}: pedido cancelado depois disso ainda conta como entregue.</p>` : "";
    const linxOk = c.bT.n && c.linxZe != null && g.saldoInicial != null && g.sangria != null;
    $("#fc-st2").innerHTML = linxOk ? chip("ok", "lançado") : chip("pend", "falta");
    $("#fc-st3").innerHTML = chipDif(c.balMaqDif, "falta");
    $("#fc-st4").innerHTML = g.contagem == null ? chip("pend", "falta") : chipDif(c.gDif, "falta");
    const sd = c.semDestino;
    $("#fc-sg").innerHTML =
      g.sangria == null
        ? "Digite a sangria do cupom no passo 2."
        : `Sangria no Linx: <b>${brl(g.sangria)}</b> · lançado: <b>${brl(c.somaSaidas)}</b>${sd != null && sd > tol ? ` · falta dizer o destino de <b class="d-bad">${brl(sd)}</b>` : ""}`;
    $("#fc-st5").innerHTML = g.sangria == null ? chip("pend", "falta") : sd != null && Math.abs(sd) > tol ? chip("bad", sd > 0 ? brl(sd) + " sem destino" : "lançado a mais") : chip("ok", "OK");
    const cz = cruzarStone(t, c);
    $("#fc-stone").innerHTML = c.stoneImp
      ? `Vendas da Stone importadas: <b>${brl(c.stoneImp.total)}</b> em ${c.stoneImp.n} vendas. Os campos abaixo não entram na conta.${cz && cz.semPar.length ? ` <b>${cz.semPar.length}</b> pedido(s) do Zé "cartão na entrega" sem cobrança na Stone (veja embaixo).` : ""}`
      : "";
    if (!c.stoneImp) $("#fc-stone").innerHTML = htmlStoneRobo(e, true);
    $("#fc-maqs").classList.toggle("apagado", !!c.stoneImp);
    const linhas = [
      ["Dinheiro da gaveta", g.contagem == null ? chip("pend", "a contar") : chipDif(c.gDif, "falta")],
      ["Cartão e Pix × maquininhas", chipDif(c.balMaqDif, "falta")],
      ["Zé no app × Linx", c.tot.n ? chipDif(c.zeDif, "falta") : chip("pend", "falta enviar o Zé")],
      ["Sangrias com destino", $("#fc-st5").innerHTML],
    ];
    const tudoOk = c.tot.n && linxOk && [c.gDif, c.balMaqDif, c.zeDif].every((v) => v != null && Math.abs(v) <= tol) && g.contagem != null && !(sd != null && Math.abs(sd) > tol);
    const pistaStone = cz && cz.semPar.length ? `<div class="fc-pista"><p><b>Pedidos do Zé "cartão na entrega" sem cobrança na Stone:</b> confira se foram pagos em dinheiro ou Pix (e lançados assim no Linx).</p><ul class="fc-pistas">${cz.semPar.map((p) => `<li>${p.dt.slice(11, 16)} · ${nfPed(p.n)} · ${esc(p.cl || "")} · ${brl(p.t)}</li>`).join("")}</ul></div>` : "";
    $("#fc-res").innerHTML = `<p class="r-tit">Conferência</p><ul class="r-conf">${linhas.map(([a, b]) => `<li><span>${a}</span>${b}</li>`).join("")}</ul>${pistasZe(t, c)}${pistaStone}${pistasGaveta(c)}${
      tudoOk ? '<p class="fc-ok">Tudo certo.</p>' : ""
    }`;
  }
  // procura a venda que explica a diferença do Zé enquanto ela ainda aparece no Linx
  // procura combinações de até kmax pedidos que somam exatamente o valor (em centavos)
  function combos(pool, alvo, kmax, lim) {
    const A = Math.round(alvo * 100);
    const v = pool.map((p) => Math.round(p.t * 100));
    const out = [];
    let passos = 0;
    const rec = (ini, k, soma, escolha) => {
      for (let i = ini; i < v.length; i++) {
        if (out.length >= lim || passos > 400000) return;
        passos++;
        const s2 = soma + v[i];
        if (k === 1) {
          if (s2 === A) out.push(escolha.concat(i));
        } else if (s2 < A) rec(i + 1, k - 1, s2, escolha.concat(i));
      }
    };
    for (let k = 1; k <= kmax && out.length < lim; k++) rec(0, k, 0, []);
    return out.map((c) => c.map((i) => pool[i]));
  }
  const pedTxt = (p) => `${p.dt.slice(11, 16)} · ${nfPed(p.n)}${p.cl ? " · " + p.cl : ""} · ${PG[p.p] || p.p} · ${brl(p.t)}`;
  // ---- pistas novas (v2026.12.03b): o que costuma dar SOBRA no Zé ----
  // 1) pedido pago no app que ficou FORA da conta do site (cancelado no Zé depois de entrar no Linx, ou situação mal lida);
  // 2) pedido do iFood pago no app finalizado no Linx como "Zé Delivery";
  // 3) horário: pedido da madrugada anterior que entrou neste caixa do Linx, ou pedido deste turno que ficou para o próximo caixa.
  const isoLinx = (s) => {
    const m = String(s || "").match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
    return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00` : null;
  };
  function janelaLinx(t) {
    const ops = (((t || {}).entradas || {}).linx || {}).operadores || [];
    const ab = ops.map((o) => isoLinx(o.entrada)).filter(Boolean).sort()[0] || null;
    const fe = ops.map((o) => isoLinx(o.saida)).filter(Boolean).sort().slice(-1)[0] || null;
    return ab && fe ? { ab, fe } : null;
  }
  function idDiaAntes(id) {
    const d = new Date(id.slice(2) + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() - 1);
    return "t-" + d.toISOString().slice(0, 10);
  }
  // ---- v2026.12.14d: painel "Por que o Zé não bateu?" em blocos (resumo, causa provável, tabelinhas) ----
  const formaPed = (p) => (p.p === "ifood" ? "iFood (pago no app)" : PG[p.p] || p.p);
  // tabelinha de pedidos: hora, pedido, cliente, pagamento, situação (se houver) e valor, com total
  function tabPeds(lista, comTotal) {
    if (!lista || !lista.length) return "";
    const temSt = lista.some((p) => p.st && !entregue(p));
    const linhas = lista
      .map(
        (p) =>
          `<tr><td class="num">${esc(String(p.dt || "").slice(11, 16))}</td><td class="num">${esc(nfPed(p.n))}</td><td>${esc(p.p === "ifood" ? "iFood" : p.cl || "")}</td><td>${esc(formaPed(p))}</td>${
            temSt ? `<td>${p.st && !entregue(p) ? `<span class="dz-st">${esc(p.st)}</span>` : ""}</td>` : ""
          }<td class="r num">${brl(p.t)}</td></tr>`,
      )
      .join("");
    const tot = r2(lista.reduce((a, p) => a + (p.t || 0), 0));
    return `<div class="dz-tab"><table><thead><tr><th>Hora</th><th>Pedido</th><th>Cliente</th><th>Pagamento</th>${temSt ? "<th>Situação</th>" : ""}<th class="r">Valor</th></tr></thead><tbody>${linhas}</tbody>${
      comTotal !== false && lista.length > 1 ? `<tfoot><tr><td colspan="${temSt ? 5 : 4}">Total</td><td class="r num">${brl(tot)}</td></tr></tfoot>` : ""
    }</table></div>`;
  }
  // uma ou mais combinações que somam o valor: "Opção 1", "Opção 2"...
  const opcoesPeds = (cs) =>
    cs.length === 1 ? tabPeds(cs[0]) : cs.map((cb, i) => `<p class="dz-op">Opção ${i + 1}</p>${tabPeds(cb)}`).join("");
  // bloco do painel: causa = "Causa provável" em destaque
  const blocoZe = (causa, tit, corpo) =>
    `<section class="dz-bloco${causa ? " dz-causa" : ""}"><p class="dz-tit">${causa ? '<span class="dz-tag">Causa provável</span>' : ""}${tit}</p>${corpo}</section>`;
  const plural = (n, um, varios) => (n === 1 ? um : varios);
  function pistasSobraZe(t, c) {
    const dif = c.zeDifBruto;
    const tol = S.cfg.tol || 0;
    const out = { html: [], resumo: [] };
    if (dif == null || Math.abs(dif) <= tol) return out;
    const v = brl(Math.abs(dif));
    const bate = (pool, alvo) => (pool.length ? combos(pool, alvo, Math.min(4, pool.length), 3) : []);
    // 1) pagos no app que ficaram fora da conta
    const foraOn = (t.pedidos || []).filter((p) => !entregue(p) && ONLINE.includes(p.p));
    if (dif > 0 && foraOn.length) {
      const soma = r2(foraOn.reduce((a, p) => a + p.t, 0));
      const cs = bate(foraOn, dif);
      const exato = cs.length > 0 || Math.abs(soma - dif) <= tol;
      const n = foraOn.length;
      out.resumo.push(`Pagos no app fora da conta: ${n} (${brl(soma)})`);
      out.html.push(
        blocoZe(
          exato,
          `${n} ${plural(n, "pedido pago no app ficou", "pedidos pagos no app ficaram")} fora da conta`,
          `<p>${plural(n, "Ele foi cancelado ou expirou", "Foram cancelados ou expiraram")} no Zé, por isso o site não ${plural(n, "o conta", "os conta")}. Só ${plural(n, "explica", "explicam")} a sobra se a venda tiver ficado no Linx mesmo assim.${
            exato ? "" : ` ${plural(n, "O valor dele não é igual à sobra", "Nenhuma combinação deles dá a sobra")} de ${v}, então ${plural(n, "provavelmente não é ele", "provavelmente não são eles")}.`
          }</p>` +
            `<ul class="dz-passos"><li>Se no portal do Zé ${plural(n, "ele aparece", "algum aparece")} como <b>Entregue</b>: na aba Pedidos, clique em <b>Voltar a contar</b>.</li><li>Se a venda ficou no Linx: cancele no Linx ou dê baixa com o motivo.</li></ul>` +
            (cs.length ? `<p class="dz-sub">Somam exatamente ${v}:</p>${opcoesPeds(cs)}` : tabPeds(foraOn)),
        ),
      );
    }
    // 2) iFood pago no app (o Linx só tem a forma Zé Delivery para pedido pago online)
    const ifOn = (t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod === "app");
    if (dif > 0 && ifOn.length && !c.ifNoLinx && !c.ifL.notas.size) {
      const pool = ifOn.map((p) => ({ n: p.n, dt: p.dt || t.data + "T00:00:00", cl: "iFood #" + p.n, p: "ifood", t: p.pg != null ? p.pg : p.v, st: "" }));
      const soma = r2(pool.reduce((a, p) => a + p.t, 0));
      const cs = bate(pool, dif);
      out.resumo.push(`iFood pago no app: ${ifOn.length} (${brl(soma)} pago pelo cliente)`);
      const tudoFalta = r2(dif - soma);
      if (cs.length || Math.abs(soma - dif) <= Math.max(5, dif * 0.1))
        out.html.push(
          blocoZe(
            cs.length > 0,
            "Pedido do iFood lançado no Linx como Zé Delivery",
            `<p>${cs.length ? `Alguns pedidos do iFood pagos no app somam <b>exatamente ${v}</b>, o valor da sobra.` : `Os pedidos do iFood pagos no app somam ${brl(soma)}, perto da sobra de ${v}.`} Se no Linx eles foram finalizados na forma <b>Zé Delivery</b>, o Zé do Linx fica maior que os pedidos do Zé.</p>` +
              (cs.length && tudoFalta < -tol
                ? `<p class="dz-sub">Neste turno o iFood pago no app soma ${brl(soma)} (${ifOn.length} ${plural(ifOn.length, "pedido", "pedidos")}). Se todos tivessem entrado como Zé, faltaria ${brl(-tudoFalta)}. Então só uma parte foi lançada como Zé (provavelmente estes abaixo) e o resto com outra forma de pagamento.</p>`
                : "") +
              `<p class="dz-sub"><b>Como confirmar:</b> no Linx, abra as vendas destes horários e veja a forma de pagamento.${cs.length ? "" : ` Se a loja lançou todo o iFood como Zé, clique em <button class="btn small" type="button" data-act="iflinx-on">Contar o iFood no Zé do Linx</button>.`}</p>` +
              (cs.length ? `<p class="dz-sub">Somam exatamente ${v}:</p>${opcoesPeds(cs)}` : ""),
          ),
        );
    }
    // 2b) iFood cancelado depois de lançado no Linx: a venda continua no Linx e vira sobra
    const ifCanc = (t.ifoodPedidos || []).filter((p) => p.cancel && p.pg != null && p.pg > 0);
    if (dif > 0 && ifCanc.length) {
      const jaNoLinx = c.ifNoLinx ? 0 : r2(ifOn.reduce((a, p) => a + (p.pg != null ? p.pg : p.v), 0));
      const alvo = r2(dif - jaNoLinx);
      const poolC = ifCanc.map((p) => ({ n: p.n, dt: p.dt || t.data + "T00:00:00", cl: "iFood #" + p.n, p: "ifood", t: p.pg, st: "Cancelado no iFood" }));
      const somaC = r2(poolC.reduce((a, p) => a + p.t, 0));
      const csC = alvo > 0 ? bate(poolC, alvo) : [];
      const n = ifCanc.length;
      out.resumo.push(`iFood cancelado: ${n} (${brl(somaC)})`);
      out.html.push(
        blocoZe(
          csC.length > 0,
          `${n} ${plural(n, "pedido do iFood cancelado", "pedidos do iFood cancelados")}`,
          `<p>${plural(n, "Ele soma", "Eles somam")} ${brl(somaC)} (o que o cliente tinha pago). Se ${plural(n, "foi lançado", "foram lançados")} no Linx antes de cancelar, a venda ficou no Linx e vira sobra: cancele no Linx ou dê baixa com o motivo.${
            alvo > 0 && jaNoLinx ? ` Tirando o iFood concluído (${brl(jaNoLinx)}), ainda restam ${brl(alvo)} de sobra.` : ""
          }</p>` + (csC.length ? `<p class="dz-sub">Somam exatamente ${brl(alvo)}:</p>${opcoesPeds(csC)}` : tabPeds(poolC)),
        ),
      );
    }
    // 3) horário do caixa do Linx × turno do site (06h às 05h59)
    const jan = janelaLinx(t);
    if (jan) {
      const on = (t.pedidos || []).filter((p) => entregue(p) && ONLINE.includes(p.p));
      const depois = on.filter((p) => p.dt > jan.fe);
      const idA = idDiaAntes("t-" + (t.data || "").slice(0, 10));
      const tA = S.turnos[idA];
      const janA = janelaLinx(tA);
      // pedido feito antes de este caixa abrir só foi para o caixa anterior se aquele ainda estava aberto;
      // se o anterior já tinha fechado, ele foi lançado neste caixa quando abriu (não é diferença)
      const antes = janA ? on.filter((p) => p.dt < jan.ab && p.dt <= janA.fe) : [];
      const vieram = tA && janA ? (tA.pedidos || []).filter((p) => entregue(p) && ONLINE.includes(p.p) && p.dt > janA.fe) : [];
      const sv = (l) => r2(l.reduce((a, p) => a + p.t, 0));
      const ajuste = r2(sv(vieram) - sv(depois) - sv(antes));
      if (vieram.length || depois.length || antes.length) {
        out.resumo.push(`Horário do caixa do Linx: ${ajuste >= 0 ? "+" : "−"}${brl(Math.abs(ajuste))}`);
        const hm = (s) => s.slice(8, 10) + "/" + s.slice(5, 7) + " " + s.slice(11, 16);
        const sobraHorario = Math.abs(ajuste - dif) <= tol;
        out.html.push(
          blocoZe(
            sobraHorario,
            "Horário do caixa do Linx",
            `<p>O caixa do Linx ficou aberto de <b>${hm(jan.ab)}</b> a <b>${hm(jan.fe)}</b>; o site conta os pedidos das 06h às 05h59. Pedido pago no app fora do horário do caixa entra em outro caixa do Linx.</p><ul class="dz-passos">` +
              `${vieram.length ? `<li>${vieram.length} ${plural(vieram.length, "pedido", "pedidos")} do turno anterior (${brl(sv(vieram))}) ${plural(vieram.length, "foi feito", "foram feitos")} depois que aquele caixa fechou e ${plural(vieram.length, "deve ter entrado", "devem ter entrado")} neste.</li>` : ""}` +
              `${depois.length ? `<li>${depois.length} ${plural(depois.length, "pedido", "pedidos")} deste turno (${brl(sv(depois))}) ${plural(depois.length, "foi feito", "foram feitos")} depois que o caixa fechou e ${plural(depois.length, "deve ter ido", "devem ter ido")} para o próximo.</li>` : ""}` +
              `${antes.length ? `<li>${antes.length} ${plural(antes.length, "pedido", "pedidos")} (${brl(sv(antes))}) ${plural(antes.length, "foi feito", "foram feitos")} antes de o caixa abrir.</li>` : ""}` +
              `</ul><p class="dz-sub">Somando, explica ${ajuste >= 0 ? "uma sobra" : "uma falta"} de ${brl(Math.abs(ajuste))}${sobraHorario ? ", exatamente a diferença" : ""}.</p>` +
              `<details class="dz-mais"><summary>Ver esses pedidos</summary>${tabPeds([...vieram, ...antes, ...depois])}</details>`,
          ),
        );
      }
    }
    return out;
  }
  // explica a diferença do Zé com o que o site já sabe: quantidade e valor do Linx, descontos e os pedidos do dia
  // ---- v2026.12.10f: conferência venda a venda (robô do Linx v44 traz cada venda do turno: hora, origem, valor) ----
  // Cruza cada pedido do Zé com as vendas do Linx de origem "Zé Delivery" (mesmo valor, lançada até 8h depois do pedido)
  // e diz o motivo: pedido não lançado, lançado como venda do balcão, lançado duas vezes, valor diferente, venda sem pedido.
  function analisarLinx(t) {
    const lx = ((t || {}).entradas || {}).linx;
    const vendas = lx && Array.isArray(lx.vendas) ? lx.vendas : null;
    if (!vendas || !vendas.length) return null;
    const ms = (d) => new Date(d).getTime();
    const cents = (v) => Math.round((v || 0) * 100);
    const lz = vendas.filter((x) => x.o === "ze").map((x) => ({ ...x, usada: null }));
    const ll = vendas.filter((x) => x.o !== "ze").map((x) => ({ ...x, usada: null }));
    const peds = (t.pedidos || []).filter(entregue).slice().sort((a, b) => (a.dt < b.dt ? -1 : 1));
    const dentro = (p, x, antes, depois) => ms(x.dt) >= ms(p.dt) - antes * 60000 && ms(x.dt) <= ms(p.dt) + depois * 3600000;
    const acha = (pool, p, tolC, antes, depois) => {
      let m = null;
      for (const x of pool) {
        if (x.usada || Math.abs(cents(x.v) - cents(p.t)) > tolC || !dentro(p, x, antes, depois)) continue;
        if (!m || Math.abs(ms(x.dt) - ms(p.dt)) < Math.abs(ms(m.dt) - ms(p.dt))) m = x;
      }
      return m;
    };
    const ok = [], semPar = [];
    // 1ª passada: valor exato (até 2 centavos) e lançada de 30 min antes até 8h depois do pedido
    for (const p of peds) {
      const x = acha(lz, p, 2, 30, 8);
      if (x) { x.usada = p; ok.push({ p, x }); } else semPar.push(p);
    }
    const motivos = [];
    const naoLanc = [], comoLocal = [], valorDif = [];
    for (const p of semPar) {
      const x2 = acha(ll, p, 2, 30, 8);
      if (x2) { x2.usada = p; comoLocal.push({ p, x: x2 }); continue; }
      naoLanc.push(p);
    }
    // valor diferente: pedido sem par × venda Zé sem par, perto no horário (até 3h) e diferença até 30%
    for (const p of naoLanc.slice()) {
      let m = null;
      for (const x of lz) {
        if (x.usada || !dentro(p, x, 30, 3)) continue;
        if (Math.abs(x.v - p.t) > Math.max(5, p.t * 0.3)) continue;
        if (!m || Math.abs(x.v - p.t) < Math.abs(m.v - p.t)) m = x;
      }
      if (m) { m.usada = p; valorDif.push({ p, x: m }); naoLanc.splice(naoLanc.indexOf(p), 1); }
    }
    const sobraZe = lz.filter((x) => !x.usada);
    const canc = (t.pedidos || []).filter((p) => !entregue(p));
    const dup = [], cancNoLinx = [], semPedido = [];
    for (const x of sobraZe) {
      const c = canc.find((p) => cents(p.t) === cents(x.v) && dentro(p, x, 30, 8) && !cancNoLinx.some((y) => y.p === p));
      if (c) { cancNoLinx.push({ p: c, x }); continue; }
      const d = ok.find((o) => cents(o.p.t) === cents(x.v));
      if (d) { dup.push({ p: d.p, x }); continue; }
      semPedido.push(x);
    }
    const hm = (d) => String(d).slice(11, 16);
    const on = (p) => ONLINE.includes(p.p);
    const its = (x) => (x.it || []).map(([n, q]) => `${q != null ? q + " " : ""}${n}`).join(", ");
    const linhaP = (p) => `${nfPed(p.n)} · ${hm(p.dt)}${p.cl ? " · " + p.cl : ""} · ${PG[p.p] || p.p} · ${brl(p.t)}`;
    for (const p of naoLanc)
      motivos.push({ k: "nao", on: on(p), v: on(p) ? -p.t : 0, txt: `Pedido ${linhaP(p)} NÃO foi lançado no Linx (não há venda de origem Zé Delivery com esse valor).` });
    for (const { p, x } of comoLocal)
      motivos.push({ k: "local", on: on(p), v: on(p) ? -p.t : 0, txt: `Pedido ${linhaP(p)} foi lançado no Linx como venda do BALCÃO (origem Local) às ${hm(x.dt)}${on(p) ? ", provavelmente com outra forma de pagamento" : ""}.` });
    for (const { p, x } of valorDif)
      motivos.push({ k: "valor", on: on(p), v: on(p) ? r2(x.v - p.t) : 0, txt: `Pedido ${linhaP(p)} entrou no Linx às ${hm(x.dt)} por ${brl(x.v)} (${x.v > p.t ? "a mais" : "a menos"} ${brl(Math.abs(x.v - p.t))}: desconto, frete ou produto diferente).` });
    for (const { p, x } of dup)
      motivos.push({ k: "dup", on: on(p), v: on(p) ? x.v : 0, txt: `Pedido ${linhaP(p)} foi lançado DUAS VEZES no Linx (de novo às ${hm(x.dt)}).` });
    for (const { p, x } of cancNoLinx)
      motivos.push({ k: "canc", on: on(p), v: on(p) ? x.v : 0, txt: `Pedido ${linhaP(p)} foi CANCELADO no Zé (${p.st || "cancelado"}), mas a venda ficou no Linx às ${hm(x.dt)}.` });
    for (const x of semPedido)
      motivos.push({ k: "sem", on: null, v: null, txt: `Venda de origem Zé Delivery às ${hm(x.dt)} de ${brl(x.v)} não tem pedido no Zé com esse valor${its(x) ? ` (${its(x)})` : ""}: venda do balcão lançada como Zé, iFood, ou pedido de outro dia.` });
    return { n: vendas.length, nZe: lz.length, ok: ok.length, motivos, lidoEm: lx.lidoEm };
  }
  // ---- v2026.12.14e: "Motivo encontrado" — o site acha sozinho o motivo da sobra/falta do caixa ----
  // Fonte: relatório do Linx "Vendas por Formas de Pagamento" (cada venda com forma, nº da nota, cliente e valor).
  // Chega pelo robô do caixa (linx.pagamentos) ou arrastando o PDF no site (entradas.linxPag).
  // Cruza venda a venda: pedidos do Zé pagos no app × forma Delivery do Linx; iFood; pedidos de ontem; cancelados;
  // repetidos; centavos. Cada motivo leva "certo" ou "provável" e a conta tem que fechar no centavo.
  function parseFormasLinx(linhas) {
    const num = (s) => Number(String(s).replace(/\./g, "").replace(",", "."));
    const FK = (n) => {
      const s = String(n).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return /deliv|^ze/.test(s) ? "ze" : /dinheiro/.test(s) ? "din" : /credito/.test(s) ? "cre" : /debito/.test(s) ? "deb" : /pix/.test(s) ? "pix" : s.replace(/\W+/g, "").slice(0, 20);
    };
    const out = { vendas: [], formas: {}, nomes: {}, filtro: "", turnos: "", totalGeral: null };
    let f = null, espera = true, ult = null, filtros = false;
    for (const raw of linhas) {
      const c = String(raw).split("\t").map((x) => x.trim()).filter(Boolean);
      if (!c.length) continue;
      const l = c.join(" ");
      if (/^Filtros de Pesquisa/i.test(l)) { filtros = true; continue; }
      if (filtros) {
        if (/^Emiss[ãa]o entre/i.test(l)) out.filtro = l.slice(0, 120);
        else if (/^Turnos selecionados/i.test(l)) out.turnos = l;
        else if (out.turnos && !/^(Tipo|Maquinas)/i.test(l) && !/P[áa]gina \d+ de/.test(l)) out.turnos += " " + l;
        continue;
      }
      if (/P[áa]gina \d+ de \d+/.test(l) || /^Vendas por Formas de Pagamento$/i.test(l) || /^Forma de pagamento$/i.test(l) || /^Doc\. Fiscal/i.test(l)) { ult = null; continue; }
      if (/^Total geral:?/i.test(c[0])) { out.totalGeral = num(c[c.length - 1]); ult = null; continue; }
      if (/^Total:?$/i.test(c[0])) { if (f) out.formas[f].pdf = num(c[c.length - 1]); espera = true; ult = null; continue; }
      const m = l.match(/^(\d{3,})\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s*(.*)$/);
      if (m && f) {
        const resto = m[6] || "";
        const mc = resto.match(/(\d{3}\.\d{3}\.\d{3}-\d{2}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/);
        const iso = (d) => d.slice(6, 10) + "-" + d.slice(3, 5) + "-" + d.slice(0, 2);
        ult = { d: m[1], f, v: num(m[3]), em: iso(m[4]), ve: iso(m[5]), cl: (mc ? resto.slice(0, mc.index) : resto.replace(/N[ÃA]O INFORMADO.*$/i, "")).trim().slice(0, 50), cpf: mc ? mc[1] : "" };
        out.vendas.push(ult);
        out.formas[f].n++;
        out.formas[f].soma = r2(out.formas[f].soma + ult.v);
        continue;
      }
      if (espera && c.length >= 3 && /^-?[\d.]+,\d{2}$/.test(c[c.length - 1]) && !/^\d/.test(c[0])) {
        f = FK(c[0]);
        out.nomes[f] = c[0].slice(0, 30);
        out.formas[f] = out.formas[f] || { n: 0, soma: 0, pdf: null };
        espera = false;
        ult = null;
        continue;
      }
      // nome do cliente que quebrou em 2 linhas
      if (ult && c.length === 1 && /^[A-ZÀ-Ú' .-]+$/.test(c[0]) && c[0].length < 40) ult.cl = (ult.cl + " " + c[0]).slice(0, 50);
    }
    return out;
  }
  // texto do PDF em linhas (pdf.js): junta os pedaços de texto da mesma altura, da esquerda para a direita
  async function linhasDoPdf(buf) {
    const pdfjs = await import("./pdf.min.js");
    pdfjs.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.js";
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      const rows = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5]);
        let r = rows.find((x) => Math.abs(x.y - y) <= 2);
        if (!r) rows.push((r = { y, its: [] }));
        r.its.push({ x: it.transform[4], s: it.str.trim() });
      }
      rows.sort((a, b) => b.y - a.y).forEach((r) => out.push(r.its.sort((a, b) => a.x - b.x).map((i) => i.s).join("\t")));
    }
    return out;
  }
  const FORMA_NOME = { ze: "Zé Delivery", din: "Dinheiro", cre: "Crédito", deb: "Débito", pix: "Pix" };
  const nomeFormaLinx = (f) => FORMA_NOME[f] || f;
  // vendas do turno vindas do relatório de formas (robô ou PDF): a mais nova das duas
  function pagLinx(t) {
    const e = (t && t.entradas) || {};
    const a = e.linxPag && Array.isArray(e.linxPag.vendas) ? e.linxPag : null;
    const b = e.linx && e.linx.pagamentos && Array.isArray(e.linx.pagamentos.vendas) ? { ...e.linx.pagamentos, em: e.linx.lidoEm, origem: "robô do Linx" } : null;
    if (!a) return b;
    if (!b) return a;
    return String(a.em || "") >= String(b.em || "") ? a : b;
  }
  // nomes parecidos: quantas palavras (3+ letras) em comum
  const palavrasNome = (s) =>
    String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 3 && !["DOS", "DAS", "CONSUMIDOR", "FINAL"].includes(w));
  const notaNome = (a, b) => {
    const A = palavrasNome(a), B = new Set(palavrasNome(b));
    return A.filter((w) => B.has(w)).length;
  };
  const ehCF = (x) => /consumidor final/i.test(x.cl || "") || !palavrasNome(x.cl).length;
  const cts = (v) => Math.round((v || 0) * 100);
  const somaV = (l, k) => r2(l.reduce((a, x) => a + (x[k || "v"] || 0), 0));

  // ---- v2026.12.21a: o caixa do Linx tem que ser do MESMO dia do site. Quando não é (caixa de ontem ficou aberto e juntou
  // 2 dias, caixa aberto com data errada...), nenhuma conta bate: o site avisa em vermelho e, se der, separa os 2 dias.
  const idAnterior = (id) => {
    const [y, m, d] = String(id).slice(2).split("-").map(Number);
    const x = new Date(Date.UTC(y, m - 1, d - 1));
    return "t-" + x.toISOString().slice(0, 10);
  };
  const ddmm = (iso) => String(iso || "").slice(8, 10) + "/" + String(iso || "").slice(5, 7);
  const isoDeBr = (s) => {
    const m = String(s || "").match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
    return m ? `${m[3]}-${m[2]}-${m[1]}${m[4] ? `T${m[4]}:${m[5]}` : ""}` : "";
  };
  function linxDiaProblemas(t, c) {
    const e = t.entradas || {};
    const lx = e.linx || {};
    const dia = String(t.data || "").slice(0, 10);
    const out = [];
    if (e.linxJunto) return out;
    if (lx.semTurno)
      out.push(`O robô não achou no Linx um caixa FECHADO do dia ${ddmm(dia)}${(lx.turnosLinx || []).length ? ` (o Linx só mostra caixas de ${lx.turnosLinx.join(", ")})` : ""}. Se o caixa ainda está aberto no PDV, feche agora e aperte Puxar do Linx de novo. Se já foi fechado, as vendas deste dia entraram no caixa de outro dia.`);
    const ifApp = r2((t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod === "app").reduce((a, p) => a + (p.pg != null ? p.pg : p.v || 0), 0));
    const todos = r2(c.tot.total + ifApp);
    if (c.linxZe != null && c.tot.n && c.linxZe > todos + 50)
      out.push(`O Zé no Linx (${brl(c.linxZe)}) é maior do que TODOS os pedidos do Zé e do iFood do dia somados (${brl(todos)}). Um dia não pode ter mais Zé no Linx do que pedidos.`);
    const pag = pagLinx(t);
    if (pag && pag.vendas.length && !pag.vendas.some((x) => !x.ve || x.ve === dia)) {
      const outros = [...new Set(pag.vendas.map((x) => x.ve).filter(Boolean))].slice(0, 2).map(ddmm);
      out.push(`No relatório de formas do Linx, as vendas desse horário estão no caixa de ${outros.join(" e ") || "outro dia"}, não no de ${ddmm(dia)}.`);
    }
    for (const o of lx.operadores || []) {
      const en = isoDeBr(o.entrada);
      if (en && en.slice(0, 10) < dia) { out.push(`O caixa lido no Linx foi aberto em ${o.entrada}, antes deste dia.`); break; }
    }
    return out;
  }
  // Separar pelo HORÁRIO: o relatório "Vendas por Formas de Pagamento" é filtrado pela hora da venda (06:00 do dia até 05:59
  // do dia seguinte), não pelo caixa. Somando forma por forma, dá o Linx só deste dia, mesmo que o caixa tenha juntado 2 dias.
  const formaDoRel = (f) => (["ze", "din", "deb", "cre", "pix"].includes(f) ? f : /vale|ticket|refei|alimenta/.test(f) ? "vale" : null);
  // v21h: o caixa do Linx juntou ONTEM + HOJE e ontem já foi fechado no site com os números de ontem.
  // Hoje = caixa juntado − o que o fechamento de ontem usou (forma por forma). Não precisa de relatório nenhum.
  function linxSeparavelAnt(t) {
    const e = t.entradas || {};
    const b = e.balcao || {}, g = e.gaveta || {};
    const dia = String(t.data || "").slice(0, 10);
    const ant = S.turnos[idAnterior("t-" + dia)];
    if (!ant || !ant.entradas) return null;
    const ea = ant.entradas, ba = ea.balcao || {};
    if (b.ze == null || ba.ze == null || !(b.ze > ba.ze)) return null;
    const lx = e.linx || {};
    const datas = (lx.turnosLinx || []).map((x) => String(x).slice(0, 5));
    if (datas.length && !datas.includes(ddmm(ant.data))) return null; // o caixa juntado tem que ser o de ontem
    const vendas = {};
    for (const k of ["din", "deb", "cre", "pix", "vale"]) {
      const h = (b.vendas || {})[k], o = (ba.vendas || {})[k];
      if (h == null && o == null) continue;
      const v = r2((h || 0) - (o || 0));
      if (v < -0.01) return null; // hoje não pode ficar negativo: não é o mesmo caixa
      vendas[k] = Math.max(0, v);
    }
    const ga = ea.gaveta || {};
    const sgT = g.sangria != null ? g.sangria : lx.sangria;
    return {
      modo: "anterior",
      ze: r2(b.ze - ba.ze),
      vendas,
      saldoInicial: ga.contagem != null ? ga.contagem : null,
      saldoDe: ant.data,
      sangria: sgT != null && ga.sangria != null && sgT - ga.sangria >= 0 ? r2(sgT - ga.sangria) : null,
      nVendas: null,
      antData: ant.data,
      orig: { vendas: { ...(b.vendas || {}) }, ze: b.ze != null ? b.ze : null, saldoInicial: g.saldoInicial != null ? g.saldoInicial : null, sangria: g.sangria != null ? g.sangria : null },
    };
  }
  function linxSeparavel(t) {
    return linxSeparavelHora(t) || linxSeparavelAnt(t);
  }
  function linxSeparavelHora(t) {
    const e = t.entradas || {};
    const pag = pagLinx(t);
    if (!pag || !pag.vendas || pag.vendas.length < 5) return null;
    const dia = String(t.data || "").slice(0, 10);
    const [y, m, d] = dia.split("-").map(Number);
    const amanha = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    // o relatório tem que ser do horário deste dia (emissão no dia ou na madrugada seguinte)
    if (!pag.vendas.every((x) => !x.em || x.em === dia || x.em === amanha)) return null;
    const soma = {};
    for (const x of pag.vendas) {
      const k = formaDoRel(x.f);
      if (!k || x.v == null) continue;
      soma[k] = r2((soma[k] || 0) + x.v);
    }
    const vendas = {};
    for (const k of ["din", "deb", "cre", "pix", "vale"]) if (soma[k] != null || (e.balcao && e.balcao.vendas && e.balcao.vendas[k] != null)) vendas[k] = soma[k] || 0;
    const antId = idAnterior("t-" + dia);
    const ant = S.turnos[antId];
    const ga = (ant && ant.entradas && ant.entradas.gaveta) || {};
    const sgs = ((e.linx || {}).sangrias || []).filter((x) => x.valor != null);
    const b = e.balcao || {}, g = e.gaveta || {};
    return {
      ze: soma.ze || 0,
      vendas,
      saldoInicial: ga.contagem != null ? ga.contagem : null,
      saldoDe: ant ? ant.data : null,
      sangria: sgs.length ? r2(sgs.reduce((a2, x) => a2 + Math.abs(x.valor), 0)) : null,
      nVendas: pag.vendas.length,
      orig: { vendas: { ...(b.vendas || {}) }, ze: b.ze != null ? b.ze : null, saldoInicial: g.saldoInicial != null ? g.saldoInicial : null, sangria: g.sangria != null ? g.sangria : null },
    };
  }
  // v2026.12.21b: causa provável de uma diferença, pelas regras de fechamento de caixa:
  // igual a uma sangria, igual a uma venda do Linx (forma trocada), igual a uma maquininha, valor redondo (troco/nota)
  function causaProvavel(tipo, dif, t, c) {
    if (dif == null || Math.abs(dif) <= (S.cfg.tol || 0)) return "";
    const a = Math.abs(dif), cs = Math.round(a * 100);
    const e = t.entradas || {};
    const out = [];
    const sg = [...((e.linx || {}).sangrias || []).map((x) => ({ v: Math.abs(x.valor || 0), q: String(x.quando || "").slice(11, 16) })), ...(Array.isArray(e.saidas) ? e.saidas : []).map((x) => ({ v: Math.abs(x.valor || 0), q: "" }))];
    const s1 = sg.find((x) => Math.round(x.v * 100) === cs);
    if (s1) out.push(`é igual a uma sangria de ${brl(s1.v)}${s1.q ? ` (${s1.q})` : ""}: sangria esquecida ou lançada duas vezes`);
    if (tipo === "maq") {
      const m = maqs().find((m) => Math.round((((c.bal || {}).maqs || {})[m.id] || 0) * 100) === cs);
      if (m) out.push(`é igual ao total da ${m.nome}: confira se ela foi digitada certo`);
    }
    const pag = pagLinx(t);
    if (pag && pag.vendas) {
      const v = pag.vendas.find((x) => Math.round((x.v || 0) * 100) === cs && x.f !== "ze");
      if (v) out.push(`é igual à venda nº ${v.d} (${nomeFormaLinx(v.f)}, ${brl(v.v)}): pode ter sido paga numa forma e lançada em outra`);
    }
    if (!out.length && cs % 100 === 0 && a <= 200) out.push("é um valor redondo: costuma ser troco errado ou uma nota esquecida na contagem");
    return out.length ? "Causa provável: " + out.slice(0, 2).join("; ") + "." : "";
  }
  function aplicarSeparacao(id, sp, por) {
    const lst = [[["linxJunto"], { modo: sp.modo || "horario", n: sp.nVendas, antData: sp.antData || null, em: new Date().toISOString(), por, orig: sp.orig }], [["balcao", "ze"], sp.ze]];
    for (const [k, v] of Object.entries(sp.vendas)) lst.push([["balcao", "vendas", k], v]);
    if (sp.saldoInicial != null) lst.push([["gaveta", "saldoInicial"], sp.saldoInicial]);
    if (sp.sangria != null) lst.push([["gaveta", "sangria"], sp.sangria]);
    // baixas dadas em cima dos 2 dias juntos não valem mais: os números mudaram
    lst.push([["zeBaixa"], null], [["baixas", "maq"], null], [["baixas", "gaveta"], null]);
    setEntradas(id, lst);
  }
  // separa sozinho os dias abertos (últimos 7) em que o caixa do Linx juntou mais de um dia
  function autoSepararLinx() {
    const lim = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    for (const [id, t] of Object.entries(S.turnos || {})) {
      if (!t || t.status === "fechado" || String(t.data || "") < lim) continue;
      const e = t.entradas || {};
      // separado pelo dia anterior e agora chegou o relatório de formas: troca pela separação exata (pelo horário)
      if (e.linxJunto && e.linxJunto.modo === "anterior") {
        const sh = linxSeparavelHora(t);
        if (sh) { sh.orig = e.linxJunto.orig || sh.orig; aplicarSeparacao(id, sh, "site (sozinho, pelo horário)"); }
        continue;
      }
      if (e.linxJunto || e.linxJuntoDesfeito || !e.linx) continue;
      const c = calc(t);
      if (!linxDiaProblemas(t, c).length) continue;
      const sp = linxSeparavel(t);
      if (sp) aplicarSeparacao(id, sp, "site (sozinho)");
    }
  }
  // v21g: resumo da conferência no topo do fechamento: uma linha por bloco (bateu / motivo achado / falta explicar)
  function htmlResumoConf(t, c) {
    const tol = S.cfg.tol || 0;
    const lin = [];
    const pr = linxDiaProblemas(t, c);
    if (pr.length) lin.push(["bad", "Linx", "o caixa do Linx juntou 2 dias: separe no aviso vermelho"]);
    const bloco = (k, nome, bruto, dif) => {
      if (bruto == null) return lin.push(["pend", nome, "ainda sem os números"]);
      if (Math.abs(dif) <= tol) return lin.push(["ok", nome, Math.abs(bruto) > tol ? "baixa dada" : "bateu"]);
      let r = null;
      try {
        const tAnt = S.turnos[idDiaAntes("t-" + String(t.data || "").slice(0, 10))];
        r = k === "ze" ? (pagLinx(t) ? motivoZe(t, c, tAnt, null) : null) : k === "gaveta" ? motivoGaveta(t, c) : pagLinx(t) ? motivoCartao(t, c) : null;
      } catch (e) {}
      const tit = r && r.itens && r.itens.length ? r.itens.find((i) => i.v) || r.itens[0] : null;
      lin.push(["bad", nome, `${dtxt(dif)}${r && r.fecha ? " · motivo encontrado" : tit ? " · pista" : ""}${tit ? ": " + tit.tit : ""} · dê baixa no quadro abaixo`]);
    };
    if (pr.length) {
      lin.push(["pend", "Zé, Cartão e Pix, Gaveta", "as diferenças abaixo não são reais enquanto o dia não for separado (botão no aviso vermelho)"]);
    } else {
      bloco("ze", "Zé", c.zeDifBruto, c.zeDif);
      bloco("maq", "Cartão e Pix", c.balMaqDifBruto, c.balMaqDif);
      bloco("gaveta", "Gaveta", c.gDifBruto, c.gDif);
    }
    const sd = c.semDestino != null ? c.semDestino : null;
    if (sd != null && Math.abs(sd) > tol) lin.push(["bad", "Sangrias", sd > 0 ? `${brl(sd)} sem destino (lance em Saídas do caixa)` : `saídas passam a sangria do Linx em ${brl(-sd)}`]);
    const ic = { ok: "✅", bad: "⚠️", pend: "⏳" };
    const ok = lin.every((x) => x[0] === "ok");
    return `<div class="res-conf${ok ? " ok" : ""}"><p class="res-conf-tit">${ok ? "✅ Tudo conferido: pode fechar." : "Conferência do fechamento"}</p>${ok ? "" : `<ul>${lin.map((x) => `<li>${ic[x[0]]} <b>${esc(x[1])}</b>: ${esc(x[2])}</li>`).join("")}</ul>`}</div>`;
  }
  function htmlConferido(t, dis) {
    const e = t.entradas || {};
    if (!(t.status === "fechado" || e.caixaFechadoPor)) return "";
    if (e.conferido) return `<p class="conf-ok">✓ Conferido por <b>${esc(e.conferido.por)}</b> em ${new Date(e.conferido.em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${S.usuario && S.usuario.admin && !dis ? ' <button class="link" type="button" data-act="conferido-x">desfazer</button>' : ""}</p>`;
    if (!(S.usuario && S.usuario.admin) || dis) return "";
    const fechou = (e.caixaFechadoPor || {}).por || "";
    const mesmo = fechou && S.usuario && fechou === S.usuario.nome;
    return `<p class="conf-pend">Conferência do administrador: ${mesmo ? `quem fechou (${esc(fechou)}) não confere o próprio caixa: peça para outra pessoa.` : '<button class="btn small" type="button" data-act="conferido">✓ Marcar como conferido</button>'}</p>`;
  }
  const nomesFormaIf = (c) => ["deb", "cre", "pix", "vale"].filter((k) => c.ifL.por[k]).map(nomeFormaLinx).join(" e ");
  // v23b: diz como o iFood entrou no Linx. O site descobre sozinho; o administrador só mexe se quiser forçar.
  function htmlIfoodLinx(t, c, dis) {
    const n = (t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod === "app").length;
    if (!n || c.linxZe == null) return "";
    const f = c.ifL;
    const pts = [];
    if (f.ze.length) pts.push(`${f.ze.length} como Zé Delivery (${brl(c.ifLinx)})`);
    for (const k of ["din", "pix", "cre", "deb", "vale"]) if (f.por[k]) pts.push(`${f.como === "relatorio" ? f.achados.filter((o) => formaDoRel(o.y.f) === k).length + " " : ""}como ${nomeFormaLinx(k)} (${brl(f.por[k])})`);
    if (f.fora.length) pts.push(`${f.fora.length} ${f.como === "relatorio" ? "não achado(s) no Linx: " + f.fora.slice(0, 6).map((p) => "#" + p.n).join(", ") : "fora do Zé Delivery (forma não identificada)"}`);
    const como = { relatorio: "achei cada venda no relatório do Linx", conta: "pela conta do dia", padrao: "padrão, até o relatório do Linx chegar", manual: "escolhido pelo administrador", nada: "" }[f.como];
    const adm = S.usuario && S.usuario.admin;
    const v = (t.entradas || {}).ifoodNoLinx;
    return `<div class="foot" style="flex-basis:100%"><b>iFood pago no app no Linx:</b> ${pts.length ? esc(pts.join(" · ")) : "não descontado"}${como ? ` <small>(${como})</small>` : ""}${
      adm && !dis
        ? ` <label>Conta do iFood: <select data-iflinx="1"><option value=""${v == null ? " selected" : ""}>automática</option><option value="1"${v === true ? " selected" : ""}>tudo como Zé Delivery</option><option value="0"${v === false ? " selected" : ""}>não descontar</option></select></label>`
        : ""
    }</div>`;
  }
  function htmlLinxDia(t, c, dis) {
    const e = t.entradas || {};
    if (e.linxJunto) {
      const j = e.linxJunto;
      if (j.modo === "anterior")
        return `<div class="linx-dia linx-dia-ok"><p><b>🔗 Linx separado do dia ${ddmm(j.antData)}.</b> O caixa do Linx juntou os 2 dias. Os números deste dia agora são o caixa juntado menos o que o fechamento de ${ddmm(j.antData)} usou, forma por forma${j.por ? `. Feito por ${esc(j.por)}` : ""}.</p>${dis ? "" : '<button class="btn small" type="button" data-act="linx-desfazer">Desfazer</button>'}</div>`;
      return `<div class="linx-dia linx-dia-ok"><p><b>🔗 Linx separado pelo horário.</b> O caixa do Linx juntou mais de um dia. Os números do Linx deste dia agora vêm das ${j.n || ""} vendas feitas entre 06:00 de ${ddmm(t.data)} e 05:59 do dia seguinte (relatório de formas de pagamento)${j.por ? `. Feito por ${esc(j.por)}` : ""}.</p>${dis ? "" : '<button class="btn small" type="button" data-act="linx-desfazer">Desfazer</button>'}</div>`;
    }
    const pr = linxDiaProblemas(t, c);
    if (!pr.length) return "";
    const sep = linxSeparavel(t);
    return `<div class="linx-dia"><p class="linx-dia-tit">⛔ O caixa do Linx NÃO é só deste dia: as diferenças abaixo não são reais.</p><ul>${pr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p><b>Como resolver:</b> ${sep ? (sep.modo === "anterior" ? `toque em <b>Separar do dia ${ddmm(sep.antData)}</b>. O site tira do caixa juntado o que o fechamento de ${ddmm(sep.antData)} já usou, forma por forma, e fica só com este dia.` : `toque em <b>Separar pelo horário</b>. O site troca os números do caixa do Linx pelas ${sep.nVendas} vendas feitas no horário deste dia (06:00 até 05:59), forma por forma.`) : "aperte <b>Puxar do Linx</b>: o robô traz as vendas do horário deste dia e aí aparece o botão Separar pelo horário."}</p>
      ${sep && !dis ? `<button class="btn small primary" type="button" data-act="linx-separar">${sep.modo === "anterior" ? "Separar do dia " + ddmm(sep.antData) : "Separar pelo horário"}</button>` : ""}
      <p class="foot">Para não acontecer de novo: toda noite, feche o caixa no PDV antes de ir embora. De manhã, abra um caixa novo no PDV.</p></div>`;
  }
  function motivoZe(t, c, tAnt, tProx) {
    const pag = pagLinx(t);
    if (!pag || c.linxZe == null || c.zeDifBruto == null) return null;
    const dia = String(t.data || "").slice(0, 10);
    const jH = !!(t.entradas || {}).linxJunto;
    const vs = pag.vendas.filter((x) => jH || !x.ve || x.ve === dia);
    if (!vs.length) return { semDia: true, pag };
    const D = vs.filter((x) => x.f === "ze").map((x) => ({ ...x, u: null }));
    const outras = vs.filter((x) => x.f !== "ze" && !c.ifL.notas.has(x.d + "|" + x.f)).map((x) => ({ ...x, u: null }));
    const P = (t.pedidos || []).filter((p) => entregue(p) && ONLINE.includes(p.p)).map((p) => ({ ...p, u: null }));
    const ifd = (tt, canc) => ((tt && tt.ifoodPedidos) || []).filter((p) => (canc ? p.cancel : !p.cancel) && p.cod === "app" && (p.pg != null || p.v != null)).map((p) => ({ n: p.n, dt: p.dt || "", t: p.pg != null ? p.pg : p.v, u: null }));
    const IF = ifd(t, false).filter((q) => !c.ifNoLinx || c.ifL.ze.some((p) => p.n === q.n));
    const itens = [];
    const add = (k, conf, v, tit, lin, dica) => itens.push({ k, conf, v: r2(v), tit, lin, dica: dica || "" });
    const livre = (l) => l.filter((x) => !x.u);
    const acha = (pool, alvo, ok) => pool.find((x) => !x.u && cts(x.v != null ? x.v : x.t) === cts(alvo) && (!ok || ok(x)));
    // 1) pedido do Zé × venda Delivery com o mesmo valor (primeiro com o nome parecido, depois qualquer nome)
    for (const p of P) { const x = acha(D, p.t, (x) => notaNome(x.cl, p.cl) > 0); if (x) { x.u = p; p.u = x; } }
    for (const p of livre(P)) { const x = acha(D, p.t); if (x) { x.u = p; p.u = x; } }
    // 2) iFood pago no app × venda Delivery "Consumidor Final" com o mesmo valor
    for (const q of IF) { const x = acha(D, q.t, ehCF) || acha(D, q.t); if (x) { x.u = q; q.u = x; x.ifood = true; } }
    // 3) mesmo cliente com valor um pouco diferente (centavos, frete, desconto)
    const linD = (x) => ({ nota: x.d, cl: x.cl, forma: nomeFormaLinx(x.f), v: x.v });
    const linP = (p, extra) => ({ ped: p.n, hora: String(p.dt || "").slice(11, 16), cl: p.cl || "", forma: PG[p.p] || p.p, v: p.t, ...(extra || {}) });
    const linI = (q, extra) => ({ ped: "iFood #" + q.n, hora: String(q.dt || "").slice(11, 16), cl: "iFood", forma: "iFood pago no app", v: q.t, ...(extra || {}) });
    // 3b) um pedido lançado em duas notas / dois pedidos do mesmo cliente numa nota só (a conta não muda, só avisa)
    const div = [], junt = [];
    for (const p of livre(P)) {
      const xs = livre(D).filter((x) => notaNome(x.cl, p.cl) > 0);
      let par = null;
      for (let a = 0; a < xs.length && !par; a++) for (let b = a + 1; b < xs.length && !par; b++) if (cts(xs[a].v + xs[b].v) === cts(p.t)) par = [xs[a], xs[b]];
      if (par) { par.forEach((x) => (x.u = p)); p.u = par[0]; div.push(linP(p, { nota: par.map((x) => x.d).join(" + ") })); }
    }
    for (const x of livre(D).filter((x) => !ehCF(x))) {
      const ps = livre(P).filter((p) => notaNome(x.cl, p.cl) > 0);
      let par = null;
      for (let a = 0; a < ps.length && !par; a++) for (let b = a + 1; b < ps.length && !par; b++) if (cts(ps[a].t + ps[b].t) === cts(x.v)) par = [ps[a], ps[b]];
      if (par) { x.u = par[0]; par.forEach((p) => (p.u = x)); junt.push(...par.map((p) => linP(p, { nota: x.d }))); }
    }
    if (div.length) add("dividido", "certo", 0, `${div.length} ${plural(div.length, "pedido foi lançado", "pedidos foram lançados")} em duas notas`, div, "Não muda a conta: só para saber.");
    if (junt.length) add("juntado", "certo", 0, "Pedidos do mesmo cliente lançados numa nota só", junt, "Não muda a conta: só para saber.");
    // 2b) pagamento dividido: a mesma nota aparece no Zé e em outra forma (parte Zé Delivery, parte Pix/cartão/dinheiro)
    const misto = [];
    for (const p of livre(P)) {
      for (const x of livre(D)) {
        const y = outras.find((y) => !y.u && y.d === x.d && cts(x.v + y.v) === cts(p.t));
        if (y) { x.u = p; y.u = p; p.u = x; misto.push({ p, x, y }); break; }
      }
    }
    if (misto.length) add("misto", "certo", -somaV(misto.map((o) => o.y)), `${misto.length} ${plural(misto.length, "pedido pago no app foi lançado", "pedidos pagos no app foram lançados")} com pagamento dividido`, misto.map(({ p, x, y }) => linP(p, { nota: x.d, formaLinx: `Zé ${brl(x.v)} + ${nomeFormaLinx(y.f)} ${brl(y.v)}` })), "Pago todo no app, mas no Linx parte foi para outra forma.");
    for (const p of livre(P)) {
      let m = null;
      for (const x of livre(D)) if (notaNome(x.cl, p.cl) > 0 && Math.abs(x.v - p.t) <= Math.max(1, p.t * 0.3) && (!m || Math.abs(x.v - p.t) < Math.abs(m.v - p.t))) m = x;
      if (m) {
        m.u = p; p.u = m;
        const dv = r2(m.v - p.t);
        add(Math.abs(dv) < 1 ? "cent" : "valor", Math.abs(dv) < 1 || notaNome(m.cl, p.cl) >= 2 ? "certo" : "provavel", dv, Math.abs(dv) < 1 ? "Diferença de centavos" : "Pedido lançado com valor diferente", [linP(p, { linx: m.v, nota: m.d })]);
      }
    }
    // iFood × venda "Consumidor Final": centavos (até R$ 1) e depois cupom/desconto (até 25%)
    for (const lim of [1, null]) {
      for (const q of livre(IF)) {
        let m = null;
        const max = lim || Math.max(5, q.t * 0.25);
        for (const x of livre(D)) if (ehCF(x) && Math.abs(x.v - q.t) < max && (!m || Math.abs(x.v - q.t) < Math.abs(m.v - q.t))) m = x;
        if (m) { m.u = q; q.u = m; m.ifood = true; m.dv = r2(m.v - q.t); m.cupom = !lim; }
      }
    }
    // iFood: se o site já desconta o iFood do Zé do Linx (caixa marcada), o que achou é o esperado; senão vira motivo
    const ifAchados = D.filter((x) => x.ifood);
    const centIf = ifAchados.filter((x) => x.dv && !x.cupom);
    const cupIf = ifAchados.filter((x) => x.dv && x.cupom);
    if (c.ifNoLinx) {
      if (centIf.length) add("cent", "certo", somaV(centIf, "dv"), "Diferença de centavos (iFood)", centIf.map((x) => linI(x.u, { linx: x.v, nota: x.d })));
      if (cupIf.length) add("cupom", "provavel", somaV(cupIf, "dv"), `${cupIf.length} ${plural(cupIf.length, "venda do iFood foi lançada", "vendas do iFood foram lançadas")} com valor diferente do que o cliente pagou`, cupIf.map((x) => linI(x.u, { linx: x.v, nota: x.d })), "Cupom ou desconto: no Linx entrou o preço cheio (ou outro valor). Lance pelo total pago pelo cliente.");
    } else if (ifAchados.length) {
      add("ifood", ifAchados.every(ehCF) ? "certo" : "provavel", somaV(ifAchados), `${ifAchados.length} ${plural(ifAchados.length, "venda do iFood lançada", "vendas do iFood lançadas")} no Linx como Zé Delivery`, ifAchados.map((x) => linI(x.u, { linx: x.v, nota: x.d })), "O iFood pago no app foi finalizado no Linx na forma Zé Delivery.");
    }
    // 4) pedido do Zé pago no app que não está no Delivery do Linx
    const semLanc = [], outraF = [];
    for (const p of livre(P)) {
      const x = acha(outras, p.t, (x) => notaNome(x.cl, p.cl) > 0);
      if (x) { x.u = p; outraF.push({ p, x }); } else semLanc.push(p);
    }
    // não está aqui: foi lançado no caixa do dia seguinte? ou como "Consumidor Final" em outra forma?
    const pagP = pagLinx(tProx);
    const prox = pagP ? pagP.vendas.map((x) => ({ ...x, u: null })) : [];
    const noProx = [], outraCF = [];
    for (const p of semLanc.slice()) {
      const x = acha(prox, p.t, (x) => notaNome(x.cl, p.cl) > 0);
      if (x) { x.u = p; noProx.push({ p, x }); semLanc.splice(semLanc.indexOf(p), 1); continue; }
      const y = acha(outras, p.t, ehCF);
      if (y) { y.u = p; outraCF.push({ p, x: y }); semLanc.splice(semLanc.indexOf(p), 1); }
    }
    if (noProx.length)
      add("proxTurno", "certo", -somaV(noProx.map((o) => o.p), "t"), `${noProx.length} ${plural(noProx.length, "pedido foi lançado", "pedidos foram lançados")} no caixa do dia seguinte`, noProx.map(({ p, x }) => linP(p, { linx: x.v, nota: x.d, formaLinx: nomeFormaLinx(x.f) + " (dia " + String(x.ve || x.em).slice(8, 10) + "/" + String(x.ve || x.em).slice(5, 7) + ")" })), "O caixa deste dia fechou antes de lançar. No outro dia ele aparece como sobra.");
    if (outraCF.length)
      add("outraFormaCF", "provavel", -somaV(outraCF.map((o) => o.p), "t"), `${outraCF.length} ${plural(outraCF.length, "pedido pago no app pode ter sido lançado", "pedidos pagos no app podem ter sido lançados")} sem nome, com outra forma`, outraCF.map(({ p, x }) => linP(p, { linx: x.v, nota: x.d, formaLinx: nomeFormaLinx(x.f) + " (Consumidor Final)" })), "Mesmo valor, mas sem o nome do cliente: confira a nota no Linx.");
    if (outraF.length)
      add("outraForma", "certo", -somaV(outraF.map((o) => o.p), "t"), `${outraF.length} ${plural(outraF.length, "pedido pago no app foi lançado", "pedidos pagos no app foram lançados")} com outra forma no Linx`, outraF.map(({ p, x }) => linP(p, { linx: x.v, nota: x.d, formaLinx: nomeFormaLinx(x.f) })), "No Linx deveria ser Zé Delivery.");
    if (semLanc.length) {
      const algumIgual = semLanc.some((p) => vs.some((x) => cts(x.v) === cts(p.t)));
      add("naoLancado", algumIgual ? "provavel" : "certo", -somaV(semLanc, "t"), `${semLanc.length} ${plural(semLanc.length, "pedido do Zé pago no app não foi lançado", "pedidos do Zé pagos no app não foram lançados")} no Linx`, semLanc.map((p) => linP(p)), "Nenhuma venda no Linx com esse valor e esse cliente.");
    }
    // 5) iFood descontado pelo site (caixa marcada) que não está no Delivery
    if (c.ifNoLinx) {
      const r = livre(IF);
      const fora = r.map((q) => ({ q, x: acha(outras, q.t, ehCF) })).filter((o) => o.x);
      fora.forEach((o) => (o.x.u = o.q));
      const proxIf = [];
      for (const q of r.filter((q) => !fora.some((o) => o.q === q))) { const x = acha(prox, q.t, (x) => x.f === "ze" && ehCF(x)); if (x) { x.u = q; proxIf.push({ q, x }); } }
      if (proxIf.length) add("ifoodProx", "provavel", -somaV(proxIf.map((o) => o.q), "t"), `${proxIf.length} ${plural(proxIf.length, "venda do iFood foi lançada", "vendas do iFood foram lançadas")} no caixa do dia seguinte`, proxIf.map(({ q, x }) => linI(q, { linx: x.v, nota: x.d })), "No outro dia ela aparece como sobra.");
      let nada = r.filter((q) => !fora.some((o) => o.q === q) && !proxIf.some((o) => o.q === q));
      // v2026.12.29x: sobraram poucos iFood e UMA venda sem nome no Zé do Linx, com valor parecido: é ela, lançada com valor errado
      const cfs = livre(D).filter(ehCF), somaIf = somaV(nada, "t");
      if (nada.length && nada.length <= 3 && cfs.length === 1 && cts(cfs[0].v) !== cts(somaIf) && Math.abs(cfs[0].v - somaIf) <= Math.max(10, somaIf * 0.4)) {
        const x = cfs[0];
        x.u = nada[0];
        add("ifoodValor", "provavel", r2(x.v - somaIf), nada.length === 1 ? `1 pedido do iFood de ${brl(somaIf)} foi lançado no Linx por ${brl(x.v)} (nota ${x.d})` : `${nada.length} pedidos do iFood somam ${brl(somaIf)}, mas no Linx só há uma venda de ${brl(x.v)} para eles (nota ${x.d})`, nada.map((q) => linI(q)), "A venda do iFood foi lançada no Linx com valor diferente do que o cliente pagou, ou um dos pedidos ficou sem lançar.");
        nada = [];
      }
      if (fora.length) add("ifoodOutra", "certo", -somaV(fora.map((o) => o.q), "t"), `${fora.length} ${plural(fora.length, "venda do iFood foi lançada", "vendas do iFood foram lançadas")} com outra forma (não como Zé)`, fora.map(({ q, x }) => linI(q, { linx: x.v, nota: x.d, formaLinx: nomeFormaLinx(x.f) })), "O site desconta do Zé todo o iFood pago no app; estas entraram no Linx em outra forma.");
      if (nada.length) add("ifoodNao", "provavel", -somaV(nada, "t"), `${nada.length} ${plural(nada.length, "venda do iFood não aparece", "vendas do iFood não aparecem")} no Linx com o valor pago`, nada.map((q) => linI(q)), "Pode ter sido lançada com outro valor (cupom) ou não lançada.");
    }
    // 6) vendas Delivery do Linx sem pedido: de onde vieram?
    const resto = livre(D);
    const grupo = (k, conf, tit, l, dica) => l.length && add(k, conf, somaV(l.map((o) => o.x)), tit, l.map((o) => o.lin), dica);
    const sobra = { entrega: [], canc: [], ifCanc: [], ifOntem: [], zeOntem: [], dup: [], cf: [], sem: [] };
    const naEntrega = (t.pedidos || []).filter((p) => entregue(p) && !ONLINE.includes(p.p)).map((p) => ({ ...p, u: null }));
    const cancZe = (t.pedidos || []).filter((p) => !entregue(p)).map((p) => ({ ...p, u: null }));
    const ifC = [...ifd(t, true), ...ifd(tAnt, true)];
    const ifA = ifd(tAnt, false);
    const zeA = ((tAnt && tAnt.pedidos) || []).filter((p) => entregue(p)).map((p) => ({ ...p, u: null }));
    const ok = D.filter((x) => x.u && !x.ifood);
    for (const x of resto) {
      let y;
      if ((y = acha(naEntrega, x.v, (p) => notaNome(x.cl, p.cl) > 0))) { y.u = x; sobra.entrega.push({ x, lin: linP(y, { nota: x.d }) }); continue; }
      if ((y = acha(cancZe, x.v))) { y.u = x; sobra.canc.push({ x, lin: linP(y, { nota: x.d, st: y.st || "cancelado" }), certo: notaNome(x.cl, y.cl) > 0 }); continue; }
      if (ehCF(x) && (y = acha(ifC, x.v))) { y.u = x; sobra.ifCanc.push({ x, lin: linI(y, { nota: x.d, st: "cancelado no iFood" }) }); continue; }
      if (ehCF(x) && (y = acha(ifA, x.v))) { y.u = x; sobra.ifOntem.push({ x, lin: linI(y, { nota: x.d, ontem: true }) }); continue; }
      if (!ehCF(x) && (y = acha(zeA, x.v, (p) => notaNome(x.cl, p.cl) > 0))) { y.u = x; sobra.zeOntem.push({ x, lin: linP(y, { nota: x.d, ontem: true }) }); continue; }
      const d = ok.find((o) => cts(o.v) === cts(x.v) && ((o.cpf && o.cpf === x.cpf) || notaNome(o.cl, x.cl) >= 2));
      if (d) { sobra.dup.push({ x, lin: { nota: x.d, cl: x.cl, v: x.v, dup: d.d } }); continue; }
      (ehCF(x) ? sobra.cf : sobra.sem).push({ x, lin: linD(x) });
    }
    const pl = (l, um, varios) => `${l.length} ${plural(l.length, um, varios)}`;
    grupo("entregaComoZe", "certo", pl(sobra.entrega, "pedido pago na entrega foi lançado", "pedidos pagos na entrega foram lançados") + " como Zé Delivery", sobra.entrega, "Foi pago na entrega (dinheiro/cartão), mas no Linx entrou como pago no app.");
    grupo("cancFicou", sobra.canc.every((o) => o.certo) ? "certo" : "provavel", pl(sobra.canc, "pedido cancelado no Zé ficou", "pedidos cancelados no Zé ficaram") + " no Linx", sobra.canc, "Cancelar a venda no Linx ou dar baixa.");
    grupo("ifoodCanc", "provavel", pl(sobra.ifCanc, "iFood cancelado ficou", "iFood cancelados ficaram") + " no Linx", sobra.ifCanc, "Cancelar a venda no Linx ou dar baixa.");
    grupo("ifoodOntem", "provavel", pl(sobra.ifOntem, "venda do iFood de ontem foi lançada", "vendas do iFood de ontem foram lançadas") + " hoje como Zé", sobra.ifOntem, "Confira no iFood de ontem: são os mesmos valores.");
    grupo("zeOntem", "provavel", pl(sobra.zeOntem, "pedido do Zé de ontem foi lançado", "pedidos do Zé de ontem foram lançados") + " hoje", sobra.zeOntem, "Mesmo cliente e mesmo valor de um pedido de ontem.");
    grupo("dup", "certo", pl(sobra.dup, "venda foi lançada duas vezes", "vendas foram lançadas duas vezes"), sobra.dup, "Mesmo cliente e mesmo valor em duas notas.");
    grupo("cfSemPedido", "provavel", pl(sobra.cf, 'venda "Consumidor Final" lançada', 'vendas "Consumidor Final" lançadas') + " como Zé sem pedido no Zé", sobra.cf, "Sem nome de cliente: costuma ser iFood (de outro dia) ou balcão finalizado como Zé.");
    grupo("semPedido", "provavel", pl(sobra.sem, "venda Zé no Linx não tem", "vendas Zé no Linx não têm") + " pedido no site", sobra.sem, "Pode ser pedido de outro dia ou pedido que não foi recebido no site.");
    // conta: o que o PDF tem no Delivery tem que ser o mesmo Zé do fechamento do Linx
    const somaD = somaV(D);
    const dPdf = r2(c.linxZe - somaD);
    if (Math.abs(dPdf) > 0.02) add("pdf", "provavel", dPdf, "O relatório de formas não tem o mesmo Zé do fechamento", [{ cl: `Delivery no relatório ${brl(somaD)} × Zé do fechamento ${brl(c.linxZe)}`, v: dPdf }], "Puxe de novo o relatório do mesmo turno.");
    const soma = somaV(itens);
    const falta = r2(c.zeDifBruto - soma);
    const fecha = Math.abs(falta) <= 0.02;
    return { pag, itens, soma, falta, fecha, certo: fecha && itens.length > 0 && itens.every((i) => i.conf === "certo"), dif: c.zeDifBruto, n: { D: D.length, P: P.length, ok: ok.length } };
  }

  // Cartão e Pix: vendas de Crédito/Débito/Pix do Linx × vendas da Stone (se importadas venda a venda)
  function motivoCartao(t, c) {
    const pag = pagLinx(t);
    if (!pag || c.balMaqDifBruto == null) return null;
    const dia = String(t.data || "").slice(0, 10);
    const jH = !!(t.entradas || {}).linxJunto;
    const vs = pag.vendas.filter((x) => (jH || !x.ve || x.ve === dia) && !c.ifL.notas.has(x.d + "|" + x.f));
    const L = vs.filter((x) => ["cre", "deb", "pix"].includes(x.f)).map((x) => ({ ...x, u: null }));
    const din = vs.filter((x) => x.f === "din").map((x) => ({ ...x, u: null }));
    const eS = t.entradas || {};
    const sR = eS.stoneRobo || null;
    // v21c: sem planilha importada, usa as vendas que o robô da Stone já leu (venda a venda, com a maquininha)
    const transBase = (eS.stone && eS.stone.trans && eS.stone.trans.length ? eS.stone.trans : (sR && sR.trans) || []);
    const trans = transBase.map((x) => ({ ...x, u: null }));
    const itens = [];
    const add = (k, conf, v, tit, lin, dica) => itens.push({ k, conf, v: r2(v), tit, lin, dica: dica || "" });
    const linD = (x, extra) => ({ nota: x.d, cl: x.cl, forma: nomeFormaLinx(x.f), v: x.v, ...(extra || {}) });
    const dif = c.balMaqDifBruto;
    const nomeM = (id) => ((maqs().find((m) => m.id === id) || {}).nome) || id;
    // valor digitado na maquininha diferente do que a Stone mostra (erro de digitação ou relatório de outro horário)
    if (sR && sR.tot && !(eS.stone && eS.stone.trans && eS.stone.trans.length)) {
      const mq = ((eS.balcao || {}).maqs) || {};
      const lin = [];
      let soma = 0;
      for (const id of new Set([...Object.keys(mq), ...Object.keys(sR.tot)])) {
        const dig = mq[id] == null || mq[id] === "" ? null : r2(Number(mq[id]));
        const st = r2(Number(sR.tot[id] || 0));
        if (dig == null && !st) continue;
        const d = r2((dig || 0) - st);
        if (Math.abs(d) < 0.01) continue;
        soma = r2(soma + d);
        lin.push({ cl: nomeM(id), forma: dig == null ? "em branco no site" : "digitado " + brl(dig), st: "Stone " + brl(st), v: Math.abs(d) });
      }
      if (lin.length) add("digitado", "certo", soma, `${lin.length} ${plural(lin.length, "maquininha digitada", "maquininhas digitadas")} diferente do que a Stone mostra`, lin, "Confira o relatório da maquininha: valor digitado errado, ou relatório tirado antes/depois do fechamento.");
    }
    if (trans.length) {
      const tp = (s) => (/d[ée]b/i.test(s) ? "deb" : /cr[ée]d/i.test(s) ? "cre" : /pix/i.test(s) ? "pix" : "");
      for (const x of L) { const s = trans.find((s) => !s.u && cts(s.v) === cts(x.v) && tp(s.tp) === x.f) || trans.find((s) => !s.u && cts(s.v) === cts(x.v)); if (s) { s.u = x; x.u = s; } }
      // pago na entrega com cartão passa na maquininha do motoboy (não está nas vendas do balcão)
      const ent = (t.pedidos || []).filter((p) => entregue(p) && p.p === "cartao").map((p) => ({ ...p, u: null }));
      for (const x of L.filter((x) => !x.u)) { const p = ent.find((p) => !p.u && cts(p.t) === cts(x.v)); if (p) { p.u = x; x.u = p; } }
      const semStone = L.filter((x) => !x.u);
      const semLinx = trans.filter((s) => !s.u);
      const comoDin = semLinx.map((s) => ({ s, x: din.find((x) => !x.u && cts(x.v) === cts(s.v)) })).filter((o) => o.x);
      comoDin.forEach((o) => (o.x.u = o.s));
      let sl = semLinx.filter((s) => !comoDin.some((o) => o.s === s));
      const entZe = (t.pedidos || []).filter((p) => entregue(p) && p.p === "cartao" && !p.u).map((p) => ({ ...p, u: null }));
      const comoZe = [];
      for (const s of sl) { const p = entZe.find((p) => !p.u && cts(p.t) === cts(s.v)); if (p) { p.u = s; comoZe.push({ s, p }); } }
      if (comoZe.length) {
        add("cartaoComoZe", "provavel", somaV(comoZe.map((o) => o.s)), `${comoZe.length} ${plural(comoZe.length, "pedido do Zé pago no cartão na entrega foi lançado", "pedidos do Zé pagos no cartão na entrega foram lançados")} no Linx como Zé (e não como cartão)`, comoZe.map((o) => ({ ped: o.p.id || o.p.n || "", hora: String(o.s.dt || "").slice(11, 16), cl: nomeM(o.s.m), v: o.s.v })), "Passou na maquininha do motoboy, mas no Linx ficou na forma Zé Delivery.");
        sl = sl.filter((s) => !comoZe.some((o) => o.s === s));
      }
      if (comoDin.length) add("cartaoComoDin", "provavel", somaV(comoDin.map((o) => o.s)), `${comoDin.length} ${plural(comoDin.length, "venda passou", "vendas passaram")} no cartão e ${plural(comoDin.length, "foi lançada", "foram lançadas")} como Dinheiro`, comoDin.map((o) => linD(o.x, { st: "Stone " + String(o.s.dt || "").slice(11, 16) })), "Mesmo valor no Dinheiro do Linx e na maquininha.");
      if (sl.length) add("stoneSemLinx", "provavel", somaV(sl), `${sl.length} ${plural(sl.length, "venda da maquininha não está", "vendas da maquininha não estão")} no Linx como cartão/Pix`, sl.map((s) => ({ hora: String(s.dt || "").slice(11, 16), cl: [s.m ? nomeM(s.m) : "", s.tp || "Stone"].filter(Boolean).join(" · "), v: s.v })), "Venda não lançada, ou lançada com outro valor ou outra forma.");
      if (semStone.length) add("linxSemStone", "provavel", -somaV(semStone), `${semStone.length} ${plural(semStone.length, "venda no Linx como cartão/Pix não passou", "vendas no Linx como cartão/Pix não passaram")} na maquininha`, semStone.map((x) => linD(x)), "Pode ter sido paga em dinheiro, Pix direto na conta, ou lançada duas vezes.");
    } else {
      // sem o extrato da Stone: aponta só o que se repete (pista para conferir na Stone)
      const rep = [];
      const ord = L.slice().sort((a, b) => Number(a.d) - Number(b.d));
      for (let i = 0; i < ord.length; i++)
        for (let j = i + 1; j < ord.length && Number(ord[j].d) - Number(ord[i].d) <= 15; j++)
          if (cts(ord[i].v) === cts(ord[j].v) && !ord[j].u) { ord[j].u = ord[i]; rep.push({ a: ord[i], b: ord[j] }); }
      if (rep.length && dif < 0) {
        const pool = rep.map((r) => ({ ...r, t: r.b.v }));
        const cb = dif < 0 ? combos(pool, -dif, Math.min(4, pool.length), 1)[0] : null;
        add("repetido", "provavel", 0, `${rep.length} ${plural(rep.length, "valor repetido", "valores repetidos")} em notas seguidas`, rep.map((r) => linD(r.b, { dup: r.a.d, formaA: nomeFormaLinx(r.a.f) })), (cb ? `Juntos, ${cb.length === rep.length ? "eles" : "alguns deles"} somam exatamente a falta. ` : "") + "Confira na Stone se passou uma vez só (pagamento dividido ou lançamento duplicado).");
      }
    }
    // dinheiro × cartão/Pix trocados: a gaveta tem a diferença ao contrário (sobra numa, falta na outra)
    let troca = false;
    const gd = c.gDifBruto;
    if (!trans.length && gd != null && Math.abs(dif) > 0.05 && Math.abs(r2(gd + dif)) <= Math.max(0.5, S.cfg.tol || 0)) {
      troca = true;
      const pool = (dif < 0 ? L : din).map((x) => ({ ...x, t: x.v }));
      const cb = combos(pool, Math.abs(dif), Math.min(3, pool.length), 3);
      add("trocaDin", "provavel", dif, dif < 0 ? "Venda paga em dinheiro foi lançada como cartão/Pix" : "Venda paga no cartão/Pix foi lançada como dinheiro", cb.length === 1 ? cb[0].map((x) => linD(x)) : [{ cl: `Gaveta ${dtxt(gd)} × Cartão e Pix ${dtxt(dif)}`, v: Math.abs(dif) }], `A gaveta tem ${dtxt(gd)} e o Cartão/Pix ${dtxt(dif)}: o mesmo valor ao contrário.${cb.length === 1 ? " Estas vendas somam exatamente esse valor: confira a forma de pagamento delas." : ""}`);
    } else if (!trans.length && Math.abs(dif) >= 1) {
      // v21c: sem a Stone, procura no Linx e nos pedidos UMA venda com exatamente o valor da diferença (igual ao Zé).
      const alvo = Math.abs(dif);
      const pool = [];
      const hm = (s) => String(s || "").slice(11, 16);
      if (dif > 0) {
        // entrou mais nas maquininhas do que o Linx tem em cartão/Pix
        din.forEach((x) => pool.push({ t: x.v, k: "din", lin: linD(x), tit: "Venda lançada no Linx como Dinheiro, provavelmente paga no cartão/Pix" }));
        vs.filter((x) => x.f === "ze" && /consumidor final/i.test(x.cl || "")).forEach((x) => pool.push({ t: x.v, k: "zeCF", lin: linD(x), tit: "Venda lançada no Linx como Zé (Consumidor Final), provavelmente paga na maquininha" }));
        (t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod !== "app").forEach((p) => pool.push({ t: p.pg || p.v, k: "ifEnt", lin: { ped: "iFood #" + p.n, hora: hm(p.dt), cl: "iFood pago na entrega", v: p.pg || p.v }, tit: "Pedido do iFood pago na entrega (na maquininha) sem cartão/Pix no Linx" }));
        (t.pedidos || []).filter((p) => entregue(p) && p.p === "cartao").forEach((p) => pool.push({ t: p.t, k: "zeCar", lin: { ped: p.n, hora: hm(p.dt), cl: p.cl || "", forma: "Zé pago no cartão na entrega", v: p.t }, tit: "Pedido do Zé pago no cartão na entrega que pode não estar no Linx como cartão" }));
        // total de uma maquininha igual à sobra: digitada em dobro ou relatório de outro dia
        const mqD = ((eS.balcao || {}).maqs) || {};
        for (const m of maqs()) if (mqD[m.id] != null && Number(mqD[m.id]) > 0) pool.push({ t: Number(mqD[m.id]), k: "maqDup", lin: { cl: m.nome, forma: "total digitado", v: Number(mqD[m.id]) }, tit: `O total da ${m.nome} é igual à sobra: confira se foi digitado em dobro ou se o relatório é de outro dia` });
      } else {
        // entrou menos nas maquininhas do que o Linx tem em cartão/Pix
        L.forEach((x) => pool.push({ t: x.v, k: "car", lin: linD(x), tit: `Venda lançada no Linx como ${nomeFormaLinx(x.f)} que não passou na maquininha` }));
      }
      const iguais = pool.filter((o) => o.t > 0 && cts(o.t) === cts(alvo));
      // prioridade: o que mais costuma acontecer na loja
      const ordem = ["maqDup", "din", "ifEnt", "zeCF", "car", "zeCar"];
      iguais.sort((a, b) => ordem.indexOf(a.k) - ordem.indexOf(b.k));
      if (iguais.length === 1) {
        const o = iguais[0];
        add("unica", "provavel", dif, o.tit, [o.lin], o.k === "din" ? "Confira a gaveta: ela deve ter falta desse mesmo valor." : o.k === "car" ? "Pode ter sido paga em dinheiro, Pix direto na conta da loja, ou não passou na maquininha." : "Confira no relatório da maquininha se essa venda passou nela.");
      } else if (iguais.length > 1) {
        add("varias", "provavel", 0, `${iguais.length} vendas têm exatamente o valor da ${dif > 0 ? "sobra" : "falta"}: confira qual delas`, iguais.slice(0, 8).map((o) => ({ ...o.lin, forma: (o.lin.forma ? o.lin.forma + " · " : "") + o.tit.replace(/,.*$/, "") })), "Uma delas provavelmente foi paga numa forma e lançada em outra.");
      } else {
        // duas vendas que somam a diferença (só como pista)
        const cb = combos(pool.filter((o) => o.t > 0), alvo, Math.min(2, pool.length), 3);
        if (cb.length === 1) add("par", "provavel", 0, "Estas 2 vendas somam exatamente a diferença", cb[0].map((o) => ({ ...o.lin, forma: (o.lin.forma ? o.lin.forma + " · " : "") + o.tit.replace(/,.*$/, "") })), "Confira a forma de pagamento delas.");
      }
      if (dif < 0) {
        const mqD = ((eS.balcao || {}).maqs) || {};
        const dia0 = String(t.data || "").slice(0, 10);
        const recentes = Object.values(S.turnos || {}).filter((x) => x && x.data && x.data < dia0 && x.data >= new Date(Date.parse(dia0 + "T12:00:00Z") - 7 * 86400000).toISOString().slice(0, 10));
        const brancas = maqs().filter((m) => (mqD[m.id] == null || mqD[m.id] === "") && recentes.some((x) => Number((((x.entradas || {}).balcao || {}).maqs || {})[m.id] || 0) > 0));
        if (brancas.length) add("maqBranca", "provavel", 0, `${brancas.length === 1 ? "A " + brancas[0].nome + " está em branco" : brancas.map((m) => m.nome).join(", ") + " estão em branco"}, mas teve vendas nos últimos dias`, brancas.map((m) => ({ cl: m.nome, forma: "em branco hoje", v: 0 })), "Se ela foi usada hoje, digite o total do relatório dela: a falta deve sumir.");
      }
    } else if (!trans.length && Math.abs(dif) > 0.009 && Math.abs(dif) < 1) {
      add("centavos", "certo", dif, "Centavos de arredondamento", [{ cl: "diferença pequena", v: Math.abs(dif) }], "");
    }
    // v2026.12.18a: uma forma INTEIRA do Linx não passou nas maquininhas (ex.: Vale-refeição R$ 90,36 lançado no Linx, nada na Stone).
    // Se a falta é o total dessa forma (até 50 centavos de diferença), o motivo é certo e a equipe já pode dar baixa.
    let formaInt = false;
    if (dif < 0 && !itens.some((i) => i.v)) {
      const vend = (((t.entradas || {}).balcao || {}).vendas) || {};
      const FORMAS = [["vale", "Vale-refeição / alimentação", "Foi passado na maquininha própria do vale (fora da Stone) ou a forma de pagamento foi escolhida errada no Linx."], ["pix", "Pix", "Pago fora das maquininhas (Pix direto na conta da loja) ou forma escolhida errada no Linx."], ["cre", "Crédito", "Passado em outra maquininha (que não está no site) ou forma escolhida errada no Linx."], ["deb", "Débito", "Passado em outra maquininha (que não está no site) ou forma escolhida errada no Linx."]];
      for (const [k, nome, dica] of FORMAS) {
        const v = r2(Number(vend[k] || 0));
        if (!(v > 0) || Math.abs(r2(dif + v)) > 0.5) continue;
        const lin = vs.filter((x) => x.f === k).map((x) => linD(x));
        add("formaInteira", "certo", -v, `Todo o ${nome} do Linx (${brl(v)}) não passou nas maquininhas Stone`, lin.length ? lin : [{ cl: nome + " no Linx", v }], dica);
        const res = r2(dif + v);
        if (Math.abs(res) > 0.009) add("centavos", "certo", res, "Centavos de arredondamento", [{ cl: "diferença pequena", v: Math.abs(res) }], "");
        formaInt = true;
        break;
      }
    }
    const soma = somaV(itens);
    const falta = r2(dif - soma);
    const fecha = (trans.length > 0 || troca || formaInt || itens.some((i) => i.k === "unica" || (i.k === "centavos" && !formaInt))) && Math.abs(falta) <= 0.02;
    return { pag, itens, soma, falta, fecha, certo: fecha && itens.length > 0 && itens.every((i) => i.conf === "certo"), dif, semStone: !trans.length };
  }
  // v21g: motivo da sobra/falta da GAVETA, com o mesmo jeito do Zé e das maquininhas.
  // dif = contado − esperado (positivo = sobra). Procura: troco inicial diferente do fechamento anterior,
  // dinheiro × cartão trocados (maquininhas com o valor ao contrário), saída/sangria lançada só num lado,
  // venda em dinheiro com o mesmo valor, pedido do Zé pago em dinheiro na entrega, centavos.
  function motivoGaveta(t, c) {
    const dif = c.gDifBruto;
    if (dif == null) return null;
    const e = t.entradas || {};
    const g = e.gaveta || {};
    const dia = String(t.data || "").slice(0, 10);
    const pag = pagLinx(t);
    const itens = [];
    const add = (k, conf, v, tit, lin, dica) => itens.push({ k, conf, v: r2(v), tit, lin, dica: dica || "" });
    const alvo = Math.abs(dif);
    if (alvo < 0.01) return null;
    if (alvo < 1) {
      add("centavos", "certo", dif, "Centavos de troco", [{ cl: "diferença pequena", v: alvo }], "");
      return { pag, itens, soma: dif, falta: 0, fecha: true, certo: true, dif };
    }
    // 1) troco inicial diferente do que o fechamento anterior contou
    const ant = S.turnos[idDiaAntes("t-" + dia)];
    const contAnt = ant && ant.entradas && ant.entradas.gaveta ? ant.entradas.gaveta.contagem : null;
    if (contAnt != null && g.saldoInicial != null && Math.abs(r2(contAnt - g.saldoInicial)) >= 0.01) {
      const d = r2(contAnt - g.saldoInicial);
      const bate = cts(d) === cts(dif);
      add("troco", bate ? "certo" : "provavel", d, `O caixa abriu com ${brl(g.saldoInicial)} no Linx, mas o fechamento de ${ddmm(ant.data)} contou ${brl(contAnt)}`, [{ cl: "Troco inicial no Linx", forma: "fechamento anterior " + brl(contAnt), v: Math.abs(d) }], "A gaveta tinha o dinheiro do fechamento anterior; o Linx começou com outro valor.");
    }
    let resto = r2(dif - somaV(itens));
    const fechou = () => Math.abs(resto) <= 0.02;
    // 2) dinheiro × cartão trocados: maquininhas com a mesma diferença ao contrário
    const md = c.balMaqDifBruto;
    if (!fechou() && md != null && Math.abs(r2(resto + md)) <= 0.5) {
      add("trocaCartao", "provavel", resto, resto < 0 ? "Venda paga no cartão/Pix foi lançada no Linx como dinheiro" : "Venda paga em dinheiro foi lançada no Linx como cartão/Pix", [{ cl: `Gaveta ${dtxt(resto)} × Cartão e Pix ${dtxt(md)}`, v: Math.abs(resto) }], "O mesmo valor sobra num lado e falta no outro.");
      resto = r2(dif - somaV(itens));
    }
    if (!fechou()) {
      const a = Math.abs(resto);
      const cand = [];
      // 3) saídas lançadas no site × sangrias do Linx
      const sgL = ((e.linx || {}).sangrias || []).map((x) => Math.abs(x.valor || 0));
      const sai = Array.isArray(e.saidas) ? e.saidas : [];
      if (resto < 0) {
        sai.filter((x) => cts(x.valor) === cts(a) && !sgL.some((v) => cts(v) === cts(x.valor))).forEach((x) => cand.push({ k: "saidaSemSangria", tit: "Dinheiro tirado da gaveta (saída lançada no site) sem sangria no Linx", lin: { cl: nomeCat(x.cat), forma: detSaida(x), v: x.valor }, dica: "Lance a sangria no Linx ou dê baixa com este motivo." }));
      } else {
        ((e.linx || {}).sangrias || []).filter((x) => cts(Math.abs(x.valor || 0)) === cts(a)).forEach((x) => cand.push({ k: "sangriaSemSair", tit: "Sangria lançada no Linx, mas o dinheiro ficou na gaveta", lin: { hora: String(x.quando || "").slice(11, 16), cl: x.obs || "Sangria", v: Math.abs(x.valor || 0) }, dica: "Ou a sangria foi lançada duas vezes no Linx." }));
      }
      // 4) venda do Linx com o mesmo valor (forma trocada)
      if (pag) {
        const jH = !!e.linxJunto;
        const vs = pag.vendas.filter((x) => jH || !x.ve || x.ve === dia);
        if (resto < 0) vs.filter((x) => x.f === "din" && cts(x.v) === cts(a)).forEach((x) => cand.push({ k: "vendaDin", tit: "Venda lançada como Dinheiro que não entrou na gaveta (paga no cartão/Pix ou não recebida)", lin: { nota: x.d, cl: x.cl, forma: "Dinheiro", v: x.v } }));
        else vs.filter((x) => ["deb", "cre", "pix"].includes(x.f) && cts(x.v) === cts(a)).forEach((x) => cand.push({ k: "vendaCar", tit: `Venda lançada como ${nomeFormaLinx(x.f)} que foi paga em dinheiro`, lin: { nota: x.d, cl: x.cl, forma: nomeFormaLinx(x.f), v: x.v } }));
      }
      // 5) pedido do Zé pago em dinheiro na entrega: o dinheiro ficou com o motoboy
      if (resto < 0)
        (t.pedidos || []).filter((p) => entregue(p) && p.p === "dinheiro" && cts(p.t) === cts(a)).forEach((p) => cand.push({ k: "zeDin", tit: "Pedido do Zé pago em dinheiro na entrega: o dinheiro pode ter ficado com o motoboy", lin: { ped: p.n, hora: String(p.dt || "").slice(11, 16), cl: p.e || "", v: p.t } }));
      if (cand.length === 1) add(cand[0].k, "provavel", resto, cand[0].tit, [cand[0].lin], cand[0].dica || "");
      else if (cand.length > 1) add("varias", "provavel", 0, `${cand.length} lançamentos têm exatamente o valor da ${resto > 0 ? "sobra" : "falta"}: confira qual deles`, cand.slice(0, 8).map((o) => ({ ...o.lin, forma: [o.lin.forma, o.tit.replace(/[:(].*$/, "")].filter(Boolean).join(" · ") })), "");
      else if (cts(a) % 500 === 0 && a <= 200) add("redondo", "provavel", 0, `Valor redondo (${brl(a)}): troco dado ${resto < 0 ? "a mais" : "a menos"} ou nota confundida`, [{ cl: "troco", v: a }], "Confira com quem estava no caixa.");
    }
    if (g.contagem1 != null && g.contagem != null && Math.abs(r2(g.contagem1 - g.contagem)) >= 0.01)
      add("reconta", "provavel", 0, `Contaram de novo: a 1ª contagem foi ${brl(g.contagem1)}`, [{ cl: "1ª contagem", forma: "agora " + brl(g.contagem), v: g.contagem1 }], "");
    const soma = somaV(itens);
    const falta = r2(dif - soma);
    const fecha = itens.some((i) => i.v) && Math.abs(falta) <= 0.02;
    return { pag, itens, soma, falta, fecha, certo: fecha && itens.filter((i) => i.v).every((i) => i.conf === "certo"), dif, semStone: false, gaveta: true };
  }
  // texto curto para a baixa (máx. 500)
  function textoMotivo(r) {
    const partes = r.itens.filter((i) => i.v).map((i) => {
      const ids = i.lin.slice(0, 4).map((l) => [l.ped ? (String(l.ped).startsWith("iFood") ? l.ped : nfPed(l.ped)) : l.nota ? "nota " + l.nota : "", brl(l.v)].filter(Boolean).join(" ")).join("; ");
      return `${i.tit} (${ids}${i.lin.length > 4 ? "; …" : ""}): ${i.v > 0 ? "+" : "−"}${brl(Math.abs(i.v))}`;
    });
    return ("Motivo achado pelo site: " + partes.join(" · ")).slice(0, 500);
  }
  // turnos vizinhos (pedido lançado no caixa do dia anterior ou do dia seguinte)
  function acharMotivo(t, c, k) {
    if (k === "gaveta") return motivoGaveta(t, c);
    if (k === "maq") return motivoCartao(t, c);
    const dia = String(t.data || "").slice(0, 10);
    const dP = new Date(dia + "T12:00:00Z");
    dP.setUTCDate(dP.getUTCDate() + 1);
    return motivoZe(t, c, S.turnos[idDiaAntes("t-" + dia)], S.turnos["t-" + dP.toISOString().slice(0, 10)]);
  }
  // v2026.12.29x: o motivo de cada diferença, em frase simples, escrito sozinho na observação do turno.
  // Lê o que já está guardado (Linx, Zé, iFood, maquininhas): não grava nada e muda sozinho se chegar dado novo.
  function motivosObs(t, c) {
    const tol = S.cfg.tol || 0;
    const lx = (t.entradas || {}).linx || {};
    // lido antes de o caixa fechar (sem outro caixa no Linx) não é "2 dias juntos": é só a lista incompleta
    const cedo = !!lx.semTurno && !(lx.turnosLinx || []).length && listaLinxIncompleta(t, c);
    const junto = !cedo && !(t.entradas || {}).linxJunto && linxDiaProblemas(t, c).length > 0;
    const CAMPOS = [["ze", "Zé no app × Linx", c.tot.n ? c.zeDifBruto : null, c.zeBaixa], ["maq", "Cartão e Pix × maquininhas", c.balMaqDifBruto, c.maqBaixa], ["gaveta", "Dinheiro da gaveta", c.gDifBruto, c.gBaixa]];
    return CAMPOS.filter(([, , v]) => v != null && Math.abs(v) > tol).map(([k, nome, v, bx]) => {
      const o = { k, nome, v, nivel: "nada", itens: [], falta: 0 };
      if (bx && Math.abs(r2(v - bx.valor)) <= tol) return { ...o, nivel: "baixa", txt: bx.motivo || "sem motivo escrito" };
      if (junto) return { ...o, txt: "O caixa do Linx está com mais de um dia junto. Separe o dia para o motivo aparecer." };
      if (k !== "gaveta" && listaLinxIncompleta(t, c) && !(k === "maq" && Math.abs(v) < 1)) return { ...o, txt: "A lista de vendas do Linx deste dia veio incompleta. Quando ela chegar, o motivo aparece aqui." };
      const r = acharMotivo(t, c, k);
      if (!r || r.semDia) return { ...o, txt: "Falta o relatório de formas de pagamento do Linx deste dia para achar o motivo." };
      o.itens = r.itens.filter((i) => i.v || !r.fecha).map((i) => ({
        tit: i.tit, v: i.v, conf: i.conf,
        lin: (i.lin || []).slice(0, 3).map((l) => {
          const id = l.ped ? (String(l.ped).startsWith("iFood") ? l.ped : "pedido " + nfPed(l.ped)) : l.nota ? "nota " + l.nota : "";
          const vl = l.linx != null && cts(l.linx) !== cts(l.v) ? `${brl(l.v)} no app, ${brl(l.linx)} no Linx` : l.v ? brl(l.v) : "";
          return [id, l.cl && l.cl !== "iFood" ? l.cl : "", vl].filter(Boolean).join(", ");
        }).filter(Boolean),
        mais: Math.max(0, (i.lin || []).length - 3),
      }));
      o.falta = r.fecha ? 0 : r.falta;
      // centavos nas maquininhas: sem as vendas da Stone não dá para dizer em qual venda foi
      if (k === "maq" && r.fecha && o.itens.length === 1 && r.itens.some((i) => i.k === "centavos")) return { ...o, nivel: "provavel", itens: [], txt: `Alguma venda passou na maquininha ${brl(Math.abs(v))} ${v > 0 ? "a mais" : "a menos"} do que foi lançado no Linx. São só centavos: pode dar baixa.` };
      o.nivel = r.fecha ? (r.certo ? "certo" : "provavel") : o.itens.length ? "parte" : "nada";
      if (o.nivel === "nada") o.txt = k === "maq" ? "Não achei no Linx nem nos pedidos uma venda com esse valor. Confira o total digitado de cada maquininha." : "Não achei a causa nos dados do Linx e dos pedidos.";
      return o;
    });
  }
  const NIVEL_OBS = { certo: "motivo encontrado", provavel: "motivo provável", parte: "só pistas", nada: "motivo não encontrado", baixa: "baixa dada" };
  function htmlObsAuto(t, c) {
    const ms = motivosObs(t, c);
    if (!ms.length) return "";
    return `<div class="r-obs r-obs-auto"><b>Observação: por que deu diferença</b><ul>${ms.map((m) => `<li><b>${m.nome}: ${m.v > 0 ? "sobra" : "falta"} ${brl(Math.abs(m.v))}</b> <span class="roa-n ${m.nivel}">${NIVEL_OBS[m.nivel]}</span>${m.txt ? `<p>${esc(m.txt)}</p>` : ""}${m.itens.map((i) => `<p>${esc(i.tit)}${i.v && (m.itens.length > 1 || m.falta) ? ` (${i.v > 0 ? "+" : "−"}${brl(Math.abs(i.v))})` : ""}${i.lin.length ? `: ${esc(i.lin.join("; "))}${i.mais ? ` e mais ${i.mais}` : ""}` : ""}.</p>`).join("")}${m.nivel === "parte" && Math.abs(m.falta) > 0.02 ? `<p>Ainda falta explicar ${brl(Math.abs(m.falta))}.</p>` : ""}</li>`).join("")}</ul></div>`;
  }
  // quadro "Motivo encontrado" (k = "ze" ou "maq"); onde = "painel" ou "fechar"
  function htmlMotivoAchado(t, c, k, dis) {
    const tol = S.cfg.tol || 0;
    if (!(t.entradas || {}).linxJunto && linxDiaProblemas(t, c).length) return `<p class="foot" style="flex-basis:100%">⏳ Esta diferença não é real: o caixa do Linx tem 2 dias. Separe o dia no aviso vermelho acima e o motivo aparece aqui.</p>`;
    const bruto = k === "ze" ? c.zeDifBruto : k === "gaveta" ? c.gDifBruto : c.balMaqDifBruto;
    if (bruto == null || Math.abs(bruto) <= tol) return "";
    const jaBx = k === "ze" ? c.zeBaixa : k === "gaveta" ? c.gBaixa : c.maqBaixa;
    if (jaBx && Math.abs(r2(bruto - jaBx.valor)) <= tol) return "";
    const pag = pagLinx(t);
    const subir = dis ? "" : `<label class="ma-pdf"><input type="file" accept="application/pdf,.pdf" data-pdf-formas="1" hidden><span class="btn small">📄 Enviar o PDF "Vendas por Formas de Pagamento"</span></label>`;
    if (!pag && k !== "gaveta")
      return `<div class="ma ma-vazio"><p class="ma-tit">🔎 Achar o motivo sozinho</p><p class="foot">Falta o relatório do Linx <b>Vendas por Formas de Pagamento</b> deste turno (o robô traz ao apertar Puxar do Linx). Se preferir, envie o PDF aqui.</p>${subir}</div>`;
    const r = acharMotivo(t, c, k);
    if (!r) return "";
    if (r.semDia) return `<div class="ma ma-vazio"><p class="ma-tit">🔎 Achar o motivo sozinho</p><p class="foot">O relatório de formas que chegou (${esc(r.pag.filtro || "")}) não tem vendas deste turno. Envie o do dia certo.</p>${subir}</div>`;
    const sinal = (v) => `<b class="${v > 0 ? "d-pos" : v < 0 ? "d-neg" : ""}">${v > 0 ? "+" : v < 0 ? "−" : ""}${brl(Math.abs(v))}</b>`;
    const tab = (lin) =>
      `<div class="dz-tab"><table><thead><tr><th>Pedido / nota</th><th>Cliente</th><th>Como está</th><th class="r">Valor</th></tr></thead><tbody>${lin
        .map(
          (l) =>
            `<tr><td class="num">${esc([l.ped ? (String(l.ped).startsWith("iFood") ? l.ped : nfPed(l.ped)) : "", l.hora ? l.hora + (l.ontem ? " (ontem)" : "") : "", l.nota ? "nota " + l.nota : ""].filter(Boolean).join(" · "))}</td><td>${esc(l.cl || "")}</td><td>${esc(
              [l.formaLinx ? "no Linx como " + l.formaLinx : l.forma || "", l.st || "", l.dup ? "repete a nota " + l.dup + (l.formaA ? " (" + l.formaA + ")" : "") : "", l.linx != null && cts(l.linx) !== cts(l.v) ? "no Linx " + brl(l.linx) : ""].filter(Boolean).join(" · "),
            )}</td><td class="r num">${brl(l.v)}</td></tr>`,
        )
        .join("")}</tbody></table></div>`;
    const itensH = r.itens
      .map(
        (i) =>
          `<details class="ma-item"${r.itens.length <= 2 && !$("#modal .fs-box") ? " open" : ""}><summary><span class="ma-conf ${i.conf}">${i.conf === "certo" ? "certo" : "provável"}</span> ${esc(i.tit)} ${i.v ? sinal(i.v) : ""}</summary>${i.dica ? `<p class="foot">${esc(i.dica)}</p>` : ""}${tab(i.lin)}</details>`,
      )
      .join("");
    const nome = k === "ze" ? "Zé" : k === "gaveta" ? "Gaveta" : "Cartão e Pix";
    const conta = r.itens.filter((i) => i.v).map((i) => sinal(i.v)).join(" ");
    let fim;
    if (r.fecha) fim = `<p class="ma-conta ok">${dtxt(r.dif)} = ${conta} <b>✓ fecha no centavo</b></p>`;
    else if (k === "maq" && r.semStone && !r.itens.length) fim = `<p class="ma-conta">Procurei no Linx e nos pedidos do Zé e do iFood uma venda com esse valor e não achei. Confira o relatório de cada maquininha. Quando o robô da Stone for ligado, o site compara venda a venda.</p>`;
    else fim = `<p class="ma-conta">${conta ? `Achado: ${conta}. ` : ""}Ainda falta explicar <b>${dtxt(r.falta)}</b>.</p>`;
    const adm = S.usuario && S.usuario.admin;
    // baixa: qualquer pessoa quando a conta fecha e tudo é "certo"; com "provável", só o administrador
    const podeBx = !dis && r.fecha && r.itens.some((i) => i.v) && (r.certo || adm);
    const bx = podeBx
      ? `<div class="ma-acao"><button class="btn small primary" type="button" data-act="baixa-auto" data-k="${k}" data-motivo="${esc(textoMotivo(r))}">Dar baixa com este motivo</button>${r.certo ? "" : ' <small class="foot">tem motivo "provável": confira antes</small>'}</div>`
      : r.fecha && !dis && !r.certo ? '<p class="foot">Tem motivo "provável": peça ao administrador para conferir e dar a baixa.</p>' : "";
    // v21e: maquininhas sem a Stone e sem venda exata: o administrador pode dar baixa com o motivo mais provável
    let bxProv = "";
    if (!bx && !dis && ((k === "maq" && r.semStone) || k === "gaveta") && !r.fecha) {
      const pist = r.itens.map((i) => i.tit + (i.lin && i.lin.length ? " (" + i.lin.slice(0, 3).map((l) => (l.nota ? "nota " + l.nota + " " : l.ped ? l.ped + " " : "") + brl(l.v)).join("; ") + ")" : "")).join(" · ");
      const geral = k === "gaveta"
        ? (r.dif > 0 ? "Sobra na gaveta: provável venda paga em dinheiro lançada como cartão/Pix, troco dado a menos ou sangria lançada e não retirada" : "Falta na gaveta: provável troco dado a mais, venda lançada como dinheiro e paga no cartão/Pix, ou dinheiro retirado sem sangria")
        : r.dif > 0
        ? "Sobra nas maquininhas sem venda igual no Linx: provável venda paga no cartão/Pix lançada no Linx em outra forma (dinheiro/Zé) ou com valor menor"
        : "Falta nas maquininhas: provável venda lançada no Linx como cartão/Pix que foi paga por Pix direto na conta, em dinheiro, ou não passou na maquininha";
      const txt = ((k === "gaveta" ? "Motivo provável: " : "Motivo provável (sem o extrato da Stone): ") + geral + (pist ? ". Pistas: " + pist : "")).slice(0, 500);
      bxProv = adm
        ? `<div class="ma-acao"><button class="btn small primary" type="button" data-act="baixa-auto" data-k="${k}" data-motivo="${esc(txt)}">Dar baixa com o motivo provável</button> <small class="foot">${k === "gaveta" ? "confira antes" : "sem a Stone não dá para confirmar venda a venda: confira antes"}</small></div>`
        : '<p class="foot">Peça ao administrador para conferir e dar a baixa.</p>';
    }
    const titulo = r.fecha ? (r.certo ? "Motivo encontrado" : "Motivo provável encontrado") : r.itens.some((i) => i.v) ? "Motivo encontrado em parte" : r.itens.length ? "Pistas para conferir" : "Motivo ainda não encontrado";
    return `<div class="ma${r.fecha ? (r.certo ? " ma-certo" : " ma-prov") : ""}"><p class="ma-tit">🔎 ${titulo} · ${nome} ${dtxt(r.dif)}</p>${itensH}${fim}${bx}${bxProv}${r.pag && k !== "gaveta" ? `<p class="foot ma-fonte">Pelo relatório Vendas por Formas de Pagamento (${esc(r.pag.origem || "PDF")}${r.pag.em ? " · " + esc(String(r.pag.em).slice(8, 10) + "/" + String(r.pag.em).slice(5, 7) + " " + String(r.pag.em).slice(11, 16)) : ""})${k === "ze" && r.n ? ` · ${r.n.ok} de ${r.n.P} pedidos pagos no app achados no Linx` : ""}.</p>` : `<p class="foot ma-fonte">Pelo Linx, pelos pedidos e pelo fechamento anterior.</p>`}${pag && !dis && k !== "gaveta" ? subir.replace("📄 Enviar o PDF", "📄 Trocar o PDF") : ""}</div>`;
  }
  // PDF enviado pelo site: separa as vendas por turno (vencimento = dia do turno) e guarda em cada turno aberto
  async function receberPdfFormas(arq) {
    try {
      if (!arq || !/pdf/i.test(arq.type || arq.name || "")) return msg("Escolha o PDF do relatório Vendas por Formas de Pagamento.");
      msg("Lendo o PDF…", "info");
      const r = parseFormasLinx(await linhasDoPdf(await arq.arrayBuffer()));
      if (!r.vendas.length) return msg("Não achei vendas nesse PDF. É o relatório Vendas por Formas de Pagamento, tipo Analítico?");
      const dias = [...new Set(r.vendas.map((x) => x.ve))].sort();
      const ok = [], fora = [];
      for (const d of dias) {
        const id = "t-" + d;
        const t = S.turnos[id];
        if (!t) { fora.push(d); continue; }
        const vs = r.vendas.filter((x) => x.ve === d);
        setEntradas(id, [[["linxPag"], { vendas: vs, filtro: r.filtro, origem: "PDF " + String(arq.name || "").slice(0, 40), em: new Date().toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).replace(" ", "T"), por: (S.usuario && S.usuario.nome) || "" }]]);
        ok.push(`${d.slice(8, 10)}/${d.slice(5, 7)} (${vs.length} vendas)`);
      }
      msg(ok.length ? `PDF lido: ${ok.join(", ")}. O site já cruzou com os pedidos.` + (fora.length ? ` Sem turno no site: ${fora.join(", ")}.` : "") : "Os dias desse PDF não têm turno no site.", ok.length ? "ok" : "info");
    } catch (e) {
      msg("Não consegui ler o PDF: " + esc(e.message || String(e)));
    }
  }
  // texto curto dos motivos (tela, fechamento e mensagem do WhatsApp)
  function htmlMotivosLinx(t, c) {
    const a = analisarLinx(t);
    if (!a) return "";
    const tol = S.cfg.tol || 0;
    const dif = c ? c.zeDifBruto : null;
    if (!a.motivos.length)
      return `<div class="fc-pista"><p class="fc-pista-tit">🔎 Conferido venda a venda no Linx</p><p>Todos os ${a.ok} pedidos do Zé estão no Linx com o valor certo.${dif != null && Math.abs(dif) > tol ? ` Se o Zé ainda não bate (${dtxt(dif)}), algum pedido pago no app foi finalizado no Linx com outra forma de pagamento (Pix, cartão ou dinheiro em vez de Zé Delivery).` : ""}</p></div>`;
    const somaOn = r2(a.motivos.filter((m) => m.on && m.v != null).reduce((s, m) => s + m.v, 0));
    const explica = dif != null && Math.abs(dif) > tol && somaOn && Math.abs(somaOn - dif) <= Math.max(tol, 0.05);
    return `<div class="fc-pista"><p class="fc-pista-tit">🔎 ${explica ? "Motivo encontrado" : "O que o robô achou"} (conferido venda a venda no Linx)</p><ul class="fc-pistas">${a.motivos.map((m) => `<li>${esc(m.txt)}</li>`).join("")}</ul>${
      explica ? `<p class="foot"><b>Isso explica exatamente a diferença do Zé (${dtxt(dif)}).</b> Se não dá mais para corrigir no Linx, o administrador dá baixa com esse motivo.</p>` : dif != null && Math.abs(dif) > tol ? `<p class="foot">Somando, explica ${brl(Math.abs(somaOn))} da diferença de ${brl(Math.abs(dif))}.</p>` : ""
    }</div>`;
  }
  function diagnosticoZe(t, c) {
    const tol = S.cfg.tol || 0;
    const dif = c.zeDifBruto;
    if (!c.tot.n || dif == null || Math.abs(dif) <= tol) return "";
    if (c.zeBaixa && c.zeDif != null && Math.abs(c.zeDif) <= tol) return "";
    const peds = (t.pedidos || []).filter(entregue);
    const online = peds.filter((p) => ONLINE.includes(p.p));
    const entrega = peds.filter((p) => !ONLINE.includes(p.p));
    const q = c.linxZeQtd;
    // iFood pago no app lançado no Linx como Zé: entra na quantidade e no valor esperados
    const ifOn = c.ifL.ze;
    const ifPool = ifOn.map((p) => ({ n: p.n, dt: p.dt || t.data + "T00:00:00", cl: "iFood #" + p.n, p: "ifood", t: p.pg != null ? p.pg : p.v, st: "" }));
    const nEsp = online.length + ifOn.length;
    const txtEsp = ifOn.length ? `${online.length} do Zé + ${ifOn.length} do iFood pagos no app` : `${online.length} pedidos pagos no app`;
    const dq = q != null ? q - nEsp : null;
    const v = brl(Math.abs(dif));
    const extras = pistasSobraZe(t, c);
    const mot = htmlMotivosLinx(t, c);
    const itens = mot ? [mot, ...extras.html] : [...extras.html];
    if (ifOn.length) {
      // iFood com cupom: o cliente paga menos que o valor dos produtos; se no Linx entrou o preço cheio, sobra a diferença
      const comIt = ifOn.filter((p) => p.it != null && p.pg != null);
      const cupom = r2(comIt.reduce((a, p) => a + (p.it + (p.en || 0) - p.pg), 0));
      if (comIt.length && Math.abs(cupom) > tol && Math.sign(cupom) === Math.sign(dif))
        itens.push(
          blocoZe(
            Math.abs(cupom - dif) <= Math.max(1, tol),
            "Cupom ou desconto do iFood",
            `<p>Nos pedidos do iFood pagos no app, o cliente pagou ${brl(Math.abs(cupom))} ${cupom > 0 ? "a menos" : "a mais"} que o valor dos produtos com a entrega (cupom pago pelo iFood ou pela loja). Se no Linx a venda foi lançada pelo preço dos produtos, e não pelo <b>total pago pelo cliente</b>, a diferença aparece aqui.</p><p class="dz-sub">Lance o iFood no Linx pelo total pago pelo cliente, ou dê baixa com o motivo "cupom do iFood".</p>`,
          ),
        );
      if (dif > 0) {
        const dupIf = combos(ifPool, dif, Math.min(2, ifPool.length), 4);
        if (dupIf.length)
          itens.push(blocoZe(false, "Pedido do iFood lançado duas vezes no Linx?", `<p class="dz-sub">Estes pedidos do iFood somam exatamente ${v}:</p>${opcoesPeds(dupIf)}`));
      }
    }
    // agrupa combinações com os mesmos valores (ex.: vários pedidos de R$ 11,94) para não repetir a lista
    const lista = (cs, max) => {
      if (!cs.length) return "";
      const grupos = new Map();
      for (const cb of cs) {
        const key = cb.map((p) => Math.round(p.t * 100)).sort((x, y) => x - y).join("+");
        if (!grupos.has(key)) grupos.set(key, { vals: cb.map((p) => p.t).sort((x, y) => x - y), cbs: [] });
        grupos.get(key).cbs.push(cb);
      }
      const gs = [...grupos.values()].slice(0, max);
      const itensL = gs.map((g, i) => {
        const rot = gs.length > 1 ? `<p class="dz-op">Opção ${i + 1}</p>` : "";
        if (g.cbs.length === 1) return rot + tabPeds(g.cbs[0]);
        const valores = [...new Set(g.vals.map((x) => Math.round(x * 100)))];
        const pp = (t.pedidos || []).filter((p) => entregue(p) && valores.includes(Math.round(p.t * 100)) && g.cbs.some((cb) => cb.includes(p)));
        return `${rot}<p class="dz-sub"><b>${g.vals.map(brl).join(" + ")}</b>: há ${pp.length} pedidos com ${valores.length > 1 ? "esses valores" : "esse valor"}.</p>${tabPeds(pp, false)}`;
      });
      return itensL.join("") + (grupos.size > max ? '<p class="dz-sub">Há outras combinações possíveis; confira estas primeiro.</p>' : "");
    };
    const desconto = dif < 0 && c.linxDesc > 0 && Math.abs(Math.abs(dif) - c.linxDesc) <= Math.max(5, c.linxDesc * 0.05);
    if (desconto)
      itens.push(
        blocoZe(
          true,
          "Desconto dado no Linx em pedido do Zé",
          `<p>A falta (${v}) é quase igual aos descontos do Linx (${brl(c.linxDesc)}). Pedido pago pelo app vai para o Linx pelo valor do app, sem desconto.</p>`,
        ),
      );
    if (dq != null && dq > 0 && dif > 0) {
      const dup = dq <= 3 ? combos(online.concat(ifPool), dif, dq, 6) : [];
      const forma = dq <= 3 ? combos(entrega, dif, dq, 6) : [];
      itens.push(
        blocoZe(
          false,
          `O Linx tem ${dq} ${plural(dq, "venda", "vendas")} a mais na forma Zé Delivery`,
          `<p>${q} no Linx × ${txtEsp}, somando ${v}. Ou algum pedido foi lançado duas vezes, ou uma venda paga de outro jeito foi finalizada como Zé Delivery.</p>` +
            (dup.length ? `<p class="dz-sub"><b>Lançado duas vezes?</b> Estes pedidos pagos no app somam exatamente ${v}:</p>${lista(dup, 4)}` : "") +
            (forma.length ? `<p class="dz-sub"><b>Forma de pagamento errada?</b> Estes pedidos pagos na entrega somam exatamente ${v}:</p>${lista(forma, 4)}` : "") +
            (!dup.length && !forma.length ? '<p class="dz-sub">No Linx, procure na forma Zé Delivery vendas repetidas (mesmo valor, uma logo depois da outra) ou vendas que não sejam de pedido pago no app.</p>' : ""),
        ),
      );
    } else if (dq != null && dq < 0 && dif < 0 && !desconto) {
      const k = -dq;
      const falt = k <= 3 ? combos(online.concat(ifPool), -dif, k, 6) : [];
      itens.push(
        blocoZe(
          false,
          `${plural(k, "Falta", "Faltam")} ${k} ${plural(k, "pedido pago", "pedidos pagos")} no app na forma Zé Delivery do Linx`,
          `<p>${q} no Linx × ${txtEsp}, somando ${v}. Ou não ${plural(k, "foi lançado", "foram lançados")}, ou ${plural(k, "foi finalizado", "foram finalizados")} como dinheiro, cartão ou Pix.</p>` +
            (falt.length ? `<p class="dz-sub">Estes pedidos somam exatamente ${v}. Procure-os no Linx:</p>${lista(falt, 4)}` : ""),
        ),
      );
    } else if (dq === 0 && !desconto) {
      itens.push(
        blocoZe(
          false,
          `A quantidade bate (${q} vendas), mas o valor não`,
          `<p>Algum pedido foi lançado no Linx com valor diferente do app${c.linxDesc > 0 ? " (veja os descontos do Linx)" : " (desconto ou preço diferente)"}.</p>`,
        ),
      );
    } else if (!desconto) {
      const pool = dif > 0 ? entrega : online;
      const cs = combos(pool, Math.abs(dif), 2, 4);
      itens.push(
        blocoZe(
          false,
          "Outras possibilidades",
          `<p>${
            dif > 0
              ? `O Linx tem <b>${v} a mais</b> em Zé Delivery. Pode ser uma venda paga de outro jeito (balcão, iFood) finalizada como Zé Delivery, ou um pedido lançado duas vezes.`
              : `O Linx tem <b>${v} a menos</b> em Zé Delivery. Algum pedido pago no app não foi lançado, ou foi finalizado como dinheiro, cartão ou Pix.`
          }</p>` + (cs.length ? `<p class="dz-sub">${dif > 0 ? "Pedidos pagos na entrega" : "Pedidos pagos no app"} que somam exatamente ${v}:</p>${lista(cs, 4)}` : ""),
        ),
      );
    }
    // v2026.12.10f: falta grande (mais que alguns pedidos) costuma ser um bloco de pedidos que não chegou ao Linx
    // (lançado em outro caixa/operador, deixado para depois, ou Linx lido antes de terminar). Mostra o período
    // de cada lado e os pedidos pagos no app hora a hora, para comparar com as vendas Zé Delivery do Linx.
    const recolhe = [];
    if (dif < 0 && online.length) {
      const lx = ((t.entradas || {}).linx) || null;
      const ops = lx ? (lx.operadores || []).map((o) => `${esc(o.operador)} (aberto ${esc(o.entrada || "?")}${o.saida ? `, fechado ${esc(o.saida)}` : ", sem horário de fechamento"})`).join("; ") : "";
      const ord = online.slice().sort((a, b) => (a.dt < b.dt ? -1 : 1));
      const hm = (x) => x.slice(8, 10) + "/" + x.slice(5, 7) + " " + x.slice(11, 16);
      const porHora = {};
      for (const p of ord) {
        const k = p.dt.slice(0, 13);
        porHora[k] = porHora[k] || { n: 0, v: 0 };
        porHora[k].n++;
        porHora[k].v = r2(porHora[k].v + p.t);
      }
      const horas = Object.entries(porHora)
        .map(([k, x]) => `<tr><td>${k.slice(8, 10)}/${k.slice(5, 7)} das ${k.slice(11, 13)}h</td><td class="r num">${x.n}</td><td class="r num">${brl(x.v)}</td></tr>`)
        .join("");
      if (Math.abs(dif) >= 300)
        itens.push(
          blocoZe(
            false,
            `Diferença grande (${v})`,
            `<p>Costuma ser um grupo de pedidos que não entrou no Linx deste caixa: lançados em outro caixa ou com outro usuário, deixados para o dia seguinte, ou o Linx foi lido antes de lançar tudo.</p>` +
              `<p class="dz-sub">${ops ? `O robô leu o caixa do Linx de: ${ops}${lx.lidoEm ? ` (leitura em ${esc(quandoLinx(lx))})` : ""}. ` : ""}Os pedidos do Zé pagos no app deste turno vão de ${hm(ord[0].dt)} a ${hm(ord[ord.length - 1].dt)}.</p>`,
          ),
        );
      recolhe.push(
        `<details class="dz-mais"><summary>Pedidos pagos no app, hora a hora</summary><div class="dz-tab"><table><thead><tr><th>Hora</th><th class="r">Pedidos</th><th class="r">Valor</th></tr></thead><tbody>${horas}</tbody></table></div></details>`,
      );
    }
    const todos = online.concat(ifPool).slice().sort((a, b) => (a.dt < b.dt ? -1 : 1));
    if (todos.length)
      recolhe.push(`<details class="dz-mais"><summary>Ver os ${nEsp} pedidos pagos no app${ifPool.length ? " (Zé e iFood)" : ""}, para comparar com o Linx</summary>${tabPeds(todos)}</details>`);
    // resumo no topo: a conta e o que o site já sabe
    const conta =
      `Zé Delivery no Linx <b>${brl(c.linxZe)}</b> − pedidos do Zé pagos no app <b>${brl(c.tot.online)}</b>` +
      (c.ifNoLinx && c.ifLinx ? ` − iFood lançado como Zé <b>${brl(c.ifLinx)}</b>` : "");
    const ifTodos = (t.ifoodPedidos || []).filter((p) => !p.cancel && p.cod === "app");
    const chips = [
      `${online.length} pedidos do Zé pagos no app`,
      ifTodos.length ? `${ifTodos.length} do iFood pagos no app (${c.ifNoLinx ? "contados no Zé" : "não contados no Zé"})` : "",
      q != null ? `${q} vendas Zé no Linx` : "",
    ].filter(Boolean);
    const dica = q == null ? `<p class="dz-dica">Dica: digite a <b>quantidade de vendas Zé Delivery</b> do Linx (coluna Qtde da tela Fechamento de Caixa). Com ela o site acha a causa com mais certeza.</p>` : "";
    const causas = itens.filter((h) => h.includes("dz-causa") || h.includes("Motivo encontrado"));
    const outras = itens.filter((h) => !causas.includes(h));
    const resumo = `<div class="dz-resumo ${dif > 0 ? "dz-sobra" : "dz-falta"}"><p class="dz-num">${dif > 0 ? "Sobra" : "Falta"} de ${v} no Zé</p><p class="dz-conta">${conta}</p><div class="dz-chips">${chips.map((x) => `<span>${esc(x)}</span>`).join("")}</div>${dica}</div>`;
    const semCausa = !causas.length ? `<p class="dz-aviso">O site ainda não achou uma causa certa. Veja as pistas abaixo.</p>` : "";
    return `<div class="dz">${resumo}${semCausa}${causas.join("")}${outras.length && causas.length ? `<p class="dz-sec">Outras pistas</p>` : ""}${outras.join("")}${recolhe.join("")}</div>`;
  }
  const pistasZe = diagnosticoZe;
  function pistasGaveta(c) {
    const d = c.gDif;
    if (d == null || Math.abs(d) <= (S.cfg.tol || 0)) return "";
    const A = Math.round(Math.abs(d) * 100);
    const s = (c.saidas || []).find((x) => Math.round(x.valor * 100) === A);
    const dica = s
      ? ` Tem uma saída de ${brl(s.valor)} (${esc(nomeCat(s.cat))}): confira se ela foi registrada como sangria no Linx.`
      : d < 0
        ? " Confira se alguma sangria saiu sem ser registrada no Linx, ou se algum troco foi dado errado."
        : " Confira se alguma venda em dinheiro foi lançada no Linx como cartão ou Pix.";
    return `<div class="fc-pista"><p>Gaveta: <b>${dtxt(d)}</b>.${dica} Conte de novo antes de fechar.</p></div>`;
  }
  function abrirSangriaRapida() {
    fecharModal();
    const id = S.fsVolta ? S.fsVolta.id : turnoAgora();
    S.fcAlvo = id;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box sangria-box" id="f-sr" autocomplete="off">
      <h3>Registrar sangria</h3>
      <p class="foot">Lance cada dinheiro que sai da gaveta na hora em que ele sai. Turno: <select id="sr-turno" aria-label="Turno">${opcoesTurno(id)}</select></p>
      ${htmlFormSaida("sr", "Registrar")}
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button></div>
    </form>`;
    document.body.appendChild(div);
    garantirTurno(id).then(render);
    $("#sr-valor").focus();
  }

  /* ---------- gravação ---------- */
  const queue = {};
  function write(id, fn) {
    queue[id] = (queue[id] || Promise.resolve()).then(fn).catch((err) => {
      if (err && err.sessao) {
        S.sessao = "";
        S.usuario = null;
        guardarSessao();
        telaLogin("Sua sessão terminou e o último valor não foi salvo. Entre de novo e digite outra vez.");
        return;
      }
      msg(
        "Não consegui salvar: " + esc((err && err.message) || err) + ". Confira a internet e tente de novo.",
      );
    });
    return queue[id];
  }
  // lista: [[caminho dentro de "entradas", valor], ...]
  /* ---------- resumo de uma página ---------- */
  function quebraFormas(vals) {
    const r = { cartao: 0, pix: 0, din: 0, online: 0, outro: 0 };
    for (const f of formas()) {
      const v = (vals || {})[f.id];
      if (v == null) continue;
      if (f.tipo === "dinheiro") r.din += v;
      else if (f.tipo === "online") r.online += v;
      else if (/pix/i.test(f.id + " " + f.nome)) r.pix += v;
      else if (f.tipo === "maquininha") r.cartao += v;
      else r.outro += v;
    }
    for (const k in r) r[k] = r2(r[k]);
    return r;
  }
  function htmlResumo(t, c) {
    const temLinx = c.bT.n > 0;
    const Lx = quebraFormas(c.bal.vendas),
      If = quebraFormas(c.ifd.vendas);
    const nIf = (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
    const ze = c.tot.total,
      ifd = c.iT.total;
    const balcao = c.loja ? c.loja.total : temLinx ? r2(c.bT.total - c.tot.entrega - c.ifDin - c.ifMaq) : null;
    const total = r2(ze + ifd + (balcao || 0));
    const pct = (v) => (total > 0 && v > 0 ? Math.max(2, Math.round((v / total) * 100)) : 0);
    const linha = (nome, sub, v, extra) =>
      `<div class="r-linha"><div class="r-nome">${nome}${sub ? `<small>${sub}</small>` : ""}</div><div class="r-barra"><i style="--p:${pct(v)}%"></i></div><div class="r-v">${v == null ? "—" : brl(v)}</div>${extra || ""}</div>`;
    const canais =
      linha(`${selo("ze")}Zé Delivery`, `${c.tot.n} pedidos`, ze) +
      linha(`${selo("ifood")}iFood`, `${nIf || c.iT.n ? (nIf || "") + (nIf ? " pedidos" : "lançado") : "nada lançado"}`, ifd) +
      linha(`<span class="tile tile-loja"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v9h16v-9M3 10l2-5h14l2 5M3 10h18M9 19v-5h6v5"/></svg></span>Vendas no balcão`, c.loja ? "digitado no fechamento" : temLinx ? (balcao < 0 ? "não fecha com o Linx: confira o fechamento" : "calculado pelo Linx") : "falta o fechamento do Linx", balcao);
    const online = r2(c.tot.online + If.online);
    const formasHtml = temLinx
      ? linha("Cartão", "", r2(Lx.cartao + If.cartao)) +
        linha("Pix", "", r2(Lx.pix + If.pix)) +
        linha("Dinheiro", "", r2(Lx.din + If.din)) +
        linha("Pago no app (online)", "Zé e iFood", online) +
        (Lx.outro + If.outro ? linha("Outros", "fiado / a receber", r2(Lx.outro + If.outro)) : "")
      : linha("Pago no app (online)", "Zé e iFood", online) +
        `<p class="foot r-falta"><button class="link" type="button" data-aba="lancar">Lançar o fechamento do Linx</button> para ver cartão, Pix e dinheiro.</p>`;
    const ok = (v) => v != null && Math.abs(v) <= (S.cfg.tol || 0);
    const st = (v, txtNull) => (v == null ? `<span class="r-st pend">${txtNull}</span>` : ok(v) ? '<span class="r-st ok">OK</span>' : `<span class="r-st bad">${v > 0 ? "Sobra" : "Falta"} ${brl(Math.abs(v))}</span>`);
    const g = c.g;
    const gav =
      c.gEsp == null
        ? `<div class="r-num">—</div><p class="foot">Lance o saldo inicial em <button class="link" type="button" data-aba="lancar">Lançar fechamento</button>.</p>`
        : `<div class="r-num">${brl(g.contagem != null ? g.contagem : c.gEsp)}</div><p class="foot">${g.contagem != null ? `contado · esperado ${brl(c.gEsp)}` : "esperado · falta a contagem"}</p>${st(c.gDif, "a contar")}`;
    const porCat = {};
    for (const x of c.saidas) porCat[x.cat] = r2((porCat[x.cat] || 0) + x.valor);
    const recolh = porCat.recolhimento || 0;
    const desp = r2(c.somaSaidas - recolh);
    const sai = `<div class="r-mini"><span>Depósito (cofre)</span><b>${brl(recolh)}</b></div><div class="r-mini"><span>Despesas pagas</span><b>${brl(desp)}</b></div><div class="r-mini"><span>Sem destino</span><b class="${c.semDestino != null && c.semDestino > (S.cfg.tol || 0) ? "d-bad" : ""}">${c.semDestino == null ? "—" : brl(Math.max(0, c.semDestino))}</b></div><button class="btn small" type="button" data-aba="saidas">Ver sangrias e despesas</button>`;
    const conf = `<ul class="r-conf"><li><span>Dinheiro da gaveta</span>${st(c.gDif, "a contar")}</li><li><span>Cartão e Pix × maquininhas</span>${st(c.balMaqDif, "falta lançar")}</li><li><span>Zé no app × Linx</span>${st(c.zeDif, "falta lançar")}</li><li><span>Saídas com destino</span>${c.semDestino == null ? '<span class="r-st pend">falta lançar</span>' : st(-c.semDestino, "")}</li></ul>`;
    return `<div class="resumo">
      <div class="stat r-hero"><div class="k">Vendas do dia</div><div class="v">${brl(total)}</div><div class="x">${temLinx ? "Zé + iFood + loja" : "Zé + iFood · falta a loja (Linx)"}</div></div>
      <details class="r-conta"><summary>Como chegamos nesse número</summary>
        <table><tbody>
          <tr><td>Zé Delivery (todos os pedidos do portal)</td><td class="r num">${brl(ze)}</td></tr>
          <tr class="sub"><td>· pago no app</td><td class="r num">${brl(c.tot.online)}</td></tr>
          <tr class="sub"><td>· pago na entrega (dinheiro ou cartão com o motoboy)</td><td class="r num">${brl(c.tot.entrega)}</td></tr>
          <tr><td>+ iFood</td><td class="r num">${brl(ifd)}</td></tr>
          ${
            temLinx
              ? `<tr><td>+ Vendas no balcão (cliente comprando na loja, sem Zé e sem iFood)</td><td class="r num">${brl(balcao)}</td></tr>
          <tr class="sub"><td>· dinheiro + cartão + Pix do Linx</td><td class="r num">${brl(c.bT.total)}</td></tr>
          <tr class="sub"><td>· menos o Zé pago na entrega, que também cai no Linx nessas formas (já contado no Zé)</td><td class="r num">− ${brl(c.tot.entrega)}</td></tr>${c.ifDin + c.ifMaq > 0 ? `
          <tr class="sub"><td>· menos o iFood lançado no Linx como venda de balcão (já contado no iFood)</td><td class="r num">− ${brl(r2(c.ifDin + c.ifMaq))}</td></tr>` : ""}`
              : `<tr><td>+ Vendas no balcão</td><td class="r num">falta o Linx</td></tr>`
          }
          <tr class="tot"><td>= Vendas do dia</td><td class="r num">${brl(total)}</td></tr>
        </tbody></table>
        ${
          temLinx && c.linxZe != null
            ? `<p class="foot">Prova com o Linx: total do Linx ${brl(r2(c.bT.total + c.linxZe))} + iFood ${brl(ifd)}${c.ifDin + c.ifMaq > 0 ? ` − iFood já lançado no Linx ${brl(r2(c.ifDin + c.ifMaq))}` : ""}${c.zeDifBruto || c.ifLinx ? ` − Zé do Linx acima dos pedidos do Zé ${brl(r2((c.zeDifBruto || 0) + (c.ifLinx || 0)))}` : ""} = <b>${brl(r2(c.bT.total + c.linxZe + ifd - c.ifDin - c.ifMaq - (c.zeDifBruto || 0) - (c.ifLinx || 0)))}</b>. Nada é contado duas vezes: o Zé pago na entrega sai da conta da loja, e ${c.ifLinx ? "o iFood que foi lançado no Linx como Zé também sai (o iFood já está na conta pelo valor do portal)" : "o iFood não entra no Linx"}.</p>`
            : ""
        }
      </details>
      <div class="r-bloco"><p class="r-tit">Onde vendeu</p>${canais}</div>
      <div class="r-bloco"><p class="r-tit">Como recebeu</p>${formasHtml}</div>
      <div class="r-cards">
        <div class="r-card"><p class="r-tit">Dinheiro na gaveta</p>${gav}</div>
        <div class="r-card"><p class="r-tit">Saídas do caixa</p>${sai}</div>
        <div class="r-card"><p class="r-tit">Conferência</p>${conf}</div>
      </div>
    </div>`;
  }
  /* ---------- sangrias e despesas de vários dias ---------- */
  function abrirSangrias(de0, ate0) {
    fecharModal();
    const ids = Object.keys(S.turnos).sort();
    const ate = ate0 || (S.sel && S.turnos[S.sel] ? S.sel.slice(2) : ids.length ? ids[ids.length - 1].slice(2) : hojeISO());
    const d = new Date(ate + "T12:00:00");
    d.setDate(d.getDate() - 6);
    const de = de0 || d.toISOString().slice(0, 10);
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="sg-t" style="max-width:960px">
      <h3 id="sg-t">Sangrias e despesas</h3>
      <p class="foot">Tudo o que saiu da gaveta no período: o que foi guardado (sangria para o cofre) e o que foi gasto (despesas pagas), com o destino de cada saída.</p>
      <div class="toolbar"><label class="foot" for="sg-de">De</label><input type="date" id="sg-de" value="${de}"><label class="foot" for="sg-ate">até</label><input type="date" id="sg-ate" value="${ate}"></div>
      <div id="sg-res"></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    atualizaSangrias();
  }
  function atualizaSangrias() {
    const el = $("#sg-res");
    if (!el) return;
    const de = $("#sg-de").value,
      ate = $("#sg-ate").value;
    const dias = Object.keys(S.turnos)
      .filter((id) => id.slice(2) >= de && id.slice(2) <= ate)
      .sort();
    const cat = {};
    let linx = 0,
      lanc = 0,
      semDest = 0;
    const itens = [];
    const linhas = dias
      .map((id) => {
        const t = S.turnos[id];
        const c = calc(t);
        const rec = r2(c.saidas.filter((x) => x.cat === "recolhimento").reduce((a, x) => a + x.valor, 0));
        const desp = r2(c.somaSaidas - rec);
        for (const x of c.saidas) {
          cat[x.cat] = r2((cat[x.cat] || 0) + x.valor);
          itens.push([id, x]);
        }
        if (c.g.sangria != null) linx += c.g.sangria;
        lanc += c.somaSaidas;
        const sd = c.semDestino != null && c.semDestino > 0 ? c.semDestino : 0;
        semDest += sd;
        if (c.g.sangria == null && !c.saidas.length) return "";
        const L = dLabel(id);
        return `<tr><td><button class="link" type="button" data-ir-saidas="${id}">${L.wd} ${L.curto}</button></td><td class="r num">${brl(c.g.sangria)}</td><td class="r num">${brl(rec)}</td><td class="r num">${brl(desp)}</td><td class="r num ${sd > (S.cfg.tol || 0) ? "d-bad" : ""}">${sd ? brl(sd) : "OK"}</td></tr>`;
      })
      .join("");
    const rec = cat.recolhimento || 0;
    const cats = CAT_SAIDA.filter(([k]) => k !== "recolhimento" && cat[k])
      .map(([k, n]) => `<div class="r-mini"><span>${esc(n)}</span><b>${brl(cat[k])}</b></div>`)
      .join("");
    const lista = itens
      .map(([id, x]) => `<tr><td>${dLabel(id).curto}</td><td>${esc(nomeCat(x.cat))}</td><td>${esc(detSaida(x))}</td><td>${x.doc ? esc(x.doc) : x.foto ? "" : '<span class="d-sob">sem comprovante</span>'}${x.foto ? ` <button class="link" type="button" data-foto="${esc(x.foto)}">foto</button>` : ""}</td><td class="r num">${brl(x.valor)}</td></tr>`)
      .join("");
    el.innerHTML = `<div class="r-cards sg-cards">
        <div class="r-card"><p class="r-tit">Sangria no Linx</p><div class="r-num">${brl(r2(linx))}</div><p class="foot">tudo que saiu da gaveta</p></div>
        <div class="r-card"><p class="r-tit">Depósito (cofre)</p><div class="r-num">${brl(rec)}</div><p class="foot">dinheiro guardado, não gasto</p></div>
        <div class="r-card"><p class="r-tit">Gasto (despesas)</p><div class="r-num">${brl(r2(lanc - rec))}</div><p class="foot">pago com dinheiro do caixa</p></div>
        <div class="r-card"><p class="r-tit">Sem destino</p><div class="r-num ${semDest > 0.005 ? "d-bad" : ""}">${brl(r2(semDest))}</div><p class="foot">saiu sem explicação</p></div>
      </div>
      ${cats ? `<p class="r-tit">Despesas por tipo</p><div class="sg-cats">${cats}</div>` : ""}
      <p class="r-tit">Por dia</p>
      <div class="tablewrap"><table><thead><tr><th>Dia</th><th class="r">Sangria no Linx</th><th class="r">Depósito</th><th class="r">Despesas</th><th class="r">Sem destino</th></tr></thead><tbody>${linhas || '<tr><td colspan="5">Nenhuma sangria no período.</td></tr>'}</tbody></table></div>
      ${lista ? `<details class="if-lista"><summary>Ver as ${itens.length} saídas lançadas</summary><div class="tablewrap"><table><thead><tr><th>Dia</th><th>Tipo</th><th>Motivo</th><th>Comprovante</th><th class="r">Valor</th></tr></thead><tbody>${lista}</tbody></table></div></details>` : ""}`;
  }
  /* ---------- v2026.12.12a: conciliação da Stone (arquivo oficial D+1: vendas no cartão, taxas, líquido, o que caiu na conta) ---------- */
  function abrirConcStone(dia) {
    fecharModal();
    const d = new Date(Date.now() - 2 * 86400000);
    const padrao = dia || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="cs-t" style="max-width:980px">
      <h3 id="cs-t">Conciliação da Stone</h3>
      <p class="foot">Arquivo oficial da Stone, por turno: cada venda no <b>cartão</b> por maquininha, a <b>taxa</b> e o que <b>cai na conta</b>. O robô baixa sozinho todo dia às 6h30. O turno de ontem só fica completo amanhã cedo (o arquivo de um dia sai às 5h do dia seguinte). <b>Pix não vem nesse arquivo.</b></p>
      <div class="actions" style="justify-content:flex-start;gap:8px;flex-wrap:wrap">
        <label>Turno <input type="date" id="cs-dia" value="${padrao}"></label>
        <button class="btn primary" type="button" data-cs-ver>Ver</button>
        <button class="btn" type="button" data-cs-denovo title="Chama o robô da Stone no GitHub para baixar este turno">Baixar da Stone agora</button>
      </div>
      <div id="cs-res"><p class="foot">Carregando…</p></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    carregarConcStone(false);
  }
  async function carregarConcStone(deNovo) {
    const el = $("#cs-res");
    const dia = $("#cs-dia") && $("#cs-dia").value;
    if (!el || !dia) return;
    el.innerHTML = `<p class="foot">Buscando na Stone…</p>`;
    let r;
    try {
      r = await api("GET", `/api/stone/conciliacao?dia=${encodeURIComponent(dia)}${deNovo ? "&denovo=1" : ""}`);
    } catch (err) {
      if ($("#cs-res")) $("#cs-res").innerHTML = `<p class="d-bad"><b>Não consegui: ${esc(err.message)}</b></p>`;
      return;
    }
    if (!$("#cs-res") || $("#cs-dia").value !== dia) return;
    if (r.disparado) {
      $("#cs-res").innerHTML = `<p class="foot d-ok"><b>Pedi ao robô da Stone (GitHub) para baixar este turno.</b> Leva 1 a 2 minutos. Depois clique em <b>Ver</b>.</p>`;
      return;
    }
    const t = r.turno;
    const dig = (t && t.digitado) || {};
    const ext = (t && t.stoneRobo) || {};
    const tol = (S.cfg && S.cfg.tol) || 0;
    const linhas = r.maquininhas
      .map((m) => {
        const s = r.porMaq[m.id];
        const dv = dig[m.id];
        if (!s && dv == null) return "";
        const sv = s ? s.v : 0;
        const dif = dv == null ? null : r2(dv - sv);
        return `<tr><td>${esc(m.nome)}</td><td class="r num">${s ? s.n : 0}</td><td class="r num">${brl(sv)}</td><td class="r num">${brl(s ? r2(sv - s.liq) : 0)}</td><td class="r num">${brl(s ? s.liq : 0)}</td><td class="r num">${dv == null ? "—" : brl(dv)}</td><td class="r num">${ext[m.id] == null ? "—" : brl(ext[m.id])}</td><td class="r num ${dif != null && dif < -tol ? "d-bad" : ""}">${dif == null ? "—" : sgn(dif)}</td></tr>`;
      })
      .join("");
    const tipos = Object.entries(r.porTipo)
      .map(([k, v]) => `<div class="r-mini"><span>${esc(k)} (${v.n})</span><b>${brl(v.v)}</b><small class="foot">taxa ${brl(r2(v.v - v.liq))}${v.v ? " · " + ((100 * (v.v - v.liq)) / v.v).toFixed(2).replace(".", ",") + "%" : ""}</small></div>`)
      .join("");
    const sem = Object.entries(r.semSerie || {});
    const lista = r.lista
      .slice()
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map((v) => {
        const m = r.maquininhas.find((x) => x.id === v[1]);
        return `<tr><td>${esc(v[0])}</td><td>${esc(m ? m.nome : v[1])}</td><td>${esc(v[4])}${v[6] > 1 ? " " + v[6] + "x" : ""}</td><td>${esc(v[5])}</td><td class="r num">${brl(v[2])}</td><td class="r num">${brl(v[3])}</td><td>${v[7] ? esc(v[7].slice(8, 10) + "/" + v[7].slice(5, 7)) : ""}</td></tr>`;
      })
      .join("");
    $("#cs-res").innerHTML = `${r.pendente ? `<p class="foot d-bad"><b>Ainda falta arquivo da Stone para este turno.</b> O robô baixa todo dia às 6h30 (o arquivo de um dia sai às 5h do dia seguinte). Para buscar agora, clique em <b>Baixar da Stone agora</b>.</p>` : ""}
      <div class="r-cards">
        <div class="r-card"><p class="r-tit">Vendas no cartão</p><div class="r-num">${brl(r.bruto)}</div><p class="foot">${r.vendas} vendas${r.cancelado ? ` · ${brl(r.cancelado)} cancelado` : ""}</p></div>
        <div class="r-card"><p class="r-tit">Taxas da Stone</p><div class="r-num">${brl(r.taxas)}</div><p class="foot">${r.bruto ? ((100 * r.taxas) / r.bruto).toFixed(2).replace(".", ",") + "% das vendas" : ""}</p></div>
        <div class="r-card"><p class="r-tit">Líquido (cai na conta)</p><div class="r-num">${brl(r.liquido)}</div><p class="foot">vendas menos taxas</p></div>
        <div class="r-card"><p class="r-tit">Caiu na conta em ${esc(r.dia.slice(8, 10) + "/" + r.dia.slice(5, 7))}</p><div class="r-num">${brl(r.recebido.liquido)}</div><p class="foot">${r.recebido.n} parcelas de cartão pagas nesse dia</p></div>
      </div>
      ${tipos ? `<p class="r-tit">Por tipo de cartão</p><div class="sg-cats">${tipos}</div>` : ""}
      <p class="r-tit">Por maquininha · Stone × fechamento do caixa</p>
      ${t ? "" : `<p class="foot">Não há turno lançado no site para este dia.</p>`}
      <div class="tablewrap"><table><thead><tr><th>Maquininha</th><th class="r">Vendas</th><th class="r">Cartão (Stone)</th><th class="r">Taxa</th><th class="r">Líquido</th><th class="r">Digitado no caixa</th><th class="r">Lido pela extensão</th><th class="r">Caixa − Stone</th></tr></thead><tbody>${linhas || '<tr><td colspan="8">Nenhuma venda no cartão neste turno.</td></tr>'}</tbody></table></div>
      <p class="foot">"Digitado no caixa" e "Lido pela extensão" incluem o Pix da maquininha. O arquivo da Stone tem só cartão, então o caixa costuma ficar <b>maior</b> pelo valor do Pix. Diferença <b>negativa</b> (vermelha) = vendeu mais no cartão do que foi digitado.</p>
      ${sem.length ? `<p class="foot d-bad">Vendas de maquininha que não reconheci: ${sem.map(([k, v]) => `${esc(k)} (${brl(v)})`).join(", ")}.</p>` : ""}
      ${lista ? `<details class="if-lista"><summary>Ver as ${r.lista.length} vendas no cartão</summary><div class="tablewrap"><table><thead><tr><th>Hora</th><th>Maquininha</th><th>Tipo</th><th>Bandeira</th><th class="r">Valor</th><th class="r">Líquido</th><th>Cai em</th></tr></thead><tbody>${lista}</tbody></table></div></details>` : ""}
      <p class="foot">Stonecode ${esc(r.code)}${r.baixadoEm.filter(Boolean).length ? " · arquivo baixado em " + r.baixadoEm.filter(Boolean).map((x) => esc(x.slice(8, 10) + "/" + x.slice(5, 7) + " " + x.slice(11, 16))).join(" e ") : ""}</p>`;
  }
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("button");
    if (!b) return;
    if (b.id === "btn-conc-stone") {
      fecharMenu();
      abrirConcStone();
    } else if (b.hasAttribute("data-cs-ver")) carregarConcStone(false);
    else if (b.hasAttribute("data-cs-denovo")) carregarConcStone(true);
  });
  /* ---------- entregas motoboy (só administrador): por entrega (Zé + iFood): R$ 2,00 se a loja bateu a meta da semana ---------- */
  function mbPosso() { return !!(S.usuario && (S.usuario.admin || S.usuario.motoboys)); } // v2026.12.31ze: quem foi liberado em Equipe
  const MB_DM = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
  const mbFim = (seg) => new Date(Date.parse(seg + "T12:00:00Z") + 6 * 86400000).toISOString().slice(0, 10);
  const mbNome = (k) => (k.includes("@") ? k.split("@")[0] : k);
  const mbPctTx = (v) => String(v).replace(".", ",") + "%";
  // segunda-feira da semana ISO nº N do ano (para o arquivo AAAA-semana-NN.json)
  function mbSegundaIso(ano, n) {
    const j4 = new Date(Date.UTC(ano, 0, 4));
    const seg1 = j4.getTime() - ((j4.getUTCDay() + 6) % 7) * 86400000;
    return new Date(seg1 + (n - 1) * 7 * 86400000).toISOString().slice(0, 10);
  }
  function abrirMotoboys() {
    fecharModal();
    S.mb = S.mb || {};
    S.mb.ab = new Set(); // v2026.12.28t: motoboys abertos na lista; a tela sempre começa com todos fechados
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="mb-t" style="max-width:860px">
      <h3 id="mb-t">Entregas Motoboy</h3>
      <div class="mbd-abas" role="tablist" aria-label="O que pagar">
        <button type="button" role="tab" data-mb-aba="dia">Pagar hoje</button>
        <button type="button" role="tab" data-mb-aba="atual">Semana atual</button>
        <button type="button" role="tab" data-mb-aba="anterior">Semana anterior</button>
        <button type="button" role="tab" data-mb-aba="app">App</button></div>
      <div class="toolbar" id="mb-escolhe" hidden><label class="foot" for="mb-sem">Semana</label><select id="mb-sem"><option>Carregando…</option></select>
        <input type="file" id="mb-arq" accept=".json,application/json" hidden></div>
      <div id="mb-msg"></div>
      <div id="mb-res"><p class="foot">Carregando…</p></div>
      <div class="actions mb-fim">${S.usuario.admin ? '<button class="link" type="button" data-mb-importar>Importar semana (arquivo)</button>' : "<span></span>"}<button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    carregarMotoboys();
  }
  function mbMsg(html, ok) {
    const el = $("#mb-msg");
    if (el) el.innerHTML = html ? `<p class="foot ${ok ? "d-ok" : "d-bad"}"><b>${html}</b></p>` : "";
  }
  async function carregarMotoboys(manter) {
    let r;
    try {
      r = await api("GET", "/api/motoboys");
    } catch (err) {
      if ($("#mb-res")) $("#mb-res").innerHTML = `<p class="d-bad">Não consegui carregar: ${esc(err.message)}</p>`;
      return;
    }
    if (!$("#mb-res")) return;
    S.mb.extra = r.extra || 2;
    S.mb.vApp = r.app || { dia: 5.5, meta: 1.5, alvo: 82 }; // v2027.01.01zb: entrega do nosso app, paga no dia e na meta
    S.mb.semanas = r.semanas;
    S.mb.pix = r.pix || {};
    S.mb.hoje = r.hoje;
    S.mb.anterior = r.anterior;
    S.mb.atual = r.atual;
    const fechadas = r.semanas.filter((s) => !s.atual);
    if (!manter || !fechadas.some((s) => s.segunda === S.mb.sel)) S.mb.sel = r.anterior;
    if (!manter || !S.mb.aba) {
      // segunda-feira até as 17h é a hora de pagar a semana; no resto do tempo abre no pagamento do dia
      S.mb.aba = r.hoje === r.atual && new Date().getHours() < 17 ? "anterior" : "dia";
      S.mb.dia = r.hoje;
    }
    if (S.mb.dia > r.hoje || S.mb.dia < mbMais(r.hoje, -6)) S.mb.dia = r.hoje;
    S.mb.lidoDia = {};
    $("#mb-sem").innerHTML = fechadas.length
      ? fechadas.map((s) => `<option value="${s.segunda}">Semana ${s.numero || ""} · ${MB_DM(s.segunda)} a ${MB_DM(mbFim(s.segunda))}</option>`).join("")
      : `<option value="">Nenhuma semana ainda</option>`;
    if (S.mb.sel) $("#mb-sem").value = S.mb.sel;
    mbMostrar();
  }
  /* v2026.12.31zc: três abas. "Pagar hoje" = fixo do dia, na hora de fechar; "Semana atual" = como está indo;
     "Semana anterior" = a meta, paga na segunda. */
  const mbMais = (dia, n) => new Date(Date.parse(dia + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const mbSegDe = (dia) => mbMais(dia, -((new Date(dia + "T12:00:00Z").getUTCDay() + 6) % 7));
  const mbSem3 = (dia) => ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(dia + "T12:00:00Z").getUTCDay()];
  const mbSemanaDe = (seg) => S.mb.semanas.find((s) => s.segunda === seg);
  const mbZeDia = (s, dia) => (s.zeDias || {})[dia] || ((s.zeParcial || {})[dia] || {}).por || null;
  const mbIfDia = (s, dia) => (s.ifoodPorDia || {})[dia] || {};
  const mbApDia = (s, dia) => (s.appPorDia || {})[dia] || {}; // v2027.01.01zb: entregas do nosso app, contadas quando o motoqueiro finaliza
  // v2027.01.01zp: os R$ 1,50 dependem da meta dos pedidos da loja (motoqueiro sair em até 10 min), separada da meta do Zé
  const mbApBate = (s) => !!s.appLib && s.appLib.valor != null && s.appLib.valor >= s.appLib.meta;
  const mbApCartao = (s, total) => {
    const l = s.appLib;
    if (!l || (l.valor == null && !mbApKs(s).length)) return "";
    const b = mbApBate(s), fim = !s.atual;
    return `<div class="mb-st ${b ? "ok" : "nao"}"><span><b>Nosso app: ${b ? (fim ? "bateu a meta" : "batendo a meta até agora") : fim ? "não bateu a meta" : "abaixo da meta até agora"}</b><small>${l.valor == null ? "Nenhum pedido com o tempo de saída" : `Saída em até 10 min: ${mbPctTx(l.valor)}, ${l.bom} de ${l.n} (meta ${mbPctTx(l.meta)})`}</small></span>${total == null ? "" : `<span class="mb-st-v"><small>${b ? "Meta na segunda" : "Se bater a meta"}</small><b>${brl(total)}</b></span>`}</div>`;
  };
  const mbApTx = (n) => (n ? `<span class="mbd-pr">+ ${n} do nosso app</span>` : "");
  const mbAdDia = (s, dia) => (s.adicPorDia || {})[dia] || {}; // adicional em reais
  const mbPrDia = (s, dia) => (s.presente || {})[dia] || {}; // v2026.12.31zk: presente de ano novo, em reais
  const mbPagosDia = (s, dia) => (s.pagos || {})[dia] || {};
  const mbCada = (s, dia) => s.valorDia[dia].fixo + s.valorDia[dia].extra;
  // o que passa dos R$ 5,50 é o extra do dia; em alguns dias o extra fica para a segunda e só vale batendo a meta
  const mbExtraDia = (s, dia) => mbCada(s, dia) - MB_FIXO;
  const mbExtraSeg = (s, dia) => { const g = (s.grupos || []).find((x) => x.dias.includes(dia)); return g && g.naSegunda ? g.extra : 0; };
  const mbNum = (v) => v.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+,)/g, ".");
  const mbR2 = (v) => Math.round(v * 100) / 100;
  const mbN = (n) => `${n} ${n === 1 ? "entrega" : "entregas"}`;
  // resposta do servidor entra no lugar da semana que estava guardada
  function mbTroca(semana) {
    const i = S.mb.semanas.findIndex((x) => x.segunda === semana.segunda);
    if (i >= 0) S.mb.semanas[i] = semana;
  }
  function mbMostrar() {
    document.querySelectorAll("[data-mb-aba]").forEach((b) => {
      b.classList.toggle("on", b.dataset.mbAba === S.mb.aba);
      b.setAttribute("aria-selected", b.dataset.mbAba === S.mb.aba);
    });
    $("#mb-escolhe").hidden = S.mb.aba !== "anterior";
    const imp = $("[data-mb-importar]");
    if (imp) imp.style.visibility = S.mb.aba === "anterior" ? "" : "hidden";
    mbMsg("");
    if (S.mb.aba === "dia") mbdDesenhar();
    else if (S.mb.aba === "atual") mbaDesenhar();
    else if (S.mb.aba === "app") window.entregadoresTela($("#mb-res"), { api, esc }); // v2027.01.01zb: entregadores.js
    else desenharMotoboys();
  }
  /* ----- Pagar hoje ----- */
  // dia de hoje: lê o Zé toda vez que a aba abre; dia já terminado: só se ainda não foi lido
  async function mbdLer(dia, denovo) {
    const s = mbSemanaDe(mbSegDe(dia));
    if (!s || S.mb.lendoDia || (!denovo && (S.mb.lidoDia[dia] || (dia !== S.mb.hoje && (s.zeDias || {})[dia])))) return;
    S.mb.lendoDia = dia;
    S.mb.erroDia = null;
    mbdDesenhar();
    try {
      mbTroca((await mbdEnvia(() => api("POST", "/api/motoboys/dia", { segunda: s.segunda, dia }))).semana);
      S.mb.lidoDia[dia] = true;
    } catch (err) {
      S.mb.erroDia = { dia, texto: err.message };
      S.mb.lidoDia[dia] = true; // não fica tentando sozinho
    }
    S.mb.lendoDia = null;
    if (S.mb.aba === "dia" && $("#mb-res")) mbdDesenhar();
  }
  function mbdConta(s, dia, k) {
    const z = (mbZeDia(s, dia) || {})[k] || 0, i = mbIfDia(s, dia)[k] || 0, a = mbApDia(s, dia)[k] || 0, ad = mbAdDia(s, dia)[k] || 0, pr = mbPrDia(s, dia)[k] || 0, mao = mbPagosDia(s, dia)[k], px = ((s.pixDia || {})[dia] || {})[k] || {};
    // v2026.12.31zf: pago = o que foi marcado aqui mais o Pix que o administrador já pagou em Contas a pagar
    const pg = mao || px.pago ? { ...(mao || { em: px.em, por: px.por }), valor: mbR2((mao ? mao.valor : 0) + (px.pago || 0)), pix: !mao } : null;
    const valor = mbR2(z * mbCada(s, dia) + i * s.valorDia[dia].ifood + a * S.mb.vApp.dia + ad + pr);
    return { z, i, a, ad, pr, n: z + i + a, valor, pago: pg ? pg.valor : 0, falta: mbR2(valor - (pg ? pg.valor : 0)), pg, pend: px.pend };
  }
  const mbdNovos = (dia) => ((S.mb.novosDia = S.mb.novosDia || {})[dia] = S.mb.novosDia[dia] || []);
  function mbdChaves(s, dia) {
    const ze = mbZeDia(s, dia) || {}, rua = ((s.zeParcial || {})[dia] || {}).rua || {};
    const ks = [...new Set([...Object.keys(ze), ...Object.keys(rua), ...Object.keys(mbIfDia(s, dia)), ...Object.keys(mbApDia(s, dia)), ...Object.keys(mbAdDia(s, dia)), ...Object.keys(mbPrDia(s, dia)), ...Object.keys(mbPagosDia(s, dia)), ...Object.keys((s.pixDia || {})[dia] || {})])];
    ks.sort((a, b) => (ze[b] || 0) - (ze[a] || 0) || mbApelido(a).localeCompare(mbApelido(b)));
    return [...ks, ...mbdNovos(dia).filter((k) => !ks.includes(k))];
  }
  function mbdLinha(s, dia, k) {
    const c = mbdConta(s, dia, k), rua = (((s.zeParcial || {})[dia] || {}).rua || {})[k], nome = esc(mbApelido(k));
    const quitado = c.pg && c.falta === 0;
    const pend = c.pend, certo = pend && pend.valor === c.falta; // Pix lançado, esperando o administrador pagar
    const sub = pend
      ? certo ? `No contas a pagar desde ${esc(pend.em.slice(11, 16))}, esperando o Pix` : `No contas a pagar está ${brl(pend.valor)}, mas agora ${c.falta > 0 ? `são ${brl(c.falta)}` : "não falta nada"}`
      : quitado
      ? `Pago${c.pg.pix ? " no Pix" : c.pg.forma === "dinheiro" ? " em dinheiro" : ""} às ${esc((c.pg.em || "").slice(11, 16))}${c.pg.por ? ` por ${esc(c.pg.por.split(" ")[0])}` : ""}`
      : c.pg
        ? c.falta > 0 ? `Já pagou ${brl(c.pago)}, falta a diferença` : `Pagou ${brl(-c.falta)} a mais`
        : rua ? `Ainda com ${rua} ${rua === 1 ? "pedido" : "pedidos"} na rua` : "";
    const lancar = mbPix(k).chave ? `<button class="btn small" type="button" data-mbd-lanca>${pend ? "Acertar o valor" : "Lançar no contas a pagar"}</button>` : "";
    const botao = pend
      ? `${!certo && c.falta > 0 ? lancar : ""}${S.usuario.admin || pend.por === S.usuario.nome ? `<button class="link" type="button" data-mbd-tira="${pend.id}">Tirar do contas a pagar</button>` : ""}`
      : quitado || c.falta < 0
      ? c.pg.pix ? "" : `<button class="link" type="button" data-mbd-desfaz>Desfazer</button>`
      : c.valor ? `${lancar}<button class="btn small primary" type="button" data-mbd-pago>Pago em dinheiro</button>` : "";
    return `<li class="mbd-li${quitado ? " pago" : ""}" data-mb-k="${esc(k)}">
      <div class="mbd-nome"><b>${nome}</b>${mbApTx(c.a)}${c.pr ? `<span class="mbd-pr">+ R$ ${c.pr} ano novo</span>` : ""}${sub ? `<small class="${pend || (rua && !c.pg) || (c.pg && !quitado) ? "alerta" : ""}">${sub}</small>` : ""}</div>
      <div class="mbd-n"><small>Zé</small><b>${c.z}</b></div>
      <label class="mbd-n"><small>iFood</small><input data-mbd-if inputmode="numeric" maxlength="3" value="${c.i || ""}" placeholder="0" aria-label="Entregas iFood de ${nome}"></label>
      <label class="mbd-n"><small>Adicional</small><input data-mbd-ad inputmode="decimal" maxlength="7" value="${c.ad ? mbNum(c.ad).replace(",00", "") : ""}" placeholder="R$" aria-label="Adicional em reais de ${nome}"></label>
      <div class="mbd-v"><b>${brl(c.pg && !quitado && c.falta > 0 ? c.falta : c.valor)}</b><small>${mbN(c.n)}</small></div>
      <div class="mbd-b">${!mbPix(k).chave && !quitado ? `<small class="foot">sem chave Pix</small>` : ""}${botao}</div>
    </li>`;
  }
  function mbdDesenhar() {
    const el = $("#mb-res"), dia = S.mb.dia, s = mbSemanaDe(mbSegDe(dia));
    if (!el || S.mb.aba !== "dia") return;
    const dias = [6, 5, 4, 3, 2, 1, 0].map((n) => mbMais(S.mb.hoje, -n));
    const chips = `<div class="mbd-dias" role="group" aria-label="Dia">${dias.map((d) => `<button type="button" data-mbd-dia="${d}" aria-pressed="${d === dia}"${d === dia ? ' class="on"' : ""}><small>${d === S.mb.hoje ? "hoje" : mbSem3(d)}</small>${MB_DM(d)}${mbSemanaDe(mbSegDe(d)) ? `<small>${mbNum(mbCada(mbSemanaDe(mbSegDe(d)), d))}</small>` : ""}</button>`).join("")}</div>`;
    const ze = s && mbZeDia(s, dia), lendo = S.mb.lendoDia === dia;
    const erro = S.mb.erroDia && S.mb.erroDia.dia === dia ? S.mb.erroDia.texto : null;
    const falhou = erro ? `<p class="d-bad">Não consegui ler o Zé: ${esc(erro)}</p><div class="actions" style="justify-content:flex-start"><button class="btn" type="button" data-mbd-ler>Tentar de novo</button></div>` : "";
    if (!ze || (dia === S.mb.hoje && (lendo || !S.mb.lidoDia[dia]))) {
      el.innerHTML = chips + (falhou || `<p class="foot">Buscando no Zé as entregas de ${mbSem3(dia)} ${MB_DM(dia)}…</p>`);
      if (!erro) mbdLer(dia);
      const on = el.querySelector(".mbd-dias .on");
      if (on) on.parentElement.scrollLeft = on.offsetLeft;
      return;
    }
    const v = s.valorDia[dia], ks = mbdChaves(s, dia), em = ((s.zeParcial || {})[dia] || {}).em;
    const ex = mbExtraDia(s, dia), exSeg = mbExtraSeg(s, dia), prs = Object.values(mbPrDia(s, dia));
    const conta = `Zé: <b>${brl(mbCada(s, dia))}</b> por entrega (${brl(MB_FIXO)} fixo${ex ? ` + ${brl(ex)} extra` : exSeg ? `; o extra de ${brl(exSeg)} é pago na segunda se bater a meta` : ""})<br>iFood: <b>${brl(v.ifood)}</b> (fixo, sem extra)${Object.keys(mbApDia(s, dia)).length ? `<br>Nosso app: <b>${brl(S.mb.vApp.dia)}</b>, mais ${brl(S.mb.vApp.meta)} na segunda se bater a meta da loja` : ""}${prs.length ? `<br>Ano novo: <b>${brl(prs[0])}</b> a mais para ${prs.length} motoboys, já somado` : ""}`;
    const livres = Object.keys(S.mb.pix || {}).filter((k) => !ks.includes(k));
    el.innerHTML = `${chips}${falhou}
      <div class="mbd-topo"><span><small>Falta pagar</small><b id="mbd-falta"></b></span><span><small>Entregas</small><b id="mbd-ent"></b></span><span><small>Já pago</small><b id="mbd-pago"></b></span></div>
      <p class="mbd-regra"><span>${conta}${em && !(s.zeDias || {})[dia] ? `<br>Zé lido às ${esc(em.slice(11, 16))}` : ""}</span><button class="mbd-at" type="button" data-mbd-ler>Atualizar</button></p>
      ${ks.length ? `<ul class="mbd-lista">${ks.map((k) => mbdLinha(s, dia, k)).join("")}</ul>` : `<p class="foot">Nenhuma entrega do Zé nesse dia.</p>`}
      <details class="if-lista"><summary>+ Motoboy que só fez iFood</summary>
        <div class="toolbar"><input id="mbd-novo" maxlength="60" placeholder="Nome do motoboy" list="mbd-nomes" autocomplete="off"><datalist id="mbd-nomes">${livres.map((k) => `<option value="${esc(mbApelido(k))}">`).join("")}</datalist><button class="btn" type="button" data-mbd-add>Adicionar</button></div></details>
      <p class="foot">Pedido feito depois da meia-noite conta no dia seguinte. A meta entra só na segunda.</p>
      <div class="actions"><button class="btn" type="button" data-mbd-copiar>Copiar resumo</button></div>`;
    mbdTotais();
    const on = el.querySelector(".mbd-dias .on");
    if (on) on.parentElement.scrollLeft = on.offsetLeft;
  }
  function mbdTotais() {
    const dia = S.mb.dia, s = mbSemanaDe(mbSegDe(dia));
    if (!$("#mbd-falta")) return;
    let f = 0, n = 0, p = 0;
    for (const k of mbdChaves(s, dia)) {
      const c = mbdConta(s, dia, k);
      f += Math.max(0, c.falta);
      n += c.n;
      p += c.pago;
    }
    $("#mbd-falta").textContent = brl(f);
    $("#mbd-ent").textContent = n;
    $("#mbd-pago").textContent = brl(p);
  }
  // refaz só a linha: o que está sendo digitado nas outras continua na tela
  function mbdRefaz(li, dia) {
    if (li.isConnected && S.mb.dia === dia) li.outerHTML = mbdLinha(mbSemanaDe(mbSegDe(dia)), dia, li.dataset.mbK);
    mbdTotais();
  }
  // um envio por vez, na ordem: digitar o iFood e tocar em Paguei em seguida não se atropelam
  let mbdFila = Promise.resolve();
  const mbdEnvia = (f) => (mbdFila = mbdFila.then(f, f));
  function mbdIfood(c) {
    const soma = c.hasAttribute("data-mbd-ad"); // o mesmo caminho serve ao adicional, que é em reais
    const [campo, rota, chave, oque, ler] = soma ? ["adicPorDia", "dia-adicional", "adicional", "adicional", mbAdDia] : ["ifoodPorDia", "dia-ifood", "ifood", "iFood", mbIfDia];
    const li = c.closest("li"), dia = S.mb.dia, k = li.dataset.mbK;
    const tx = String(c.value).replace(/[R$\s]/g, "");
    if (soma && tx && !/^\d{1,4}([.,]\d{1,2})?$/.test(tx)) return mbMsg(`Confira o adicional de ${esc(mbApelido(k))} (exemplo: 10 ou 7,50)`);
    const n = soma ? Number(tx.replace(",", ".")) || 0 : parseInt(tx.replace(/\D/g, ""), 10) || 0;
    const s = mbSemanaDe(mbSegDe(dia));
    // a conta muda na hora; se não salvar, volta
    const antes = ler(s, dia)[k] || 0;
    if (n === antes) return;
    const por = (x) => mbTroca({ ...mbSemanaDe(s.segunda), [campo]: { ...mbSemanaDe(s.segunda)[campo], [dia]: { ...ler(mbSemanaDe(s.segunda), dia), [k]: x } } });
    por(n);
    const vv = li.querySelector(".mbd-v");
    const ct = mbdConta(mbSemanaDe(s.segunda), dia, k);
    vv.innerHTML = `<b>${brl(ct.pg && ct.falta > 0 ? ct.falta : ct.valor)}</b><small>${mbN(ct.n)}</small>`;
    mbdTotais();
    mbdEnvia(async () => {
      try {
        mbTroca((await api("POST", "/api/motoboys/" + rota, { segunda: s.segunda, dia, motoboy: k, [chave]: n })).semana);
        mbMsg("");
      } catch (err) {
        por(antes);
        mbMsg(`O ${oque} de ${esc(mbApelido(k))} não salvou: ${esc(err.message)}`);
      }
      const l = [...document.querySelectorAll(".mbd-li")].find((x) => x.dataset.mbK === k);
      if (l && (!l.querySelector("[data-mbd-pago]") || !ct.valor)) mbdRefaz(l, dia); // com o Paguei já na tela não troca a linha, para não perder o toque
    });
  }
  // manda o que falta pagar para a aba Pix de Contas a pagar (ou tira de lá)
  function mbdLancar(li, tirar) {
    const dia = S.mb.dia, k = li.dataset.mbK, seg = mbSegDe(dia);
    li.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const { valor, pago: jaPago } = mbdConta(mbSemanaDe(seg), dia, k);
    mbdEnvia(async () => {
      try {
        if (tirar) {
          await api("DELETE", "/api/pix/" + tirar);
          mbTroca((await api("GET", "/api/motoboys")).semanas.find((s) => s.segunda === seg));
        } else mbTroca((await api("POST", "/api/motoboys/dia-pix", { segunda: seg, dia, motoboy: k, valor, jaPago })).semana);
        mbMsg(tirar ? `Saiu do contas a pagar: ${esc(mbApelido(k))}` : `Lançado no contas a pagar: ${esc(mbApelido(k))}`, true);
      } catch (err) {
        mbMsg(`${tirar ? "Não tirei do contas a pagar" : "Não lancei no contas a pagar"} o pagamento de ${esc(mbApelido(k))}: ${esc(err.message)}`);
      }
      const l = [...document.querySelectorAll(".mbd-li")].find((x) => x.dataset.mbK === k);
      if (l) mbdRefaz(l, dia);
    });
  }
  function mbdPagar(li, desfazer) {
    const dia = S.mb.dia, k = li.dataset.mbK, seg = mbSegDe(dia);
    li.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const { valor, pago: jaPago } = mbdConta(mbSemanaDe(seg), dia, k); // o que está na tela neste toque
    mbdEnvia(async () => {
      try {
        mbTroca((await api("POST", "/api/motoboys/dia-pago", { segunda: seg, dia, motoboy: k, valor, jaPago, desfazer })).semana);
        mbMsg("");
      } catch (err) {
        mbMsg(`Não marquei o pagamento de ${esc(mbApelido(k))}: ${esc(err.message)}`);
      }
      const l = [...document.querySelectorAll(".mbd-li")].find((x) => x.dataset.mbK === k);
      if (l) mbdRefaz(l, dia);
    });
  }
  function mbdResumo() {
    const dia = S.mb.dia, s = mbSemanaDe(mbSegDe(dia));
    let n = 0, v = 0;
    const ls = mbdChaves(s, dia).map((k) => ({ k, c: mbdConta(s, dia, k) })).filter((x) => x.c.valor).map(({ k, c }) => {
      n += c.n;
      v += c.valor;
      return `• ${mbApelido(k)}: ${c.z} Zé${c.i ? ` + ${c.i} iFood` : ""}${c.a ? ` + ${c.a} nosso app` : ""} = ${c.n}${c.ad ? ` + ${brl(c.ad)} adicional` : ""}${c.pr ? ` + ${brl(c.pr)} ano novo` : ""} → ${brl(c.valor)}`;
    });
    return [`*Motoboys · ${mbSem3(dia)} ${MB_DM(dia)}*`, `Por entrega: Zé ${brl(mbCada(s, dia))} · iFood ${brl(s.valorDia[dia].ifood)}`, "", ...ls, "", `*Total do dia: ${brl(v)}* (${mbN(n)})`].join("\n");
  }
  // mais de uma pessoa usa a tela: de 20 em 20 segundos traz o que os outros marcaram, para ninguém pagar duas vezes
  setInterval(async () => {
    const parada = () => $("#mb-res") && S.mb.semanas && S.mb.aba === "dia" && !document.hidden && !S.mb.lendoDia && !(document.activeElement && document.activeElement.matches("#mb-res input"));
    if (!parada()) return;
    const seg = mbSegDe(S.mb.dia), junto = (s) => JSON.stringify([s.pagos, s.pixDia, s.adicPorDia, s.presente, s.ifoodPorDia, s.appPorDia, s.zeParcial, s.zeDias]);
    try {
      await mbdEnvia(async () => {
        const nova = (await api("GET", "/api/motoboys")).semanas.find((s) => s.segunda === seg);
        if (!nova || !parada() || !mbSemanaDe(seg) || junto(nova) === junto(mbSemanaDe(seg))) return;
        mbTroca(nova);
        mbdDesenhar();
      });
    } catch (_) {} // sem conexão: tenta de novo na próxima
  }, 20000);
  /* ----- quadro dia a dia da semana ----- */
  function mbQuadro(s) {
    const linhas = mbDiasSem(s.segunda).map((d) => {
      if (d > S.mb.hoje || !mbZeDia(s, d)) return { d, vazio: true, n: 0, v: 0, pago: 0, falta: 0 }; // dia que ainda não chegou: só o valor por entrega
      const ks = mbdChaves(s, d).map((k) => mbdConta(s, d, k));
      const soma = (f) => ks.reduce((t, c) => t + f(c), 0);
      return { d, n: soma((c) => c.n), v: soma((c) => c.valor), pago: soma((c) => c.pago), falta: soma((c) => Math.max(0, c.falta)) };
    });
    const tot = (x) => linhas.reduce((t, l) => t + l[x], 0);
    const temSeg = linhas.some((l) => mbExtraSeg(s, l.d)), algumaPaga = linhas.some((l) => l.pago);
    const extra = (d) => (mbExtraDia(s, d) ? `<b>+${mbNum(mbExtraDia(s, d))}</b>` : mbExtraSeg(s, d) ? `+${mbNum(mbExtraSeg(s, d))}*` : "–");
    return `<div class="tablewrap mbd-quadro"><table><thead><tr><th>Dia</th><th class="r">Fixo</th><th class="r">Extra</th><th class="r">Entregas</th><th class="r">Total</th>${algumaPaga ? '<th class="r">Pago</th>' : ""}</tr></thead><tbody>${linhas
      .map((l) => `<tr><td>${l.d === S.mb.hoje ? "hoje" : mbSem3(l.d)} ${l.d.slice(8)}</td><td class="r num">${mbNum(MB_FIXO)}</td><td class="r num">${extra(l.d)}</td><td class="r num">${l.vazio ? "–" : l.n}</td><td class="r num">${l.vazio ? "–" : mbNum(l.v)}</td>${algumaPaga ? `<td class="r num">${l.pago ? `<b class="${l.falta ? "" : "d-ok"}">${mbNum(l.pago)}</b>${l.falta ? `<br><small class="d-bad">falta ${mbNum(l.falta)}</small>` : ""}` : "–"}</td>` : ""}</tr>`)
      .join("")}</tbody><tfoot><tr><td><b>Total</b></td><td></td><td></td><td class="r num"><b>${tot("n")}</b></td><td class="r num"><b>${mbNum(tot("v"))}</b></td>${algumaPaga ? `<td class="r num"><b>${mbNum(tot("pago"))}</b></td>` : ""}</tr></tfoot></table></div>
      <p class="foot">Valores em R$. Fixo e extra são por entrega.${temSeg ? " *Extra pago na segunda, só se bater a meta." : ""} iFood: fixo de ${mbNum(MB_FIXO)}, sem extra.${Object.values(s.adicPorDia || {}).some((o) => Object.keys(o).length) ? " O adicional já está no total." : ""}${Object.values(s.presente || {}).some((o) => Object.keys(o).length) ? " O presente de ano novo já está no total." : ""} A meta (+${mbNum(S.mb.extra)} por entrega${Object.keys(s.appPorDia || {}).length ? `; nosso app, +${mbNum(S.mb.vApp.meta)}` : ""}) é à parte, na segunda.</p>`;
  }
  const mbDiasSem = (seg) => [0, 1, 2, 3, 4, 5, 6].map((i) => mbMais(seg, i));
  /* ----- Semana atual: só acompanhar; nada é pago aqui ----- */
  async function mbaLer() {
    if (S.mb.lendoAtual) return;
    S.mb.lendoAtual = true;
    S.mb.erroAtual = null;
    const seg = S.mb.atual, diz = (t) => $("#mba-lendo") && ($("#mba-lendo").textContent = t);
    try {
      for (let d; (d = mbSemanaDe(seg).faltaDias[0]); ) {
        diz(`Lendo ${mbSem3(d)} ${MB_DM(d)} no Zé…`);
        mbTroca((await mbdEnvia(() => api("POST", "/api/motoboys/dia", { segunda: seg, dia: d }))).semana);
      }
      if (!S.mb.lidoDia[S.mb.hoje]) {
        diz("Lendo as entregas de hoje no Zé…");
        mbTroca((await mbdEnvia(() => api("POST", "/api/motoboys/dia", { segunda: seg, dia: S.mb.hoje }))).semana);
        S.mb.lidoDia[S.mb.hoje] = true;
      }
      diz("Vendo como está a meta…");
      mbTroca((await mbdEnvia(() => api("POST", "/api/motoboys/parcial", {}))).semana);
    } catch (err) {
      S.mb.erroAtual = err.message;
    }
    S.mb.lendoAtual = false;
    S.mb.leuAtual = true;
    if (S.mb.aba === "atual" && $("#mb-res")) mbaDesenhar();
  }
  function mbaDesenhar() {
    const el = $("#mb-res"), s = mbSemanaDe(S.mb.atual);
    if (!el || S.mb.aba !== "atual") return;
    if (S.mb.lendoAtual || !S.mb.leuAtual) {
      el.innerHTML = `<p class="foot">Montando a semana de ${MB_DM(s.segunda)} a ${MB_DM(mbFim(s.segunda))}. <b id="mba-lendo">Lendo o Zé…</b></p>`;
      mbaLer();
      return;
    }
    const falhou = S.mb.erroAtual ? `<p class="d-bad">Não consegui ler tudo no Zé: ${esc(S.mb.erroAtual)}</p><div class="actions" style="justify-content:flex-start"><button class="btn" type="button" data-mba-ler>Tentar de novo</button></div>` : "";
    if (s.faltaDias.length || !mbZeDia(s, S.mb.hoje) || !s.parcial) {
      el.innerHTML = falhou; // faltando dia a conta sairia errada
      return;
    }
    const dias = mbDiasSem(s.segunda).filter((d) => mbZeDia(s, d));
    const grupoDe = (d) => (s.grupos || []).find((g) => g.dias.includes(d));
    // o que entra na segunda se bater a meta: R$ 2,00 por entrega e o extra que ficou para a segunda
    // (no iFood, só os R$ 2,00)
    const naSegunda = (d) => { const g = grupoDe(d); return S.mb.extra + (g && g.naSegunda ? g.extra : 0); };
    const por = {};
    for (const d of dias) for (const k of mbdChaves(s, d)) {
      const c = mbdConta(s, d, k), x = (por[k] = por[k] || { z: 0, i: 0, a: 0, v: 0, va: 0 });
      x.z += c.z;
      x.i += c.i;
      x.a += c.a;
      x.v += c.z * naSegunda(d) + c.i * S.mb.extra;
      x.va += c.a * S.mb.vApp.meta;
    }
    const ks = Object.keys(por).filter((k) => por[k].z + por[k].i + por[k].a).sort((a, b) => por[b].z + por[b].i + por[b].a - por[a].z - por[a].i - por[a].a);
    const total = ks.reduce((t, k) => t + por[k].v, 0), bate = s.parcial.valor >= s.parcial.meta, bateA = mbApBate(s);
    // uma meta batendo e a outra não: mostra só o que está ganho e diz de qual é
    const ganho = (x) => (!x.va ? [x.v, bate ? "meta" : "se bater"] : !x.v ? [x.va, bateA ? "meta" : "se bater"] : bate === bateA ? [x.v + x.va, bate ? "meta" : "se bater"] : bate ? [x.v, "só a do Zé"] : [x.va, "só a do nosso app"]);
    el.innerHTML = `${falhou}<div class="mb-st ${bate ? "ok" : "nao"}"><span><b>${bate ? "Zé e iFood: batendo a meta até agora" : "Zé e iFood: abaixo da meta até agora"}</b><small>Liberação em 10min: ${mbPctTx(s.parcial.valor)} (meta ${mbPctTx(s.parcial.meta)})</small></span><span class="mb-st-v"><small>${bate ? "Meta na segunda" : "Se bater a meta"}</small><b>${brl(total)}</b></span></div>${mbApCartao(s, ks.reduce((t, k) => t + por[k].va, 0))}
      <p class="mbd-regra"><span>Semana de ${MB_DM(s.segunda)} a ${MB_DM(mbFim(s.segunda))}, ainda aberta.</span><button class="mbd-at" type="button" data-mba-ler>Atualizar</button></p>
      ${mbQuadro(s)}
      <ul class="mbd-lista">${ks.map((k) => `<li class="mbd-li sem"><div class="mbd-nome"><b>${esc(mbApelido(k))}</b>${mbApTx(por[k].a)}</div><div class="mbd-n"><small>Zé</small><b>${por[k].z}</b></div><div class="mbd-n"><small>iFood</small><b>${por[k].i}</b></div><div class="mbd-v"><b>${brl(ganho(por[k])[0])}</b><small>${ganho(por[k])[1]}</small></div></li>`).join("")}</ul>
      <p class="foot">O iFood é digitado em Pagar hoje, dia por dia, e soma aqui sozinho.</p>`;
  }
  function mbSemana() {
    return (S.mb.semanas || []).find((s) => s.segunda === S.mb.sel);
  }
  // v2026.12.25c: semana com extra de fim de ano vem dividida em grupos de dias com o mesmo valor (regra no _worker.js);
  // semana comum é um grupo só. v2026.12.28e: fixo (R$ 5,50) e extra são pagos no próprio dia; "Pagar" é SÓ a meta da semana.
  const MB_FIXO = 5.5;
  const mbDiasTx = (g) => (g.dias.length === 1 ? MB_DM(g.dias[0]) : `${g.dias[0].slice(5, 7) === g.dias[g.dias.length - 1].slice(5, 7) ? g.dias[0].slice(8) : MB_DM(g.dias[0])} ${g.dias.length === 2 ? "e" : "a"} ${MB_DM(g.dias[g.dias.length - 1])}`);
  const mbMeta = (bateu) => (bateu ? S.mb.extra : 0);
  // v2026.12.28j: o administrador marca o que eles já receberam (fixo, extra, meta) em cada grupo de dias; "Pagar" é o que falta.
  // Sem marcação salva: fixo recebido no dia, extra recebido no dia (menos g.naSegunda) e meta ainda não.
  const mbMarcas = (s, g) => (s.recebido && s.recebido[g.chave]) || { fixo: true, extra: !g.naSegunda, meta: false };
  // valor por entrega de cada parte; o extra de sábado e domingo só vale batendo a meta (ou se já foi pago)
  // entrega do iFood não tem extra nenhum (Tálisson, 31/12): sempre R$ 5,50 e mais a meta
  const mbValores = (g, bateu, ifood) => (ifood
    ? { fixo: MB_FIXO, extra: 0, meta: mbMeta(bateu) }
    : { fixo: g.fixo, extra: g.soMeta && !bateu && !g.rec.extra ? 0 : g.extra, meta: mbMeta(bateu) });
  const mbPor = (g, bateu, recebido, ifood) => { const v = mbValores(g, bateu, ifood); return ["fixo", "extra", "meta"].reduce((n, x) => n + (g.rec[x] === recebido ? v[x] : 0), 0); };
  const mbPagar = (g, bateu, ifood) => mbPor(g, bateu, false, ifood);
  const mbPagarTx = (g, bateu) => { const z = mbPagar(g, bateu), i = mbPagar(g, bateu, true); return z === i ? brl(z) : `${brl(z)} (iFood ${brl(i)})`; };
  function mbPartes(s) {
    if (!s.grupos) {
      const g = { chave: "semana", fixo: MB_FIXO, extra: 0, soMeta: false };
      return [{ ...g, rec: mbMarcas(s, g), ze: s.ze || {}, ifood: s.ifood || {} }];
    }
    return s.grupos.map((g, i) => {
      const ze = {};
      for (const d of g.dias) for (const [k, n] of Object.entries((s.zeDias || {})[d] || {})) ze[k] = (ze[k] || 0) + n;
      // iFood digitado antes sem separar os dias: entra no primeiro grupo e a tela pede para separar
      return { ...g, rec: mbMarcas(s, g), ze, ifood: s.ifoodDias ? s.ifoodDias[g.chave] || {} : i ? {} : s.ifood || {} };
    });
  }
  // v2027.01.01zb: entregas do nosso app num grupo de dias. Fixo e meta seguem as mesmas marcas do "já receberam"
  const mbApGrupo = (s, g, k) => (g.dias || mbDiasSem(s.segunda)).reduce((n, d) => n + (mbApDia(s, d)[k] || 0), 0);
  const mbApKs = (s) => Object.values(s.appPorDia || {}).flatMap((o) => Object.keys(o));
  const mbSoma = (o) => Object.values(o || {}).reduce((x, y) => x + y, 0);
  // v2026.12.25d: Pix de cada motoboy ao lado do valor a pagar (só administrador)
  const mbPix = (k) => (S.mb.pix || {})[k] || {};
  const mbApelido = (k) => mbPix(k).nome || mbNome(k);
  function mbPixTipo(c) {
    if (c.includes("@")) return "e-mail";
    if (c.startsWith("+")) return "celular";
    return /^\d{11}$/.test(c) ? "CPF" : /^\d{14}$/.test(c) ? "CNPJ" : "aleatória";
  }
  function mbPixCel(k) {
    const c = mbPix(k).chave;
    return c ? `<small class="foot">${mbPixTipo(c)}: ${esc(c)}</small>${S.usuario.admin ? '<br><button class="link" type="button" data-mb-pix-ed>Editar Pix</button>' : ""}` : "";
  }
  // v2026.12.28f: embaixo do valor, um toque copia a chave Pix (ou abre o cadastro de quem ainda não tem)
  const mbPixBotao = (k) => (mbPix(k).chave
    ? `<button class="btn small" type="button" data-mb-pix-cp aria-label="Copiar a chave Pix de ${esc(mbApelido(k))}">Chave Pix</button>`
    : S.usuario.admin ? `<button class="link" type="button" data-mb-pix-ed>Cadastrar Pix</button>` : `<small class="foot">sem Pix</small>`);
  function mbNomeCel(k, soIfood) {
    const n = mbPix(k).nome, sm = mbSemana(), nApp = sm ? mbApGrupo(sm, {}, k) : 0;
    return `<button class="mb-ab" type="button" data-mb-ab aria-expanded="${S.mb.ab.has(k)}"><b>${esc(mbApelido(k))}</b>${soIfood && !nApp ? ' <small class="foot">(só iFood)</small>' : ""}</button>${mbApTx(nApp)}${n && k.includes("@") ? `<small class="foot mb-login">${esc(mbNome(k))}</small>` : ""}`;
  }
  function mbPixEditar(tr) {
    const k = tr.dataset.mbK, p = mbPix(k);
    mbPixPronto(tr);
    const cel = tr.querySelector("[data-mb-nome]"); // na primeira coluna, para aparecer inteiro no celular
    cel.innerHTML = `<b>${esc(mbApelido(k))}</b><div style="display:grid;gap:6px;min-width:190px;margin-top:6px">
      <input data-mb-pix-nome maxlength="60" placeholder="Nome do motoboy" aria-label="Nome do motoboy" value="${esc(p.nome || "")}">
      <input data-mb-pix-chave maxlength="77" placeholder="Chave Pix" aria-label="Chave Pix de ${esc(mbApelido(k))}" value="${esc(p.chave || "")}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <span><button class="btn small primary" type="button" data-mb-pix-ok>Salvar Pix</button> <button class="link" type="button" data-mb-pix-x>Cancelar</button></span>
      <small class="d-bad" data-mb-pix-erro></small></div>`;
    cel.querySelector(p.nome ? "[data-mb-pix-chave]" : "[data-mb-pix-nome]").focus();
  }
  // troca só as células do motoboy: o iFood digitado e ainda não salvo continua na tela
  function mbPixPronto(tr) {
    const k = tr.dataset.mbK;
    tr.querySelector("[data-mb-pix]").innerHTML = mbPixCel(k);
    tr.querySelector("[data-mb-pix-bt]").innerHTML = mbPixBotao(k);
    tr.querySelector("[data-mb-nome]").innerHTML = mbNomeCel(k, tr.hasAttribute("data-mb-so"));
  }
  async function mbPixSalvar(tr, b) {
    b.disabled = true;
    try {
      const r = await api("POST", "/api/motoboys/pix", { motoboy: tr.dataset.mbK, nome: tr.querySelector("[data-mb-pix-nome]").value, chave: tr.querySelector("[data-mb-pix-chave]").value });
      S.mb.pix = r.pix;
      if (tr.isConnected) mbPixPronto(tr);
    } catch (err) {
      b.disabled = false;
      const e = tr.querySelector("[data-mb-pix-erro]");
      if (e) e.textContent = "Não salvou: " + err.message;
    }
  }
  function mbLinha(k, partes) {
    const nome = esc(mbApelido(k));
    const campo = (p) => `<input class="mb-if" data-mbg="${p.chave}" inputmode="numeric" maxlength="4" style="width:${partes.length > 1 ? 52 : 70}px;text-align:right" value="${p.ifood[k] || ""}" placeholder="0" aria-label="Entregas iFood de ${nome}${p.dias ? " em " + mbDiasTx(p) : ""}">`;
    const cel = partes.length > 1
      ? partes.map((p) => `<td class="r num mb-g" data-l="${mbDiasTx(p)}">${p.ze[k] || 0} + ${campo(p)}</td>`).join("")
      : `<td class="r num mb-g" data-l="Zé">${partes[0].ze[k] || 0}</td><td class="r mb-g" data-l="iFood">${campo(partes[0])}</td>`;
    const so = !partes.some((p) => p.ze[k]);
    return `<tr${S.mb.ab.has(k) ? ' class="ab"' : ""} data-mb-k="${esc(k)}"${so ? " data-mb-so" : ""}><td title="${esc(k)}" data-mb-nome>${mbNomeCel(k, so)}</td><td class="r num mb-p"><b data-mb-pg></b><div data-mb-pix-bt style="margin-top:6px">${mbPixBotao(k)}</div></td>${cel}<td class="r num mb-d" data-l="Entregas" data-mb-tot></td><td class="r num mb-d" data-l="Já receberam" data-mb-pago></td><td class="r num mb-d" data-l="Total geral" data-mb-geral></td><td class="mb-d mb-d-pix" data-l="Pix" data-mb-pix>${mbPixCel(k)}</td></tr>`;
  }
  async function mbLerDias(seg) {
    if (S.mb.lendo) return;
    S.mb.lendo = seg;
    S.mb.erroDias = null;
    try {
      for (;;) {
        const i = S.mb.semanas.findIndex((x) => x.segunda === seg);
        const s = S.mb.semanas[i];
        if (!s || !(s.faltaDias.length || s.incompleta)) break;
        const dia = s.faltaDias[0];
        if ($("#mb-lendo") && S.mb.sel === seg) $("#mb-lendo").textContent = dia ? `Lendo as entregas do Zé do dia ${MB_DM(dia)}…` : "Vendo se a semana bateu a meta…";
        const r = dia ? await api("POST", "/api/motoboys/dia", { segunda: seg, dia }) : await api("POST", "/api/motoboys/fechar", { segunda: seg });
        const j = S.mb.semanas.findIndex((x) => x.segunda === seg);
        if (j >= 0) S.mb.semanas[j] = { ...r.semana, ifood: S.mb.semanas[j].ifood, ifoodDias: S.mb.semanas[j].ifoodDias };
      }
    } catch (err) {
      S.mb.erroDias = { seg, texto: err.message };
    }
    S.mb.lendo = null;
    desenharMotoboys();
  }
  // v2026.12.28l: o que está aberto ou recolhido na tela fica lembrado no aparelho
  const mbAberto = (k) => { try { return localStorage.getItem(k) === "1"; } catch { return false; } };
  const mbGuardar = (k, v) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* sem armazenamento: só não lembra */ } };
  const mbDetTx = (v) => (v ? "Fechar todos" : "Abrir todos");
  function mbAbrir(tr, v) {
    tr.classList.toggle("ab", v);
    if (!tr.dataset.mbK) return; // linha do total
    S.mb.ab[v ? "add" : "delete"](tr.dataset.mbK);
    const b = tr.querySelector("[data-mb-ab]");
    if (b) b.setAttribute("aria-expanded", v);
  }
  function desenharMotoboys() {
    const el = $("#mb-res");
    const s = mbSemana();
    if (!el || S.mb.aba !== "anterior") return;
    if (!s) {
      el.innerHTML = `<p class="foot">Ainda não chegou nenhuma semana. Toda segunda às 9h o robô do seu computador manda a semana anterior; ou clique em <b>Importar semana (arquivo)</b> e escolha o arquivo da pasta <i>pagamento-motoboy\\semanas</i>.</p>`;
      return;
    }
    const bateu = s.liberacao >= s.meta;
    const partes = mbPartes(s);
    const varios = partes.length > 1;
    const cartao = `
      <div class="mb-st ${bateu ? "ok" : "nao"}"><span><b>Zé e iFood: ${bateu ? "bateu a meta" : "não bateu a meta"}</b><small>Liberação em 10min: ${mbPctTx(s.liberacao)} (meta ${mbPctTx(s.meta)})</small></span><span class="mb-st-v"><small></small><b id="mb-tp2"></b></span></div>${mbApCartao(s)}`;
    // sem todos os dias lidos não mostra valor nenhum: a conta sairia errada
    if (s.faltaDias.length || s.incompleta) {
      const erro = S.mb.erroDias && S.mb.erroDias.seg === s.segunda ? S.mb.erroDias.texto : null;
      el.innerHTML = (s.incompleta ? "" : cartao) + (erro
        ? `<p class="d-bad">Não consegui ler a semana no Zé: ${esc(erro)}</p><div class="actions"><button class="btn" type="button" data-mb-dias>Tentar de novo</button></div>`
        : `<p class="foot">Buscando a semana de ${MB_DM(s.segunda)} a ${MB_DM(mbFim(s.segunda))} no Zé. Só demora na primeira vez. <b id="mb-lendo">Lendo as entregas…</b></p>`);
      if (!erro) mbLerDias(s.segunda);
      return;
    }
    const tot = (k) => partes.reduce((n, p) => n + (p.ze[k] || 0) + (p.ifood[k] || 0) + mbApGrupo(s, p, k), 0);
    const chaves = [...new Set(partes.flatMap((p) => [...Object.keys(p.ze), ...Object.keys(p.ifood)]).concat(mbApKs(s)))].sort((a, b) => tot(b) - tot(a));
    const somaDias = partes.reduce((n, p) => n + mbSoma(p.ze), 0);
    const avisos = varios
      ? (somaDias !== mbSoma(s.ze) ? `<p class="foot d-bad"><b>A soma dos dias deu ${somaDias} entregas do Zé, mas a semana veio com ${mbSoma(s.ze)}. Confira antes de pagar.</b></p>` : "") +
        (!s.ifoodDias && mbSoma(s.ifood) ? `<p class="foot d-bad"><b>O iFood desta semana foi digitado sem separar os dias e está todo em ${mbDiasTx(partes[0])}. Separe por dia e salve.</b></p>` : "")
      : "";
    // o que eles já receberam: marcar ou desmarcar refaz a conta na hora e já salva
    const marca = (p, x, v) => (x === "extra" && !p.extra
      ? `<td class="r foot">sem extra</td>`
      : `<td class="r num"><label><span data-mb-v>${brl(v[x])}</span><input type="checkbox" data-mb-rec="${p.chave}" data-mb-x="${x}"${p.rec[x] ? " checked" : ""} aria-label="Já receberam: ${x}, ${p.dias ? mbDiasTx(p) : "semana toda"}"></label></td>`);
    const valores = `<details class="mb-dobra" data-mb-guarda="mb-rec-aberto"${mbAberto("mb-rec-aberto") ? " open" : ""}><summary><b>O que eles já receberam?</b><small id="mb-rec-res"></small></summary>
      <p class="foot" style="margin:0 0 8px">Marque o que já foi pago. O valor é por entrega do Zé${varios ? `; no iFood é sempre ${brl(MB_FIXO)} de fixo, sem extra` : " e do iFood"}. <span id="mb-rec-msg" role="status"></span></p>
      <div class="tablewrap mb-rec"><table><thead><tr><th>Dias</th><th class="r">Fixo</th><th class="r">Extra</th><th class="r">Meta</th><th class="r">Falta pagar</th></tr></thead><tbody id="mb-rec">${partes
        .map((p) => {
          const v = mbValores(p, bateu);
          return `<tr data-mb-rg="${p.chave}"><td style="white-space:nowrap"><b>${p.dias ? mbDiasTx(p) : "Semana toda"}</b></td>${marca(p, "fixo", v)}${marca(p, "extra", v)}${marca(p, "meta", v)}<td class="r num"><b data-mb-falta></b></td></tr>`;
        })
        .join("")}</tbody></table></div></details>`;
    const cab = varios
      ? partes.map((p) => `<th class="r">${mbDiasTx(p)}<br><small>Zé + iFood<br><span data-mb-cada="${p.chave}"></span> cada</small></th>`).join("")
      : `<th class="r">Entregas Zé</th><th class="r">Entregas iFood</th>`;
    const pe = varios ? partes.map((p) => `<td class="r num mb-g" data-l="${mbDiasTx(p)}"><b data-mb-tg="${p.chave}"></b></td>`).join("") : `<td class="r num mb-g" data-l="Zé"><b id="mb-tz"></b></td><td class="r num mb-g" data-l="iFood"><b id="mb-ti"></b></td>`;
    const nota = "<b>Pagar</b> é o que não está marcado como recebido";
    const porDia = Object.values(s.pagos || {}).some((d) => Object.keys(d).length)
      ? `<details class="mb-dobra" data-mb-guarda="mb-dias-aberto"${mbAberto("mb-dias-aberto") ? " open" : ""}><summary><b>Fixo pago dia a dia</b></summary>${mbQuadro(s)}</details>`
      : "";
    el.innerHTML = `${cartao}${valores}${porDia}${avisos}
      <div class="mb-tit"><span><b>Quanto pagar</b><small>Toque no nome para ver as entregas ou digitar o iFood</small></span><button class="link" type="button" data-mb-det>${mbDetTx(false)}</button></div>
      <div class="tablewrap mb-lista"><table><thead><tr><th>Motoboy</th><th class="r">Pagar<br><small>o que falta</small></th>${cab}<th class="r mb-d">Entregas</th><th class="r mb-d">Já receberam</th><th class="r mb-d">Total geral</th><th class="mb-d">Pix</th></tr></thead>
        <tbody id="mb-corpo">${chaves.map((k) => mbLinha(k, partes)).join("")}</tbody>
        <tfoot><tr><td><b>TOTAL</b></td><td class="r num mb-p"><b id="mb-tp" style="color:${bateu ? "#16843e" : "#c02828"}"></b></td>${pe}<td class="r num mb-d" data-l="Entregas"><b id="mb-tt"></b></td><td class="r num mb-d" data-l="Já receberam"><b id="mb-tj"></b></td><td class="r num mb-d" data-l="Total geral"><b id="mb-tg"></b></td><td class="mb-d mb-d-pix"></td></tr></tfoot></table></div>
      <details class="if-lista"><summary>+ Motoboy que só fez iFood</summary>
        <div class="toolbar"><input id="mb-novo" maxlength="60" placeholder="Nome do motoboy"><button class="btn" type="button" data-mb-add>Adicionar</button></div></details>
      <p class="foot" id="mb-se"></p>
      ${mbApKs(s).length ? `<p class="foot">Entrega do nosso app: ${brl(S.mb.vApp.dia)} no dia e ${brl(S.mb.vApp.meta)} se bater a meta da loja: o motoqueiro sair em até 10 min em ${mbPctTx(S.mb.vApp.alvo)} dos pedidos. Conta sozinha quando o motoqueiro finaliza.</p>` : ""}
      <p class="foot">Só pedidos entregues por motoboy (sem retirada e cancelado) · ${nota}.${s.ifoodEm ? ` · iFood salvo por ${esc(s.ifoodPor || "?")} em ${MB_DM(s.ifoodEm)} ${s.ifoodEm.slice(11, 16)}` : ""}</p>
      <div class="actions"><button class="btn" type="button" data-mb-copiar id="mb-copiar">Copiar mensagem</button><button class="btn primary" type="button" data-mb-salvar id="mb-salvar">Salvar iFood</button></div>`;
    mbSomar();
  }
  // iFood digitado na tela: { grupo: { motoboy: entregas } }
  function mbLer() {
    const out = {};
    document.querySelectorAll("#mb-corpo .mb-if").forEach((c) => {
      const g = (out[c.dataset.mbg] = out[c.dataset.mbg] || {});
      const n = parseInt(String(c.value).replace(/\D/g, ""), 10);
      if (n > 0) g[c.closest("tr").dataset.mbK] = n;
    });
    return out;
  }
  // conta de um motoboy, com o que está digitado na tela
  function mbConta(k, partes, ifood, bateu) {
    const c = { z: 0, i: 0, a: 0, pagar: 0, pago: 0, seBatesse: 0, grupos: [] }, s = mbSemana();
    for (const p of partes) {
      const z = p.ze[k] || 0, i = (ifood[p.chave] || {})[k] || 0;
      c.z += z;
      c.i += i;
      const a = mbApGrupo(s, p, k), fx = a * S.mb.vApp.dia, mt = a * S.mb.vApp.meta, bA = mbApBate(s);
      c.a += a;
      c.pagar += (p.rec.fixo ? 0 : fx) + (bA && !p.rec.meta ? mt : 0);
      c.seBatesse += (p.rec.fixo ? 0 : fx) + (p.rec.meta ? 0 : mt);
      c.pago += (p.rec.fixo ? fx : 0) + (bA && p.rec.meta ? mt : 0);
      c.pagar += z * mbPagar(p, bateu) + i * mbPagar(p, bateu, true);
      c.seBatesse += z * mbPagar(p, true) + i * mbPagar(p, true, true);
      c.pago += z * mbPor(p, bateu, true) + i * mbPor(p, bateu, true, true);
      c.grupos.push(z + i + a);
    }
    return c;
  }
  function mbSomar() {
    const s = mbSemana();
    if (!s || !$("#mb-corpo")) return;
    const bateu = s.liberacao >= s.meta;
    const ifood = mbLer(), partes = mbPartes(s);
    let tz = 0, ti = 0, ta = 0, pagar = 0, pago = 0, se = 0;
    const tg = partes.map(() => 0);
    for (const p of partes) {
      const tr = $(`[data-mb-rg="${p.chave}"]`), cada = $(`[data-mb-cada="${p.chave}"]`), v = mbValores(p, bateu);
      tr.querySelectorAll("[data-mb-rec]").forEach((c) => (c.parentElement.querySelector("[data-mb-v]").textContent = brl(v[c.dataset.mbX])));
      tr.querySelector("[data-mb-falta]").textContent = brl(mbPagar(p, bateu));
      if (cada) cada.textContent = mbPagarTx(p, bateu);
    }
    document.querySelectorAll("#mb-corpo tr").forEach((tr) => {
      const c = mbConta(tr.dataset.mbK, partes, ifood, bateu);
      // o adicional foi pago no dia: entra só na conferência, nunca no que falta pagar
      c.pago += Object.values(s.adicPorDia || {}).reduce((t, o) => t + (o[tr.dataset.mbK] || 0), 0);
      c.pago += Object.values(s.presente || {}).reduce((t, o) => t + (o[tr.dataset.mbK] || 0), 0);
      tz += c.z;
      ti += c.i;
      ta += c.a;
      pagar += c.pagar;
      pago += c.pago;
      se += c.seBatesse;
      c.grupos.forEach((n, x) => (tg[x] += n));
      tr.querySelector("[data-mb-tot]").textContent = c.z + c.i + c.a;
      tr.querySelector("[data-mb-pg]").textContent = brl(c.pagar);
      tr.querySelector("[data-mb-pago]").textContent = brl(c.pago);
      tr.querySelector("[data-mb-geral]").textContent = brl(c.pago + c.pagar);
    });
    if (partes.length > 1) partes.forEach((p, x) => ($(`[data-mb-tg="${p.chave}"]`).textContent = tg[x]));
    else {
      $("#mb-tz").textContent = tz;
      $("#mb-ti").textContent = ti;
    }
    $("#mb-tt").textContent = tz + ti + ta;
    $("#mb-tp").textContent = brl(pagar);
    $("#mb-tp2").textContent = brl(pagar);
    $("#mb-tp2").previousElementSibling.textContent = "Total a pagar";
    const faltas = partes.map((p) => mbPagar(p, bateu)), menor = Math.min(...faltas), maior = Math.max(...faltas);
    $("#mb-rec-res").textContent = !maior ? "Nada a pagar" : menor === maior ? `Falta ${brl(maior)} por entrega` : `Falta de ${brl(menor)} a ${brl(maior)} por entrega`;
    $("#mb-tj").textContent = brl(pago);
    $("#mb-tg").textContent = brl(pago + pagar);
    $("#mb-se").textContent = se - pagar < 0.005 ? "" : `Se tivesse batido ${!bateu && ta && !mbApBate(s) ? "as duas metas" : bateu ? "a meta do nosso app" : "a meta do Zé"}, faltaria pagar ${brl(se)}.`;
  }
  function mbMensagem() {
    const s = mbSemana();
    const bateu = s.liberacao >= s.meta;
    const ifood = mbLer(), partes = mbPartes(s);
    let tot = 0, pagar = 0;
    const ls = [...document.querySelectorAll("#mb-corpo tr")].map((tr) => {
      const k = tr.dataset.mbK;
      const c = mbConta(k, partes, ifood, bateu);
      tot += c.z + c.i + c.a;
      pagar += c.pagar;
      return `• ${mbApelido(k)}: ${c.z} Zé${c.i ? ` + ${c.i} iFood` : ""}${c.a ? ` + ${c.a} nosso app` : ""} = ${c.z + c.i + c.a} → ${brl(c.pagar)}`;
    });
    return [
      `*Motoboys · Semana ${s.numero || ""} (${MB_DM(s.segunda)} a ${MB_DM(mbFim(s.segunda))})*`,
      `${bateu ? "BATEU A META" : "NÃO BATEU A META"} · Liberação em 10min ${mbPctTx(s.liberacao)} (meta ${mbPctTx(s.meta)})`,
      ...(mbApKs(s).length && s.appLib && s.appLib.valor != null ? [`Nosso app: ${mbApBate(s) ? "bateu" : "não bateu"} a meta · Saída em 10min ${mbPctTx(s.appLib.valor)} (meta ${mbPctTx(s.appLib.meta)})`] : []),
      `Falta pagar por entrega: ${partes.map((p) => (p.dias ? `${mbDiasTx(p)} ${mbPagarTx(p, bateu)}` : mbPagarTx(p, bateu))).join(" · ")}`,
      "",
      ...ls,
      "",
      `*Total a pagar: ${brl(pagar)}* (${tot} entregas)`,
    ].join("\n");
  }
  // marcou ou desmarcou: refaz a conta sem redesenhar (o iFood digitado continua na tela) e salva; se não salvar, volta como estava
  async function mbMarcar(c) {
    const s = mbSemana(), antes = s.recebido, seg = s.segunda;
    s.recebido = Object.fromEntries(mbPartes(s).map((p) => [p.chave, { ...p.rec }]));
    s.recebido[c.dataset.mbRec][c.dataset.mbX] = c.checked;
    mbSomar();
    const travar = (sim) => document.querySelectorAll("#mb-rec input, #mb-salvar").forEach((x) => (x.disabled = sim));
    const diz = (t) => $("#mb-rec-msg") && ($("#mb-rec-msg").innerHTML = t);
    travar(true);
    diz("Salvando…");
    try {
      await api("POST", "/api/motoboys/recebido", { segunda: seg, recebido: s.recebido });
      diz("<b>Salvo ✓</b>");
    } catch (err) {
      s.recebido = antes;
      if (c.isConnected) {
        c.checked = !c.checked;
        mbSomar();
      }
      diz(`<b class="d-bad">Não salvou: ${esc(err.message)}</b>`);
    }
    travar(false);
    const nova = document.querySelector(`#mb-rec [data-mb-rec="${c.dataset.mbRec}"][data-mb-x="${c.dataset.mbX}"]`);
    if (nova) nova.focus({ preventScroll: true });
  }
  document.addEventListener("toggle", (ev) => {
    if (ev.target.dataset && ev.target.dataset.mbGuarda) mbGuardar(ev.target.dataset.mbGuarda, ev.target.open);
  }, true);
  document.addEventListener("change", (ev) => {
    if (ev.target.hasAttribute && ev.target.hasAttribute("data-mb-rec")) mbMarcar(ev.target);
  });
  async function mbImportar(arq) {
    try {
      const d = JSON.parse(await arq.text());
      const m = arq.name.match(/(\d{4})-semana-(\d{1,2})/);
      if (!m || !d.motoboys) throw new Error("escolha o arquivo AAAA-semana-NN.json da pasta pagamento-motoboy\\semanas");
      const segunda = mbSegundaIso(Number(m[1]), Number(m[2]));
      await api("POST", "/api/motoboys/importar", { segunda, numero: Number(m[2]), liberacao: d.liberacao, meta: d.meta, motoboys: d.motoboys });
      S.mb.sel = segunda;
      await carregarMotoboys(true);
      mbMsg(`Semana ${Number(m[2])} importada. Agora digite o iFood de cada motoboy e clique em Salvar iFood.`, true);
    } catch (err) {
      mbMsg("Não importou: " + esc(err.message));
    }
  }
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest && ev.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-pg-denovo")) {
      S.falhou = false;
      render();
      carregar();
    } else if (b.id === "btn-motoboys") {
      fecharMenu();
      abrirMotoboys();
    } else if (b.dataset.mbAba) {
      if (!S.mb.semanas) return;
      S.mb.aba = b.dataset.mbAba;
      if (S.mb.aba === "dia") {
        S.mb.dia = S.mb.hoje;
        S.mb.lidoDia[S.mb.hoje] = false; // tocou em Pagar hoje: puxa de novo
      }
      mbMostrar();
    } else if (b.dataset.mbdDia) {
      S.mb.dia = b.dataset.mbdDia;
      S.mb.erroDia = null;
      mbMsg("");
      mbdDesenhar();
    } else if (b.hasAttribute("data-mbd-ler")) mbdLer(S.mb.dia, true);
    else if (b.hasAttribute("data-mba-ler")) {
      S.mb.leuAtual = false;
      S.mb.lidoDia[S.mb.hoje] = false;
      mbaDesenhar();
    } else if (b.hasAttribute("data-mbd-pago")) mbdPagar(b.closest("li"));
    else if (b.hasAttribute("data-mbd-desfaz")) mbdPagar(b.closest("li"), true);
    else if (b.hasAttribute("data-mbd-lanca")) mbdLancar(b.closest("li"));
    else if (b.hasAttribute("data-mbd-tira")) mbdLancar(b.closest("li"), b.dataset.mbdTira);
    else if (b.hasAttribute("data-mbd-copiar")) {
      const ok = await copiarTexto(mbdResumo());
      b.textContent = ok ? "Copiado" : "Não copiou";
      setTimeout(() => (b.textContent = "Copiar resumo"), 2500);
    } else if (b.hasAttribute("data-mbd-add")) {
      const nome = String($("#mbd-novo").value).trim();
      if (!nome) return;
      // nome já cadastrado: usa o mesmo motoboy (com o Pix dele)
      const k = Object.keys(S.mb.pix || {}).find((x) => mbApelido(x).toLowerCase() === nome.toLowerCase()) || nome.toLowerCase();
      if (!mbdNovos(S.mb.dia).includes(k)) mbdNovos(S.mb.dia).push(k);
      mbdDesenhar();
      const li = [...document.querySelectorAll(".mbd-li")].find((x) => x.dataset.mbK === k);
      if (li) li.querySelector("input").focus();
    } else if (b.hasAttribute("data-mb-det")) {
      const v = b.textContent === mbDetTx(false);
      document.querySelectorAll(".mb-lista tbody tr, .mb-lista tfoot tr").forEach((tr) => mbAbrir(tr, v));
      b.textContent = mbDetTx(v);
    } else if (b.hasAttribute("data-mb-ab")) {
      const tr = b.closest("tr");
      mbAbrir(tr, !tr.classList.contains("ab"));
    } else if (b.hasAttribute("data-mb-importar")) $("#mb-arq").click();
    else if (b.hasAttribute("data-mb-add")) {
      const nome = String($("#mb-novo").value).trim().toLowerCase();
      if (!nome) return;
      if (!document.querySelector(`#mb-corpo tr[data-mb-k="${CSS.escape(nome)}"]`)) {
        S.mb.ab.add(nome); // já abre, para digitar o iFood
        $("#mb-corpo").insertAdjacentHTML("beforeend", mbLinha(nome, mbPartes(mbSemana()).map((p) => ({ ...p, ifood: {} }))));
      }
      $("#mb-novo").value = "";
      mbSomar();
      const novo = document.querySelector(`#mb-corpo tr[data-mb-k="${CSS.escape(nome)}"] .mb-if`);
      if (novo) novo.focus();
    } else if (b.hasAttribute("data-mb-salvar")) {
      b.disabled = true;
      document.querySelectorAll("#mb-rec input").forEach((x) => (x.disabled = true));
      try {
        const r = await api("POST", "/api/motoboys/ifood", { segunda: S.mb.sel, ...(mbSemana().grupos ? { ifoodDias: mbLer() } : { ifood: mbLer().semana }) });
        const i = S.mb.semanas.findIndex((x) => x.segunda === S.mb.sel);
        if (i >= 0) S.mb.semanas[i] = r.semana;
        desenharMotoboys();
        mbMsg("iFood salvo. ✓", true);
      } catch (err) {
        mbMsg("Não salvou: " + esc(err.message));
      } finally {
        b.disabled = false;
        document.querySelectorAll("#mb-rec input").forEach((x) => (x.disabled = false));
      }
    } else if (b.hasAttribute("data-mb-pix-ed")) mbPixEditar(b.closest("tr"));
    else if (b.hasAttribute("data-mb-pix-x")) mbPixPronto(b.closest("tr"));
    else if (b.hasAttribute("data-mb-pix-ok")) mbPixSalvar(b.closest("tr"), b);
    else if (b.hasAttribute("data-mb-pix-cp")) {
      const ok = await copiarTexto(mbPix(b.closest("tr").dataset.mbK).chave);
      b.textContent = ok ? "✓ Copiado!" : "Não copiou";
      setTimeout(() => (b.textContent = "Chave Pix"), 2500);
    } else if (b.hasAttribute("data-mb-dias")) {
      S.mb.erroDias = null;
      desenharMotoboys();
    } else if (b.hasAttribute("data-mb-copiar")) {
      const ok = await copiarTexto(mbMensagem());
      b.textContent = ok ? "✓ Copiado!" : "Não copiou";
      setTimeout(() => { if ($("#mb-copiar")) $("#mb-copiar").textContent = "Copiar mensagem"; }, 3000);
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target.matches && ev.target.matches("[data-mbd-if],[data-mbd-ad]")) ev.target.blur();
  });
  document.addEventListener("input", (ev) => {
    if (ev.target.classList && ev.target.classList.contains("mb-if")) mbSomar();
  });
  document.addEventListener("change", (ev) => {
    if (ev.target.matches && ev.target.matches("[data-mbd-if],[data-mbd-ad]")) mbdIfood(ev.target);
    else if (ev.target.id === "mb-sem") {
      S.mb.sel = ev.target.value;
      mbMsg("");
      desenharMotoboys();
    } else if (ev.target.id === "mb-arq" && ev.target.files[0]) {
      mbImportar(ev.target.files[0]);
      ev.target.value = "";
    }
  });
  /* ---------- v2026.12.23i: estoque em valor (só administrador). Quem lê o Linx é o robô do GitHub (estoque.yml) ---------- */
  let evRelogio = null;
  function abrirEstoqueValor() {
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="ev-t" style="max-width:760px">
      <h3 id="ev-t">Estoque em valor</h3>
      <p class="foot">Quanto vale o estoque que está no Linx. O robô lê sozinho de hora em hora, das 9h às 22h.</p>
      <div id="ev-res"><p class="foot">Carregando…</p></div>
      <div class="actions"><button class="btn primary" type="button" data-ev-ler>Ler o Linx agora</button><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    carregarEstoqueValor();
  }
  async function carregarEstoqueValor() {
    clearTimeout(evRelogio);
    let r;
    try {
      r = await api("GET", "/api/estoque-valor");
    } catch (e) {
      if ($("#ev-res")) $("#ev-res").innerHTML = `<p class="d-bad"><b>Não consegui carregar: ${esc(e.message)}</b></p>`;
      return;
    }
    const el = $("#ev-res"), bt = document.querySelector("[data-ev-ler]");
    if (!el) return;
    if (bt) { bt.disabled = !!r.pedido; bt.textContent = r.pedido ? "Lendo o Linx…" : "Ler o Linx agora"; }
    if (r.pedido) evRelogio = setTimeout(carregarEstoqueValor, 20000);
    const aviso = r.pedido ? `<p class="foot">O robô está lendo o Linx desde ${hhmm(r.pedido.em)}. Leva uns 4 minutos e aparece aqui sozinho.</p>` : r.semResposta ? '<p class="d-bad"><b>O último pedido não teve resposta do robô.</b> Aperte de novo; se repetir, avise o Tálisson.</p>' : "";
    const e = r.estoque;
    // o bloco do painel mostra a mesma leitura desta janela
    Object.assign(PG_EV, { quem: S.sessao, e: e || null, em: Date.now(), falhou: false });
    pbPintar();
    if (!e) {
      el.innerHTML = aviso || '<p class="foot">O robô ainda não mandou nenhuma leitura. Aperte <b>Ler o Linx agora</b>.</p>';
      return;
    }
    const t = e.totais;
    const conferir = [
      t.negativos ? `<b>${t.negativos}</b> produtos com estoque negativo no Linx (tiram ${brl(-t.negCusto)} do custo)` : "",
      t.custoMaior ? `<b>${t.custoMaior}</b> produtos com custo maior que o preço de venda` : "",
      t.semCusto ? `<b>${t.semCusto}</b> produtos com estoque e sem custo` : "",
    ].filter(Boolean);
    const dias = (e.dias || []).slice(0, 14);
    el.innerHTML = `${aviso}<p class="foot">Lido no Linx em <b>${dceDM(e.quando)}</b>, ${t.produtos} produtos com estoque.</p>
      <div class="r-cards">
        <div class="r-card"><p class="r-tit">A preço de custo</p><div class="r-num">${brl(t.custo)}</div><p class="foot">custo médio do Linx</p></div>
        <div class="r-card"><p class="r-tit">A preço de venda</p><div class="r-num">${brl(t.venda)}</div><p class="foot">se vender tudo pelo preço da loja</p></div>
      </div>
      ${conferir.length ? `<p class="r-tit" style="margin-top:1rem">Conferir no Linx, porque mexe no valor</p><ul class="foot" style="margin:.2rem 0 .8rem;padding-left:1.1rem">${conferir.map((x) => `<li>${x}</li>`).join("")}</ul>` : ""}
      ${dias.length > 1 ? `<p class="r-tit" style="margin-top:1rem">Últimos dias</p><div class="tablewrap"><table><thead><tr><th>Dia</th><th class="r">A custo</th><th class="r">A venda</th></tr></thead><tbody>${dias.map((d) => `<tr><td>${d[0].slice(8, 10)}/${d[0].slice(5, 7)}</td><td class="r num">${brl(d[1])}</td><td class="r num">${brl(d[2])}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  }
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest && ev.target.closest("button");
    if (!b) return;
    if (b.id === "btn-estoque-valor" || b.dataset.act === "estoque-valor") {
      fecharMenu();
      abrirEstoqueValor();
    } else if (b.dataset.evLer !== undefined) {
      b.disabled = true;
      try {
        await api("POST", "/api/estoque-valor/atualizar", {});
        carregarEstoqueValor();
      } catch (e) {
        b.disabled = false;
        if ($("#ev-res")) $("#ev-res").insertAdjacentHTML("afterbegin", `<p class="d-bad"><b>Não consegui chamar o robô: ${esc(e.message)}</b></p>`);
      }
    }
  });

  /* ---------- desligado com estoque: produto com estoque no Linx mas desligado no Zé ou no iFood (só avisa, não liga nada) ---------- */
  // Nome do Linx vem abreviado ("CERV BRAHMA CHOPP LT 350ML"): troca as abreviações antes de comparar com o nome do app
  function dceNomeLinx(d) {
    return String(d || "")
      .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
      .replace(/\bcerv\b\.?/g, "cerveja ").replace(/\brefri\b|\bref\b|\brefrig\b/g, "refrigerante ").replace(/\bln\b/g, "long neck ")
      .replace(/\bwhisk\b|\bwhs\b|\bwisky\b/g, "whisky ").replace(/\bvh\b|\bvn\b/g, "vinho ").replace(/\bsalg\b/g, " ")
      .replace(/\b\d+\s*x\s*\d+\s*(un)?\b/g, " ").replace(/\bc\/\s*\d+\b/g, " ").replace(/\b(des|desc|ret|retornavel|pbr|un|und|cx|pct|pc|pack|sleek|gf|lt|lata)\b/g, " ")
      .replace(/\s+/g, " ").trim();
  }
  // "Já ativei": a marca vale até a próxima leitura daquele app (mesma regra do _worker.js)
  const AT_FOLGA = 5 * 60000;
  const atLeituras = (D) => ({ ze: Date.parse((D && D.ze && D.ze.quando) || ""), ifood: Math.max(0, ...["ifoodTodos", "ifoodAtivos"].map((k) => Date.parse((D && D[k] && D[k].quando) || "") || 0)) });
  function atMarca(D) {
    const mapa = new Map((D.ativados || []).map((x) => [x.app + x.id, x]));
    const lei = atLeituras(D);
    return (app, p) => {
      const m = !p.ativo && mapa.get(app + p.id);
      if (!m) return p;
      if (!(lei[app] >= m.em + AT_FOLGA) || (m.visto && lei[app] <= m.visto)) return Object.assign(p, { ativo: true, marcado: true });
      return m.visto ? p : Object.assign(p, { volta: { app, em: m.em, como: m.como, leitura: lei[app] } });
    };
  }
  // junta as leituras: estoque do Linx × Zé (do robô) × iFood (da extensão) × vendas dos últimos 30 dias × bebidas gelando
  function dceCruzar(D, agoraMs) {
    const linx = new Map(); // código → {cod, nome, qtd}
    for (const [cod, nome, qtd, venda, art] of (D.estoque && D.estoque.itens) || []) {
      const k = semZero(cod) || String(nome);
      const a = linx.get(k) || { cod: String(cod), nome: String(nome).trim(), art: art || "", qtd: 0, ze: [], ifood: [], gel: null, preco: 0 };
      a.qtd += Number(qtd) || 0;
      if (!a.preco && Number(venda) > 0) a.preco = Number(venda); // preço de venda da loja (Linx), para mostrar ao lado do Zé/iFood
      linx.set(k, a);
    }
    // preço de venda do Linx por código de barras, de TODOS os cadastros (mesmo sem estoque), para o selo "Loja" aparecer em qualquer produto pesquisado (v2026.12.30zm)
    LD.linx = linx; // v2027.01.02k: todos os cadastros do Linx, com ou sem estoque, para a Loja aparecer em qualquer produto
    LD.precoLinx = new Map();
    LD.precoSite = D.precoSite || {};
    for (const a of linx.values()) if (a.preco) { const k = semZero(a.cod); if (k && !LD.precoLinx.has(k)) LD.precoLinx.set(k, a.preco); }
    const comEst = [...linx.values()].filter((x) => x.qtd >= 1);
    const lista = comEst.map((x) => [x.cod, dceNomeLinx(x.nome), x]); // formato que o ligaPorNome entende ([1] = nome)
    const porEan = new Map(comEst.map((x) => [semZero(x.cod), x]));
    // tipo de bebida diferente (vodka × gin, vinho × espumante) nunca é o mesmo produto
    const TIPO = /\b(vodka|gin|whisky|cachaca|aguardente|rum|licor|conhaque|tequila|vinho|espumante|aperitivo)\b/;
    const tipo = (s) => ((String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().match(TIPO) || [])[1] || "").replace("aguardente", "cachaca");
    const acha = (ean, nome) => {
      const par = ldParFixo(ean, nome);
      if (par) return porEan.get(par) || null;
      const e = porEan.get(semZero(ean));
      if (e) return e;
      const c = nome ? (ligaPorNome(nome, lista) || [])[2] : null;
      if (!c) return null;
      const a = tipo(nome), b = tipo(c.nome);
      return a && b && a !== b ? null : c;
    };
    // iFood: a leitura mais nova manda no ligado/desligado (igual à margem)
    const todos = (D.ifoodTodos && D.ifoodTodos.itens) || [];
    const at = D.ifoodAtivos && D.ifoodAtivos.itens ? D.ifoodAtivos : null;
    const atNovo = at && (!D.ifoodTodos || String(at.quando) >= String(D.ifoodTodos.quando));
    const mapa = new Map(todos.map((x) => [x[0], { id: x[0], nome: x[1], ean: x[2], ativo: atNovo ? false : x[3] === true }]));
    if (at) for (const x of at.itens) mapa.set(x[0], { id: x[0], nome: x[1], ean: x[2] || (mapa.get(x[0]) || {}).ean, ativo: atNovo ? true : x[3] === true });
    const marca = atMarca(D);
    for (const p of mapa.values()) {
      const l = acha(p.ean, p.nome);
      if (l) l.ifood.push(marca("ifood", p));
    }
    const mapaZe = new Map();
    // Zé: o robô manda nome, ligado e o EAN do par no iFood (o Zé não mostra EAN)
    for (const [id, nome, ativo, ean] of (D.ze && D.ze.itens) || []) {
      if (ativo == null) continue;
      const l = acha(ean, nome), p = { id: String(id), nome, ativo: ativo === 1 };
      mapaZe.set(p.id, p);
      if (l) l.ze.push(marca("ze", p));
    }
    // long neck é long neck, lata é lata: quando o nome do Linx diz qual é, o cadastro da outra embalagem não entra na dúvida
    const EMB = [["ln", /\b(ln|long ?neck)\b/], ["lata", /\b(lt|lata|latao)\b/]];
    const emb = (s) => (EMB.find(([, re]) => re.test(String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase())) || [""])[0];
    for (const l of comEst) {
      const e = emb(l.nome);
      if (e) for (const app of ["ze", "ifood"]) if (l[app].length > 1) {
        const certo = (p) => emb(p.nome) === e || (p.ean && semZero(p.ean) === semZero(l.cod));
        const so = l[app].filter(certo);
        l[app] = so.length ? so : l[app].filter((p) => !emb(p.nome)).length ? l[app].filter((p) => !emb(p.nome)) : l[app];
      }
    }
    // o que a loja ensinou (v2026.12.29zf) vale mais que o nome parecido: "no iFood ele é este" ou "não tem no iFood"
    for (const [cod, n] of Object.entries(D.nomes || {})) {
      const l = porEan.get(cod);
      if (!l) {
        // ensinado para um produto que está sem estoque: o cadastro do app não fica pendurado em outro parecido
        for (const app of ["ze", "ifood"]) { const t = new Set(((n[app] || {}).ids || []).map(String)); if (t.size) for (const x of comEst) x[app] = x[app].filter((p) => !t.has(String(p.id))); }
        continue;
      }
      l.nao = {};
      l.ens = [];
      l.erro = n.erro || null;
      for (const [app, m] of [["ze", mapaZe], ["ifood", mapa]]) {
        if (!n[app]) continue;
        if (n[app].nao) { l[app] = []; l.nao[app] = true; continue; }
        const ps = (n[app].ids || []).map((i) => m.get(String(i))).filter(Boolean);
        if (!ps.length) continue;
        l.ens.push(app);
        const ja = new Set(comEst.flatMap((x) => x[app]));
        for (const x of comEst) x[app] = x[app].filter((p) => !ps.includes(p));
        l[app] = ps.map((p) => (ja.has(p) ? p : marca(app, p)));
      }
    }
    // vendas (Relatório Vendas Dinâmico, lido pelo robô do caixa): nome do Linx cortado em 40 letras
    const chave40 = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 40).trim();
    const vend = new Map();
    for (const [p, q] of (D.vendas && D.vendas.itens) || []) vend.set(chave40(p), (vend.get(chave40(p)) || 0) + (Number(q) || 0));
    // bebidas gelando: nota chegou há menos de 8 h → ainda não é erro
    const gel = [];
    for (const g of D.gelando || []) {
      if (g.status !== "gelando" && g.status !== "sem_par") continue;
      if (/^p:/.test(g.ean)) continue;
      const l = porEan.get(semZero(g.ean)) || (ligaPorNome(g.nome, lista) || [])[2];
      if (!l) continue;
      (l.gelL = l.gelL || []).push(g);
      if (!l.gel || g.liga_em > l.gel) l.gel = g.liga_em;
    }
    const oc = D.ocultos || {};
    const sim = (arr) => (arr.length ? arr.some((x) => x.ativo) : null); // null = não achei no app
    const out = { lista: [], gelando: [], ocultos: [], semApp: 0, comEstoque: comEst.length, com: comEst };
    for (const l of comEst) {
      l.zeLig = sim(l.ze);
      l.ifLig = sim(l.ifood);
      l.volta = ((l.zeLig === false && l.ze.find((x) => x.volta)) || (l.ifLig === false && l.ifood.find((x) => x.volta)) || {}).volta;
      l.vendeu = Math.round((vend.get(chave40(l.nome)) || 0) * 100) / 100;
      if (l.zeLig === null && l.ifLig === null) { out.semApp++; continue; }
      if (l.zeLig !== false && l.ifLig !== false) continue;
      if (oc[l.cod]) out.ocultos.push(l);
      else if (l.gel && (Date.parse(l.gel + "-03:00") > agoraMs || l.gelL.some((g) => g.mao))) out.gelando.push(l);
      else out.lista.push(l);
    }
    const ord = (a, b) => b.vendeu - a.vendeu || b.qtd - a.qtd;
    out.lista.sort(ord);
    out.gelando.sort(ord);
    out.ocultos.sort(ord);
    return out;
  }
  // Excel "Relatórios → Estoque → Posição" do Linx: Código, Descrição, ..., Quant. Estoque (+ "Data Emissão" no topo)
  function dceLerEstoque(rows) {
    const norm = (x) => String(x ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
    let hi = -1, quando = "";
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const h = (rows[i] || []).map(norm);
      const e = h.indexOf("data emissao");
      if (e >= 0 && !quando) {
        const m = String((rows[i] || []).slice(e + 1).find((c) => c) || "").match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)/);
        if (m) quando = `${m[3]}-${m[2]}-${m[1]}T${m[4].length === 5 ? m[4] + ":00" : m[4]}`;
      }
      if (h.includes("codigo") && h.some((c) => c.startsWith("descri")) && h.some((c) => c.startsWith("quant") && c.includes("estoque"))) { hi = i; break; }
    }
    if (hi < 0) return null;
    const h = rows[hi].map(norm);
    const cCod = h.indexOf("codigo"), cDesc = h.findIndex((c) => c.startsWith("descri")), cQ = h.findIndex((c) => c.startsWith("quant") && c.includes("estoque"));
    const cArt = h.indexOf("artigo"), itens = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r || r[cCod] == null || !/\d/.test(String(r[cCod]))) continue;
      itens.push([String(r[cCod]).trim(), String(r[cDesc] ?? "").trim(), numBR(r[cQ]), 0, String(r[cArt] ?? "").trim()]);
    }
    return { quando, itens };
  }
  const dceDM = (s) => (s ? `${String(s).slice(8, 10)}/${String(s).slice(5, 7)} ${String(s).slice(11, 16)}`.trim() : "");
  function dceMsg(html, ok) {
    const el = $("#dce-msg");
    if (el) el.innerHTML = html ? `<p class="foot ${ok ? "d-ok" : "d-bad"}"><b>${html}</b></p>` : "";
  }
  async function dceImportar(file) {
    try {
      if (!file.size) throw new Error("o arquivo veio vazio (0 KB). Baixe de novo no Linx.");
      await comXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      let lido = null;
      for (const nome of wb.SheetNames) {
        lido = dceLerEstoque(XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, raw: true, defval: null }));
        if (lido && lido.itens.length) break;
      }
      if (!lido || !lido.itens.length) throw new Error("não achei as colunas Código, Descrição e Quant. Estoque. É o Excel de Estoque → Posição?");
      dceMsg("Enviando…", true);
      const r = await api("POST", "/api/desligados/estoque", lido);
      dceMsg(`✓ Estoque do Linx recebido: ${r.produtos} produtos.`, true);
      await pgLer();
      ldPintar();
    } catch (e) {
      dceMsg("Não li a planilha: " + esc(e.message || e));
    }
  }
  function dceTexto() {
    const r = PG_EST.cz;
    if (!r) return "";
    const l = r.lista.slice(0, 40).map((x) => `• ${x.nome} (estoque ${x.qtd}) – desligado no ${[x.zeLig === false ? "Zé" : "", x.ifLig === false ? "iFood" : ""].filter(Boolean).join(" e ")}`);
    return `📦 *Desligados com estoque* (${r.lista.length})\nTêm estoque no Linx e estão desligados no app. Conferir e ligar:\n${l.join("\n")}${r.lista.length > 40 ? `\n…e mais ${r.lista.length - 40}` : ""}`;
  }
  document.addEventListener("change", (ev) => {
    if (ev.target && ev.target.id === "dce-arq" && ev.target.files && ev.target.files[0]) dceImportar(ev.target.files[0]);
  });
  /* ---------- bebidas gelando: nota chegou → liga no Zé e no iFood 8 h depois (se estiver desligado) ---------- */
  const GL_HM = (s) => String(s || "").slice(11, 16);
  const GL_DM = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : "");
  const glMs = (s) => Date.parse(String(s) + "-03:00");
  function abrirGelar() {
    fecharModal();
    S.gl = S.gl || {};
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="gl-t" style="max-width:1080px">
      <h3 id="gl-t">Bebidas gelando</h3>
      <p class="foot">Quando a nota fiscal chega, cada bebida fica aqui por 8 horas (tempo de gelar no freezer). Destilado, chocolate e salgadinho não esperam. Na hora, o robô <b>liga no Zé e no iFood o que estiver desligado</b>. O que já estava ligado não é mexido. Chegou quebrado ou errado? Aperte <b>Não ligar</b>.</p>
      <div id="gl-topo"></div>
      <div id="gl-msg"></div>
      <div id="gl-res"><p class="foot">Carregando…</p></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    carregarGelar();
  }
  function glMsg(html, ok) {
    const el = $("#gl-msg");
    if (el) el.innerHTML = html ? `<p class="foot ${ok ? "d-ok" : "d-bad"}"><b>${html}</b></p>` : "";
  }
  function glSituacao(x, agoraMs) {
    const res = [];
    if (x.ze_res) res.push("Zé: " + esc(x.ze_res));
    if (x.ifood_res) res.push("iFood: " + esc(x.ifood_res === "ligar" ? "pedido ao notebook, esperando ligar" : x.ifood_res));
    const det = x.detalhe ? `<br><small class="foot">${esc(x.detalhe)}</small>` : "";
    if (x.status === "nao_ligar") return `<span class="pill p-pend">Não ligar</span>${det}`;
    if (x.status === "gelando") {
      const falta = glMs(x.liga_em) - agoraMs;
      const tmin = Math.ceil(falta / 60000), h = Math.floor(tmin / 60), mi = tmin % 60;
      return falta > 0 ? `<span class="pill p-pend">Gelando</span><br><small class="foot">faltam ${h ? h + " h " : ""}${mi} min</small>` : `<span class="pill p-pend">Pronta</span><br><small class="foot">liga na próxima rodada do robô (de hora em hora)</small>`;
    }
    if (x.status === "sem_par") return `<span class="pill p-dif">Não sei qual produto é</span>${S.usuario && S.usuario.admin ? `<br><button class="link" type="button" data-gl-par="${x.id}">Escolher no Zé/iFood</button>` : `<br><small class="foot">o administrador precisa escolher</small>`}`;
    if (x.status === "teste") return `<span class="pill p-pend">Teste</span><br><small class="foot">${res.join("<br>") || esc(x.detalhe || "")}</small>`;
    if (x.status === "erro") return `<span class="pill p-dif">Erro</span><br><small class="foot">${res.join("<br>")}${x.detalhe ? "<br>" + esc(x.detalhe) : ""}</small>`;
    if (x.status === "vencido") return `<span class="pill p-dif">Não ligou</span>${det}`;
    return `<span class="pill p-ok">Feito</span><br><small class="foot">${res.join("<br>") || esc(x.detalhe || "")}</small>`;
  }
  async function carregarGelar() {
    const el = $("#gl-res");
    if (!el) return;
    let r;
    try {
      r = await api("GET", "/api/gelar");
    } catch (err) {
      el.innerHTML = `<p class="d-bad">Não consegui carregar: ${esc(err.message)}</p>`;
      return;
    }
    if (!$("#gl-res")) return;
    S.gl.lista = r.itens;
    const agoraMs = glMs(r.agora);
    const visto = r.ifoodVisto && r.ifoodVisto.em ? glMs(r.ifoodVisto.em) : 0;
    const ifoodOk = visto && agoraMs - visto < 30 * 60000;
    const teste = r.modo !== "ligar";
    $("#gl-topo").innerHTML = `<div class="r-cards">
      <div class="r-card"><p class="r-tit">Modo</p><div class="r-num ${teste ? "" : "d-ok"}" style="font-size:1.1rem">${teste ? "🧪 Teste" : "✅ Ligando de verdade"}</div><p class="foot">${teste ? "o robô só avisa o que ligaria" : "o robô liga no Zé e no iFood"}</p>${S.usuario && S.usuario.admin ? `<button class="btn" type="button" data-gl-modo="${teste ? "ligar" : "teste"}">${teste ? "Passar a ligar de verdade" : "Voltar para o teste"}</button>` : ""}</div>
      <div class="r-card"><p class="r-tit">Robô do Zé</p><div class="r-num" style="font-size:1.1rem">${r.robo && r.robo.em ? GL_DM(r.robo.em) + " " + GL_HM(r.robo.em) : "—"}</div><p class="foot">última rodada (de hora em hora, 9h40 às 23h40)</p></div>
      <div class="r-card"><p class="r-tit">iFood (notebook)</p><div class="r-num ${ifoodOk ? "d-ok" : "d-bad"}" style="font-size:1.1rem">${visto ? (ifoodOk ? "✓ " : "⚠️ ") + GL_DM(r.ifoodVisto.em) + " " + GL_HM(r.ifoodVisto.em) : "nunca"}</div><p class="foot">${ifoodOk ? "a extensão está olhando os pedidos" : "o notebook com o Brave e a extensão do iFood está ligado?"}</p></div>
    </div>`;
    const linhas = r.itens
      .map((x) => {
        const alvo = (l) => (Array.isArray(l) && l.length ? l.map((a) => esc(a.nome)).join("<br>") : "—");
        const acao =
          x.status === "gelando" || x.status === "sem_par"
            ? `<button class="link" type="button" data-gl-nao="${x.id}">Não ligar</button>`
            : x.status === "nao_ligar"
              ? `<button class="link" type="button" data-gl-volta="${x.id}">Ligar sim</button>`
              : "";
        return `<tr><td>${GL_DM(x.chegou_em)} ${GL_HM(x.chegou_em)}</td><td><b>${esc(x.nome)}</b><br><small class="foot">${esc(x.fornecedor || "")}${x.qtd ? " · qtd " + esc(x.qtd) : ""}</small></td><td>${GL_DM(x.liga_em)} <b>${GL_HM(x.liga_em)}</b></td><td><small>${alvo(x.ze)}</small></td><td><small>${alvo(x.ifood)}</small></td><td>${glSituacao(x, agoraMs)}</td><td class="r">${acao}</td></tr>
        <tr id="gl-par-${x.id}" hidden><td colspan="7"></td></tr>`;
      })
      .join("");
    el.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Chegou</th><th>Produto da nota</th><th>Liga às</th><th>No Zé</th><th>No iFood</th><th>Situação</th><th></th></tr></thead><tbody>${
      linhas || `<tr><td colspan="7">Nenhuma nota nos últimos 3 dias. As notas aparecem aqui quando o robô de notas lê o XML.</td></tr>`
    }</tbody></table></div>`;
  }
  function glAbrirPar(id) {
    const x = (S.gl.lista || []).find((i) => String(i.id) === String(id));
    const tr = $("#gl-par-" + id);
    if (!x || !tr) return;
    const c = x.cand || { ze: [], ifood: [] };
    const caixa = (lado, l) =>
      (l || []).length
        ? l.map((a, i) => `<label style="display:block"><input type="checkbox" data-gl-c="${lado}" value="${i}"> ${esc(a.nome)}${a.certeza ? ` <small class="foot">(${esc(a.certeza)})</small>` : ""}</label>`).join("")
        : `<p class="foot">Nenhum parecido.</p>`;
    tr.hidden = false;
    tr.firstElementChild.innerHTML = `<div style="padding:8px 4px">
      <p class="foot">Qual é <b>${esc(x.nome)}</b>? Marque todos que devem ser ligados quando ele chegar (ex.: unidade e pacote). Vale para as próximas notas também.</p>
      <div class="mgrid"><div><b>Zé</b>${caixa("ze", c.ze)}</div><div><b>iFood</b>${caixa("ifood", c.ifood)}</div></div>
      <label style="display:block;margin-top:6px"><input type="checkbox" data-gl-nenhum> Não vende no Zé nem no iFood (não ligar nada)</label>
      <div class="actions"><button class="btn primary" type="button" data-gl-salvar="${x.id}">Salvar</button></div></div>`;
  }
  async function glSalvarPar(id) {
    const x = (S.gl.lista || []).find((i) => String(i.id) === String(id));
    const tr = $("#gl-par-" + id);
    if (!x || !tr) return;
    const c = x.cand || { ze: [], ifood: [] };
    const pega = (lado) => [...tr.querySelectorAll(`[data-gl-c="${lado}"]:checked`)].map((e) => c[lado][Number(e.value)]).filter(Boolean);
    const nenhum = !!tr.querySelector("[data-gl-nenhum]:checked");
    try {
      await api("POST", `/api/gelar/${id}/par`, { ze: pega("ze"), ifood: pega("ifood"), nenhum });
      glMsg("Guardado. O robô usa essa escolha agora e nas próximas notas. ✓", true);
    } catch (err) {
      glMsg("Não salvou: " + esc(err.message));
    }
    carregarGelar();
  }
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest && ev.target.closest("button");
    if (!b) return;
    if (b.id === "btn-gelar") {
      fecharMenu();
      abrirGelar();
    } else if (b.dataset.glNao || b.dataset.glVolta) {
      const id = b.dataset.glNao || b.dataset.glVolta;
      b.disabled = true;
      try {
        await api("POST", `/api/gelar/${id}/${b.dataset.glNao ? "nao-ligar" : "ligar-de-novo"}`, {});
        glMsg(b.dataset.glNao ? "Certo: esse produto não vai ser ligado." : "Voltou para a lista: liga na hora marcada.", true);
      } catch (err) {
        glMsg("Não mudou: " + esc(err.message));
      }
      carregarGelar();
    } else if (b.dataset.glPar) glAbrirPar(b.dataset.glPar);
    else if (b.dataset.glSalvar) glSalvarPar(b.dataset.glSalvar);
    else if (b.dataset.glModo) {
      const ligar = b.dataset.glModo === "ligar";
      if (ligar && !confirm("A partir de agora o robô vai LIGAR de verdade no Zé e no iFood os produtos que chegaram na nota, 8 horas depois. Confirma?")) return;
      try {
        await api("POST", "/api/gelar/modo", { modo: b.dataset.glModo });
        glMsg(ligar ? "Pronto: o robô passa a ligar de verdade na próxima rodada." : "Voltou para o teste: o robô só avisa.", true);
      } catch (err) {
        glMsg("Não mudou: " + esc(err.message));
      }
      carregarGelar();
    }
  });
  /* ---------- devoluções (só administrador): produtos quebrados/errados/vencidos que voltam ao fornecedor ---------- */
  const DEV_MOTIVO = { quebrado: "Quebrado/avariado", errado: "Produto errado", vencido: "Vencido", outro: "Outro" };
  const DEV_ST = { pendente: "Pendente", andamento: "Em andamento", devolvido: "Devolvido" };
  const DEV_PILL = { pendente: "p-dif", andamento: "p-pend", devolvido: "p-ok" };
  /* ---------- aviso de produto desativado/reativado: só monta a mensagem para o grupo DESATIVADOS ---------- */
  const IC_DES = '<circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" />';
  const DS_MOT = [["acabou", "Acabou o estoque"], ["gelando", "Está gelando"], ["avaria", "Quebrado / avariado"], ["vencido", "Vencido"], ["outro", "Outro motivo"]];
  function abrirDesativado() {
    fecharModal();
    S.dsMot = "acabou";
    S.dsTipo = "des";
    S.dsOnde = "ambos";
    const bt = (attr, v, txt, on) => `<button type="button" class="fs-tipo${on ? " on" : ""}" ${attr}="${v}">${txt}</button>`;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal fs-modal";
    div.innerHTML = `<div class="modal-box fs-box" role="dialog" aria-modal="true" aria-label="Avisar produto desativado">
      <h3 class="fs-tit">Avisar no grupo DESATIVADOS</h3>
      <div class="fs-tipos ds-linha">${bt("data-ds-tipo", "des", "🚫 Desativei", true)}${bt("data-ds-tipo", "ati", "✅ Ativei de novo", false)}</div>
      <label class="fs-campo"><span class="fs-rot">Produto (um por linha)</span><textarea id="ds-prod" rows="2" maxlength="600" placeholder="Ex.: Heineken 600 ml"></textarea></label>
      <p class="fs-onde">Onde?</p>
      <div class="fs-tipos ds-linha">${bt("data-ds-onde", "ambos", "Zé e iFood", true)}${bt("data-ds-onde", "ze", "Só Zé", false)}${bt("data-ds-onde", "ifood", "Só iFood", false)}</div>
      <div id="ds-mot-box"><p class="fs-onde">Por quê?</p>
      <div class="fs-tipos">${DS_MOT.map(([k, n], i) => bt("data-ds-mot", k, n, i === 0)).join("")}</div>
      <input id="ds-outro" class="fs-in" maxlength="200" placeholder="Escreva o motivo" hidden></div>
      <p class="fs-onde">Mensagem:</p>
      <textarea id="ds-tx" class="rs-tx" rows="5" readonly></textarea>
      <p class="fs-erro" id="ds-erro"></p>
      <div class="fs-nav"><button class="btn fs-btn" type="button" data-act="fechar-modal">Fechar</button><button class="btn primary fs-btn" type="button" id="ds-copiar">📋 Copiar mensagem</button></div>
    </div>`;
    document.body.appendChild(div);
    $("#ds-prod").addEventListener("input", dsAtualiza);
    $("#ds-outro").addEventListener("input", dsAtualiza);
    dsAtualiza();
    $("#ds-prod").focus();
  }
  function dsAtualiza() {
    if (!$("#ds-tx")) return;
    const prods = $("#ds-prod").value.split("\n").map((x) => x.trim()).filter(Boolean);
    const onde = { ambos: "Zé e iFood", ze: "Zé", ifood: "iFood" }[S.dsOnde];
    const des = S.dsTipo === "des";
    $("#ds-mot-box").hidden = !des;
    const mot = S.dsMot === "outro" ? ($("#ds-outro").value.trim() || "outro motivo") : (DS_MOT.find(([k]) => k === S.dsMot) || [, ""])[1];
    const d = new Date();
    const hora = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} às ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const l = [des ? "🚫 *Produto desativado*" : "✅ *Produto ativado de novo*"];
    (prods.length ? prods : ["(nome do produto)"]).forEach((p) => l.push(`• ${p}`));
    l.push(`📍 ${onde}`);
    if (des) l.push(`❓ Motivo: ${mot}`);
    l.push(`👤 ${(S.usuario && S.usuario.nome) || ""} · ${hora}`);
    $("#ds-tx").value = l.join("\n");
    $("#ds-erro").textContent = "";
  }
  /* ---------- vasilhames: caixas e cascos que a loja deve (ou que devem à loja) ---------- */
  const IC_VAS = '<rect x="3" y="9" width="18" height="11" rx="1.5" /><path d="M7 9V5h2v4M11 9V4h2v5M15 9V5h2v4" />';
  const VAS_LADO = { loja_deve: "A loja deve", devem_loja: "Devem à loja" };
  function abrirVasilhames() {
    fecharModal();
    S.vas = S.vas || { status: "devendo" };
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="vs-t" style="max-width:980px">
      <h3 id="vs-t">Vasilhames</h3>
      <p class="foot">Caixas de bebida e cascos que ficaram devendo. Registre aqui em vez de mandar no grupo ESTOQUE. Quando acertar, aperte <b>Quitado</b>. Para avisar o grupo, use <b>📋 Copiar mensagem</b>.</p>
      <div id="vs-cards" class="r-cards"></div>
      <details class="if-lista" id="vs-novo-box" open><summary id="vs-novo-sum">+ Registrar</summary>
        <form id="f-vas" autocomplete="off">
          <input type="hidden" id="vs-id" value="">
          <div class="mgrid">
            <div class="field"><label for="vs-lado">Quem deve?</label><select id="vs-lado" required><option value="loja_deve">A loja deve (a nossa loja vai devolver)</option><option value="devem_loja">Devem à loja (vão devolver para nós)</option></select></div>
            <div class="field"><label for="vs-quem">Com quem</label><input id="vs-quem" list="vs-l-quem" maxlength="80" required placeholder="Ex.: Disfrota, loja do centro, João"></div>
            <div class="field"><label for="vs-item">O quê</label><input id="vs-item" list="vs-l-item" maxlength="120" required placeholder="Ex.: caixa de Heineken 600 ml"></div>
            <div class="field"><label for="vs-qtd">Quantidade</label><input id="vs-qtd" inputmode="decimal" required placeholder="0"></div>
          </div>
          <div class="field"><label for="vs-obs">Observação (opcional)</label><input id="vs-obs" maxlength="500" placeholder="Ex.: pegamos emprestado no sábado, devolver na próxima entrega"></div>
          <p class="d-bad" id="vs-erro"></p>
          <div class="actions"><button class="btn" type="button" data-act="vas-limpar">Limpar</button><button class="btn primary" type="submit" id="vs-salvar">Registrar</button></div>
        </form>
      </details>
      <datalist id="vs-l-quem"></datalist><datalist id="vs-l-item"></datalist>
      <div class="toolbar"><label class="foot" for="vs-f-st">Mostrar</label><select id="vs-f-st"><option value="devendo">Ainda devendo</option><option value="quitado">Já quitados</option><option value="">Todos</option></select>
        <button class="btn small primary" type="button" data-act="vas-copiar">📋 Copiar mensagem</button></div>
      <div id="vs-msg"></div>
      <div id="vs-res"><p class="foot">Carregando…</p></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    $("#vs-f-st").value = S.vas.status;
    carregarVasilhames();
  }
  function vasMsg(html, ok) {
    const el = $("#vs-msg");
    if (!el) return;
    el.innerHTML = html ? `<p class="foot ${ok ? "d-ok" : "d-bad"}"><b>${html}</b></p>` : "";
    clearTimeout(S.vasT);
    if (html && ok) S.vasT = setTimeout(() => { if ($("#vs-msg")) $("#vs-msg").innerHTML = ""; }, 6000);
  }
  const vasQtd = (v) => Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
  const vasDt = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : "");
  async function carregarVasilhames() {
    const el = $("#vs-res");
    if (!el) return;
    let r, ab;
    try {
      r = await api("GET", "/api/vasilhames?status=" + encodeURIComponent(S.vas.status));
      ab = S.vas.status === "devendo" ? r : await api("GET", "/api/vasilhames?status=devendo");
    } catch (err) {
      el.innerHTML = `<p class="d-bad">Não consegui carregar: ${esc(err.message)}</p>`;
      return;
    }
    if (!$("#vs-res")) return;
    S.vas.lista = r.lista;
    S.vas.abertos = ab.lista;
    const soma = (lado) => ab.lista.filter((x) => x.lado === lado).reduce((a, x) => a + (x.qtd || 0), 0);
    $("#vs-cards").innerHTML = `
      <div class="r-card"><p class="r-tit">A loja deve</p><div class="r-num ${soma("loja_deve") ? "d-bad" : ""}">${vasQtd(soma("loja_deve"))}</div><p class="foot">caixas/cascos para devolver</p></div>
      <div class="r-card"><p class="r-tit">Devem à loja</p><div class="r-num">${vasQtd(soma("devem_loja"))}</div><p class="foot">para receber de volta</p></div>`;
    $("#vs-l-quem").innerHTML = r.quem.map((p) => `<option value="${esc(p)}">`).join("");
    $("#vs-l-item").innerHTML = r.itens.map((p) => `<option value="${esc(p)}">`).join("");
    const linhas = r.lista
      .map((d) => {
        const quem = `Registrado por ${d.por || "?"} em ${vasDt(d.criado_em)} ${String(d.criado_em || "").slice(11, 16)}` + (d.atualizado_por && d.atualizado_em !== d.criado_em ? ` · última mudança: ${d.atualizado_por}` : "");
        const acao = d.status === "devendo" ? `<button class="btn small primary" type="button" data-vas-st="${d.id}" data-st="quitado">✓ Quitado</button>` : `<span class="pill p-ok">Quitado ${vasDt(d.quitado_em)}</span> <button class="link" type="button" data-vas-st="${d.id}" data-st="devendo">desfazer</button>`;
        const apagar = S.usuario && S.usuario.admin ? ` · <button class="link" type="button" data-vas-del="${d.id}">Apagar</button>` : "";
        return `<tr title="${esc(quem)}"><td>${vasDt(d.criado_em)}</td><td><span class="pill ${d.lado === "loja_deve" ? "p-dif" : "p-pend"}">${VAS_LADO[d.lado] || ""}</span></td><td><b>${esc(d.quem)}</b></td><td>${esc(d.item)}${d.obs ? `<br><small class="foot">${esc(d.obs)}</small>` : ""}</td><td class="r num">${vasQtd(d.qtd)}</td><td>${acao}</td><td class="r" style="white-space:nowrap"><button class="link" type="button" data-vas-edit="${d.id}">Editar</button>${apagar}</td></tr>`;
      })
      .join("");
    el.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Data</th><th>Quem deve</th><th>Com quem</th><th>O quê</th><th class="r">Qtd</th><th>Situação</th><th></th></tr></thead><tbody>${
      linhas || `<tr><td colspan="7">${S.vas.status === "devendo" ? "Nada devendo. 🎉" : "Nenhum registro."}</td></tr>`
    }</tbody></table></div>`;
  }
  function textoVasilhames() {
    const ab = S.vas.abertos || [];
    const hoje = new Date();
    const l = [`🍾 *Vasilhames devendo — ${String(hoje.getDate()).padStart(2, "0")}/${String(hoje.getMonth() + 1).padStart(2, "0")}*`];
    for (const lado of ["loja_deve", "devem_loja"]) {
      const xs = ab.filter((x) => x.lado === lado);
      l.push("", lado === "loja_deve" ? "📤 *A loja deve*" : "📥 *Devem à loja*");
      if (!xs.length) {
        l.push("Nada.");
        continue;
      }
      const grupos = {};
      for (const x of xs) (grupos[x.quem] = grupos[x.quem] || []).push(x);
      for (const [q, its] of Object.entries(grupos)) {
        l.push(`• ${q}:`);
        for (const x of its) l.push(`   - ${vasQtd(x.qtd)} × ${x.item} (desde ${vasDt(x.criado_em)})`);
      }
    }
    return l.join("\n");
  }
  function vasLimpar() {
    const f = $("#f-vas");
    if (!f) return;
    f.reset();
    $("#vs-id").value = "";
    $("#vs-erro").textContent = "";
    $("#vs-salvar").textContent = "Registrar";
    $("#vs-novo-sum").textContent = "+ Registrar";
  }
  function vasEditar(id) {
    const d = (S.vas.lista || []).find((x) => String(x.id) === String(id));
    if (!d) return;
    vasLimpar();
    $("#vs-id").value = d.id;
    $("#vs-lado").value = d.lado || "loja_deve";
    $("#vs-quem").value = d.quem || "";
    $("#vs-item").value = d.item || "";
    $("#vs-qtd").value = String(d.qtd ?? "").replace(".", ",");
    $("#vs-obs").value = d.obs || "";
    $("#vs-salvar").textContent = "Salvar alteração";
    $("#vs-novo-sum").textContent = "✎ Editando: " + d.item;
    $("#vs-novo-box").open = true;
    $("#vs-novo-box").scrollIntoView({ block: "nearest" });
  }
  async function vasSalvar() {
    const id = $("#vs-id").value;
    const dados = { lado: $("#vs-lado").value, quem: $("#vs-quem").value, item: $("#vs-item").value, qtd: $("#vs-qtd").value, obs: $("#vs-obs").value };
    const bt = $("#vs-salvar");
    bt.disabled = true;
    try {
      await api(id ? "PATCH" : "POST", "/api/vasilhames" + (id ? "/" + id : ""), dados);
      vasLimpar();
      vasMsg(id ? "Alteração salva." : `Registrado: ${esc(vasQtd(String(dados.qtd).replace(",", ".")))} × ${esc(dados.item)}.`, true);
      await carregarVasilhames();
    } catch (err) {
      if ($("#vs-erro")) $("#vs-erro").textContent = "Não salvou: " + err.message;
    } finally {
      if (bt) bt.disabled = false;
    }
  }
  function abrirDevolucoes() {
    fecharModal();
    S.dev = S.dev || { status: "abertas", fornecedor: "" };
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="dv-t" style="max-width:1080px">
      <h3 id="dv-t">Devoluções</h3>
      <p class="foot">Produtos que chegaram quebrados, errados ou vencidos e precisam voltar para o fornecedor. Registre aqui e mude a situação até ficar "Devolvido".</p>
      <div id="dv-cards" class="r-cards"></div>
      <details class="if-lista" id="dv-novo-box"><summary id="dv-novo-sum">+ Registrar devolução</summary>
        <form id="f-dev" autocomplete="off">
          <input type="hidden" id="dv-id" value="">
          <div class="mgrid">
            <div class="field"><label for="dv-produto">Produto</label><input id="dv-produto" list="dv-l-prod" maxlength="120" required placeholder="Ex.: Heineken long neck 330ml"></div>
            <div class="field"><label for="dv-fornecedor">Fornecedor</label><input id="dv-fornecedor" list="dv-l-forn" maxlength="80" required placeholder="Ex.: Ambev / Disfrota"></div>
            <div class="field"><label for="dv-motivo">Motivo</label><select id="dv-motivo" required><option value="">Escolha…</option>${Object.entries(DEV_MOTIVO).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
            <div class="field"><label for="dv-qtd">Quantidade (unidades)</label><input id="dv-qtd" inputmode="decimal" required placeholder="0"></div>
            <div class="field"><label for="dv-nota">Nota fiscal de origem (opcional)</label><input id="dv-nota" maxlength="60" placeholder="Nº da nota"></div>
            <div class="field"><label for="dv-status">Situação</label><select id="dv-status">${Object.entries(DEV_ST).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
          </div>
          <div class="field"><label for="dv-obs">Observação (opcional)</label><input id="dv-obs" maxlength="500" placeholder="Ex.: 2 garrafas trincadas na caixa; vendedor já avisado"></div>
          <p class="d-bad" id="dv-erro"></p>
          <div class="actions"><button class="btn" type="button" data-act="dev-limpar">Limpar</button><button class="btn primary" type="submit" id="dv-salvar">Registrar</button></div>
        </form>
      </details>
      <datalist id="dv-l-prod"></datalist><datalist id="dv-l-forn"></datalist>
      <div class="toolbar"><label class="foot" for="dv-f-st">Mostrar</label><select id="dv-f-st">
        <option value="abertas">Em aberto (pendente + em andamento)</option><option value="pendente">Só pendentes</option><option value="andamento">Só em andamento</option><option value="devolvido">Só devolvidos</option><option value="">Todos</option>
      </select><label class="foot" for="dv-f-forn">Fornecedor</label><select id="dv-f-forn"><option value="">Todos</option></select></div>
      <div id="dv-msg"></div>
      <div id="dv-res"><p class="foot">Carregando…</p></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </div>`;
    document.body.appendChild(div);
    $("#dv-f-st").value = S.dev.status;
    carregarDevolucoes();
  }
  function devMsg(html, ok) {
    const el = $("#dv-msg");
    if (!el) return;
    el.innerHTML = html ? `<p class="foot ${ok ? "d-ok" : "d-bad"}"><b>${html}</b></p>` : "";
    clearTimeout(S.devT);
    if (html && ok) S.devT = setTimeout(() => { if ($("#dv-msg")) $("#dv-msg").innerHTML = ""; }, 6000);
  }
  async function carregarDevolucoes() {
    const el = $("#dv-res");
    if (!el) return;
    const q = new URLSearchParams({ status: S.dev.status, fornecedor: S.dev.fornecedor });
    let r;
    try {
      r = await api("GET", "/api/devolucoes?" + q);
    } catch (err) {
      el.innerHTML = `<p class="d-bad">Não consegui carregar as devoluções: ${esc(err.message)}</p>`;
      return;
    }
    if (!$("#dv-res")) return;
    S.dev.lista = r.lista;
    const c = r.contagem || {};
    $("#dv-cards").innerHTML = `
      <div class="r-card"><p class="r-tit">Pendentes</p><div class="r-num ${c.pendente ? "d-bad" : ""}">${c.pendente || 0}</div><p class="foot">ainda não saíram da loja</p></div>
      <div class="r-card"><p class="r-tit">Em andamento</p><div class="r-num">${c.andamento || 0}</div><p class="foot">fornecedor avisado / aguardando</p></div>
      <div class="r-card"><p class="r-tit">Devolvidos</p><div class="r-num">${c.devolvido || 0}</div><p class="foot">já voltaram ao fornecedor</p></div>`;
    $("#dv-l-prod").innerHTML = r.produtos.map((p) => `<option value="${esc(p)}">`).join("");
    $("#dv-l-forn").innerHTML = r.fornecedores.map((p) => `<option value="${esc(p)}">`).join("");
    const sf = $("#dv-f-forn");
    sf.innerHTML = `<option value="">Todos</option>` + r.fornecedores.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
    sf.value = r.fornecedores.includes(S.dev.fornecedor) ? S.dev.fornecedor : "";
    const dt = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}` : "");
    const qtd = (v) => Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 3 });
    const linhas = r.lista
      .map((d) => {
        const sel = `<select data-dev-st="${d.id}" aria-label="Situação" class="pill ${DEV_PILL[d.status] || ""}">${Object.entries(DEV_ST).map(([k, v]) => `<option value="${k}"${k === d.status ? " selected" : ""}>${v}</option>`).join("")}</select>`;
        const quem = `Registrado por ${d.por || "?"} em ${dt(d.criado_em)} ${String(d.criado_em || "").slice(11, 16)}` + (d.atualizado_por && d.atualizado_em !== d.criado_em ? ` · última mudança: ${d.atualizado_por} em ${dt(d.atualizado_em)} ${String(d.atualizado_em).slice(11, 16)}` : "");
        return `<tr title="${esc(quem)}"><td>${dt(d.criado_em)}</td><td><b>${esc(d.produto)}</b>${d.obs ? `<br><small class="foot">${esc(d.obs)}</small>` : ""}</td><td>${esc(d.fornecedor || "")}</td><td>${esc(DEV_MOTIVO[d.motivo] || d.motivo || "")}</td><td class="r num">${qtd(d.qtd)}</td><td>${esc(d.nota || "")}</td><td>${sel}${d.devolvido_em ? `<br><small class="foot">em ${dt(d.devolvido_em)}</small>` : ""}</td><td class="r" style="white-space:nowrap"><button class="link" type="button" data-dev-edit="${d.id}">Editar</button> · <button class="link" type="button" data-dev-del="${d.id}">Apagar</button></td></tr>`;
      })
      .join("");
    el.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Data</th><th>Produto</th><th>Fornecedor</th><th>Motivo</th><th class="r">Qtd</th><th>Nota</th><th>Situação</th><th></th></tr></thead><tbody>${
      linhas || `<tr><td colspan="8">${S.dev.status === "abertas" && !S.dev.fornecedor ? "Nenhuma devolução em aberto. 🎉" : "Nenhuma devolução com esse filtro."}</td></tr>`
    }</tbody></table></div>${r.lista.length ? `<p class="foot">${r.lista.length} ${r.lista.length === 1 ? "registro" : "registros"} · passe o mouse na linha para ver quem registrou.</p>` : ""}`;
  }
  function devLimpar() {
    const f = $("#f-dev");
    if (!f) return;
    f.reset();
    $("#dv-id").value = "";
    $("#dv-erro").textContent = "";
    $("#dv-salvar").textContent = "Registrar";
    $("#dv-novo-sum").textContent = "+ Registrar devolução";
  }
  function devEditar(id) {
    const d = (S.dev.lista || []).find((x) => String(x.id) === String(id));
    if (!d) return;
    devLimpar();
    $("#dv-id").value = d.id;
    $("#dv-produto").value = d.produto || "";
    $("#dv-fornecedor").value = d.fornecedor || "";
    $("#dv-motivo").value = d.motivo || "";
    $("#dv-qtd").value = String(d.qtd ?? "").replace(".", ",");
    $("#dv-nota").value = d.nota || "";
    $("#dv-obs").value = d.obs || "";
    $("#dv-status").value = d.status || "pendente";
    $("#dv-salvar").textContent = "Salvar alteração";
    $("#dv-novo-sum").textContent = "✎ Editando: " + d.produto;
    $("#dv-novo-box").open = true;
    $("#dv-novo-box").scrollIntoView({ block: "nearest" });
    $("#dv-produto").focus();
  }
  async function devSalvar() {
    const id = $("#dv-id").value;
    const dados = {
      produto: $("#dv-produto").value,
      fornecedor: $("#dv-fornecedor").value,
      motivo: $("#dv-motivo").value,
      qtd: $("#dv-qtd").value,
      nota: $("#dv-nota").value,
      obs: $("#dv-obs").value,
      status: $("#dv-status").value,
    };
    const bt = $("#dv-salvar");
    bt.disabled = true;
    try {
      await api(id ? "PATCH" : "POST", "/api/devolucoes" + (id ? "/" + id : ""), dados);
      devLimpar();
      if (!id) $("#dv-novo-box").open = true; // deixa aberto para registrar o próximo
      else $("#dv-novo-box").open = false;
      devMsg(id ? "Alteração salva." : `Devolução registrada: ${esc(dados.produto)}.`, true);
      await carregarDevolucoes();
    } catch (err) {
      if ($("#dv-erro")) $("#dv-erro").textContent = "Não salvou: " + err.message;
    } finally {
      if (bt) bt.disabled = false;
    }
  }
  /* ---------- resultados do Zé e do iFood (lucro estimado por período) ---------- */
  // Custos que o administrador informa (config "resultado"): custo dos produtos em % do preço de venda,
  // comissão do Zé, custo do motoboy por entrega. Sem o custo dos produtos o site mostra só o que sobra
  // depois das taxas e o "custo máximo" para não ter prejuízo.
  const RES_CAMPOS = [
    ["imposto", "Impostos sobre as vendas (%)", "%"],
    ["cmvZe", "Custo dos produtos no Zé (% do preço)", "%"],
    ["freteZe", "Frete médio por pedido do Zé (R$)", "R$"],
    ["cmvIfood", "Custo dos produtos no iFood (% do preço)", "%"],
    ["taxaZe", "Taxas do Zé (% das vendas)", "%"],
    ["motoboy", "Motoboy por entrega do Zé (R$)", "R$"],
    ["entregaIfood", "Entrega própria por pedido do iFood (R$)", "R$"],
    ["repasseIfood", "Recebido do iFood (% do valor dos produtos)", "%"],
  ];
  // padrões (09/12/2026): Zé 91% = Curva ABC do Linx de nov (margem média ponderada ≈ 9%; bate com CMV 216.014,60 ÷ produtos); iFood 75% = itens vendidos em nov × custo do Linx;
  // motoboy R$ 5,40 (diárias informadas); recebido do iFood = 110% dos produtos (extrato de nov)
  // imposto 9,25% = impostos diretos ÷ vendas do Linx em nov/2026 (Resultado Operacional: 23.787,92 ÷ 257.278,20)
  // frete do Zé R$ 4,96 = frete do Linx em nov (18.392,56) ÷ 3705 pedidos do Zé; o pedido do Zé no site não traz o frete separado
  const RES_PADRAO = { cmvZe: 91, freteZe: 4.96, cmvIfood: 75, taxaZe: 0, motoboy: 5.4, entregaIfood: 5.4, repasseIfood: 110, imposto: 9.25 };
  const resCfg = () => {
    const c = Object.assign({}, RES_PADRAO);
    for (const [k, v] of Object.entries(S.cfg.resultado || {})) if (v != null) c[k] = v;
    // 73/74% eram os padrões antigos (estimativa errada); a Curva ABC de nov mostrou ≈ 91%
    if (c.cmvZe === 73 || c.cmvZe === 74) c.cmvZe = RES_PADRAO.cmvZe;
    return c;
  };
  const isoD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function periodoRes(qual) {
    const h = new Date();
    if (qual === "mes") return [isoD(new Date(h.getFullYear(), h.getMonth(), 1)), hojeISO()];
    if (qual === "mespassado") return [isoD(new Date(h.getFullYear(), h.getMonth() - 1, 1)), isoD(new Date(h.getFullYear(), h.getMonth(), 0))];
    if (qual === "7") return [isoD(new Date(h.getFullYear(), h.getMonth(), h.getDate() - 7)), isoD(new Date(h.getFullYear(), h.getMonth(), h.getDate() - 1))];
    return null;
  }
  function somaResultado(de, ate) {
    const z = { n: 0, total: 0, prod: 0, desc: 0, frete: 0, online: 0, entrega: 0, comMoto: 0, fora: 0, dias: 0 };
    const f = { n: 0, pago: 0, itens: 0, entrega: 0, taxas: 0, liq: 0, nDet: 0, liqSem: 0, pgSem: 0, pagoDet: 0, itensDet: 0, entregaDet: 0, semDet: 0, vSemDet: 0, cancel: 0, dias: 0 };
    let motoCaixa = 0, bonusCaixa = 0;
    const porDia = [];
    const ids = Object.keys(S.turnos)
      .filter((id) => id.slice(2) >= de && id.slice(2) <= ate)
      .sort();
    for (const id of ids) {
      const t = S.turnos[id];
      const d = { id, zn: 0, zt: 0, fn: 0, fp: 0, ftx: 0, fliq: 0 };
      const todos = t.pedidos || [];
      for (const p of todos) {
        if (!entregue(p)) {
          z.fora++;
          continue;
        }
        const tot = p.t || 0;
        const fr = p.f || 0;
        const ds = p.d || 0;
        const sub = p.s != null ? p.s : r2(tot - fr + ds);
        z.n++;
        z.total += tot;
        z.prod += sub;
        z.desc += ds;
        z.frete += fr;
        if (ONLINE.includes(p.p)) z.online += tot;
        else z.entrega += tot;
        if (p.e) z.comMoto++;
        d.zn++;
        d.zt += tot;
      }
      if (d.zn) z.dias++;
      for (const p of t.ifoodPedidos || []) {
        if (p.cancel) {
          f.cancel++;
          continue;
        }
        f.n++;
        d.fn++;
        // com planilha: pago pelo cliente, itens, entrega, taxas e líquido; pela lista do portal só vem o valor
        if (p.tx != null && p.pg != null) {
          f.nDet++;
          f.pago += p.pg;
          f.pagoDet += p.pg;
          f.itens += p.it != null ? p.it : r2(p.pg - (p.en || 0));
          f.itensDet += p.it != null ? p.it : r2(p.pg - (p.en || 0));
          f.entrega += p.en || 0;
          f.entregaDet += p.en || 0;
          f.taxas += p.tx;
          f.liq += p.liq != null ? p.liq : r2(p.pg - p.tx);
          d.fp += p.pg;
          d.ftx += p.tx;
          d.fliq += p.liq != null ? p.liq : r2(p.pg - p.tx);
        } else {
          f.semDet++;
          f.vSemDet += p.v || 0;
          // lista do portal: traz o bruto (pg) e o líquido (v); taxas ≈ bruto − líquido
          f.liqSem += p.liq != null ? p.liq : p.v || 0;
          f.pgSem += p.pg != null ? p.pg : p.v || 0;
          f.pago += p.pg != null ? p.pg : p.v || 0;
          d.fp += p.pg != null ? p.pg : p.v || 0;
        }
      }
      if (d.fn) f.dias++;
      try {
        for (const x of calc(t).saidas) {
          if (x.cat === "motoboys") motoCaixa += x.valor || 0;
          else if (x.cat === "metas") bonusCaixa += x.valor || 0;
        }
      } catch (_) {}
      porDia.push(d);
    }
    for (const o of [z, f]) for (const k of Object.keys(o)) o[k] = r2(o[k]);
    // dias do período sem nenhum turno (nada importado)
    const faltam = [];
    for (let d = new Date(de + "T12:00:00"); isoD(d) <= ate && faltam.length < 400; d.setDate(d.getDate() + 1)) {
      const iso = isoD(d);
      if (iso > hojeISO()) break;
      if (!S.turnos["t-" + iso] && !ids.some((id) => id.slice(2) === iso)) faltam.push(iso);
    }
    return { z, f, porDia, motoCaixa: r2(motoCaixa), bonusCaixa: r2(bonusCaixa), faltam, nDias: ids.length };
  }
  function contaResultado(r, cfg, V) {
    const pc = (v) => (v == null ? null : v / 100);
    // motoboy: se o caixa registrou pagamentos de motoboy no período, usa o custo real por entrega (Zé com entregador + iFood)
    const nEnt = r.z.comMoto + r.f.n;
    const motoReal = r.motoCaixa > 0 && nEnt ? r.motoCaixa / nEnt : null;
    const custoZe = motoReal != null ? motoReal : cfg.motoboy || 0;
    const custoIf = motoReal != null ? motoReal : cfg.entregaIfood || 0;
    // Zé: o que o cliente pagou − taxas do Zé − custo dos produtos − motoboys
    const ze = { receita: r.z.total, motoUnit: custoZe, motoReal: motoReal != null };
    ze.taxas = r2(r.z.total * (pc(cfg.taxaZe) || 0));
    ze.moto = r2(r.z.comMoto * custoZe);
    // o total do Zé inclui o frete; se os pedidos não trazem o frete separado, usa o frete médio por pedido (Linx)
    ze.frete = r.z.frete > 0 ? r.z.frete : r2(r.z.n * (cfg.freteZe || 0));
    ze.prod = r.z.frete > 0 ? r.z.prod : Math.max(0, r2(r.z.prod - ze.frete));
    ze.freteEst = !(r.z.frete > 0) && ze.frete > 0;
    ze.cmv = r2(ze.prod * (pc(cfg.cmvZe) || 0));
    ze.imposto = r2(r.z.total * (pc(cfg.imposto) || 0));
    ze.lucro = r2(r.z.total - ze.taxas - ze.moto - ze.cmv - ze.imposto);
    ze.margem = r.z.total ? ze.lucro / r.z.total : null;
    // iFood: com o relatório "Itens por pedido" do período, o valor dos produtos é o real; o recebido vem do líquido da
    // planilha do iFood ou, sem ela, de "recebido = X% do valor dos produtos" (extrato de nov/2026: 110%, já com a entrega
    // que fica com a loja e as promoções pagas pelo iFood, e já sem a comissão 7,5% + transação 2,5%)
    const fd = { motoUnit: custoIf, motoReal: motoReal != null };
    const rep = pc(cfg.repasseIfood) || 1.1;
    if (V && V.venda) {
      fd.itens = V.venda;
      fd.fonte = "itens";
      fd.liq = r2(V.venda * rep);
    } else {
      const itensSem = r.f.semDet ? r.f.pgSem / 1.15 : 0; // bruto da lista do portal ≈ produtos + entrega
      fd.itens = r2(r.f.itensDet + itensSem);
      fd.fonte = r.f.semDet ? "estimado" : "planilha";
      fd.liq = r2(r.f.liq + itensSem * rep);
    }
    fd.cmvPct = V && V.pct != null && V.cobertura >= 0.5 ? V.pct : pc(cfg.cmvIfood) || 0;
    fd.cmvReal = !!(V && V.pct != null && V.cobertura >= 0.5);
    fd.cmv = r2(fd.itens * fd.cmvPct);
    fd.entregas = r2(r.f.n * custoIf);
    fd.imposto = r2(fd.itens * (pc(cfg.imposto) || 0));
    fd.lucro = r2(fd.liq - fd.cmv - fd.entregas - fd.imposto);
    fd.margem = fd.itens ? fd.lucro / fd.itens : null;
    fd.porPedido = r.f.n ? fd.lucro / r.f.n : null;
    // taxa média (para a margem por produto): só dá para medir com a planilha do iFood; sem ela, 13,6% (extrato de nov/2026)
    fd.pctTaxas = r.f.pagoDet ? r.f.taxas / r.f.pagoDet : 0.136;
    return { ze, fd };
  }
  const pctTxt = (v) => (v == null || !isFinite(v) ? "—" : (Math.round(v * 1000) / 10).toLocaleString("pt-BR") + "%");
  function abrirResultados(de0, ate0) {
    fecharModal();
    const [pd, pa] = periodoRes(semMes() ? "7" : "mespassado");
    const de = de0 || pd,
      ate = ate0 || pa;
    const cfg = resCfg();
    const campos = RES_CAMPOS.map(
      ([k, rot, un]) =>
        `<div class="field"><label for="rs-${k}">${esc(rot)}</label><input id="rs-${k}" data-res-cfg="${k}" class="money" inputmode="decimal" placeholder="${un === "%" ? "ex.: 70" : "ex.: 5,00"}" value="${cfg[k] == null ? "" : fmtIn(cfg[k])}"></div>`,
    ).join("");
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-res" role="dialog" aria-modal="true" aria-labelledby="rs-t" autocomplete="off" style="max-width:1000px">
      <h3 id="rs-t">Resultados do Zé e do iFood</h3>
      <p class="foot">Quanto vendeu, quanto as plataformas levaram e quanto sobra, no período escolhido. Usa os pedidos que já estão nos turnos do site.</p>
      <div class="toolbar"><label class="foot" for="rs-de">De</label><input type="date" id="rs-de" value="${de}"><label class="foot" for="rs-ate">até</label><input type="date" id="rs-ate" value="${ate}">
        <button class="btn small" type="button" data-res-per="7">Últimos 7 dias</button>${semMes() ? "" : '<button class="btn small" type="button" data-res-per="mes">Este mês</button><button class="btn small" type="button" data-res-per="mespassado">Mês passado</button>'}<button class="btn small primary" type="button" data-act="res-copiar">📋 Copiar mensagem</button><button class="btn small" type="button" data-act="res-msg">Ver mensagem</button></div>
      <div id="rs-imp-st"></div>
      <div id="rs-res"></div>
      <p class="r-tit">Margem dos produtos no iFood</p>
      <div id="rs-mg"></div>
      <input type="file" id="rs-arq" accept=".xlsx,.xls,.csv" hidden>
      <details class="if-lista" id="rs-custos"${cfg.cmvIfood == null || cfg.cmvZe == null ? " open" : ""}><summary>Custos usados na conta (só o administrador muda)</summary>
        <p class="foot">Custo dos produtos = quanto a loja paga pelo produto, em % do preço de venda daquela plataforma. Ex.: cerveja que custa R$ 7,00 e é vendida a R$ 10,00 = 70%. Tire do relatório de custo/lucratividade do Linx. Deixe vazio o que não souber: o site mostra o resultado antes desse custo.</p>
        <div class="mgrid" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">${campos}</div>
        <div class="actions"><button class="btn primary" type="submit">Salvar custos</button></div>
        <p class="foot"><b>Calcular o custo do Zé pela Curva ABC do Linx:</b> no Linx abra a Curva ABC por Valor do período, selecione a tabela "Detalhes" inteira (do cabeçalho Código até a última linha), copie (Ctrl+C) e cole aqui embaixo.</p>
        <textarea id="rs-abc" rows="4" style="width:100%" placeholder="Cole aqui a Curva ABC do Linx"></textarea>
        <div class="actions" style="justify-content:flex-start"><button class="btn small" type="button" data-act="res-abc">Calcular custo pela Curva ABC</button></div>
        <div id="rs-abc-res"></div>
      </details>
      <div class="actions"><button class="btn" type="button" data-act="res-csv">Baixar planilha (por dia)</button><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>
    </form>`;
    document.body.appendChild(div);
    atualizaResultados();
    carregaMargem(false);
  }
  // Curva ABC do Linx colada (Código, Estab., Descrição, Quantidade, Preço Médio, Valor, % Margem Unitária, ...)
  function calcCurvaAbc(txt) {
    const num = (x) => {
      const v = parseFloat(String(x || "").trim().replace(/\./g, "").replace(",", "."));
      return isFinite(v) ? v : null;
    };
    const itens = [];
    for (const ln of String(txt || "").split(/\r?\n/)) {
      const c = ln.split("\t");
      if (c.length < 7 || !/^\d{6,}$/.test(c[0].trim())) continue;
      const valor = num(c[5]), mg = num(c[6]);
      if (valor == null || mg == null || valor <= 0) continue;
      itens.push({ nome: c[2].trim(), qtd: num(c[3]), valor, mg });
    }
    if (!itens.length) return null;
    const soma = (l) => l.reduce((a, i) => a + i.valor, 0);
    const marg = (l) => l.reduce((a, i) => a + (i.valor * i.mg) / 100, 0);
    const tot = soma(itens), m = marg(itens);
    const erros = itens.filter((i) => i.mg < -30); // custo muito acima do preço = cadastro errado no Linx
    const bons = itens.filter((i) => i.mg >= -30);
    const negativos = itens.filter((i) => i.mg < 0).sort((a, b) => b.valor - a.valor);
    return { n: itens.length, tot, margem: m / tot, custo: 1 - m / tot, custoSemErro: 1 - marg(bons) / soma(bons), erros, negativos, top: itens.slice().sort((a, b) => b.valor - a.valor).slice(0, 8) };
  }
  function cfgDaTela() {
    const c = resCfg();
    for (const [k] of RES_CAMPOS) {
      const el = $("#rs-" + k);
      if (el) c[k] = parseMoney(el.value) != null ? parseMoney(el.value) : RES_PADRAO[k];
    }
    return c;
  }
  function atualizaResultados() {
    const el = $("#rs-res");
    if (!el) return;
    limita7($("#rs-de"), $("#rs-ate"));
    const de = $("#rs-de").value,
      ate = $("#rs-ate").value;
    if (!de || !ate || ate < de) {
      el.innerHTML = '<p class="d-bad">Escolha um período válido.</p>';
      return;
    }
    const cfg = cfgDaTela();
    carregaItens(de, ate);
    // com o relatório "Itens por pedido" do período e os custos do Linx, usa o custo REAL dos produtos vendidos no iFood
    const V = vendidosComCusto(de, ate);
    const r = somaResultado(de, ate);
    const c = contaResultado(r, cfg, V);
    const z = r.z,
      f = r.f;
    const linha = (rot, v, cls) => `<div class="r-mini"><span>${rot}</span><b class="${cls || ""}">${v}</b></div>`;
    const neg = (v) => (v == null ? "—" : "−" + brl(v).replace("R$ ", "R$ "));
    const cor = (v) => (v == null ? "" : v < 0 ? "d-bad" : "d-ok");
    const avisos = [];
    if (r.faltam.length) avisos.push(`${r.faltam.length} dia(s) do período sem nenhum turno no site (${r.faltam.slice(0, 8).map((x) => x.slice(8, 10) + "/" + x.slice(5, 7)).join(", ")}${r.faltam.length > 8 ? "…" : ""}): os pedidos desses dias não entram.`);
    if (S.itensPer && S.itensPer.k === de + "|" + ate && S.itensPer.erro) avisos.push(`Não consegui ler do site os itens do iFood já importados (${esc(S.itensPer.erro)}). Feche e abra esta tela de novo.`);
    if (c.fd.fonte === "estimado" && S.itensCarregando === de + "|" + ate) avisos.push("Carregando os itens do iFood deste período…");
    else if (c.fd.fonte === "estimado") avisos.push(`O resultado do iFood está <b>estimado</b>. Para ficar exato, importe o relatório do iFood deste período: no portal do iFood, <b>Relatórios → Itens por pedido</b>, escolha as datas, baixe o Excel e clique em "Importar planilha" lá embaixo, nesta tela.`);
    const ajTxt = (v) => Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
    // Zé
    const zeCard = `<div class="r-card"><p class="r-tit">Zé Delivery</p>
      <div class="r-num"><span class="${cor(c.ze.lucro)}">${brl(c.ze.lucro)}</span></div>
      <p class="foot">sobra para as despesas fixas · ${pctTxt(c.ze.margem)} das vendas</p>
      ${linha(`Pedidos entregues`, `${z.n}${z.fora ? ` <small class="foot">(+${z.fora} cancel./expir.)</small>` : ""}`)}
      ${linha("Vendas (pago pelos clientes)", brl(z.total))}
      ${z.desc ? linha("· descontos", neg(z.desc)) : ""}
      ${c.ze.frete ? linha(`· frete${c.ze.freteEst ? ` (média ${brl(cfg.freteZe)}/pedido)` : ""}`, brl(c.ze.frete)) : ""}
      ${linha("· produtos", brl(c.ze.prod))}
      ${linha("Ticket médio", z.n ? brl(z.total / z.n) : "—")}
      ${cfg.taxaZe ? linha(`Taxas do Zé (${ajTxt(cfg.taxaZe)}%)`, neg(c.ze.taxas)) : ""}
      ${linha(`Custo dos produtos (${ajTxt(cfg.cmvZe)}% de ${brl(c.ze.prod)})`, neg(c.ze.cmv))}
      ${linha(`Motoboys (${z.comMoto} entregas × ${brl(c.ze.motoUnit)})`, neg(c.ze.moto))}
      ${cfg.imposto ? linha(`Impostos (${ajTxt(cfg.imposto)}%)`, neg(c.ze.imposto)) : ""}
      <p class="foot">Custo dos produtos do Zé: ${ajTxt(cfg.cmvZe)}% do preço (Curva ABC do Linx: margem média dos produtos vendidos). ${c.ze.motoReal ? "Motoboy: o que o caixa pagou no período ÷ entregas do Zé e do iFood." : ""}</p>
    </div>`;
    const fdCard = `<div class="r-card"><p class="r-tit">iFood</p>
      <div class="r-num"><span class="${cor(c.fd.lucro)}">${brl(c.fd.lucro)}</span></div>
      <p class="foot">sobra para as despesas fixas${c.fd.fonte === "estimado" ? " (estimada)" : ""} · ${pctTxt(c.fd.margem)} dos produtos · ${c.fd.porPedido != null ? brl(c.fd.porPedido) + "/pedido" : ""}</p>
      ${linha("Pedidos", `${f.n}${f.cancel ? ` <small class="foot">(+${f.cancel} cancel.)</small>` : ""}`)}
      ${linha(`Produtos vendidos${c.fd.fonte === "itens" ? "" : c.fd.fonte === "estimado" ? " (estimado)" : ""}`, brl(c.fd.itens))}
      ${linha("Ticket médio (pago pelo cliente)", f.n ? brl(f.pago / f.n) : "—")}
      ${linha(`Recebido do iFood${c.fd.fonte === "planilha" ? "" : ` (${ajTxt(cfg.repasseIfood)}% dos produtos)`}`, brl(c.fd.liq))}
      <p class="foot">Já com a entrega (fica com a loja) e as promoções pagas pelo iFood, e já sem a comissão do iFood (7,5% + 2,5% de transação).</p>
      ${linha(`Custo dos produtos (${pctTxt(c.fd.cmvPct)}${c.fd.cmvReal ? ", real" : ""})`, neg(c.fd.cmv))}
      ${linha(`Motoboys (${f.n} entregas × ${brl(c.fd.motoUnit)})`, neg(c.fd.entregas))}
      ${cfg.imposto ? linha(`Impostos (${ajTxt(cfg.imposto)}%)`, neg(c.fd.imposto)) : ""}
    </div>`;
    const totLucro = r2(c.ze.lucro + c.fd.lucro);
    const totCard = `<div class="r-card"><p class="r-tit">Zé + iFood</p>
      <div class="r-num"><span class="${cor(totLucro)}">${brl(totLucro)}</span></div>
      <p class="foot">sobra dos dois apps para as despesas fixas</p>
      ${linha("Vendas dos dois apps", brl(r2(z.total + f.pago)))}
      ${linha("Pedidos", z.n + f.n)}
      ${linha("Dias com Zé / com iFood", `${z.dias} / ${f.dias}`)}
      ${linha("Pago a motoboys pelo caixa", brl(r.motoCaixa))}
      ${r.bonusCaixa ? linha("Metas / bonificação pagas pelo caixa (não descontadas)", brl(r.bonusCaixa)) : ""}
      ${cfg.imposto ? linha("Sobra se não houver imposto sobre a venda", brl(r2(totLucro + c.ze.imposto + c.fd.imposto))) : ""}
      <p class="foot"><b>Números estimados.</b> Falta confirmar com o contador o imposto (${ajTxt(cfg.imposto)}% hoje) e o custo real dos produtos. A sobra verdadeira pode ser diferente.</p>
    </div>`;
    const dias = r.porDia
      .filter((d) => d.zn || d.fn)
      .map((d) => {
        const L = dLabel(d.id);
        return `<tr><td>${L.wd} ${L.curto}</td><td class="r num">${d.zn}</td><td class="r num">${brl(d.zt)}</td><td class="r num">${d.fn}</td><td class="r num">${brl(d.fp)}</td><td class="r num">${d.ftx ? "−" + brl(d.ftx).replace("R$ ", "R$ ") : "—"}</td><td class="r num">${d.fliq ? brl(d.fliq) : "—"}</td></tr>`;
      })
      .join("");
    el.innerHTML = `${avisos.map((a) => `<p class="foot d-sob">⚠ ${a}</p>`).join("")}
      <div class="r-cards">${zeCard}${fdCard}${totCard}</div>
      <p class="foot"><b>Sobra</b> = vendas menos custo dos produtos, comissões, impostos e motoboys. É o dinheiro que fica para pagar aluguel, salários e contas. Ainda <b>não</b> é o lucro final.</p>
      <p class="r-tit">Por dia</p>
      <div class="tablewrap"><table><thead><tr><th>Dia</th><th class="r">Zé pedidos</th><th class="r">Zé vendas</th><th class="r">iFood pedidos</th><th class="r">iFood vendas</th><th class="r">iFood taxas</th><th class="r">iFood líquido</th></tr></thead><tbody>${dias || '<tr><td colspan="7">Nenhum pedido no período.</td></tr>'}</tbody></table></div>`;
    S.resUlt = { de, ate, r, c, cfg };
    if (S.margem || S.itensPer) desenhaMargem();
  }
  function csvResultados() {
    const u = S.resUlt;
    if (!u) return;
    const n = (v) => (v == null ? "" : String(r2(v)).replace(".", ","));
    const L = [["Dia", "Zé pedidos", "Zé vendas", "iFood pedidos", "iFood vendas", "iFood taxas", "iFood líquido"].join(";")];
    for (const d of u.r.porDia) if (d.zn || d.fn) L.push([d.id.slice(2), d.zn, n(d.zt), d.fn, n(d.fp), n(d.ftx), n(d.fliq)].join(";"));
    baixar(`resultados-ze-ifood-${u.de}-a-${u.ate}.csv`, "﻿" + L.join("\r\n"), "text/csv;charset=utf-8");
  }
  function salvarCustosRes() {
    const c = cfgDaTela();
    for (const [k, , un] of RES_CAMPOS) if (c[k] != null && (c[k] < 0 || (un === "%" && c[k] > (k === "repasseIfood" ? 300 : 100)))) return msg("Confira os custos: porcentagem entre 0 e 100 e valores não negativos.");
    S.cfg = Object.assign({}, S.cfg, { resultado: c });
    write("config", () => api("PUT", "/api/config", { resultado: c }));
    msg("Custos salvos. O resultado já usa os novos valores.", "ok");
    atualizaResultados();
  }
  /* ---------- margem por produto no iFood (catálogo do iFood × custo do Linx) ---------- */
  const semZero = (e) => String(e || "").replace(/\D/g, "").replace(/^0+/, "");
  function numBR(v) {
    if (typeof v === "number") return v;
    const s = String(v ?? "").trim();
    if (!s) return 0;
    return parseFloat(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;
  }
  // "Relatórios → Estoque → Posição" do Linx, em Excel. Custo = custo médio (coluna depois de "Preço Compra"); sem ele, o preço de compra.
  function parseCustosLinx(rows) {
    const norm = (x) => String(x ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 30); i++) {
      const h = (rows[i] || []).map(norm);
      if (h.includes("codigo") && h.some((c) => c.startsWith("descri")) && h.some((c) => c.startsWith("preco compra"))) {
        hi = i;
        break;
      }
    }
    if (hi < 0) return null;
    const h = rows[hi].map(norm);
    const cCod = h.indexOf("codigo"),
      cDesc = h.findIndex((c) => c.startsWith("descri")),
      cPv = h.findIndex((c) => c.startsWith("preco venda")),
      cPc = h.findIndex((c) => c.startsWith("preco compra"));
    const cCm = h.findIndex((c) => c.includes("custo medio")) >= 0 ? h.findIndex((c) => c.includes("custo medio")) : cPc + 1;
    const out = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r || r[cCod] == null || r[cCod] === "") continue;
      const cod = String(r[cCod]).trim();
      if (!/\d/.test(cod)) continue;
      const pc = numBR(r[cPc]),
        cm = numBR(r[cCm]);
      out.push([cod, String(r[cDesc] ?? "").trim(), r2(cm > 0 ? cm : pc), r2(numBR(r[cPv]))]);
    }
    return out;
  }
  async function importarCustos(file) {
    try {
      await comXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      let itens = null;
      for (const nome of wb.SheetNames) {
        itens = parseCustosLinx(XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, raw: true, defval: null }));
        if (itens && itens.length) break;
      }
      if (!itens || !itens.length) return stImp('Não reconheci essa planilha. Para o resultado do iFood, use a do portal do iFood: <b>Relatórios → Itens por pedido</b> (Excel). Para os custos, use a do Linx: Relatórios → Estoque → Posição.');
      const r = await api("POST", "/api/custos", { arquivo: file.name, itens });
      S.margem = null;
      stImp(`✓ Custos do Linx importados: ${r.produtos} produtos.`, true);
      carregaMargem(true);
    } catch (e) {
      stImp("Não consegui importar os custos: " + esc(e.message || e));
    }
  }
  async function carregaMargem(forcar) {
    const el = $("#rs-mg");
    if (!el) return;
    if (!S.margem || forcar) {
      el.innerHTML = '<p class="foot">Carregando os produtos do iFood e os custos…</p>';
      try {
        S.margem = await api("GET", "/api/margem");
      } catch (e) {
        el.innerHTML = `<p class="foot d-bad">Não consegui carregar: ${esc(e.message || e)}</p>`;
        return;
      }
    }
    atualizaResultados();
  }
  // quando o código de barras do iFood é diferente do Linx: liga pelo nome (mesmo volume + mesmas palavras principais)
  const PAL_FORA = new Set("cerveja cervejas lata latao garrafa long neck refrigerante refri bebida mista alcoolica gaseificada puro malte descartavel pet sabor tradicional cachaca vodka whisky vinho agua mineral gin rum pacote unidade unidades vasilhame incluso apenas liquido the and de da do das dos em lt gf pbr".split(" "));
  function chaveNome(nome) {
    const t = String(nome || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/(\d),(\d)/g, "$1.$2");
    let vol = null;
    const m = t.match(/(\d+(?:\.\d+)?)\s*(ml|l|lt|litros?|g|kg)\b/);
    if (m) {
      const n = parseFloat(m[1]);
      vol = /^(l|lt|litro|litros)$/.test(m[2]) ? Math.round(n * 1000) + "ml" : m[2] === "kg" ? Math.round(n * 1000) + "g" : Math.round(n) + m[2];
    }
    const pal = new Set(
      t.replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|litros?|g|kg)\b/g, " ").split(/[^a-z0-9]+/).filter((w) => (w.length >= 3 || /^\d{2}$/.test(w)) && !PAL_FORA.has(w)),
    );
    // diferenças que mudam o produto: zero açúcar/álcool, com/sem gás
    const tipo = (/\b(zero|cero|0\.0)\b/.test(t) ? "z" : "") + (/sem gas/.test(t) ? "s" : /com gas|gas com/.test(t) ? "c" : "");
    return { vol, pal, tipo };
  }
  function ligaPorNome(nomeIfood, lista) {
    const a = chaveNome(nomeIfood);
    if (!a.vol || !a.pal.size) return null;
    let melhor = null,
      seg = 0;
    for (const x of lista) {
      const b = x._k || (x._k = chaveNome(x[1]));
      if (b.vol !== a.vol || !b.pal.size || b.tipo !== a.tipo) continue;
      let com = 0;
      for (const w of b.pal) if (a.pal.has(w)) com++;
      // todas as palavras do Linx precisam estar no nome do iFood (ex.: "skol" ≠ "skol beats")
      if (com < b.pal.size) continue;
      const nota = com / (a.pal.size + b.pal.size - com);
      if (!melhor || nota > melhor.nota) {
        seg = melhor ? melhor.nota : 0;
        melhor = { x, nota };
      } else if (nota > seg) seg = nota;
    }
    return melhor && melhor.nota >= 0.34 && melhor.nota > seg ? melhor.x : null;
  }
  function linhasMargem(taxa) {
    const M = S.margem || {};
    const custos = new Map();
    const comCusto = ((M.custos && M.custos.itens) || []).filter((x) => x[2] > 0);
    for (const x of comCusto) custos.set(semZero(x[0]), x);
    // catálogo: o mais novo manda no preço e no ligado/desligado
    const todos = (M.ifoodTodos && M.ifoodTodos.itens) || [];
    const at = M.ifoodAtivos && M.ifoodAtivos.itens ? M.ifoodAtivos : null;
    const atNovo = at && (!M.ifoodTodos || String(at.quando) >= String(M.ifoodTodos.quando));
    const mapa = new Map(todos.map((x) => [x[0], { id: x[0], nome: x[1], ean: x[2], ativo: atNovo ? false : x[3] === true, preco: numBR(x[4]) }]));
    if (at) for (const x of at.itens) mapa.set(x[0], Object.assign(mapa.get(x[0]) || {}, { id: x[0], nome: x[1], ean: x[2] || (mapa.get(x[0]) || {}).ean, ativo: atNovo ? true : x[3] === true, preco: numBR(x[4]) || (mapa.get(x[0]) || {}).preco }));
    const ativos = [...mapa.values()].filter((p) => p.ativo && p.preco > 0);
    const linhas = [];
    let semCusto = 0;
    for (const p of ativos) {
      let c = custos.get(semZero(p.ean));
      const porNome = !c;
      if (!c) c = ligaPorNome(p.nome, comCusto);
      if (!c) {
        semCusto++;
        continue;
      }
      const custo = c[2],
        tx = r2(p.preco * taxa),
        sobra = r2(p.preco - tx - custo);
      linhas.push({ porNome, nome: p.nome, linx: c[1], preco: p.preco, loja: c[3], custo, tx, sobra, mg: sobra / p.preco, cp: custo / p.preco, suspeito: custo > p.preco * 1.15 });
    }
    linhas.sort((a, b) => a.mg - b.mg);
    return { linhas, semCusto, nAtivos: ativos.length };
  }
  function desenhaMargemCat() {
    const el = $("#rs-mg");
    if (!el) return;
    const M = S.margem || {};
    const u = S.resUlt;
    const taxaReal = u && u.r && u.r.f.pagoDet ? u.c.fd.pctTaxas : null;
    const taxa = taxaReal != null ? taxaReal : 0.136;
    const imp = `<button class="btn small" type="button" data-act="res-custos">Importar custos do Linx</button>`;
    if (!M.custos) {
      el.innerHTML = `<p class="foot">Para ver a margem de cada produto, importe a planilha do Linx com o custo: <b>Relatórios → Estoque → Posição</b>, exportada em Excel.</p>${imp}`;
      return;
    }
    if (!M.ifoodTodos && !M.ifoodAtivos) {
      el.innerHTML = `<p class="foot">Custos do Linx importados (${M.custos.itens.length} produtos), mas a extensão do iFood ainda não mandou o catálogo para o site.</p>${imp}`;
      return;
    }
    const { linhas, semCusto, nAtivos } = linhasMargem(taxa);
    const bons = linhas.filter((l) => !l.suspeito);
    const med = (a) => {
      if (!a.length) return null;
      const s = a.slice().sort((x, y) => x - y);
      return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    };
    const cpMed = med(bons.map((l) => l.cp));
    const mgMed = med(bons.map((l) => l.mg));
    const prej = bons.filter((l) => l.sobra < 0).length;
    const maisBarato = bons.filter((l) => l.loja > 0 && l.preco < l.loja - 0.005).length;
    S.margemLinhas = linhas;
    S.margemCp = cpMed;
    const tr = linhas
      .map(
        (l) =>
          `<tr><td>${esc(l.nome)}${l.porNome ? ` <small class="foot" title="${esc(l.linx)}">ligado pelo nome: ${esc(l.linx)}</small>` : ""}${l.suspeito ? ' <small class="d-sob">conferir custo no Linx (pode ser de caixa/fardo)</small>' : ""}</td><td class="r num">${brl(l.preco)}</td><td class="r num ${l.loja > 0 && l.preco < l.loja ? "d-sob" : ""}">${l.loja ? brl(l.loja) : "—"}</td><td class="r num">${brl(l.custo)}</td><td class="r num">−${brl(l.tx).replace("R$ ", "R$ ")}</td><td class="r num ${l.sobra < 0 ? "d-bad" : "d-ok"}">${brl(l.sobra)}</td><td class="r num ${l.sobra < 0 ? "d-bad" : ""}">${pctTxt(l.mg)}</td></tr>`,
      )
      .join("");
    el.innerHTML = `<p class="foot">Preço de venda no iFood − taxa do iFood (${pctTxt(taxa)}${taxaReal != null ? ", a média real do período escolhido" : ", comissão + transação + taxa de serviço, pelo extrato de novembro"}) − custo médio do Linx. Ligado pelo código de barras e, quando ele é diferente, pelo nome e volume. Custos do Linx de ${esc(String(M.custos.em || "").slice(0, 10).split("-").reverse().join("/"))}${M.custos.arquivo ? " (" + esc(M.custos.arquivo) + ")" : ""}.</p>
      <div class="r-cards sg-cards">
        <div class="r-card"><p class="r-tit">Margem típica</p><div class="r-num ${mgMed != null && mgMed < 0 ? "d-bad" : ""}">${pctTxt(mgMed)}</div><p class="foot">do preço, depois da taxa e do custo (mediana)</p></div>
        <div class="r-card"><p class="r-tit">Custo do produto</p><div class="r-num">${pctTxt(cpMed)}</div><p class="foot">do preço no iFood (mediana)</p></div>
        <div class="r-card"><p class="r-tit">Dão prejuízo</p><div class="r-num ${prej ? "d-bad" : ""}">${prej}</div><p class="foot">de ${bons.length} produtos com custo</p></div>
        <div class="r-card"><p class="r-tit">Mais baratos no iFood</p><div class="r-num">${maisBarato}</div><p class="foot">que o preço do balcão no Linx</p></div>
      </div>
      <p class="foot">${linhas.length} de ${nAtivos} produtos à venda no iFood têm custo no Linx; ${semCusto} ficaram sem custo (não achei o mesmo produto no Linx; cadastre o custo ou o mesmo código de barras no Linx). A conta não inclui o motoboy (por pedido, não por produto).</p>
      <div class="actions" style="justify-content:flex-start">${cpMed != null ? `<button class="btn small" type="button" data-act="res-usar-cp">Usar ${pctTxt(cpMed)} como custo dos produtos no iFood</button>` : ""}<button class="btn small" type="button" data-act="res-mg-csv">Baixar planilha da margem</button></div>
      <details class="if-lista"><summary>Ver os ${linhas.length} produtos (piores margens primeiro)</summary><div class="tablewrap"><table><thead><tr><th>Produto no iFood</th><th class="r">Preço iFood</th><th class="r">Preço balcão</th><th class="r">Custo</th><th class="r">Taxa iFood</th><th class="r">Sobra</th><th class="r">Margem</th></tr></thead><tbody>${tr}</tbody></table></div></details>`;
  }
  function desenhaMargem() {
    desenhaMargemCat();
    const el = $("#rs-mg");
    const u = S.resUlt;
    if (!el || !u) return;
    const V = vendidosComCusto(u.de, u.ate);
    const taxa = u.c && u.c.fd.pctTaxas != null ? u.c.fd.pctTaxas : 0.136;
    const imp = `<div class="actions" style="justify-content:flex-start"><button class="btn small" type="button" data-act="res-custos">Importar planilha (custos do Linx ou Itens por pedido do iFood)</button></div>`;
    const semItens = !V ? `<p class="foot">Para ver a margem dos produtos <b>vendidos</b> no período, importe o relatório do portal do iFood: <b>Relatórios → Itens por pedido</b> (Excel) das mesmas datas.</p>` : "";
    el.innerHTML = htmlVendidos(V, taxa) + semItens + imp + `<details class="if-lista"${V ? "" : " open"}><summary>Catálogo inteiro do iFood (todos os produtos à venda hoje)</summary>${el.innerHTML}</details>`;
  }
  function csvMargem() {
    const l = S.margemLinhas;
    if (!l || !l.length) return;
    const n = (v) => (v == null ? "" : String(r2(v)).replace(".", ","));
    const L = [["Produto iFood", "Produto Linx", "Preço iFood", "Preço balcão", "Custo", "Taxa iFood", "Sobra", "Margem %", "Conferir"].join(";")];
    for (const x of l) L.push([x.nome, x.linx, n(x.preco), n(x.loja), n(x.custo), n(x.tx), n(x.sobra), n(x.mg * 100), (x.suspeito ? "custo maior que o preço " : "") + (x.porNome ? "ligado pelo nome" : "")].map((c) => String(c).replace(/;/g, ",")).join(";"));
    baixar(`margem-produtos-ifood-${hojeISO()}.csv`, "﻿" + L.join("\r\n"), "text/csv;charset=utf-8");
  }
  /* ---------- itens vendidos no iFood (relatório "Itens por pedido" do portal) ---------- */
  function parseItensIfood(rows) {
    const h = (rows[0] || []).map((c) => String(c ?? "").trim().toLowerCase());
    const col = (n) => h.indexOf(n);
    const C = { ped: col("id_pedido_ifood"), qt: col("quantidade"), v: col("valor"), prod: col("produto"), sku: col("sku"), st: col("status"), ind: col("indisponivel"), des: col("desistencia"), dt: col("dt_pedido") >= 0 ? col("dt_pedido") : col("dt") };
    if (C.ped < 0 || C.qt < 0 || C.v < 0 || C.prod < 0 || C.dt < 0) return null;
    const out = [];
    for (const r of rows.slice(1)) {
      if (!r || r[C.ped] == null || r[C.ped] === "") continue;
      if (C.st >= 0 && String(r[C.st]).toUpperCase() !== "CONCLUDED") continue;
      if ((C.ind >= 0 && String(r[C.ind]).toLowerCase() === "true") || (C.des >= 0 && String(r[C.des]).toLowerCase() === "true")) continue;
      let dt = r[C.dt];
      if (dt instanceof Date) dt = isoD(dt);
      dt = String(dt || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
      out.push([dt, C.sku >= 0 ? String(r[C.sku] ?? "").trim() : "", String(r[C.prod] ?? "").trim(), numBR(r[C.qt]), numBR(r[C.v])]);
    }
    return out;
  }
  function stImp(html, ok) {
    const el = $("#rs-imp-st");
    if (el) {
      el.innerHTML = html ? `<p class="banner ${ok ? "ok" : ""}" style="margin:8px 0">${html}</p>` : "";
      if (html) el.scrollIntoView({ block: "nearest" });
    }
  }
  async function importarPlanilhaRes(file) {
    if (!file.size)
      return stImp(`O arquivo <b>${esc(file.name)}</b> está <b>vazio</b> (0 KB): o download não terminou direito. No portal do iFood, em <b>Relatórios → Itens por pedido</b>, espere o relatório ficar pronto, baixe de novo e confira se o arquivo tem tamanho maior que 0 KB.`);
    stImp(`Lendo ${esc(file.name)}…`, true);
    try {
      await comXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      let viuCabecalho = false;
      for (const nome of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, raw: true, defval: null });
        const itens = parseItensIfood(rows);
        if (itens) viuCabecalho = true;
        if (itens && itens.length) {
          const r = await api("POST", "/api/ifood/itens", { itens });
          const dias = [...new Set(itens.map((x) => x[0]))].sort();
          const txt = `✓ Planilha do iFood importada: ${r.itens} itens vendidos, de ${dias[0].slice(8, 10)}/${dias[0].slice(5, 7)} a ${dias[dias.length - 1].slice(8, 10)}/${dias[dias.length - 1].slice(5, 7)}. O resultado do iFood agora usa esses itens.`;
          stImp(txt, true);
          msg(txt, "ok");
          // recarrega os itens do período (descarta leitura antiga que ainda esteja a caminho)
          S.itensPer = null;
          S.itensCarregando = null;
          S.itensSeq = (S.itensSeq || 0) + 1;
          atualizaResultados();
          return;
        }
      }
      if (viuCabecalho) return stImp("A planilha do iFood não tem nenhum pedido concluído. Confira as datas escolhidas no portal do iFood.");
    } catch (e) {
      return stImp("Não consegui importar: " + esc(e.message || e));
    }
    stImp("");
    importarCustos(file);
  }
  function carregaItens(de, ate) {
    const k = de + "|" + ate;
    if ((S.itensPer && S.itensPer.k === k) || S.itensCarregando === k) return;
    S.itensCarregando = k;
    const seq = (S.itensSeq = (S.itensSeq || 0) + 1);
    api("GET", "/api/ifood/itens?de=" + de + "&ate=" + ate)
      .then((r) => {
        if (seq === S.itensSeq) S.itensPer = { k, itens: r.itens || [], dias: r.dias || 0 };
      })
      .catch((e) => {
        if (seq === S.itensSeq) S.itensPer = { k, itens: [], dias: 0, erro: (e && e.message) || "erro" };
      })
      .finally(() => {
        if (seq !== S.itensSeq) return;
        S.itensCarregando = null;
        const de2 = $("#rs-de"), ate2 = $("#rs-ate");
        if (de2 && de2.value + "|" + ate2.value === k) atualizaResultados();
      });
  }
  // custo de cada produto vendido (código de barras do iFood = código do Linx; senão nome + volume)
  function vendidosComCusto(de, ate) {
    const P = S.itensPer;
    if (!P || P.k !== de + "|" + ate || !P.itens.length) return null;
    const M = S.margem || {};
    const comCusto = ((M.custos && M.custos.itens) || []).filter((x) => x[2] > 0);
    const porEan = new Map(comCusto.map((x) => [semZero(x[0]), x]));
    const g = {};
    for (const [, sku, prod, qt, v] of P.itens) {
      const k = sku || prod;
      const o = (g[k] = g[k] || { nome: prod, sku, qt: 0, venda: 0 });
      o.qt += qt;
      o.venda += qt * v;
    }
    const lista = Object.values(g);
    let venda = 0,
      vendaC = 0,
      custo = 0;
    for (const o of lista) {
      o.venda = r2(o.venda);
      venda += o.venda;
      let c = porEan.get(semZero(o.sku));
      o.porNome = !c;
      if (!c && comCusto.length) c = ligaPorNome(o.nome, comCusto);
      const unit = o.qt ? o.venda / o.qt : 0;
      if (c && c[2] > unit * 1.15) {
        o.suspeito = true;
        c = null;
      }
      if (c) {
        o.linx = c[1];
        o.custo = r2(c[2] * o.qt);
        vendaC += o.venda;
        custo += o.custo;
      }
    }
    lista.sort((a, b) => b.venda - a.venda);
    return { lista, venda: r2(venda), vendaC: r2(vendaC), custo: r2(custo), pct: vendaC ? custo / vendaC : null, cobertura: venda ? vendaC / venda : 0, dias: P.dias };
  }
  function htmlVendidos(V, taxa) {
    if (!V) return "";
    const linhas = V.lista
      .map((o) => {
        if (o.custo == null) return `<tr><td>${esc(o.nome)}${o.suspeito ? ' <small class="d-sob">conferir custo no Linx (pode ser de caixa/fardo)</small>' : ' <small class="foot">sem custo no Linx</small>'}</td><td class="r num">${fmtIn(o.qt).replace(",00", "")}</td><td class="r num">${brl(o.venda)}</td><td class="r num">—</td><td class="r num">—</td><td class="r num">—</td><td class="r num">—</td></tr>`;
        const tx = r2(o.venda * taxa),
          sobra = r2(o.venda - tx - o.custo);
        return `<tr><td>${esc(o.nome)}${o.porNome ? ` <small class="foot">ligado pelo nome: ${esc(o.linx)}</small>` : ""}</td><td class="r num">${fmtIn(o.qt).replace(",00", "")}</td><td class="r num">${brl(o.venda)}</td><td class="r num">${brl(o.custo)}</td><td class="r num">−${brl(tx).replace("R$ ", "R$ ")}</td><td class="r num ${sobra < 0 ? "d-bad" : "d-ok"}">${brl(sobra)}</td><td class="r num ${sobra < 0 ? "d-bad" : ""}">${pctTxt(o.venda ? sobra / o.venda : null)}</td></tr>`;
      })
      .join("");
    const sobraTot = V.vendaC ? r2(V.vendaC * (1 - taxa) - V.custo) : null;
    const prej = V.lista.filter((o) => o.custo != null && o.venda * (1 - taxa) - o.custo < 0).length;
    S.vendidosLinhas = V.lista.map((o) => Object.assign({ tx: o.custo != null ? r2(o.venda * taxa) : null }, o));
    return `<p class="foot"><b>Produtos vendidos no período</b> (relatório "Itens por pedido" do iFood, ${V.dias} dia(s)). Sobra = venda − taxa do iFood (${pctTxt(taxa)}) − custo médio do Linx. A entrega e o motoboy ficam por pedido, no quadro do iFood acima.</p>
      <div class="r-cards sg-cards">
        <div class="r-card"><p class="r-tit">Vendido em produtos</p><div class="r-num">${brl(V.venda)}</div><p class="foot">${pctTxt(V.cobertura)} com custo no Linx</p></div>
        <div class="r-card"><p class="r-tit">Custo dos produtos</p><div class="r-num">${pctTxt(V.pct)}</div><p class="foot">do preço de venda (real)</p></div>
        <div class="r-card"><p class="r-tit">Sobra nos produtos</p><div class="r-num ${sobraTot != null && sobraTot < 0 ? "d-bad" : ""}">${sobraTot != null ? pctTxt(sobraTot / V.vendaC) : "—"}</div><p class="foot">${sobraTot != null ? brl(sobraTot) + " depois da taxa e do custo" : "falta o custo"}</p></div>
        <div class="r-card"><p class="r-tit">Vendidos com prejuízo</p><div class="r-num ${prej ? "d-bad" : ""}">${prej}</div><p class="foot">produtos (já com a taxa)</p></div>
      </div>
      <div class="actions" style="justify-content:flex-start"><button class="btn small" type="button" data-act="res-vend-csv">Baixar planilha dos vendidos</button></div>
      <details class="if-lista"><summary>Ver os ${V.lista.length} produtos vendidos (mais vendidos primeiro)</summary><div class="tablewrap"><table><thead><tr><th>Produto</th><th class="r">Qtd</th><th class="r">Venda</th><th class="r">Custo</th><th class="r">Taxa iFood</th><th class="r">Sobra</th><th class="r">Margem</th></tr></thead><tbody>${linhas}</tbody></table></div></details>`;
  }
  function csvVendidos() {
    const l = S.vendidosLinhas;
    if (!l || !l.length) return;
    const n = (v) => (v == null ? "" : String(r2(v)).replace(".", ","));
    const L = [["Produto", "Código", "Qtd", "Venda", "Custo", "Taxa iFood", "Sobra", "Margem %", "Produto no Linx"].join(";")];
    for (const o of l) {
      const sobra = o.custo != null ? o.venda - o.tx - o.custo : null;
      L.push([o.nome, o.sku, n(o.qt), n(o.venda), n(o.custo), n(o.tx), n(sobra), sobra != null && o.venda ? n((sobra / o.venda) * 100) : "", o.linx || (o.suspeito ? "conferir custo" : "sem custo")].map((c) => String(c ?? "").replace(/;/g, ",")).join(";"));
    }
    const u = S.resUlt || {};
    baixar(`produtos-vendidos-ifood-${u.de || ""}-a-${u.ate || ""}.csv`, "﻿" + L.join("\r\n"), "text/csv;charset=utf-8");
  }
  function textoResultados() {
    const u = S.resUlt;
    if (!u) return "";
    const { r, c, de, ate } = u;
    const dd = (x) => x.slice(8, 10) + "/" + x.slice(5, 7);
    const L = [];
    const n0 = (x) => Number(x).toLocaleString("pt-BR");
    const p1 = (x) => (x * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
    // iFood semana a semana dentro do período (pedidos por dia, para comparar semanas incompletas)
    const dIso = (x, n) => { const d = new Date(x + "T12:00:00"); d.setDate(d.getDate() + n); return isoD(d); };
    const porDiaIf = {};
    for (const d of r.porDia) porDiaIf[d.id.slice(2)] = (porDiaIf[d.id.slice(2)] || 0) + d.fn;
    const comIf = Object.keys(porDiaIf).filter((k) => porDiaIf[k] > 0).sort();
    const semanas = [];
    if (comIf.length) {
      // começa no 1º dia com pedido do iFood (ex.: o iFood começou na loja em 26/10)
      for (let ini = comIf[0] > de ? comIf[0] : de; ini <= ate; ini = dIso(ini, 7)) {
        let fim = dIso(ini, 6);
        if (fim > ate) fim = ate;
        let n = 0, k = 0;
        for (let x = ini; x <= fim; x = dIso(x, 1)) { n += porDiaIf[x] || 0; k++; }
        semanas.push({ ini, fim, n, k });
      }
    }
    const vendasTot = r.z.total + r.f.pago;
    L.push(`📊 *Zé e iFood · ${de === ate ? dd(de) : dd(de) + " a " + dd(ate)}*`, "");
    L.push(`🟡 *Zé Delivery*`);
    L.push(`Pedidos: ${n0(r.z.n)} · Vendas: ${brl(r.z.total)}`);
    if (r.z.n) L.push(`Ticket médio: ${brl(r.z.total / r.z.n)}`);
    L.push(`✅ Sobra para as despesas fixas: *${brl(c.ze.lucro)}* (${pctTxt(c.ze.margem)} das vendas)`, "");
    L.push(`🔴 *iFood*`);
    L.push(`Pedidos: ${n0(r.f.n)} · Vendas: ${brl(r.f.pago)}`);
    if (vendasTot) L.push(`Participação: ${p1(r.f.pago / vendasTot)} das vendas de delivery (Zé + iFood)`);
    if (semanas.length >= 2)
      L.push(`Pedidos por semana desde ${dd(semanas[0].ini)}: ${semanas.map((w) => (w.k === 7 ? n0(w.n) : `${n0(w.n)} (${w.k} dia${w.k > 1 ? "s" : ""})`)).join(" → ")}`);
    if (c.fd.itens) L.push(`Ganho nos produtos: ${p1((c.fd.itens - c.fd.cmv) / c.fd.itens)} (preço de venda menos o preço de compra)`);
    L.push(`✅ Sobra para as despesas fixas: *${brl(c.fd.lucro)}* (${pctTxt(c.fd.margem)} do vendido${c.fd.porPedido != null ? " · " + brl(c.fd.porPedido) + " por pedido" : ""})`, "");
    L.push(`💰 *Sobra total Zé + iFood: ${brl(r2(c.ze.lucro + c.fd.lucro))}*`, "");
    L.push("_Sobra = vendas menos custo dos produtos, comissão do iFood, motoboys e impostos. É o dinheiro que fica para pagar aluguel, salários e contas. Ainda não é o lucro final._");
    return L.join("\n");
  }
  async function copiarTexto(tx) {
    try {
      await navigator.clipboard.writeText(tx);
      return true;
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = tx;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e2) {}
      ta.remove();
      return ok;
    }
  }
  function abrirMsgResultados() {
    const u = S.resUlt;
    if (!u) return;
    const tx = textoResultados();
    const div = document.createElement('div');
    div.id = 'modal-msg';
    div.className = 'modal';
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" style="max-width:620px"><h3>Mensagem para o WhatsApp</h3><p class="foot">Resultados do Zé e do iFood no período escolhido. Clique em <b>Copiar</b> e cole no WhatsApp (Ctrl+V).</p><textarea id="rm-tx" class="rs-tx" rows="20" readonly>${esc(tx)}</textarea><div class="actions"><button class="btn" type="button" id="rm-fechar">Fechar</button><button class="btn primary" type="button" id="rm-copiar">Copiar</button></div></div>`;
    document.body.appendChild(div);
    $('#rm-fechar').addEventListener('click', () => div.remove());
    $('#rm-copiar').addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      const el = $('#rm-tx');
      let ok = false;
      try {
        await navigator.clipboard.writeText(el.value);
        ok = true;
      } catch (e) {
        el.select();
        try {
          ok = document.execCommand('copy');
        } catch (e2) {}
      }
      b.textContent = ok ? 'Copiado ✓' : 'Selecione e copie (Ctrl+C)';
      if (!ok) el.select();
    });
  }
  /* ---------- sangrias do dia e da semana (depósito × despesas) ---------- */
  // semana de segunda a domingo; "até agora" = até o dia escolhido
  function semanaAte(id) {
    const d = new Date(id.slice(2) + "T12:00:00");
    const seg = new Date(d);
    seg.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
    return { de: iso(seg), ate: id.slice(2) };
  }
  function somaSangrias(ids) {
    const r = { dep: 0, desp: 0, total: 0, cats: {}, n: 0, semDest: 0, itens: [] };
    for (const id of ids) {
      const t = S.turnos[id];
      if (!t) continue;
      const c = calc(t);
      for (const x of c.saidas) {
        if (x.cat === "recolhimento") r.dep += x.valor;
        else {
          r.desp += x.valor;
          r.cats[x.cat] = r2((r.cats[x.cat] || 0) + x.valor);
        }
        r.n++;
        r.itens.push([id, x]);
      }
      if (c.semDestino != null && c.semDestino > (S.cfg.tol || 0)) r.semDest += c.semDestino;
    }
    r.dep = r2(r.dep);
    r.desp = r2(r.desp);
    r.total = r2(r.dep + r.desp);
    r.semDest = r2(r.semDest);
    return r;
  }
  function htmlSangriasSemana(id, simples) {
    if (!id) return "";
    const { de, ate } = semanaAte(id);
    const ids = Object.keys(S.turnos).filter((k) => k.slice(2) >= de && k.slice(2) <= ate).sort();
    const dia = somaSangrias([id]);
    const sem = somaSangrias(ids);
    const fmt = (x) => x.split("-").reverse().slice(0, 2).join("/");
    const L = dLabel(id);
    const coluna = (tit, sub, r) => {
      const cats = CAT_SAIDA.filter(([k]) => k !== "recolhimento" && r.cats[k])
        .map(([k]) => `<li><span>${esc(curtoCat(k))}</span><b>${brl(r.cats[k])}</b></li>`)
        .join("");
      return `<div class="sgs-col"><p class="r-tit">${tit}</p><p class="foot">${sub}</p>
        <div class="sgs-tot"><span>Total de sangrias</span><b>${brl(r.total)}</b></div>
        <div class="sgs-linha dep"><span>🏦 Depósito (cofre)</span><b>${brl(r.dep)}</b></div>
        <div class="sgs-linha desp"><span>🧾 Despesas pagas</span><b>${brl(r.desp)}</b></div>
        ${cats ? `<ul class="sgs-cats">${cats}</ul>` : ""}
        ${r.semDest > 0 ? `<p class="d-bad foot">${brl(r.semDest)} de sangria do Linx ainda sem destino</p>` : ""}</div>`;
    };
    return `<section class="sec sgs"><div class="sgs-cab"><h3>Sangrias: depósito × despesas</h3>
        <div class="actions"><button class="btn small" type="button" data-sg-de="${de}" data-sg-ate="${ate}">Ver todas da semana</button>${simples ? "" : `<button class="btn small primary" type="button" data-act="copiar-resumo" data-t="${id}">Resumo do dia (WhatsApp)</button><button class="btn small primary" type="button" data-act="copiar-resumo" data-semana="1" data-t="${id}">Resumo da semana (WhatsApp)</button>`}</div></div>
      <div class="sgs-grid">${coluna(`${L.wd} ${L.curto}`, "o dia", dia)}${coluna("Semana até agora", `de ${fmt(de)} a ${fmt(ate)} · ${ids.length} ${ids.length === 1 ? "dia" : "dias"}`, sem)}</div></section>`;
  }
  // texto pronto para o grupo dos chefes: pedidos, faturamento, caixa e sangrias do dia e da semana
  // v2026.12.17a: mensagem do fechamento mais limpa (Tálisson 17/12): só o necessário e o motivo resumido
  function resumoMotivoMsg(txt, max = 3) {
    let s = String(txt || "").trim();
    if (!/^Motivo achado pelo site:/i.test(s)) return s ? [s.length > 90 ? s.slice(0, 88) + "…" : s] : [];
    s = s.replace(/^Motivo achado pelo site:\s*/i, "");
    const itens = s.split(" · ").map((p) => {
      const m = p.match(/^(.*)\s\([^()]*\):\s*([+−-])\s*(R\$\s?[\d.,]+)\s*$/);
      if (m) return { t: m[1].trim(), v: m[2] + m[3], n: Number(m[3].replace(/[^\d,]/g, "").replace(",", ".")) || 0 };
      const t = p.replace(/\s\([^()]*$/, "").replace(/\s\([^()]*\)\s*$/, "").trim();
      return t ? { t, v: "", n: 0 } : null;
    }).filter(Boolean);
    // o texto guardado é cortado em 500 letras: o item cortado fica sem valor, mas costuma ser o maior → vai primeiro
    itens.sort((a, b) => (a.v ? 0 : 1) - (b.v ? 0 : 1) ? (b.v ? 0 : 1) - (a.v ? 0 : 1) : b.n - a.n);
    const out = itens.slice(0, max).map((x) => `   • ${x.t.replace(/&#34;|"/g, "")}${x.v ? ": " + x.v.replace("−", "−") : ""}`);
    if (itens.length > max) out.push(`   • e mais ${itens.length - max} ${itens.length - max === 1 ? "motivo" : "motivos"} menor${itens.length - max === 1 ? "" : "es"}`);
    return out;
  }
  /* ---------- v2026.12.17b: abertura e fechamento do caixa no grupo CAIXA do WhatsApp ---------- */
  // O dinheiro que fica na gaveta no fechamento é o troco que abre o dia seguinte.
  // Envio pela Green API (a mesma do vigia). Automático 1 vez por turno + botão "Enviar no grupo" + Copiar.
  const WD_CX = { dom: "Domingo", seg: "Segunda", ter: "Terça", qua: "Quarta", qui: "Quinta", sex: "Sexta", "sáb": "Sábado" };
  // turno de hoje pelo calendário (no fim de semana a loja abre às 9h, antes da hora em que o site troca de turno)
  const turnoHojeCal = () => turnoDe(isoLocal(new Date()));
  const nomeDiaCx = (id) => `${WD_CX[dLabel(id).wd] || dLabel(id).wd} ${dLabel(id).curto}`;
  // gaveta no fechamento de um turno: troco, dinheiro que entrou, sangrias, esperado e contado
  function gavetaFech(id) {
    const t = S.turnos[id];
    if (!t) return null;
    const e = t.entradas || {};
    const g = e.gaveta || {};
    if (g.contagem == null) return null;
    const c = calc(t);
    const sang = r2(g.sangria != null ? g.sangria : (c.saidas || []).length ? c.somaSaidas : 0);
    const ops = (e.linx && e.linx.operadores) || [];
    const por = (e.caixaFechadoPor && e.caixaFechadoPor.por) || (ops.length ? ops[ops.length - 1].operador : "") || "";
    return {
      id,
      troco: g.saldoInicial != null ? g.saldoInicial : null,
      din: c.gEsp != null ? r2(c.gEsp - (g.saldoInicial || 0) + sang) : null,
      sang,
      esp: c.gEsp,
      contado: g.contagem,
      dif: c.gDifBruto,
      por,
      em: e.caixaFechadoPor ? e.caixaFechadoPor.em : null,
    };
  }
  // último turno antes de "id" com a gaveta contada
  function ultimoFech(id) {
    for (const k of Object.keys(S.turnos).filter((x) => x < id).sort().reverse()) {
      const f = gavetaFech(k);
      if (f) return f;
    }
    return null;
  }
  const cxDif = (v) => (v == null ? "" : Math.abs(v) <= (S.cfg.tol || 0) ? "bateu" : `${v > 0 ? "sobra" : "falta"} de ${brl(Math.abs(v))}`);
  // bloco do dinheiro da gaveta, no começo da mensagem do fechamento (como o cupom do Linx)
  // v2026.12.18b: versão enxuta (pedido 18/12): a conta da gaveta numa linha só
  function linhasGavetaFech(id) {
    const f = gavetaFech(id);
    const e = (S.turnos[id] && S.turnos[id].entradas) || {};
    const l = [];
    if (!f) { l.push("", "💵 *GAVETA*", "• Ainda não contada"); return l; }
    l.push("", "💵 *GAVETA*");
    if (f.troco != null) l.push(`• Troco inicial: ${brl(f.troco)}`);
    if (f.din != null) l.push(`• Dinheiro: + ${brl(f.din)}`);
    if (f.sang) l.push(`• Sangrias: − ${brl(f.sang)}`);
    const ok = f.dif == null || Math.abs(f.dif) <= (S.cfg.tol || 0);
    l.push(`• Contado: ${brl(f.contado)} ${ok ? "✅ bateu" : `⚠️ ${cxDif(f.dif)}${f.esp != null ? ` (esperado ${brl(f.esp)})` : ""}`}`);
    // o troco inicial tem que ser o que ficou na gaveta no fechamento anterior: só aparece se NÃO bateu
    const lxSup = e.linx && e.linx.suprimento != null ? e.linx.suprimento : f.troco;
    const ant = ultimoFech(id);
    if (ant && lxSup != null) {
      const dAb = r2(lxSup - ant.contado);
      if (Math.abs(dAb) > (S.cfg.tol || 0)) l.push(`⚠️ Abriu ${brl(Math.abs(dAb))} ${dAb > 0 ? "a mais" : "a menos"} que o fechamento de ${nomeDiaCx(ant.id)}`);
    }
    l.push(`➡️ *Próximo caixa abre com ${brl(f.contado)}*`);
    return l;
  }
  function textoAbertura(id) {
    const a = ((S.turnos[id] || {}).entradas || {}).abertura;
    if (!a) return "";
    const l = [`🔓 *Abertura do caixa · ${nomeDiaCx(id)} · ${hhmm(a.em)}*`, `👤 Responsável: ${a.por || ""}`];
    if (a.fechou) {
      l.push(`💵 Fechou ${nomeDiaCx(a.fechou.id)} com: ${brl(a.fechou.contado)}${a.fechou.por ? ` (${a.fechou.por})` : ""}`);
      l.push(`✋ Contado agora: ${brl(a.contado)}`);
      const d = r2(a.contado - a.fechou.contado);
      l.push(Math.abs(d) <= (S.cfg.tol || 0) ? "✅ Bateu com o fechamento" : `⚠️ ${d > 0 ? "Sobra" : "Falta"} de ${brl(Math.abs(d))} em relação ao fechamento`);
    } else {
      l.push(`✋ Contado agora: ${brl(a.contado)}`, "⚠️ O fechamento anterior não está no site para comparar");
    }
    l.push(`👉 Troco inicial no Linx: ${brl(a.contado)}`);
    if (a.obs) l.push(`📝 ${a.obs}`);
    return l.join("\n");
  }
  async function cxwCarregar(forcar) {
    if (!S.usuario) return null;
    if (!forcar && S.cxw && Date.now() - (S.cxwEm || 0) < 5 * 60000) return S.cxw;
    S.cxwEm = Date.now();
    const antes = JSON.stringify((S.cxw && S.cxw.envios) || null);
    try {
      S.cxw = await api("GET", "/api/caixa-whats");
    } catch (e) {
      S.cxw = S.cxw || { ligado: false, envios: {} };
    }
    pintaCxwFaixa();
    // v2026.12.17f: se chegou envio novo (ex.: abertura que saiu sozinha), atualiza os cards
    if (JSON.stringify(S.cxw.envios || null) !== antes && !document.getElementById("modal")) render();
    return S.cxw;
  }
  async function cxwEnviar(id, tipo, texto, auto) {
    const r = await api("POST", "/api/caixa-whats/enviar", { turno: id, tipo, texto, auto: !!auto });
    S.cxw = S.cxw || { ligado: true, envios: {} };
    S.cxw.envios = S.cxw.envios || {};
    if (r.envio) S.cxw.envios[id + "|" + tipo] = r.envio;
    pintaCxwFaixa();
    return r;
  }
  function cxwStatus(id, tipo) {
    const w = S.cxw;
    const ev = w && w.envios && w.envios[id + "|" + tipo];
    if (ev) return `<p class="cxw-st ok">✅ Enviado no grupo ${esc((w.grupo && w.grupo.nome) || "do caixa")} às ${hhmm(ev.em)}${ev.auto ? " (automático)" : ev.por ? " por " + esc(ev.por) : ""}.</p>`;
    if (!w) return '<p class="cxw-st">Não consegui ver o WhatsApp agora. Use <b>Copiar</b> e cole no grupo.</p>';
    if (!w.ligado) return '<p class="cxw-st">O WhatsApp automático não está configurado. Use <b>Copiar</b> e cole no grupo.</p>';
    if (!w.grupo) return '<p class="cxw-st">O administrador ainda não escolheu o grupo (Equipe e ajustes). Use <b>Copiar</b> e cole no grupo.</p>';
    return `<p class="cxw-st">Ainda não foi enviado no grupo ${esc(w.grupo.nome || "")}.</p>`;
  }
  async function copiarDe(el, b) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(el.value);
      ok = true;
    } catch (e) {
      el.select();
      try {
        ok = document.execCommand("copy");
      } catch (e2) {}
    }
    b.textContent = ok ? "Copiado ✓" : "Selecione e copie (Ctrl+C)";
    if (!ok) el.select();
  }
  // botão "Enviar no grupo" dentro de uma janela (abertura ou fechamento)
  async function cxwBotaoEnviar(b, id, tipo, texto) {
    const st = $("#cxw-st");
    b.disabled = true;
    b.textContent = "Enviando…";
    try {
      await cxwEnviar(id, tipo, texto, false);
      b.textContent = "Enviado ✓";
    } catch (e) {
      b.textContent = "Enviar de novo";
      if (st) st.innerHTML = `<p class="cxw-st erro">⚠️ Não foi: ${esc(e.message)}. Use <b>Copiar</b> e cole no grupo.</p>`;
      b.disabled = false;
      return;
    }
    if (st) st.innerHTML = cxwStatus(id, tipo);
    b.disabled = false;
  }
  // v2026.12.23c: apertou "Fechar o turno" → manda o resumo do dia nos grupos CAIXA e Zé Delivery / Ifood (1 vez por turno;
  // se reabrir e fechar de novo, não repete: para mandar de novo use "Mensagem do fechamento" → Enviar no grupo)
  function fecharTurno(id, jaViu) {
    const t = S.turnos[id];
    const c = calc(t);
    const falta = [];
    if (c.linhas.some((l) => l.esp > 0 && l.rec == null) && !c.bT.n) falta.push("há motoboy sem valor lançado");
    if (c.gDif == null) falta.push("a gaveta não foi conferida");
    if (linxDiaProblemas(t, c).length) falta.push("o caixa do Linx não é só deste dia");
    if (!jaViu && (falta.length || difsDoDia(t, c, true).some((d) => !d.inf))) {
      abrirFecharDif(id, falta);
      return false;
    }
    const patch = { status: "fechado", fechadoEm: new Date().toISOString(), fechadoPor: S.usuario ? S.usuario.nome : null };
    S.turnos[id] = Object.assign({}, t, patch);
    // v2027.01.02f: os números para o aviso do caixa (Tálisson, Keoma e Moacir) vão junto: o servidor manda no mesmo instante
    const v = vendasDia(c);
    const aviso = { vendas: v.total, semBalcao: !v.temLinx, doisDias: !!linxDiaProblemas(t, c).length, dif: difsDoDia(t, c, true).map((d) => ({ k: d.k, v: d.v, mot: d.inf && d.inf.mot !== "Não sei" ? d.inf.mot : "" })) };
    write(id, () => api("PATCH", "/api/turnos/" + id, { ...patch, aviso }));
    cxwFechouTurno(id);
    releLinxDaDiferenca(id);
    return true;
  }
  // v2026.12.29x: fechou com diferença e a lista de vendas do Linx está pela metade (lida antes de o caixa fechar) ou nem veio?
  // O site pede uma leitura nova sozinho, só nesse caso. Turno fechado não muda de valor: serve para achar o motivo.
  function listaLinxIncompleta(t, c) {
    const pag = pagLinx(t);
    if (!pag || !pag.vendas.length) return true;
    if (String(pag.origem || "").startsWith("PDF")) return false;
    const lx = (t.entradas || {}).linx || {};
    return !!lx.semTurno && c.linxZe != null && Math.abs(r2(c.linxZe - somaV(pag.vendas.filter((x) => x.f === "ze")))) > 0.02;
  }
  async function releLinxDaDiferenca(id) {
    const t = S.turnos[id], c = calc(t);
    // (não usa difsDoDia: com o caixa lido ainda aberto ela não devolve nada, e é justamente esse o caso)
    if (![c.gDif, c.balMaqDif, c.tot.n ? c.zeDif : null].some((v) => v != null && Math.abs(v) > (S.cfg.tol || 0)) || !listaLinxIncompleta(t, c)) return;
    try {
      await api("POST", "/api/robo/disparar", { dia: id.slice(2) });
    } catch { /* sem o robô, a observação diz que falta a lista do Linx */ }
  }
  async function cxwFechouTurno(id) {
    try {
      const w = await cxwCarregar(true);
      if (!w || !w.ligado) return msg("O WhatsApp automático não está configurado: abra <b>Mensagem do fechamento</b> e use Copiar.", "");
      const r = await cxwEnviar(id, "fechamento", textoResumo(id), true);
      if (r.ja) return;
      const gs = (r.envio && r.envio.grupos) || [];
      const fl = (r.envio && r.envio.falhou) || [];
      msg(`📲 Resumo do dia enviado${gs.length ? " em: " + esc(gs.join(" e ")) : ""}.${fl.length ? " Não foi em: " + esc(fl.join(", ")) + "." : ""}`, fl.length ? "" : "ok");
      render();
    } catch (err) {
      msg(`Não deu para enviar o resumo do dia (${esc(err.message)}). Abra <b>Mensagem do fechamento</b> e use Copiar.`, "");
    }
  }
  // fechamento automático: quando o caixa foi fechado, o Linx foi lido e as sangrias lançadas (1 vez por turno)
  function cxwAutoFechamento() {
    // v2026.12.23a: o resumo do fechamento NÃO sai mais no Concluir; sai só quando apertam "Fechar o turno" (cxwFechouTurno)
    return;
    const w = S.cxw;
    if (!S.usuario || !w || !w.ligado || !w.grupo) return;
    const id = turnoAgora();
    const t = S.turnos[id];
    const e = (t && t.entradas) || {};
    if (!t || !e.caixaFechadoPor || !(e.linx && e.linx.lidoEm)) return;
    if ((w.envios || {})[id + "|fechamento"]) return;
    // só depois de passar uns minutos do Concluir (dá tempo de puxar o Linx e lançar as sangrias)
    const c = calc(t);
    const faltaSg = t.status !== "fechado" && c.semDestino != null && c.semDestino > (S.cfg.tol || 0) && (e.linx.sangrias || []).length;
    if (faltaSg) return;
    S.cxwAuto = S.cxwAuto || {};
    if (S.cxwAuto[id]) return;
    S.cxwAuto[id] = 1;
    cxwEnviar(id, "fechamento", textoResumo(id), true)
      .then((r) => {
        if (!r.ja) msg("📲 Mensagem do fechamento enviada no grupo do caixa.", "ok");
        render();
      })
      .catch((err) => msg(`Não deu para enviar a mensagem do fechamento no grupo (${esc(err.message)}). Abra <b>Mensagem do fechamento</b> e use Copiar.`, ""));
  }
  // v2026.12.17f: a abertura sai SOZINHA no horário de abrir (o servidor manda "Abrir o caixa com R$ X").
  // Esta janela só mostra a mensagem, se já foi enviada, e tem Enviar no grupo / Copiar se precisar.
  const CX_ABRE_H = [9, 18, 10, 10, 10, 10, 9]; // dom..sáb
  async function abrirAberturaAuto() {
    fecharModal();
    const id = turnoHojeCal();
    await cxwCarregar(true);
    const ev = S.cxw && S.cxw.envios && S.cxw.envios[id + "|abertura"];
    let tx = ev && ev.texto;
    if (!tx) {
      try {
        tx = (await api("GET", "/api/caixa-whats/abertura")).texto;
      } catch (e) {
        tx = "";
      }
    }
    const h = CX_ABRE_H[new Date().getDay()];
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="ab-t" style="max-width:560px"><h3 id="ab-t">Abertura do caixa · ${esc(nomeDiaCx(id))}</h3>
      <p class="lead">Sai sozinha no grupo CAIXA às ${h}h, com o valor que ficou na gaveta no último fechamento. À noite, a mensagem do fechamento confere se o troco inicial lançado no Linx bateu.</p>
      <div id="cxw-st">${cxwStatus(id, "abertura")}</div>
      <textarea id="ab-tx" class="rs-tx" rows="6" readonly>${esc(tx)}</textarea>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button><button class="btn" type="button" id="ab-copiar">Copiar</button><button class="btn primary" type="button" id="ab-enviar">📲 Enviar no grupo</button></div></div>`;
    document.body.appendChild(div);
    $("#ab-copiar").addEventListener("click", (ev2) => copiarDe($("#ab-tx"), ev2.currentTarget));
    $("#ab-enviar").addEventListener("click", (ev2) => cxwBotaoEnviar(ev2.currentTarget, id, "abertura", $("#ab-tx").value));
  }
  // janela "Abrir o caixa": conta a gaveta, compara com o último fechamento e manda no grupo
  async function abrirAbertura(refazer) {
    fecharModal();
    const id = turnoHojeCal();
    await garantirTurno(id);
    cxwCarregar(true).then(() => {
      const st = $("#cxw-st");
      if (st) st.innerHTML = cxwStatus(id, "abertura");
    });
    const t = S.turnos[id];
    const a = ((t && t.entradas) || {}).abertura;
    const f = ultimoFech(id);
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    if (a && !refazer) {
      const tx = textoAbertura(id);
      div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="ab-t" style="max-width:560px"><h3 id="ab-t">Caixa aberto · ${esc(nomeDiaCx(id))}</h3>
        <div id="cxw-st">${cxwStatus(id, "abertura")}</div>
        <textarea id="ab-tx" class="rs-tx" rows="7" readonly>${esc(tx)}</textarea>
        <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button><button class="btn" type="button" id="ab-refazer">Contar de novo</button><button class="btn" type="button" id="ab-copiar">Copiar</button><button class="btn primary" type="button" id="ab-enviar">📲 Enviar no grupo</button></div></div>`;
      document.body.appendChild(div);
      $("#ab-copiar").addEventListener("click", (ev) => copiarDe($("#ab-tx"), ev.currentTarget));
      $("#ab-enviar").addEventListener("click", (ev) => cxwBotaoEnviar(ev.currentTarget, id, "abertura", $("#ab-tx").value));
      $("#ab-refazer").addEventListener("click", () => abrirAbertura(true));
      return;
    }
    const fechTx = f
      ? `<p class="lead">O caixa fechou <b>${esc(nomeDiaCx(f.id))}</b> com <b>${brl(f.contado)}</b> na gaveta${f.por ? ` (${esc(f.por)})` : ""}.</p>`
      : '<p class="lead">Não achei no site o fechamento anterior. Conte a gaveta mesmo assim.</p>';
    div.innerHTML = `<form class="modal-box" id="f-abertura" role="dialog" aria-modal="true" aria-labelledby="ab-t" style="max-width:520px" autocomplete="off"><h3 id="ab-t">Abrir o caixa · ${esc(nomeDiaCx(id))}</h3>
      ${fechTx}
      <div class="field"><label for="ab-val">Quanto tem de dinheiro na gaveta agora?</label><input class="money" inputmode="decimal" id="ab-val" placeholder="R$" required></div>
      <div class="field"><label for="ab-obs">Observação (se não bater)</label><input id="ab-obs" maxlength="200" placeholder="Opcional"></div>
      <p class="foot">Responsável: <b>${esc((S.usuario && S.usuario.nome) || "")}</b>. Ao confirmar, a mensagem vai para o grupo do caixa.</p>
      <p class="cxw-st erro" id="ab-erro" hidden></p>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="submit">Abrir o caixa</button></div></form>`;
    document.body.appendChild(div);
    $("#ab-val").focus();
    $("#f-abertura").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const v = parseMoney($("#ab-val").value);
      const er = $("#ab-erro");
      if (v == null || v < 0) {
        er.hidden = false;
        er.textContent = "Digite o valor contado (ex.: 1.797,98).";
        return;
      }
      const obs = $("#ab-obs").value.trim();
      if (f && Math.abs(v - f.contado) > (S.cfg.tol || 0) && obs.length < 5) {
        er.hidden = false;
        er.textContent = `Não bateu com o fechamento (${cxDif(r2(v - f.contado))}). Conte de novo ou escreva uma observação.`;
        $("#ab-obs").focus();
        return;
      }
      const ab = { contado: v, fonte: "pessoa", hora: "", por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString(), fechou: f ? { id: f.id, contado: f.contado, por: f.por } : null };
      if (obs) ab.obs = obs.slice(0, 200);
      const mud = [[["abertura"], ab]];
      const g = (S.turnos[id].entradas || {}).gaveta || {};
      // o troco do dia é o que foi contado na abertura (o Linx/robô ainda confere com o suprimento)
      if (g.saldoInicial == null || refazer) mud.push([["gaveta", "saldoInicial"], v]);
      setEntradas(id, mud);
      fecharModal();
      abrirAbertura(false);
      try {
        await cxwCarregar(true);
        const r = await cxwEnviar(id, "abertura", textoAbertura(id), !refazer);
        msg(r.ja ? "Caixa aberto. A abertura de hoje já tinha sido enviada no grupo: use Enviar no grupo para mandar de novo." : "📲 Caixa aberto e mensagem enviada no grupo do caixa.", "ok");
      } catch (e) {
        msg(`Caixa aberto, mas a mensagem não foi para o grupo (${esc(e.message)}). Use Copiar e cole no grupo.`, "");
      }
      const st = $("#cxw-st");
      if (st) st.innerHTML = cxwStatus(id, "abertura");
    });
  }
  // v2026.12.17c: faixa visível na tela inicial (equipe e admin) com o grupo do WhatsApp e o que já foi enviado hoje
  // v2026.12.17d: o grupo é sempre o CAIXA (o site acha sozinho). A faixa só aparece quando há problema.
  function htmlCxwFaixa() {
    const w = S.cxw;
    const ic = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1.3-3.9A8 8 0 1 1 8 19z" /><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .8a4 4 0 0 1-1.8-1.8l.8-1-1-2z" /></svg>';
    let txt = "";
    if (w && !w.ligado) txt = "<b>O WhatsApp do caixa não está configurado</b><small>A abertura e o fechamento não vão sozinhos. Use Copiar e cole no grupo CAIXA.</small>";
    else if (w && !w.grupo) txt = "<b>Não achei o grupo CAIXA no WhatsApp</b><small>O número que envia as mensagens precisa estar dentro do grupo CAIXA. Enquanto isso, use Copiar e cole no grupo.</small>";
    return txt ? `<div class="cxw-faixa alerta"><span class="cxw-ic">${ic}</span><span class="cxw-tx">${txt}</span></div>` : '<div class="cxw-faixa" hidden></div>';
  }
  function pintaCxwFaixa() {
    document.querySelectorAll(".cxw-faixa").forEach((el) => (el.outerHTML = htmlCxwFaixa()));
  }
  // ajustes (admin): escolher o grupo do caixa e testar
  function htmlCxwCfg() {
    const w = S.cxw;
    const g = w && w.grupo;
    return `<section class="sec" style="width:100%" id="sec-cxw"><h3>WhatsApp do caixa · abertura e fechamento</h3>
      <p class="lead">A abertura e a mensagem do fechamento vão sozinhas para o grupo CAIXA (uma vez por dia). Nas janelas também tem <b>Enviar no grupo</b> e <b>Copiar</b>.</p>
      <p class="foot">${!w ? "Carregando…" : !w.ligado ? "⚠️ Falta configurar a Green API no Cloudflare (GREEN_ID_INSTANCE e GREEN_TOKEN)." : g ? `Grupo: <b>${esc(g.nome || "CAIXA")}</b> ✓` : "⚠️ Não achei o grupo CAIXA: o número da Green API precisa estar no grupo."}</p>
      ${g ? '<div class="actions"><button class="btn small" type="button" data-cxw="teste">Enviar teste</button></div>' : ""}</section>`;
  }
  async function cliqueCxw(b) {
    const a = b.dataset.cxw;
    const box = $("#cxw-lista");
    if (a === "grupos") {
      box.innerHTML = '<p class="foot">Procurando os grupos…</p>';
      try {
        const r = await api("GET", "/api/caixa-whats/grupos");
        box.innerHTML = r.grupos.length
          ? `<ul class="cxw-grupos">${r.grupos.map((g) => `<li><button class="btn ${/caixa/i.test(g.nome) ? "primary" : ""}" type="button" data-cxw="escolher" data-id="${esc(g.id)}" data-nome="${esc(g.nome)}">${esc(g.nome)}</button></li>`).join("")}</ul>`
          : '<p class="foot">Nenhum grupo encontrado. O número da Green API está em algum grupo?</p>';
      } catch (e) {
        box.innerHTML = `<p class="foot">⚠️ ${esc(e.message)}</p>`;
      }
    } else if (a === "escolher") {
      try {
        await api("POST", "/api/caixa-whats/grupo", { id: b.dataset.id, nome: b.dataset.nome });
        if ($("#cg-t")) fecharModal();
        await cxwCarregar(true);
        cxwAutoFechamento();
        const sec = $("#sec-cxw");
        if (sec) sec.outerHTML = htmlCxwCfg();
        msg(`Grupo do caixa: ${esc(b.dataset.nome)}.`, "ok");
      } catch (e) {
        msg(esc(e.message), "");
      }
    } else if (a === "teste") {
      b.disabled = true;
      try {
        await api("POST", "/api/caixa-whats/enviar", { tipo: "teste", texto: "✅ Teste do site da Sertão Beer: a abertura e o fechamento do caixa vão chegar aqui." });
        b.textContent = "Teste enviado ✓";
      } catch (e) {
        b.textContent = "Não foi: " + e.message;
      }
      b.disabled = false;
    }
  }
  document.head.insertAdjacentHTML("beforeend", '<style id="cxw-css">.cxw-st{margin:.4rem 0;font-size:.92rem}.cxw-st.ok{color:#1f7a3a;font-weight:600}.cxw-st.erro{color:#b42318;font-weight:600}.cxw-grupos{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:.5rem}.cxw-faixa[hidden]{display:none!important}.cxw-faixa{display:flex;align-items:center;gap:14px;margin:0;padding:14px 18px;border:1px solid #e7e5df;border-radius:18px;background:#fff}.cxw-faixa.ok{border-color:#bfe3c9;background:#f1faf3}.cxw-faixa.alerta{border-color:#ffcc00;background:#fff8d6}.cxw-ic{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:#25d366;color:#fff}.cxw-ic svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.cxw-tx{flex:1;display:flex;flex-direction:column;gap:2px;min-width:0}.cxw-tx small{color:#555}.cxw-bts{display:flex;gap:8px;flex-wrap:wrap}@media (max-width:600px){.cxw-faixa{flex-wrap:wrap}.cxw-bts{width:100%}}</style>');
  function textoResumo(id) {
    const t = S.turnos[id];
    const c = calc(t);
    const L = dLabel(id);
    const WD = { dom: "Domingo", seg: "Segunda", ter: "Terça", qua: "Quarta", qui: "Quinta", sex: "Sexta", "sáb": "Sábado" };
    const nIf = (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
    const v = vendasDia(c);
    const tol = S.cfg.tol || 0;
    const l = [];
    const e = t.entradas || {};
    const f = gavetaFech(id);
    const por = f ? f.por : (e.caixaFechadoPor && e.caixaFechadoPor.por) || "";
    const achados = motivosObs(t, c);
    // v2026.12.18c: blocos fixos (GAVETA, FATURAMENTO, CONFERÊNCIA, SANGRIAS), 1 informação por linha
    const linhaDif = (nome, bruto, baixa, extra, k) => {
      if (bruto == null) return l.push(`⏳ ${nome}: não conferido`);
      if (Math.abs(bruto) <= tol) return l.push(`✅ ${nome}: bateu`);
      const tx = `${bruto > 0 ? "sobra" : "falta"} de ${brl(Math.abs(bruto))}`;
      if (baixa) {
        const mot = String(baixa.motivo || baixa.desc || "").trim();
        let curto = "";
        if (/^Motivo achado pelo site:/i.test(mot)) curto = (resumoMotivoMsg(mot, 1)[0] || "").replace(/^\s*•\s*/, "").replace(/:\s*[+−-]\s*R\$\s?[\d.,]+$/, "");
        else curto = mot;
        curto = curto.replace(/\s*\([^()]*\)/g, "").replace(/^Todo o /, "").replace(/\s+/g, " ").trim();
        if (curto.length > 75) curto = curto.slice(0, 73) + "…";
        l.push(`✅ ${nome}: ${tx}`);
        if (curto) l.push(`   ↳ ${curto}`);
      } else {
        const inf = difInformada(t, k, bruto);
        // v2026.12.29x: a causa achada nos dados vai no lugar do "Não sei" e do que foi só palpite
        const ach = achados.find((m) => m.k === k && (m.nivel === "certo" || m.nivel === "provavel"));
        if (ach) {
          l.push(`⚠️ ${nome}: ${tx}`);
          if (!ach.itens.length && ach.txt) l.push("   ↳ Provável: centavos passados a mais ou a menos na maquininha");
          ach.itens.slice(0, 2).forEach((i) => l.push(`   ↳ ${ach.nivel === "provavel" ? "Provável: " : ""}${i.tit}${i.lin[0] ? ` (${i.lin[0]})` : ""}`));
          return;
        }
        l.push(`⚠️ ${nome}: ${tx} (${inf ? "administrador vai conferir" : "em verificação"})`);
        if (inf) l.push(inf.mot === "Não sei" ? "   ↳ Motivo ainda não identificado" : `   ↳ Informado: ${inf.mot}`);
        else if (extra) l.push(...extra.slice(0, 2).map((x) => "   ↳ " + String(x).replace(/^\s*•\s*/, "")));
      }
    };
    const { de, ate } = semanaAte(id);
    const ids = Object.keys(S.turnos).filter((k) => k.slice(2) >= de && k.slice(2) <= ate).sort();
    const dia = somaSangrias([id]);
    const sem = somaSangrias(ids);
    const dd = (x) => x.split("-").reverse().slice(0, 2).join("/");
    const brlC = (x) => brl(x).replace(/,00$/, "");
    const cats = (r) =>
      CAT_SAIDA.filter(([k]) => k !== "recolhimento" && r.cats[k])
        .sort((a, b) => r.cats[b[0]] - r.cats[a[0]])
        .map(([k]) => `${curtoCat(k)} ${brlC(r.cats[k])}`);
    const detSang = (r) => [...(r.dep > 0 ? [`Cofre ${brlC(r.dep)}`] : []), ...cats(r), ...(r.semDest > 0 ? [`⚠️ sem destino ${brlC(r.semDest)}`] : [])];
    l.push("🔒 *FECHAMENTO DO CAIXA*");
    l.push(`📅 ${WD[L.wd] || L.wd}, ${L.curto}${por ? ` · 👤 ${por}` : ""}`);
    l.push(...linhasGavetaFech(id));
    l.push("", `💰 *FATURAMENTO: ${brl(v.total)}*`);
    l.push(`• Zé: ${brl(c.tot.total)} (${c.tot.n} pedidos)`);
    l.push(`• iFood: ${brl(c.iT.total)} (${nIf} pedidos)`);
    l.push(`• Loja: ${v.temLinx ? brl(v.balcao) : "falta o Linx"}`);
    l.push("", "🧾 *CONFERÊNCIA*");
    linhaDif("Gaveta", c.gDifBruto, c.gBaixa, null, "gaveta");
    linhaDif("Maquininhas", c.balMaqDifBruto, c.maqBaixa, null, "maq");
    const aLx = analisarLinx(t);
    const pistas = aLx && aLx.motivos.length ? aLx.motivos.slice(0, 2).map((m) => m.txt) : null;
    linhaDif("Zé", c.zeDifBruto, c.zeBaixa, pistas, "ze");
    l.push("", "💸 *SANGRIAS*");
    const dDia = detSang(dia);
    l.push(`• Hoje: ${brl(dia.total)}${dDia.length ? ` (${dDia.length === 1 ? dDia[0].replace(/ R\$.*$/, "") : dDia.join(" · ")})` : ""}`);
    const dSem = detSang(sem);
    l.push(`• Semana ${dd(de)} a ${dd(ate)}: ${brl(sem.total)}`);
    if (dSem.length) l.push(`   ${dSem.join(" · ")}`);
    return l.join("\n");
  }
  // resumo da semana (segunda até o dia escolhido): totais, dia a dia, caixa e sangrias
  function textoResumoSemana(id) {
    const { de, ate } = semanaAte(id);
    const ids = Object.keys(S.turnos).filter((k) => k.slice(2) >= de && k.slice(2) <= ate).sort();
    const tol = S.cfg.tol || 0;
    const fmt = (x) => x.split("-").reverse().slice(0, 2).join("/");
    let nZe = 0,
      nIf = 0,
      ze = 0,
      ifd = 0,
      loja = 0,
      total = 0,
      semLinx = 0,
      bateu = 0,
      conferidos = 0;
    const dias = [],
      pend = [];
    for (const k of ids) {
      const t = S.turnos[k];
      const c = calc(t);
      const v = vendasDia(c);
      const L = dLabel(k);
      nZe += c.tot.n;
      nIf += (t.ifoodPedidos || []).filter((p) => !p.cancel).length;
      ze += c.tot.total;
      ifd += c.iT.total;
      total += v.total;
      if (v.temLinx) loja += v.balcao;
      else if (c.tot.n || c.iT.total) semLinx++;
      const difs = [
        ["Gaveta", c.gDif],
        ["Maquininhas", c.balMaqDif],
        ["Zé × Linx", c.zeDif],
      ];
      const abertas = difs.filter(([, d]) => d != null && Math.abs(d) > tol);
      const aberto = t.status !== "fechado"; // turno não fechado não conta como diferença
      const conf = !aberto && v.temLinx && c.gDif != null;
      let st;
      if (aberto) st = "⏳ em aberto (turno não fechado)";
      else if (!v.temLinx) st = "⏳ falta o fechamento do Linx";
      else if (abertas.length) st = "⚠️ " + abertas.map(([n, d]) => `${n} ${d > 0 ? "+" : "−"}${brl(Math.abs(d))}`).join(" · ");
      else if (!conf) st = "⏳ falta contar a gaveta";
      else st = "✅ caixa bateu";
      if (conf) conferidos++;
      if (conf && !abertas.length) bateu++;
      if (!aberto) abertas.forEach(([n, d]) => pend.push(`   • ${L.wd} ${L.curto}: ${n} ${d > 0 ? "sobra" : "falta"} de ${brl(Math.abs(d))}`));
      if (!c.tot.n && !c.iT.total && !v.temLinx && !c.saidas.length) continue;
      dias.push(`• ${L.wd} ${L.curto}: ${brl(v.total)} · ${c.tot.n} Zé${(t.ifoodPedidos || []).length ? " · " + (t.ifoodPedidos || []).filter((p) => !p.cancel).length + " iFood" : ""} · ${st}`);
    }
    const sg = somaSangrias(ids);
    const nDias = dias.length || 1;
    const cats = CAT_SAIDA.filter(([k]) => k !== "recolhimento" && sg.cats[k])
      .map(([k]) => `   • ${curtoCat(k)}: ${brl(sg.cats[k])}`)
      .join("\n");
    const l = [];
    l.push(`📆 *Resumo da semana — ${fmt(de)} a ${fmt(ate)}/${ate.slice(0, 4)}*`, "");
    l.push("📦 *Pedidos*");
    l.push(`🛵 Zé Delivery: ${nZe}`);
    l.push(`🍔 iFood: ${nIf}`);
    l.push("", "💰 *Faturamento*");
    l.push(`🛵 Zé Delivery: ${brl(r2(ze))}`);
    l.push(`🍔 iFood: ${brl(r2(ifd))}`);
    l.push(`🏪 Loja: ${brl(r2(loja))}${semLinx ? ` (${semLinx} ${semLinx === 1 ? "dia" : "dias"} sem o fechamento do Linx)` : ""}`);
    l.push(`📊 *Total: ${brl(r2(total))}* · média de ${brl(r2(total / nDias))} por dia`);
    l.push("", "📅 *Dia a dia*");
    l.push(dias.length ? dias.join("\n") : "Nenhum movimento lançado.");
    l.push("", "🧾 *Caixa*");
    l.push(`✅ Dias que bateram: ${bateu} de ${conferidos} conferidos`);
    if (pend.length) l.push("⚠️ Dias fechados com diferença:", pend.join("\n"));
    else l.push("Nenhum dia fechado com diferença.");
    l.push("", `💸 *Sangrias da semana: ${brl(sg.total)}*`);
    l.push(`🏦 Depósito (cofre): ${brl(sg.dep)}`);
    l.push(`🧾 Despesas: ${brl(sg.desp)}`);
    if (cats) l.push(cats);
    if (sg.semDest > 0) l.push(`⚠️ Sangria sem destino: ${brl(sg.semDest)}`);
    return l.join("\n");
  }
  // mostra o resumo completo do dia (pedidos, faturamento, caixa e sangrias) e copia com um clique
  function copiarResumo(id, semana) {
    if (!id || !S.turnos[id]) return;
    const tx = semana ? textoResumoSemana(id) : textoResumo(id);
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="rs-t" style="max-width:620px"><h3 id="rs-t">Resumo ${semana ? "da semana" : "do dia"} para o WhatsApp</h3><p class="foot">Pedidos, faturamento, caixa e sangrias${semana ? " da semana, dia a dia" : " do dia e da semana"}. Clique em <b>Copiar</b> e cole no grupo (Ctrl+V).</p>${semana ? "" : `<div id="cxw-st">${cxwStatus(id, "fechamento")}</div>`}<textarea id="rs-tx" class="rs-tx" rows="22" readonly>${esc(tx)}</textarea><div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button><button class="btn ${semana ? "primary" : ""}" type="button" id="rs-copiar">Copiar</button>${semana ? "" : '<button class="btn primary" type="button" id="rs-enviar">📲 Enviar no grupo</button>'}</div></div>`;
    document.body.appendChild(div);
    if (!semana) {
      $("#rs-enviar").addEventListener("click", (ev) => cxwBotaoEnviar(ev.currentTarget, id, "fechamento", $("#rs-tx").value));
      cxwCarregar(true).then(() => {
        const st = $("#cxw-st");
        if (st) st.innerHTML = cxwStatus(id, "fechamento");
      });
    }
    $("#rs-copiar").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      const el = $("#rs-tx");
      let ok = false;
      try {
        await navigator.clipboard.writeText(el.value);
        ok = true;
      } catch (e) {
        el.select();
        try {
          ok = document.execCommand("copy");
        } catch (e2) {}
      }
      b.textContent = ok ? "Copiado ✓" : "Selecione e copie (Ctrl+C)";
      if (!ok) el.select();
    });
  }
  const CAT_SAIDA = [
    ["recolhimento", "Depósito · guardar no cofre ou levar ao banco"],
    ["motoboys", "Pagamento de motoboys"],
    ["funcionario", "Pagamento de funcionário"],
    ["ajudante", "Diária de ajudante"],
    ["metas", "Metas / bonificação"],
    ["vale", "Vale / adiantamento de funcionário"],
    ["compra", "Compra para a loja (água, material, fornecedor…)"],
    ["outros", "Outra despesa"],
  ];
  const BAIXA = {
    ze: { bruto: "zeDifBruto", b: "zeBaixa", ex: "Ex.: venda lançada como Zé no Linx por engano" },
    maq: { bruto: "balMaqDifBruto", b: "maqBaixa", ex: "Ex.: desconto dado na maquininha" },
    gaveta: { bruto: "gDifBruto", b: "gBaixa", ex: "Ex.: troco dado a mais, recontado" },
  };
  function htmlBaixa(k, c, dis) {
    const adm = S.usuario && S.usuario.admin && !dis;
    const b = c[BAIXA[k].b];
    const bruto = c[BAIXA[k].bruto];
    if (b)
      return `<span class="baixa">Baixa da ${b.valor < 0 ? "falta" : "sobra"} de <b>${brl(Math.abs(b.valor))}</b>${b.motivo ? ` · ${esc(b.motivo)}` : ""}${b.por ? ` · ${esc(b.por)}` : ""}</span>${adm ? `<button class="btn small" type="button" data-act="baixa-desfazer" data-k="${k}">Desfazer baixa</button>` : ""}`;
    if (!adm || bruto == null || Math.abs(bruto) <= (S.cfg.tol || 0)) return "";
    return `<span class="baixa-form"><textarea id="bx-motivo-${k}" rows="2" maxlength="500" placeholder="Motivo (${esc(BAIXA[k].ex)})"></textarea><button class="btn small" type="button" data-act="baixa" data-k="${k}">Dar baixa</button></span>`;
  }
  const detSaida = (x) => [x.desc, x.recebeu].filter(Boolean).join(" · ") || "—";
  const CAT_CURTO = { recolhimento: "Depósito", motoboys: "Motoboys", funcionario: "Funcionários", ajudante: "Ajudante", metas: "Metas / bonificação", vale: "Vales", compra: "Compras", outros: "Outras despesas" };
  const curtoCat = (k) => CAT_CURTO[k] || nomeCat(k);
  const nomeCat = (k) => (CAT_SAIDA.find(([c]) => c === k) || [k, "Outra despesa"])[1];
  function htmlSaidas(c, dis) {
    const l = c.saidas;
    const linhas = l
      .map(
        (x) =>
          `<tr><td>${esc(nomeCat(x.cat))}</td><td>${esc(detSaida(x))}</td><td>${x.doc ? esc(x.doc) : x.foto ? "" : '<span class="d-sob">sem comprovante</span>'}${x.foto ? ` <button class="link" type="button" data-foto="${esc(x.foto)}">foto</button>` : ""}</td><td class="r num">${brl(x.valor)}</td><td class="foot">${esc(x.por || "")}</td><td>${dis ? "" : `<button class="btn small" type="button" data-rm-saida="${esc(x.id)}">Remover</button>`}</td></tr>`,
      )
      .join("");
    const porCat = {};
    for (const x of l) porCat[x.cat] = r2((porCat[x.cat] || 0) + x.valor);
    const recolh = porCat.recolhimento || 0;
    const desp = r2(c.somaSaidas - recolh);
    const form = dis ? "" : htmlFormSaida("sd", "Adicionar saída");
    return `<div class="gaveta saidas">
      ${l.length ? `<div class="tablewrap linha-inteira" style="margin:0"><table><thead><tr><th>Tipo</th><th>Motivo</th><th>Comprovante</th><th class="r">Valor</th><th>Lançou</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div>` : '<p class="foot linha-inteira" style="margin:0">Nenhuma saída lançada neste turno.</p>'}
      ${form}
      <div class="result"><span>Recolhimento: <b>${brl(recolh)}</b></span><span>Despesas pagas: <b>${brl(desp)}</b></span><span>Total lançado: <b>${brl(c.somaSaidas)}</b></span><span>Sangria no Linx: <b>${brl(c.g.sangria)}</b></span><span>Sem destino: <b class="${dcls(c.semDestino == null ? null : -c.semDestino)}">${c.semDestino == null ? "—" : Math.abs(c.semDestino) <= (S.cfg.tol || 0) ? "OK" : brl(c.semDestino)}</b></span></div>
    </div>`;
  }
  // ---------- dados trazidos pelo robô do Linx (entradas.linx) ----------
  function quandoLinx(lx) {
    const d = new Date(String(lx.lidoEm || "").replace(" ", "T"));
    return isNaN(d) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  function htmlLinxFechamento(e) {
    const lx = e && e.linx;
    if (!lx) return "";
    const bal = e.balcao || {},
      v = bal.vendas || {},
      g = e.gaveta || {};
    const nomes = { din: "Dinheiro", deb: "Débito", cre: "Crédito", pix: "Pix", vale: "Vale", pixconta: "Pix na conta", fiado: "Fiado" };
    const dif = [];
    for (const [k, val] of Object.entries(lx.formas || {})) if (v[k] != null && Math.abs(v[k] - val) > 0.009) dif.push(`${nomes[k] || k}: digitado ${brl(v[k])}, Linx ${brl(val)}`);
    if (lx.ze != null && bal.ze != null && Math.abs(bal.ze - lx.ze) > 0.009) dif.push(`Zé Delivery: digitado ${brl(bal.ze)}, Linx ${brl(lx.ze)}`);
    if (lx.sangria != null && g.sangria != null && Math.abs(g.sangria - lx.sangria) > 0.009) dif.push(`Sangria: digitado ${brl(g.sangria)}, Linx ${brl(lx.sangria)}`);
    if (lx.suprimento != null && g.saldoInicial != null && Math.abs(g.saldoInicial - lx.suprimento) > 0.009) dif.push(`Troco inicial: digitado ${brl(g.saldoInicial)}, Linx (suprimento) ${brl(lx.suprimento)}`);
    const ops = (lx.operadores || []).map((o) => `${esc(o.operador)} (${esc(o.entrada)} → ${esc(o.saida)})`).join(", ");
    return `<p class="auto-tag">🤖 Lido no Linx pelo robô em ${quandoLinx(lx)}: recebido ${brl(lx.recebido)}${lx.pixCalculado ? " · Pix calculado (recebido menos as outras formas)" : ""}${ops ? ` · turno: ${ops}` : ""}. Os campos vazios foram preenchidos sozinhos; dá para corrigir à mão.</p>${
      dif.length ? `<div class="alert">⚠️ Diferente do Linx: ${dif.map(esc).join(" · ")}</div>` : ""
    }${(lx.alteracoes || []).length ? `<div class="alert info">Trocas de forma de pagamento no Linx: ${lx.alteracoes.map(esc).join(" · ")}</div>` : ""}`;
  }
  // sugestão de tipo pelo histórico: o tipo que mais vezes foi usado para esse mesmo valor
  function tipoSugerido(valor) {
    const cont = {};
    const alvo = Math.round((valor || 0) * 100);
    for (const t of Object.values(S.turnos || {}))
      for (const x of ((t.entradas || {}).saidas || []))
        if (Math.round((x.valor || 0) * 100) === alvo && x.cat) cont[x.cat] = (cont[x.cat] || 0) + 1;
    const top = Object.entries(cont).sort((a, b) => b[1] - a[1])[0];
    return top ? top[0] : "";
  }
  // uma sangria do Linx pode ter mais de uma finalidade (ex.: 3 motoboys + 1 ajudante na mesma sangria):
  // cada parte é lançada com o nº da sangria; a linha só fica completa quando as partes somam o valor do Linx
  // tipo da sangria pelo que o operador escreveu em "Observações" no Linx
  function tipoPorObs(obs) {
    const t = String(obs || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!t.trim()) return "";
    const R = [
      ["motoboys", /moto ?boy|motoqueiro|entregador|entrega/],
      ["recolhimento", /deposito|cofre|banco|recolh/],
      ["vale", /\bvale\b|adiant/],
      ["ajudante", /diaria|ajudante/],
      ["metas", /\bmeta|bonifica|bonus|premio/],
      ["funcionario", /salario|funcionari|folha|pagamento d[oa] /],
      ["compra", /compra|agua|gelo|material|limpeza|fornecedor|mercado|\bgas\b|sacola|copo|carvao|papel|lanche|consumo/],
    ];
    for (const [k, re] of R) if (re.test(t)) return k;
    return "outros";
  }
  function htmlLinxSangrias(e, saidas, fechado, tid) {
    const lx = e && e.linx;
    if (!lx || !(lx.sangrias || []).length) return "";
    const nomeCat = (k) => (CAT_SAIDA.find(([c]) => c === k) || [, k])[1];
    const usadas = new Set();
    const linhas = lx.sangrias
      .map((s, n) => {
        const doc = String(s.doc || "").trim();
        let partes = saidas.map((x, j) => [x, j]).filter(([x, j]) => !usadas.has(j) && doc && String(x.doc || "").trim() === doc);
        if (!partes.length) {
          const j = saidas.findIndex((x, k) => !usadas.has(k) && !String(x.doc || "").trim() && Math.round((x.valor || 0) * 100) === Math.round((s.valor || 0) * 100));
          if (j >= 0) partes = [[saidas[j], j]];
        }
        partes.forEach(([, j]) => usadas.add(j));
        const lancado = Math.round(partes.reduce((a, [x]) => a + (x.valor || 0), 0) * 100) / 100;
        const falta = Math.round(((s.valor || 0) - lancado) * 100) / 100;
        const feitas = partes.map(([x]) => `<div><span class="d-ok">✓ ${esc(nomeCat(x.cat))}</span> ${brl(x.valor)}${x.desc ? ` · ${esc(x.desc)}` : ""}</div>`).join("");
        const ini = `<td>${esc(s.quando)}</td><td>${esc(s.operador)}</td><td>${esc(doc)}</td><td class="r num">${brl(s.valor)}</td>`;
        if (falta <= 0.009) return `<tr>${ini}<td colspan="4">${feitas}</td></tr>`;
        if (fechado) return `<tr>${ini}<td colspan="4">${feitas}<span class="d-bad">falta explicar ${brl(falta)}</span></td></tr>`;
        const pre = "lx" + n;
        const porObs = tipoPorObs(s.obs);
        const sug = porObs || tipoSugerido(falta);
        const opts = `<option value="">Escolha…</option>` + CAT_SAIDA.map(([k, nm]) => `<option value="${k}"${k === sug ? " selected" : ""}>${esc(nm)}</option>`).join("");
        return `<tr>${ini}<td colspan="4">${feitas}${partes.length ? `<small class="d-bad" style="display:block;margin:4px 0">Falta lançar ${brl(falta)} desta sangria</small>` : ""}
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <select id="${pre}-cat" aria-label="Tipo" style="min-width:170px;flex:1">${opts}</select>
            <input class="money" inputmode="decimal" id="${pre}-valor" value="${fmtIn(falta)}" aria-label="Valor desta parte" style="width:110px">
            <input id="${pre}-desc" maxlength="300" placeholder="Motivo (opcional)" aria-label="Motivo" style="min-width:150px;flex:2" value="${esc(s.obs || "")}">
            <input type="hidden" id="${pre}-doc" value="${esc(doc)}">
            <button class="btn small primary" type="button" data-act="linx-lancar" data-pre="${pre}" data-falta="${falta}"${tid ? ` data-t="${tid}"` : ""}>Lançar</button>
          </div>${porObs ? `<small class="foot" style="display:block;margin-top:2px">Tipo e motivo vieram do Linx – confira e aperte Lançar.</small>` : sug ? `<small class="foot" style="display:block;margin-top:2px">Tipo sugerido pelo histórico desse valor – confira antes de lançar.</small>` : ""}</td></tr>`;
      })
      .join("");
    const pend = (linhas.match(/data-act="linx-lancar"/g) || []).length;
    const todas = pend > 1 ? `<div class="actions" style="justify-content:flex-start;margin:0 0 8px"><button class="btn primary" type="button" data-act="linx-lancar-todas"${tid ? ` data-t="${tid}"` : ""}>Lançar todas (${pend})</button></div>` : "";
    return todas + `<p class="foot" style="margin:0 0 8px">🤖 Sangrias do Linx deste turno, lidas pelo robô em ${quandoLinx(lx)}. Se uma sangria teve mais de uma finalidade (ex.: motoboys e ajudante), diminua o valor, lance a primeira parte e repita com o que faltar.</p><div class="tablewrap"><table><thead><tr><th>Quando</th><th>Operador</th><th>Nº sangria</th><th class="r">Valor</th><th colspan="4">Para que foi</th></tr></thead><tbody>${linhas}</tbody></table></div>`;
  }
  function htmlFormSaida(pre, rotulo) {
    return `<div class="saida-form" data-pre="${pre}">
      <div class="field"><label for="${pre}-cat">Tipo</label><select id="${pre}-cat">${CAT_SAIDA.map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join("")}</select></div>
      <div class="field"><label for="${pre}-valor">Valor</label><input class="money" inputmode="decimal" id="${pre}-valor" placeholder="R$"></div>
      <div class="field"><label for="${pre}-rec">Quem pegou o dinheiro</label><input id="${pre}-rec" maxlength="60" placeholder="Nome da pessoa"></div>
      <div class="field"><label for="${pre}-desc">Motivo <span class="opc">(opcional)</span></label><input id="${pre}-desc" maxlength="300" placeholder="Ex.: pagamento do motoboy Raimundo"></div>
      <div class="field"><label for="${pre}-doc">Nº do comprovante</label><input id="${pre}-doc" maxlength="60" placeholder="Nº da sangria no Linx ou recibo"></div>
      <div class="field"><label for="${pre}-foto">Foto do comprovante <span class="opc">(opcional)</span></label><input type="file" id="${pre}-foto" accept="image/*" capture="environment"></div>
      <div class="field"><label aria-hidden="true">&nbsp;</label><button class="btn primary" type="button" data-act="add-saida" data-pre="${pre}">${rotulo}</button></div>
    </div>`;
  }
  // reduz a foto (lado maior 1280 px, JPEG) para caber no banco
  function reduzirFoto(file) {
    return new Promise((ok, erro) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, 1280 / Math.max(img.width, img.height));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * k);
        cv.height = Math.round(img.height * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        let q = 0.7,
          d = cv.toDataURL("image/jpeg", q);
        while (d.length > 1400000 && q > 0.3) d = cv.toDataURL("image/jpeg", (q -= 0.15));
        ok(d);
      };
      img.onerror = () => erro(new Error("não consegui abrir a foto"));
      img.src = url;
    });
  }
  async function addSaida(pre = "sd", id = S.sel) {
    const el = (k) => $(`#${pre}-${k}`);
    if (!el("cat").value) {
      msg("Escolha para onde foi o dinheiro.");
      return false;
    }
    const valor = parseMoney(el("valor").value);
    const desc = el("desc").value.trim();
    if (!(valor > 0)) {
      msg("Digite o valor da saída.");
      el("valor").focus();
      return false;
    }
    const rec = el("rec") ? el("rec").value.trim().slice(0, 60) : "";
    if (el("rec") && !rec) {
      msg("Digite quem pegou o dinheiro.");
      el("rec").focus();
      return false;
    }
    if (!el("doc").value.trim()) {
      msg("Digite o número do comprovante (nº da sangria no Linx ou do recibo).");
      el("doc").focus();
      return false;
    }
    const t = S.turnos[id];
    if (!t || t.status === "fechado") {
      msg("Esse turno está fechado.");
      return false;
    }
    const item = {
      id: "s" + Date.now().toString(36),
      cat: el("cat").value,
      valor: r2(valor),
      desc: desc.slice(0, 300),
      ...(rec ? { recebeu: rec } : {}),
      doc: el("doc").value.trim().slice(0, 60),
      por: (S.usuario && S.usuario.nome) || "",
      em: new Date().toISOString(),
    };
    const arq = el("foto") && el("foto").files[0];
    const bt = document.querySelector(`[data-act="add-saida"][data-pre="${pre}"]`);
    if (arq) {
      if (bt) {
        bt.disabled = true;
        bt.textContent = "Enviando foto…";
      }
      try {
        const r = await api("POST", "/api/fotos", { turno: id, dados: await reduzirFoto(arq) });
        item.foto = r.id;
      } catch (e) {
        msg("A foto não foi enviada (" + esc(e.message || "erro") + "). A saída foi lançada sem foto.");
      }
    }
    const l = (((S.turnos[id] || {}).entradas || {}).saidas || []).slice();
    l.push(item);
    setEntradas(id, [[["saidas"], l]]);
    if (!arq || item.foto) msg("Saída lançada.", "ok");
    for (const k of ["valor", "rec", "desc", "doc", "foto"]) if (el(k)) el(k).value = "";
    if (bt) {
      bt.disabled = false;
      bt.textContent = pre === "sr" ? "Registrar" : "Adicionar saída";
    }
    return true;
  }
  async function verFoto(fid) {
    let v = $("#foto-ver");
    if (!v) {
      v = document.createElement("div");
      v.id = "foto-ver";
      v.className = "foto-ver";
      v.title = "Clique para fechar";
      document.body.appendChild(v);
    }
    v.innerHTML = '<p class="foot">Carregando foto…</p>';
    v.hidden = false;
    try {
      const r = await api("GET", "/api/fotos/" + encodeURIComponent(fid));
      v.innerHTML = `<img alt="Foto do comprovante" src="${r.dados}">`;
    } catch (e) {
      v.innerHTML = `<p class="foot">Não consegui abrir a foto: ${esc(e.message || "erro")}</p>`;
    }
  }
  function setEntradas(id, lista) {
    const t = (S.turnos[id] = JSON.parse(JSON.stringify(S.turnos[id])));
    t.entradas = t.entradas || {};
    const patch = { entradas: {} };
    for (const [path, val] of lista) {
      let a = t.entradas,
        b = patch.entradas;
      path.forEach((k, i) => {
        if (i === path.length - 1) {
          a[k] = val;
          b[k] = val;
        } else {
          a = a[k] = a[k] && typeof a[k] === "object" ? a[k] : {};
          b = b[k] = b[k] || {};
        }
      });
    }
    render();
    write(id, () => api("PATCH", "/api/turnos/" + id, patch));
  }

  /* ---------- importação ---------- */
  function toDT(d, h) {
    let ds = "";
    if (d instanceof Date)
      ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    else {
      const m = String(d || "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
      if (!m) return null;
      ds = `${m[3]}-${m[2]}-${m[1]}`;
    }
    let hs = "00:00:00";
    if (h instanceof Date) hs = h.toTimeString().slice(0, 8);
    else if (typeof h === "number") {
      const s = Math.round(h * 86400);
      hs = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
        .map((x) => String(x).padStart(2, "0"))
        .join(":");
    } else if (h) {
      const m = String(h).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (m) hs = `${m[1].padStart(2, "0")}:${m[2]}:${m[3] || "00"}`;
    }
    return ds + "T" + hs;
  }
  function turnoDe(dt) {
    const [d, h] = dt.split("T");
    const hh = +h.slice(0, 2);
    if (hh >= S.cfg.corte) return "t-" + d;
    const [y, m, dd] = d.split("-").map(Number);
    const p = new Date(y, m - 1, dd - 1);
    return `t-${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, "0")}-${String(p.getDate()).padStart(2, "0")}`;
  }
  function parseHistorico(rows, hi) {
    const H = rows[hi].map((x) =>
      String(x ?? "")
        .trim()
        .toLowerCase(),
    );
    const ci = (k) => H.findIndex((x) => x.startsWith(k));
    const c = { st: ci("status"), en: ci("entrega"), p: ci("pagamento"), v: ci("valor"), cl: ci("cliente") };
    const dre = /(\d{2})\/(\d{2})\/(\d{4})\s*-\s*(\d{2}):(\d{2})/;
    const out = [];
    let cur = null;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      const a = String(r[0] ?? "").trim();
      if (/^\d{3} ?\d{3} ?\d{3}$/.test(a)) {
        cur = {
          n: a.replace(/\s/g, ""),
          st: String(r[c.st] ?? "").trim(),
          en: String(r[c.en] ?? "").trim(),
          pg: r[c.p],
          v: r[c.v],
          cl: c.cl >= 0 ? String(r[c.cl] ?? "").trim() : "",
          dt: null,
          e: "",
        };
        out.push(cur);
      }
      if (!cur) continue;
      for (const x of r) {
        if (typeof x !== "string") continue;
        const m = x.match(dre);
        if (m && !cur.dt) cur.dt = `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00`;
        if (x.includes("@") && !cur.e) cur.e = x.trim();
      }
    }
    return situacaoPadrao(out.filter((o) => o.dt))
      .map((o) => {
        const v = typeof o.v === "number" ? r2(o.v) : parseMoney(o.v) || 0;
        return { n: o.n, dt: o.dt, e: o.e, p: pgCode(o.pg), s: v, d: 0, f: 0, t: v, st: o.st, en: o.en, cl: o.cl };
      })
      ;
  }
  function parsePlanilha(rows) {
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const r = (rows[i] || []).map((x) =>
        String(x ?? "")
          .trim()
          .toLowerCase(),
      );
      if (r.includes("pedido") && r.some((x) => x.includes("pagamento"))) {
        hi = i;
        break;
      }
    }
    if (hi < 0)
      throw new Error(
        'não achei a linha de cabeçalho com "Pedido" e "Pagamento". Use o relatório de pedidos exportado do portal do Zé.',
      );
    const H = rows[hi].map((x) =>
      String(x ?? "")
        .trim()
        .toLowerCase(),
    );
    const col = (f) => H.findIndex(f);
    if (H.includes("valor") && !H.some((x) => x.startsWith("total"))) return parseHistorico(rows, hi);
    const c = {
      n: col((x) => x === "pedido"),
      d: col((x) => x.startsWith("data")),
      h: col((x) => x.startsWith("hora")),
      st: col((x) => x === "status"),
      e: col((x) => x.includes("entregador") || x.includes("pessoa")),
      p: col((x) => x.includes("pagamento")),
      s: col((x) => x.startsWith("sub")),
      de: col((x) => x.startsWith("desconto")),
      f: col((x) => x.startsWith("frete")),
      t: col((x) => x === "total" || x.startsWith("total")),
      cl: col((x) => x.includes("cliente")),
    };
    if (c.n < 0 || c.d < 0 || c.t < 0 || c.p < 0)
      throw new Error("faltam colunas obrigatórias (Pedido, Data, Pagamento, Total).");
    const num = (v) => (typeof v === "number" ? v : parseMoney(v) || 0);
    const out = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      const n = r[c.n];
      if (n == null || String(n).trim() === "") continue;
      const st = c.st >= 0 ? String(r[c.st] || "").trim() : "Entregue";
      const dt = toDT(r[c.d], c.h >= 0 ? r[c.h] : null);
      if (!dt) continue;
      out.push({
        n: String(n).replace(/\s/g, ""),
        dt,
        e: c.e >= 0 && r[c.e] ? String(r[c.e]).trim() : "",
        p: pgCode(r[c.p]),
        s: r2(num(r[c.s])),
        d: r2(num(r[c.de])),
        f: r2(num(r[c.f])),
        t: r2(num(r[c.t])),
        st: st || "Entregue",
        cl: c.cl >= 0 && r[c.cl] ? String(r[c.cl]).trim() : "",
      });
    }
    return out;
  }
  async function importar(file) {
    try {
      msg("Lendo " + esc(file.name) + "…", "info");
      const buf = await file.arrayBuffer();
      await comXlsx();
      const wb = XLSX.read(buf, { cellDates: true });
      const ws = wb.Sheets[wb.SheetNames.find((n) => /pedido/i.test(n)) || wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
      const lif = parsePlanilhaIfood(rows);
      if (lif) {
        msg("");
        abrirIfood("", lif, file.name);
        return;
      }
      const st = parseStonePlanilha(rows);
      if (st) {
        msg("");
        abrirStone(st, file.name);
        return;
      }
      const ped = parsePlanilha(rows);
      if (!ped.length) throw new Error("o arquivo não tem pedidos.");
      await gravarPedidos(ped, file.name);
    } catch (err) {
      msg("Não consegui importar: " + esc(err.message || err));
    }
  }
  async function gravarPedidos(ped, origem, doRobo) {
    {
      const file = { name: origem };
      const grupos = {};
      for (const p of ped) (grupos[turnoDe(p.dt)] = grupos[turnoDe(p.dt)] || []).push(p);
      const agora = new Date().toISOString();
      let novos = 0,
        atual = 0,
        fechados = [];
      const saiu = [],
        saiuFechado = [];
      const nomeP = (p) => `${nfPed(p.n)}${p.cl ? " (" + p.cl + ")" : ""}, ${brl(p.t)}`;
      for (const [id, lista] of Object.entries(grupos)) {
        const ex = S.turnos[id];
        if (ex && ex.status === "fechado") {
          // turno fechado: não entra pedido novo, mas pedido que deixou de ser "Entregue"
          // (cancelado, expirado...) sai da conta mesmo assim, só mudando a situação dele
          fechados.push(dLabel(id).curto);
          const velhos = new Map((ex.pedidos || []).map((p) => [p.n, p]));
          let mudou = false;
          lista.forEach((p) => {
            const o = velhos.get(p.n);
            if (o && entregue(o) && !entregue(p)) {
              velhos.set(p.n, Object.assign({}, o, { st: p.st }));
              saiuFechado.push(`${nomeP(p)}: ${p.st || "não entregue"} · turno ${dLabel(id).curto}`);
              mudou = true;
            }
          });
          if (mudou) {
            const pedidos = [...velhos.values()].sort((a, b) => (a.dt < b.dt ? -1 : 1));
            S.turnos[id] = Object.assign({}, ex, { pedidos, importadoEm: agora });
            await write(id, () => api("PATCH", "/api/turnos/" + id, { pedidos, importadoEm: agora }));
          }
          continue;
        }
        const mapa = new Map(((ex && ex.pedidos) || []).map((p) => [p.n, p]));
        lista.forEach((p) => {
          const old = mapa.get(p.n);
          if (old && old.ea && !p.e) Object.assign(p, { e: old.e, en: old.en, ea: true });
          if (old && old.x) p.x = old.x;
          if (old && entregue(old) && !entregue(p)) saiu.push(`${nomeP(p)}: ${p.st || "cancelado"}`);
          mapa.set(p.n, p);
        });
        const pedidos = [...mapa.values()].sort((a, b) => (a.dt < b.dt ? -1 : 1));
        if (ex) {
          atual++;
          S.turnos[id] = Object.assign({}, ex, { pedidos, arquivo: file.name, importadoEm: agora });
          await write(id, () =>
            api("PATCH", "/api/turnos/" + id, { pedidos, arquivo: file.name, importadoEm: agora }),
          );
        } else {
          novos++;
          const body = {
            data: id.slice(2),
            pedidos,
            arquivo: file.name,
            importadoEm: agora,
            status: "aberto",
            entradas: { entregadores: {}, gaveta: {} },
          };
          S.turnos[id] = body;
          await write(id, () => api("PUT", "/api/turnos/" + id, body));
        }
      }
      const ids = Object.keys(grupos).sort();
      // importação automática do robô (ao entrar) só troca o turno da tela se trouxe um turno mais novo
      if (!(doRobo && S.sel && S.sel > ids[ids.length - 1])) S.sel = ids[ids.length - 1];
      // pedidos que vieram da fila do robô: marca como feitos (mesmo se o turno já estava fechado), para não pedir de novo
      if (S.roboFila && grupos["t-" + S.roboFila.dia]) {
        api("POST", "/api/robo/descartar", { id: S.roboFila.id }).catch(() => {});
        S.roboFila = null;
      }
      msg(
        `${doRobo ? "🤖 O robô importou sozinho os pedidos do Zé. " : ""}${ped.length} pedidos importados: ${novos} turno(s) novo(s), ${atual} atualizado(s).${fechados.length ? " Turno(s) fechado(s): " + fechados.join(", ") + " (pedido novo não entra; só a situação dos pedidos é atualizada)." : ""}` +
          (() => {
            // confirmação visível: quantos pedidos vieram sem "Entregue" e ficaram fora da conta
            const fora = ped.filter((p) => !entregue(p));
            if (!fora.length) return "<br>Todos os pedidos recebidos estão como Entregue.";
            const por = {};
            fora.forEach((p) => {
              const k = String(p.st || "sem situação").split(":")[0].trim();
              por[k] = (por[k] || 0) + 1;
            });
            return `<br><b>${fora.length} pedido(s) não entregue(s) ficaram fora da conta</b> (${Object.entries(por).map(([k, n]) => n + " " + k.toLowerCase()).join(", ")}): ${brl(r2(fora.reduce((t, p) => t + (p.t || 0), 0)))}.`;
          })() +
          (saiu.length ? `<br><b>Cancelado${saiu.length > 1 ? "s" : ""} no Zé, saiu da conta:</b> ${saiu.map(esc).join("; ")}.` : "") +
          (saiuFechado.length ? `<br><b>Turno fechado, mas estes pedidos saíram da conta</b> (não foram entregues): ${saiuFechado.map(esc).join("; ")}. Confira de novo o fechamento desse dia.` : ""),
        saiuFechado.length ? "info" : "ok",
      );
      render();
    }
  }

  // Se a lista traz a situação dos pedidos (algum "Entregue"), pedido que veio SEM situação não entra na conta:
  // é quase sempre cancelado ou expirado cuja situação não foi lida. Só quando a lista inteira não tem
  // situação nenhuma (relatório de entregues) é que a falta de situação vale como "Entregue".
  function situacaoPadrao(lista) {
    const temSituacao = lista.some((o) => /^\s*entregue/i.test(o.st || ""));
    return lista.map((o) => Object.assign(o, { st: o.st && String(o.st).trim() ? o.st : temSituacao ? "Sem situação (confira no portal)" : "Entregue" }));
  }

  /* ---------- colar do portal do Zé ---------- */
  // Lê o texto copiado da página Histórico de pedidos (Ctrl+A, Ctrl+C) e monta os pedidos.
  function parseColado(txt) {
    // O texto pego direto da página (favorito "Enviar ao caixa") às vezes vem com uma linha
    // grudada na outra, como "Valor532 681 568" ou "R$ 73,98869 118 778". Separa antes de ler.
    const DATA = "(?=\\s*\\d{2}\\/\\d{2}\\/\\d{4}\\s*-\\s*\\d{2}:\\d{2})";
    const texto = String(txt || "")
      .replace(/\u00a0/g, " ")
      .replace(new RegExp("(\\d{3} \\d{3} \\d{3})" + DATA, "g"), "\n$1\n")
      .replace(new RegExp("(?<!\\d)(\\d{9})" + DATA, "g"), "\n$1\n")
      .replace(/(R\$\s*[\d.]+,\d{2})(?=\S)/g, "$1\n")
      .replace(/(\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}:\d{2})(?=\S)/g, "$1\n");
    // tira bolinhas, ícones e símbolos do começo da linha (o portal põe um "●" colorido antes da situação)
    const linhas = texto
      .split(/\r?\n|\t/)
      .map((x) => x.replace(/\u00a0/g, " ").replace(/[\u200b-\u200f\ufeff]/g, "").replace(/^[^\p{L}\p{N}]+/u, "").trim())
      .filter(Boolean);
    const conhecidos = [...new Set(Object.values(S.turnos).flatMap((t) => (t.pedidos || []).map((p) => p.e).filter(Boolean)))];
    const reN = /^(\d{3}) ?(\d{3}) ?(\d{3})$/;
    const reD = /^(\d{2})\/(\d{2})\/(\d{4})\s*-\s*(\d{2}):(\d{2})$/;
    const reSt = /^(entregue|cancelado.*|expirado|desconsiderado|em rota.*|aceito|pendente|em separação.*)$/i;
    const reEn = /^(comum|turbo|retirada|agendad[ao])$/i;
    const rePg = /^(online .+|cart[aã]o.*|dinheiro.*|pix.*|pag online.*)$/i;
    const reV = /^R\$\s*([\d.]+,\d{2})$/;
    const out = [];
    let cur = null;
    const fecha = () => {
      if (cur && cur.dt && cur.v != null) out.push(cur);
      cur = null;
    };
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i];
      const mN = l.match(reN);
      if (mN && (reD.test(linhas[i + 1] || "") || reD.test(linhas[i + 2] || ""))) {
        fecha();
        cur = { n: mN[1] + mN[2] + mN[3], dt: null, cl: "", st: "", e: "", en: "", pg: "", v: null };
        continue;
      }
      if (!cur) continue;
      const mD = l.match(reD);
      if (mD && !cur.dt) {
        cur.dt = `${mD[3]}-${mD[2]}-${mD[1]}T${mD[4]}:${mD[5]}:00`;
        continue;
      }
      if (l.includes("@") && !cur.e) {
        cur.e = l.replace(/^\S*\s(?=\S+@)/, "").trim();
        continue;
      }
      if (/cancelad|canceled|cancelled|devolvid|estornad|recusad|rejeitad|n[ãa]o entregue|expirad|desconsiderad/i.test(l) && l.length < 60) {
        cur.st = l;
        continue;
      }
      if (reSt.test(l) && !cur.st) {
        cur.st = l;
        continue;
      }
      if (reEn.test(l) && !cur.en) {
        cur.en = l;
        continue;
      }
      if (rePg.test(l) && !cur.pg) {
        cur.pg = l;
        continue;
      }
      const mV = l.match(reV);
      if (mV && cur.v == null) {
        cur.v = parseMoney(mV[1]);
        continue;
      }
      if (cur.dt && !cur.cl && !cur.st && !/^(pedido|cliente|status|entrega|pagamento|valor)$/i.test(l)) {
        cur.cl = l.slice(0, 60);
        continue;
      }
      // depois do cliente vem a situação do pedido. Qualquer situação que não seja "Entregue"
      // (aguardando, em preparo, a caminho, cancelado...) fica guardada e o pedido NÃO entra na conta
      if (cur.dt && cur.cl && !cur.st && l.length < 60 && !/^(excluir|voltar a contar|sem entregador|retirada na loja|editar|remover|definir entregador|trocar entregador)$/i.test(l)) cur.st = l;
    }
    fecha();
    situacaoPadrao(out);
    return out.map((o) => ({
      n: o.n,
      dt: o.dt,
      e: completaEmail(o.e, conhecidos),
      p: pgCode(o.pg),
      s: r2(o.v),
      d: 0,
      f: 0,
      t: r2(o.v),
      st: o.st || "Entregue",
      en: o.en,
      cl: o.cl,
    }));
  }
  // o portal pode cortar o e-mail com "...": completa com um entregador já conhecido
  function completaEmail(e, conhecidos) {
    if (!e) return "";
    const m = e.match(/^(.*?)(\.\.\.|…)$/);
    if (!m) return e;
    const ach = conhecidos.filter((k) => k.startsWith(m[1]));
    return ach.length === 1 ? ach[0] : m[1];
  }
  function abrirColar() {
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-colar" autocomplete="off" style="max-width:760px">
      <h3>Colar pedidos do portal do Zé</h3>
      <ol class="foot" style="margin:0;padding-left:20px;line-height:1.5">
        <li>No portal do Zé, abra <b>Histórico</b> e filtre as datas do turno.</li>
        <li>Em <b>Itens por página</b>, escolha o maior número.</li>
        <li>Clique na página, aperte <b>Ctrl+A</b> e depois <b>Ctrl+C</b>.</li>
        <li>Clique na caixa abaixo e aperte <b>Ctrl+V</b>. Repita com cada página (pode colar uma embaixo da outra).</li>
      </ol>
      <div class="atalho">
        <p class="foot" style="margin:0"><b>Sem copiar e colar:</b> arraste o botão ao lado para a barra de favoritos do navegador (uma vez só). Depois, na página do Histórico do Zé, é só clicar no favorito <b>Enviar ao caixa</b>: os pedidos chegam aqui sozinhos.</p>
        <a class="btn small" data-atalho href="${esc(atalhoCaixa())}" title="Arraste para a barra de favoritos">Enviar ao caixa</a>
      </div>
      <textarea id="cz-txt" rows="10" style="width:100%" placeholder="Cole aqui o conteúdo da página do Zé"></textarea>
      <p class="foot" id="cz-info">Nenhum pedido encontrado ainda.</p>
      <div class="actions"><button class="btn" type="button" data-act="cancelar-pedido">Cancelar</button><button class="btn primary" type="submit">Importar pedidos</button></div>
    </form>`;
    document.body.appendChild(div);
    $("#cz-txt").focus();
  }
  /* ---------- selos do Zé e do iFood ----------
     O site não desenha as marcas: ele mostra os arquivos oficiais que estiverem na pasta "marcas"
     (ze.svg / ze.png e ifood.svg / ifood.png). Sem os arquivos, mostra só as iniciais. */
  const MARCAS = { ze: { nome: "Zé Delivery", sigla: "Zé" }, ifood: { nome: "iFood", sigla: "iF" } };
  S.marcas = {};
  function carregaMarcas() {
    const exts = ["svg", "png", "webp", "jpg"];
    for (const k of Object.keys(MARCAS)) {
      const tenta = (i) => {
        if (i >= exts.length) {
          S.marcas[k] = null;
          pintaMarcas();
          return;
        }
        const u = `marcas/${k}.${exts[i]}`;
        const im = new Image();
        im.onload = () => {
          S.marcas[k] = u;
          pintaMarcas();
        };
        im.onerror = () => tenta(i + 1);
        im.src = u;
      };
      tenta(0);
    }
  }
  const selo = (k) => `<span class="tile" data-marca="${k}"></span>`;
  function pintaMarcas() {
    document.querySelectorAll("[data-marca]").forEach((el) => {
      const k = el.dataset.marca;
      const m = MARCAS[k];
      if (!m) return;
      const u = S.marcas[k] || "";
      const quer = u ? "img:" + u : "txt";
      if (el.dataset.pintado === quer) return;
      el.dataset.pintado = quer;
      el.classList.toggle("com-logo", !!u);
      el.innerHTML = u ? `<img src="${esc(u)}" alt="" draggable="false">` : `<span>${esc(m.sigla)}</span>`;
      el.title = m.nome;
    });
  }
  function quandoTxt(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const hoje = new Date();
    return d.toDateString() === hoje.toDateString()
      ? "hoje, " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  function ultimosRecebimentos() {
    let ze = "",
      ifood = "";
    for (const t of Object.values(S.turnos)) {
      if (t.importadoEm && t.importadoEm > ze) ze = t.importadoEm;
      const r = ((t.entradas || {}).ifood || {}).recebidoEm;
      if (r && r > ifood) ifood = r;
    }
    return { ze, ifood };
  }
  function atualizaFontes() {
    const el = $("#fontes-st");
    const bt = $("#btn-fontes");
    if (!el || !bt) return;
    const u = ultimosRecebimentos();
    const curto = (iso) => {
      if (!iso) return "—";
      const d = new Date(iso);
      return d.toDateString() === new Date().toDateString()
        ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    };
    el.textContent = `Zé ${curto(u.ze)} · iFood ${curto(u.ifood)}`;
    const hoje = (iso) => iso && new Date(iso).toDateString() === new Date().toDateString();
    bt.classList.toggle("vivo", !!(hoje(u.ze) || hoje(u.ifood)));
  }

  /* ---------- menu lateral ---------- */
  function abrirMenu() {
    const m = $("#menu");
    if (!m) return;
    m.querySelectorAll(".mi:not([hidden])").forEach((el, i) => el.style.setProperty("--i", i));
    m.classList.add("aberto");
    m.removeAttribute("inert");
    m.setAttribute("aria-hidden", "false");
    $("#menu-fundo").classList.add("aberto");
    $("#btn-menu").setAttribute("aria-expanded", "true");
    document.body.classList.add("sem-rolagem");
    setTimeout(() => {
      const f = m.querySelector(".mi:not([hidden])");
      if (f) f.focus({ preventScroll: true });
    }, 80);
  }
  function fecharMenu(voltaFoco) {
    const m = $("#menu");
    if (!m || !m.classList.contains("aberto")) return;
    m.classList.remove("aberto");
    m.setAttribute("inert", "");
    m.setAttribute("aria-hidden", "true");
    $("#menu-fundo").classList.remove("aberto");
    $("#btn-menu").setAttribute("aria-expanded", "false");
    document.body.classList.remove("sem-rolagem");
    if (voltaFoco) $("#btn-menu").focus();
  }

  /* ---------- movimento: números que contam e cartões que acompanham o mouse ---------- */
  const semMovimento = () => window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function contar(raiz) {
    if (semMovimento()) return;
    raiz.querySelectorAll(".stat .v").forEach((el) => {
      const txt = el.textContent.trim();
      const dinheiro = txt.startsWith("R$");
      const alvo = dinheiro ? parseMoney(txt) : parseInt(txt, 10);
      if (alvo == null || isNaN(alvo) || alvo === 0 || (!dinheiro && String(alvo) !== txt)) return;
      const t0 = performance.now();
      const dur = 750;
      const passo = (agoraT) => {
        if (!el.isConnected) return;
        const p = Math.min(1, (agoraT - t0) / dur);
        const k = 1 - Math.pow(1 - p, 3);
        el.textContent = p < 1 ? (dinheiro ? brl(alvo * k) : String(Math.round(alvo * k))) : txt;
        if (p < 1) requestAnimationFrame(passo);
      };
      requestAnimationFrame(passo);
    });
  }
  const mouseFino = window.matchMedia && matchMedia("(pointer: fine)").matches;
  let sobMouse = null;
  const soltaCartao = (el) => {
    if (!el) return;
    el.style.removeProperty("--rx");
    el.style.removeProperty("--ry");
  };
  document.addEventListener(
    "pointermove",
    (ev) => {
      if (!mouseFino || semMovimento()) return;
      const el = ev.target.closest && ev.target.closest(".stat, .fonte-card, .mi, .gaveta, .tbtn, .fontes, .login");
      if (sobMouse && sobMouse !== el) soltaCartao(sobMouse);
      sobMouse = el;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const x = (ev.clientX - r.left) / r.width;
      const y = (ev.clientY - r.top) / r.height;
      el.style.setProperty("--mx", (x * 100).toFixed(1) + "%");
      el.style.setProperty("--my", (y * 100).toFixed(1) + "%");
      if (el.classList.contains("stat") || el.classList.contains("fonte-card")) {
        el.style.setProperty("--rx", ((0.5 - y) * 7).toFixed(2) + "deg");
        el.style.setProperty("--ry", ((x - 0.5) * 9).toFixed(2) + "deg");
      }
    },
    { passive: true },
  );
  document.addEventListener("pointerout", (ev) => {
    if (sobMouse && !sobMouse.contains(ev.relatedTarget)) {
      soltaCartao(sobMouse);
      sobMouse = null;
    }
  });

  /* ---------- receber pedidos do Zé e do iFood (favorito "Enviar ao caixa") ----------
     O favorito roda na página do portal (Zé ou iFood), pega o texto da página (o mesmo que
     Ctrl+A / Ctrl+C) e entrega a esta aba por postMessage. Nada vai na URL, nenhuma senha é
     guardada e nada é gravado sem a pessoa confirmar. Só aceita páginas do Zé e do iFood. */
  function atalhoCaixa() {
    const o = location.origin;
    return (
      "javascript:" +
      encodeURIComponent(
        "(()=>{const o='" + o + "';const t=(" + String(capturaTexto) + ")();" +
      "const w=window.open(o+'/','conferencia-caixa');" +
      "if(!w){alert('O navegador bloqueou a janela. Libere pop-ups para este site e clique de novo.');return}" +
      "let n=0,ok=false;addEventListener('message',e=>{if(e.origin===o&&e.data&&e.data.tipo==='caixa-ok')ok=true});" +
      "const i=setInterval(()=>{if(ok||++n>60)return clearInterval(i);try{w.postMessage({tipo:'caixa-pedidos',texto:t},o)}catch(_){}},500)})()",
      )
    );
  }
  // roda DENTRO do portal (vai no favorito): lê o texto da página como o Ctrl+A / Ctrl+C,
  // incluindo as etiquetas de situação que o portal do Zé desenha em componentes isolados (shadow DOM)
  function capturaTexto() {
    const ST = /^(entregue|cancelad|expirad|devolvid|estornad|recusad|rejeitad|desconsiderad|em rota|aceito|pendente|em separa)/i;
    const q = (v) => (v && v !== "none" && v !== "normal" && /^["']/.test(v) ? v.slice(1, -1) : "");
    const T = (n) => {
      if (n.nodeType === 3) return n.textContent;
      if (n.nodeType !== 1 && n.nodeType !== 11) return "";
      let cs = null;
      if (n.nodeType === 1) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(n.tagName)) return "";
        cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden") return "";
      }
      const k = n.nodeType === 1 && n.shadowRoot ? n.shadowRoot.childNodes : n.tagName === "SLOT" && n.assignedNodes().length ? n.assignedNodes() : n.childNodes;
      let x = "";
      for (const c of k) x += T(c);
      if (n.nodeType === 1) {
        const b = q(getComputedStyle(n, "::before").content);
        const a = q(getComputedStyle(n, "::after").content);
        if (ST.test(b)) x = b + " " + x;
        if (ST.test(a)) x = x + " " + a;
        if (!x.trim()) {
          const l = n.getAttribute("title") || n.getAttribute("aria-label") || "";
          if (ST.test(l)) x = l;
        }
        const d = cs.display;
        if (/block|flex|grid|table-row|list-item|^table$/.test(d)) x = "\n" + x + "\n";
        else if (d === "table-cell") x = x + "\t";
      }
      return x;
    };
    let t = "";
    try {
      t = T(document.body).replace(/[ \t]*\n[ \t\n]*/g, "\n");
    } catch (_) {}
    return t && t.length > 20 ? t : document.body.innerText;
  }
  function origemPermitida(origin) {
    try {
      const h = new URL(origin).hostname;
      if (/(^|\.)ze\.delivery$|(^|\.)zedelivery\.com(\.br)?$/.test(h)) return "ze";
      if (/(^|\.)ifood\.com(\.br)?$/.test(h)) return "ifood";
      if (/(^|\.)stone\.com\.br$/.test(h)) return "stone";
      if (h === "localhost" || h === "127.0.0.1") return "local";
    } catch (_) {}
    return null;
  }
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || (d.tipo !== "ze-pedidos" && d.tipo !== "caixa-pedidos") || typeof d.texto !== "string" || d.texto.length > 3000000) return;
    const plat = origemPermitida(ev.origin);
    if (!plat) {
      if (!S.avisouOrigem) msg(`Recebi dados de uma página que não é do Zé, do iFood nem da Stone (${esc(ev.origin)}). Por segurança, nada foi importado.`);
      S.avisouOrigem = true;
      return;
    }
    try {
      if (ev.source) ev.source.postMessage({ tipo: d.tipo === "ze-pedidos" ? "ze-ok" : "caixa-ok" }, ev.origin);
    } catch (_) {}
    const agoraMs = Date.now();
    if (S.ultRec && S.ultRec.t === d.texto && agoraMs - S.ultRec.em < 60000) return;
    S.ultRec = { t: d.texto, em: agoraMs };
    S.recebido = { texto: d.texto, plat };
    aplicarRecebido();
  });
  // pedidos do Zé trazidos pelo robô (lidos no portal toda manhã): abre a mesma tela do "Enviar ao caixa"
  async function checarRobo() {
    if (!S.usuario || S.roboChecado || $("#modal")) return;
    S.roboChecado = true;
    try {
      const lista = ((await api("GET", "/api/robo/pendentes")) || []).filter((x) => x.tipo === "ze" && x.texto);
      // só vale o turno atual ou o de ontem; turno já fechado ou mais velho sai da fila e não volta a aparecer
      const atual = turnoAgora();
      const validos = [atual.slice(2), diaAntes(atual).slice(2)];
      const fora = lista.filter((x) => !validos.includes(x.dia) || (S.turnos["t-" + x.dia] && S.turnos["t-" + x.dia].status === "fechado"));
      for (const x of fora) api("POST", "/api/robo/descartar", { id: x.id }).catch(() => {});
      const p = lista.filter((x) => !fora.includes(x)).sort((a, b) => (a.dia < b.dia ? 1 : -1))[0];
      if (!p) return;
      // v2026.12.13b: importa sozinho, sem abrir janela nem pedir nada a quem entra (o caixa não é batido todo dia)
      S.roboFila = { id: p.id, dia: p.dia };
      const ped = parseColado(p.texto);
      if (!ped.length) {
        api("POST", "/api/robo/descartar", { id: p.id }).catch(() => {});
        S.roboFila = null;
        return;
      }
      await gravarPedidos(ped, "robô do Zé", true);
    } catch (_) {}
  }
  function aplicarRecebido() {
    if (!S.recebido) return;
    if (!S.online || !S.usuario) {
      msg("Pedidos recebidos. Entre com o seu nome e senha para conferir e importar.", "info");
      return;
    }
    const { texto, plat } = S.recebido;
    S.recebido = null;
    let p = plat;
    if (p === "local") p = parseColado(texto).length ? "ze" : "ifood";
    if (p === "stone") {
      const st = parseStoneTexto(texto);
      if (st.length) abrirStone(st, "portal da Stone");
      else msg("Não achei vendas nessa página da Stone. Abra a lista de <b>Vendas</b> do dia e clique em Enviar ao caixa de novo, ou baixe a planilha e use Importar planilha.");
    } else if (p === "ifood") abrirIfood(texto);
    else {
      abrirColar();
      $("#cz-txt").value = texto;
      infoColar();
      if (!parseColado(texto).length)
        $("#cz-info").innerHTML =
          '<span class="d-bad">Não achei pedidos nessa página. Abra o <b>Histórico de pedidos</b> no portal do Zé e clique no favorito de novo.</span>';
    }
    try {
      window.focus();
    } catch (_) {}
  }
  /* ---------- botão "Puxar do Linx" ----------
     O site pede ao GitHub para rodar o robô, que lê o fechamento do Linx (e as sangrias) e o portal do Zé.
     A janela acompanha pelo /api/robo/estado; quando o robô termina, os dados são recarregados. O que a equipe
     já digitou nunca é trocado (o servidor só preenche campo vazio ou o que o próprio robô tinha preenchido). */
  const PL_MAX_MS = 20 * 60 * 1000;
  function abrirPuxarLinx(id, verAtual) {
    fecharModal();
    if (!(S.pl && (S.pl.fase === "rodando" || (verAtual && S.pl.fase === "fim")))) {
      if (S.pl && S.pl.timer) clearInterval(S.pl.timer);
      id = id || turnoAgora();
      S.pl = { id, dia: id.slice(2), fase: "confirma" };
    }
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box fc pl-box" role="dialog" aria-modal="true" aria-labelledby="pl-t"><div id="pl-corpo"></div></div>`;
    document.body.appendChild(div);
    pintaPuxar();
    dcBuscar();
  }
  /* ---------- v2026.12.29o: pedidos guardados durante o dia ----------
     O servidor enche o turno aberto a cada 15 min. Aqui só mostra até que horas já está guardado e avisa a equipe,
     ainda de dia, se o iFood ou o Zé pararam de chegar. */
  const DC_PARADO = 40 * 60000;
  function dcParou(q) {
    const r = S.dc && S.dc[q];
    if (!S.dc || S.dc.dia !== turnoAgora().slice(2)) return "";
    const ms = (x) => Date.parse(String(x) + "-03:00");
    const t = ms(S.dc.agora);
    if ((S.turnos["t-" + S.dc.dia] || {}).status === "fechado") return "";
    if (q === "ifood") {
      if (r && r.erro && /entrar de novo|login/i.test(r.erro)) return "entrar";
      // v2026.12.29zq: uma falha sozinha não avisa (o site tenta de novo a cada 15 min); só com 40 min sem nenhuma leitura boa
      if (r && r.erro) return !(r.em || r.desde) || t - ms(r.em || r.desde) > DC_PARADO ? "erro" : "";
      // já funcionou hoje e sumiu: Chrome fechado ou computador desligado
      return r && r.em && t - ms(r.em) > DC_PARADO ? "sumiu" : "";
    }
    return r && r.erro && (!r.em || t - ms(r.em) > DC_PARADO) ? "erro" : "";
  }
  const DC_AVISO = {
    entrar: "<b>O iFood saiu da conta.</b> No Chrome do computador do caixa, <a href=\"https://portal.ifood.com.br/orders\" target=\"_blank\" rel=\"noopener\">abra o iFood Parceiros</a>, clique em Entrar e digite o código.",
    sumiu: "<b>O iFood parou de chegar.</b> Deixe o Chrome aberto no computador do caixa.",
    erro: "<b>O iFood não está sendo lido.</b> No Chrome do computador do caixa, veja se a página de pedidos do iFood abre.",
  };
  function htmlDiaCaixa() {
    if (!S.dc || (!S.dc.ze && !S.dc.ifood)) return "";
    const l = (nome, q) => {
      const r = S.dc[q];
      return r && r.em ? `<b>${nome}</b> ${r.n} pedido${r.n === 1 ? "" : "s"} até ${String(r.em).slice(11, 16)}` : `<b>${nome}</b> ainda não`;
    };
    return `<p class="foot dc-linha">Já guardado: ${l("Zé", "ze")} · ${l("iFood", "ifood")}. No fechamento o site confere tudo de novo.</p>`;
  }
  function dcPintar() {
    const m = $("#msg");
    let el = $("#dc-aviso");
    // o administrador já tem a faixa vermelha dos robôs para o iFood
    const k = S.usuario && S.online ? dcParou("ifood") : "";
    const motivo = k === "erro" ? ` Motivo: ${esc(String(S.dc.ifood.erro).replace(/\.+$/, ""))}.` : "";
    const txt = k && !/ifood/i.test(($("#vigia-faixa") || {}).textContent || "") ? DC_AVISO[k] + motivo : S.usuario && dcParou("ze") ? "<b>O Zé não está chegando no site.</b> No fechamento, use Puxar do Linx normalmente. Se continuar, avise o administrador." : "";
    if (!txt) { if (el) el.remove(); }
    else if (m) {
      if (!el) {
        el = document.createElement("div");
        el.id = "dc-aviso";
        m.parentNode.insertBefore(el, m);
      }
      const h = `<p class="fc-pista" role="status" style="margin:0 0 12px">${txt}</p>`;
      if (el.innerHTML !== h) el.innerHTML = h;
    }
    if ($("#pl-corpo") && S.pl && S.pl.fase === "confirma") pintaPuxar();
  }
  async function dcBuscar() {
    if (document.hidden || !S.online || !S.sessao) return dcPintar();
    try {
      S.dc = await api("GET", "/api/dia-caixa");
    } catch (_) {}
    dcPintar();
  }
  setInterval(dcBuscar, 2 * 60000);
  setTimeout(dcBuscar, 3000);
  function plEtapa(rotulo, e, rodando) {
    const ic = e ? (e.ok ? "✓" : "!") : rodando ? "…" : "";
    return `<li class="pl-et ${e ? (e.ok ? "ok" : "bad") : rodando ? "andando" : ""}"><span class="pl-ic">${ic}</span><span><b>${rotulo}</b>${e && e.msg ? `<small>${esc(e.msg)}</small>` : ""}</span></li>`;
  }
  // o Linx (robô), o Zé (direto do site) e o iFood (extensão) andam ao mesmo tempo
  function plEtapaBusca(rotulo, q) {
    const b = S.bp && S.bp[q];
    if (!b) return plEtapa(rotulo, null, true);
    const ok = b.html.startsWith("✓");
    const txt = b.html.replace(/^✓?\s*(Zé|iFood):\s*/, "");
    return `<li class="pl-et ${ok ? "ok" : b.ruim ? "bad" : "andando"}"><span class="pl-ic">${ok ? "✓" : b.ruim ? "!" : "…"}</span><span><b>${rotulo}</b><small>${txt}</small></span></li>`;
  }
  function plAndando() {
    const d = (S.pl && S.pl.d) || {};
    return `${S.ifoodLogin ? `<p class="fc-pista pl-login" role="alert">${S.ifoodLoginTxt}</p>` : ""}<ul class="pl-lista">${plEtapa("Linx: fechamento e sangrias", d.linx, true)}${plEtapaBusca("Pedidos do Zé", "ze")}${plEtapaBusca("Pedidos do iFood", "ifood")}</ul>`;
  }
  // a mesma lista dentro da tela "Fechar o turno", enquanto ela espera o Linx
  function pintaMiniPl() {
    const el = $("#pl-mini");
    if (el) el.innerHTML = plAndando();
  }
  function pintaPuxar() {
    pintaMiniPl();
    const el = $("#pl-corpo");
    const p = S.pl;
    if (!el || !p) return;
    const L = dLabel(p.id);
    const tit = `<h3 id="pl-t">Puxar do Linx · turno de ${L.wd} ${L.curto}</h3>`;
    const fechar = '<button class="btn" type="button" data-act="fechar-modal">Fechar</button>';
    if (p.fase === "confirma") {
      const atual = turnoAgora();
      const opc = [...new Set([diaAntes(atual), atual, p.id])].sort();
      const escolha = `<div class="pl-dias" role="group" aria-label="Qual turno">${opc
        .map((id) => {
          const l = dLabel(id);
          const nome = id === atual ? (new Date().getHours() < ABERTURA && new Date().getHours() >= S.cfg.corte ? "Último turno" : "Turno de hoje") : id === diaAntes(atual) ? "Turno anterior" : "Turno escolhido";
          return `<button class="btn small${id === p.id ? " primary" : ""}" type="button" data-pl="dia:${id}" aria-pressed="${id === p.id}">${nome} · ${l.wd} ${l.curto}</button>`;
        })
        .join("")}</div>`;
      el.innerHTML = `${tit}${escolha}
        <p class="fs-txt">O robô vai entrar no Linx, ler o <b>fechamento do caixa</b> e as <b>sangrias</b>. Ao mesmo tempo, busca os <b>pedidos do Zé</b> e do <b>iFood</b> e no fim confere se veio tudo.</p>
        <p class="fc-pista"><b>Só aperte depois de fechar o caixa no PDV.</b> Antes disso o Linx ainda não tem o fechamento do turno e o robô volta de mãos vazias.</p>
        ${S.dc && S.dc.dia === p.dia ? htmlDiaCaixa() : ""}
        <p class="foot">O que você já digitou aqui não é trocado. Para o iFood, o Chrome da loja precisa estar aberto.</p>
        <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="button" data-pl="iniciar">Puxar agora</button></div>`;
      return;
    }
    if (p.fase === "erro") {
      el.innerHTML = `${tit}<p class="fc-pista"><b>Não consegui acionar o robô.</b><br>${esc(p.erro || "")}</p>
        <div class="actions">${fechar}<button class="btn primary" type="button" data-pl="iniciar">Tentar de novo</button></div>`;
      return;
    }
    const d = p.d || {};
    if (p.fase === "rodando") {
      const seg = Math.floor((Date.now() - p.t0) / 1000);
      el.innerHTML = `${tit}
        <p class="fs-txt">${p.jaRodando ? "Já tinha um robô a caminho: acompanhando ele." : "Pedido enviado. O robô está trabalhando."} <span class="foot">há ${seg < 60 ? seg + " s" : Math.floor(seg / 60) + " min " + (seg % 60) + " s"}</span></p>
        ${plAndando()}
        <p class="foot">Pode fechar esta janela e continuar usando o site, mas <b>não feche o site</b>: ele avisa quando terminar.</p>
        <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar e continuar usando</button></div>`;
      return;
    }
    // fase "fim"
    const t = S.turnos[p.id];
    const lx = t && t.entradas && t.entradas.linx;
    const f = (lx && lx.formas) || {};
    const nomes = { din: "Dinheiro", deb: "Débito", cre: "Crédito", pix: "Pix", vale: "Vale", pixconta: "Pix na conta", fiado: "Fiado" };
    const linxOk = d.linx && d.linx.ok;
    let resumo = "";
    if (linxOk && lx) {
      const linhas = Object.entries(f).map(([k, v]) => `<li><span>${nomes[k] || esc(k)}</span><b>${brl(v)}</b></li>`);
      if (lx.ze != null) linhas.push(`<li><span>Zé Delivery (pago no app)</span><b>${brl(lx.ze)}</b></li>`);
      if (lx.suprimento != null) linhas.push(`<li><span>Troco inicial</span><b>${brl(lx.suprimento)}</b></li>`);
      linhas.push(`<li><span>Sangrias</span><b>${lx.sangria != null ? brl(lx.sangria) : "—"} (${(lx.sangrias || []).length})</b></li>`);
      if (lx.descontos != null) linhas.push(`<li><span>Descontos</span><b>${brl(lx.descontos)}</b></li>`);
      resumo = `<p class="fs-txt">Recebido no Linx: <b>${brl(lx.recebido)}</b></p><ul class="pl-res">${linhas.join("")}</ul>`;
      if (t && t.status === "fechado") resumo += '<p class="foot">Este turno já estava fechado no site: guardei os números do Linx, mas não mexi nos campos.</p>';
    }
    const zeLinha = (S.bp && S.bp.ze ? plEtapaBusca("Pedidos do Zé", "ze") : d.ze ? plEtapa(d.ze.ok ? "Pedidos do Zé" : "Pedidos do Zé: não consegui", d.ze, false) : "") + (S.bp && S.bp.ifood ? plEtapaBusca("Pedidos do iFood", "ifood") : "");
    const linxLinha = d.linx ? plEtapa(linxOk ? "Linx lido" : "Linx: não consegui ler", d.linx, false) : "";
    const aviso = p.timeout ? '<p class="fc-pista"><b>O robô está demorando mais que o normal.</b> Ele ainda pode terminar sozinho; se os números não aparecerem em alguns minutos, avise o administrador.</p>' : "";
    const botoes = [];
    if (p.zePend) botoes.push('<button class="btn primary" type="button" data-pl="ze">Conferir pedidos do Zé</button>');
    if (linxOk && p.id === turnoAgora() && !(t && t.status === "fechado")) botoes.push('<button class="btn primary" type="button" data-pl="fechar">Ir para Fechar o turno</button>');
    const falhouBusca = ["ze", "ifood"].some((q) => S.bp && S.bp[q] && S.bp[q].ruim);
    if (!linxOk) botoes.push('<button class="btn" type="button" data-pl="iniciar">Puxar de novo</button>');
    else if (falhouBusca || auditar(p.id).some((x) => x.st === "ruim" && x.q !== "Linx")) botoes.push('<button class="btn" type="button" data-pl="pedidos">Buscar os pedidos de novo</button>');
    const colunas = lx && (lx.colunas || []).filter((c) => c.valor && c.valor !== "0,00" && c.valor !== "0");
    el.innerHTML = `${tit}${aviso}<ul class="pl-lista">${linxLinha}${zeLinha}</ul>${htmlAuditor(p.id)}${resumo}
      ${colunas && colunas.length ? `<details class="fc-mais"><summary>Tudo que o Linx trouxe do turno (${colunas.length} campos)</summary><ul class="pl-res">${colunas.map((c) => `<li><span>${esc(c.nome)}</span><b>${esc(c.valor)}</b></li>`).join("")}</ul></details>` : ""}
      <div class="actions">${fechar}${botoes.join("")}</div>`;
  }
  /* ---------- "Lançar nota fiscal": foto da nota (DANFE) tirada pelo celular ----------
     Qualquer pessoa da equipe tira a foto assim que a mercadoria chega. A foto fica no site e o robô de notas
     é acionado na hora: ele lê o código de barras, lança no Linx e devolve o andamento de cada nota aqui. */
  const NF_FORN = { "00155678000143": "DISFROTA (Ambev)", "29143392000200": "Forte Distribuidora", "02599014000107": "Neves Distribuidora", "16622166002042": "Cervejaria Petrópolis", "23577851000369": "Donizete Distribuidora", "23577851000601": "Donizete Distribuidora", "08978365000288": "GD7 Distribuidor", "05931942000107": "Empório Cearense" };
  const NF_ST = {
    nova: ["andando", "…", "Na fila do robô"],
    lida: ["andando", "…", "Lida · lançando no Linx"],
    esperando: ["andando", "⏳", "Esperando o XML da nota"],
    lancada: ["ok", "✓", "Lançada no Linx"],
    ensaio: ["ok", "✓", "Ensaio (nada gravado)"],
    ilegivel: ["bad", "!", "Não consegui ler a foto"],
    erro: ["bad", "!", "O robô não conseguiu lançar"],
    manual: ["andando", "🧾", "Nota de consumidor (CPF): lançar à mão no Linx"],
  };
  function nfChaveOk(c) {
    if (!/^\d{44}$/.test(c)) return false;
    const p = [2, 3, 4, 5, 6, 7, 8, 9];
    let s = 0;
    for (let i = 0; i < 43; i++) s += Number(c[42 - i]) * p[i % 8];
    const r = s % 11;
    return (r < 2 ? 0 : 11 - r) === Number(c[43]) && c.slice(20, 22) === "55";
  }
  function nfDescreve(c) {
    const cnpj = c.slice(6, 20);
    const forn = NF_FORN[cnpj] || `CNPJ ${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
    return `${forn} · nota nº ${Number(c.slice(25, 34)).toLocaleString("pt-BR")}`;
  }
  // Android/Chrome lê o código de barras no próprio celular (na hora); no iPhone quem lê é o robô
  async function nfLerNoCelular(file) {
    try {
      if (!("BarcodeDetector" in window)) return "";
      const fm = await window.BarcodeDetector.getSupportedFormats();
      if (!fm.includes("code_128")) return "";
      const bmp = await createImageBitmap(file);
      const lidos = await new window.BarcodeDetector({ formats: ["code_128"] }).detect(bmp);
      for (const x of lidos) {
        const d = String(x.rawValue || "").replace(/\D/g, "");
        if (nfChaveOk(d)) return d;
      }
    } catch (_) {}
    return "";
  }
  function abrirNotaFoto() {
    fecharModal();
    if (S.nf && S.nf.timer) clearInterval(S.nf.timer);
    S.nf = { img: null, chave: "", lidaCel: false, lista: null, enviando: false, erro: "", ok: "" };
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box fc pl-box nf-box" role="dialog" aria-modal="true" aria-labelledby="nf-t"><h3 id="nf-t">Lançar notas fiscais</h3><div id="nf-bip"></div><div id="nf-corpo"></div></div>`;
    document.body.appendChild(div);
    if (window.biparNota) window.biparNota($("#nf-bip"), { chaveOk: nfChaveOk, descreve: nfDescreve, enviar: (chave) => api("POST", "/api/notas/foto", { chave }).then((r) => (nfCarregar(), r)) });
    pintaNotaFoto();
    nfCarregar();
    S.nf.timer = setInterval(nfCarregar, 10000);
  }
  function pintaNotaFoto() {
    const el = $("#nf-corpo");
    const p = S.nf;
    if (!el || !p) return;
    const chaveDig = ($("#nf-chave") && $("#nf-chave").value) || p.chave || "";
    let topo;
    if (!p.img) {
      const pc = !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
      const g = p.grupo || null;
      const ult = g && g.ultima ? new Date(g.ultima) : null;
      const parado = !!(g && ((g.avisos || []).length || (ult && Date.now() - ult.getTime() > 2 * 86400000)));
      const area = `<label class="btn primary nf-cam nf-cam-b"><input type="file" id="nf-foto" accept="image/*" ${pc ? "" : 'capture="environment"'}>${pc ? "🖼️ Escolher a foto da nota" : "📷 Tirar foto da nota"}</label>
        <div class="nf-colar" id="nf-colar" tabindex="0">
          <button class="btn nf-colar-bt" type="button" data-nf="colar">📋 Colar a foto</button>
          <span class="foot">${pc ? "Copiou a foto no WhatsApp? Aperte <b>Ctrl+V</b> aqui (ou arraste a foto para esta janela)." : "Copiou a foto no WhatsApp? Toque em <b>Colar a foto</b>."}</span>
        </div>
        ${pc ? "" : '<label class="link nf-galeria"><input type="file" id="nf-galeria" accept="image/*">ou escolher uma foto da galeria</label>'}
        <p class="foot">A nota inteira, em pé, com o <b>código de barras nítido</b> e sem reflexo.</p>`;
      const quando = ult ? ult.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
      // as duas formas ficam sempre à vista: enviar/colar a foto aqui OU mandar no grupo e apertar "Lançar agora"
      topo = `<p class="fs-txt bn-ou">Não leu? <b>Envie a foto da nota</b>: tire a foto, escolha o arquivo ou cole a foto copiada do grupo.</p>
        ${parado ? `<div class="fc-pista"><b>⚠️ O robô não está recebendo as fotos do grupo${quando ? " desde " + quando : ""}.</b> Envie a foto por aqui.</div>` : ""}
        ${area}
        <div class="nf-regra"><b>Mandou a foto só no grupo ESTOQUE?</b> O robô lança sozinho às 10h30, 14h30 e 18h30. Com pressa, aperte:</div>
        <button class="btn nf-agora" type="button" data-nf="agora" ${p.chamando ? "disabled" : ""}>${p.chamando ? "Chamando o robô…" : "🤖 Lançar agora"}</button>`;
    } else {
      const info = p.chave
        ? `<p class="nf-lida ok">✓ Código lido: <b>${esc(nfDescreve(p.chave))}</b></p>`
        : `<p class="foot">O robô vai ler o código de barras da foto. Se quiser, digite a chave de acesso (os 44 números embaixo do código de barras):</p>
           <input class="nf-chave" id="nf-chave" inputmode="numeric" autocomplete="off" placeholder="Chave de acesso (opcional)" value="${esc(chaveDig)}">`;
      topo = `<div class="nf-prev"><img src="${p.img}" alt="Foto da nota"></div>${info}
        <div class="actions"><button class="btn" type="button" data-nf="voltar" ${p.enviando ? "disabled" : ""}>✕ Foto errada, voltar</button><button class="btn primary" type="button" data-nf="enviar" ${p.enviando ? "disabled" : ""}>${p.enviando ? "Enviando…" : "Enviar para o robô"}</button></div>
        <p class="foot">Foto errada? Aperte <b>✕ Foto errada, voltar</b>${/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? "" : " ou cole outra foto por cima (<b>Ctrl+V</b>)"}.</p>`;
    }
    const aviso = p.erro ? `<p class="fc-pista"><b>Não deu certo.</b> ${esc(p.erro)}</p>` : p.ok ? `<p class="nf-lida ok">${p.ok}</p>` : "";
    const lista = p.lista;
    const meu = S.usuario || {};
    const linhas = (lista || [])
      .map((x) => {
        const [cls, ic, rot] = NF_ST[x.status] || ["andando", "…", x.status];
        const quem = `${esc(x.por || "")} · ${x.criadoEm ? new Date(x.criadoEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}`;
        const podeTirar = ["ilegivel", "erro", "nova", "esperando"].includes(x.status) && (meu.admin || meu.nome === x.por);
        const podeMarcar = ["ilegivel", "erro", "esperando", "lida", "manual"].includes(x.status);
        return `<li class="pl-et ${cls}"><span class="pl-ic">${ic}</span><span><b>${rot}</b>${x.chave ? `<small>${esc(nfDescreve(x.chave))}</small>` : ""}${x.detalhe && x.status !== "lancada" ? `<small>${esc(x.detalhe)}</small>` : ""}<small class="foot">${quem}</small>${(podeMarcar || podeTirar) ? `<span class="nf-acoes" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">${podeMarcar ? `<button type="button" data-nf="ja" data-id="${x.id}" style="display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border:1.5px solid #1f9d55;border-radius:999px;background:transparent;color:#1f9d55;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap">✓ Já foi lançada</button>` : ""}${podeTirar ? `<button type="button" data-nf="descartar" data-id="${x.id}" style="display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border:1.5px solid #d14343;border-radius:999px;background:transparent;color:#d14343;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap">🗑 Tirar da lista</button>` : ""}</span>` : ""}</span></li>`;
      })
      .join("");
    const d = lista && p.disparo;
    const robo = d && !d.fim ? `<p class="foot">🤖 Robô ${d.status === "in_progress" ? "trabalhando no Linx agora" : "na fila do GitHub, começa já já"} (leva uns 10 a 15 minutos).</p>` : "";
    el.innerHTML = `${topo}${aviso}
      <h4 class="nf-sub">Notas que chegaram</h4>${robo}
      ${lista === null ? '<p class="foot">Carregando…</p>' : lista.length ? `<ul class="pl-lista">${linhas}</ul>` : '<p class="foot">Nenhuma nota na fila. Elas aparecem aqui depois que o robô lê o grupo.</p>'}
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Fechar</button></div>`;
    const det = $("#nf-planob");
    if (det) det.addEventListener("toggle", () => { if (S.nf) S.nf.planoB = det.open; });
    for (const sel of ["#nf-foto", "#nf-galeria"]) {
      const inp = $(sel);
      if (inp) inp.addEventListener("change", () => nfEscolheu(inp.files && inp.files[0]));
    }
    const box = document.querySelector(".nf-box");
    if (box && !box.dataset.arrastar) {
      box.dataset.arrastar = "1";
      box.addEventListener("dragover", (ev) => { ev.preventDefault(); box.classList.add("nf-arrasta"); });
      box.addEventListener("dragleave", () => box.classList.remove("nf-arrasta"));
      box.addEventListener("drop", (ev) => {
        ev.preventDefault();
        box.classList.remove("nf-arrasta");
        const f = [...((ev.dataTransfer && ev.dataTransfer.files) || [])].find((x) => /^image\//.test(x.type));
        if (f) nfEscolheu(f);
        else { S.nf.erro = "isso não é uma imagem: arraste a foto da nota."; pintaNotaFoto(); }
      });
    }
  }
  // Ctrl+V com a janela "Lançar nota fiscal" aberta: usa a imagem copiada (ex.: foto copiada do WhatsApp)
  document.addEventListener("paste", (ev) => {
    if (!$("#nf-corpo") || !S.nf || S.nf.enviando) return;
    const itens = [...((ev.clipboardData && ev.clipboardData.items) || [])];
    const img = itens.find((i) => i.kind === "file" && /^image\//.test(i.type));
    if (!img) return; // texto colado (ex.: a chave no campo) segue normal
    ev.preventDefault();
    nfEscolheu(img.getAsFile());
  });
  async function nfColar() {
    const p = S.nf;
    if (!p) return;
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) throw new Error("sem acesso");
      const itens = await navigator.clipboard.read();
      for (const it of itens) {
        const tipo = it.types.find((t) => /^image\//.test(t));
        if (tipo) {
          const blob = await it.getType(tipo);
          return nfEscolheu(new File([blob], "nota." + tipo.split("/")[1], { type: tipo }));
        }
      }
      p.erro = "não tem foto copiada. No WhatsApp, abra a foto da nota, toque em ⋮ (ou segure a foto) → Copiar, e volte aqui.";
    } catch (_) {
      p.erro = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
        ? "este celular não deixou o site ler a foto copiada. Use \"ou escolher uma foto da galeria\" (salve a foto do WhatsApp na galeria antes)."
        : "o navegador não deixou colar pelo botão: aperte Ctrl+V com esta janela aberta.";
    }
    pintaNotaFoto();
  }
  async function nfEscolheu(file) {
    const p = S.nf;
    if (!p || !file) return;
    p.erro = "";
    p.ok = "";
    try {
      const [img, ch] = await Promise.all([reduzirFoto(file), nfLerNoCelular(file)]);
      p.img = img;
      p.chave = ch;
    } catch (e) {
      p.erro = e.message || String(e);
    }
    pintaNotaFoto();
  }
  async function nfEnviar() {
    const p = S.nf;
    if (!p || !p.img || p.enviando) return;
    let chave = p.chave;
    const dig = $("#nf-chave") ? $("#nf-chave").value.replace(/\D/g, "") : "";
    if (!chave && dig) {
      if (!nfChaveOk(dig)) {
        p.erro = "a chave digitada não confere (são 44 números, embaixo do código de barras). Confira ou apague e envie só a foto.";
        pintaNotaFoto();
        return;
      }
      chave = dig;
    }
    p.enviando = true;
    p.erro = "";
    pintaNotaFoto();
    try {
      const r = await api("POST", "/api/notas/foto", { dados: p.img, chave });
      Object.assign(p, { img: null, chave: "", enviando: false, ok: r.aviso ? esc(r.aviso) : "✓ Foto enviada! O robô já foi chamado e lança a nota em uns 10 a 15 minutos. Pode fechar esta janela." });
    } catch (e) {
      p.enviando = false;
      p.erro = e.sessao ? "sua sessão expirou: entre de novo e tire a foto outra vez." : e.message || String(e);
    }
    pintaNotaFoto();
    nfCarregar();
  }
  async function nfCarregar() {
    const p = S.nf;
    if (!p) return;
    if (!$("#nf-corpo")) {
      clearInterval(p.timer);
      return;
    }
    try {
      const r = await api("GET", "/api/notas/fotos");
      p.lista = r.itens || [];
      p.disparo = r.disparo;
      p.grupo = r.grupo || null;
    } catch (_) {
      if (p.lista === null) p.lista = [];
    }
    // não redesenha enquanto a pessoa digita a chave
    if (document.activeElement && document.activeElement.id === "nf-chave") return;
    pintaNotaFoto();
  }
  async function nfAgora() {
    const p = S.nf;
    if (!p || p.chamando) return;
    p.chamando = true;
    p.erro = "";
    p.ok = "";
    pintaNotaFoto();
    try {
      const r = await api("POST", "/api/notas/agora", {});
      p.disparo = r.disparo;
      p.ok = r.jaRodando ? "O robô já está trabalhando: ele pega as fotos do grupo nesta rodada ou na seguinte." : "✓ Robô chamado! Ele busca as fotos do grupo e lança em uns 10 a 15 minutos. Pode fechar esta janela.";
    } catch (e) {
      p.erro = e.sessao ? "sua sessão expirou: entre de novo." : e.message || String(e);
    }
    p.chamando = false;
    pintaNotaFoto();
  }
  async function nfDescartar(id) {
    try {
      await api("POST", "/api/notas/foto/descartar", { id: Number(id) });
    } catch (e) {
      S.nf.erro = e.message || String(e);
    }
    nfCarregar();
  }
  /* ---------- botão "Lançar notas (robô)" ----------
     Dispara o robô de notas fiscais (fotos.yml, modo auto) na hora, sem esperar os horários agendados.
     O robô avisa o resultado pelo WhatsApp; esta janela só acompanha se a rodada no GitHub já terminou. */
  const NT_MAX_MS = 15 * 60 * 1000;
  // ---- Status dos produtos Zé × iFood (v2026.12.17e): janela com a mensagem pronta para copiar + baixar a planilha.
  // A mensagem é a mesma que o robô dos produtos manda no grupo CAIXA (de hora em hora).
  async function baixarStatusProdutos() {
    const dm = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); };
    fecharModal();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="sp-t" style="max-width:620px"><h3 id="sp-t">Status dos produtos · Zé × iFood</h3><div id="sp-corpo"><p class="foot">Buscando a última comparação…</p></div></div>`;
    document.body.appendChild(div);
    div.addEventListener("click", (ev) => { if (ev.target === div) fecharModal(); });
    const corpo = $("#sp-corpo");
    let r;
    try {
      r = await api("GET", "/api/produtos/planilha");
    } catch (e) {
      corpo.innerHTML = `<p class="foot">${e.sessao ? "Sua sessão expirou: entre de novo." : "Não consegui buscar a comparação dos produtos: " + esc(e.message || String(e))}</p><div class="actions"><button class="btn" type="button" id="sp-fechar">Fechar</button></div>`;
      $("#sp-fechar").addEventListener("click", fecharModal);
      return;
    }
    if (!r.info) {
      corpo.innerHTML = `<p class="foot">O robô dos produtos ainda não mandou nenhuma comparação. Ela chega de hora em hora.</p><div class="actions"><button class="btn" type="button" id="sp-fechar">Fechar</button></div>`;
      $("#sp-fechar").addEventListener("click", fecharModal);
      return;
    }
    const d = new Date(r.info.quando);
    const n = r.info.diferencas || 0;
    const velho = Date.now() - d.getTime() > 90 * 60 * 1000;
    const tx = String(r.mensagem || "").trim();
    corpo.innerHTML = `<p class="foot">Comparação de <b>${dm(r.info.quando)}</b>: ${n ? `<b>${n} produto${n > 1 ? "s" : ""} com status diferente</b> no Zé e no iFood.` : "tudo igual nos dois apps ✅"}${velho ? ' <b>Atenção:</b> essa comparação tem mais de 1h30 (o robô dos produtos parou?).' : ""}</p>
      ${tx ? `<textarea id="sp-tx" class="rs-tx" rows="${Math.min(18, tx.split("\n").length + 1)}" readonly>${esc(tx)}</textarea><p class="foot">Clique em <b>Copiar mensagem</b> e cole no WhatsApp (Ctrl+V).</p>` : '<p class="foot">A mensagem pronta aparece aqui depois da próxima rodada do robô dos produtos. A planilha já pode ser baixada.</p>'}
      <div class="actions"><button class="btn" type="button" id="sp-fechar">Fechar</button>${r.base64 ? '<button class="btn" type="button" id="sp-baixar">Baixar planilha</button>' : ""}${tx ? '<button class="btn" type="button" id="sp-enviar">Enviar no grupo CAIXA</button><button class="btn primary" type="button" id="sp-copiar">Copiar mensagem</button>' : ""}</div><p class="foot" id="sp-res"></p>`;
    $("#sp-fechar").addEventListener("click", fecharModal);
    // v2026.12.17g: manda a mesma mensagem no grupo CAIXA (pelo WhatsApp do site)
    if (tx) $("#sp-enviar").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      const res = $("#sp-res");
      b.disabled = true;
      b.textContent = "Enviando…";
      try {
        const j = await api("POST", "/api/produtos/enviar-grupo", {});
        const hr = j.envio && j.envio.em ? String(j.envio.em).slice(11, 16) : "";
        b.textContent = "Enviada ✓";
        res.innerHTML = j.ja ? `Essa mesma lista já foi enviada no grupo às <b>${esc(hr)}</b>.` : `Enviada no grupo <b>${esc(j.grupo || "CAIXA")}</b> às <b>${esc(hr)}</b>.`;
      } catch (e) {
        b.disabled = false;
        b.textContent = "Enviar no grupo CAIXA";
        res.innerHTML = `<b>Não enviei:</b> ${esc(e.message || String(e))}. Use <b>Copiar mensagem</b> e cole no grupo.`;
      }
    });
    if (tx) $("#sp-copiar").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      const ok = await copiarTexto(tx);
      if (!ok) $("#sp-tx").select();
      b.textContent = ok ? "Copiado ✓" : "Selecione e copie (Ctrl+C)";
    });
    if (r.base64) $("#sp-baixar").addEventListener("click", (ev) => {
      const bin = atob(r.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const nome = `status-produtos-ze-ifood_${isNaN(d) ? "ultimo" : d.toLocaleDateString("sv-SE") + "_" + String(d.getHours()).padStart(2, "0") + "h" + String(d.getMinutes()).padStart(2, "0")}.xlsx`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      ev.currentTarget.textContent = "Planilha baixada ✓";
    });
  }
  function abrirNotasRobo() {
    fecharModal();
    if (!(S.nt && S.nt.fase === "rodando")) S.nt = { fase: "confirma" };
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box fc pl-box" role="dialog" aria-modal="true" aria-labelledby="nt-t"><div id="nt-corpo"></div></div>`;
    document.body.appendChild(div);
    pintaNotas();
  }
  function pintaNotas() {
    const el = $("#nt-corpo");
    const p = S.nt;
    if (!el || !p) return;
    const tit = `<h3 id="nt-t">Lançar notas (robô)</h3>`;
    const fechar = '<button class="btn" type="button" data-act="fechar-modal">Fechar</button>';
    if (p.fase === "confirma") {
      el.innerHTML = `${tit}
        <p class="fs-txt">O robô vai entrar no Linx e lançar as notas fiscais que já chegaram pelo grupo do WhatsApp, sem esperar o próximo horário automático.</p>
        <p class="foot">O resultado chega como sempre no WhatsApp. Pode fechar esta janela a qualquer momento: o robô continua rodando sozinho.</p>
        <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="button" data-nt="iniciar">Lançar agora</button></div>`;
      return;
    }
    if (p.fase === "erro") {
      el.innerHTML = `${tit}<p class="fc-pista"><b>Não consegui acionar o robô.</b><br>${esc(p.erro || "")}</p>
        <div class="actions">${fechar}<button class="btn primary" type="button" data-nt="iniciar">Tentar de novo</button></div>`;
      return;
    }
    // fase "rodando"
    const d = p.d || {};
    const min = Math.floor((Date.now() - p.t0) / 60000);
    const ic = { queued: "…", in_progress: "…", completed: d.concluido === "success" ? "✓" : "!" }[d.status] || "…";
    const cls = d.status === "completed" ? (d.concluido === "success" ? "ok" : "bad") : "andando";
    const rotulo = { queued: "Na fila do GitHub, começa já já", in_progress: "Rodando no Linx", completed: d.concluido === "success" ? "Concluído" : "Terminou com erro" }[d.status] || "Pedido enviado";
    el.innerHTML = `${tit}
      <p class="fs-txt">${p.jaRodando ? "Já tinha um robô a caminho: acompanhando ele." : "Pedido enviado ao robô."} <span class="foot">${min < 1 ? "agora há pouco" : "há " + min + " min"}</span></p>
      <ul class="pl-lista"><li class="pl-et ${cls}"><span class="pl-ic">${ic}</span><span><b>${rotulo}</b></span></li></ul>
      ${d.status === "completed" ? `<p class="fs-txt">Confira o resultado completo no WhatsApp do grupo.</p>` : `<p class="foot">Pode fechar esta janela: o robô continua e você confere o resultado no WhatsApp quando terminar.</p>`}
      <div class="actions">${fechar}</div>`;
  }
  async function ntIniciar() {
    const p = S.nt;
    if (!p) return;
    if (p.timer) clearInterval(p.timer);
    Object.assign(p, { fase: "rodando", t0: Date.now(), erro: "", d: null, jaRodando: false });
    pintaNotas();
    try {
      const r = await api("POST", "/api/notas/disparar", {});
      p.d = r.disparo;
      p.jaRodando = !!r.jaRodando;
    } catch (e) {
      p.fase = "erro";
      p.erro = e.message || String(e);
      pintaNotas();
      return;
    }
    pintaNotas();
    p.timer = setInterval(ntVerificar, 6000);
  }
  async function ntVerificar() {
    const p = S.nt;
    if (!p || p.fase !== "rodando") return;
    try {
      const r = await api("GET", "/api/notas/estado");
      if (r.disparo) p.d = r.disparo;
    } catch (_) {}
    if (p.d && p.d.fim) clearInterval(p.timer);
    else if (Date.now() - p.t0 > NT_MAX_MS) clearInterval(p.timer);
    if ($("#nt-corpo")) pintaNotas();
  }
  async function plIniciar() {
    const p = S.pl;
    if (!p) return;
    if (p.timer) clearInterval(p.timer);
    Object.assign(p, { fase: "rodando", t0: Date.now(), erro: "", d: null, jaRodando: false, timeout: false, zePend: null, busca: false });
    plBuscar(p);
    pintaPuxar();
    try {
      const r = await api("POST", "/api/robo/disparar", { dia: p.dia });
      p.d = r.disparo;
      p.jaRodando = !!r.jaRodando;
    } catch (e) {
      p.fase = "erro";
      p.erro = e.message || String(e);
      pintaPuxar();
      if (S.fs && S.fs.i > (S.fs.passos || []).length) desenhaFS();
      return;
    }
    pintaPuxar();
    p.timer = setInterval(plVerificar, 3000);
  }
  // Zé e iFood saem junto com o Linx (antes o Zé só começava depois, e o iFood era outro botão)
  function plBuscar(p) {
    if (S.bpRodando) cancelarBusca();
    S.bp = {};
    p.busca = true;
    buscarPedidosAgora(p.dia).catch(() => {}).finally(() => {
      p.busca = false;
      if (S.pl === p && p.fase === "rodando") plVerificar();
    });
  }
  // o Linx já veio: repete só o Zé e o iFood
  function plSoPedidos() {
    const p = S.pl;
    if (!p) return;
    if (p.timer) clearInterval(p.timer);
    Object.assign(p, { fase: "rodando", t0: Date.now(), timeout: false });
    plBuscar(p);
    pintaPuxar();
    p.timer = setInterval(plVerificar, 3000);
  }
  async function plVerificar() {
    const p = S.pl;
    if (!p || p.fase !== "rodando") return;
    try {
      const r = await api("GET", "/api/robo/estado");
      const d = r.disparo;
      if (d && d.dia === p.dia && (!p.d || d.em >= p.d.em)) p.d = d;
    } catch (_) {}
    if (p.fase !== "rodando") return;
    // com o Zé já lido pelo site, não precisa esperar o robô ler o Zé outra vez
    const zeOk = S.bp && S.bp.ze && S.bp.ze.html.startsWith("✓");
    if (!p.busca && p.d && (p.d.fim || (p.d.linx && zeOk))) return plTerminou();
    if (Date.now() - p.t0 > PL_MAX_MS) {
      p.timeout = true;
      return plTerminou();
    }
    pintaPuxar();
  }
  async function plTerminou() {
    const p = S.pl;
    clearInterval(p.timer);
    if (p.fase === "fim") return;
    p.fase = "fim";
    try {
      await queue[p.id]; // espera gravar o que chegou do Zé e do iFood antes de recarregar
      await carregar(); // traz os números que o robô gravou
      if (p.d && p.d.ze && p.d.ze.ok && !(S.bp && S.bp.ze && S.bp.ze.html.startsWith("✓"))) {
        const lista = await api("GET", "/api/robo/pendentes");
        p.zePend = (lista || []).find((x) => x.tipo === "ze" && x.texto && x.dia === p.dia) || null;
      }
    } catch (_) {}
    if (S.fs && S.fs.i > (S.fs.passos || []).length && $(".fs-box")) return desenhaFS();
    if ($("#pl-corpo")) pintaPuxar();
    else {
      const ok = p.d && p.d.linx && p.d.linx.ok;
      const L = dLabel(p.id);
      msg(`🤖 ${ok ? "O robô terminou de puxar o Linx" : "O robô não conseguiu ler o Linx"} do turno de ${L.curto}. <button class="btn small primary" type="button" data-pl="ver">Ver resultado</button>`, ok ? "ok" : "");
    }
  }
  // pedidos do Zé que o robô deixou na fila: abre a mesma tela de conferência do "Enviar ao caixa"
  function abrirZeDoRobo(p) {
    if (!p || !p.texto) return;
    if (p.id) S.roboFila = { id: p.id, dia: p.dia };
    S.recebido = { texto: p.texto, plat: "ze" };
    aplicarRecebido();
  }

  /* ---------- v2026.12.14p: botão "Buscar pedidos agora" ----------
     Zé: o site busca direto no Seu Zé (login guardado como segredo no Cloudflare) e importa os pedidos do turno.
     iFood: o site deixa um pedido; a extensão do iFood (navegador já logado) vê em até 1 min, copia a lista da
     página Pedidos e manda; o site lança direto nos turnos (sem janela de conferência). */
  function bpDia() {
    const t = S.sel && S.turnos[S.sel];
    const id = S.sel && /^t-\d{4}-\d{2}-\d{2}$/.test(S.sel) && !(t && t.status === "fechado") ? S.sel : turnoAgora();
    return id.slice(2);
  }
  function bpStatus(qual, html, ruim) {
    S.bp = S.bp || {};
    S.bp[qual] = html ? { html, ruim: !!ruim } : null;
    if ($("#pl-corpo") && S.pl && S.pl.fase === "rodando") pintaPuxar();
    pintaMiniPl();
    const el = $("#bp-" + qual);
    if (el) {
      el.innerHTML = html || "";
      el.className = "bp-st" + (ruim ? " d-bad" : "");
      el.style.cssText = "flex-basis:100%;margin:0";
    }
  }
  function htmlBuscarPedidos() {
    const dia = bpDia();
    const linha = (q) => `<p style="flex-basis:100%;margin:0" class="bp-st${S.bp && S.bp[q] && S.bp[q].ruim ? " d-bad" : ""}" id="bp-${q}">${S.bp && S.bp[q] ? S.bp[q].html : ""}</p>`;
    return `<div class="bp-box" style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:12px 14px;margin:8px 0 12px;border-radius:12px;background:rgba(255,204,0,.14);border:1px solid rgba(0,0,0,.08)">
      <button class="btn primary" type="button" data-buscar-pedidos data-dia="${dia}" ${S.bpRodando ? "disabled" : ""}>🤖 Buscar pedidos agora</button>
      <button class="btn" type="button" data-cancelar-busca ${S.bpRodando ? "" : "hidden"}>✕ Cancelar</button>
      <span class="foot">Turno de <b>${dia.slice(8, 10)}/${dia.slice(5, 7)}</b>. O robô pega os pedidos do Zé e do iFood sozinho.</span>
      ${linha("ze")}${linha("ifood")}
    </div>`;
  }
  function bpBotoes() {
    document.querySelectorAll("[data-buscar-pedidos]").forEach((b) => (b.disabled = !!S.bpRodando));
    document.querySelectorAll("[data-cancelar-busca]").forEach((b) => (b.hidden = !S.bpRodando));
  }
  async function buscarPedidosAgora(diaBotao) {
    if (S.bpRodando) return;
    S.bpRodando = true;
    const run = (S.bpRun = {}); // cada busca tem a sua marca: "Cancelar" ou uma busca nova param a anterior
    bpBotoes();
    // o dia é o que está escrito ao lado do botão (não muda se a tela for atualizada no meio)
    const dia = /^\d{4}-\d{2}-\d{2}$/.test(diaBotao || "") ? diaBotao : bpDia();
    try {
      await Promise.all([bpZe(dia), bpIfood(dia)]);
    } finally {
      if (S.bpRun === run) {
        S.bpRodando = false;
        bpBotoes();
      }
    }
  }
  function cancelarBusca() {
    if (!S.bpRodando) return;
    S.bpRun = null;
    api("POST", "/api/ifood/cancelar", {}).catch(() => {});
    bpStatus("ifood", "iFood: cancelado.");
    if (S.bp && S.bp.ze && /buscando/.test(S.bp.ze.html)) bpStatus("ze", "Zé: cancelado.");
    S.bpRodando = false;
    bpBotoes();
  }
  async function bpZe(dia) {
    const run = S.bpRun;
    bpStatus("ze", "Zé: buscando no Seu Zé…");
    if (S.aud && S.aud["t-" + dia]) delete S.aud["t-" + dia].ze;
    try {
      const r = await api("POST", "/api/ze/buscar", { dia });
      if (S.bpRun !== run) return;
      const ped = (r.pedidos || []).filter((p) => p && p.n && p.dt);
      if (!ped.length)
        return bpStatus("ze", r.lidos ? `Zé: o Seu Zé mandou ${r.lidos} pedido(s), mas nenhum caiu no turno de ${dia.slice(8, 10)}/${dia.slice(5, 7)} (hora recebida: ${esc(r.exemploData || "?")}). Mande este print ao Claude.` : `Zé: o Seu Zé não mandou nenhum pedido para ${dia.slice(8, 10)}/${dia.slice(5, 7)} (período pedido: ${esc(JSON.stringify(r.periodo || {}))}, cookies: ${r.cookies || 0}${r.diag ? ", teste: " + esc(JSON.stringify(r.diag)) : ""}). Se teve venda nesse dia, mande este print ao Claude.`, !!r.lidos);
      // segurança: se veio forma de pagamento que o site não conhece, NÃO importa (senão o "pago pelo app" fica errado)
      // e se NENHUM pedido veio como pago no app (impossível num dia normal), também não importa
      const onl0 = ped.filter((p) => ONLINE.includes(p.p)).length;
      if ((r.desconhecidos || []).length || ped.some((p) => !p.p) || (ped.length >= 15 && !onl0))
        return bpStatus("ze", `Zé: trouxe ${ped.length} pedidos, mas <b>não importei</b>, para não estragar a conta: as formas de pagamento vieram diferentes do esperado (${esc(JSON.stringify(r.tipos || {}))}).${r.diagPag ? ` <small>Diagnóstico: ${esc(JSON.stringify(r.diagPag)).slice(0, 400)}</small>` : ""} Use o <b>Enviar ao caixa</b> no portal do Zé por enquanto e mande este print ao Claude.`, true);
      // trava contra pedido duplicado: o site junta pelo número do pedido. Se o turno já tem pedidos e quase nenhum número
      // bate com os que vieram agora, o número veio num formato diferente → não importa (senão duplicaria tudo)
      const ja = new Set(((S.turnos["t-" + dia] || {}).pedidos || []).map((p) => String(p.n)));
      const batem = ped.filter((p) => ja.has(String(p.n))).length;
      if (ja.size >= 10 && batem < Math.min(ja.size, ped.length) * 0.5)
        return bpStatus("ze", `Zé: trouxe ${ped.length} pedidos, mas <b>não importei</b> para não duplicar: só ${batem} números batem com os ${ja.size} que já estão no turno (ex.: ${esc(String(ped[0].n))}). Mande este print ao Claude.`, true);
      const modal = $("#modal");
      await gravarPedidos(ped, "Zé (Buscar pedidos)", false);
      const doDia = ped.filter((p) => turnoDe(p.dt) === "t-" + dia);
      const entr = doDia.filter(entregue);
      audGuardar("t-" + dia, "ze", { n: entr.length, todos: doDia.length, total: r2(entr.reduce((a, p) => a + (p.t || 0), 0)), em: new Date().toISOString() });
      // gravarPedidos redesenha a tela; a janela continua aberta
      if (modal && !$("#modal")) document.body.appendChild(modal);
      const onl = ped.filter((p) => ONLINE.includes(p.p)).length;
      bpStatus("ze", `✓ Zé: ${ped.length} pedidos importados (${r.entregues || 0} entregues, ${onl} pagos no app), às ${String(r.buscadoEm || "").slice(11, 16)}.`);
    } catch (e) {
      if (S.bpRun !== run) return;
      // v2026.12.14h: sem o login do Zé no Cloudflare (opcional), avisa sem vermelho; o iFood segue funcionando
      if (/ZE_USUARIO/.test(String(e.message || ""))) return bpStatus("ze", "Zé: a busca automática do Zé está desligada (falta o login do Zé no Cloudflare). Use o <b>Enviar ao caixa</b> no portal do Zé.");
      bpStatus("ze", `Zé: não deu certo. ${esc(e.message || String(e))} Use o <b>Enviar ao caixa</b> no portal do Zé enquanto isso.`, true);
    }
  }
  // a extensão pergunta ao site de 1 em 1 minuto: antes de dizer que o computador está desligado, espera ela aparecer
  async function bpEsperaExtensao(em, run) {
    const inicio = Date.now();
    while (Date.now() - inicio < 45000) { // a extensão pergunta ao site de 15 em 15 s
      if (S.bpRun !== run) return true;
      bpStatus("ifood", `iFood: esperando a extensão do iFood responder (até 45 s)… ${Math.round((Date.now() - inicio) / 1000)} s`);
      await new Promise((ok) => setTimeout(ok, 2000));
      const e = await api("GET", "/api/ifood/buscar").catch(() => null);
      if (e && e.pedido && e.pedido.em === em && (e.pedido.atendidoEm || (e.visto && e.visto.em >= em))) return true;
    }
    return false;
  }
  // a extensão está instalada NESTE computador? então ela começa na hora, sem esperar a próxima checagem (até 30 s)
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || !ev.data.sbIfoodAqui) return;
    const ze = /^ze-/.test(ev.data.sbIfoodAqui);
    (S.extAqui = S.extAqui || {})[ze ? "ze" : "ifood"] = String(ev.data.sbIfoodAqui).replace("ze-", "");
    S.ifoodAqui = String(ev.data.sbIfoodAqui);
    (S.semCodigo = S.semCodigo || {})[ze ? "ze" : "ifood"] = !!ev.data.semCodigo; // uma extensão ligada não esconde a outra solta
    S.ifoodSemCodigo = S.semCodigo.ze || S.semCodigo.ifood;
    ifoodLigarSozinho();
  });
  // v2026.12.30r: extensão nova, sem código: o site cria o código e entrega, ninguém digita (01e: com qualquer pessoa logada)
  async function ifoodLigarSozinho() {
    if (!S.ifoodSemCodigo || S.ifoodLigando) return;
    clearTimeout(S.ifoodLigarT);
    if (!S.usuario) return void (S.ifoodLigarT = setTimeout(ifoodLigarSozinho, 5000)); // espera alguém entrar
    S.ifoodLigando = true;
    try {
      const j = await api("POST", "/api/ifood/ligar-extensao", {});
      window.postMessage({ sbIfoodCodigo: j.codigo }, location.origin);
      msg("A extensão do iFood foi ligada ao site neste computador.", "ok");
      setTimeout(() => (S.ifoodLigando = false), 60000); // o site fica dias aberto: se o código cair depois, liga de novo
    } catch (e) { S.ifoodLigando = false; S.ifoodLigarT = setTimeout(ifoodLigarSozinho, 30000); }
  }
  // v2027.01.01e: diz o motivo de verdade. O iFood aberto não basta: quem lê é a extensão, e ela pode estar sem ligação com o site
  // 01h: abre o iFood Parceiros com um toque, no computador em que a pessoa está
  const IFOOD_ABRIR = '<a class="btn small primary if-abrir" href="https://portal.ifood.com.br/orders" target="_blank" rel="noopener">Abrir o iFood Parceiros</a>';
  function bpSemSinal(visto) {
    const em = visto && String(visto.em), desde = em ? ` desde ${em.slice(8, 10)}/${em.slice(5, 7)} às ${em.slice(11, 16)}` : "";
    if ((S.extAqui || {}).ifood) return `iFood: a extensão do iFood está neste computador, mas o site está sem sinal dela${desde}. Atualize esta página (F5), espere 10 segundos e aperte de novo.`;
    // de outro computador ou do celular, abrir o iFood aqui não adianta: quem lê é o Chrome da loja
    return `iFood: <b>Abra o iFood Parceiros no Chrome do computador da loja</b> e aperte de novo. O site está sem sinal dele${desde}.<br>${IFOOD_ABRIR}<br>Já está aberto? Então a extensão está desligada: no mesmo Chrome, abra <b>chrome://extensions</b>, ligue "Sertão Beer - Ler produtos do iFood" e atualize esta página (F5).`;
  }
  const bpChamaExtensao = () => window.postMessage({ sbIfoodAgora: true }, location.origin);
  function bpAvisoLogin(ligado) {
    if (!!S.ifoodLogin === !!ligado) return;
    S.ifoodLogin = !!ligado;
    const onde = S.ifoodAqui ? "neste computador" : "no computador em que o iFood fica aberto";
    S.ifoodLoginTxt = `<b>Falta entrar no iFood.</b><br>A página do iFood está aberta no Chrome, ${onde}. A senha já fica salva: toque em Entrar e digite o <b>código</b> que o iFood mandar. Não precisa voltar aqui: a leitura continua sozinha.${S.ifoodAqui ? `<br>${IFOOD_ABRIR}` : ""}`;
    if (ligado) msg(S.ifoodLoginTxt, "info");
    else if (/Falta entrar no iFood/.test(($("#msg") || {}).innerHTML || "")) msg("");
    if ($("#pl-corpo")) pintaPuxar();
    pintaMiniPl();
  }
  async function bpIfood(dia, repetindo) {
    const run = S.bpRun;
    const id = "t-" + dia;
    const vivo = (e) => e && e.visto && Date.parse(String(e.agora) + "-03:00") - Date.parse(String(e.visto.em) + "-03:00") < 7 * 60000;
    if (S.aud && S.aud[id]) delete S.aud[id].ifood;
    bpStatus("ifood", repetindo ? "iFood: faltou pedido na 1ª leitura, lendo de novo…" : "iFood: chamando a leitura do iFood…");
    try {
      const em = (await api("POST", "/api/ifood/buscar", { dia })).pedido.em;
      bpChamaExtensao();
      const e0 = await api("GET", "/api/ifood/buscar").catch(() => null);
      if (e0 && !vivo(e0) && !(await bpEsperaExtensao(em, run)))
        return bpStatus("ifood", bpSemSinal(e0.visto), true);
      if (S.bpRun !== run) return;
      const inicio = Date.now();
      let limite = 7 * 60000;
      while (Date.now() - inicio < limite) {
        // 01h: com a página já pronta os pedidos chegam em segundos: no começo olha mais vezes
        await new Promise((ok) => setTimeout(ok, Date.now() - inicio < 20000 ? 1000 : 2500));
        if (S.bpRun !== run) return;
        const e = await api("GET", "/api/ifood/buscar?pedido=" + encodeURIComponent(em)).catch(() => null);
        if (!e || !e.pedido) continue;
        // outra pessoa apertou o botão depois: a leitura dela vale para as duas telas
        if (e.pedido.em !== em) {
          if (!e.pedido.auto && e.pedido.em > em) return bpStatus("ifood", `iFood: ${esc(e.pedido.por || "outra pessoa")} pediu uma leitura mais nova; os pedidos chegam por ela.`);
          continue;
        }
        const st = e.estado && e.estado.pedidoEm === em ? e.estado : null;
        if (st) bpAvisoLogin(false);
        if (st && st.erro) return bpStatus("ifood", `iFood: não deu certo. ${esc(st.erro)}`, true);
        if (st && e.fila && e.fila.texto) return await bpIfoodChegou(id, e.fila.texto, st, run, repetindo);
        const an = e.andamento && e.andamento.pedidoEm === em ? e.andamento : null;
        const login = !!(an && an.login);
        if (login) limite = 15 * 60000; // dá tempo de achar o celular e digitar o código
        bpAvisoLogin(login);
        const seg = Math.round((Date.now() - inicio) / 1000);
        bpStatus("ifood", login ? "iFood: esperando você entrar no iFood e digitar o código." : `iFood: ${an ? esc(an.texto) : e.pedido.atendidoEm ? "lendo os pedidos" : "esperando o Chrome do iFood responder"} · ${seg} s`, false);
      }
      bpStatus("ifood", S.ifoodLogin ? "iFood: ninguém entrou no iFood a tempo. Entre no iFood no Chrome e aperte de novo." : "iFood: o Chrome do iFood não respondeu em 7 minutos. Aperte de novo; se repetir, avise o administrador.", true);
    } catch (e) {
      if (S.bpRun !== run) return;
      bpStatus("ifood", `iFood: não consegui pedir. ${esc(e.message || String(e))}`, true);
    } finally {
      if (S.bpRun === run) bpAvisoLogin(false);
    }
  }
  async function bpIfoodChegou(id, texto, st, run, repetindo) {
    const v3 = lerIfoodV3(texto);
    // lança direto nos turnos, sem abrir a janela de conferência (pedido do Tálisson, 14/12)
    S.ifDia = hojeISO(); // lista sem data = pedidos de hoje (a página acabou de ser lida)
    const todos = lerIfood(texto);
    S.ifDia = null;
    if (!todos.length && !v3) {
      bpStatus("ifood", "iFood: a lista chegou, mas não reconheci os pedidos. Avise o administrador.", true);
      return;
    }
    if (S.bpRun !== run) return;
    // só o turno pedido: a lista também traz pedidos de outros dias, que não estão inteiros nela
    const peds = todos.filter((p) => !p.dt || turnoDe(p.dt) === id);
    const validos = peds.filter((p) => !p.cancel);
    if (v3) {
      // o iFood diz quantos pedidos teve em cada dia: confere se vieram todos os dias que entram neste turno
      const seg = isoLocal(new Date(Date.parse(id.slice(2) + "T12:00:00") + 864e5)).slice(0, 10);
      const falta = v3.dias.filter((d) => (d.d === id.slice(2) || d.d === seg) && (d.veio !== d.n || d.ok === false)).map((d) => ({ d: d.d, n: d.n, veio: d.veio }));
      const inteiro = v3.completo && !falta.length;
      audGuardar(id, "ifood", { n: validos.length, total: r2(validos.reduce((a, p) => a + (p.pg || 0), 0)), inteiro, falta, em: new Date().toISOString() });
      if (!inteiro && !repetindo) return bpIfood(id.slice(2), true);
    } else audGuardar(id, "ifood", { n: validos.length, total: r2(validos.reduce((a, p) => a + (p.pg || 0), 0)), inteiro: null, em: new Date().toISOString() });
    const fechado = (S.turnos[id] || {}).status === "fechado";
    const sel = S.sel;
    if (validos.length && !fechado) {
      const modal = $("#modal");
      S.ifLista = peds;
      await importarIfood(true);
      if (modal && !$("#modal")) document.body.appendChild(modal);
      if (sel && S.sel !== sel && S.turnos[sel]) S.sel = sel;
    }
    const canc = peds.length - validos.length;
    const pi = ((S.aud || {})[id] || {}).ifood;
    if (pi && pi.inteiro === false) return bpStatus("ifood", `iFood: lancei ${validos.length} pedido(s), mas <b>faltou pedido</b> mesmo lendo 2 vezes. Aperte de novo daqui a pouco.`, true);
    bpStatus("ifood", `✓ iFood: ${validos.length ? `${validos.length} pedido(s)` : "nenhum pedido neste turno"}${canc ? ` (${canc} cancelado(s) fora da conta)` : ""}, às ${String(st.em || "").slice(11, 16)}${fechado ? ". O turno já estava fechado: só conferi" : ""}.`);
  }

  /* ---------- v2026.12.29i: ROBÔ AUDITOR ----------
     Depois que o Linx, o Zé e o iFood chegam, confere se o que está gravado no turno é o mesmo que cada um mandou:
     quantidade e total. Só diz "conferido" quando tem a prova; sem prova, diz que não deu para conferir. */
  function audGuardar(id, qual, v) {
    S.aud = S.aud || {};
    (S.aud[id] = S.aud[id] || {})[qual] = v;
    const t = S.turnos[id];
    if (t && t.status !== "fechado") {
      t.entradas = t.entradas || {};
      t.entradas.auditoria = Object.assign({}, t.entradas.auditoria, { [qual]: v });
      write(id, () => api("PATCH", "/api/turnos/" + id, { entradas: { auditoria: { [qual]: v } } }));
    }
  }
  function auditar(id) {
    const t = S.turnos[id];
    const out = [];
    const add = (q, st, txt) => out.push({ q, st, txt });
    if (!t) return out;
    const e = t.entradas || {};
    const prova = Object.assign({}, e.auditoria, (S.aud || {})[id]);
    const perto = (a, b) => Math.abs(r2((a || 0) - (b || 0))) < 0.05;
    const quanto = (dif, total) => (dif > 0 ? `faltam ${dif}` : dif < 0 ? `${-dif} a mais` : `total diferente em ${brl(Math.abs(total))}`);
    // Linx: as sangrias uma a uma e as vendas uma a uma têm que dar o fechamento
    const lx = e.linx;
    if (!lx || !lx.lidoEm) add("Linx", "espera", "ainda não foi lido");
    else if (lx.semTurno) add("Linx", "ruim", "o caixa deste dia ainda não aparece fechado no Linx");
    else {
      const erros = [];
      const ls = (lx.sangrias || []).filter((x) => x.valor != null);
      if (lx.sangria != null && !perto(somaV(ls, "valor"), lx.sangria)) erros.push(`as ${ls.length} sangrias somam ${brl(somaV(ls, "valor"))} e o fechamento diz ${brl(lx.sangria)}`);
      const rel = lx.pagamentos && Array.isArray(lx.pagamentos.vendas) ? lx.pagamentos.vendas.filter((x) => !x.ve || x.ve === t.data) : [];
      if (rel.length && !e.linxJunto) {
        const soma = {};
        for (const x of rel) {
          const f = formaDoRel(x.f) || "outras";
          soma[f] = r2((soma[f] || 0) + (x.v || 0));
        }
        const nomes = { din: "Dinheiro", deb: "Débito", cre: "Crédito", pix: "Pix", vale: "Vale", ze: "Zé Delivery" };
        const fech = Object.assign({}, lx.formas, { ze: lx.ze });
        for (const k of Object.keys(nomes)) if (!perto(soma[k], fech[k])) erros.push(`${nomes[k]}: as vendas somam ${brl(soma[k] || 0)} e o fechamento diz ${brl(fech[k] || 0)}`);
      }
      if (erros.length) add("Linx", "ruim", erros.join("; "));
      else if (rel.length) add("Linx", "ok", `${rel.length} vendas e ${ls.length} sangrias batem com o fechamento`);
      else add("Linx", "espera", `${ls.length} sangrias batem; a lista de vendas não veio, então as formas não foram conferidas`);
    }
    const lista = (q, gravados, total, p, oque) => {
      const dn = p.n - gravados.length;
      if (dn || !perto(total, p.total)) add(q, "ruim", `${quanto(dn, r2(p.total - total))} no turno: ${oque} ${p.n} pedido(s), ${brl(p.total)}; aqui tem ${gravados.length}, ${brl(total)}`);
      else return true;
    };
    const pz = prova.ze;
    const gz = (t.pedidos || []).filter((p) => entregue(p) && !p.m);
    if (!pz) add("Zé", "espera", "sem a leitura direta do Zé para comparar");
    else if (lista("Zé", gz, r2(gz.reduce((a, p) => a + (p.t || 0), 0)), pz, "o Zé mandou")) add("Zé", "ok", `${pz.n} pedidos entregues, ${brl(pz.total)}`);
    const pi = prova.ifood;
    const gi = (t.ifoodPedidos || []).filter((p) => !p.cancel && !p.add);
    if (!pi) add("iFood", "espera", "sem a leitura do iFood para comparar");
    else if (pi.inteiro === false) add("iFood", "ruim", pi.falta && pi.falta.length ? `leitura incompleta: ${pi.falta.map((f) => `dia ${f.d.slice(8, 10)}/${f.d.slice(5, 7)} o iFood tem ${f.n} pedido(s) e vieram ${f.veio}`).join("; ")}` : "leitura incompleta: não cheguei até o começo do turno");
    else if (lista("iFood", gi, r2(gi.reduce((a, p) => a + (p.pg || 0), 0)), pi, "o iFood mandou")) {
      if (pi.inteiro) add("iFood", "ok", pi.n ? `${pi.n} pedidos, ${brl(pi.total)} pagos pelos clientes` : "nenhum pedido neste turno");
      else add("iFood", "espera", `${pi.n} pedidos lançados; a extensão antiga não informa o total do dia para conferir`);
    }
    return out;
  }
  function htmlAuditor(id) {
    const l = auditar(id);
    if (!l.length) return "";
    const ruim = l.some((x) => x.st === "ruim"), espera = l.some((x) => x.st === "espera");
    return `<div class="aud"><p class="aud-tit">Robô auditor: ${ruim ? "achei diferença na leitura" : espera ? "conferi uma parte" : "puxou tudo certo"}</p><ul class="pl-lista">${l
      .map((x) => `<li class="pl-et ${x.st === "ok" ? "ok" : x.st === "ruim" ? "bad" : ""}"><span class="pl-ic">${x.st === "ok" ? "✓" : x.st === "ruim" ? "!" : "–"}</span><span><b>${x.q}</b><small>${esc(x.txt)}</small></span></li>`)
      .join("")}</ul></div>`;
  }
  document.addEventListener("click", (ev) => {
    if (ev.target.closest && ev.target.closest("[data-cancelar-busca]")) {
      ev.preventDefault();
      cancelarBusca();
      return;
    }
    const b = ev.target.closest && ev.target.closest("[data-buscar-pedidos]");
    if (!b) return;
    ev.preventDefault();
    buscarPedidosAgora(b.dataset.dia);
  });

  function abrirReceber() {
    fecharModal();
    const u = ultimosRecebimentos();
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<div class="modal-box receber" role="dialog" aria-modal="true" aria-labelledby="rc-t">
      <div class="rc-topo"><span class="pilha grande">${selo("ze")}${selo("ifood")}</span><div><h3 id="rc-t">Receber pedidos</h3><p class="foot">Faça isso algumas vezes ao longo do dia. Pedido repetido não duplica.</p></div></div>
      ${htmlBuscarPedidos()}
      <p class="foot" style="margin:0 0 6px">Ou do jeito de antes:</p>
      <div class="rc-cards">
        <article class="fonte-card">
          <header>${selo("ze")}<div><b>Zé Delivery</b><small>${u.ze ? "Último: " + quandoTxt(u.ze) : "Nada recebido ainda"}</small></div></header>
          <ol class="rc-ol"><li>Abra o portal do Zé em <b>Histórico de pedidos</b>.</li><li>Escolha o <b>dia de hoje</b> e o maior número em <b>itens por página</b>.</li><li>Clique em <b>Enviar ao caixa</b> (na barra de favoritos, no alto).</li><li>Aqui no site, clique em <b>Importar</b>.</li></ol>
        </article>
        <article class="fonte-card">
          <header>${selo("ifood")}<div><b>iFood</b><small>${u.ifood ? "Último: " + quandoTxt(u.ifood) : "Nada recebido ainda"}</small></div></header>
          <ol class="rc-ol"><li>Abra o <b>Portal do Parceiro</b> no navegador (não o App Separador), em <b>Pedidos</b>.</li><li>Em <b>Período</b>, escolha o dia.</li><li>Clique em <b>Enviar ao caixa</b> (na barra de favoritos).</li><li>Aqui no site, clique em <b>Lançar nos turnos</b>.</li></ol>
        </article>
      </div>
      <details class="rc-mais"><summary>O botão "Enviar ao caixa" não está na barra de favoritos?</summary>
        <div class="rc-passo"><p>Aperte <b>Ctrl+Shift+B</b> para mostrar a barra. Depois <b>clique, segure e arraste</b> este botão até a barra:</p><a class="btn primary atalho-btn" data-atalho href="${esc(atalhoCaixa())}" title="Arraste para a barra de favoritos">Enviar ao caixa</a></div>
        <p class="rc-dica" hidden>Esse botão não funciona com clique aqui dentro: <b>arraste</b> ele para a barra de favoritos.</p>
        <p class="foot">Outras opções: <button class="link" type="button" data-receber="ze">colar o texto do Zé</button> · <button class="link" type="button" data-receber="ifood">colar o texto do iFood</button></p>
      </details>
      <div class="actions"><button class="btn primary" type="button" data-act="fechar-modal">Entendi</button></div>
    </div>`;
    document.body.appendChild(div);
    pintaMarcas();
  }

  /* ---------- pedidos do iFood ----------
     Lê o texto da lista de pedidos do iFood (favorito ou Ctrl+A / Ctrl+C), separa cada pedido pelo
     número (#1234), pega data, hora, forma de pagamento e valor, e soma por turno e por forma.
     Os pedidos ficam guardados no turno (ifoodPedidos) para que mandar a mesma página de novo,
     ou várias páginas, não duplique nada. */
  const IF_COD = [
    ["din", "Dinheiro"],
    ["deb", "Débito"],
    ["cre", "Crédito"],
    ["pix", "Pix"],
    ["vale", "Vale"],
    ["app", "Online (app)"],
  ];
  function idFormaIfood(cod) {
    if (!IF_COD.some(([c]) => c === cod)) return null;
    const fs = formas().filter((f) => f.ativo !== false);
    const exata = fs.find((f) => f.id === cod);
    if (exata) return exata.id;
    const tipo = { din: "dinheiro", app: "online" }[cod] || "maquininha";
    const t = fs.find((f) => f.tipo === tipo);
    return t ? t.id : null;
  }
  function parseIfood(txt) {
    const pad = (n) => String(n).padStart(2, "0");
    const hoje = new Date();
    const isoDe = (d, m, y) => {
      if (m < 1 || m > 12 || d < 1 || d > 31) return null;
      return `${y}-${pad(m)}-${pad(d)}`;
    };
    const ontem = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 1);
    const leData = (l) => {
      const m = l.match(/(?<![\d,.])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d,])/);
      if (m) {
        let y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : hoje.getFullYear();
        if (!m[3] && new Date(y, +m[2] - 1, +m[1]) > new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 1)) y--;
        return isoDe(+m[1], +m[2], y);
      }
      if (/^hoje\b/i.test(l)) return isoDe(hoje.getDate(), hoje.getMonth() + 1, hoje.getFullYear());
      if (/^ontem\b/i.test(l)) return isoDe(ontem.getDate(), ontem.getMonth() + 1, ontem.getFullYear());
      return null;
    };
    const leHora = (l) => {
      const m = l.match(/(?<![\d,])([01]?\d|2[0-3])(?:h|:)([0-5]\d)(?!\d)/);
      return m ? `${pad(m[1])}:${m[2]}` : null;
    };
    const texto = String(txt || "")
      .replace(/ /g, " ")
      .replace(/(pedido\s*n[º°o]\.?\s*#?\s*\d{3,6})(?!\d)/gi, "\n$1\n")
      .replace(/(?<!pedido\s*n[º°o]\.?\s*)#\s?(\d{3,6})(?!\d)/gi, "\n#$1\n")
      .replace(/(R\$\s*-?[\d.]+,\d{2})(?=\S)/g, "$1\n");
    const linhas = texto
      .split(/\r?\n|\t/)
      .map((x) => x.replace(/^[•·●\s]+/, "").trim())
      .filter(Boolean);
    const out = [];
    let cur = null;
    let ctx = null;
    const reNum = /^(?:#|pedido\s*(?:n[º°o]\.?\s*)?#?|n[º°o]\.?\s*#?)\s*(\d{3,6})$/i;
    const fecha = () => {
      if (!cur) return;
      const L = cur.linhas;
      const b = L.join("\n").toLowerCase();
      let v = null;
      L.forEach((l, i) => {
        if (v == null && /total/i.test(l) && !/sub\s*-?total/i.test(l)) {
          const m = (l + " " + (L[i + 1] || "")).match(/R\$\s*([\d.]+,\d{2})/);
          if (m) v = parseMoney(m[1]);
        }
      });
      if (v == null) {
        const vals = L.filter((l) => !/troco/i.test(l)).flatMap((l) => [...l.matchAll(/R\$\s*([\d.]+,\d{2})/g)].map((m) => parseMoney(m[1])));
        if (vals.length) v = Math.max(...vals);
      }
      if (v != null && v > 0) {
        const cancel = /cancelad|recusad|estornad/.test(b);
        let cod = "?";
        if (/pago (pelo|no) app|pagamento (online|pelo app|no app)|pago online|\bonline\b/.test(b)) cod = "app";
        else if (/dinheiro/.test(b)) cod = "din";
        else if (/d[ée]bito/.test(b)) cod = "deb";
        else if (/cr[ée]dito/.test(b)) cod = "cre";
        else if (/\bpix\b/.test(b)) cod = "pix";
        else if (/\bvale\b|refei[cç]|alimenta[cç]|ticket|sodexo|alelo|pluxee|\bvr\b|\bva\b/.test(b)) cod = "vale";
        const data = cur.data || cur.ctx || null;
        out.push({ n: cur.n, dt: data ? `${data}T${cur.hora || "12:00"}:00` : null, v: r2(v), cod, cancel });
      }
      cur = null;
    };
    for (const l of linhas) {
      const mN = l.match(reNum);
      if (mN) {
        fecha();
        cur = { n: mN[1], linhas: [], data: null, hora: null, ctx, valor: false };
        continue;
      }
      const d = leData(l);
      const h = leHora(l.replace(/R\$\s*-?[\d.,]+/g, ""));
      if (!cur) {
        if (d) ctx = d;
        continue;
      }
      if (d && h) {
        if (!cur.data) {
          cur.data = d;
          cur.hora = h;
        }
      } else if (d) {
        // data sozinha: antes do valor é a data do pedido; depois, é o título do próximo grupo de pedidos
        if (!cur.valor && !cur.data) cur.data = d;
        else ctx = d;
      } else if (h && !cur.hora) cur.hora = h;
      if (/R\$/.test(l)) cur.valor = true;
      cur.linhas.push(l);
    }
    fecha();
    return out;
  }
  // Planilha do botão "Exportar" do Portal do Parceiro (Pedidos). Colunas usadas:
  // ID COMPLETO / ID CURTO DO PEDIDO, DATA E HORA DO PEDIDO, STATUS FINAL DO PEDIDO, VALOR DOS ITENS,
  // TAXA DE ENTREGA PAGA PELO CLIENTE, TOTAL PAGO PELO CLIENTE, TAXAS E COMISSOES, VALOR LIQUIDO, FORMA DE PAGAMENTO.
  // lista dos pedidos do iFood do turno (aba Pedidos)
  function htmlPedidosIfood(t) {
    const fech = t.status === "fechado";
    const l = (t.ifoodPedidos || []).slice().sort((a, b) => ((a.dt || "") < (b.dt || "") ? -1 : 1));
    const NOME = { app: "Pago no app", din: "Dinheiro na entrega", vale: "Vale-refeição", deb: "Débito na entrega", cre: "Crédito na entrega", pix: "Pix na entrega", "?": "Não informado" };
    const val = l.filter((p) => !p.cancel);
    const tot = r2(val.reduce((a, p) => a + (p.v || 0), 0));
    const linhas = l
      .map(
        (p) =>
          `<tr${p.cancel ? ' class="fora"' : ""}><td class="num">${p.dt ? p.dt.slice(8, 10) + "/" + p.dt.slice(5, 7) + " " + p.dt.slice(11, 16) : "—"}</td><td><b class="mono">#${esc(p.n)}</b></td><td>${p.cancel ? '<span class="d-bad">Cancelado</span>' : "Concluído"}</td><td>${esc(NOME[p.cod] || p.cod || "—")}</td><td class="r num">${p.pg != null ? brl(p.pg) : "—"}</td><td class="r num"><b>${brl(p.v || 0)}</b>${p.man ? ' <span class="foot" title="Corrigido à mão' + (p.por ? " por " + esc(p.por) : "") + '">(editado)</span>' : ""}</td>${fech ? "" : `<td style="white-space:nowrap"><button class="btn small" type="button" data-ed-if="${esc(p.k || p.n)}">Editar</button>${p.add ? ` <button class="btn small" type="button" data-rm-if="${esc(p.k || p.n)}">Remover</button>` : ""}</td>`}</tr>`,
      )
      .join("");
    return `<section class="sec"><h3 class="com-selo">${selo("ifood")}Pedidos do iFood</h3>${fech ? "" : '<div class="toolbar"><button class="btn small" type="button" data-act="novo-if">Adicionar pedido</button></div>'}${
      l.length
        ? `<p class="lead">${val.length} pedido(s) · ${brl(tot)} (valor líquido, que o iFood repassa à loja).${l.length > val.length ? ` ${l.length - val.length} cancelado(s) não entram na conta.` : ""}</p><div class="tablewrap"><table><thead><tr><th>Data e hora</th><th>Pedido</th><th>Situação</th><th>Pagamento</th><th class="r">Pago pelo cliente</th><th class="r">Líquido (entra na conta)</th>${fech ? "" : "<th></th>"}</tr></thead><tbody>${linhas}</tbody></table></div>`
        : '<p class="lead">Nenhum pedido do iFood neste turno. Para trazer, use o <b>Enviar ao caixa</b> na página Pedidos do Portal do Parceiro.</p>'
    }</section>`;
  }
  function codPagamentoIfood(fp) {
    const s = String(fp || "").toLowerCase();
    if (!s.trim()) return "?";
    if (/via app|online|pelo app|no app/.test(s)) return "app";
    if (/dinheiro/.test(s)) return "din";
    if (/vale|refei|alimenta|ticket|sodexo|alelo|pluxee/.test(s)) return "vale";
    if (/d[ée]bito/.test(s)) return "deb";
    if (/cr[ée]dito/.test(s)) return "cre";
    if (/\bpix\b/.test(s)) return "pix";
    return "?";
  }
  function parsePlanilhaIfood(rows) {
    const norm = (x) =>
      String(x == null ? "" : x)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .replace(/\s+/g, " ")
        .trim();
    let hi = -1;
    for (let i = 0; i < Math.min(rows.length, 8); i++) {
      const h = (rows[i] || []).map(norm);
      if (h.some((c) => c.startsWith("ID CURTO DO PEDIDO")) || (h.some((c) => c.startsWith("FORMA DE PAGAMENTO")) && h.some((c) => c.startsWith("TOTAL PAGO PELO CLIENTE")))) {
        hi = i;
        break;
      }
    }
    if (hi < 0) return null;
    const h = rows[hi].map(norm);
    const col = (ini) => h.findIndex((c) => c.startsWith(ini));
    const C = {
      id: col("ID COMPLETO DO PEDIDO"),
      curto: col("ID CURTO DO PEDIDO"),
      data: col("DATA E HORA DO PEDIDO"),
      st: col("STATUS FINAL DO PEDIDO"),
      itens: col("VALOR DOS ITENS"),
      entrega: col("TAXA DE ENTREGA PAGA PELO CLIENTE"),
      pago: col("TOTAL PAGO PELO CLIENTE"),
      taxas: col("TAXAS E COMISSOES"),
      liq: col("VALOR LIQUIDO"),
      fp: col("FORMA DE PAGAMENTO"),
    };
    const num = (r, c) => {
      if (c < 0) return 0;
      const v = r[c];
      if (typeof v === "number") return v;
      return parseMoney(v) || 0;
    };
    const pad = (n) => String(n).padStart(2, "0");
    const out = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r || !r.some((x) => x != null && x !== "")) continue;
      const bruto = C.data >= 0 ? r[C.data] : null;
      let dt = null;
      if (bruto instanceof Date && !isNaN(bruto))
        dt = `${bruto.getFullYear()}-${pad(bruto.getMonth() + 1)}-${pad(bruto.getDate())}T${pad(bruto.getHours())}:${pad(bruto.getMinutes())}:00`;
      else {
        const m = String(bruto || "").match(/(\d{2})\/(\d{2})\/(\d{4})\D+(\d{1,2}):(\d{2})/);
        if (m) dt = `${m[3]}-${m[2]}-${m[1]}T${pad(m[4])}:${m[5]}:00`;
      }
      const curto = C.curto >= 0 && r[C.curto] != null ? String(r[C.curto]).trim() : "";
      const k = C.id >= 0 && r[C.id] ? String(r[C.id]).trim() : curto + "|" + (dt || "");
      const cod = codPagamentoIfood(C.fp >= 0 ? r[C.fp] : "");
      const itens = num(r, C.itens),
        entrega = num(r, C.entrega),
        pago = num(r, C.pago),
        taxas = Math.abs(num(r, C.taxas)),
        liq = num(r, C.liq);
      // pago no app: o valor líquido do pedido, que é o que o iFood deposita na conta (já sem as taxas),
      // igual à coluna "Total líquido" do portal; pago na entrega: o que o cliente entrega na hora
      const v = cod === "app" ? r2(liq || itens + entrega - taxas) : r2(pago || itens + entrega);
      const st = norm(C.st >= 0 ? r[C.st] : "");
      out.push({ n: curto || k.slice(0, 8), k, dt, v, cod, cancel: st === "CANCELADO", tx: r2(taxas), liq: r2(liq), pg: r2(pago), it: C.itens >= 0 ? r2(itens) : null, en: C.entrega >= 0 ? r2(entrega) : null, fp: C.fp >= 0 ? String(r[C.fp] || "") : "" });
    }
    return out;
  }
  // Lista "Pedidos" do Portal do Parceiro (favorito Enviar ao caixa ou Ctrl+A/Ctrl+C).
  // Cada linha: hora · iFood · nº · status · valor bruto · valor líquido. A lista não mostra a forma de
  // pagamento: entra tudo como "pago no app" (quase todos os pedidos do iFood da loja são pagos no app).
  function parsePortalIfood(txt) {
    const pad = (n) => String(n).padStart(2, "0");
    const iso = (d, m, y) => {
      y = y ? (String(y).length === 2 ? 2000 + +y : +y) : new Date().getFullYear();
      return +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null;
    };
    const din = (x) => parseMoney(x.replace(/R\$\s*/, ""));
    const L = String(txt || "")
      .replace(/\u00a0/g, " ")
      .split(/\r?\n|\t/)
      .map((x) => x.trim())
      .filter(Boolean);
    const reHora = /^(?:(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s*[-–,]?\s*)?([01]?\d|2[0-3]):([0-5]\d)$/;
    const reData = /^(?:\D{0,15}\s)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/;
    const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
    const reExt = new RegExp("^(?:\\D{0,15}\\s)?(\\d{1,2})\\s+de\\s+(" + MESES.join("|") + ")(?:\\s+de\\s+(\\d{4}))?$", "i");
    const diaRel = (k) => {
      const d = new Date();
      d.setDate(d.getDate() - k);
      return iso(d.getDate(), d.getMonth() + 1, d.getFullYear());
    };
    const reVal = /^(?:-?R\$\s*-?[\d.]+,\d{2}\s*)+$/;
    const out = [];
    let cur = null,
      ctx = null;
    const fecha = () => {
      if (cur && cur.n && cur.vals.length) {
        const data = cur.data || ctx;
        out.push({ n: cur.n, h: cur.hora, dt: data ? `${data}T${cur.hora}:00` : null, vals: cur.vals, cancel: cur.cancel });
      }
      cur = null;
    };
    for (const l of L) {
      const mh = l.match(reHora);
      if (mh) {
        fecha();
        cur = { data: mh[1] ? iso(mh[1], mh[2], mh[3]) : null, hora: `${pad(mh[4])}:${mh[5]}`, n: null, vals: [], cancel: false };
        continue;
      }
      const md = l.match(reData);
      const me = !md && l.match(reExt);
      const rel = /^hoje$/i.test(l) ? 0 : /^ontem$/i.test(l) ? 1 : null;
      if (md || me || rel != null) {
        fecha();
        ctx = md ? iso(md[1], md[2], md[3]) : me ? iso(me[1], MESES.indexOf(me[2].toLowerCase()) + 1, me[3]) : diaRel(rel);
        continue;
      }
      if (!cur) continue;
      if (!cur.n && /^#?\d{3,6}$/.test(l)) cur.n = l.replace("#", "");
      else if (reVal.test(l)) cur.vals.push(...[...l.matchAll(/-?R\$\s*-?[\d.]+,\d{2}/g)].map((m) => din(m[0])));
      else if (/cancelad|recusad|estornad/i.test(l)) cur.cancel = true;
    }
    fecha();
    const mt = String(txt || "").match(/total\s+l[ií]quido[^\d-]{0,20}(-?[\d.]+,\d{2})/i);
    const totalLiq = mt ? parseMoney(mt[1]) : null;
    // coluna do líquido: a 2ª (bruto, líquido); se o "Total líquido" do portal bater com a 1ª, usa a 1ª
    let col = 1;
    if (totalLiq != null) {
      const soma = (i) => r2(out.filter((p) => !p.cancel).reduce((a, p) => a + (p.vals[i] != null ? p.vals[i] : p.vals[0]), 0));
      if (Math.abs(soma(0) - totalLiq) < 0.02 && Math.abs(soma(1) - totalLiq) >= 0.02) col = 0;
    }
    const peds = out.map((p) => {
      const v = p.vals[col] != null ? p.vals[col] : p.vals[0];
      return { n: p.n, h: p.h, dt: p.dt, v: r2(v), cod: "app", cancel: p.cancel, liq: r2(v), pg: r2(p.vals[0]) };
    });
    return { peds, totalLiq };
  }
  function ontemISO() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  // Lê o texto recebido: primeiro tenta a lista do Portal do Parceiro; senão, o formato antigo.
  // v2026.12.29i (extensão v3): a lista vem pronta da própria página do iFood, com o valor que o cliente pagou, a forma
  // de pagamento e quantos pedidos e reais o iFood diz que teve em cada dia (é com isso que o robô auditor confere).
  const IF_MARCA = "SB-IFOOD-3 ";
  function lerIfoodV3(txt) {
    const x = String(txt || "");
    if (!x.startsWith(IF_MARCA)) return null;
    let j;
    try {
      j = JSON.parse(x.slice(IF_MARCA.length));
    } catch (_) {
      return null;
    }
    const local = (iso) => {
      const s = String(iso || "");
      if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return s.slice(0, 19); // já veio na hora daqui
      const t = Date.parse(s);
      return isNaN(t) ? "" : new Date(t - 3 * 3600000).toISOString().slice(0, 19);
    };
    const forma = (l) => {
      const naEntrega = (l || []).find((m) => m[1] && m[1] !== "IFOOD");
      if (!naEntrega) return "app";
      const m = String(naEntrega[0]).toUpperCase();
      return /CASH|DINHEIRO/.test(m) ? "din" : /DEBIT/.test(m) ? "deb" : /CREDIT/.test(m) ? "cre" : /PIX/.test(m) ? "pix" : /VOUCHER|MEAL|FOOD/.test(m) ? "vale" : "?";
    };
    const peds = (j.pedidos || [])
      .map((o) => {
        const it = o.it == null ? null : r2(o.it), pg = o.pg == null ? it : r2(o.pg);
        const cancel = /CANCEL|REJECT|DECLIN/i.test(o.st || "");
        // "A Faturar": o iFood ainda não calculou o líquido; vale o valor dos produtos até a próxima leitura
        const v = o.liq != null && o.liq > 0 ? r2(o.liq) : it != null ? it : pg || 0;
        const p = { n: String(o.n), k: String(o.id), dt: local(o.dt), v, cod: forma(o.m), cancel, liq: v, pg };
        p.h = p.dt.slice(11, 16);
        if (it != null) p.it = it;
        if (it != null && pg != null) p.en = Math.max(0, r2(pg - it));
        return p;
      })
      .filter((p) => p.dt && p.n);
    return { peds, dias: j.dias || [], completo: !!j.completo };
  }
  function lerIfood(txt) {
    const v3 = lerIfoodV3(txt);
    if (v3) {
      S.ifPortal = null;
      return v3.peds;
    }
    const pp = parsePortalIfood(txt);
    const portal = pp.peds.length && (/total\s+l[ií]quido|valor\s+bruto|valor\s+l[ií]quido|valor\s+das?\s+vendas?/i.test(txt) || !parseIfood(txt).some((p) => !p.cancel));
    S.ifPortal = portal ? pp : null;
    if (!portal) return parseIfood(txt);
    const dia = S.ifDia || ontemISO();
    return pp.peds.map((p) => (p.dt ? p : Object.assign({}, p, { dt: `${dia}T${p.h}:00` })));
  }
  function gruposIfood(peds, comCancel) {
    const reserva = S.sel || "t-" + hojeISO();
    const g = {};
    for (const p of peds) {
      if (p.cancel && !comCancel) continue;
      const id = p.dt ? turnoDe(p.dt) : reserva;
      (g[id] = g[id] || []).push(p);
    }
    return g;
  }
  function abrirIfood(texto, lista, arquivo) {
    fecharModal();
    S.ifLista = lista || null;
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-ifood" autocomplete="off" style="max-width:900px">
      <div class="rc-topo">${selo("ifood")}<div><h3>Pedidos do iFood</h3><p class="foot">O site soma os pedidos de cada turno por forma de pagamento e preenche a seção iFood. Pedidos cancelados não entram.</p></div></div>
      <textarea id="if-txt" rows="5" style="width:100%" placeholder="Cole aqui a lista de pedidos do iFood (Ctrl+A e Ctrl+C na página de pedidos), ou use o favorito Enviar ao caixa"></textarea>
      <div class="field if-dia" id="if-dia-box" hidden><label for="if-dia">Dia dos pedidos</label><input type="date" id="if-dia"></div>
      <div id="if-res" class="if-res" aria-live="polite"></div>
      <div class="actions"><button class="btn" type="button" data-act="fechar-modal">Cancelar</button><button class="btn primary" type="submit" id="if-ok" disabled>Lançar nos turnos</button></div>
    </form>`;
    document.body.appendChild(div);
    pintaMarcas();
    $("#if-txt").value = texto || "";
    S.ifDia = null;
    $("#if-dia").value = ontemISO();
    $("#if-dia").addEventListener("change", (e) => {
      S.ifDia = e.target.value || null;
      infoIfood();
    });
    if (S.ifLista) {
      $("#if-txt").hidden = true;
      $("#if-res").insertAdjacentHTML("beforebegin", `<p class="foot">Planilha: <b>${esc(arquivo || "relatório do iFood")}</b> · ${S.ifLista.length} linha(s)</p>`);
    }
    infoIfood();
    if (!texto && !S.ifLista) $("#if-txt").focus();
  }
  function infoIfood() {
    const el = $("#if-res");
    const bt = $("#if-ok");
    if (!el) return;
    const txt = $("#if-txt").value;
    const peds = S.ifLista || lerIfood(txt);
    const validos = peds.filter((p) => !p.cancel);
    const pp = !S.ifLista && S.ifPortal;
    const semDataPortal = pp && pp.peds.some((p) => !p.dt);
    $("#if-dia-box").hidden = !semDataPortal;
    if (!S.ifLista && !txt.trim()) {
      el.innerHTML = '<p class="foot">Nenhum pedido ainda.</p>';
      bt.disabled = true;
      return;
    }
    if (!validos.length && !pp && /valor bruto de|total l[ií]quido/i.test(txt)) {
      el.innerHTML = `<p class="d-bad">Essa é a lista de Pedidos do Portal do Parceiro. Ela não mostra a forma de pagamento de cada pedido, então não dá para separar dinheiro, cartão e online.</p><p>Na mesma página do iFood, escolha o <b>Período</b>, clique em <b>Exportar</b> e importe a planilha aqui:</p><div><button class="btn primary small" type="button" data-act="importar">Importar planilha do iFood</button></div>`;
      bt.disabled = true;
      return;
    }
    if (!validos.length) {
      el.innerHTML = `<p class="d-bad">Não reconheci pedidos do iFood nesse texto${peds.length ? " (só achei pedidos cancelados)" : ""}. Abra a lista de pedidos do iFood, onde aparecem o número (#1234), o horário, a forma de pagamento e o valor, e tente de novo. Se continuar assim, avise o administrador do site e mande um print dessa página.</p>`;
      bt.disabled = true;
      return;
    }
    const g = gruposIfood(peds);
    const semData = validos.filter((p) => !p.dt).length;
    const semForma = validos.filter((p) => p.cod === "?").length;
    const canc = peds.length - validos.length;
    const linhas = Object.keys(g)
      .sort()
      .map((id) => {
        const lista = g[id];
        const ex = S.turnos[id];
        const tot = {};
        for (const p of lista) tot[p.cod] = r2((tot[p.cod] || 0) + p.v);
        let sit = '<span class="pill p-ok">Preenche</span>';
        if (ex && ex.status === "fechado") sit = '<span class="pill p-fech">Fechado: não muda</span>';
        else if (ex && ex.entradas && ex.entradas.ifood && Object.values(ex.entradas.ifood.vendas || {}).some((v) => v != null))
          sit = '<span class="pill p-pend">Atualiza</span>';
        else if (!ex) sit = '<span class="pill p-pend">Abre o turno</span>';
        const L = dLabel(id);
        return `<tr><td style="white-space:nowrap"><b>${L.wd} ${L.curto}</b></td><td class="r num">${lista.length}</td>${IF_COD.map(([c]) => `<td class="r num">${tot[c] ? brl(tot[c]) : "—"}</td>`).join("")}${semForma ? `<td class="r num">${tot["?"] ? brl(tot["?"]) : "—"}</td>` : ""}<td>${sit}</td></tr>`;
      })
      .join("");
    const lista = validos
      .slice()
      .sort((a, b) => ((a.dt || "") < (b.dt || "") ? -1 : 1))
      .map(
        (p) =>
          `<tr><td class="num">${p.k ? "" : "#"}${esc(p.n)}</td><td class="num">${p.dt ? p.dt.slice(8, 10) + "/" + p.dt.slice(5, 7) + " " + p.dt.slice(11, 16) : "sem data"}</td><td>${esc((IF_COD.find(([c]) => c === p.cod) || [0, "Não identificada"])[1])}</td><td class="r num">${brl(p.v)}</td></tr>`,
      )
      .join("");
    el.innerHTML = `<p class="if-resumo"><b>${validos.length} pedido(s)</b> em ${Object.keys(g).length} turno(s)${canc ? ` · ${canc} cancelado(s), não entram` : ""}${semData ? ` · <span class="d-sob">${semData} sem data, vão para o turno ${dLabel(S.sel || "t-" + hojeISO()).curto}</span>` : ""}</p>
      <div class="tablewrap"><table><thead><tr><th>Turno</th><th class="r">Pedidos</th>${IF_COD.map(([, n]) => `<th class="r">${n}</th>`).join("")}${semForma ? '<th class="r">Sem forma</th>' : ""}<th>O que acontece</th></tr></thead><tbody>${linhas}</tbody></table></div>
      ${pp ? (() => {
        const soma = r2(validos.reduce((a, p) => a + p.v, 0));
        const ok = pp.totalLiq != null && Math.abs(soma - pp.totalLiq) < 0.02;
        return `<p class="foot">Lista do portal: entra o <b>valor líquido</b> de cada pedido, como pago no app. Soma: <b>${brl(soma)}</b>${pp.totalLiq != null ? ` · Total líquido do portal: <b>${brl(pp.totalLiq)}</b> ${ok ? '<span class="pill p-ok">bate</span>' : '<span class="pill p-pend">confira</span>'}` : ""}</p>`;
      })() : ""}
      ${S.ifLista ? `<p class="foot">Pela planilha: os clientes pagaram <b>${brl(validos.reduce((a, p) => a + (p.pg || 0), 0))}</b> (o "valor bruto" do portal) · taxas e comissões do iFood <b>${brl(validos.reduce((a, p) => a + (p.tx || 0), 0))}</b> · valor líquido para a loja <b>${brl(validos.reduce((a, p) => a + (p.liq || 0), 0))}</b>. No "Pago no app (online)", o site lança o <b>valor líquido</b> de cada pedido, o mesmo "Total líquido" do portal: é o que o iFood deposita na conta, já sem as taxas.</p>` : ""}
      ${semForma ? `<p class="foot d-sob">${semForma} pedido(s) sem forma de pagamento reconhecida não entram na soma. Lance esses valores à mão no turno.</p>` : ""}
      <p class="foot">A soma de cada forma <b>substitui</b> o que está na seção iFood desses turnos. Se a lista do iFood tiver várias páginas, mande uma de cada vez: os pedidos se juntam pelo número, sem duplicar.</p>
      <details class="if-lista"><summary>Ver os ${validos.length} pedidos lidos</summary><div class="tablewrap"><table><thead><tr><th>Pedido</th><th>Data</th><th>Forma</th><th class="r">Valor</th></tr></thead><tbody>${lista}</tbody></table></div></details>`;
    bt.disabled = false;
  }
  // soma o valor líquido dos pedidos do iFood (sem os cancelados) por forma de pagamento
  function vendasDoIfood(todos) {
    const vendas = {};
    for (const [c] of IF_COD) {
      const fid = idFormaIfood(c);
      if (fid) vendas[fid] = null;
    }
    for (const p of todos) {
      if (p.cancel) continue;
      const fid = idFormaIfood(p.cod);
      if (fid) vendas[fid] = r2((vendas[fid] || 0) + p.v);
    }
    return vendas;
  }
  async function importarIfood(semFechar) {
    // os cancelados também entram na lista: assim um pedido que já tinha sido lançado e depois foi cancelado no iFood sai da conta
    const peds = S.ifLista || lerIfood($("#if-txt").value);
    S.ifLista = null;
    if (!peds.some((p) => !p.cancel)) return;
    if (!semFechar) fecharModal();
    const g = gruposIfood(peds, true);
    const agoraIso = new Date().toISOString();
    let feitos = 0,
      cancelados = 0;
    const fechados = [];
    for (const id of Object.keys(g).sort()) {
      const ex = S.turnos[id];
      if (ex && ex.status === "fechado") {
        fechados.push(dLabel(id).curto);
        continue;
      }
      if (!ex && g[id].every((p) => p.cancel)) continue; // não abre turno só por pedido cancelado
      const mapa = new Map(((ex && ex.ifoodPedidos) || []).map((p) => [p.k || p.n, p]));
      g[id].forEach((p) => {
        const chave = p.k || p.n;
        // o mesmo pedido pode ter chegado antes sem o código comprido (lista copiada) ou só com ele (planilha): não duplica
        let velha = chave;
        if (!mapa.has(chave)) {
          const igual = [...mapa].find(([, a]) => String(a.n) === String(p.n) && (!a.k || !p.k) && (!a.dt || !p.dt || Math.abs(Date.parse(a.dt) - Date.parse(p.dt)) < 12 * 3600000));
          if (igual) velha = igual[0];
        }
        const antigo = mapa.get(velha);
        if (antigo && antigo.man) return; // corrigido à mão no site: a importação não troca
        if (p.cancel && antigo && !antigo.cancel) cancelados++;
        const o = { n: p.n, dt: p.dt, v: p.cancel ? 0 : p.v, cod: p.cod };
        if (p.cancel) o.cancel = true;
        if (p.k) o.k = p.k;
        if (p.tx != null) o.tx = p.tx;
        if (p.liq != null) o.liq = p.liq;
        if (p.pg != null) o.pg = p.pg;
        if (p.it != null) o.it = p.it;
        if (p.en != null) o.en = p.en;
        if (velha !== chave) mapa.delete(velha);
        mapa.set(chave, o);
      });
      const todos = [...mapa.values()].sort((a, b) => ((a.dt || "") < (b.dt || "") ? -1 : 1));
      const vendas = vendasDoIfood(todos);
      // "Pago no app" já entra líquido (sem taxas): não guarda taxas à parte para não descontar duas vezes no Online
      const ifd = { vendas, recebidoEm: agoraIso, auto: todos.filter((p) => !p.cancel).length, taxasApp: null, liqApp: null };
      if (ex) {
        const t = (S.turnos[id] = JSON.parse(JSON.stringify(ex)));
        t.ifoodPedidos = todos;
        t.entradas = t.entradas || {};
        const antigo = t.entradas.ifood || {};
        t.entradas.ifood = Object.assign({}, antigo, ifd, { vendas: Object.assign({}, antigo.vendas, vendas) });
        await write(id, () => api("PATCH", "/api/turnos/" + id, { ifoodPedidos: todos, entradas: { ifood: ifd } }));
      } else {
        const body = {
          data: id.slice(2),
          pedidos: [],
          arquivo: null,
          importadoEm: null,
          status: "aberto",
          entradas: { entregadores: {}, gaveta: {}, ifood: ifd },
          ifoodPedidos: todos,
        };
        S.turnos[id] = body;
        await write(id, () => api("PUT", "/api/turnos/" + id, body));
      }
      feitos++;
    }
    const ids = Object.keys(g).filter((id) => !fechados.includes(dLabel(id).curto)).sort();
    if (ids.length) S.sel = ids[ids.length - 1];
    const validos = peds.filter((p) => !p.cancel).length;
    msg(
      `${validos} pedido(s) do iFood recebidos: ${feitos} turno(s) preenchido(s).${cancelados ? ` ${cancelados} pedido(s) que estavam na conta foram cancelados no iFood e saíram da soma.` : ""}${fechados.length ? " Turnos fechados não foram alterados: " + fechados.join(", ") + "." : ""}`,
      "ok",
    );
    render();
  }
  /* ---------- editar pedido do iFood à mão ---------- */
  function abrirPedidoIfood(nEdit) {
    const id = S.sel;
    const t = S.turnos[id];
    if (!t || t.status === "fechado") return;
    const ex = nEdit != null ? (t.ifoodPedidos || []).find((x) => String(x.k || x.n) === String(nEdit)) : null;
    if (nEdit != null && !ex) return;
    fecharModal();
    const L = dLabel(id);
    const st = campo.replace("max-width:280px;", "");
    const div = document.createElement("div");
    div.id = "modal";
    div.className = "modal";
    div.innerHTML = `<form class="modal-box" id="f-pedido-if" autocomplete="off">
      <input type="hidden" id="ni-orig" value="${ex ? esc(ex.k || ex.n) : ""}">
      <div class="rc-topo">${selo("ifood")}<div><h3>${ex ? "Editar o pedido #" + esc(ex.n) + " do iFood" : `Adicionar pedido do iFood ao turno de ${L.wd} ${L.curto}`}</h3></div></div>
      <p class="foot">${ex ? "A mudança fica no histórico com o seu nome e é mantida se a lista do iFood for enviada de novo. " : ""}Ao salvar, o site refaz o total da seção iFood deste turno com todos os pedidos da lista (cancelados não entram).</p>
      <div class="mgrid">
        <div class="field"><label for="ni-n">Nº do pedido</label><input id="ni-n" inputmode="numeric" style="${st}" value="${ex ? esc(ex.n) : ""}" required></div>
        <div class="field"><label for="ni-dt">Data e hora</label><input id="ni-dt" type="datetime-local" value="${ex && ex.dt ? ex.dt.slice(0, 16) : id.slice(2) + "T12:00"}" style="${st}" required></div>
        <div class="field"><label for="ni-cod">Pagamento</label><select id="ni-cod" style="${st}">${IF_COD.map(([c, n]) => `<option value="${c}"${(ex ? ex.cod : "app") === c ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></div>
        <div class="field"><label for="ni-sit">Situação</label><select id="ni-sit" style="${st}"><option value="ok"${ex && ex.cancel ? "" : " selected"}>Concluído</option><option value="cancel"${ex && ex.cancel ? " selected" : ""}>Cancelado</option></select></div>
        <div class="field"><label for="ni-pg">Pago pelo cliente (R$)</label><input id="ni-pg" inputmode="decimal" placeholder="0,00" style="${st}" value="${ex && ex.pg != null ? fmtIn(ex.pg) : ""}"></div>
        <div class="field"><label for="ni-v">Líquido, entra na conta (R$)</label><input id="ni-v" inputmode="decimal" placeholder="0,00" style="${st}" value="${ex && !ex.cancel ? fmtIn(ex.v) : ""}"></div>
      </div>
      <p class="foot">Pedido cancelado não conta nada, qualquer que seja o valor digitado.</p>
      <p class="d-bad" id="ni-erro"></p>
      <div class="actions"><button class="btn" type="button" data-act="cancelar-pedido">Fechar</button><button class="btn primary" type="submit">${ex ? "Salvar" : "Adicionar pedido"}</button></div>
    </form>`;
    document.body.appendChild(div);
    $("#ni-n").focus();
  }
  function gravarPedidosIfood(id, todos, acao, n) {
    const t = S.turnos[id];
    todos = todos.slice().sort((a, b) => ((a.dt || "") < (b.dt || "") ? -1 : 1));
    const vendas = vendasDoIfood(todos);
    const antigo = (t.entradas || {}).ifood || {};
    const auto = todos.filter((p) => !p.cancel).length;
    S.turnos[id] = JSON.parse(JSON.stringify(Object.assign({}, t, { ifoodPedidos: todos })));
    const tt = S.turnos[id];
    tt.entradas = tt.entradas || {};
    tt.entradas.ifood = Object.assign({}, antigo, { auto, vendas: Object.assign({}, antigo.vendas, vendas) });
    fecharModal();
    render();
    msg(`Pedido #${esc(n)} do iFood ${acao}. O total do iFood deste turno foi refeito.`, "ok");
    write(id, () => api("PATCH", "/api/turnos/" + id, { ifoodPedidos: todos, entradas: { ifood: { auto, vendas } }, manual: { acao: "iFood " + acao, n } }));
  }
  function salvarPedidoIfood() {
    const id = S.sel;
    const t = S.turnos[id];
    const erro = (x) => {
      $("#ni-erro").textContent = x;
    };
    if (!t || t.status === "fechado") return erro("Este turno está fechado. Reabra para mudar os pedidos.");
    const orig = $("#ni-orig").value;
    const lista = t.ifoodPedidos || [];
    const ex = orig ? lista.find((x) => String(x.k || x.n) === orig) : null;
    const n = $("#ni-n").value.replace(/[\s#]/g, "");
    if (!/^\d{3,20}$/.test(n)) return erro("Digite o número do pedido, só com números.");
    if (lista.some((p) => String(p.n) === n && p !== ex)) return erro("Já existe um pedido com esse número neste turno.");
    const dtv = $("#ni-dt").value;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dtv)) return erro("Preencha a data e a hora do pedido.");
    const dt = dtv + ":00";
    if (turnoDe(dt) !== id) return erro(`Essa data e hora pertence ao turno de ${dLabel(turnoDe(dt)).curto}, não a este.`);
    const cancel = $("#ni-sit").value === "cancel";
    const pg = $("#ni-pg").value.trim() === "" ? null : parseMoney($("#ni-pg").value);
    const liq = $("#ni-v").value.trim() === "" ? null : parseMoney($("#ni-v").value);
    if (!cancel && (liq == null || !(liq > 0))) return erro("Digite o valor líquido do pedido (o que o iFood repassa à loja).");
    if (cancel && pg == null && !(ex && ex.pg != null)) return erro("Digite o valor pago pelo cliente, para o site saber quanto foi cancelado.");
    const ped = {
      n,
      dt,
      cod: $("#ni-cod").value,
      v: cancel ? 0 : r2(liq),
      man: true,
      por: S.usuario ? S.usuario.nome : "",
      em: new Date().toISOString(),
    };
    if (cancel) ped.cancel = true;
    if (pg != null) ped.pg = r2(pg);
    else if (ex && ex.pg != null) ped.pg = ex.pg;
    if (!cancel) ped.liq = ped.v;
    if (ex && ex.k) ped.k = ex.k;
    if (!ex) ped.add = true;
    else if (ex.add) ped.add = true;
    gravarPedidosIfood(id, [...lista.filter((x) => x !== ex), ped], ex ? "alterado" : "adicionado", n);
  }
  function removerPedidoIfood(chave) {
    const id = S.sel;
    const t = S.turnos[id];
    if (!t || t.status === "fechado") return;
    const p = (t.ifoodPedidos || []).find((x) => String(x.k || x.n) === String(chave));
    if (!p || !p.add) return;
    if (!confirm(`Remover o pedido #${p.n} do iFood que foi adicionado à mão?`)) return;
    gravarPedidosIfood(id, (t.ifoodPedidos || []).filter((x) => x !== p), "removido", p.n);
  }
  function infoColar() {
    const ped = parseColado($("#cz-txt").value);
    const dias = [...new Set(ped.map((p) => dLabel(turnoDe(p.dt)).curto))];
    $("#cz-info").innerHTML = ped.length
      ? `<b>${ped.length} pedido(s)</b> encontrados, nos turnos ${esc(dias.join(", "))}. Pedidos repetidos não são duplicados.`
      : "Nenhum pedido encontrado ainda.";
  }
  async function importarColado() {
    const ped = parseColado($("#cz-txt").value);
    if (!ped.length) {
      $("#cz-info").innerHTML = '<span class="d-bad">Não achei pedidos no texto colado. Confira se copiou a página do Histórico do Zé.</span>';
      return;
    }
    fecharModal();
    msg("Importando " + ped.length + " pedidos…", "info");
    await gravarPedidos(ped, "portal do Zé (colado)");
  }

  /* ---------- ajustes ---------- */
  function renderCfg() {
    const adm = S.usuario && S.usuario.admin;
    const dis = adm ? "" : "disabled";
    const secAdm = adm
      ? `<section class="sec" style="width:100%" id="sec-equipe"><h3>Equipe · quem usa o sistema</h3><p class="lead">Cadastre cada funcionário só com o nome. Ele passa a aparecer na tela de entrada e cria a própria senha. Quem sair da equipe deve ser desativado: o histórico dele continua guardado.</p><div id="equipe"><p class="lead">Carregando…</p></div></section>
  <section class="sec" style="width:100%" id="sec-formas"><h3>Formas de pagamento · balcão e iFood</h3><p class="lead">Estas formas aparecem nas seções "Vendas de balcão" e "iFood" de cada turno. O tipo define a conta: dinheiro entra na gaveta, maquininha é conferida com a Stone, online vem por repasse e outro só fica registrado. Mudar o tipo refaz a conta de todos os turnos.</p><div id="formas">${htmlFormas()}</div></section>
  <section class="sec" style="width:100%" id="sec-maqs"><h3>Maquininhas do balcão</h3><p class="lead">Campos para os relatórios Stone das máquinas que ficam com a atendente, em "Fechamento do Linx". Como as máquinas revezam entre atendente e entregadores, nomes genéricos (Máquina 1, Máquina 2…) funcionam bem. A máquina de um entregador é lançada na linha dele.</p><div id="maqs">${htmlMaqs()}</div></section>`
      : "";
    $("#cfg").innerHTML = `<div class="cfg-topo"><button class="btn small voltar" type="button" data-act="voltar-inicio"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>Voltar ao caixa</button><h2>Equipe e ajustes</h2><p class="lead">Pessoas e senhas, formas de pagamento, maquininhas, corte, tolerância e backup.</p></div><div class="cfg">${secAdm}${adm ? htmlCxwCfg() : ""}<div class="field"><label for="c-corte">Corte da madrugada (hora)</label><input id="c-corte" type="number" min="0" max="12" value="${S.cfg.corte}" ${dis}></div>
  <div class="field"><label for="c-tol">Tolerância de diferença (R$)</label><input id="c-tol" inputmode="decimal" value="${fmtIn(S.cfg.tol)}" ${dis}></div>
  <p class="foot" style="max-width:52ch;margin:0">Pedidos feitos antes do corte entram no turno da noite anterior. Diferenças até a tolerância aparecem como OK.${adm ? "" : " Só o administrador muda esses ajustes."}</p>
  ${
    adm
      ? `<div class="actions" style="width:100%"><button class="btn small" type="button" data-act="backup">Baixar backup</button><button class="btn small" type="button" data-act="restaurar">Restaurar backup</button><input type="file" id="arq-backup" accept=".json" hidden><span class="foot">Baixe um backup por semana e guarde no computador ou no Drive.</span></div>
  <section class="sec" style="width:100%"><h3>Histórico geral</h3><p class="lead">Tudo o que foi feito no sistema, por quem e quando.</p><div id="hist-geral"></div></section>`
      : ""
  }</div>`;
    if (adm)
      cxwCarregar(true).then(() => {
        const sec = $("#sec-cxw");
        if (sec) sec.outerHTML = htmlCxwCfg();
      });
    return adm ? renderEquipe().then(() => renderHistGeral("")) : Promise.resolve();
  }
  function htmlFormas() {
    const op = (sel) =>
      Object.entries(TIPOS)
        .map(([k, v]) => `<option value="${k}" ${sel === k ? "selected" : ""}>${v}</option>`)
        .join("");
    return `<div class="tablewrap"><table><thead><tr><th>Forma</th><th>Tipo</th><th>Situação</th><th></th></tr></thead><tbody>${formas()
      .map(
        (f, i) =>
          `<tr><td><input data-fm-nome="${i}" value="${esc(f.nome)}" aria-label="Nome da forma" maxlength="40"></td><td><select data-fm-tipo="${i}" aria-label="Tipo da forma">${op(f.tipo)}</select></td><td>${f.ativo !== false ? '<span class="pill p-ok">Ativa</span>' : '<span class="pill p-pend">Desativada</span>'}</td><td><div class="actions"><button class="btn small" type="button" data-fm-ativo="${i}">${f.ativo !== false ? "Desativar" : "Reativar"}</button>${usado("forma", f.id) ? "" : `<button class="btn small" type="button" data-fm-excluir="${i}">Excluir</button>`}</div></td></tr>`,
      )
      .join("")}</tbody></table></div>
    <form class="toolbar" id="f-forma" autocomplete="off"><input id="fm-nome" placeholder="Nova forma (ex.: Transferência)" aria-label="Nome da nova forma" maxlength="40"><select id="fm-tipo" aria-label="Tipo da nova forma">${op("maquininha")}</select><button class="btn small primary" type="submit">Adicionar forma</button></form>
    <p class="foot">"Excluir" só aparece para forma sem nenhum valor lançado. Se já tem valor em algum turno, use Desativar: ela some dos turnos novos e os valores antigos ficam guardados.</p>`;
  }
  // true se algum turno tem valor lançado para essa forma/maquininha
  function usado(tipo, id) {
    return Object.values(S.turnos).some((t) => {
      const e = t.entradas || {};
      if (tipo === "maq") return ((e.balcao || {}).maqs || {})[id] != null;
      return ((e.balcao || {}).vendas || {})[id] != null || ((e.ifood || {}).vendas || {})[id] != null;
    });
  }
  function htmlMaqs() {
    return `<div class="tablewrap"><table><thead><tr><th>Maquininha</th><th>Situação</th><th></th></tr></thead><tbody>${maqs()
      .map(
        (m, i) =>
          `<tr><td><input data-mq-nome="${i}" value="${esc(m.nome)}" aria-label="Nome da maquininha" maxlength="40"></td><td>${m.ativo !== false ? '<span class="pill p-ok">Ativa</span>' : '<span class="pill p-pend">Desativada</span>'}</td><td><div class="actions"><button class="btn small" type="button" data-mq-ativo="${i}">${m.ativo !== false ? "Desativar" : "Reativar"}</button>${usado("maq", m.id) ? "" : `<button class="btn small" type="button" data-mq-excluir="${i}">Excluir</button>`}</div></td></tr>`,
      )
      .join("")}</tbody></table></div>
    <form class="toolbar" id="f-maq" autocomplete="off"><input id="mq-nome" placeholder="Nova maquininha (ex.: Caixa 5)" aria-label="Nome da nova maquininha" maxlength="40"><button class="btn small primary" type="submit">Adicionar maquininha</button></form>
    <p class="foot">"Excluir" só aparece para maquininha sem nenhum valor lançado. Se já tem valor em algum turno, use Desativar: ela some dos turnos novos e os valores antigos ficam guardados.</p>`;
  }
  function salvarMaqs(l) {
    S.cfg = Object.assign({}, S.cfg, { maquininhas: l });
    const el = $("#maqs");
    if (el) el.innerHTML = htmlMaqs();
    render();
    write("config", () => api("PUT", "/api/config", { maquininhas: l }));
  }
  function salvarFormas(l) {
    S.cfg = Object.assign({}, S.cfg, { formas: l });
    const el = $("#formas");
    if (el) el.innerHTML = htmlFormas();
    render();
    write("config", () => api("PUT", "/api/config", { formas: l }));
  }
  // Ajustes é uma tela à parte: esconde o caixa, tem "Voltar ao caixa" no topo, e o voltar do navegador e o Esc fecham
  async function abrirAjustes() {
    const el = $("#cfg");
    el.hidden = false;
    document.body.classList.add("em-ajustes");
    $("#btn-config").setAttribute("aria-expanded", "true");
    if (!(history.state && history.state.aj)) history.pushState({ aj: 1 }, "");
    window.scrollTo({ top: 0 });
    await renderCfg();
  }
  function fecharAjustes(daHistoria) {
    const el = $("#cfg");
    if (!el || el.hidden) return false;
    el.hidden = true;
    document.body.classList.remove("em-ajustes");
    $("#btn-config").setAttribute("aria-expanded", "false");
    if (!daHistoria && history.state && history.state.aj) history.back();
    return true;
  }
  // v2027.01.02f: tocar no aviso do caixa abre o turno fechado, ou a tela inicial na abertura. false = os turnos ainda não chegaram
  window.irDoAviso = (dia) => {
    if (!S.usuario || !S.online || !Object.keys(S.turnos).length) return false;
    irInicio();
    if (dia && S.turnos["t-" + dia]) {
      S.view = "turno";
      S.sel = "t-" + dia;
      render();
      window.scrollTo({ top: 0 });
    }
    return true;
  };
  // logo e "Voltar ao caixa": volta para a tela inicial (turno mais recente, aba Resumo)
  function irInicio() {
    fecharModal();
    fecharMenu();
    fecharAjustes();
    if (!S.usuario || !S.online) return;
    const ids = Object.keys(S.turnos).sort().reverse();
    if (ids.length) S.sel = ids[0];
    S.aba = "resumo";
    S.abaTroca = true;
    S.verTodos = false;
    S.view = "painel";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  window.addEventListener("popstate", () => fecharAjustes(true));
  /* v2026.12.31z: ícone de atualizar no alto das páginas do celular (o botão está no menu-app.js).
     Aqui fica como cada página lê os dados de novo; a chave é um elemento dela. Página que não está na lista
     (formulário, passo a passo) fica sem o ícone. Quem devolve um texto não atualizou, e o texto diz por quê. */
  const turnosDeNovo = (depois) => carregar(true).then(() => (S.online ? depois() : (msg(""), "Sem conexão")));
  window.pgAtualiza = Object.assign(window.pgAtualiza || {}, {
    "#sg-res": () => turnosDeNovo(atualizaSangrias),
    "#rs-res": () => turnosDeNovo(() => (atualizaResultados(), carregaMargem(true))),
    "#fh-corpo": () => turnosDeNovo(() => fhBuscar(true)),
    "#cs-res": () => carregarConcStone(false),
    "#mb-res": () => (S.mb && S.mb.aba === "atual" && (S.mb.leuAtual = false), [...document.querySelectorAll("#mb-res input")].some((i) => i.type !== "checkbox" && !i.matches("[data-mbd-if],[data-mbd-ad]") && i.value !== i.defaultValue) ? "Salve antes" : carregarMotoboys(true)),
    "#ev-res": carregarEstoqueValor,
    "#gl-res": carregarGelar,
    "#vs-res": carregarVasilhames,
    "#dv-res": carregarDevolucoes,
    "#sp-corpo": baixarStatusProdutos,
    "#nf-corpo": nfCarregar,
  });
  // v2026.12.24b: o celular guarda o aplicativo aberto por trás. Se o administrador volta depois de 15 min,
  // abre no painel de novo; nunca quando há uma janela aberta ou alguém digitando.
  let saiuEm = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      saiuEm = Date.now();
      return;
    }
    const fora = saiuEm ? Date.now() - saiuEm : 0;
    saiuEm = 0;
    const ae = document.activeElement;
    if (fora < 15 * 60000 || !S.usuario || !S.usuario.admin || document.getElementById("modal") || document.body.classList.contains("em-ajustes")) return;
    if (ae && ae.matches && ae.matches("input, textarea, select")) return;
    irInicio();
  });
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest("#ir-inicio");
    if (!a || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    irInicio();
  });
  async function abrirEquipe() {
    await abrirAjustes();
    const s = $("#sec-equipe");
    if (s) s.scrollIntoView({ behavior: "smooth", block: "start" });
    const n = $("#n-nome");
    if (n) n.focus({ preventScroll: true });
  }
  async function saveCfg() {
    const corte = Math.max(0, Math.min(12, parseInt($("#c-corte").value, 10) || 0));
    const tol = parseMoney($("#c-tol").value) ?? 0;
    S.cfg = Object.assign({}, S.cfg, { corte, tol });
    render();
    write("config", () => api("PUT", "/api/config", { corte, tol }));
  }

  /* ---------- csv ---------- */
  async function csv() {
    const t = S.turnos[S.sel];
    const c = calc(t);
    const L = dLabel(S.sel);
    const n = (v) => (v == null ? "" : String(r2(v)).replace(".", ","));
    const lines = [
      ["Turno", `${L.curto}/${L.ano}`],
      [],
      [
        "Motoboy",
        "Email",
        "Pedidos",
        "Zé: pago na entrega",
        "Dinheiro entregue",
        "Stone débito",
        "Stone crédito",
        "Stone Pix",
        "Stone total",
        "Recebido",
        "Diferença",
      ],
    ];
    c.linhas.forEach((l) =>
      lines.push([
        nomeEnt(l.k),
        l.k,
        l.x.n,
        n(l.esp),
        n(l.inf.din),
        n(l.inf.deb),
        n(l.inf.cre),
        n(l.inf.pix),
        n(l.ic),
        n(l.rec),
        n(l.dT),
      ]),
    );
    const usadas = (vals) => formas().filter((f) => (vals || {})[f.id] != null);
    lines.push(
      [],
      ["Gaveta"],
      ["Saldo inicial", n(c.g.saldoInicial)],
      ["Dinheiro dos motoboys", n(c.dinMot)],
      ["Dinheiro do balcão", n(c.balDin)],
      ["Dinheiro do iFood", n(c.iT.dinheiro)],
      ["Sangria no Linx", n(c.g.sangria)],
      ["Saídas lançadas", n(c.somaSaidas)],
      ["Sangria sem destino", n(c.semDestino)],
      ["Esperado", n(c.gEsp)],
      ["Contagem", n(c.g.contagem)],
      ["Diferença", n(c.gDif)],
      [],
      ["Online"],
      ...ONLINE.filter((k) => c.pg[k]).map((k) => [PG[k], c.pg[k].n, n(c.pg[k].v)]),
      [],
      ["Balcão (Linx)"],
      ...usadas(c.bal.vendas).map((f) => [f.nome, n(c.bal.vendas[f.id])]),
      ["Zé Delivery no Linx", n(c.linxZe)],
      ["Zé pago online (pedidos)", n(c.tot.online)],
      ["Diferença Zé online", n(c.zeDif)],
      ["Cartão e Pix no Linx", n(c.bT.maquininha)],
      ["Cartão do iFood pago na hora", n(c.iT.maquininha)],
      ["Esperado nas maquininhas", n(c.balMaqEsp)],
      ...maqs()
        .filter((m) => (c.bal.maqs || {})[m.id] != null)
        .map((m) => [m.nome, n(c.bal.maqs[m.id])]),
      ["Total nas Stones do balcão", n(c.balStone)],
      ["Total nas Stones dos motoboys", n(c.motoStone)],
      ["Diferença maquininhas (balcão + motoboys)", n(c.balMaqDif)],
      [],
      ["iFood"],
      ...usadas(c.ifd.vendas).map((f) => [f.nome, n(c.ifd.vendas[f.id])]),
      ["Total iFood", n(c.iT.total)],
    );
    const data =
      "﻿" +
      lines
        .map((r) =>
          r
            .map((x) => {
              x = String(x ?? "");
              return /[;"\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
            })
            .join(";"),
        )
        .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "text/csv;charset=utf-8" }));
    a.download = `conferencia-turno-${S.sel.slice(2)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 800);
  }

  /* ---------- eventos ---------- */
  document.addEventListener("click", async (ev) => {
    const at = ev.target.closest("a[data-atalho]");
    if (at) {
      ev.preventDefault();
      at.classList.remove("cutuca");
      void at.offsetWidth;
      at.classList.add("cutuca");
      const dica = document.querySelector(".rc-dica");
      if (dica) dica.hidden = false;
      else msg("Para usar o atalho, <b>arraste</b> o botão <b>Enviar ao caixa</b> até a barra de favoritos do navegador (se ela não aparece, aperte Ctrl+Shift+B).", "info");
      return;
    }
    if (ev.target.closest("#menu-fundo")) {
      fecharMenu();
      return;
    }
    if (ev.target.classList && ev.target.classList.contains("modal") && ev.target.id === "modal") {
      fecharModal();
      return;
    }
    const b = ev.target.closest("button");
    if (b && b.id === "btn-menu") {
      abrirMenu();
      return;
    }
    if (b && b.id === "btn-menu-fechar") {
      fecharMenu(true);
      return;
    }
    if (b && b.closest("#menu")) fecharMenu();
    if (b && (b.dataset.act === "conferido" || b.dataset.act === "conferido-x")) {
      const id = S.sel;
      if (!S.turnos[id]) return;
      setEntradas(id, [[["conferido"], b.dataset.act === "conferido" ? { por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString() } : null]]);
      return;
    }
    if (b && (b.dataset.act === "linx-separar" || b.dataset.act === "linx-desfazer")) {
      const id = (S.fs && document.querySelector(".fs-modal") && S.fs.id) || S.sel;
      const t = S.turnos[id];
      if (!t) return;
      if (b.dataset.act === "linx-separar") {
        const sp = linxSeparavel(t);
        if (!sp) return alert("Não deu para separar: falta o relatório de formas de pagamento deste dia. Aperte Puxar do Linx.");
        const lin = Object.entries(sp.vendas).map(([k, v]) => `${nomeFormaLinx(k) === k && k === "vale" ? "Vale" : nomeFormaLinx(k)}: ${brl(v)}`).join("\n");
        if (!confirm(`Usar no Linx só as vendas do horário deste dia?\nZé Delivery: ${brl(sp.ze)}\n${lin}${sp.saldoInicial != null ? `\nTroco inicial: ${brl(sp.saldoInicial)} (gaveta contada em ${ddmm(sp.saldoDe)})` : ""}${sp.sangria != null ? `\nSangrias do horário: ${brl(sp.sangria)}` : ""}`)) return;
        aplicarSeparacao(id, sp, (S.usuario && S.usuario.nome) || "");
      } else {
        const j = (t.entradas || {}).linxJunto;
        if (!j || !confirm("Voltar os números do Linx como estavam (os 2 dias juntos)?")) return;
        const o = j.orig || {};
        const lst = [[["linxJunto"], null], [["linxJuntoDesfeito"], true], [["balcao", "ze"], o.ze != null ? o.ze : null]];
        for (const [k, v] of Object.entries(o.vendas || {})) lst.push([["balcao", "vendas", k], v]);
        lst.push([["gaveta", "saldoInicial"], o.saldoInicial], [["gaveta", "sangria"], o.sangria]);
        setEntradas(id, lst);
      }
      if (S.fs && document.querySelector(".fs-modal")) desenhaFS();
      return;
    }
    if (b && b.dataset.act === "puxar-linx") {
      fecharMenu();
      abrirPuxarLinx(b.dataset.t || null);
      return;
    }
    if (b && b.hasAttribute("data-msg-x")) {
      msg("");
      return;
    }
    if (b && b.dataset.pl) {
      const a = b.dataset.pl;
      if (a === "iniciar") plIniciar();
      else if (a === "pedidos") plSoPedidos();
      else if (a.startsWith("dia:")) {
        if (S.pl && S.pl.fase === "confirma") Object.assign(S.pl, { id: a.slice(4), dia: a.slice(6) });
        pintaPuxar();
      }
      else if (a === "ver") {
        msg("");
        abrirPuxarLinx(S.pl && S.pl.id, true);
      } else if (a === "ze") {
        const z = S.pl && S.pl.zePend;
        fecharModal();
        abrirZeDoRobo(z);
      } else if (a === "fechar") {
        fecharModal();
        abrirFechamentoSimples();
      }
      return;
    }
    if (b && (b.id === "btn-fontes" || b.id === "btn-receber" || b.id === "btn-receber-vazio" || b.dataset.act === "receber")) {
      abrirReceber();
      return;
    }
    if (b && b.dataset.receber) {
      if (b.dataset.receber === "ifood") abrirIfood("");
      else abrirColar();
      return;
    }
    if (b && b.dataset.act === "fechar-modal") {
      const daSangria = b.closest("#f-sr");
      fecharModal();
      if (daSangria) voltaFS();
      return;
    }
    if (b && b.dataset.aba) {
      S.aba = b.dataset.aba;
      S.abaTroca = true;
      render();
      const ab = document.querySelector(".abas");
      if (ab && ab.getBoundingClientRect().top < 0) ab.scrollIntoView({ block: "start" });
      return;
    }
    if (b && b.dataset.irSaidas) {
      fecharModal();
      S.sel = b.dataset.irSaidas;
      S.aba = "saidas";
      render();
      return;
    }
    if (b && (b.id === "btn-resultados" || b.dataset.act === "resultados")) {
      fecharMenu();
      abrirResultados();
      return;
    }
    if (b && b.dataset.resPer) {
      const pr = periodoRes(b.dataset.resPer);
      if (pr && $("#rs-de")) {
        $("#rs-de").value = pr[0];
        $("#rs-ate").value = pr[1];
        atualizaResultados();
      }
      return;
    }
    if (b && b.dataset.act === "res-custos") {
      $("#rs-arq").click();
      return;
    }
    if (b && b.dataset.act === "res-copiar") {
      copiarTexto(textoResultados()).then((ok) => {
        b.textContent = ok ? "Copiado ✓ cole no WhatsApp" : "Não copiou: use Ver mensagem";
        setTimeout(() => (b.textContent = "📋 Copiar mensagem"), 4000);
      });
      return;
    }
    if (b && b.dataset.act === "res-msg") {
      abrirMsgResultados();
      return;
    }
    if (b && b.dataset.act === "res-vend-csv") {
      csvVendidos();
      return;
    }
    if (b && b.dataset.act === "res-mg-csv") {
      csvMargem();
      return;
    }
    if (b && b.dataset.act === "res-abc") {
      const r = calcCurvaAbc(($("#rs-abc") || {}).value);
      const out = $("#rs-abc-res");
      if (!r) {
        if (out) out.innerHTML = `<p class="foot">Não achei as linhas da Curva ABC. Copie a tabela "Detalhes" inteira do Linx (com as colunas Valor e % Margem Unitária) e cole de novo.</p>`;
        return;
      }
      const pct = (x) => (x * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
      const li = (i) => `<li>${esc(i.nome)}: vendeu ${brl(i.valor)}, margem ${i.mg.toLocaleString("pt-BR")}%</li>`;
      if ($("#rs-cmvZe")) $("#rs-cmvZe").value = fmtIn(Math.round(r.custoSemErro * 1000) / 10);
      if (out)
        out.innerHTML = `<p class="foot"><b>${r.n} produtos, ${brl(r.tot)} vendidos. Margem média ${pct(r.margem)} → custo ${pct(r.custo)} do preço.</b> Sem os ${r.erros.length} produtos com custo errado no Linx (margem abaixo de −30%): custo ${pct(r.custoSemErro)} (já preenchido no campo do Zé; clique em "Salvar custos").</p>
        <p class="foot">Mais vendidos:</p><ul class="foot">${r.top.map(li).join("")}</ul>
        ${r.negativos.length ? `<p class="foot">Vendidos abaixo do custo (${r.negativos.length}):</p><ul class="foot">${r.negativos.slice(0, 15).map(li).join("")}</ul>` : ""}`;
      atualizaResultados();
      return;
    }
    if (b && b.dataset.act === "res-usar-cp") {
      if (S.margemCp != null && $("#rs-cmvIfood")) {
        $("#rs-cmvIfood").value = fmtIn(r2(S.margemCp * 100));
        $("#rs-custos").open = true;
        atualizaResultados();
        msg('Custo do iFood preenchido. Clique em "Salvar custos" para guardar.', "ok");
      }
      return;
    }
    if (b && b.dataset.act === "res-csv") {
      csvResultados();
      return;
    }
    if (b && b.dataset.act === "desativado") {
      fecharMenu();
      abrirDesativado();
      return;
    }
    if (b && b.dataset.dsMot) {
      document.querySelectorAll("[data-ds-mot]").forEach((x) => x.classList.toggle("on", x === b));
      S.dsMot = b.dataset.dsMot;
      $("#ds-outro").hidden = S.dsMot !== "outro";
      dsAtualiza();
      return;
    }
    if (b && b.dataset.dsTipo) {
      document.querySelectorAll("[data-ds-tipo]").forEach((x) => x.classList.toggle("on", x === b));
      S.dsTipo = b.dataset.dsTipo;
      dsAtualiza();
      return;
    }
    if (b && b.dataset.dsOnde) {
      document.querySelectorAll("[data-ds-onde]").forEach((x) => x.classList.toggle("on", x === b));
      S.dsOnde = b.dataset.dsOnde;
      dsAtualiza();
      return;
    }
    if (b && b.id === "ds-copiar") {
      const tx = $("#ds-tx").value;
      if (!$("#ds-prod").value.trim()) {
        $("#ds-erro").textContent = "Escreva o nome do produto.";
        $("#ds-prod").focus();
        return;
      }
      copiarTexto(tx).then((ok) => {
        b.textContent = ok ? "✓ Copiado! Cole no grupo DESATIVADOS" : "Não copiou: selecione o texto e copie";
        setTimeout(() => { if ($("#ds-copiar")) $("#ds-copiar").textContent = "📋 Copiar mensagem"; }, 4000);
      });
      return;
    }
    if (b && (b.id === "btn-vasilhames" || b.dataset.act === "vasilhames")) {
      fecharMenu();
      abrirVasilhames();
      return;
    }
    if (b && b.dataset.act === "vas-limpar") {
      vasLimpar();
      return;
    }
    if (b && b.dataset.vasEdit) {
      vasEditar(b.dataset.vasEdit);
      return;
    }
    if (b && b.dataset.act === "vas-copiar") {
      copiarTexto(textoVasilhames()).then((ok) => {
        b.textContent = ok ? "✓ Copiado! Cole no grupo ESTOQUE" : "Não copiou";
        setTimeout(() => (b.textContent = "📋 Copiar mensagem"), 4000);
      });
      return;
    }
    if (b && b.dataset.vasSt) {
      b.disabled = true;
      try {
        await api("PATCH", "/api/vasilhames/" + b.dataset.vasSt, { status: b.dataset.st });
        vasMsg(b.dataset.st === "quitado" ? "Marcado como quitado. ✓" : "Voltou para devendo.", true);
      } catch (err) {
        vasMsg("Não mudou: " + esc(err.message));
      }
      carregarVasilhames();
      return;
    }
    if (b && b.dataset.vasDel) {
      const d = ((S.vas && S.vas.lista) || []).find((x) => String(x.id) === b.dataset.vasDel);
      if (!d || !confirm(`Apagar "${d.item}" (${d.quem})? Use só se foi registrado por engano. Se foi acertado, aperte Quitado.`)) return;
      try {
        await api("DELETE", "/api/vasilhames/" + d.id);
        vasMsg("Registro apagado.", true);
        carregarVasilhames();
      } catch (err) {
        vasMsg("Não apagou: " + esc(err.message));
      }
      return;
    }
    if (b && (b.id === "btn-devolucoes" || b.dataset.act === "devolucoes")) {
      fecharMenu();
      abrirDevolucoes();
      return;
    }
    if (b && b.dataset.act === "dev-limpar") {
      devLimpar();
      return;
    }
    if (b && b.dataset.devEdit) {
      devEditar(b.dataset.devEdit);
      return;
    }
    if (b && b.dataset.devDel) {
      const d = ((S.dev && S.dev.lista) || []).find((x) => String(x.id) === b.dataset.devDel);
      if (!d || !confirm(`Apagar o registro "${d.produto}" (${d.fornecedor || "sem fornecedor"})? Use só se foi registrado por engano. Para devolução feita, mude a situação para "Devolvido".`)) return;
      try {
        await api("DELETE", "/api/devolucoes/" + d.id);
        devMsg("Registro apagado.", true);
        carregarDevolucoes();
      } catch (err) {
        devMsg("Não apagou: " + esc(err.message));
      }
      return;
    }
    if (b && (b.id === "btn-sangrias" || b.dataset.act === "sangrias")) {
      fecharMenu();
      abrirSangrias();
      return;
    }
    if (b && b.dataset.sgDe) {
      abrirSangrias(b.dataset.sgDe, b.dataset.sgAte);
      return;
    }
    if (b && (b.dataset.difmot || b.dataset.difok)) {
      cliqueDif(b);
      return;
    }
    if (b && b.dataset.act === "cx-abriu-outro") return void abrirAbriuOutro();
    if (b && b.dataset.act === "abrir-caixa") {
      fecharMenu();
      abrirAberturaAuto();
      return;
    }
    if (b && b.dataset.cxw) {
      cliqueCxw(b);
      return;
    }
    if (b && b.dataset.act === "copiar-resumo") {
      copiarResumo(b.dataset.t || S.sel, !!b.dataset.semana);
      return;
    }
    if (b && (b.dataset.act === "baixa" || b.dataset.act === "baixa-desfazer") && BAIXA[b.dataset.k]) {
      const k = b.dataset.k;
      const caminho = k === "ze" ? ["zeBaixa"] : ["baixas", k];
      if (b.dataset.act === "baixa-desfazer") {
        setEntradas(S.sel, [[caminho, null]]);
        msg("Baixa desfeita.", "ok");
        return;
      }
      const c = calc(S.turnos[S.sel]);
      const inp = $("#bx-motivo-" + k);
      const motivo = ((inp && inp.value) || "").trim();
      if (!motivo) {
        msg("Escreva o motivo da baixa.");
        if (inp) inp.focus();
        return;
      }
      setEntradas(S.sel, [[caminho, { valor: c[BAIXA[k].bruto], motivo: motivo.slice(0, 500), por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString() }]]);
      msg("Diferença baixada.", "ok");
      return;
    }
    if (b && b.dataset.act === "baixa-auto" && BAIXA[b.dataset.k]) {
      const k = b.dataset.k;
      const id = S.sel;
      const c = calc(S.turnos[id]);
      const valor = c[BAIXA[k].bruto];
      if (valor == null) return;
      setEntradas(id, [[k === "ze" ? ["zeBaixa"] : ["baixas", k], { valor, motivo: String(b.dataset.motivo || "").slice(0, 500), por: (S.usuario && S.usuario.nome) || "", em: new Date().toISOString(), auto: true }]]);
      msg(`Baixa dada: ${k === "ze" ? "Zé" : k === "gaveta" ? "Gaveta" : "Cartão e Pix"} ${dtxt(valor)} com o motivo encontrado.`, "ok");
      if ($("#modal .fs-box") && S.fs) desenhaFS();
      return;
    }
    if (b && b.dataset.act === "linx-lancar") {
      const pre = b.dataset.pre;
      if (!$(`#${pre}-cat`).value) {
        msg("Escolha o tipo da sangria (depósito ou despesa) antes de lançar.");
        $(`#${pre}-cat`).focus();
        return;
      }
      const v = parseMoney($(`#${pre}-valor`).value);
      if (v > Number(b.dataset.falta) + 0.009) {
        msg(`O valor passa do que falta desta sangria (${brl(Number(b.dataset.falta))}).`);
        $(`#${pre}-valor`).focus();
        return;
      }
      b.disabled = true;
      if (!(await addSaida(pre, b.dataset.t || S.sel))) b.disabled = false;
      return;
    }
    if (b && b.dataset.act === "linx-lancar-todas") {
      // guarda o que está na tela (a tela redesenha a cada lançamento) e lança uma por uma
      const tid = b.dataset.t || S.sel;
      const itens = [...document.querySelectorAll('[data-act="linx-lancar"]')].map((x) => {
        const p = x.dataset.pre;
        return { p, cat: $(`#${p}-cat`).value, valor: $(`#${p}-valor`).value, desc: $(`#${p}-desc`).value };
      });
      const semTipo = itens.find((x) => !x.cat);
      if (semTipo) {
        msg("Escolha o tipo de todas as sangrias antes de lançar.");
        $(`#${semTipo.p}-cat`).focus();
        return;
      }
      b.disabled = true;
      let n = 0;
      for (const x of itens) {
        if (!$(`#${x.p}-cat`)) continue;
        $(`#${x.p}-cat`).value = x.cat;
        $(`#${x.p}-valor`).value = x.valor;
        $(`#${x.p}-desc`).value = x.desc;
        if (await addSaida(x.p, tid)) n++;
      }
      if (n) msg(`${n} ${n === 1 ? "sangria lançada" : "sangrias lançadas"}. ✓`, "ok");
      return;
    }
    if (b && b.dataset.act === "add-saida") {
      const pre = b.dataset.pre || "sd";
      const id = pre === "sd" ? S.sel : S.fcAlvo;
      const ok = await addSaida(pre, id);
      if (ok && pre === "sr") {
        fecharModal();
        voltaFS();
      }
      return;
    }
    if (b && b.dataset.act === "stone-remover") {
      if (!confirm("Remover as vendas da Stone importadas neste turno? Os campos das maquininhas voltam a valer.")) return;
      setEntradas(S.sel, [[["stone"], null]]);
      return;
    }
    if (b && b.dataset.act === "puxar-stone") {
      puxarStone();
      return;
    }
    if (b && b.dataset.act === "importar-stone") {
      $("#arquivo").click();
      return;
    }
    if (b && b.dataset.act === "voltar-inicio") {
      irInicio();
      return;
    }
    if (b && b.dataset.foto) {
      verFoto(b.dataset.foto);
      return;
    }
    if (ev.target.closest && ev.target.closest("#foto-ver")) {
      $("#foto-ver").hidden = true;
      return;
    }
    if (b && b.dataset.fs && S.fs) {
      cliqueFS(b);
      return;
    }
    if (b && b.dataset.srcat) {
      document.querySelectorAll(".fs-tipo").forEach((x) => x.classList.toggle("on", x === b));
      $("#sr-cat").value = b.dataset.srcat;
      $("#sr-valor").focus();
      return;
    }
    if (b && (b.id === "btn-fechar-caixa" || b.dataset.act === "fechar-caixa")) {
      fecharMenu();
      // v23g: a tela comprida de 5 passos não abre mais; todos usam a curta (gaveta e maquininhas)
      abrirFechamentoSimples();
      return;
    }
    if (b && b.dataset.act === "fc-fechar") {
      const id = S.fcAlvo;
      if (fecharTurno(id)) {
        fecharModal();
        render();
      }
      return;
    }
    if (b && (b.id === "btn-sangria-rapida" || b.dataset.act === "sangria-rapida")) {
      fecharMenu();
      // aberta de dentro do Fechar o turno: ao salvar (ou cancelar), volta para o fechamento do mesmo dia
      S.fsVolta = S.fs && b.closest(".fs-box") ? S.fs : null;
      if (S.usuario && !S.usuario.admin) abrirSangriaSimples();
      else abrirSangriaRapida();
      return;
    }
    if (b && b.dataset.rmSaida) {
      const t = S.turnos[S.sel];
      const l = (((t && t.entradas) || {}).saidas || []).filter((x) => x.id !== b.dataset.rmSaida);
      setEntradas(S.sel, [[["saidas"], l]]);
      return;
    }
    if (b && b.dataset.act === "add-maq") {
      const l = maqs().map((x) => Object.assign({}, x));
      let n = l.length + 1;
      while (l.some((x) => x.nome.toLowerCase() === ("maquininha " + n).toLowerCase())) n++;
      const nova = { id: "m" + Date.now().toString(36), nome: "Maquininha " + n, ativo: true };
      l.push(nova);
      salvarMaqs(l);
      msg(`"${esc(nova.nome)}" adicionada. O nome pode ser mudado em Equipe e ajustes → Maquininhas do balcão.`, "ok");
      setTimeout(() => {
        const el = document.getElementById("bmq-" + nova.id);
        if (el) el.focus();
      }, 60);
      return;
    }
    if (b && b.dataset.reserva !== undefined) {
      S.reserva = true;
      S.ultimoQuem = "0";
      telaLogin();
      return;
    }
    if (b && b.dataset.quem !== undefined) {
      $("#l-quem").value = b.dataset.quem;
      document.querySelectorAll(".login .chip").forEach((c) => c.setAttribute("aria-pressed", String(c === b)));
      const p = (S.pessoas || []).find((x) => x.id === b.dataset.quem);
      $("#l-corpo").innerHTML = htmlSenha(p);
      const av = document.querySelector(".login > .aviso");
      if (av) av.remove();
      $("#f-login").classList.add("tem");
      entTitulo();
      focaSenha();
      return;
    }
    if (b && b.dataset.lTroca !== undefined) {
      const q = $("#l-quem").value;
      $("#l-quem").value = "";
      $("#l-corpo").innerHTML = "";
      $("#f-login").classList.remove("tem");
      document.querySelectorAll(".login .chip").forEach((c) => { c.setAttribute("aria-pressed", "false"); if (c.dataset.quem === q) c.focus(); });
      entTitulo();
      return;
    }
    // só neste aparelho: abre o aplicativo do cliente; a faixa de lá (pedido.js) traz de volta
    if (b && b.dataset.painelLoja !== undefined) return fecharMenu();
    if (b && b.dataset.appCliente !== undefined) {
      try { sessionStorage.setItem("do-painel", "1"); } catch (_) {}
      location.href = "/pedido";
      return;
    }
    if (b && b.dataset.esqueci !== undefined) return void esqueciSenha();
    if (b && b.dataset.naoSou !== undefined) return void sair();
    if (b && b.id === "btn-minha-senha") {
      fecharMenu();
      abrirMinhaSenha();
      return;
    }
    if (!b) return;
    if (b.id === "btn-importar" || b.dataset.act === "importar") $("#arquivo").click();
    else if (b.id === "btn-config" || b.dataset.act === "ajustes") {
      fecharMenu();
      if (!fecharAjustes()) abrirAjustes();
    } else if (b.dataset.ver) {
      const hoje = turnoAgora();
      const ids = Object.keys(S.turnos).sort().reverse();
      S.view = "turno";
      S.sel = S.turnos[hoje] ? hoje : ids[0];
      S.aba = b.dataset.ver === "pedidos" ? "pedidos" : "resumo";
      S.abaTroca = true;
      S.verTodos = false;
      S.filtro = { q: "", pg: "", ent: "", st: "" };
      render();
      window.scrollTo({ top: 0 });
    } else if (b.dataset.painel) {
      S.view = "painel";
      render();
      window.scrollTo({ top: 0 });
    } else if (b.dataset.t) {
      S.view = "turno";
      S.sel = b.dataset.t;
      S.verTodos = false;
      S.filtro = { q: "", pg: "", ent: "", st: "" };
      render();
      window.scrollTo({ top: 0 });
    } else if (b.dataset.act === "novo-if") {
      abrirPedidoIfood();
    } else if (b.dataset.edIf) {
      abrirPedidoIfood(b.dataset.edIf);
    } else if (b.dataset.rmIf) {
      removerPedidoIfood(b.dataset.rmIf);
    } else if (b.dataset.act === "iflinx-on") {
      setEntradas(S.sel, [[["ifoodNoLinx"], true]]);
    } else if (b.dataset.act === "novo-pedido") {
      abrirNovoPedido();
    } else if (b.dataset.act === "cancelar-pedido") {
      fecharModal();
    } else if (b.dataset.edPed) {
      abrirNovoPedido(b.dataset.edPed);
    } else if (b.id === "btn-colar" || b.id === "btn-colar-vazio") {
      abrirColar();
    } else if (b.id === "btn-online" || b.dataset.act === "online") {
      abrirOnline();
    } else if (b.dataset.rmRep) {
      const l = (S.cfg.repasses || []).filter((r) => r.id !== b.dataset.rmRep);
      if (!confirm("Apagar esta conferência do online?")) return;
      salvarRepasses(l);
      abrirOnline();
    } else if (b.id === "btn-novo-turno") {
      abrirNovoTurno();
    } else if (b.dataset.rmPed) {
      removerPedido(b.dataset.rmPed);
    } else if (b.dataset.exPed) {
      excluirPedido(b.dataset.exPed, false);
    } else if (b.dataset.volPed) {
      excluirPedido(b.dataset.volPed, true);
    } else if (b.dataset.act === "todos") {
      S.verTodos = true;
      render();
    } else if (b.dataset.act === "csv") csv();
    else if (b.dataset.act === "fechar" || b.dataset.act === "reabrir") {
      const id = S.sel;
      if (b.dataset.act === "fechar") {
        // equipe que ainda não contou a gaveta: leva à contagem. No resto, fecha direto desta página.
        if (!S.usuario.admin && calc(S.turnos[id]).g.contagem == null) abrirFechamentoSimples(null, id);
        else if (fecharTurno(id)) render();
      } else {
        const patch = { status: "aberto" };
        S.turnos[id] = Object.assign({}, S.turnos[id], patch);
        render();
        write(id, () => api("PATCH", "/api/turnos/" + id, patch));
      }
    } else if (b.dataset.act === "abrir-equipe") {
      abrirEquipe();
    } else if (b.id === "btn-notas-robo" || b.dataset.act === "notas-robo") {
      fecharMenu();
      abrirNotaFoto();
    } else if (b.id === "btn-produtos" || b.dataset.act === "produtos") {
      fecharMenu();
      baixarStatusProdutos();
    } else if (b.id === "btn-nota-foto" || b.dataset.act === "nota-foto") {
      fecharMenu();
      abrirNotaFoto();
    } else if (b.dataset.nf) {
      if (b.dataset.nf === "enviar") nfEnviar();
      else if (b.dataset.nf === "colar") nfColar();
      else if (b.dataset.nf === "voltar" && S.nf && !S.nf.enviando) { Object.assign(S.nf, { img: null, chave: "", erro: "", ok: "" }); pintaNotaFoto(); }
      else if (b.dataset.nf === "agora") nfAgora();
      else if (b.dataset.nf === "descartar") nfDescartar(b.dataset.id);
      else if (b.dataset.nf === "ja") api("POST", "/api/notas/foto/ja-lancada", { id: Number(b.dataset.id) }).catch((e) => { S.nf.erro = e.message || String(e); }).then(nfCarregar);
    } else if (b.dataset.nt) {
      if (b.dataset.nt === "iniciar") ntIniciar();
    } else if (b.dataset.fmAtivo !== undefined) {
      const l = formas().map((f) => Object.assign({}, f));
      const f = l[Number(b.dataset.fmAtivo)];
      if (f.ativo !== false && l.filter((x) => x.ativo !== false).length <= 1) {
        msg("Deixe pelo menos uma forma de pagamento ativa.");
        return;
      }
      f.ativo = f.ativo === false;
      salvarFormas(l);
    } else if (b.dataset.eqExcluir) {
      const f = S.equipe.find((x) => String(x.id) === b.dataset.eqExcluir);
      if (!confirm(`Excluir ${f ? f.nome : "este funcionário"}? Ele some da lista de entrada.`)) return;
      try {
        await api("DELETE", "/api/equipe/" + b.dataset.eqExcluir);
        msg(`${esc(f ? f.nome : "Funcionário")} excluído.`, "ok");
        await renderEquipe();
        renderHistGeral("");
      } catch (err) {
        msg("Não consegui excluir: " + esc(err.message));
      }
    } else if (b.dataset.mqExcluir !== undefined || b.dataset.fmExcluir !== undefined) {
      const ehMaq = b.dataset.mqExcluir !== undefined;
      const l = (ehMaq ? maqs() : formas()).map((x) => Object.assign({}, x));
      const i = Number(ehMaq ? b.dataset.mqExcluir : b.dataset.fmExcluir);
      const item = l[i];
      if (!item) return;
      if (usado(ehMaq ? "maq" : "forma", item.id)) {
        msg(`"${esc(item.nome)}" já tem valor lançado em algum turno. Use Desativar.`);
        return;
      }
      if (l.filter((x, j) => j !== i && x.ativo !== false).length < 1) {
        msg(ehMaq ? "Deixe pelo menos uma maquininha do balcão." : "Deixe pelo menos uma forma de pagamento.");
        return;
      }
      if (!confirm(`Excluir "${item.nome}"?`)) return;
      l.splice(i, 1);
      if (ehMaq) salvarMaqs(l);
      else salvarFormas(l);
      msg(`"${esc(item.nome)}" excluída.`, "ok");
    } else if (b.dataset.mqAtivo !== undefined) {
      const l = maqs().map((m) => Object.assign({}, m));
      const m = l[Number(b.dataset.mqAtivo)];
      if (m.ativo !== false && l.filter((x) => x.ativo !== false).length <= 1) {
        msg("Deixe pelo menos uma maquininha do balcão ativa.");
        return;
      }
      m.ativo = m.ativo === false;
      salvarMaqs(l);
    } else if (b.dataset.act === "backup") {
      baixarBackup();
    } else if (b.id === "btn-sair") {
      sair();
    } else if (b.dataset.eqAdmin) {
      try {
        await api("PATCH", "/api/equipe/" + b.dataset.eqAdmin, { admin: b.dataset.v === "1" });
        await renderEquipe();
        renderHistGeral($("#hg-pessoa") ? $("#hg-pessoa").value : "");
      } catch (err) {
        msg("Não consegui alterar: " + esc(err.message));
      }
    } else if (b.dataset.eqMoto) {
      try {
        await api("PATCH", "/api/equipe/" + b.dataset.eqMoto, { motoboys: b.dataset.v === "1" });
        await renderEquipe();
      } catch (err) {
        msg("Não consegui alterar: " + esc(err.message));
      }
    } else if (b.dataset.eqMes) {
      try {
        await api("PATCH", "/api/equipe/" + b.dataset.eqMes, { semMes: b.dataset.v === "1" });
        await renderEquipe();
      } catch (err) {
        msg("Não consegui alterar: " + esc(err.message));
      }
    } else if (b.dataset.eqAtivo) {
      try {
        await api("PATCH", "/api/equipe/" + b.dataset.eqAtivo, { ativo: b.dataset.v === "1" });
        await renderEquipe();
        renderHistGeral($("#hg-pessoa") ? $("#hg-pessoa").value : "");
      } catch (err) {
        msg("Não consegui alterar: " + esc(err.message));
      }
    } else if (b.dataset.eqSenha) {
      const f = S.equipe.find((x) => String(x.id) === b.dataset.eqSenha);
      const nome = f ? f.nome : "";
      if (!confirm(`Liberar uma senha nova para ${nome}? A senha atual deixa de valer e a pessoa cadastra outra na tela de entrada. Só libere se foi ela mesma que pediu.`)) return;
      try {
        await api("PATCH", "/api/equipe/" + b.dataset.eqSenha, { liberarSenha: true });
        if (S.usuario && nome === S.usuario.nome) return void carregar();
        msg(`Liberado. Agora ${esc(nome)} toca no próprio nome na tela de entrada e cadastra a senha.`, "ok");
        await renderEquipe();
        renderHistGeral("");
      } catch (err) {
        msg("Não consegui liberar: " + esc(err.message));
      }
    } else if (b.dataset.eqHist !== undefined) {
      renderHistGeral(b.dataset.eqHist);
      const hg = $("#hist-geral");
      if (hg) hg.scrollIntoView({ behavior: "smooth" });
    } else if (b.dataset.act === "restaurar") {
      $("#arq-backup").click();
    }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && S.fs && ev.target && ev.target.classList && ev.target.classList.contains("fs-in")) {
      ev.preventDefault();
      const b = document.querySelector('.fs-nav [data-fs="prox"]');
      if (b) b.click();
    }
  });
  document.addEventListener("input", (ev) => {
    if (ev.target && ev.target.dataset && ev.target.dataset.fsloja !== undefined && $("#fs-soma-loja")) {
      const soma = [...document.querySelectorAll("[data-fsloja]")].reduce((a, x) => a + (parseMoney(x.value) || 0), 0);
      $("#fs-soma-loja").textContent = brl(r2(soma));
    }
    if (ev.target && ev.target.dataset && ev.target.dataset.fsmaq !== undefined && $("#fs-soma")) {
      const soma = [...document.querySelectorAll("[data-fsmaq]")].reduce((a, x) => a + (parseMoney(x.value) || 0), 0);
      $("#fs-soma").textContent = brl(r2(soma));
    }
  });
  document.addEventListener("change", async (ev) => {
    if (ev.target.dataset && ev.target.dataset.pdfFormas) {
      const arq = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      await receberPdfFormas(arq);
      if ($("#modal .fs-box") && S.fs) desenhaFS();
      return;
    }
    if (ev.target.id === "vs-f-st") {
      S.vas.status = ev.target.value;
      carregarVasilhames();
      return;
    }
    if (ev.target.id === "dv-f-st" || ev.target.id === "dv-f-forn") {
      S.dev.status = $("#dv-f-st").value;
      S.dev.fornecedor = $("#dv-f-forn").value;
      carregarDevolucoes();
      return;
    }
    if (ev.target.dataset && ev.target.dataset.devSt) {
      const sel = ev.target;
      sel.disabled = true;
      try {
        await api("PATCH", "/api/devolucoes/" + sel.dataset.devSt, { status: sel.value });
        devMsg(sel.value === "devolvido" ? "Marcado como devolvido. ✓" : "Situação mudada para " + DEV_ST[sel.value] + ".", true);
      } catch (err) {
        devMsg("Não mudou a situação: " + esc(err.message));
      }
      carregarDevolucoes();
      return;
    }
    if (ev.target.id === "rs-arq") {
      const fl = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      if (fl) importarPlanilhaRes(fl);
      return;
    }
    const el = ev.target;
    if (el.dataset && (el.dataset.fsmaq !== undefined || el.dataset.fsloja !== undefined)) return;
    if (el.dataset && el.dataset.iflinx) {
      el.blur();
      setEntradas(S.sel, [[["ifoodNoLinx"], el.value === "" ? null : el.value === "1"]]);
      return;
    }
    if (el.id === "fc-turno") {
      abrirFechamento(el.value);
      return;
    }
    if (el.id === "sr-turno") {
      S.fcAlvo = el.value;
      await garantirTurno(el.value);
      render();
      return;
    }
    if (el.id === "arquivo" && el.files[0]) {
      importar(el.files[0]);
      el.value = "";
      return;
    }
    if (el.dataset.ent) {
      const k = el.dataset.ent,
        f = el.dataset.f,
        v = parseMoney(el.value);
      if (f === "din") setEntradas(S.sel, [[["entregadores", k, "din"], v]]);
      else {
        const atual = ((S.turnos[S.sel].entradas || {}).entregadores || {})[k] || {};
        const novo = Object.assign({}, atual, { [f]: v });
        const vs = MAQ.map(([x]) => novo[x]).filter((x) => x != null);
        setEntradas(S.sel, [
          [["entregadores", k, f], v],
          [["entregadores", k, "car"], vs.length ? r2(vs.reduce((a, b) => a + b, 0)) : null],
        ]);
      }
      return;
    }
    if (el.dataset.g) {
      setEntradas(S.sel, [[["gaveta", el.dataset.g], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.bal) {
      setEntradas(S.sel, [[["balcao", "vendas", el.dataset.bal], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.balze) {
      setEntradas(S.sel, [[["balcao", "ze"], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.loja) {
      setEntradas(S.sel, [[["balcao", "loja", el.dataset.loja], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.balzeq) {
      const n = parseInt(String(el.value).replace(/\D/g, ""), 10);
      setEntradas(S.sel, [[["balcao", "zeQtd"], isNaN(n) ? null : n]]);
      return;
    }
    if (el.dataset.baldesc) {
      setEntradas(S.sel, [[["balcao", "descontos"], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.obs) {
      setEntradas(S.sel, [[["obs"], el.value.trim().slice(0, 5000)]]);
      return;
    }
    if (el.dataset.bmq) {
      setEntradas(S.sel, [[["balcao", "maqs", el.dataset.bmq], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.mqNome !== undefined) {
      const l = maqs().map((m) => Object.assign({}, m));
      const i = Number(el.dataset.mqNome);
      const nome = el.value.trim();
      if (!nome) {
        el.value = l[i].nome;
        return;
      }
      l[i].nome = nome;
      salvarMaqs(l);
      return;
    }
    if (el.dataset.ifd) {
      setEntradas(S.sel, [[["ifood", "vendas", el.dataset.ifd], parseMoney(el.value)]]);
      return;
    }
    if (el.dataset.fmNome !== undefined || el.dataset.fmTipo !== undefined) {
      const i = Number(el.dataset.fmNome ?? el.dataset.fmTipo);
      const l = formas().map((f) => Object.assign({}, f));
      if (el.dataset.fmNome !== undefined) {
        const nome = el.value.trim();
        if (!nome) {
          el.value = l[i].nome;
          return;
        }
        l[i].nome = nome;
      } else l[i].tipo = el.value;
      salvarFormas(l);
      return;
    }
    if (el.id === "c-corte" || el.id === "c-tol") {
      saveCfg();
      return;
    }
    if (el.id === "hg-pessoa") {
      renderHistGeral(el.value);
      return;
    }
    if (el.id === "arq-backup" && el.files[0]) {
      restaurarBackup(el.files[0]);
      el.value = "";
      return;
    }
    if (el.id === "f-pg") {
      S.filtro.pg = el.value;
      render();
    }
    if (el.dataset && el.dataset.verSenha !== undefined) {
      el.closest("form").querySelectorAll(".pin input").forEach((i) => (i.type = el.checked ? "text" : "password"));
      return;
    }
    if (el.id === "f-ent") {
      S.filtro.ent = el.value;
      render();
    }
    if (el.id === "f-st") {
      S.filtro.st = el.value;
      render();
    }
  });
  document.addEventListener("input", (ev) => {
    if (ev.target.closest && ev.target.closest("#f-res")) {
      atualizaResultados();
      return;
    }
    if (ev.target.closest && ev.target.closest("#f-online")) {
      atualizaOnline();
      return;
    }
    if (ev.target.id === "sg-de" || ev.target.id === "sg-ate") {
      atualizaSangrias();
      return;
    }
    if (ev.target.id === "if-txt") {
      clearTimeout(S.ift);
      S.ift = setTimeout(infoIfood, 250);
      return;
    }
    if (ev.target.id === "cz-txt") {
      clearTimeout(S.czt);
      S.czt = setTimeout(infoColar, 300);
      return;
    }
    if (ev.target.id === "f-q") {
      S.filtro.q = ev.target.value;
      clearTimeout(S.qt);
      S.qt = setTimeout(() => {
        const pos = ev.target.selectionStart;
        S.pending = false;
        document.activeElement.blur();
        render();
        const q = $("#f-q");
        if (q) {
          q.focus();
          try {
            q.setSelectionRange(pos, pos);
          } catch (_) {}
        }
      }, 250);
    }
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      if (S.pending) render();
    }, 0);
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target.classList.contains("money")) ev.target.blur();
    if (ev.key === "Escape") {
      const modal = $("#modal") || ($("#menu") && $("#menu").classList.contains("aberto"));
      fecharModal();
      fecharMenu(true);
      if (!modal) fecharAjustes();
    }
    if (ev.key === "Enter" && ev.target.closest && ev.target.closest("#f-login") && !ev.target.matches(".chip")) {
      ev.preventDefault();
      const f = $("#f-login");
      if (f.requestSubmit) f.requestSubmit();
      else f.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    }
  });
  const app = $("#app");
  app.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    app.classList.add("drop");
  });
  app.addEventListener("dragleave", (ev) => {
    if (ev.target === app) app.classList.remove("drop");
  });
  app.addEventListener("drop", (ev) => {
    ev.preventDefault();
    app.classList.remove("drop");
    const f = ev.dataTransfer.files[0];
    if (f) importar(f);
  });

  /* ---------- backup ---------- */
  async function restaurarBackup(file) {
    try {
      const dados = JSON.parse(await file.text());
      if (!dados || !dados.turnos) throw new Error("esse arquivo não é um backup da conferência");
      const n = Object.keys(dados.turnos).length;
      if (
        !confirm(
          `Restaurar o backup "${file.name}" com ${n} turno(s)? Tudo o que está no sistema agora será substituído.`,
        )
      )
        return;
      await api("POST", "/api/restaurar", dados);
      await carregar();
      msg(`Backup restaurado: ${n} turno(s).`, "ok");
    } catch (err) {
      msg("Não consegui restaurar: " + esc(err.message || err));
    }
  }

  /* ---------- início ---------- */
  // parcial=true (só quando outra pessoa gravou algo): pede ao servidor só os turnos que mudaram
  async function carregar(parcial) {
    if (!S.sessao) {
      S.turnosMarca = null;
      telaLogin();
      return;
    }
    try {
      const guardado = S.carregado ? null : await gtLer();
      const usarMarca = parcial && S.turnosMarca && S.online;
      const desde = guardado ? guardado.marca : usarMarca ? S.turnosMarca : "";
      const e = await api("GET", "/api/estado" + (desde ? "?desde=" + encodeURIComponent(desde) : ""));
      if (S.usuario && e.eu && ["admin", "motoboys", "semMes"].some((k) => !!S.usuario[k] !== !!e.eu[k])) {
        for (const k of ["admin", "motoboys", "semMes"]) S.usuario[k] = !!e.eu[k]; // liberado ou retirado em Equipe: o menu muda sem precisar entrar de novo
        guardarSessao();
        mostrarUsuario();
      }
      if (!parcial && e.eu && e.eu.semSenha) return telaCriarSenha(e.eu.id, e.eu.nome); // v2026.12.29a
      if (desde && e.parcial) S.turnos = Object.assign({}, guardado ? guardado.turnos : S.turnos, e.turnos || {});
      else S.turnos = e.turnos || {};
      // só o que veio do servidor: depois daqui a pessoa pode mexer num turno e o salvar falhar
      if (!S.carregado && (!guardado || !e.parcial || Object.keys(e.turnos || {}).length)) setTimeout(gtGuarda, 4000, Object.assign({}, S.turnos), e.marca, hojeISO()); // depois de a tela montar
      S.turnosMarca = e.marca || null;
      S.cfg = e.config || S.cfg;
      S.roboStone = e.roboStone || null;
      S.versao = e.versao || 0;
      S.online = true;
      S.carregado = true;
      S.falhou = false;
      S.hist = {};
      mostrarUsuario();
      render();
      const esq = (e.senhaPedidos || []).join(", ");
      if (esq && esq !== S.senhaAvisada) msg(`${esc(esq)} esqueceu a senha e pediu uma nova. <button class="btn small primary" type="button" data-act="abrir-equipe">Ver equipe</button>`, "info");
      S.senhaAvisada = esq;
      setTimeout(autoSepararLinx, 0);
      if (S.fs && document.querySelector(".fs-modal")) setTimeout(desenhaFS, 50);
      if (S.recebido) setTimeout(aplicarRecebido, 0);
      else setTimeout(checarRobo, 600);
    } catch (err) {
      S.online = false;
      if (err.sessao) {
        S.sessao = "";
        S.usuario = null;
        guardarSessao();
        msg("");
        telaLogin(/expirad/.test(err.message) ? "Sua sessão terminou. Entre de novo." : "");
      } else if (!S.carregado) {
        S.falhou = true;
        render();
      } else
        msg("Não consegui carregar os dados: " + esc(err.message) + ". Confira a internet e recarregue a página.");
    }
  }
  document.addEventListener("submit", async (ev) => {
    const f = ev.target;
    if (f.id === "f-vas") {
      ev.preventDefault();
      vasSalvar();
      return;
    }
    if (f.id === "f-dev") {
      ev.preventDefault();
      devSalvar();
      return;
    }
    if (f.id === "f-login") {
      ev.preventDefault();
      enviarLogin();
    } else if (f.id === "f-minha-senha") {
      ev.preventDefault();
      salvarMinhaSenha();
    } else if (f.id === "f-novo") {
      ev.preventDefault();
      try {
        await api("POST", "/api/equipe", { nome: $("#n-nome").value, admin: $("#n-admin").checked });
        msg("Funcionário cadastrado. Ele já pode tocar no próprio nome na tela de entrada e criar a senha.", "ok");
        await renderEquipe();
        renderHistGeral("");
      } catch (err) {
        msg("Não consegui cadastrar: " + esc(err.message));
      }
    } else if (f.id === "f-pedido") {
      ev.preventDefault();
      salvarNovoPedido();
    } else if (f.id === "f-pedido-if") {
      ev.preventDefault();
      salvarPedidoIfood();
    } else if (f.id === "f-colar") {
      ev.preventDefault();
      importarColado();
    } else if (f.id === "f-ifood") {
      ev.preventDefault();
      importarIfood();
    } else if (f.id === "f-res") {
      ev.preventDefault();
      salvarCustosRes();
    } else if (f.id === "f-online") {
      ev.preventDefault();
      salvarOnline();
    } else if (f.id === "f-turno") {
      ev.preventDefault();
      salvarNovoTurno();
    } else if (f.id === "f-forma") {
      ev.preventDefault();
      const nome = $("#fm-nome").value.trim();
      if (!nome) {
        msg("Digite o nome da nova forma de pagamento.");
        return;
      }
      if (formas().some((x) => x.nome.toLowerCase() === nome.toLowerCase())) {
        msg("Já existe uma forma com esse nome.");
        return;
      }
      const l = formas().map((x) => Object.assign({}, x));
      l.push({ id: "f" + Date.now().toString(36), nome, tipo: $("#fm-tipo").value, ativo: true });
      salvarFormas(l);
      msg(`Forma "${esc(nome)}" adicionada. Ela já aparece no balcão e no iFood dos turnos abertos.`, "ok");
    } else if (f.id === "f-maq") {
      ev.preventDefault();
      const nome = $("#mq-nome").value.trim();
      if (!nome) {
        msg("Digite o nome da nova maquininha.");
        return;
      }
      if (maqs().some((x) => x.nome.toLowerCase() === nome.toLowerCase())) {
        msg("Já existe uma maquininha com esse nome.");
        return;
      }
      const l = maqs().map((x) => Object.assign({}, x));
      l.push({ id: "m" + Date.now().toString(36), nome, ativo: true });
      salvarMaqs(l);
      msg(`Maquininha "${esc(nome)}" adicionada.`, "ok");
    }
  });
  try {
    const g = JSON.parse(localStorage.getItem("conf-sessao") || "null");
    if (g && g.t) {
      S.sessao = g.t;
      S.usuario = g.u || null;
    }
  } catch (_) {}
  carregaMarcas();
  mostrarUsuario();
  render();
  carregar();
  setInterval(async () => {
    if (document.hidden) return;
    if (!S.online || !S.sessao) return;
    try {
      const j = await api("GET", "/api/versao");
      if (window.alertaNota) window.alertaNota(j.alerta || null); // v2026.12.29zm
      if (j.versao !== S.versao) {
        const ae = document.activeElement;
        if (ae && ae.matches && ae.matches("input")) return;
        await carregar(true);
      }
    } catch (_) {}
  }, 10000);
})();

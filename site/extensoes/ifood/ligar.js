// Bebidas gelando: roda DENTRO da página do Catálogo do iFood (navegador já logado) e LIGA os produtos pedidos pelo
// site (os que chegaram na nota fiscal há 8 h e estão desligados). Produto que já está ligado não é mexido.
// v4.2: o caminho do vídeo do Tálisson (01/01): com mais de um produto da mesma marca na fila, busca a marca uma vez só e muda todos os que
// estão na tela juntos. Entende a rodinha e o botão cinza (travado) que o iFood mostra depois do toque, sem esperar à toa.
// v4.0: procura primeiro pelo nome inteiro (o nome que o próprio iFood usa), espera menos entre um passo e outro e deixa o Catálogo
// aberto por 4 horas, acordando na hora em que o site pede.
// v3.6: procura primeiro pelo código de barras, espera só o necessário e, no fim da fila, fica uns 5 min com a página aberta
// perguntando se tem mais: o próximo produto começa sem abrir o Catálogo de novo.
// v3.2: procura aos poucos, de 3 em 3 letras (pedido do Tálisson).
// v3.1: também DESLIGA, só quando o pedido vier com acao "desligar" (tela "Ativar/desativar produtos" do site).
// alvos: [{ pedido, id, nome, acao }] → responde, por mensagem, [{ pedido, id, ok, detalhe }]
export function ligarIfood(alvos, execId) {
  if (window.__sbLigando) return "ja-rodando";
  window.__sbLigando = true;
  const fim = (msg) => { window.__sbLigando = false; chrome.runtime.sendMessage({ tipo: "gelar-resultado", execId, ...msg }); };
  // aba em segundo plano: depois de uns minutos o Chrome segura os relógios da página (até 1 vez por minuto). O relógio da
  // extensão não é segurado, então quem responder primeiro vale.
  const esp = (ms) => new Promise((r) => { setTimeout(r, ms); if (ms <= 25000) try { chrome.runtime.sendMessage({ tipo: "espera", ms }).then((x) => x && r(), () => {}); } catch (e) {} });
  const esperaAte = (cond, ms) => new Promise((res) => {
    if (cond()) return res(true);
    const inicio = Date.now();
    const ob = new MutationObserver(() => { if (cond()) { ob.disconnect(); res(true); } else if (Date.now() - inicio > ms) { ob.disconnect(); res(false); } });
    ob.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    esp(ms).then(() => { ob.disconnect(); res(cond()); });
  });
  // o alvo pode vir só com o nome que a pessoa copiou do iFood (porNome): aí vale a linha com o nome igualzinho, se for uma só
  const igual = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const linha = (a) => {
    if (a.id) return document.querySelector(`tr[data-testid="product-row-${a.id}"]`);
    const l = [...document.querySelectorAll('tr[data-testid^="product-row-"]')].filter((t) => igual(t.querySelector("a")?.innerText) === igual(a.nome));
    if (l.length > 1) a.repetido = true;
    return l.length === 1 ? l[0] : null;
  };
  let acordou = false, acordar = () => { acordou = true; };
  try { chrome.runtime.onMessage.addListener((m) => { if (m && m.tipo === "acorda") acordar(); }); } catch (e) {}
  const LIMITE = 90000; // 1 minuto e meio procurando cada produto; passou disso, avisa e vai para o próximo
  // a pessoa apertou Parar no site? (sem resposta do site, segue)
  const parou = async (a) => { try { const r = await chrome.runtime.sendMessage({ tipo: "gelar-pode", pedido: a.pedido }); return !!r && r.pode === false; } catch (e) { return false; } };
  const chave = (tr) => [...tr.querySelectorAll("input[type=checkbox]")].filter((x) => x.name !== "select-products").pop();
  const querLigar = (a) => a.acao !== "desligar";
  // depois do toque o iFood troca o botão por uma rodinha e devolve o botão já na posição nova, cinza e travado ("As ações ficam
  // bloqueadas durante atualização do status"): travado na posição pedida = o iFood aceitou
  const travado = (s) => s.disabled || s.getAttribute("aria-disabled") === "true" || !!s.closest('[aria-disabled="true"], fieldset[disabled]');
  const naTela = (a) => { const t = linha(a); if (!t) return "sumiu"; const s = chave(t); return !s ? "girando" : (s.checked === querLigar(a) ? "certo" : "errado") + (travado(s) ? "-travado" : ""); };
  const AVISO_OK = /altera[cç][aã]o foi enviada/i;
  const avisou = () => AVISO_OK.test(document.body.textContent || "");
  const MARCAS = /(^|[^\p{L}\p{N}])(brahma|skol|pepsi|stella|coca[- ]cola|heineken|budweiser|corona|spaten|antarctica|original|bohemia|amstel|michelob|itaipava|devassa|petra|beats|smirnoff|cabar[eé]|ypi[oó]ca|pit[uú]|red bull|monster|tnt|fanta|sprite|sukita|soda|h2oh|gatorade|del valle|ruffles|doritos|cheetos|fandangos|torcida|halls|trident|lacta)(?![\p{L}\p{N}])/iu;
  const marca = (a) => (String(a.nome || "").match(MARCAS) || [])[2] || "";
  const primeiroId = () => document.querySelector('tr[data-testid^="product-row-"]')?.getAttribute("data-testid") || "";
  const chipMarcado = (c) => !!document.querySelector(`[data-testid="${c}"] input`)?.checked;
  const clicaChip = (c) => (document.querySelector(`[data-testid="${c}"] [role=checkbox]`) || document.querySelector(`[data-testid="${c}"] input`))?.click();
  const tiraAvisos = () => {
    for (const bt of document.querySelectorAll("button, a, [role=button]")) if (/^(Pular|Fechar|Agora não|Entendi)$/i.test((bt.innerText || "").trim())) bt.click();
    document.querySelectorAll('[data-testid^="partners-ai-chat"]').forEach((e) => { if (/overlay|onboarding/i.test(e.getAttribute("data-testid"))) e.remove(); });
  };
  // v3.9: o campo do Catálogo tem name="searchProducts", type="text" e placeholder "Busque pelo código do produto ou nome do item" (o /busc/ antigo não pegava "Busque")
  const campoBusca = () => [...document.querySelectorAll("input")].find((i) => i.name === "searchProducts" || i.type === "search" || /busqu|busc|pesquis|procur|c[oó]digo do produto|nome do item/i.test((i.placeholder || "") + " " + (i.getAttribute("aria-label") || "")));
  let filtroMexido = true; // o Catálogo abre em "Em venda": a primeira busca troca para Todos, senão não acha produto desligado
  const digitar = (inp, texto) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(inp, texto);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  };
  // deixa marcado só o filtro pedido (Todos, Em venda ou Pausados)
  async function soFiltro(alvo) {
    const antes = idsNaTela();
    let mexeu = false;
    if (!chipMarcado(alvo)) { mexeu = true; clicaChip(alvo); await esperaAte(() => chipMarcado(alvo), 1500); await esp(100); }
    for (const outro of ["chip-ALL", "chip-active", "chip-inactive"]) if (outro !== alvo && chipMarcado(outro)) { mexeu = true; clicaChip(outro); await esperaAte(() => !chipMarcado(outro), 1500); await esp(100); }
    // segue assim que a lista nova aparecer
    if (mexeu) { await esperaAte(() => idsNaTela() && idsNaTela() !== antes, 4000); await esp(150); }
  }
  // janela que o iFood abriu por cima (confirmação, motivo, tempo de pausa…)
  // v4.1: o iFood deixa várias janelas prontas e ESCONDIDAS na página, do tamanho da tela; só conta a que a pessoa enxergaria
  const aVista = (e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.height > 0 && r.width > 0 && c.visibility !== "hidden" && c.display !== "none" && Number(c.opacity) > 0; };
  const janela = () => [...document.querySelectorAll('[role=dialog], [data-testid*=modal]')].find((e) => aVista(e) && (e.innerText || "").trim() && [...e.querySelectorAll("button")].some(aVista));
  // v3.2: nunca digita o nome completo de uma vez. Começa com 3 letras da palavra principal (pula "refrigerante", "cerveja"…) e
  // vai colocando de 3 em 3 até o produto aparecer. Se a lista acabar sem ele, recomeça pela palavra seguinte.
  // Quem decide se é o produto certo é sempre o código dele no iFood, nunca o nome.
  const COMUM = /^(refrigerantes?|refri|cervejas?|cerv|bebidas?|garrafas?|latas?|lat[aã]o|pack|caixa|unidades?|pacote|long|neck|agua|água|suco|vinho|vodka|whisky|energ[eé]tico|salgadinho|biscoito|com|sem|para|dos?|das?)$/i;
  const idsNaTela = () => [...document.querySelectorAll('tr[data-testid^="product-row-"]')].map((t) => t.getAttribute("data-testid")).join();
  const temMaisPaginas = () => { const x = document.querySelector('[data-testid="page-next"]'); return !!x && !x.disabled && x.getAttribute("aria-disabled") !== "true"; };
  // espera a lista parar de mudar depois de digitar. O iFood deixa a lista vazia enquanto procura (1 a 5 s): vazia não é resposta
  async function listaParou(a, antes) {
    const inicio = Date.now();
    let ult = idsNaTela(), desde = Date.now();
    while (Date.now() - inicio < 9000) {
      if (a.id && linha(a)) return;
      await esp(80);
      const t = idsNaTela();
      if (t !== ult) { ult = t; desde = Date.now(); }
      const quieta = Date.now() - desde;
      if (quieta > (!t ? 5500 : t !== antes ? 900 : 2500)) return;
    }
  }
  // o código de barras acha o produto certo de uma vez; sem ele (ou se o iFood não achar), vai pelo nome, de 3 em 3 letras
  async function buscarPeloCodigo(inp, a) {
    if (!a.id || !/^\d{8,14}$/.test(a.ean || "")) return false;
    const antes = idsNaTela();
    digitar(inp, a.ean);
    await listaParou(a, antes);
    return !!linha(a);
  }
  // v4.0: o nome do pedido é o nome que está no iFood: escreve inteiro, uma busca só
  async function buscarPeloNome(inp, a) {
    const nome = String(a.nome || "").replace(/\s+/g, " ").trim();
    if (nome.length < 3) return false;
    const antes = idsNaTela();
    digitar(inp, nome);
    await listaParou(a, antes);
    return !!linha(a);
  }
  async function buscarAosPoucos(inp, a) {
    const nome = a.nome.replace(/\s+/g, " ").trim(), limite = a.ate - 15000; // guarda um pouco de tempo para olhar as páginas
    const pal = [...nome.matchAll(/\S+/g)].map((m) => ({ i: m.index, t: m[0].replace(/[^\p{L}\p{N}]/gu, "") })).filter((x) => x.t.length >= 3 && !/^\d/.test(x.t));
    const boas = pal.filter((x) => !COMUM.test(x.t));
    for (const { i } of (boas.length ? boas : pal.length ? pal : [{ i: 0 }]).slice(0, 4)) {
      const resto = nome.slice(i, i + 60);
      for (let n = 3; ; n += 3) {
        if (Date.now() > limite || (await parou(a))) return false;
        const texto = resto.slice(0, n);
        if (texto.endsWith(" ") && n < resto.length) continue; // espaço no fim não muda a busca
        const antes = idsNaTela();
        digitar(inp, texto);
        await listaParou(a, antes);
        if (linha(a)) return true;
        if (n >= resto.length || !idsNaTela() || !temMaisPaginas()) break; // mais letras só diminuem esta lista
      }
    }
    return !!linha(a);
  }
  // acha a linha do produto: 1º pela busca do Catálogo; se não der, passa as páginas (dos desligados, ou dos ligados)
  async function acharLinha(a) {
    if (filtroMexido) { await soFiltro("chip-ALL"); filtroMexido = false; }
    if (linha(a)) return linha(a);
    const inp = campoBusca();
    if (inp) {
      if ((await buscarPeloNome(inp, a)) || (await buscarPeloCodigo(inp, a)) || (await buscarAosPoucos(inp, a))) return linha(a);
      if (await parou(a)) return null;
      const cheia = idsNaTela();
      digitar(inp, "");
      await esperaAte(() => idsNaTela() && idsNaTela() !== cheia, 6000);
    }
    filtroMexido = true;
    await soFiltro(a.acao === "desligar" ? "chip-active" : "chip-inactive");
    for (let pag = 1; pag <= 400 && Date.now() < a.ate; pag++) {
      if (linha(a)) return linha(a);
      if (pag % 5 === 0 && (await parou(a))) return null;
      const prox = document.querySelector('[data-testid="page-next"]');
      if (!prox || prox.disabled || prox.getAttribute("aria-disabled") === "true") break;
      const antes = primeiroId();
      tiraAvisos();
      prox.click();
      if (!(await esperaAte(() => primeiroId() && primeiroId() !== antes, 20000))) break;
    }
    return linha(a);
  }
  (async () => {
    const out = [];
    let cliques = 0;
    try {
      const pronto = await esperaAte(() => document.querySelector('[data-testid="chip-ALL"], [data-testid="chip-active"]') || /\/login/.test(location.pathname), 90000);
      if (/\/login/.test(location.pathname) || !pronto) return fim({ erro: /\/login/.test(location.pathname) ? "o iFood saiu da conta neste computador" : "o Catálogo do iFood não abriu em 90 s" });
      tiraAvisos();
      // cada produto é contado ao site assim que termina, sem esperar os outros
      const conta = (r) => { const { ate, repetido, ean, ...x } = r; out.push(x); chrome.runtime.sendMessage({ tipo: "gelar-parcial", execId, item: x }).catch(() => {}); };
      // acabou a fila: espera o próximo pedido sem mexer no iFood, por até 4 horas. A extensão acorda a página na hora do pedido
      const soneca = async () => { if (!acordou) await Promise.race([(async () => { for (let i = 0; i < 3 && !acordou; i++) await esp(20000); })(), new Promise((r) => { acordar = () => { acordou = true; r(); }; })]); };
      const mais = async () => {
        for (let vazio = Date.now(); Date.now() - vazio < 4 * 3600000; await soneca()) {
          acordou = false;
          const r = await Promise.race([chrome.runtime.sendMessage({ tipo: "gelar-mais", execId }).catch(() => null), esp(20000)]);
          if (r && r.fim) return null;
          if (r && (r.alvos || []).length) return r.alvos;
          document.title = "Sertão Beer: pronto para o próximo produto. NÃO FECHE";
          if (/\/login/.test(location.pathname)) return null;
        }
        return null;
      };
      const palavra = (a) => (querLigar(a) ? "ligado" : "desligado");
      const confirmar = (a) => [...document.querySelectorAll("[role=dialog] button, [data-testid*=modal] button")].find((b) => aVista(b) && (querLigar(a) ? /ativar|confirmar|ligar|sim|continuar/i : /desativar|pausar|desligar|confirmar|continuar|\bsim\b/i).test(b.innerText || "") && !/cancelar|não|voltar/i.test(b.innerText || ""));
      // com o filtro "Em venda" ou "Pausados" o produto some da lista quando muda: também é sinal de que pegou
      const pegou = (a) => { const e = naTela(a); return /^certo/.test(e) || (e === "sumiu" && filtroMexido && !!primeiroId()); };
      const semPergunta = {}; // ações que o iFood já fez aqui sem abrir pergunta: só essas vão várias de uma vez
      const aperta = (a) => { const t = linha(a), sw = chave(t); t.scrollIntoView({ block: "center" }); (sw.closest("label") || sw).click(); };
      // espera o iFood responder ao toque. avisoAntes: já havia um aviso na tela, então ele não vale como resposta
      async function respondeu(a, avisoAntes) {
        let ok = false, perguntou = false, girou = false;
        // passou pela rodinha e o botão voltou como estava: o iFood recusou, não adianta esperar mais
        const recusou = () => { const e = naTela(a); if (e === "girando") girou = true; return girou && e === "errado"; };
        for (let v = 0; v < 2; v++) {
          await esp(100);
          await esperaAte(() => recusou() || confirmar(a) || pegou(a), 8000);
          const conf = confirmar(a);
          if (conf) { perguntou = true; conf.click(); await esperaAte(() => !confirmar(a), 1500); await esp(200); }
          await esperaAte(() => recusou() || pegou(a), 8000);
          ok = pegou(a);
          const certeza = () => naTela(a) === "certo-travado" || (!avisoAntes && pegou(a) && avisou());
          // o botão muda na hora do toque e só depois vem a rodinha; e o iFood pode recusar e voltar o botão
          if (ok && !certeza()) {
            await esperaAte(() => certeza() || !pegou(a), 800);
            if (!certeza()) { await esperaAte(() => naTela(a) !== "girando", 10000); if (!certeza()) await esp(300); ok = pegou(a); }
          }
          if (!confirmar(a)) break; // a pergunta pode aparecer só depois que o botão muda
        }
        if (ok && !perguntou) semPergunta[a.acao] = true;
        return ok;
      }
      async function confere(a) {
        let ok = false;
        // v4.1: o iFood às vezes demora a mostrar a mudança: procura o produto de novo antes de dizer que não deu
        for (let v = 0; v < 3 && !ok && !janela() && campoBusca(); v++) {
          digitar(campoBusca(), "");
          await esp(v ? 3500 : 1500);
          await buscarPeloNome(campoBusca(), a);
          await esperaAte(() => { const t = linha(a); return !!t && !!chave(t); }, 3000);
          ok = /^certo/.test(naTela(a));
        }
        const j = janela();
        if (!ok && j) {
          conta({ ...a, ok: false, detalhe: "o iFood abriu uma pergunta que eu não sei responder: " + (j.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120) });
          [...j.querySelectorAll("button")].find((b) => /cancelar|fechar|voltar/i.test((b.innerText || "") + (b.getAttribute("aria-label") || "")))?.click();
          return void (await esp(1000));
        }
        conta({ ...a, ok, detalhe: ok ? palavra(a) : "cliquei mas o iFood não mostrou " + palavra(a) });
      }
      // muda de uma vez os produtos que já estão na tela
      async function juntos(lista) {
        const parados = await Promise.all(lista.map((a) => (naTela(a).startsWith("certo") ? false : parou(a)))), ruins = [], esperas = [];
        for (const [i, a] of lista.entries()) {
          if (naTela(a).startsWith("certo")) { conta({ ...a, ok: true, detalhe: "já estava " + palavra(a) }); continue; }
          if (parados[i]) { conta({ ...a, ok: false, detalhe: "parado por quem pediu" }); continue; }
          if (naTela(a) !== "errado") { fila.push(a); continue; } // mudou no meio do caminho: volta para a fila
          if (cliques++) await esp(200);
          aperta(a);
          esperas.push(respondeu(a, true).then((ok) => { if (ok) conta({ ...a, ok, detalhe: palavra(a) }); else ruins.push(a); }));
        }
        await Promise.all(esperas);
        for (const a of ruins) await confere(a);
      }
      const marcasVistas = new Map(); // marca -> quando buscou (não repete à toa se o produto não estava na primeira página)
      let fila = [...alvos];
      const igualA = (x, y) => x.id === y.id;
      for (; fila.length || (fila = (await mais()) || []).length; ) {
        const a = fila.shift();
        a.ate = a.ate || Date.now() + LIMITE;
        const quer = querLigar(a);
        document.title = `⏳ ${quer ? "Ligando" : "Desligando"} no iFood p/ Sertão Beer – NÃO FECHE`;
        try {
          const m = marca(a).toLowerCase();
          if (m && a.id && !linha(a) && campoBusca() && fila.some((x) => x.id && marca(x).toLowerCase() === m) && Date.now() - (marcasVistas.get(m) || 0) > 30000) {
            marcasVistas.set(m, Date.now());
            if (filtroMexido) { await soFiltro("chip-ALL"); filtroMexido = false; }
            const antes = idsNaTela();
            digitar(campoBusca(), marca(a));
            await listaParou(a, antes);
            await esperaAte(() => { const t = linha(a); return !t || !!chave(t); }, 3000);
          }
          // o mesmo produto duas vezes na fila (ligar e depois desligar) vai um de cada vez, na ordem
          const prontos = [a, ...fila].filter((x, i, l) => x.id && semPergunta[x.acao] && /^(certo|errado$)/.test(naTela(x)) && l.findIndex((y) => igualA(x, y)) === i);
          if (prontos.length > 1 && prontos[0] === a) {
            fila = fila.filter((x) => !prontos.includes(x));
            await juntos(prontos.slice(0, 10));
            fila.unshift(...prontos.slice(10));
            continue;
          }
          const tr = await acharLinha(a);
          if (!tr) { conta({ ...a, ok: false, detalhe: a.repetido ? "tem mais de um produto com esse nome no iFood" : "não encontrei o produto no iFood" }); continue; }
          if (!a.id) a.achou = { id: tr.getAttribute("data-testid").replace("product-row-", ""), nome: (tr.querySelector("a")?.innerText || a.nome).trim() };
          if (a.achou) a.id = a.achou.id;
          // o iFood desenha a linha primeiro e o botão um pouco depois (v3.5): espera antes de dizer que não achou
          await esperaAte(() => { const t = linha(a); return !!t && !!chave(t); }, 12000);
          if (!chave(linha(a) || tr)) { conta({ ...a, ok: false, detalhe: "não achei o botão liga/desliga" }); continue; }
          if (/^certo/.test(naTela(a))) { conta({ ...a, ok: true, detalhe: "já estava " + palavra(a) }); continue; }
          if (naTela(a) === "errado-travado") {
            // o iFood ainda está gravando a mudança anterior deste produto: faz os outros e volta nele
            if (Date.now() > a.ate) { conta({ ...a, ok: false, detalhe: "o iFood ainda está gravando a mudança anterior deste produto. Tente de novo em alguns minutos" }); continue; }
            if (await parou(a)) { conta({ ...a, ok: false, detalhe: "parado por quem pediu" }); continue; }
            if (!fila.some((x) => naTela(x) !== "errado-travado")) {
              const r = await Promise.race([chrome.runtime.sendMessage({ tipo: "gelar-mais", execId }).catch(() => null), esp(5000)]);
              if (r && (r.alvos || []).length) fila.push(...r.alvos);
              else if (!(await esperaAte(() => naTela(a) !== "errado-travado", 4000))) { if (campoBusca()) { digitar(campoBusca(), ""); await esp(700); await buscarPeloNome(campoBusca(), a); } }
            }
            fila.push(a);
            continue;
          }
          if (await parou(a)) { conta({ ...a, ok: false, detalhe: "parado por quem pediu" }); continue; }
          if (cliques++) await esp(200); // com pausa entre um toque e outro
          const avisoAntes = avisou();
          aperta(a);
          if (await respondeu(a, avisoAntes)) conta({ ...a, ok: true, detalhe: palavra(a) });
          else await confere(a);
        } catch (e) { conta({ ...a, ok: false, detalhe: "erro: " + (e && e.message ? e.message : e) }); }
      }
      fim({ itens: out });
    } catch (e) { fim({ erro: "erro ao ligar/desligar: " + (e && e.message ? e.message : e), itens: out }); }
  })();
  return "iniciado";
}

// Esta função roda DENTRO da página do Catálogo do iFood (navegador já logado), então não há login nem teste de robô.
// Ela só LÊ a lista (nome, EAN, preço, ligado/desligado) e devolve para a extensão por mensagem. Não muda nada no iFood.
// Para funcionar numa aba em segundo plano, espera as mudanças da página com MutationObserver (o Chrome deixa os
// relógios das abas escondidas bem lentos, mas não atrasa a observação da página).
export function coletarIfood(modo, execId) {
  if (window.__sbColetando) return "ja-rodando";
  window.__sbColetando = true;
  const fim = (msg) => { window.__sbColetando = false; chrome.runtime.sendMessage({ tipo: "ifood-resultado", execId, ...msg }); };
  // o relógio da extensão não fica lento quando a aba está escondida (v3.7)
  const esp = (ms) => new Promise((r) => { setTimeout(r, ms); if (ms <= 25000) try { chrome.runtime.sendMessage({ tipo: "espera", ms }).then((x) => x && r(), () => {}); } catch (e) {} });
  // espera até cond() ficar verdadeira, olhando a cada mudança da página (ou até o tempo acabar)
  const esperaAte = (cond, ms) => new Promise((res) => {
    if (cond()) return res(true);
    const inicio = Date.now();
    const ob = new MutationObserver(() => { if (cond()) { ob.disconnect(); res(true); } else if (Date.now() - inicio > ms) { ob.disconnect(); res(false); } });
    ob.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    esp(ms).then(() => { ob.disconnect(); res(cond()); });
  });
  const progresso = (t) => chrome.runtime.sendMessage({ tipo: "ifood-progresso", execId, texto: t }).catch(() => {});
  const linhas = () => [...document.querySelectorAll('tr[data-testid^="product-row-"]')].map((tr) => {
    const t = tr.innerText || "";
    const sw = [...tr.querySelectorAll("input[type=checkbox]")].filter((x) => x.name !== "select-products").pop();
    return {
      id: tr.getAttribute("data-testid").replace("product-row-", ""),
      nome: (tr.querySelector("a")?.innerText || "").trim(),
      ean: (t.match(/EAN\s*([A-Za-z0-9]+)/) || [])[1] || "",
      preco: (t.match(/R\$\s*([\d.,]+)/) || [])[1] || "",
      ativo: sw ? sw.checked : null,
    };
  });
  const primeiroId = () => document.querySelector('tr[data-testid^="product-row-"]')?.getAttribute("data-testid") || "";
  const chipMarcado = (c) => !!document.querySelector(`[data-testid="${c}"] input`)?.checked;
  const clicaChip = (c) => (document.querySelector(`[data-testid="${c}"] [role=checkbox]`) || document.querySelector(`[data-testid="${c}"] input`))?.click();
  const tiraAvisos = () => {
    for (const bt of document.querySelectorAll("button, a, [role=button]")) if (/^(Pular|Fechar|Agora não|Entendi)$/i.test((bt.innerText || "").trim())) bt.click();
    document.querySelectorAll('[data-testid^="partners-ai-chat"]').forEach((e) => { if (/overlay|onboarding/i.test(e.getAttribute("data-testid"))) e.remove(); });
  };
  (async () => {
    try {
      // 1) a página precisa mostrar os filtros do Catálogo (se cair na tela de login, o iFood saiu da conta)
      const pronto = await esperaAte(() => document.querySelector('[data-testid="chip-ALL"], [data-testid="chip-active"]') || /\/login/.test(location.pathname), 90000);
      if (/\/login/.test(location.pathname) || !pronto) {
        return fim({ erro: /\/login/.test(location.pathname) ? "o iFood saiu da conta neste computador: entre de novo no portal do iFood" : "o Catálogo do iFood não abriu em 90 s" });
      }
      tiraAvisos();
      // 2) filtro: Em venda (ou Todos) e desmarca os outros
      const alvo = modo === "ativos" ? "chip-active" : "chip-ALL";
      const jaEstava = chipMarcado(alvo) && !["chip-ALL", "chip-active", "chip-inactive"].some((c) => c !== alvo && chipMarcado(c)) && modo !== "ideal";
      if (!chipMarcado(alvo)) { clicaChip(alvo); await esp(800); }
      for (const outro of ["chip-ALL", "chip-active", "chip-inactive"]) if (outro !== alvo && chipMarcado(outro)) { clicaChip(outro); await esp(800); }
      // portfólio ideal: filtro à parte, que soma com o "Todos". Se não marcar, para aqui: melhor nada do que lista errada
      if (modo === "ideal") {
        const filtro = () => document.querySelector('input[name="strategic-portfolio"]');
        if (!(await esperaAte(filtro, 20000))) return fim({ erro: "não achei o filtro Portfólio ideal no Catálogo" });
        const jeitos = [() => (filtro().closest("[role=checkbox]") || filtro()).click(), () => filtro().click(), () => [...document.querySelectorAll("label")].find((l) => l.innerText.trim() === "Portfólio ideal")?.click()];
        for (const clica of jeitos) { if (filtro().checked) break; clica(); await esperaAte(() => filtro()?.checked, 3000); }
        if (!filtro()?.checked) return fim({ erro: "o filtro Portfólio ideal não marcou" });
      }
      await esp(jaEstava ? 1000 : 4000); // dá tempo para a lista recarregar com o filtro
      await esperaAte(() => document.querySelector('tr[data-testid^="product-row-"]'), 30000);
      // a etiqueta "Portfólio ideal" aparece em cada linha um pouco depois do nome
      const comEtiqueta = () => { const l = [...document.querySelectorAll('tr[data-testid^="product-row-"]')]; return l.length > 0 && l.every((tr) => /Portfólio ideal/.test(tr.innerText)); };
      if (modo === "ideal" && !(await esperaAte(comEtiqueta, 40000))) return fim({ erro: "o filtro Portfólio ideal não pegou" });
      if (modo === "ativos") {
        const l = linhas();
        if (l.length && l.some((x) => x.ativo === false)) return fim({ erro: "o filtro 'Em venda' não pegou (vieram produtos desligados)" });
      }
      // 3) passa as páginas até o fim
      const todos = []; const vistos = new Set();
      let completo = false;
      const maxPag = modo === "ideal" ? 150 : modo === "ativos" ? 300 : 3000;
      for (let pag = 1; pag <= maxPag; pag++) {
        if (modo === "ideal" && !(await esperaAte(comEtiqueta, 40000))) break; // página que não carregou: manda como incompleto
        // v4.5: o botão liga/desliga aparece um pouco depois do nome; sem esperar, o produto ativo ia para o site como desligado
        await esperaAte(() => { const l = linhas(); return l.length > 0 && l.every((x) => x.ativo !== null); }, 8000);
        linhas().forEach((x) => { if (!vistos.has(x.id)) { vistos.add(x.id); todos.push(x); } });
        document.title = `⏳ Lendo p/ Sertão Beer: pág. ${pag} (${todos.length}) – NÃO FECHE`;
        if (pag === 1 || pag % 5 === 0) progresso(`página ${pag}, ${todos.length} produtos`);
        const prox = document.querySelector('[data-testid="page-next"]');
        if (!prox || prox.disabled || prox.getAttribute("aria-disabled") === "true") { completo = true; break; }
        const antes = primeiroId();
        tiraAvisos();
        prox.click();
        let mudou = await esperaAte(() => primeiroId() && primeiroId() !== antes, 20000);
        if (!mudou) { prox.click(); mudou = await esperaAte(() => primeiroId() && primeiroId() !== antes, 20000); }
        if (!mudou) break; // parou no meio: manda o que leu, marcado como incompleto
        await esp(150);
      }
      if (!todos.length) return fim({ erro: "a lista do Catálogo veio vazia" });
      fim({ saida: { quando: new Date().toISOString(), modo, completo, total: todos.length, ativos: todos.filter((x) => x.ativo).length, itens: todos } });
    } catch (e) { fim({ erro: "erro na leitura: " + (e && e.message ? e.message : e) }); }
  })();
  return "iniciado";
}

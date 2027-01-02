// Botão "Buscar pedidos agora" do site: roda DENTRO da página Pedidos do Portal do Parceiro (navegador já logado).
// Só LÊ: espera a lista carregar, aperta "Carregar mais"/"Ver mais" se houver, e copia o texto da página
// (igual ao favorito "Enviar ao caixa" / Ctrl+A Ctrl+C). Não aceita, não cancela e não muda nada no iFood.
// v4.3: pronta = a página já estava aberta de uma leitura anterior; em vez de abrir o portal do zero (uns 50 s no PC da loja),
// sai para o Início e volta para Pedidos pelo menu do próprio portal, que busca a lista de novo (1 a 3 s).
export function lerPedidosIfood(execId, diaAlvo, pronta) {
  if (window.__sbPedidos) return "ja-rodando";
  window.__sbPedidos = true;
  const fim = (msg) => { window.__sbPedidos = false; chrome.runtime.sendMessage({ tipo: "pedidos-resultado", execId, url: location.href, ...msg }); };
  const andamento = (t) => chrome.runtime.sendMessage({ tipo: "pedidos-andamento", execId, texto: t }).catch(() => {});
  const esperaAte = (cond, ms) => new Promise((res) => {
    if (cond()) return res(true);
    const inicio = Date.now();
    const ob = new MutationObserver(() => { if (cond()) { ob.disconnect(); res(true); } else if (Date.now() - inicio > ms) { ob.disconnect(); res(false); } });
    ob.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    setTimeout(() => { ob.disconnect(); res(cond()); }, ms);
  });
  // texto da página como o Ctrl+A / Ctrl+C (mesma leitura do favorito "Enviar ao caixa", com as partes "escondidas" dos componentes)
  const capturaTexto = () => {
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
        const d = cs.display;
        if (/block|flex|grid|table-row|list-item|^table$/.test(d)) x = "\n" + x + "\n";
        else if (d === "table-cell") x = x + "\t";
      }
      return x;
    };
    let t = "";
    try { t = T(document.body).replace(/[ \t]*\n[ \t\n]*/g, "\n"); } catch (_) {}
    return t && t.length > 20 ? t : document.body.innerText;
  };
  // v3.0: lê a lista que a própria página recebeu do iFood (gancho.js): valores exatos, sem depender do desenho da tela
  // e sem esperas por relógio (o Chrome segura os relógios das abas de trás). O texto da tela fica de reserva.
  const naLogin = () => /login|entrar|auth|sign-?in/i.test(location.hostname + location.pathname) || (!!document.querySelector("input[type=password]") && !temLista());
  const listas = new Map();
  let aoChegar = null;
  const recebe = (p) => { listas.set(p.pagina, p); if (aoChegar) aoChegar(p); };
  document.addEventListener("sb-ifood-lista", (e) => { try { recebe(JSON.parse(e.detail)); } catch (_) {} });
  document.addEventListener("sb-ifood-listas", (e) => { try { JSON.parse(e.detail).forEach(recebe); } catch (_) {} });
  const esperaLista = (pagina, ms) => new Promise((res) => {
    if (listas.has(pagina)) return res(true);
    const t = setTimeout(() => { aoChegar = null; res(listas.has(pagina)); }, ms);
    aoChegar = () => { if (listas.has(pagina)) { clearTimeout(t); aoChegar = null; res(true); } };
  });
  // v4.6: a lista não traz os produtos. Abre na própria lista cada pedido ainda em aberto (só clica na linha, nunca nos botões
  // do pedido) e guarda quantidade e nome. Até 5 por leitura; o que já foi lido não abre de novo. Se não der, segue sem eles.
  const itens = {};
  let aoItem = null;
  document.addEventListener("sb-ifood-itens", (e) => { try { Object.assign(itens, JSON.parse(e.detail)); if (aoItem) aoItem(); } catch (_) {} });
  const FECHADO = /CANCEL|REJECT|DECLIN|CONCLU|DELIVER|DISPATCH|FINISH|COMPLET|EXPIR/i;
  const linhaDe = (n) => [...document.querySelectorAll('[data-testid="orders-table-external-id"]')].find((x) => (x.textContent || "").replace(/\D/g, "") === String(n).replace(/\D/g, ""));
  const abriuPedido = () => /[?&]orderId=/.test(location.search);
  const lerItens = async (pg) => {
    document.dispatchEvent(new CustomEvent("sb-ifood-pede-itens"));
    const tent = (window.__sbTentou = window.__sbTentou || {});
    const faltam = pg.dias.flatMap((g) => g.pedidos).filter((o) => o.st && !FECHADO.test(o.st) && !itens[o.id] && (tent[o.id] || 0) < 3).slice(0, 5);
    for (const o of faltam) {
      await esperaAte(() => !!linhaDe(o.n), 2000);
      const l = linhaDe(o.n);
      if (!l) continue;
      tent[o.id] = (tent[o.id] || 0) + 1;
      await new Promise((res) => {
        aoItem = () => itens[o.id] && res();
        chrome.runtime.sendMessage({ tipo: "espera", ms: 5000 }).then(res, res); // o relógio fica fora da aba: o Chrome segura o daqui
        l.click();
      });
      aoItem = null;
    }
  };
  // não deixa pedido aberto na tela: sai para o Início e volta, pelo menu do portal
  const fecharPedido = async () => {
    if (!abriuPedido() || !doMenu("home") || !doMenu("orders")) return;
    doMenu("home").click();
    if (await esperaAte(() => !location.pathname.startsWith("/orders") && !!doMenu("orders"), 5000)) { doMenu("orders").click(); await esperaAte(() => location.pathname.startsWith("/orders"), 5000); }
  };
  const visivelJ = (b) => { const q = b.getBoundingClientRect(); return q.width > 0 && q.height > 0; };
  const travado = (b) => b.disabled || b.getAttribute("aria-disabled") === "true" || /disabled/i.test(String(b.className || "")) || (b.closest("li") && /disabled/i.test(String(b.closest("li").className || "")));
  const botaoProxima = () => {
    const nome = (b) => [b.getAttribute("aria-label"), b.getAttribute("title"), b.getAttribute("data-testid"), (b.innerText || "").trim()].filter(Boolean).join(" ");
    const c = [...document.querySelectorAll("button, a, [role=button], li[title]")].filter(visivelJ);
    const b = c.find((x) => /pr[oó]xim|seguinte|next|avan[cç]ar/i.test(nome(x)) && !/anterior|previous|prev\b/i.test(nome(x))) || c.find((x) => /^(›|»|>|→)$/.test((x.innerText || "").trim()));
    return b && !travado(b) ? b : null;
  };
  // monta o que vai para o site: todos os dias a partir do dia do turno
  const juntar = (completo) => {
    const dias = new Map();
    for (const p of listas.values()) for (const g of p.dias) {
      if (diaAlvo && g.d < diaAlvo) continue;
      const d = dias.get(g.d) || { d: g.d, n: g.n, tot: g.tot, m: new Map() };
      d.n = Math.max(d.n || 0, g.n || 0); // pedido novo pode entrar no meio da leitura
      if (g.n === d.n) d.tot = g.tot;
      for (const o of g.pedidos) d.m.set(o.id, o);
      dias.set(g.d, d);
    }
    const pedidos = [], res = [];
    for (const d of [...dias.values()].sort((a, b) => (a.d < b.d ? -1 : 1))) {
      const l = [...d.m.values()];
      const soma = (f) => Math.round(l.filter(f).reduce((a, o) => a + (o.pg || 0), 0) * 100);
      const alvo = d.tot == null ? null : Math.round(d.tot * 100);
      // o total do dia pode contar ou não os cancelados: vale se bater de um dos dois jeitos
      const ok = alvo == null || Math.abs(soma(() => true) - alvo) <= 1 || Math.abs(soma((o) => !/CANCEL|REJECT|DECLIN/i.test(o.st || "")) - alvo) <= 1;
      res.push({ d: d.d, n: d.n, tot: d.tot, veio: l.length, ok });
      pedidos.push(...l.map((o) => (itens[o.id] ? { ...o, b: itens[o.id] } : o)));
    }
    return { v: 3, dia: diaAlvo || "", completo, dias: res, pedidos };
  };
  // devolve o resultado, ou null se a página não entregou a lista do jeito esperado (aí vale o texto da tela)
  const lerPelaLista = async (jaChegou) => {
    if (!jaChegou) document.dispatchEvent(new CustomEvent("sb-ifood-pede"));
    if (!listas.size && !(await esperaLista(0, 8000)) && !listas.size) return null;
    let pag = Math.min(...listas.keys());
    if (pag !== 0) return null;
    const inicio = Date.now();
    await lerItens(listas.get(0)).catch(() => {});
    const chegouNoFim = () => { const p = listas.get(pag); return !p.mais || (diaAlvo && p.dias.some((g) => g.d < diaAlvo)); };
    while (!chegouNoFim() && pag < 200) {
      let ok = false;
      for (let t = 0; t < 3 && !ok; t++) {
        await esperaAte(() => !!botaoProxima(), 8000);
        const b = botaoProxima();
        if (!b) break;
        b.click();
        ok = await esperaLista(pag + 1, 10000);
      }
      if (!ok) break;
      pag++;
      if (pag % 3 === 0) andamento(`lendo os pedidos, página ${pag + 1}`);
    }
    const completo = chegouNoFim();
    const j = juntar(completo);
    await fecharPedido().catch(() => {});
    return { texto: "SB-IFOOD-3 " + JSON.stringify(j), paginas: pag + 1, diag: `lista da página · ${((Date.now() - inicio) / 1000).toFixed(1)} s · ${j.pedidos.length} pedidos${completo ? "" : " · incompleta"}` };
  };
  const temLista = () => /R\$\s*-?[\d.]+,\d{2}/.test(document.body.innerText || "") && /\b([01]?\d|2[0-3]):[0-5]\d\b/.test(document.body.innerText || "");
  const semPedidos = () => /nenhum pedido|não há pedidos|sem pedidos/i.test(document.body.innerText || "");
  const tiraAvisos = () => {
    for (const bt of document.querySelectorAll("button, a, [role=button]")) if (/^(Pular|Fechar|Agora não|Entendi)$/i.test((bt.innerText || "").trim())) bt.click();
  };
  const doMenu = (nome) => document.querySelector(`[data-testid^="sidebar-single-item-${nome}"]`);
  const buscarDeNovo = async () => {
    if (!doMenu("home") || !doMenu("orders")) return false;
    doMenu("home").click();
    if (!(await esperaAte(() => !location.pathname.startsWith("/orders") && !!doMenu("orders"), 5000))) return false;
    listas.clear(); // só vale o que chegar daqui para a frente
    doMenu("orders").click();
    return esperaLista(0, 12000);
  };
  (async () => {
    try {
      if (pronta && temLista()) {
        andamento("lendo os pedidos");
        const r = (await buscarDeNovo()) ? (chrome.runtime.sendMessage({ tipo: "pedidos-viva", execId }).catch(() => {}), await lerPelaLista(true).catch(() => null)) : null;
        return fim(r || { erro: "a página pronta não respondeu" }); // quem chamou abre a página do zero
      }
      andamento("abrindo a página Pedidos do iFood");
      const ok = await esperaAte(() => temLista() || semPedidos() || naLogin(), 60000);
      if (naLogin()) { window.__sbPedidos = false; chrome.runtime.sendMessage({ tipo: "pedidos-login", execId }).catch(() => {}); return; }
      if (!ok) return fim({ erro: "a página Pedidos do iFood não mostrou a lista em 60 s" });
      tiraAvisos();
      andamento("lendo os pedidos");
      const pelaLista = await lerPelaLista().catch(() => null);
      if (pelaLista) return fim(pelaLista);
      // espera a lista parar de mudar (o portal vai completando aos poucos)
      // v2.9: confere a cada 0,5 s (antes 1 s); continua exigindo 3 leituras iguais seguidas
      const inicioLeitura = Date.now();
      let antes = "", iguais = 0;
      for (let i = 0; i < 40 && iguais < 3; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const agora = document.body.innerText || "";
        iguais = agora === antes ? iguais + 1 : 0;
        antes = agora;
      }
      // "Carregar mais" / "Ver mais": aperta até acabar (no máximo 30 vezes)
      for (let i = 0; i < 30; i++) {
        const bt = [...document.querySelectorAll("button, a, [role=button]")].find((b) => /^(carregar mais|ver mais|mostrar mais)( pedidos)?$/i.test((b.innerText || "").trim()) && !b.disabled);
        if (!bt) break;
        andamento(`carregando mais pedidos (${i + 1})`);
        const tam = (document.body.innerText || "").length;
        bt.click();
        await esperaAte(() => (document.body.innerText || "").length !== tam, 15000);
        await new Promise((r) => setTimeout(r, 800));
      }
      // v2.9: tenta pôr o MAIOR número em "Itens por página" (menos páginas para passar). Se não achar, segue como antes.
      const itensAntes = document.body.innerText || "";
      const aumentou = await (async () => {
        const rot = [...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && /^itens por p[aá]gina$/i.test((e.textContent || "").trim()));
        if (!rot) return false;
        const caixa = rot.parentElement && rot.parentElement.parentElement;
        const sel = caixa && caixa.querySelector("select");
        if (sel) {
          const op = [...sel.options].filter((o) => /^\d+$/.test(o.value || o.text)).sort((a, b) => +(b.value || b.text) - +(a.value || a.text))[0];
          if (!op || sel.value === op.value) return false;
          sel.value = op.value;
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }
        const bt = caixa && [...caixa.querySelectorAll("button, [role=combobox], [role=button], div")].find((e) => /^\d{2,3}$/.test((e.innerText || "").trim()));
        if (!bt) return false;
        bt.click();
        await esperaAte(() => document.querySelector("[role=option], [role=listbox] li"), 3000);
        const ops = [...document.querySelectorAll("[role=option], [role=listbox] li")].filter((o) => /^\d{2,3}$/.test((o.innerText || "").trim()));
        const maior = ops.sort((a, b) => +b.innerText.trim() - +a.innerText.trim())[0];
        if (!maior || +maior.innerText.trim() <= +bt.innerText.trim()) { document.body.click(); return false; }
        maior.click();
        return true;
      })().catch(() => false);
      if (aumentou) {
        andamento("mostrando mais pedidos por página");
        await esperaAte(() => (document.body.innerText || "") !== itensAntes, 15000);
        let a1 = "", i1 = 0;
        for (let i = 0; i < 30 && i1 < 2; i++) { await new Promise((r) => setTimeout(r, 400)); const t = document.body.innerText || ""; i1 = t === a1 ? i1 + 1 : 0; a1 = t; }
      }
      window.scrollTo(0, document.body.scrollHeight);
      await new Promise((r) => setTimeout(r, 500));
      // v2.4: a lista vem em páginas (10 pedidos cada). Copia cada página e passa para a próxima até acabar.
      const paginas = [capturaTexto()];
      const visivel = (b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const desab = (b) => b.disabled || b.getAttribute("aria-disabled") === "true" || /disabled/i.test(b.className || "");
      const rotulo = (b) => [b.getAttribute("aria-label"), b.getAttribute("title"), b.getAttribute("data-testid"), (b.innerText || "").trim()].filter(Boolean).join(" ");
      const proxima = () => {
        const cands = [...document.querySelectorAll("button, a, [role=button], li[title]")].filter(visivel);
        return cands.find((b) => /pr[oó]xim|seguinte|next|avan[cç]ar/i.test(rotulo(b)) && !/anterior|previous|prev\b/i.test(rotulo(b)))
          || cands.find((b) => /^(›|»|>|→)$/.test((b.innerText || "").trim()));
      };
      const botoesPag = () => [...document.querySelectorAll("button, a, [role=button], li[title]")].filter(visivel).map(rotulo).filter((t) => t && t.length < 40).slice(-25);
      let diag = "";
      // datas que aparecem numa página (13/12, 13/12/2026, "13 de dezembro", Hoje, Ontem) → AAAA-MM-DD
      const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
      const iso = (d, m, y) => {
        const h = new Date();
        let a = y ? (String(y).length === 2 ? 2000 + +y : +y) : h.getFullYear();
        if (!y && +m > h.getMonth() + 1) a--;
        return `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      };
      const MES3 = MESES.map((m) => m.slice(0, 3));
      const SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
      const datas = (t) => {
        // devolve as datas na ORDEM em que aparecem no texto (a lista vem do dia mais novo para o mais velho)
        const achados = [];
        const h = new Date();
        const rel = (k) => { const o = new Date(h.getTime() - k * 864e5); return iso(o.getDate(), o.getMonth() + 1, o.getFullYear()); };
        for (const m of t.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d/])/g)) if (+m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) achados.push([m.index, iso(m[1], m[2], m[3])]);
        for (const m of t.matchAll(new RegExp("(\\d{1,2})\\s+(?:de\\s+)?(" + MES3.join("|") + ")[a-zç]*\\.?(?:\\s+(?:de\\s+)?(\\d{4}))?", "gi"))) achados.push([m.index, iso(m[1], MES3.indexOf(m[2].toLowerCase().slice(0, 3)) + 1, m[3])]);
        for (const m of t.matchAll(/(^|\n)\s*(hoje|ontem)\s*(?=\n|$)/gi)) achados.push([m.index, rel(/hoje/i.test(m[2]) ? 0 : 1)]);
        // dia da semana sozinho ("Sábado"): o mais recente, de 2 a 6 dias atrás
        for (const m of t.matchAll(/(^|\n)\s*(domingo|segunda|terça|quarta|quinta|sexta|sábado)(-feira)?\s*(?=\n|$)/gi)) {
          const alvo = SEMANA.indexOf(m[2].toLowerCase());
          for (let k = 2; k <= 6; k++) if (new Date(h.getTime() - k * 864e5).getDay() === alvo) { achados.push([m.index, rel(k)]); break; }
        }
        return achados.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      };
      // a lista vem do mais novo para o mais velho: quando o último dia que apareceu já é ANTES do turno, não precisa passar mais
      // (a página nova pode não ter cabeçalho de dia: vale o último dia visto até agora)
      // v2.7: só para quando a ÚLTIMA página lida inteira é de antes do turno (a maior data dela já é anterior).
      // Antes bastava UMA data antiga em qualquer lugar do texto (ex.: "13/12" num filtro ou rodapé) para parar na 1ª página.
      const passouDoDia = () => { if (!diaAlvo) return false; const d = datas(paginas[paginas.length - 1]); return d.length > 0 && d.every((x) => x < diaAlvo); };
      for (let pag = 2; pag <= 60; pag++) {
        if (passouDoDia()) break;
        if (pag > 15 && !paginas.some((t) => datas(t).length)) { diag = "a lista não mostra datas; parei na página 15"; break; }
        const bt = proxima();
        if (!bt || desab(bt) || (bt.closest("li") && desab(bt.closest("li")))) { if (pag === 2) diag = "sem botão de próxima página. Botões vistos: " + botoesPag().join(" | "); break; }
        andamento(`lendo a página ${pag} dos pedidos`);
        const antes = document.body.innerText || "";
        bt.click();
        const mudou = await esperaAte(() => (document.body.innerText || "") !== antes, 15000);
        if (!mudou) break;
        // espera a página nova terminar de carregar
        let a2 = "", ig = 0;
        for (let i = 0; i < 20 && ig < 2; i++) { await new Promise((r) => setTimeout(r, 350)); const t = document.body.innerText || ""; ig = t === a2 ? ig + 1 : 0; a2 = t; }
        const t = capturaTexto();
        if (paginas.includes(t)) break;
        paginas.push(t);
      }
      // troca os cabeçalhos de dia ("Hoje", "Ontem", "Sábado", "12 de dez.") por dd/mm/aaaa, que o site entende sempre
      const normaliza = (t) => t.split("\n").map((l) => {
        const x = l.trim();
        if (x.length > 40 || !/^(hoje|ontem|domingo|segunda|terça|quarta|quinta|sexta|sábado)(-feira)?$|^\d{1,2}\s+(de\s+)?[a-zç]{3}/i.test(x)) return l;
        const d = datas(x);
        return d.length === 1 ? `${d[0].slice(8, 10)}/${d[0].slice(5, 7)}/${d[0].slice(0, 4)}` : l;
      }).join("\n");
      const texto = normaliza(paginas.join("\n"));
      if (!texto || texto.length < 20) return fim({ erro: "a página Pedidos do iFood veio vazia" });
      const seg = Math.round((Date.now() - inicioLeitura) / 1000);
      fim({ texto, paginas: paginas.length, diag: (aumentou ? "mais itens por página · " : "") + `${seg} s · ` + (diag || ("datas por página: " + paginas.map((t) => { const d = datas(t); return d.length ? d[0].slice(5) + ".." + d[d.length - 1].slice(5) : "sem data"; }).join(" | ") + (diaAlvo ? " · alvo " + diaAlvo.slice(5) : ""))) });
    } catch (e) { fim({ erro: "erro na leitura dos pedidos: " + (e && e.message ? e.message : e) }); }
  })();
  return "iniciado";
}

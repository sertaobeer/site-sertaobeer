// v3.0: roda dentro da página do iFood e só ESCUTA: quando a própria página pede a lista de pedidos, guarda uma cópia da
// resposta que ela recebeu. Não faz nenhum pedido ao iFood, não muda nada e não guarda dado de cliente.
(() => {
  if (window.__sbGancho) return;
  window.__sbGancho = true;
  const guardadas = [];
  const ehLista = (corpo) => typeof corpo === "string" && /query\s+Orders\b/.test(corpo);
  const guardar = (corpo, texto) => {
    try {
      const o = JSON.parse(texto).data.orders;
      if (!o || !Array.isArray(o.groups)) return;
      const variaveis = (JSON.parse(corpo) || {}).variables || {};
      if (variaveis.orderId) return; // busca de um pedido só
      const val = (x) => (x && x.value != null ? Number(x.value) : null);
      const p = {
        pagina: o.page, mais: !!o.hasNext, total: o.results,
        dias: o.groups.map((g) => ({
          d: g.date, n: g.results, tot: val(g.totalDayValue),
          pedidos: (g.orders || []).map((x) => ({
            id: x.id, n: x.shortId, dt: x.createdAt, st: x.lastStatus, it: x.bag ? val(x.bag.total) : null,
            pg: x.payments ? val(x.payments.total) : null, liq: val(x.financialLiquidValue),
            m: ((x.payments && x.payments.methods) || []).map((k) => [k.method, k.liabilityDescription]),
          })),
        })),
      };
      guardadas.push(p);
      if (guardadas.length > 80) guardadas.shift();
      document.dispatchEvent(new CustomEvent("sb-ifood-lista", { detail: JSON.stringify(p) }));
    } catch (_) {}
  };
  // quem lê (pedidos.js) chega depois da 1ª resposta: pede as que já passaram
  document.addEventListener("sb-ifood-pede", () => document.dispatchEvent(new CustomEvent("sb-ifood-listas", { detail: JSON.stringify(guardadas) })));
  const envia = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (corpo) {
    if (ehLista(corpo)) this.addEventListener("load", () => { try { guardar(corpo, this.responseType === "json" ? JSON.stringify(this.response) : this.responseText); } catch (_) {} });
    return envia.apply(this, arguments);
  };
  const busca = window.fetch;
  window.fetch = function (alvo, op) {
    const r = busca.apply(this, arguments);
    if (op && ehLista(op.body)) r.then((x) => x.clone().text()).then((t) => guardar(op.body, t)).catch(() => {});
    return r;
  };
})();

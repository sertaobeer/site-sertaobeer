chrome.runtime.sendMessage({ tipo: "estado" }, (g) => {
  g = g || {};
  const e = g.estado || {};
  document.getElementById("lig").innerHTML = g.token && !g.codigoRuim ? '<span class="ok">Ligada ao site ✓</span>' : '<b>Falta ligar ao site</b>';
  const q = (id, t) => (document.getElementById(id).textContent = t || "");
  q("msg", e.msg ? e.msg + (e.em ? " · " + new Date(e.em).toLocaleTimeString("pt-BR") : "") : "");
  q("err", e.erro || "");
});

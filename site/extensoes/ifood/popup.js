const st = document.getElementById("st");
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "nunca");
async function mostrar() {
  const { estado: e = {}, token, codigoRuim } = await chrome.storage.local.get(["estado", "token", "codigoRuim"]);
  const l = [];
  const falta = !token || codigoRuim;
  document.getElementById("cfg").hidden = !falta;
  if (falta) l.push("⚠️ Falta ligar ao site: abra o site neste Chrome com a conta de administrador. Não precisa digitar código.");
  for (const r of Object.values(e.rodando || {})) if (r && r.modo) l.push(`⏳ Lendo agora (${r.modo === "todos" ? "catálogo inteiro" : r.modo === "ideal" ? "portfólio ideal" : "Em venda"}), desde ${fmt(new Date(r.inicio).toISOString())}: ${r.texto || ""}`);
  l.push(`Em venda: ${fmt(e.ativos?.quando)}${e.ativos ? ` · ${e.ativos.ativos} produtos` : ""}`);
  l.push(`Catálogo inteiro: ${fmt(e.todos?.quando)}${e.todos ? ` · ${e.todos.total} produtos${e.todos.completo === false ? " (parou no meio)" : ""}` : ""}`);
  l.push(`Portfólio ideal: ${fmt(e.ideal?.quando)}${e.ideal ? ` · ${e.ideal.total} produtos` : ""}`);
  if (e.pedidos) l.push(`Pedidos p/ o caixa: ${fmt(e.pedidos.quando)}${e.pedidos.erro ? " · ERRO: " + e.pedidos.erro : ` · ok (${e.pedidos.paginas || 1} pág.)` + (e.pedidos.diag ? " · " + e.pedidos.diag : "")}`);
  st.textContent = l.join("\n");
  if (e.ultimoErro) { const d = document.createElement("div"); d.className = "erro"; d.textContent = `Último erro (${fmt(e.ultimoErro.quando)}): ${e.ultimoErro.texto}`; st.appendChild(d); }
}
async function ler(modo) {
  const r = await chrome.runtime.sendMessage({ tipo: "ler-agora", modo });
  st.textContent = (r && r.msg) || "pedido enviado";
  setTimeout(mostrar, 2500);
}
document.getElementById("ativos").onclick = () => ler("ativos");
document.getElementById("todos").onclick = () => ler("todos");
document.getElementById("cfg").onclick = () => chrome.tabs.create({ url: "https://sertaobeer.pages.dev" });
mostrar();
setInterval(mostrar, 3000);

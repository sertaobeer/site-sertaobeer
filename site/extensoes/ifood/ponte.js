// v3.0: no site da conferência, avisa que a extensão está neste computador e repassa o "ler o iFood agora" na mesma hora.
const versao = chrome.runtime.getManifest().version;
// v3.7: sem código guardado (ou recusado), avisa o site; com um administrador logado, o site manda o código sozinho e ninguém digita nada.
const presente = async () => {
  const r = await chrome.runtime.sendMessage({ tipo: "tem-codigo" }).catch(() => null);
  window.postMessage({ sbIfoodAqui: versao, semCodigo: !!r && r.tem === false }, location.origin);
};
window.addEventListener("message", (ev) => {
  if (ev.source !== window || ev.origin !== location.origin || !ev.data || typeof ev.data.sbIfoodCodigo !== "string") return;
  chrome.runtime.sendMessage({ tipo: "codigo-do-site", codigo: ev.data.sbIfoodCodigo }).then(() => presente(), () => {});
});
window.addEventListener("message", (ev) => {
  if (ev.source !== window || !ev.data || !ev.data.sbIfoodAgora) return;
  presente();
  try { chrome.runtime.sendMessage({ tipo: "pedidos-agora" }).catch(() => {}); } catch (_) {}
});
if (document.readyState === "complete") presente();
else window.addEventListener("load", presente);
// o site trocou os arquivos desta extensão: recarrega sozinha
window.addEventListener("message", (ev) => {
  if (ev.source !== window || ev.origin !== location.origin || !ev.data || ev.data.sbExtRecarregar !== "ifood") return;
  try { chrome.runtime.sendMessage({ tipo: "recarregar" }).catch(() => {}); } catch (_) {}
});

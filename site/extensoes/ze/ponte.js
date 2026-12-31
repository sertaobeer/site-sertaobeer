// No site da conferência, avisa que a extensão do Zé está neste computador e recebe o código (igual à do iFood).
// Reaproveita o mesmo aperto de mão do site: sbIfoodAqui / sbIfoodCodigo. Assim o site liga sozinho, sem ninguém digitar.
const versao = chrome.runtime.getManifest().version;
const presente = async () => {
  const r = await chrome.runtime.sendMessage({ tipo: "tem-codigo" }).catch(() => null);
  window.postMessage({ sbIfoodAqui: "ze-" + versao, semCodigo: !!r && r.tem === false }, location.origin);
};
window.addEventListener("message", (ev) => {
  if (ev.source !== window || ev.origin !== location.origin || !ev.data || typeof ev.data.sbIfoodCodigo !== "string") return;
  chrome.runtime.sendMessage({ tipo: "codigo-do-site", codigo: ev.data.sbIfoodCodigo }).then(() => presente(), () => {});
});
if (document.readyState === "complete") presente();
else window.addEventListener("load", presente);
// v1.1: alguém tocou em ativar/desativar neste computador: começa na mesma hora
window.addEventListener("message", (ev) => {
  if (ev.source !== window || ev.origin !== location.origin || !ev.data || !ev.data.sbIfoodAgora) return;
  try { chrome.runtime.sendMessage({ tipo: "agora" }).catch(() => {}); } catch (_) {}
});
// o site trocou os arquivos desta extensão: recarrega sozinha
window.addEventListener("message", (ev) => {
  if (ev.source !== window || ev.origin !== location.origin || !ev.data || ev.data.sbExtRecarregar !== "ze") return;
  try { chrome.runtime.sendMessage({ tipo: "recarregar" }).catch(() => {}); } catch (_) {}
});

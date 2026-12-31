const campos = ["site", "token", "intervalo", "horaIni", "horaFim", "completoHora"];
const msg = document.getElementById("msg");
chrome.storage.local.get(campos).then((v) => campos.forEach((c) => { if (v[c] !== undefined) document.getElementById(c).value = v[c]; }));
document.getElementById("salvar").onclick = async () => {
  const v = Object.fromEntries(campos.map((c) => [c, document.getElementById(c).value.trim()]));
  for (const n of ["intervalo", "horaIni", "horaFim", "completoHora"]) v[n] = Number(v[n]);
  v.intervalo = Math.max(10, v.intervalo || 60);
  let origem;
  try { const u = new URL(v.site); origem = u.origin; v.site = u.origin; } catch { msg.textContent = "Endereço do site inválido (comece com https://)."; return; }
  // endereço próprio (fora do .pages.dev): o Chrome pede licença para a extensão falar com ele
  if (!/\.pages\.dev$/.test(new URL(origem).hostname)) {
    const ok = await chrome.permissions.request({ origins: [origem + "/*"] }).catch(() => false);
    if (!ok) { msg.textContent = "Sem a licença do Chrome a extensão não consegue mandar a lista para o site."; return; }
  }
  await chrome.storage.local.set(v);
  await chrome.runtime.sendMessage({ tipo: "reagendar" });
  // teste: o site responde ao código?
  try {
    const r = await fetch(v.site + "/api/robo/ifood", { headers: { "x-robo-token": v.token } });
    const j = await r.json().catch(() => ({}));
    msg.textContent = r.ok ? "✅ Salvo. O site aceitou o código. A primeira leitura começa em 1 minuto."
      : /token/i.test(j.erro || "") ? "⚠️ Salvo, mas o site recusou o código do robô (confira o ROBO_TOKEN)."
      : /login|sess/i.test(j.erro || "") ? "⚠️ Salvo, mas o site ainda não tem a parte nova: envie o _worker.js novo ao Cloudflare."
      : `⚠️ Salvo, mas o site respondeu ${r.status}: ${j.erro || ""}`;
  } catch (e) { msg.textContent = "⚠️ Salvo, mas não consegui falar com o site: " + e.message; }
};

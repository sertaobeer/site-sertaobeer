// v2027.01.01z: "Escala de hoje" na tela inicial, para todos (pedido do Tálisson).
// Copiada da página "Escala da equipe". Rodízio de 4 semanas a partir de segunda 14/12/2026; mudou a escala lá, mude aqui.
// Cada linha vai de segunda a domingo; "" = folga. O 2º horário de quem está em FIXO é a volta do intervalo.
(() => {
  const INICIO = Date.UTC(2026, 11, 14);
  const NOME = { talyson: "Talyson", juliana: "Juliana", henrique: "Carlos Henrique", moacir: "Moacir", ze: "Zé", ajudante: "Ajudante" };
  const FIXO = ["talyson", "juliana", "henrique"];
  const EQUIPE = ["talyson", "juliana", "henrique", "moacir"]; // só destes se diz "folga": Zé e Ajudante vêm em dias certos
  const NOITE = 15; // quem começa a partir das 15h é da noite
  const SEMANAS = [
    { nome: "Talyson", d: {
      talyson: ["", "10h–13h / 14h–19h", "10h–13h / 14h–19h", "15h–18h / 19h–00h", "10h–13h / 14h–19h", "09h–13h / 14h–18h", ""],
      juliana: ["", "15h–18h / 19h–00h", "15h–18h / 19h–00h", "", "16h–18h / 19h–01h", "16h30–21h / 22h–01h30", "15h–17h / 18h–00h"],
      henrique: ["", "15h–22h / 23h–00h", "", "15h–22h / 23h–00h", "16h–22h / 23h–01h", "16h30–22h / 23h–01h30", "15h–22h / 23h–00h"],
      moacir: ["18h–00h", "13h–14h", "13h–14h", "10h–15h / 18h–19h", "13h–14h / 20h–22h", "13h–16h / 18h–22h", "09h–15h / 16h–18h"],
      ze: ["18h–00h", "", "18h–00h", "", "18h–00h", "17h–01h30", "10h–18h"],
      ajudante: ["", "", "", "", "", "18h–01h30", "19h–01h"] } },
    { nome: "Carlos Henrique", d: {
      talyson: ["", "15h–18h / 19h–00h", "15h–18h / 19h–00h", "", "16h–18h / 19h–01h", "16h30–21h / 22h–01h30", "15h–17h / 18h–00h"],
      juliana: ["", "", "10h–13h / 14h–19h", "15h–18h / 19h–00h", "10h–13h / 14h–19h", "09h–13h / 14h–18h", "09h–12h / 13h–18h"],
      henrique: ["", "15h–22h / 23h–00h", "15h–22h / 23h–00h", "15h–22h / 23h–00h", "16h–22h / 23h–01h", "16h30–22h / 23h–01h30", ""],
      moacir: ["18h–00h", "10h–15h / 18h–19h", "13h–14h", "10h–15h / 18h–19h", "13h–14h / 20h–21h", "13h–16h / 18h–22h", "09h–13h / 16h–19h"],
      ze: ["18h–00h", "", "", "", "18h–01h", "10h–17h", "10h–18h"],
      ajudante: ["", "", "", "", "", "18h–01h30", "18h–00h"] } },
    { nome: "Juliana", d: {
      talyson: ["", "15h–18h / 19h–00h", "15h–18h / 19h–00h", "", "16h–18h / 19h–01h", "16h30–21h / 22h–01h30", "15h–17h / 18h–00h"],
      juliana: ["", "10h–13h / 14h–19h", "10h–13h / 14h–19h", "15h–18h / 19h–00h", "10h–13h / 14h–19h", "09h–13h / 14h–18h", ""],
      henrique: ["", "15h–22h / 23h–00h", "", "15h–22h / 23h–00h", "16h–22h / 23h–01h", "16h30–22h / 23h–01h30", "15h–22h / 23h–00h"],
      moacir: ["18h–00h", "13h–14h", "13h–14h", "10h–15h / 18h–19h", "13h–14h / 20h–21h", "13h–16h / 18h–22h", "09h–15h / 16h–18h"],
      ze: ["18h–00h", "", "", "", "18h–01h", "10h–17h", "10h–18h"],
      ajudante: ["", "", "", "", "", "18h–01h30", "18h–00h"] } },
    { nome: "Moacir", d: {
      talyson: ["", "", "10h–13h / 14h–19h", "15h–18h / 19h–00h", "10h–13h / 14h–19h", "09h–13h / 14h–18h", "09h–15h / 16h–18h"],
      juliana: ["", "15h–18h / 19h–00h", "15h–18h / 19h–00h", "", "16h–18h / 19h–01h", "16h30–21h / 22h–01h30", "15h–17h / 18h–00h"],
      henrique: ["", "15h–22h / 23h–00h", "", "15h–22h / 23h–00h", "16h–22h / 23h–01h", "16h30–22h / 23h–01h30", "15h–22h / 23h–00h"],
      moacir: ["18h–00h", "10h–15h / 18h–19h", "13h–14h", "10h–15h / 18h–19h", "13h–14h / 20h–21h", "13h–16h / 18h–22h", ""],
      ze: ["18h–00h", "", "", "", "18h–01h", "10h–17h", "10h–18h"],
      ajudante: ["", "", "", "", "", "18h–01h30", "18h–00h"] } },
  ];
  const num = (s) => { const m = /(\d+)h(\d+)?/.exec(s); return +m[1] + (m[2] ? m[2] / 60 : 0); };
  const faixas = (s) => s.split(" / ").map((p) => { const [a, b] = p.split("–").map(num); return [a, b <= a ? b + 24 : b]; });
  const hora = (v) => `${String(Math.floor(v) % 24).padStart(2, "0")}h${v % 1 ? "30" : ""}`;
  const fx = ([a, b]) => `${hora(a)} às ${hora(b)}`;

  // quem trabalha no dia. Fortaleza é sempre UTC-3; de madrugada, até 2h, ainda vale a noite anterior
  function dia(ms) {
    const f = new Date(ms - 3 * 3600000);
    let h = f.getUTCHours() + f.getUTCMinutes() / 60, n = Math.floor((Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()) - INICIO) / 86400000);
    if (h < 2) { h += 24; n--; }
    const s = SEMANAS[((Math.floor(n / 7) % 4) + 4) % 4], i = ((n % 7) + 7) % 7;
    const l = Object.keys(NOME).filter((k) => s.d[k][i]).map((k) => {
      const g = faixas(s.d[k][i]), fixo = FIXO.includes(k) && g.length === 2, fim = g[g.length - 1][1];
      const estado = g.some(([a, b]) => a <= h && h < b) ? "agora" : fixo && g[0][1] <= h && h < g[1][0] ? "intervalo" : h >= fim ? "saiu" : "";
      return { nome: NOME[k], ini: g[0][0], estado, curta: (fixo ? [[g[0][0], fim]] : g).map((v) => v.map(hora).join("–")).join(" e "), hora: fixo ? fx([g[0][0], fim]) : g.map(fx).join(" e "), pausa: fixo ? fx([g[0][1], g[1][0]]) : "" };
    }).sort((a, b) => a.ini - b.ini);
    return { data: new Date(INICIO + n * 86400000).toISOString().slice(0, 10), semana: s.nome, manha: l.filter((x) => x.ini < NOITE), noite: l.filter((x) => x.ini >= NOITE), folga: EQUIPE.filter((k) => !s.d[k][i]).map((k) => NOME[k]) };
  }
  const TX = { agora: "agora", intervalo: "no intervalo", saiu: "terminou" };
  // na tela inicial: uma linha para a manhã e uma para a noite (o Tálisson pediu para ocupar pouco espaço); tocar abre o resto.
  // semAgora: na tela de abertura, que pode ser mostrada de novo mais tarde
  function html(attr, semAgora) {
    const D = dia(Date.now());
    const p = (x) => `<span${!semAgora && x.estado ? ` class="${x.estado}"` : ""}><b>${x.nome.replace("Carlos ", "")}</b> ${x.curta}</span>`;
    const lin = (t, l) => `<span class="esc-l"><i>${t}</i><span>${l.map(p).join(" ") || "ninguém"}</span></span>`;
    return `<button class="pn-k pn-esc" type="button" ${attr} aria-label="Escala de hoje, ver intervalos e folgas"><b class="esc-t">Escala de hoje</b>${lin("Manhã", D.manha)}${lin("Noite", D.noite)}</button>`;
  }
  // aberto: intervalos, quem está de folga e de quem é a semana
  function detalhe() {
    const D = dia(Date.now());
    const p = (x) => `<li${x.estado ? ` class="${x.estado}"` : ""}><b>${x.nome}</b>${x.estado ? `<em>${TX[x.estado]}</em>` : ""}<span>${x.hora}${x.pausa ? `<small>intervalo ${x.pausa}</small>` : ""}</span></li>`;
    return `<section class="pg-card esc-d"><h3>Escala de hoje<small>semana: ${D.semana}</small></h3><ul>${[...D.manha, ...D.noite].map(p).join("")}</ul>${D.folga.length ? `<p>Folga: <b>${D.folga.join(", ")}</b></p>` : ""}</section>`;
  }
  window.escalaHoje = html;
  window.escalaDetalhe = detalhe;
  window.escalaDia = dia;
})();

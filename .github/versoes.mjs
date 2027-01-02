// Na publicação, põe no ?v= das páginas o código de cada arquivo (feito do conteúdo) e conta ao _worker.js quais são.
// Assim o navegador guarda cada arquivo até ELE mudar, e publicar uma tela não faz baixar o site inteiro de novo.
import fs from "node:fs";
import { createHash } from "node:crypto";
const site = process.argv[2] || "site", arquivos = {};
for (const pagina of ["index.html", "pedido.html"]) {
  const t = fs.readFileSync(`${site}/${pagina}`, "utf8").replace(/(src|href)="\/?([\w./-]+)\?v=2026[0-9a-z.]*"/g, (_, attr, nome) => {
    const v = createHash("sha256").update(fs.readFileSync(`${site}/${nome}`)).digest("hex").slice(0, 10);
    arquivos["/" + nome] = v;
    return `${attr}="/${nome}?v=${v}"`;
  });
  fs.writeFileSync(`${site}/${pagina}`, t);
  if (t.includes("?v=2026")) throw new Error(`${pagina}: sobrou ?v= sem código`);
}
const w = fs.readFileSync(`${site}/_worker.js`, "utf8"), vazio = "const SITE_ARQUIVOS = {};";
if (!arquivos["/app.js"] || !arquivos["/pedido.js"] || w.split(vazio).length !== 2) throw new Error("não consegui marcar os arquivos");
fs.writeFileSync(`${site}/_worker.js`, w.replace(vazio, `const SITE_ARQUIVOS = ${JSON.stringify(arquivos)};`));
console.log(arquivos);

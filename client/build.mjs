// Build do cliente sem o SDK: Bun.build direto + plugin do Tailwind.
//
// Empacota `client/index.html` em `client/dist/`, em modo de produção
// (React sem os caminhos de dev). A nomeação de assets e o remendo de URLs
// abaixo são os mesmos do pipeline do Coruja Nerd (`buildClient` do SDK):
// o Bun escreve os assets importados em `assets/<nome>-<hash>.<ext>`, mas
// emite a URL de importação como `./<nome>-<hash>.<ext>` — sem o prefixo
// `assets/`. O navegador resolveria contra a base do documento e daria 404;
// o laço abaixo re-prefixa só as URLs de assets importados para
// `./assets/...`. É idempotente (`./assets/<f>` não contém `./<f>`) e nunca
// reescreve referências de chunks.

import { basename, join } from "node:path";
import { rm } from "node:fs/promises";
import tailwindPlugin from "bun-plugin-tailwind";

const ENTRY = "./client/index.html";
const OUTDIR = "./client/dist";

if (typeof Bun === "undefined" || typeof Bun.build !== "function") {
  throw new Error("client build must run under Bun");
}

await rm(OUTDIR, { force: true, recursive: true });

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    // Base da API embutida no bundle (ver `client/src/api.ts`): sem a
    // variável, "" e as chamadas são relativas (mesma origem). No deploy
    // do Pages, definir VITE_API_URL com a URL do Worker da API.
    "import.meta.env.VITE_API_URL": JSON.stringify(
      process.env.VITE_API_URL ?? "",
    ),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  throw new Error("client build failed; see logged diagnostics");
}

const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));

for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) {
    continue;
  }
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) {
    await Bun.write(output.path, text);
  }
}

// Fallback SPA do Cloudflare Pages: qualquer rota desconhecida serve o
// index (o app é de 1 página com roteamento no cliente). O arquivo vive no
// diretório de saída, então o Pages o lê no deploy — e o `wrangler pages
// dev` local também o respeita.
await Bun.write(join(OUTDIR, "_redirects"), "/* /index.html 200\n");

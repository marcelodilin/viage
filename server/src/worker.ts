// Entrypoint do Worker Cloudflare — SÓ a API. O front (Cloudflare Pages,
// `viage.pages.dev`) vive noutra origem e chama este Worker pela URL base
// configurada no build do cliente (`VITE_API_URL`, ver `client/src/api.ts`).
//
// Rotas (via o roteador compartilhado `server/src/http.ts`):
// `GET /health`, `POST /actions`, `GET /sync/export`, `POST /sync/import`.
// Nada aqui reimplementa ação ou regra de sync, e NENHUM arquivo estático
// é servido daqui — GET desconhecido é 404.
//
// CORS: o roteador só responde `Access-Control-Allow-Origin` para as
// origens da lista abaixo (Pages + domínio próprio) e localhost (dev).
// Origem fora da lista não recebe o cabeçalho e o preflight é 403.
//
// - Banco: Drizzle sobre o binding D1 (`DB`), criado a cada requisição (o
//   wrapper D1 não guarda estado de conexão).
// - `EDIT_PASSWORD` e `SYNC_SECRET` chegam como segredos do Worker (nunca
//   em arquivo nem em código): a senha é entregue às ações por
//   `setEditPassword`; o segredo de sync vai para o roteador.
// - As migrações NÃO rodam aqui: são aplicadas no D1 pelo CLI do Wrangler
//   (`wrangler d1 migrations apply viage`) antes do deploy — um banco
//   D1 vazio não tem as tabelas `viag_*` e todas as ações falham.
// - Endereço do Worker: https://viage-api.<seu-subdominio>.workers.dev
//   (nome `viage-api` no `wrangler.toml`).

import type { D1Database } from "@cloudflare/workers-types";
import { setEditPassword } from "./actions";
import { createDbD1 } from "./db";
import { createFetchHandler } from "./http";

/** Origens autorizadas a chamar a API (CORS). */
const CORS_ORIGINS = [
  "https://viage.pages.dev",
  "https://viage.marcelodilin.com.br",
];

interface Env {
  /** Binding D1 `viage` (ver `wrangler.toml`). */
  DB: D1Database;
  /** Segredo do Worker — senha do modo de edição. */
  EDIT_PASSWORD?: string;
  /** Segredo do Worker — sincronização bidirecional. */
  SYNC_SECRET?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    setEditPassword(env.EDIT_PASSWORD ?? "");
    const handler = createFetchHandler({
      db: createDbD1(env.DB),
      syncSecret: env.SYNC_SECRET ?? null,
      corsOrigins: CORS_ORIGINS,
      serveStaticEnabled: false,
      serveStatic: () => null,
    });
    return handler(request);
  },
};

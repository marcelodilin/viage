// Roteador HTTP do Worker Cloudflare (`server/src/worker.ts`): as MESMAS
// rotas do servidor de ações — só muda como o `db` é criado e se há CORS.
//
// Rotas:
// - `GET /health` — saúde.
// - `POST /actions` — `{ action, args }`, validado pelos esquemas Zod de
//   cada ação (os mesmos nomes, argumentos e respostas do artefato).
// - `GET /sync/export` e `POST /sync/import` — sincronização bidirecional
//   (ver `server/src/sync.ts`); autenticadas por
//   `Authorization: Bearer <SYNC_SECRET>`. Sem segredo configurado, 503
//   (falha fechada); segredo errado, 401. O segredo nunca é registrado em log.
// - GET desconhecido é 404 (este Worker é só-API: nenhum arquivo estático
//   é servido daqui; o front vive no Cloudflare Pages).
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
//   (`wrangler d1 migrations apply viage`) antes do deploy — um banco D1
//   vazio não tem as tabelas `viag_*` e todas as ações falham.

import { z } from "zod";
import { Actions } from "./actions";
import type { ActionDefinition, Ctx } from "./contract";
import type { Db } from "./db";
import { applySnapshot, buildSnapshot, syncSnapshotSchema } from "./sync";

export interface HttpHandlerOptions {
  /** Banco Drizzle já criado (binding D1). */
  db: Db;
  /** Segredo da sincronização (`SYNC_SECRET`); null ou "" = endpoints 503. */
  syncSecret: string | null;
  /**
   * Origens autorizadas a chamar a API de outro domínio (CORS). O Worker
   * da API passa as origens do Pages + domínio próprio; `localhost`
   * (qualquer porta) é sempre aceito quando a lista não está vazia — é o
   * `wrangler pages dev` / `wrangler dev` local.
   */
  corsOrigins?: string[];
  /**
   * `false` = sem arquivo estático (Worker da API): GET desconhecido vira
   * 404 em vez de tentar o index. Padrão `true`.
   */
  serveStaticEnabled?: boolean;
  /**
   * Resolve um arquivo estático: devolve a Response do arquivo ou null
   * quando não existe. No Worker da API não é usado
   * (`serveStaticEnabled: false`).
   */
  serveStatic: (
    pathname: string,
  ) => Response | Promise<Response | null> | null;
}

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

function zodIssuesText(error: z.ZodError): string {
  return error.issues
    .map((i) =>
      i.path.length > 0 ? `${i.path.join(".")}: ${i.message}` : i.message,
    )
    .join("; ");
}

// Comparação em tempo constante sem `node:crypto` — funciona no Bun e no
// Worker (onde `node:crypto` não existe).
function timingSafeEqualText(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i]! ^ bb[i]!;
  }
  return diff === 0;
}

function syncAuthorized(req: Request, expected: string | null): boolean {
  if (!expected) return false;
  const header = req.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  return timingSafeEqualText(presented, expected);
}

// --- CORS -----------------------------------------------------------------
// Origem permitida: igualdade exata com a lista OU localhost/127.0.0.1 em
// qualquer porta (dev local). Nada de curinga nem reflexo de origem
// arbitrária: uma origem fora da lista não recebe nenhum cabeçalho CORS.

const LOCALHOST_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function isAllowedOrigin(
  origin: string | null,
  allowed: string[],
): origin is string {
  if (!origin) return false;
  if (allowed.includes(origin)) return true;
  return LOCALHOST_ORIGIN.test(origin);
}

function withCors(
  req: Request,
  res: Response,
  allowed: string[],
): Response {
  if (allowed.length === 0) return res;
  const origin = req.headers.get("origin");
  if (!isAllowedOrigin(origin, allowed)) return res;
  res.headers.set("Access-Control-Allow-Origin", origin);
  res.headers.set("Vary", "Origin");
  return res;
}

function handlePreflight(req: Request, allowed: string[]): Response {
  const origin = req.headers.get("origin");
  if (allowed.length === 0 || !isAllowedOrigin(origin, allowed)) {
    return Response.json(
      { error: "Origem não autorizada." },
      { status: 403 },
    );
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, authorization",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    },
  });
}

async function handleSyncExport(db: Db): Promise<Response> {
  return Response.json(await buildSnapshot(db));
}

async function handleSyncImport(
  req: Request,
  db: Db,
  syncSecret: string | null,
): Promise<Response> {
  if (!syncSecret) {
    return jsonError("Sincronização não configurada neste servidor.", 503);
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Corpo JSON inválido.", 400);
  }
  const parsed = syncSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(zodIssuesText(parsed.error), 400);
  }
  try {
    const { report } = await applySnapshot(db, parsed.data);
    return Response.json({ ok: true, report });
  } catch (err) {
    return jsonError(
      err instanceof Error ? err.message : "Erro interno do servidor.",
      400,
    );
  }
}

async function handleAction(req: Request, ctx: Ctx): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError("Corpo JSON inválido.", 400);
  }
  if (!body || typeof body !== "object") {
    return jsonError("Corpo JSON inválido.", 400);
  }
  const { action, args } = body as { action?: unknown; args?: unknown };
  if (typeof action !== "string") {
    return jsonError("Informe a ação.", 400);
  }
  const def = (Actions as Record<string, ActionDefinition | undefined>)[
    action
  ];
  if (!def) {
    return jsonError(`Ação desconhecida: ${action}`, 404);
  }
  const parsedArgs = def.request.safeParse(args ?? {});
  if (!parsedArgs.success) {
    return jsonError(zodIssuesText(parsedArgs.error), 400);
  }
  try {
    const result = await def.handler(ctx, parsedArgs.data);
    const parsedRes = def.response.safeParse(result);
    if (!parsedRes.success) {
      console.error(
        `Ação ${action}: resposta fora do contrato.`,
        parsedRes.error,
      );
      return jsonError("Resposta inválida do servidor.", 500);
    }
    return Response.json(parsedRes.data);
  } catch (err) {
    // Erros de domínio (ex.: "Sessão de edição inválida...") chegam ao
    // cliente com a mensagem original — o cliente depende do texto dela.
    return jsonError(
      err instanceof Error ? err.message : "Erro interno do servidor.",
      400,
    );
  }
}

/**
 * Cria o handler `fetch` do servidor. O `ctx` das ações aponta para o `db`
 * recebido aqui; `invalidateQueries` é no-op (fora da plataforma não há
 * invalidação cruzada entre clientes — o cliente invalida as suas próprias
 * queries do React Query após cada mutação).
 */
export function createFetchHandler(
  opts: HttpHandlerOptions,
): (req: Request) => Promise<Response> {
  const ctx: Ctx = {
    db: () => opts.db,
    invalidateQueries: () => {},
  };
  const allowed = opts.corsOrigins ?? [];
  const staticEnabled = opts.serveStaticEnabled !== false;
  const cors = (req: Request, res: Response) => withCors(req, res, allowed);

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    // Preflight do navegador (só nas rotas da API).
    if (req.method === "OPTIONS") {
      if (
        url.pathname === "/actions" ||
        url.pathname === "/sync/export" ||
        url.pathname === "/sync/import"
      ) {
        return handlePreflight(req, allowed);
      }
      return new Response("Não encontrado.", { status: 404 });
    }
    if (url.pathname === "/health" && req.method === "GET") {
      return cors(req, Response.json({ ok: true }));
    }
    if (url.pathname === "/actions" && req.method === "POST") {
      return cors(req, await handleAction(req, ctx));
    }
    if (url.pathname === "/sync/export" && req.method === "GET") {
      if (!opts.syncSecret) {
        return cors(
          req,
          jsonError("Sincronização não configurada neste servidor.", 503),
        );
      }
      if (!syncAuthorized(req, opts.syncSecret)) {
        return cors(req, jsonError("Segredo de sincronização inválido.", 401));
      }
      return cors(req, await handleSyncExport(opts.db));
    }
    if (url.pathname === "/sync/import" && req.method === "POST") {
      if (!opts.syncSecret) {
        return cors(
          req,
          jsonError("Sincronização não configurada neste servidor.", 503),
        );
      }
      if (!syncAuthorized(req, opts.syncSecret)) {
        return cors(req, jsonError("Segredo de sincronização inválido.", 401));
      }
      return cors(req, await handleSyncImport(req, opts.db, opts.syncSecret));
    }
    if (req.method === "GET" && staticEnabled) {
      // Arquivo do build; qualquer outra rota cai no index (SPA de 1 página).
      const file = await opts.serveStatic(url.pathname);
      if (file) return file;
      const index = await opts.serveStatic("/");
      if (index) return index;
      return new Response(
        "Build do cliente não encontrado. Rode `bun run build:client`.",
        { status: 503 },
      );
    }
    return cors(req, new Response("Não encontrado.", { status: 404 }));
  };
}

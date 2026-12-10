// Contrato local das ações — substituto do `@hatch/space-sdk` no servidor.
//
// O SDK fornecia `defineAction` (validação por esquemas Zod + handler com
// `ctx`), o tipo `Ctx` (com `ctx.db()` e `ctx.invalidateQueries()`) e o tipo
// `ActionsModule`. Aqui eles vivem no projeto, com a mesma forma, para que a
// lógica de cada ação em `actions.ts` não precise mudar:
//
// - `ctx.db()` devolve o `db` Drizzle injetado pelo servidor (ver
//   `worker.ts` + `db.ts`).
// - `ctx.invalidateQueries()` vira no-op: fora da plataforma não há
//   invalidação cruzada entre clientes abertos; o cliente invalida as suas
//   próprias queries do React Query após cada mutação (ver `client/src/`).
//
// O `db` é injetado: no Worker da Cloudflare, é um Drizzle sobre D1 — as
// ações não distinguem um do outro.

import { z } from "zod";
import type { Db } from "./db";

/** Per-invocation context passado a cada handler de ação. */
export interface Ctx {
  readonly db: () => Db;
  readonly invalidateQueries: () => void;
}

export type ActionDefinition = {
  description: string;
  request: z.ZodType;
  response: z.ZodType;
  handler: (ctx: Ctx, args: any) => Promise<unknown>;
};

/**
 * Define uma ação: os esquemas dirigem a validação em runtime (no
 * `http.ts`) e a tipagem estática (no cliente, via `client/src/api.ts`).
 */
export function defineAction<
  Req extends z.ZodType,
  Res extends z.ZodType,
>(spec: {
  description: string;
  request: Req;
  response: Res;
  handler: (ctx: Ctx, args: z.infer<Req>) => Promise<z.infer<Res>>;
}) {
  return spec;
}

/**
 * A forma que `server/src/actions.ts` precisa satisfazer. Usado como
 * `} satisfies ActionsModule;` para sinalizar valores estranhos sem alargar
 * o tipo inferido — a tipagem por ação no cliente continua precisa.
 */
export type ActionsModule = Record<string, ActionDefinition>;

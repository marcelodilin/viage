// Fábrica do banco — o ponto de injeção do `db` Drizzle.
//
// O Worker da Cloudflare usa `createDbD1` (Drizzle sobre o binding D1 —
// `drizzle-orm/d1`): o resto do servidor e as ações só conhecem o tipo
// `Db` e o esquema. As migrações NÃO rodam em runtime no Worker — são
// aplicadas no D1 pelo CLI do Wrangler (`wrangler d1 migrations apply
// viage`) antes do deploy.
//
// Este servidor é só-Worker (não há servidor Bun local como no Coruja),
// por isso não existe `db-bun.ts` aqui: o único driver é o D1.

import { drizzle as drizzleD1, type DrizzleD1Database } from "drizzle-orm/d1";
import type { D1Database } from "@cloudflare/workers-types";
import * as schema from "./schema";

export type Db = DrizzleD1Database<typeof schema>;

/** Worker Cloudflare: Drizzle sobre o binding D1 (ver `server/src/worker.ts`). */
export function createDbD1(d1: D1Database): DrizzleD1Database<typeof schema> {
  return drizzleD1(d1, { schema });
}

// Typed RPC client over plain fetch — substituto do `createActionClient` do
// SDK. Faz POST de `{ action, args }` para `<API_BASE>/actions` e devolve a
// resposta tipada. Os tipos vêm direto de `server/src/actions.ts` — sem codegen.
//
// A base da API é configurável em build (`VITE_API_URL`, ver
// `client/build.mjs`): no deploy, o front vive no Cloudflare Pages e a API
// noutro Worker, então a base é a URL absoluta do Worker da API
// (`https://viage-api.<subdominio>.workers.dev`). Sem a variável, a
// base é vazia e as chamadas são relativas (`/actions`, mesma origem) — é
// o caso do servidor Bun local e do `wrangler dev`, que continuam
// funcionando sem nenhuma configuração.
//
// Erros do servidor chegam como `Error` com a mensagem original do servidor
// (ex.: "Sessão de edição inválida...") — o `App.tsx` depende do texto dela.

import type { z } from "zod";
import type { Actions } from "../../server/src/actions";

/** Base da API sem barra final; "" = mesma origem (chamada relativa). */
const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

export type ApiRequest<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Parameters<C[K]>[0];
export type ApiResponse<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Awaited<ReturnType<C[K]>>;

type ActionClient<
  A extends Record<string, { request: z.ZodType; response: z.ZodType }>,
> = {
  [K in keyof A]: (
    args: z.input<A[K]["request"]>,
  ) => Promise<z.output<A[K]["response"]>>;
};

async function callAction(action: string, args: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/actions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, args }),
    });
  } catch {
    throw new Error("Não foi possível falar com o servidor. Tente de novo.");
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Resposta sem JSON: o erro abaixo usa o status.
  }
  if (!res.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `O servidor respondeu ${res.status}. Tente de novo.`;
    throw new Error(message);
  }
  return body;
}

export const api: ActionClient<typeof Actions> = new Proxy(
  {} as ActionClient<typeof Actions>,
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return (args: unknown) => callAction(prop, args ?? {});
    },
  },
);

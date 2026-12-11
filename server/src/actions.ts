// Ações do Viage — modo de edição e leitura do estado.
//
// `getstate` lê todo o estado (viagens com cards, preparação, agenda,
// gostos, pedidos, pessoas, companhias, relatos, mídias e permanências);
// as demais ações escrevem. Os nomes e os argumentos espelham as ações
// publicadas do artefato `viagens` (não as ações `sync*` pontuais de
// migração interna do artefato, que não existem aqui).
//
// Autenticação: igual ao Coruja — a senha fixa do dono existe SOMENTE no
// servidor (segredo `EDIT_PASSWORD`); no login correto o servidor emite
// um token aleatório de sessão (tabela `viag_sessao_edicao`) e é esse
// token que autoriza as leituras completas e todas as escritas.

import { z } from "zod";
import { and, asc, desc, eq } from "drizzle-orm";
import { defineAction, type ActionsModule, type Ctx } from "./contract";
import * as schema from "./schema";
import {
  MONITORING_CONFIG_KEY,
  SEEN_REQUESTS_CONFIG_KEY,
  applySnapshot,
  buildSnapshot,
  getConfigValue,
  getSyncConfig,
  getSyncStatus,
  setConfigValue,
  setSyncConfig,
  setSyncStatus,
  summarizeReport,
  syncSnapshotSchema,
  type SyncStatus,
} from "./sync";
import { mergeSnapshots, midiaKey } from "./syncMerge";

// ---------------------------------------------------------------------------
// Autenticação do modo de edição.
//
// A senha do modo de edição chega por ambiente — nunca em código, nunca
// em log, nunca no cliente. No Worker da Cloudflare ela vem do segredo
// `EDIT_PASSWORD` e é entregue por `setEditPassword` (ver
// `server/src/worker.ts`).
// ---------------------------------------------------------------------------
let editPasswordOverride: string | null = null;

/** Fixa a senha do modo de edição (Worker: segredo `EDIT_PASSWORD`). */
export function setEditPassword(password: string): void {
  editPasswordOverride = password;
}

function getEditPassword(): string {
  if (editPasswordOverride !== null) return editPasswordOverride;
  const proc = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return proc?.env?.EDIT_PASSWORD ?? "";
}

function newEditToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

async function requireEdit(ctx: Ctx, token: string | undefined): Promise<void> {
  if (!token) {
    throw new Error("Sessão de edição inválida. Entre no modo de edição.");
  }
  const db = ctx.db();
  const rows = await db
    .select({ id: schema.viagSessaoEdicao.sessaoId })
    .from(schema.viagSessaoEdicao)
    .where(eq(schema.viagSessaoEdicao.codToken, token))
    .limit(1);
  if (rows.length === 0) {
    throw new Error("Sessão de edição inválida. Entre no modo de edição.");
  }
}

/** true quando o token é uma sessão de edição válida (não lança erro). */
async function isEditSession(ctx: Ctx, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  try {
    await requireEdit(ctx, token);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Domínios (espelham `viag_dominio` / os CHECKs do schema)
// ---------------------------------------------------------------------------

const itemTipoSchema = z.enum([
  "FESTIVAL",
  "RESTAURANTE",
  "SHOW",
  "EXPOSICAO",
  "PASSEIO",
  "NATUREZA",
  "BAR_PUB",
  "HOSPEDAGEM",
  "TRANSPORTE",
]);

const itemStatusSchema = z.enum([
  "SUGERIDO",
  "APROVADO",
  "NA_PROGRAMACAO",
  "FEITO",
  "DESCARTADO_VIAGEM",
  "DESCARTADO_DEFINITIVO",
]);

// Fluxo de pedidos do app: A_CONFIRMAR → EXECUTAR → FEITO (CANCELADO a
// qualquer momento). É o domínio da seed `Cod_status_pedido` (migração
// 0002) e o fluxo da vigia de pedidos — NÃO o default `PENDENTE` da
// coluna (ver o relatório da construção do servidor).
const pedidoStatusSchema = z.enum([
  "A_CONFIRMAR",
  "EXECUTAR",
  "FEITO",
  "CANCELADO",
]);

const tokenArgs = z.object({ token: z.string().min(1).max(200) });
const okResponse = z.object({ ok: z.literal(true) });
const updateResponse = z.object({
  ok: z.literal(true),
  updatedAt: z.string(),
});

// ---------------------------------------------------------------------------
// Entidades da resposta do `getstate` (camelCase; o mapeamento para as
// colunas `viag_*` está no comentário de cada campo).
// ---------------------------------------------------------------------------

const avaliacaoSchema = z.object({
  estrelas: z.number().int().min(1).max(5).nullable(),
  cifroes: z.number().int().min(1).max(4).nullable(),
  valPago: z.number().nullable(),
  destaque: z.string().nullable(),
  comentario: z.string().nullable(),
  dtAvaliacao: z.string(),
});

const midiaSchema = z.object({
  id: z.number().int(),
  viagemCod: z.string().nullable(),
  itemCod: z.string().nullable(),
  tipo: z.string(),
  arquivo: z.string(),
  caminho: z.string(),
  urlOrigem: z.string().nullable(),
  descricao: z.string().nullable(),
  ordem: z.number().int(),
});

const itemSchema = z.object({
  id: z.number().int(),
  viagemCod: z.string(),
  cod: z.string(),
  tipo: itemTipoSchema,
  nome: z.string(),
  descricao: z.string().nullable(),
  endereco: z.string().nullable(),
  horarios: z.string().nullable(),
  precos: z.string().nullable(),
  reserva: z.string().nullable(),
  status: itemStatusSchema,
  jaFui: z.boolean(),
  classico: z.boolean(),
  urlOficial: z.string().nullable(),
  urlFonte: z.string().nullable(),
  dtVisita: z.string().nullable(),
  ordem: z.number().int(),
  atributos: z.string().nullable(),
  ativo: z.boolean(),
  avaliacao: avaliacaoSchema.nullable(),
});

const participanteSchema = z.object({
  nome: z.string(),
  apelido: z.string().nullable(),
  papel: z.string(),
  obs: z.string().nullable(),
});

const agendaSchema = z.object({
  id: z.number().int(),
  itemCod: z.string().nullable(),
  dtInicio: z.string(),
  dtFim: z.string().nullable(),
  descricao: z.string().nullable(),
  solido: z.boolean(),
  folgaMin: z.number().int(),
  dtSaida: z.string().nullable(),
});

const preparacaoSchema = z.object({
  id: z.number().int(),
  cod: z.string(),
  descricao: z.string(),
  feito: z.boolean(),
  dtLimite: z.string().nullable(),
  itemCod: z.string().nullable(),
  tarefador: z.boolean(),
  codTarefador: z.string().nullable(),
});

const relatoSchema = z.object({
  id: z.number().int(),
  itemCod: z.string().nullable(),
  tipo: z.string(),
  texto: z.string(),
  dtRelato: z.string().nullable(),
});

const viagemSchema = z.object({
  cod: z.string(),
  nome: z.string(),
  descricao: z.string().nullable(),
  tipo: z.string(),
  local: z.string(),
  dtInicio: z.string(),
  dtFim: z.string(),
  transporte: z.string(),
  participantes: z.array(participanteSchema),
  principal: itemSchema.nullable(),
  base: itemSchema.nullable(),
  itens: z.array(itemSchema),
  agenda: z.array(agendaSchema),
  preparacao: z.array(preparacaoSchema),
  relatos: z.array(relatoSchema),
});

const pedidoSchema = z.object({
  id: z.number().int(),
  codViag: z.string().nullable(),
  descricao: z.string(),
  origem: z.string(),
  status: pedidoStatusSchema,
  dtPedido: z.string(),
  dtAplicacao: z.string().nullable(),
});

const pessoaSchema = z.object({
  id: z.number().int(),
  nome: z.string(),
  apelido: z.string().nullable(),
  relacao: z.string(),
  desRelacao: z.string().nullable(),
  obs: z.string().nullable(),
  ativo: z.boolean(),
});

const companhiaSchema = z.object({
  id: z.number().int(),
  viagemCod: z.string(),
  pessoaNome: z.string(),
  papel: z.string(),
  obs: z.string().nullable(),
});

const companhiaItemSchema = z.object({
  id: z.number().int(),
  viagemCod: z.string(),
  pessoaNome: z.string(),
  itemCod: z.string(),
  momento: z.string().nullable(),
});

const gostoSchema = z.object({
  id: z.number().int(),
  gosto: z.string(),
  escopo: z.string(),
  local: z.string().nullable(),
  viagemCod: z.string().nullable(),
  ativo: z.boolean(),
});

const permanenciaSchema = z.object({
  id: z.number().int(),
  viagemCod: z.string(),
  itemCod: z.string().nullable(),
  local: z.string().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  dtChegada: z.string(),
  dtSaida: z.string().nullable(),
  minutos: z.number().nullable(),
  confirmado: z.boolean(),
  base: z.boolean(),
});

const monitoramentoSchema = z.record(
  z.string(),
  z.object({ ativo: z.boolean(), desde: z.string().nullable() }),
);

const getStateResponse = z.object({
  viagens: z.array(viagemSchema),
  pedidos: z.array(pedidoSchema),
  /** Alias de `pedidos` com o nome que o artefato usa (`requests`). */
  requests: z.array(pedidoSchema),
  pessoas: z.array(pessoaSchema),
  companhias: z.array(companhiaSchema),
  companhiasItens: z.array(companhiaItemSchema),
  midias: z.array(midiaSchema),
  gostos: z.array(gostoSchema),
  permanencias: z.array(permanenciaSchema),
  monitoramento: monitoramentoSchema,
  pedidosVistos: z.array(z.number().int()),
});

// ---------------------------------------------------------------------------
// Resolução de linhas (lançam erro de domínio quando não acham)
// ---------------------------------------------------------------------------

async function viagemByCodigo(
  ctx: Ctx,
  codigo: string,
): Promise<typeof schema.viagViagem.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagViagem)
    .where(eq(schema.viagViagem.codViag, codigo))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Viagem não encontrada: ${codigo}.`);
  return row;
}

async function itemById(
  ctx: Ctx,
  itemId: number,
): Promise<typeof schema.viagItem.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagItem)
    .where(eq(schema.viagItem.itemId, itemId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Card não encontrado: ${itemId}.`);
  return row;
}

async function itemByCodigo(
  ctx: Ctx,
  viagId: number,
  codigo: string,
): Promise<typeof schema.viagItem.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagItem)
    .where(
      and(
        eq(schema.viagItem.viagId, viagId),
        eq(schema.viagItem.codItem, codigo),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Card não encontrado: ${codigo}.`);
  return row;
}

async function prepById(
  ctx: Ctx,
  prepId: number,
): Promise<typeof schema.viagPreparacao.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagPreparacao)
    .where(eq(schema.viagPreparacao.prepId, prepId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Item de preparação não encontrado: ${prepId}.`);
  return row;
}

async function agendaById(
  ctx: Ctx,
  agendaId: number,
): Promise<typeof schema.viagAgenda.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagAgenda)
    .where(eq(schema.viagAgenda.agenId, agendaId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Bloco de agenda não encontrado: ${agendaId}.`);
  return row;
}

async function pedidoById(
  ctx: Ctx,
  pedidoId: number,
): Promise<typeof schema.viagPedido.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagPedido)
    .where(eq(schema.viagPedido.pediId, pedidoId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Pedido não encontrado: ${pedidoId}.`);
  return row;
}

async function permanenciaById(
  ctx: Ctx,
  permId: number,
): Promise<typeof schema.viagPermanencia.$inferSelect> {
  const db = ctx.db();
  const rows = await db
    .select()
    .from(schema.viagPermanencia)
    .where(eq(schema.viagPermanencia.permId, permId))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`Permanência não encontrada: ${permId}.`);
  return row;
}

// Prefixo do código mnemônico por tipo de card (o mesmo do app: R
// restaurante, S show, F festival, E exposição, P passeio, B bar/pub,
// H hospedagem, TR transporte, N natureza).
const ITEM_CODE_PREFIX: Record<string, string> = {
  FESTIVAL: "F",
  RESTAURANTE: "R",
  SHOW: "S",
  EXPOSICAO: "E",
  PASSEIO: "P",
  NATUREZA: "N",
  BAR_PUB: "B",
  HOSPEDAGEM: "H",
  TRANSPORTE: "TR",
};

/** Próximo código de viagem `V<n>` (o maior `V<n>` existente + 1). */
async function nextTripCode(ctx: Ctx): Promise<string> {
  const db = ctx.db();
  const rows = await db
    .select({ codigo: schema.viagViagem.codViag })
    .from(schema.viagViagem);
  let max = 0;
  for (const r of rows) {
    const m = /^V(\d+)$/.exec(r.codigo);
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  return `V${max + 1}`;
}

/** Próximo código de card `<prefixo><n>` dentro da viagem. */
async function nextItemCode(
  ctx: Ctx,
  viagId: number,
  tipo: string,
): Promise<string> {
  const prefix = ITEM_CODE_PREFIX[tipo] ?? tipo.slice(0, 1);
  const db = ctx.db();
  const rows = await db
    .select({ codigo: schema.viagItem.codItem })
    .from(schema.viagItem)
    .where(eq(schema.viagItem.viagId, viagId));
  let max = 0;
  for (const r of rows) {
    if (!r.codigo.startsWith(prefix)) continue;
    const n = Number(r.codigo.slice(prefix.length));
    if (Number.isInteger(n)) max = Math.max(max, n);
  }
  return `${prefix}${max + 1}`;
}

/** Próximo código de preparação `PR<n>` dentro da viagem. */
async function nextPrepCode(ctx: Ctx, viagId: number): Promise<string> {
  const db = ctx.db();
  const rows = await db
    .select({ codigo: schema.viagPreparacao.codPrep })
    .from(schema.viagPreparacao)
    .where(eq(schema.viagPreparacao.viagId, viagId));
  let max = 0;
  for (const r of rows) {
    const m = /^PR(\d+)$/.exec(r.codigo);
    if (m?.[1]) max = Math.max(max, Number(m[1]));
  }
  return `PR${max + 1}`;
}

// Ordem do ciclo de status do card (o controle clicável do app): os
// descartes ficam fora do ciclo — sair deles é `setdiscardscope`.
const STATUS_CYCLE: Record<string, string> = {
  SUGERIDO: "APROVADO",
  APROVADO: "NA_PROGRAMACAO",
  NA_PROGRAMACAO: "FEITO",
  FEITO: "SUGERIDO",
};

type ItemOut = z.infer<typeof itemSchema>;
type AvaliacaoOut = z.infer<typeof avaliacaoSchema>;

function toItemOut(
  row: typeof schema.viagItem.$inferSelect,
  viagemCodigo: string,
  avaliacao: AvaliacaoOut | null,
): ItemOut {
  return {
    id: row.itemId,
    viagemCod: viagemCodigo,
    cod: row.codItem,
    tipo: row.codTipoItem as ItemOut["tipo"],
    nome: row.nomItem,
    descricao: row.desItem,
    endereco: row.desEndereco,
    horarios: row.desHorarios,
    precos: row.desPrecos,
    reserva: row.desReserva,
    status: row.codStatus as ItemOut["status"],
    jaFui: row.indJaFui,
    classico: row.indClassico,
    urlOficial: row.urlOficial,
    urlFonte: row.urlFonte,
    dtVisita: row.dtVisita,
    ordem: row.numOrdem,
    atributos: row.jsonAtributos,
    ativo: row.indAtivo,
    avaliacao,
  };
}

// ---------------------------------------------------------------------------
// Ações de sincronização (espelho do Coruja — ver `scripts/sync/README.md`
// do Coruja). Os esquemas do relatório têm uma coleção por tabela do Viage.
// ---------------------------------------------------------------------------

const collectionReportSchema = z.object({
  added: z.number(),
  updated: z.number(),
  deleted: z.number(),
  conflicts: z.array(
    z.object({
      kind: z.enum([
        "viagem",
        "item",
        "agenda",
        "preparacao",
        "avaliacao",
        "midia",
        "pedido",
        "gosto",
        "pessoa",
        "companhia",
        "companhia_item",
        "relato",
        "permanencia",
      ]),
      key: z.string(),
      winner: z.enum(["local", "remote"]),
      localUpdatedAt: z.string(),
      remoteUpdatedAt: z.string(),
    }),
  ),
});

const syncReportSchema = z.object({
  viagens: collectionReportSchema,
  itens: collectionReportSchema,
  agenda: collectionReportSchema,
  preparacao: collectionReportSchema,
  avaliacoes: collectionReportSchema,
  midias: collectionReportSchema,
  pedidos: collectionReportSchema,
  gostos: collectionReportSchema,
  pessoas: collectionReportSchema,
  companhias: collectionReportSchema,
  companhiasItens: collectionReportSchema,
  relatos: collectionReportSchema,
  permanencias: collectionReportSchema,
});

const syncReportDetailsSchema = z.object({
  viagens: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  itens: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  agenda: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  preparacao: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  avaliacoes: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  midias: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  pedidos: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  gostos: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  pessoas: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  companhias: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  companhiasItens: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  relatos: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  permanencias: z.object({ added: z.number(), updated: z.number(), deleted: z.number() }),
  conflicts: z.number(),
});

const syncStatusResponse = z.object({
  active: z.boolean(),
  lastSyncAt: z.string().nullable(),
  lastSyncResult: z.string().nullable(),
  message: z.string(),
});

const runSyncResponse = z.object({
  ok: z.literal(true),
  active: z.boolean(),
  ran: z.boolean(),
  lastSyncAt: z.string().nullable(),
  lastSyncResult: z.string().nullable(),
  message: z.string(),
  details: syncReportDetailsSchema.nullable(),
});

const saveSyncConfigResponse = z.object({
  ok: z.literal(true),
  active: z.boolean(),
  probeOk: z.boolean(),
  message: z.string(),
});

const applySyncSnapshotResponse = z.object({
  ok: z.literal(true),
  report: syncReportSchema,
});

const SYNC_INACTIVE_MESSAGE =
  "Sincronização ainda não ativa — adaptador em construção.";

function toSyncDetails(
  report: z.infer<typeof syncReportSchema>,
): z.infer<typeof syncReportDetailsSchema> {
  const counts = (r: z.infer<typeof collectionReportSchema>) => ({
    added: r.added,
    updated: r.updated,
    deleted: r.deleted,
  });
  const totalConflicts =
    report.viagens.conflicts.length +
    report.itens.conflicts.length +
    report.agenda.conflicts.length +
    report.preparacao.conflicts.length +
    report.avaliacoes.conflicts.length +
    report.midias.conflicts.length +
    report.pedidos.conflicts.length +
    report.gostos.conflicts.length +
    report.pessoas.conflicts.length +
    report.companhias.conflicts.length +
    report.companhiasItens.conflicts.length +
    report.relatos.conflicts.length +
    report.permanencias.conflicts.length;
  return {
    viagens: counts(report.viagens),
    itens: counts(report.itens),
    agenda: counts(report.agenda),
    preparacao: counts(report.preparacao),
    avaliacoes: counts(report.avaliacoes),
    midias: counts(report.midias),
    pedidos: counts(report.pedidos),
    gostos: counts(report.gostos),
    pessoas: counts(report.pessoas),
    companhias: counts(report.companhias),
    companhiasItens: counts(report.companhiasItens),
    relatos: counts(report.relatos),
    permanencias: counts(report.permanencias),
    conflicts: totalConflicts,
  };
}

function statusMessage(status: SyncStatus | null): string {
  if (!status || !status.active) return SYNC_INACTIVE_MESSAGE;
  if (status.lastSyncAt && status.lastSyncResult) {
    return `Última sincronização: ${status.lastSyncResult}.`;
  }
  return "Sincronização ativa — nenhuma sincronização registrada ainda.";
}

async function probeWorker(
  workerUrl: string,
  syncSecret: string,
): Promise<{ ok: boolean; status: number }> {
  try {
    const res = await fetch(`${workerUrl.replace(/\/$/, "")}/sync/export`, {
      headers: { Authorization: `Bearer ${syncSecret}` },
    });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export const Actions = {
  login: defineAction({
    description:
      "Valida a senha do modo de edição no servidor; se correta, emite e devolve um token de sessão de edição (aleatório, revogável no logout). Senha errada devolve ok=false e nenhum dado.",
    request: z.object({
      password: z.string().min(1).max(100),
    }),
    response: z.object({ ok: z.boolean(), token: z.string() }),
    async handler(ctx, args) {
      if (args.password !== getEditPassword()) {
        return { ok: false, token: "" };
      }
      const db = ctx.db();
      const token = newEditToken();
      await db
        .insert(schema.viagSessaoEdicao)
        .values({ codToken: token, dtCriacao: nowIso() });
      return { ok: true, token };
    },
  }),

  logout: defineAction({
    description:
      "Revoga a sessão de edição: apaga o token no servidor, que deixa de valer imediatamente.",
    request: tokenArgs,
    response: okResponse,
    async handler(ctx, args) {
      const db = ctx.db();
      await db
        .delete(schema.viagSessaoEdicao)
        .where(eq(schema.viagSessaoEdicao.codToken, args.token));
      return { ok: true as const };
    },
  }),

  getstate: defineAction({
    description:
      "Estado completo do Viage: viagens com cards, agenda, preparação, relatos, participantes e avaliação de cada card; mais pessoas, companhias, mídias, gostos, pedidos, permanências, monitoramento e pedidos vistos. Sem token de edição válido, devolve só a visão pública (viagens ativas, sem cards descartados e sem pedidos, permanências, monitoramento e pedidos vistos). Com token, devolve tudo, incluindo descartados e inativos.",
    request: z.object({
      token: z.string().max(200).optional(),
    }),
    response: getStateResponse,
    async handler(ctx, args): Promise<z.infer<typeof getStateResponse>> {
      const admin = await isEditSession(ctx, args.token);
      const db = ctx.db();
      const [
        viagens,
        itens,
        agenda,
        preparacao,
        avaliacoes,
        midias,
        pedidos,
        gostos,
        pessoas,
        companhias,
        companhiasItens,
        relatos,
        permanencias,
      ] = await Promise.all([
        db.select().from(schema.viagViagem).orderBy(desc(schema.viagViagem.dtInicio)),
        db.select().from(schema.viagItem).orderBy(asc(schema.viagItem.numOrdem)),
        db.select().from(schema.viagAgenda).orderBy(asc(schema.viagAgenda.dtInicio)),
        db.select().from(schema.viagPreparacao).orderBy(asc(schema.viagPreparacao.codPrep)),
        db
          .select()
          .from(schema.viagAvaliacao)
          .orderBy(desc(schema.viagAvaliacao.avalId)),
        db.select().from(schema.viagMidia).orderBy(asc(schema.viagMidia.numOrdem)),
        db.select().from(schema.viagPedido).orderBy(desc(schema.viagPedido.dtPedido)),
        db.select().from(schema.viagGosto),
        db.select().from(schema.viagPessoa).orderBy(asc(schema.viagPessoa.nomCompleto)),
        db.select().from(schema.viagCompanhia),
        db.select().from(schema.viagCompanhiaItem),
        db.select().from(schema.viagRelato),
        db
          .select()
          .from(schema.viagPermanencia)
          .orderBy(desc(schema.viagPermanencia.dtChegada)),
      ]);

      const viagemCodigoById = new Map(viagens.map((v) => [v.viagId, v.codViag]));
      const itemById = new Map(itens.map((i) => [i.itemId, i]));
      const pessoaById = new Map(pessoas.map((p) => [p.pessId, p]));
      const companhiaById = new Map(companhias.map((c) => [c.compId, c]));
      const avaliacaoByItem = new Map<number, AvaliacaoOut>();
      for (const a of avaliacoes) {
        if (avaliacaoByItem.has(a.itemId)) continue; // a mais recente venceu
        avaliacaoByItem.set(a.itemId, {
          estrelas: a.numEstrelas,
          cifroes: a.numCifroes,
          valPago: a.valPago,
          destaque: a.desDestaque,
          comentario: a.desComentario,
          dtAvaliacao: a.dtAvaliacao,
        });
      }
      const isDescartado = (status: string): boolean =>
        status === "DESCARTADO_VIAGEM" || status === "DESCARTADO_DEFINITIVO";
      const visibleItem = (
        row: typeof schema.viagItem.$inferSelect,
      ): boolean => admin || !isDescartado(row.codStatus);
      const toItem = (
        row: typeof schema.viagItem.$inferSelect,
      ): ItemOut =>
        toItemOut(
          row,
          viagemCodigoById.get(row.viagId) ?? "",
          avaliacaoByItem.get(row.itemId) ?? null,
        );

      const viagensOut: z.infer<typeof viagemSchema>[] = [];
      for (const v of viagens) {
        if (!admin && !v.indAtivo) continue;
        const itensDaViagem = itens
          .filter((i) => i.viagId === v.viagId && visibleItem(i))
          .map(toItem);
        const principalRow =
          v.itemIdPrincipal === null
            ? null
            : (itemById.get(v.itemIdPrincipal) ?? null);
        const baseRow =
          v.itemIdBase === null ? null : (itemById.get(v.itemIdBase) ?? null);
        viagensOut.push({
          cod: v.codViag,
          nome: v.nomViag,
          descricao: v.desViag,
          tipo: v.codTipoViag,
          local: v.nomLocal,
          dtInicio: v.dtInicio,
          dtFim: v.dtFim,
          transporte: v.codTransporte,
          participantes: companhias
            .filter((c) => c.viagId === v.viagId)
            .map((c) => {
              const p = pessoaById.get(c.pessId);
              return {
                nome: p?.nomCompleto ?? "",
                apelido: p?.nomApelido ?? null,
                papel: c.codPapel,
                obs: c.desObs,
              };
            }),
          principal:
            principalRow && visibleItem(principalRow)
              ? toItem(principalRow)
              : null,
          base: baseRow && visibleItem(baseRow) ? toItem(baseRow) : null,
          itens: itensDaViagem,
          agenda: agenda
            .filter((a) => a.viagId === v.viagId)
            .map((a) => ({
              id: a.agenId,
              itemCod:
                a.itemId === null
                  ? null
                  : (itemById.get(a.itemId)?.codItem ?? null),
              dtInicio: a.dtInicio,
              dtFim: a.dtFim,
              descricao: a.desAgen,
              solido: a.indSolido,
              folgaMin: a.numFolgaMin,
              dtSaida: a.dtSaida,
            })),
          preparacao: preparacao
            .filter((p) => p.viagId === v.viagId)
            .map((p) => ({
              id: p.prepId,
              cod: p.codPrep,
              descricao: p.desPrep,
              feito: p.indFeito,
              dtLimite: p.dtLimite,
              itemCod:
                p.itemId === null
                  ? null
                  : (itemById.get(p.itemId)?.codItem ?? null),
              tarefador: p.indTarefador,
              codTarefador: p.codTarefador,
            })),
          relatos: relatos
            .filter((r) => r.viagId === v.viagId)
            .map((r) => ({
              id: r.relaId,
              itemCod:
                r.itemId === null
                  ? null
                  : (itemById.get(r.itemId)?.codItem ?? null),
              tipo: r.codTipoRelato,
              texto: r.desRelato,
              dtRelato: r.dtRelato,
            })),
        });
      }

      const pedidosOut: z.infer<typeof pedidoSchema>[] = admin
        ? pedidos.map((p) => ({
            id: p.pediId,
            codViag:
              p.viagId === null
                ? null
                : (viagemCodigoById.get(p.viagId) ?? null),
            descricao: p.desPedido,
            origem: p.codOrigem,
            status: p.codStatus as z.infer<typeof pedidoSchema>["status"],
            dtPedido: p.dtPedido,
            dtAplicacao: p.dtAplicacao,
          }))
        : [];
      const permanenciasOut: z.infer<typeof permanenciaSchema>[] = admin
        ? permanencias.map((p) => ({
            id: p.permId,
            viagemCod: viagemCodigoById.get(p.viagId) ?? "",
            itemCod:
              p.itemId === null
                ? null
                : (itemById.get(p.itemId)?.codItem ?? null),
            local: p.nomLocal,
            lat: p.numLat,
            lon: p.numLon,
            dtChegada: p.dtChegada,
            dtSaida: p.dtSaida,
            minutos: p.numMinutos,
            confirmado: p.indConfirmado,
            base: p.indBase,
          }))
        : [];
      const monitoramento = admin
        ? await getConfigValue<Record<string, { ativo: boolean; desde: string | null }>>(
            db,
            MONITORING_CONFIG_KEY,
            {},
          )
        : {};
      const pedidosVistos = admin
        ? await getConfigValue<number[]>(db, SEEN_REQUESTS_CONFIG_KEY, [])
        : [];

      return {
        viagens: viagensOut,
        pedidos: pedidosOut,
        requests: pedidosOut,
        pessoas: pessoas.map((p) => ({
          id: p.pessId,
          nome: p.nomCompleto,
          apelido: p.nomApelido,
          relacao: p.codRelacao,
          desRelacao: p.desRelacao,
          obs: p.desObs,
          ativo: p.indAtivo,
        })),
        companhias: companhias.map((c) => ({
          id: c.compId,
          viagemCod: viagemCodigoById.get(c.viagId) ?? "",
          pessoaNome: pessoaById.get(c.pessId)?.nomCompleto ?? "",
          papel: c.codPapel,
          obs: c.desObs,
        })),
        companhiasItens: companhiasItens.map((ci) => {
          const comp = companhiaById.get(ci.compId);
          return {
            id: ci.cmitId,
            viagemCod: comp
              ? (viagemCodigoById.get(comp.viagId) ?? "")
              : "",
            pessoaNome: comp
              ? (pessoaById.get(comp.pessId)?.nomCompleto ?? "")
              : "",
            itemCod: itemById.get(ci.itemId)?.codItem ?? "",
            momento: ci.desMomento,
          };
        }),
        midias: midias.map((m) => ({
          id: m.midiId,
          viagemCod:
            m.viagId === null
              ? null
              : (viagemCodigoById.get(m.viagId) ?? null),
          itemCod:
            m.itemId === null
              ? null
              : (itemById.get(m.itemId)?.codItem ?? null),
          tipo: m.codTipoMidia,
          arquivo: m.nomArquivo,
          caminho: m.arqCaminho,
          urlOrigem: m.urlOrigem,
          descricao: m.desMidia,
          ordem: m.numOrdem,
        })),
        gostos: gostos.map((g) => ({
          id: g.gostId,
          gosto: g.desGosto,
          escopo: g.codEscopo,
          local: g.nomLocal,
          viagemCod:
            g.viagId === null
              ? null
              : (viagemCodigoById.get(g.viagId) ?? null),
          ativo: g.indAtivo,
        })),
        permanencias: permanenciasOut,
        monitoramento,
        pedidosVistos,
      };
    },
  }),

  addtrip: defineAction({
    description:
      "Cria uma viagem nova. Sem `codigo`, gera o próximo `V<n>` (o maior V existente + 1). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      codigo: z.string().trim().min(1).max(20).optional(),
      nome: z.string().trim().min(1).max(200),
      descricao: z.string().trim().max(4000).optional(),
      tipo: z.enum(["LAZER", "TRABALHO", "MISTO"]).optional(),
      local: z.string().trim().min(1).max(200),
      dtInicio: z.string().trim().min(1).max(30),
      dtFim: z.string().trim().min(1).max(30),
      transporte: z.enum(["AVIAO", "CARRO", "MISTO", "OUTRO"]).optional(),
      participantes: z.string().trim().max(4000).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      viagem: z.object({ id: z.number().int(), codigo: z.string() }),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const codigo = args.codigo ?? (await nextTripCode(ctx));
      const now = nowIso();
      const inserted = await db
        .insert(schema.viagViagem)
        .values({
          codViag: codigo,
          nomViag: args.nome,
          desViag: args.descricao ?? null,
          codTipoViag: args.tipo ?? "LAZER",
          nomLocal: args.local,
          dtInicio: args.dtInicio,
          dtFim: args.dtFim,
          codTransporte: args.transporte ?? "AVIAO",
          listParticipantes: args.participantes ?? null,
          itemIdPrincipal: null,
          itemIdBase: null,
          indAtivo: true,
          dtCriacao: now,
          dtAtualizacao: now,
        })
        .returning({ id: schema.viagViagem.viagId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível criar a viagem.");
      ctx.invalidateQueries();
      return { ok: true as const, viagem: { id: row.id, codigo } };
    },
  }),

  addcard: defineAction({
    description:
      "Cria um card (item) numa viagem. Sem `codigo`, gera o próximo código mnemônico do tipo (R restaurante, S show, F festival, E exposição, P passeio, B bar/pub, H hospedagem, TR transporte, N natureza). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      viagemCodigo: z.string().trim().min(1).max(20),
      codigo: z.string().trim().min(1).max(20).optional(),
      tipo: itemTipoSchema,
      nome: z.string().trim().min(1).max(300),
      descricao: z.string().trim().max(8000).optional(),
      endereco: z.string().trim().max(500).optional(),
      horarios: z.string().trim().max(4000).optional(),
      precos: z.string().trim().max(4000).optional(),
      reserva: z.string().trim().max(4000).optional(),
      status: itemStatusSchema.optional(),
      urlOficial: z.string().trim().max(1000).optional(),
      urlFonte: z.string().trim().max(1000).optional(),
      ordem: z.number().int().min(0).max(999).optional(),
      atributos: z.string().trim().max(20000).optional(),
      classico: z.boolean().optional(),
      dtVisita: z.string().trim().max(30).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      item: z.object({ id: z.number().int(), codigo: z.string() }),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const viagem = await viagemByCodigo(ctx, args.viagemCodigo);
      const codigo =
        args.codigo ?? (await nextItemCode(ctx, viagem.viagId, args.tipo));
      const now = nowIso();
      let ordem = args.ordem;
      if (ordem === undefined) {
        const rows = await db
          .select({ ordem: schema.viagItem.numOrdem })
          .from(schema.viagItem)
          .where(eq(schema.viagItem.viagId, viagem.viagId))
          .orderBy(desc(schema.viagItem.numOrdem))
          .limit(1);
        ordem = (rows[0]?.ordem ?? 0) + 1;
      }
      const inserted = await db
        .insert(schema.viagItem)
        .values({
          viagId: viagem.viagId,
          codItem: codigo,
          codTipoItem: args.tipo,
          nomItem: args.nome,
          desItem: args.descricao ?? null,
          desEndereco: args.endereco ?? null,
          desHorarios: args.horarios ?? null,
          desPrecos: args.precos ?? null,
          desReserva: args.reserva ?? null,
          codStatus: args.status ?? "SUGERIDO",
          indJaFui: false,
          indClassico: args.classico ?? false,
          urlOficial: args.urlOficial ?? null,
          urlFonte: args.urlFonte ?? null,
          numOrdem: ordem,
          jsonAtributos: args.atributos ?? null,
          dtVisita: args.dtVisita ?? null,
          indAtivo: true,
          dtCriacao: now,
          dtAtualizacao: now,
        })
        .returning({ id: schema.viagItem.itemId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível criar o card.");
      ctx.invalidateQueries();
      return { ok: true as const, item: { id: row.id, codigo } };
    },
  }),

  updatecard: defineAction({
    description:
      "Atualiza os campos de um card (só os campos informados mudam). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
      nome: z.string().trim().min(1).max(300).optional(),
      descricao: z.string().trim().max(8000).nullable().optional(),
      endereco: z.string().trim().max(500).nullable().optional(),
      horarios: z.string().trim().max(4000).nullable().optional(),
      precos: z.string().trim().max(4000).nullable().optional(),
      reserva: z.string().trim().max(4000).nullable().optional(),
      tipo: itemTipoSchema.optional(),
      status: itemStatusSchema.optional(),
      urlOficial: z.string().trim().max(1000).nullable().optional(),
      urlFonte: z.string().trim().max(1000).nullable().optional(),
      ordem: z.number().int().min(0).max(999).optional(),
      atributos: z.string().trim().max(20000).nullable().optional(),
      classico: z.boolean().optional(),
      jaFui: z.boolean().optional(),
      dtVisita: z.string().trim().max(30).nullable().optional(),
    }),
    response: updateResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await itemById(ctx, args.itemId);
      const set: Record<string, unknown> = {};
      if (args.nome !== undefined) set.nomItem = args.nome;
      if (args.descricao !== undefined) set.desItem = args.descricao;
      if (args.endereco !== undefined) set.desEndereco = args.endereco;
      if (args.horarios !== undefined) set.desHorarios = args.horarios;
      if (args.precos !== undefined) set.desPrecos = args.precos;
      if (args.reserva !== undefined) set.desReserva = args.reserva;
      if (args.tipo !== undefined) set.codTipoItem = args.tipo;
      if (args.status !== undefined) set.codStatus = args.status;
      if (args.urlOficial !== undefined) set.urlOficial = args.urlOficial;
      if (args.urlFonte !== undefined) set.urlFonte = args.urlFonte;
      if (args.ordem !== undefined) set.numOrdem = args.ordem;
      if (args.atributos !== undefined) set.jsonAtributos = args.atributos;
      if (args.classico !== undefined) set.indClassico = args.classico;
      if (args.jaFui !== undefined) set.indJaFui = args.jaFui;
      if (args.dtVisita !== undefined) set.dtVisita = args.dtVisita;
      if (Object.keys(set).length === 0) {
        throw new Error("Nada para atualizar no card.");
      }
      const now = nowIso();
      set.dtAtualizacao = now;
      await db
        .update(schema.viagItem)
        .set(set)
        .where(eq(schema.viagItem.itemId, args.itemId));
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now };
    },
  }),

  cyclecardstatus: defineAction({
    description:
      "Avança o status do card no ciclo SUGERIDO → APROVADO → NA_PROGRAMACAO → FEITO → SUGERIDO (o controle clicável do app). Card descartado volta para SUGERIDO. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
    }),
    response: z.object({
      ok: z.literal(true),
      status: itemStatusSchema,
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const item = await itemById(ctx, args.itemId);
      const next = STATUS_CYCLE[item.codStatus] ?? "SUGERIDO";
      const now = nowIso();
      await db
        .update(schema.viagItem)
        .set({ codStatus: next, dtAtualizacao: now })
        .where(eq(schema.viagItem.itemId, args.itemId));
      ctx.invalidateQueries();
      return {
        ok: true as const,
        status: next as z.infer<typeof itemStatusSchema>,
        updatedAt: now,
      };
    },
  }),

  togglevisited: defineAction({
    description:
      "Marca/desmarca o 'já fui' do card. Ao marcar, grava a data da visita (a informada, ou hoje); ao desmarcar, limpa a data. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
      dataVisita: z.string().trim().max(30).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      jaFui: z.boolean(),
      dtVisita: z.string().nullable(),
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const item = await itemById(ctx, args.itemId);
      const jaFui = !item.indJaFui;
      const dtVisita = jaFui ? (args.dataVisita ?? todayDate()) : null;
      const now = nowIso();
      await db
        .update(schema.viagItem)
        .set({ indJaFui: jaFui, dtVisita, dtAtualizacao: now })
        .where(eq(schema.viagItem.itemId, args.itemId));
      ctx.invalidateQueries();
      return { ok: true as const, jaFui, dtVisita, updatedAt: now };
    },
  }),

  addcardmedia: defineAction({
    description:
      "Anexa uma mídia (imagem, vídeo, link etc.) a um card. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
      tipo: z.enum(["IMA", "ARQ", "VID", "URL", "AUD"]),
      arquivo: z.string().trim().min(1).max(300),
      caminho: z.string().trim().min(1).max(1000),
      urlOrigem: z.string().trim().max(1000).optional(),
      descricao: z.string().trim().max(4000).optional(),
      ordem: z.number().int().min(0).max(999).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      midia: z.object({ id: z.number().int() }),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const item = await itemById(ctx, args.itemId);
      const inserted = await db
        .insert(schema.viagMidia)
        .values({
          viagId: item.viagId,
          itemId: item.itemId,
          codTipoMidia: args.tipo,
          nomArquivo: args.arquivo,
          arqCaminho: args.caminho,
          urlOrigem: args.urlOrigem ?? null,
          desMidia: args.descricao ?? null,
          numOrdem: args.ordem ?? 0,
          dtCriacao: nowIso(),
        })
        .returning({ id: schema.viagMidia.midiId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível anexar a mídia.");
      ctx.invalidateQueries();
      return { ok: true as const, midia: { id: row.id } };
    },
  }),

  removecardmedia: defineAction({
    description:
      "Remove uma mídia de um card e grava o tombstone da exclusão (para a sincronização propagar a remoção ao outro lado). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      midiaId: z.number().int().min(1),
    }),
    response: okResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const rows = await db
        .select()
        .from(schema.viagMidia)
        .where(eq(schema.viagMidia.midiId, args.midiaId))
        .limit(1);
      const midia = rows[0];
      if (!midia) throw new Error(`Mídia não encontrada: ${args.midiaId}.`);
      let viagemCodigo: string | null = null;
      let itemCodigo: string | null = null;
      if (midia.viagId !== null) {
        const v = await db
          .select({ codigo: schema.viagViagem.codViag })
          .from(schema.viagViagem)
          .where(eq(schema.viagViagem.viagId, midia.viagId))
          .limit(1);
        viagemCodigo = v[0]?.codigo ?? null;
      }
      if (midia.itemId !== null && viagemCodigo !== null) {
        const item = await itemById(ctx, midia.itemId);
        itemCodigo = item.codItem;
      }
      const now = nowIso();
      await db
        .delete(schema.viagMidia)
        .where(eq(schema.viagMidia.midiId, args.midiaId));
      await db
        .insert(schema.viagSincronizacaoExclusao)
        .values({
          codTipo: "midia",
          codChave: midiaKey(
            viagemCodigo,
            itemCodigo,
            midia.codTipoMidia,
            midia.nomArquivo,
          ),
          dtExclusao: now,
        })
        .onConflictDoUpdate({
          target: [
            schema.viagSincronizacaoExclusao.codTipo,
            schema.viagSincronizacaoExclusao.codChave,
          ],
          set: { dtExclusao: now },
        });
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addprepitem: defineAction({
    description:
      "Cria um item de preparação (PR) numa viagem, opcionalmente ligado a um card. Sem `codigo`, gera o próximo `PR<n>` da viagem. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      viagemCodigo: z.string().trim().min(1).max(20),
      itemCodigo: z.string().trim().min(1).max(20).optional(),
      codigo: z.string().trim().min(1).max(20).optional(),
      descricao: z.string().trim().min(1).max(4000),
      dtLimite: z.string().trim().max(30).optional(),
      tarefador: z.boolean().optional(),
      codTarefador: z.string().trim().max(100).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      prep: z.object({ id: z.number().int(), codigo: z.string() }),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const viagem = await viagemByCodigo(ctx, args.viagemCodigo);
      let itemId: number | null = null;
      if (args.itemCodigo) {
        const item = await itemByCodigo(ctx, viagem.viagId, args.itemCodigo);
        itemId = item.itemId;
      }
      const codigo =
        args.codigo ?? (await nextPrepCode(ctx, viagem.viagId));
      const now = nowIso();
      const inserted = await db
        .insert(schema.viagPreparacao)
        .values({
          viagId: viagem.viagId,
          itemId,
          codPrep: codigo,
          desPrep: args.descricao,
          indFeito: false,
          dtLimite: args.dtLimite ?? null,
          indTarefador: args.tarefador ?? false,
          codTarefador: args.codTarefador ?? null,
          dtCriacao: now,
          dtAtualizacao: now,
        })
        .returning({ id: schema.viagPreparacao.prepId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível criar o item de preparação.");
      ctx.invalidateQueries();
      return { ok: true as const, prep: { id: row.id, codigo } };
    },
  }),

  updateprepitem: defineAction({
    description:
      "Atualiza um item de preparação (só os campos informados mudam; `itemCodigo: null` desliga o item do card). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      prepId: z.number().int().min(1),
      descricao: z.string().trim().min(1).max(4000).optional(),
      dtLimite: z.string().trim().max(30).nullable().optional(),
      itemCodigo: z.string().trim().min(1).max(20).nullable().optional(),
      tarefador: z.boolean().optional(),
      codTarefador: z.string().trim().max(100).nullable().optional(),
    }),
    response: updateResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const prep = await prepById(ctx, args.prepId);
      const set: Record<string, unknown> = {};
      if (args.descricao !== undefined) set.desPrep = args.descricao;
      if (args.dtLimite !== undefined) set.dtLimite = args.dtLimite;
      if (args.itemCodigo !== undefined) {
        if (args.itemCodigo === null) {
          set.itemId = null;
        } else {
          const item = await itemByCodigo(ctx, prep.viagId, args.itemCodigo);
          set.itemId = item.itemId;
        }
      }
      if (args.tarefador !== undefined) set.indTarefador = args.tarefador;
      if (args.codTarefador !== undefined) set.codTarefador = args.codTarefador;
      if (Object.keys(set).length === 0) {
        throw new Error("Nada para atualizar na preparação.");
      }
      const now = nowIso();
      set.dtAtualizacao = now;
      await db
        .update(schema.viagPreparacao)
        .set(set)
        .where(eq(schema.viagPreparacao.prepId, args.prepId));
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now };
    },
  }),

  toggleprepdone: defineAction({
    description:
      "Marca/desmarca um item de preparação como feito. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      prepId: z.number().int().min(1),
    }),
    response: z.object({
      ok: z.literal(true),
      feito: z.boolean(),
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const prep = await prepById(ctx, args.prepId);
      const feito = !prep.indFeito;
      const now = nowIso();
      await db
        .update(schema.viagPreparacao)
        .set({ indFeito: feito, dtAtualizacao: now })
        .where(eq(schema.viagPreparacao.prepId, args.prepId));
      ctx.invalidateQueries();
      return { ok: true as const, feito, updatedAt: now };
    },
  }),

  addrelato: defineAction({
    description:
      "Adiciona um relato (memória ou diário) a uma viagem, opcionalmente ligado a um card. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      viagemCodigo: z.string().trim().min(1).max(20),
      itemCodigo: z.string().trim().min(1).max(20).optional(),
      tipo: z.enum(["MEMORIA", "DIARIO"]).optional(),
      relato: z.string().trim().min(1).max(20000),
      dtRelato: z.string().trim().max(30).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      relato: z.object({ id: z.number().int() }),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const viagem = await viagemByCodigo(ctx, args.viagemCodigo);
      let itemId: number | null = null;
      if (args.itemCodigo) {
        const item = await itemByCodigo(ctx, viagem.viagId, args.itemCodigo);
        itemId = item.itemId;
      }
      const now = nowIso();
      const inserted = await db
        .insert(schema.viagRelato)
        .values({
          viagId: viagem.viagId,
          itemId,
          codTipoRelato: args.tipo ?? "MEMORIA",
          desRelato: args.relato,
          dtRelato: args.dtRelato ?? null,
          dtCriacao: now,
          dtAtualizacao: now,
        })
        .returning({ id: schema.viagRelato.relaId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível salvar o relato.");
      ctx.invalidateQueries();
      return { ok: true as const, relato: { id: row.id } };
    },
  }),

  saverating: defineAction({
    description:
      "Salva a avaliação pós-visita de um card (estrelas, cifrões, valor pago, destaque, comentário). Um card tem uma avaliação vigente: se já existe, ela é atualizada; senão, é criada. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
      estrelas: z.number().int().min(1).max(5).nullable().optional(),
      cifroes: z.number().int().min(1).max(4).nullable().optional(),
      valorPago: z.number().nullable().optional(),
      destaque: z.string().trim().max(4000).nullable().optional(),
      comentario: z.string().trim().max(8000).nullable().optional(),
      dtAvaliacao: z.string().trim().max(30).optional(),
    }),
    response: updateResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const item = await itemById(ctx, args.itemId);
      const now = nowIso();
      const existing = await db
        .select({ id: schema.viagAvaliacao.avalId })
        .from(schema.viagAvaliacao)
        .where(eq(schema.viagAvaliacao.itemId, item.itemId))
        .orderBy(desc(schema.viagAvaliacao.avalId))
        .limit(1);
      const values = {
        numEstrelas: args.estrelas ?? null,
        numCifroes: args.cifroes ?? null,
        valPago: args.valorPago ?? null,
        desDestaque: args.destaque ?? null,
        desComentario: args.comentario ?? null,
        dtAvaliacao: args.dtAvaliacao ?? todayDate(),
        dtAtualizacao: now,
      };
      if (existing[0]) {
        await db
          .update(schema.viagAvaliacao)
          .set(values)
          .where(eq(schema.viagAvaliacao.avalId, existing[0].id));
      } else {
        await db.insert(schema.viagAvaliacao).values({
          itemId: item.itemId,
          ...values,
          dtCriacao: now,
        });
      }
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now };
    },
  }),

  submitrequest: defineAction({
    description:
      "Pedir ajuste: salva o pedido na caixa de pedidos (origem PAINEL, status A_CONFIRMAR). É o botão flutuante do app — ação pública, sem login; a execução do pedido é uma conversa, não automática. Devolve o id do pedido.",
    request: z.object({
      viagemCodigo: z.string().trim().min(1).max(20).optional(),
      pedido: z.string().trim().min(1).max(8000),
      origem: z.enum(["PAINEL", "CHAT", "WHATSAPP"]).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      id: z.number().int(),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      let viagId: number | null = null;
      if (args.viagemCodigo) {
        const viagem = await viagemByCodigo(ctx, args.viagemCodigo);
        viagId = viagem.viagId;
      }
      const now = nowIso();
      const inserted = await db
        .insert(schema.viagPedido)
        .values({
          viagId,
          desPedido: args.pedido,
          codOrigem: args.origem ?? "PAINEL",
          codStatus: "A_CONFIRMAR",
          dtPedido: now,
          dtAplicacao: null,
          dtAtualizacao: now,
        })
        .returning({ id: schema.viagPedido.pediId });
      const row = inserted[0];
      if (!row) throw new Error("Não foi possível salvar o pedido.");
      ctx.invalidateQueries();
      return { ok: true as const, id: row.id };
    },
  }),

  setrequeststatus: defineAction({
    description:
      "Muda o status de um pedido (A_CONFIRMAR → EXECUTAR → FEITO; CANCELADO a qualquer momento). Ao marcar FEITO, grava a data de aplicação. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      pedidoId: z.number().int().min(1),
      status: pedidoStatusSchema,
    }),
    response: z.object({
      ok: z.literal(true),
      status: pedidoStatusSchema,
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await pedidoById(ctx, args.pedidoId);
      const now = nowIso();
      await db
        .update(schema.viagPedido)
        .set({
          codStatus: args.status,
          dtAplicacao: args.status === "FEITO" ? now : undefined,
          dtAtualizacao: now,
        })
        .where(eq(schema.viagPedido.pediId, args.pedidoId));
      ctx.invalidateQueries();
      return { ok: true as const, status: args.status, updatedAt: now };
    },
  }),

  markrequestseen: defineAction({
    description:
      "Marca um pedido como visto (a vigia de pedidos usa isso para não reportar o mesmo pedido duas vezes). Guarda o id na lista `pedidos-vistos` da configuração do servidor, que o `getstate` devolve. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      pedidoId: z.number().int().min(1),
    }),
    response: z.object({
      ok: z.literal(true),
      vistos: z.array(z.number().int()),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await pedidoById(ctx, args.pedidoId);
      const vistos = await getConfigValue<number[]>(
        db,
        SEEN_REQUESTS_CONFIG_KEY,
        [],
      );
      if (!vistos.includes(args.pedidoId)) vistos.push(args.pedidoId);
      vistos.sort((a, b) => a - b);
      await setConfigValue(db, SEEN_REQUESTS_CONFIG_KEY, vistos);
      ctx.invalidateQueries();
      return { ok: true as const, vistos };
    },
  }),

  setdiscardscope: defineAction({
    description:
      "Define o escopo do descarte de um card: `viagem` (descartado nesta viagem), `definitivo` (descartado definitivo) ou `nenhum` (restaura para SUGERIDO). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      itemId: z.number().int().min(1),
      escopo: z.enum(["viagem", "definitivo", "nenhum"]),
    }),
    response: z.object({
      ok: z.literal(true),
      status: itemStatusSchema,
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await itemById(ctx, args.itemId);
      const status =
        args.escopo === "viagem"
          ? "DESCARTADO_VIAGEM"
          : args.escopo === "definitivo"
            ? "DESCARTADO_DEFINITIVO"
            : "SUGERIDO";
      const now = nowIso();
      await db
        .update(schema.viagItem)
        .set({ codStatus: status, dtAtualizacao: now })
        .where(eq(schema.viagItem.itemId, args.itemId));
      ctx.invalidateQueries();
      return {
        ok: true as const,
        status: status as z.infer<typeof itemStatusSchema>,
        updatedAt: now,
      };
    },
  }),

  setmonitoring: defineAction({
    description:
      "Liga ou desliga o monitoramento de localização de uma viagem (só em dias de viagem; sem alertas). O estado fica na configuração do servidor e o `getstate` o devolve. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      viagemCodigo: z.string().trim().min(1).max(20),
      ativo: z.boolean(),
    }),
    response: z.object({
      ok: z.literal(true),
      ativo: z.boolean(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await viagemByCodigo(ctx, args.viagemCodigo);
      const map = await getConfigValue<
        Record<string, { ativo: boolean; desde: string | null }>
      >(db, MONITORING_CONFIG_KEY, {});
      const prev = map[args.viagemCodigo];
      map[args.viagemCodigo] = {
        ativo: args.ativo,
        desde: args.ativo
          ? (prev?.desde ?? nowIso())
          : (prev?.desde ?? null),
      };
      await setConfigValue(db, MONITORING_CONFIG_KEY, map);
      ctx.invalidateQueries();
      return { ok: true as const, ativo: args.ativo };
    },
  }),

  setstayconfirmed: defineAction({
    description:
      "Confirma (ou, com `confirmado: false`, desconfirma) uma permanência registrada pelo monitoramento — o 'onde estive' que vira card. Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      permanenciaId: z.number().int().min(1),
      confirmado: z.boolean().optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      confirmado: z.boolean(),
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      await permanenciaById(ctx, args.permanenciaId);
      const confirmado = args.confirmado ?? true;
      const now = nowIso();
      await db
        .update(schema.viagPermanencia)
        .set({ indConfirmado: confirmado, dtAtualizacao: now })
        .where(eq(schema.viagPermanencia.permId, args.permanenciaId));
      ctx.invalidateQueries();
      return { ok: true as const, confirmado, updatedAt: now };
    },
  }),

  updateagendablock: defineAction({
    description:
      "Atualiza um bloco da agenda (só os campos informados mudam; `itemCodigo: null` solta o bloco do card). Exige token de edição válido.",
    request: z.object({
      token: z.string().min(1).max(200),
      agendaId: z.number().int().min(1),
      dtInicio: z.string().trim().min(1).max(30).optional(),
      dtFim: z.string().trim().max(30).nullable().optional(),
      descricao: z.string().trim().max(4000).nullable().optional(),
      solido: z.boolean().optional(),
      folgaMin: z.number().int().min(0).max(1440).optional(),
      dtSaida: z.string().trim().max(30).nullable().optional(),
      itemCodigo: z.string().trim().min(1).max(20).nullable().optional(),
    }),
    response: updateResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const bloco = await agendaById(ctx, args.agendaId);
      const set: Record<string, unknown> = {};
      if (args.dtInicio !== undefined) set.dtInicio = args.dtInicio;
      if (args.dtFim !== undefined) set.dtFim = args.dtFim;
      if (args.descricao !== undefined) set.desAgen = args.descricao;
      if (args.solido !== undefined) set.indSolido = args.solido;
      if (args.folgaMin !== undefined) set.numFolgaMin = args.folgaMin;
      if (args.dtSaida !== undefined) set.dtSaida = args.dtSaida;
      if (args.itemCodigo !== undefined) {
        if (args.itemCodigo === null) {
          set.itemId = null;
        } else {
          const item = await itemByCodigo(ctx, bloco.viagId, args.itemCodigo);
          set.itemId = item.itemId;
        }
      }
      if (Object.keys(set).length === 0) {
        throw new Error("Nada para atualizar no bloco da agenda.");
      }
      const now = nowIso();
      set.dtAtualizacao = now;
      await db
        .update(schema.viagAgenda)
        .set(set)
        .where(eq(schema.viagAgenda.agenId, args.agendaId));
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now };
    },
  }),

  exportSyncSnapshot: defineAction({
    description:
      "Exporta o snapshot de sincronização deste lado (viagens, cards, agenda, preparação, avaliações, mídias, pedidos, gostos, pessoas, companhias, relatos, permanências e tombstones). SOMENTE com token de edição válido — o snapshot contém dados internos, então nunca sai por ação pública. É o lado Muse da sincronização com a Cloudflare (ver o README de sync do Coruja).",
    request: tokenArgs,
    response: syncSnapshotSchema,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      return buildSnapshot(ctx.db());
    },
  }),

  applySyncSnapshot: defineAction({
    description:
      "Aplica um snapshot de sincronização mesclado neste lado (last-write-wins por registro + tombstones). SOMENTE com token de edição válido. É o lado Muse da sincronização com a Cloudflare: o agente exporta os dois lados, mescla e aplica o resultado aqui e no Worker.",
    request: z.object({
      token: z.string().min(1).max(200),
      snapshot: syncSnapshotSchema,
    }),
    response: applySyncSnapshotResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const { report } = await applySnapshot(ctx.db(), args.snapshot);
      ctx.invalidateQueries();
      return { ok: true as const, report };
    },
  }),

  getSyncStatus: defineAction({
    description:
      "Status da sincronização com a Cloudflare para o botão Sincronizar (só no modo de edição): se a sincronização está ativa, quando foi a última e o que mudou nela. Não dispara nada; sem sincronização configurada, responde active=false e nunca inventa data ou resultado.",
    request: tokenArgs,
    response: syncStatusResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const status = await getSyncStatus(ctx.db());
      return {
        active: status?.active ?? false,
        lastSyncAt: status?.lastSyncAt ?? null,
        lastSyncResult: status?.lastSyncResult ?? null,
        message: statusMessage(status),
      };
    },
  }),

  runSync: defineAction({
    description:
      "Dispara a sincronização com a Cloudflare a partir deste lado (o botão Sincronizar do cabeçalho do modo de edição): busca o export do outro lado, mescla com o estado local (last-write-wins por registro + tombstones) e aplica o resultado nos dois lados. Exige token de edição válido. Enquanto a sincronização não estiver no ar, responde active=false e ran=false sem executar nada — nunca finge que sincronizou. Se o outro lado não responder, responde ran=false com a mensagem do erro e nada é alterado.",
    request: tokenArgs,
    response: runSyncResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const status = await getSyncStatus(db);
      const inactive = (
        message: string,
      ): z.infer<typeof runSyncResponse> => ({
        ok: true as const,
        active: false,
        ran: false,
        lastSyncAt: status?.lastSyncAt ?? null,
        lastSyncResult: status?.lastSyncResult ?? null,
        message,
        details: null,
      });
      if (!status?.active) return inactive(SYNC_INACTIVE_MESSAGE);
      const config = await getSyncConfig(db);
      if (!config) {
        return inactive(
          "Sincronização ainda não configurada — falta o endereço do outro lado e o segredo.",
        );
      }
      const base = config.workerUrl.replace(/\/$/, "");
      try {
        const remoteRes = await fetch(`${base}/sync/export`, {
          headers: { Authorization: `Bearer ${config.syncSecret}` },
        });
        if (!remoteRes.ok) {
          throw new Error(`o outro lado respondeu ${remoteRes.status}`);
        }
        const remoteJson: unknown = await remoteRes.json();
        const remoteParsed = syncSnapshotSchema.safeParse(remoteJson);
        if (!remoteParsed.success) {
          throw new Error("o outro lado devolveu um snapshot inválido");
        }
        const localSnap = await buildSnapshot(db);
        const { snapshot: merged, report } = mergeSnapshots(
          localSnap,
          remoteParsed.data,
        );
        const importRes = await fetch(`${base}/sync/import`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.syncSecret}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(merged),
        });
        if (!importRes.ok) {
          throw new Error(
            `o outro lado respondeu ${importRes.status} ao importar`,
          );
        }
        await applySnapshot(db, merged);
        const summary = summarizeReport(report);
        const now = nowIso();
        await setSyncStatus(db, {
          active: true,
          lastSyncAt: now,
          lastSyncResult: summary,
        });
        ctx.invalidateQueries();
        return {
          ok: true as const,
          active: true,
          ran: true,
          lastSyncAt: now,
          lastSyncResult: summary,
          message: `Sincronização concluída: ${summary}.`,
          details: toSyncDetails(report),
        };
      } catch (err) {
        const reason =
          err instanceof Error ? err.message : "erro desconhecido";
        return {
          ok: true as const,
          active: true,
          ran: false,
          lastSyncAt: status?.lastSyncAt ?? null,
          lastSyncResult: status?.lastSyncResult ?? null,
          message: `Não foi possível sincronizar agora (${reason}). Nada foi alterado — tente de novo ou peça "sincroniza" no chat.`,
          details: null,
        };
      }
    },
  }),

  saveSyncConfig: defineAction({
    description:
      "Guarda a configuração da sincronização (endereço do outro lado + segredo SYNC_SECRET) e testa a conexão com ele. SOMENTE com token de edição válido. O segredo fica só no servidor (tabela viag_config, chave sync-config) e nenhuma ação o devolve — ele nunca aparece no cliente, no snapshot nem em log. Chamado uma única vez pelo agente na ativação e de novo só para trocar o endereço ou girar o segredo.",
    request: z.object({
      token: z.string().min(1).max(200),
      workerUrl: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine(
          (u) => {
            try {
              const parsed = new URL(u);
              return parsed.protocol === "https:" || parsed.protocol === "http:";
            } catch {
              return false;
            }
          },
          { message: "Endereço do outro lado inválido." },
        ),
      syncSecret: z.string().min(16).max(200),
    }),
    response: saveSyncConfigResponse,
    async handler(ctx, args) {
      await requireEdit(ctx, args.token);
      const db = ctx.db();
      const workerUrl = args.workerUrl.replace(/\/$/, "");
      const probe = await probeWorker(workerUrl, args.syncSecret);
      await setSyncConfig(db, {
        workerUrl,
        syncSecret: args.syncSecret,
      });
      const prev = await getSyncStatus(db);
      await setSyncStatus(db, {
        active: probe.ok,
        lastSyncAt: prev?.lastSyncAt ?? null,
        lastSyncResult: prev?.lastSyncResult ?? null,
      });
      return {
        ok: true as const,
        active: probe.ok,
        probeOk: probe.ok,
        message: probe.ok
          ? "Conexão com o outro lado confirmada — sincronização ativa."
          : `Não foi possível falar com o outro lado (HTTP ${probe.status || "sem resposta"}). Configuração salva, mas a sincronização segue inativa — confira o endereço e o segredo.`,
      };
    },
  }),
} satisfies ActionsModule;

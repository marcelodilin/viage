// Sincronização bidirecional do Viage — lado do banco.
//
// - `buildSnapshot(db)`: fotografa o estado sincronizável deste lado.
// - `applySnapshot(db, snapshot)`: mescla o snapshot recebido com o estado
//   local (last-write-wins + tombstones, ver `syncMerge.ts`) e grava o
//   resultado. Idempotente: aplicar o mesmo snapshot duas vezes não muda
//   nada na segunda.
// - `getSyncStatus` / `setSyncStatus` / `getSyncConfig` / `setSyncConfig`:
//   o status da última sincronização e a configuração do Worker vivem na
//   tabela `viag_config` (chaves `sync-status` e `sync-config`).
// - `getConfigValue` / `setConfigValue`: outras chaves de `viag_config`
//   (`monitoramento`, `pedidos-vistos`).
//
// O QUE VIAJA NO SNAPSHOT — e o que NUNCA viaja:
// - Viaja: viagens, cards (itens), agenda, preparação, avaliações, mídias,
//   pedidos, gostos, pessoas, companhias, companhias de item, relatos,
//   permanências e tombstones. Os `id` autoincremento não viajam: as
//   chaves são naturais (ver `syncMerge.ts`).
// - NUNCA viaja: sessões de edição (`viag_sessao_edicao`), a configuração
//   de sync (`sync-config`, que contém o `SYNC_SECRET`) nem o status da
//   última sync (`sync-status`, que é por lado) — nem `monitoramento` e
//   `pedidos-vistos`, que são estado local de cada lado. Tudo isso vive
//   em `viag_config` e fica fora do snapshot por construção (não há
//   coleção de docs no snapshot do Viage).

import { z } from "zod";
import { and, asc, desc, eq, isNull, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "./db";
import * as schema from "./schema";
import {
  agendaKey,
  avaliacaoKey,
  companhiaItemKey,
  companhiaKey,
  gostoKey,
  itemKey,
  mergeSnapshots,
  midiaKey,
  pedidoKey,
  permanenciaKey,
  pessoaKey,
  preparacaoKey,
  relatoKey,
  summarizeReport,
  viagemKey,
  type DeletionKind,
  type DeletionSync,
  type SyncReport,
  type SyncSnapshot,
} from "./syncMerge";

export { summarizeReport };
export type { SyncReport, SyncSnapshot };

export const SYNC_STATUS_CONFIG_KEY = "sync-status";
export const SYNC_CONFIG_CONFIG_KEY = "sync-config";
export const MONITORING_CONFIG_KEY = "monitoramento";
export const SEEN_REQUESTS_CONFIG_KEY = "pedidos-vistos";

// ---------------------------------------------------------------------------
// Esquemas Zod do snapshot (a validação de `POST /sync/import` e das ações
// `exportSyncSnapshot` / `applySyncSnapshot` usa estes mesmos esquemas).
// ---------------------------------------------------------------------------
const isoSchema = z.string().refine((s) => !Number.isNaN(Date.parse(s)), {
  message: "Data inválida.",
});
const nullableString = z.string().nullable();
const nullableNumber = z.number().nullable();

export const syncSnapshotSchema = z.object({
  version: z.literal(1),
  exportedAt: isoSchema,
  viagens: z.array(
    z.object({
      codigo: z.string(),
      nome: z.string(),
      descricao: nullableString,
      tipo: z.string(),
      local: z.string(),
      dtInicio: z.string(),
      dtFim: z.string(),
      transporte: z.string(),
      participantes: nullableString,
      principalCodigo: nullableString,
      baseCodigo: nullableString,
      ativo: z.boolean(),
      updatedAt: isoSchema,
    }),
  ),
  itens: z.array(
    z.object({
      viagemCodigo: z.string(),
      codigo: z.string(),
      tipo: z.string(),
      nome: z.string(),
      descricao: nullableString,
      endereco: nullableString,
      horarios: nullableString,
      precos: nullableString,
      reserva: nullableString,
      status: z.string(),
      jaFui: z.boolean(),
      classico: z.boolean(),
      urlOficial: nullableString,
      urlFonte: nullableString,
      ordem: z.number().int(),
      atributos: nullableString,
      dtVisita: nullableString,
      ativo: z.boolean(),
      updatedAt: isoSchema,
    }),
  ),
  agenda: z.array(
    z.object({
      viagemCodigo: z.string(),
      itemCodigo: nullableString,
      dtInicio: z.string(),
      dtFim: nullableString,
      descricao: nullableString,
      solido: z.boolean(),
      folgaMin: z.number().int(),
      dtSaida: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  preparacao: z.array(
    z.object({
      viagemCodigo: z.string(),
      itemCodigo: nullableString,
      codigo: z.string(),
      descricao: z.string(),
      feito: z.boolean(),
      dtLimite: nullableString,
      tarefador: z.boolean(),
      codTarefador: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  avaliacoes: z.array(
    z.object({
      viagemCodigo: z.string(),
      itemCodigo: z.string(),
      estrelas: nullableNumber,
      cifroes: nullableNumber,
      valorPago: nullableNumber,
      destaque: nullableString,
      comentario: nullableString,
      dtAvaliacao: z.string(),
      updatedAt: isoSchema,
    }),
  ),
  midias: z.array(
    z.object({
      viagemCodigo: nullableString,
      itemCodigo: nullableString,
      tipo: z.string(),
      arquivo: z.string(),
      caminho: z.string(),
      urlOrigem: nullableString,
      descricao: nullableString,
      ordem: z.number().int(),
      updatedAt: isoSchema,
    }),
  ),
  pedidos: z.array(
    z.object({
      viagemCodigo: nullableString,
      pedido: z.string(),
      origem: z.string(),
      status: z.string(),
      dtPedido: z.string(),
      dtAplicacao: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  gostos: z.array(
    z.object({
      gosto: z.string(),
      escopo: z.string(),
      local: nullableString,
      viagemCodigo: nullableString,
      ativo: z.boolean(),
      updatedAt: isoSchema,
    }),
  ),
  pessoas: z.array(
    z.object({
      nome: z.string(),
      apelido: nullableString,
      relacao: z.string(),
      desRelacao: nullableString,
      obs: nullableString,
      ativo: z.boolean(),
      updatedAt: isoSchema,
    }),
  ),
  companhias: z.array(
    z.object({
      viagemCodigo: z.string(),
      pessoaNome: z.string(),
      papel: z.string(),
      obs: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  companhiasItens: z.array(
    z.object({
      viagemCodigo: z.string(),
      pessoaNome: z.string(),
      itemCodigo: z.string(),
      momento: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  relatos: z.array(
    z.object({
      viagemCodigo: z.string(),
      itemCodigo: nullableString,
      tipo: z.string(),
      relato: z.string(),
      dtRelato: nullableString,
      updatedAt: isoSchema,
    }),
  ),
  permanencias: z.array(
    z.object({
      viagemCodigo: z.string(),
      itemCodigo: nullableString,
      local: nullableString,
      lat: nullableNumber,
      lon: nullableNumber,
      dtChegada: z.string(),
      dtSaida: nullableString,
      minutos: nullableNumber,
      confirmado: z.boolean(),
      base: z.boolean(),
      updatedAt: isoSchema,
    }),
  ),
  deletions: z.array(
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
      deletedAt: isoSchema,
    }),
  ),
});

export type SyncStatus = {
  active: boolean;
  lastSyncAt: string | null;
  lastSyncResult: string | null;
};

export type SyncConfig = {
  workerUrl: string;
  syncSecret: string;
};

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function readConfig(
  db: Db,
  key: string,
): Promise<string | null> {
  const rows = await db
    .select()
    .from(schema.viagConfig)
    .where(eq(schema.viagConfig.codConfig, key))
    .limit(1);
  return rows[0]?.desConteudo ?? null;
}

export async function writeConfig(
  db: Db,
  key: string,
  content: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(schema.viagConfig)
    .values({ codConfig: key, desConteudo: content, dtAtualizacao: now })
    .onConflictDoUpdate({
      target: schema.viagConfig.codConfig,
      set: { desConteudo: content, dtAtualizacao: now },
    });
}

export async function getConfigValue<T>(
  db: Db,
  key: string,
  fallback: T,
): Promise<T> {
  const raw = await readConfig(db, key);
  if (!raw) return fallback;
  return parseJson<T>(raw, fallback);
}

export async function setConfigValue(
  db: Db,
  key: string,
  value: unknown,
): Promise<void> {
  await writeConfig(db, key, JSON.stringify(value));
}

export async function getSyncStatus(db: Db): Promise<SyncStatus | null> {
  const raw = await readConfig(db, SYNC_STATUS_CONFIG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncStatus>;
    if (typeof parsed.active !== "boolean") return null;
    return {
      active: parsed.active,
      lastSyncAt: typeof parsed.lastSyncAt === "string" ? parsed.lastSyncAt : null,
      lastSyncResult:
        typeof parsed.lastSyncResult === "string" ? parsed.lastSyncResult : null,
    };
  } catch {
    return null;
  }
}

export async function setSyncStatus(db: Db, status: SyncStatus): Promise<void> {
  await writeConfig(db, SYNC_STATUS_CONFIG_KEY, JSON.stringify(status));
}

export async function getSyncConfig(db: Db): Promise<SyncConfig | null> {
  const raw = await readConfig(db, SYNC_CONFIG_CONFIG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncConfig>;
    if (
      typeof parsed.workerUrl !== "string" ||
      typeof parsed.syncSecret !== "string"
    ) {
      return null;
    }
    return { workerUrl: parsed.workerUrl, syncSecret: parsed.syncSecret };
  } catch {
    return null;
  }
}

export async function setSyncConfig(db: Db, config: SyncConfig): Promise<void> {
  await writeConfig(db, SYNC_CONFIG_CONFIG_KEY, JSON.stringify(config));
}

// ---------------------------------------------------------------------------
// Snapshot: fotografia do estado sincronizável deste lado.
// ---------------------------------------------------------------------------
export async function buildSnapshot(db: Db): Promise<SyncSnapshot> {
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
    deletions,
  ] = await Promise.all([
    db.select().from(schema.viagViagem).orderBy(asc(schema.viagViagem.dtInicio)),
    db.select().from(schema.viagItem).orderBy(asc(schema.viagItem.numOrdem)),
    db.select().from(schema.viagAgenda).orderBy(asc(schema.viagAgenda.dtInicio)),
    db.select().from(schema.viagPreparacao).orderBy(asc(schema.viagPreparacao.codPrep)),
    db.select().from(schema.viagAvaliacao),
    db.select().from(schema.viagMidia).orderBy(asc(schema.viagMidia.numOrdem)),
    db.select().from(schema.viagPedido).orderBy(asc(schema.viagPedido.dtPedido)),
    db.select().from(schema.viagGosto),
    db.select().from(schema.viagPessoa).orderBy(asc(schema.viagPessoa.nomCompleto)),
    db.select().from(schema.viagCompanhia),
    db.select().from(schema.viagCompanhiaItem),
    db.select().from(schema.viagRelato),
    db.select().from(schema.viagPermanencia).orderBy(asc(schema.viagPermanencia.dtChegada)),
    db
      .select()
      .from(schema.viagSincronizacaoExclusao)
      .orderBy(asc(schema.viagSincronizacaoExclusao.exclusaoId)),
  ]);

  const viagemCodigoById = new Map(viagens.map((v) => [v.viagId, v.codViag]));
  const itemById = new Map(itens.map((i) => [i.itemId, i]));
  const pessoaNomeById = new Map(pessoas.map((p) => [p.pessId, p.nomCompleto]));
  const companhiaById = new Map(companhias.map((c) => [c.compId, c]));
  const itemCodigo = (itemId: number | null): string | null =>
    itemId === null ? null : (itemById.get(itemId)?.codItem ?? null);
  const viagemCodigoDeItem = (itemId: number): string | null => {
    const item = itemById.get(itemId);
    if (!item) return null;
    return viagemCodigoById.get(item.viagId) ?? null;
  };

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    viagens: viagens.map((v) => ({
      codigo: v.codViag,
      nome: v.nomViag,
      descricao: v.desViag,
      tipo: v.codTipoViag,
      local: v.nomLocal,
      dtInicio: v.dtInicio,
      dtFim: v.dtFim,
      transporte: v.codTransporte,
      participantes: v.listParticipantes,
      principalCodigo:
        v.itemIdPrincipal === null
          ? null
          : (itemById.get(v.itemIdPrincipal)?.codItem ?? null),
      baseCodigo:
        v.itemIdBase === null
          ? null
          : (itemById.get(v.itemIdBase)?.codItem ?? null),
      ativo: v.indAtivo,
      updatedAt: v.dtAtualizacao,
    })),
    itens: itens.map((i) => ({
      viagemCodigo: viagemCodigoById.get(i.viagId) ?? "",
      codigo: i.codItem,
      tipo: i.codTipoItem,
      nome: i.nomItem,
      descricao: i.desItem,
      endereco: i.desEndereco,
      horarios: i.desHorarios,
      precos: i.desPrecos,
      reserva: i.desReserva,
      status: i.codStatus,
      jaFui: i.indJaFui,
      classico: i.indClassico,
      urlOficial: i.urlOficial,
      urlFonte: i.urlFonte,
      ordem: i.numOrdem,
      atributos: i.jsonAtributos,
      dtVisita: i.dtVisita,
      ativo: i.indAtivo,
      updatedAt: i.dtAtualizacao,
    })),
    agenda: agenda.map((a) => ({
      viagemCodigo: viagemCodigoById.get(a.viagId) ?? "",
      itemCodigo: itemCodigo(a.itemId),
      dtInicio: a.dtInicio,
      dtFim: a.dtFim,
      descricao: a.desAgen,
      solido: a.indSolido,
      folgaMin: a.numFolgaMin,
      dtSaida: a.dtSaida,
      updatedAt: a.dtAtualizacao,
    })),
    preparacao: preparacao.map((p) => ({
      viagemCodigo: viagemCodigoById.get(p.viagId) ?? "",
      itemCodigo: itemCodigo(p.itemId),
      codigo: p.codPrep,
      descricao: p.desPrep,
      feito: p.indFeito,
      dtLimite: p.dtLimite,
      tarefador: p.indTarefador,
      codTarefador: p.codTarefador,
      updatedAt: p.dtAtualizacao,
    })),
    avaliacoes: avaliacoes.map((a) => ({
      viagemCodigo: viagemCodigoDeItem(a.itemId) ?? "",
      itemCodigo: itemById.get(a.itemId)?.codItem ?? "",
      estrelas: a.numEstrelas,
      cifroes: a.numCifroes,
      valorPago: a.valPago,
      destaque: a.desDestaque,
      comentario: a.desComentario,
      dtAvaliacao: a.dtAvaliacao,
      updatedAt: a.dtAtualizacao,
    })),
    midias: midias.map((m) => ({
      viagemCodigo:
        m.viagId === null ? null : (viagemCodigoById.get(m.viagId) ?? null),
      itemCodigo: itemCodigo(m.itemId),
      tipo: m.codTipoMidia,
      arquivo: m.nomArquivo,
      caminho: m.arqCaminho,
      urlOrigem: m.urlOrigem,
      descricao: m.desMidia,
      ordem: m.numOrdem,
      updatedAt: m.dtCriacao,
    })),
    pedidos: pedidos.map((p) => ({
      viagemCodigo:
        p.viagId === null ? null : (viagemCodigoById.get(p.viagId) ?? null),
      pedido: p.desPedido,
      origem: p.codOrigem,
      status: p.codStatus,
      dtPedido: p.dtPedido,
      dtAplicacao: p.dtAplicacao,
      updatedAt: p.dtAtualizacao,
    })),
    gostos: gostos.map((g) => ({
      gosto: g.desGosto,
      escopo: g.codEscopo,
      local: g.nomLocal,
      viagemCodigo:
        g.viagId === null ? null : (viagemCodigoById.get(g.viagId) ?? null),
      ativo: g.indAtivo,
      updatedAt: g.dtCriacao,
    })),
    pessoas: pessoas.map((p) => ({
      nome: p.nomCompleto,
      apelido: p.nomApelido,
      relacao: p.codRelacao,
      desRelacao: p.desRelacao,
      obs: p.desObs,
      ativo: p.indAtivo,
      updatedAt: p.dtAtualizacao,
    })),
    companhias: companhias.map((c) => ({
      viagemCodigo: viagemCodigoById.get(c.viagId) ?? "",
      pessoaNome: pessoaNomeById.get(c.pessId) ?? "",
      papel: c.codPapel,
      obs: c.desObs,
      updatedAt: c.dtAtualizacao,
    })),
    companhiasItens: companhiasItens.map((ci) => {
      const comp = companhiaById.get(ci.compId);
      return {
        viagemCodigo: comp ? (viagemCodigoById.get(comp.viagId) ?? "") : "",
        pessoaNome: comp ? (pessoaNomeById.get(comp.pessId) ?? "") : "",
        itemCodigo: itemById.get(ci.itemId)?.codItem ?? "",
        momento: ci.desMomento,
        updatedAt: ci.dtCriacao,
      };
    }),
    relatos: relatos.map((r) => ({
      viagemCodigo: viagemCodigoById.get(r.viagId) ?? "",
      itemCodigo: itemCodigo(r.itemId),
      tipo: r.codTipoRelato,
      relato: r.desRelato,
      dtRelato: r.dtRelato,
      updatedAt: r.dtAtualizacao,
    })),
    permanencias: permanencias.map((p) => ({
      viagemCodigo: viagemCodigoById.get(p.viagId) ?? "",
      itemCodigo: itemCodigo(p.itemId),
      local: p.nomLocal,
      lat: p.numLat,
      lon: p.numLon,
      dtChegada: p.dtChegada,
      dtSaida: p.dtSaida,
      minutos: p.numMinutos,
      confirmado: p.indConfirmado,
      base: p.indBase,
      updatedAt: p.dtAtualizacao,
    })),
    deletions: deletions.map((d) => ({
      kind: d.codTipo as DeletionSync["kind"],
      key: d.codChave,
      deletedAt: d.dtExclusao,
    })),
  };
}

// ---------------------------------------------------------------------------
// Aplicação: mescla o snapshot recebido com o estado local e grava o
// resultado. Só escreve um registro quando a versão mesclada é mais
// recente que a local (ou quando o local não existe); tombstones apagam o
// registro local e ficam guardados para as próximas sincronizações.
// ---------------------------------------------------------------------------

type IdMaps = {
  viagemIdByCodigo: Map<string, number>;
  itemIdByKey: Map<string, number>;
  itemByKey: Map<
    string,
    { itemId: number; viagId: number; codItem: string }
  >;
  pessoaIdByNome: Map<string, number>;
  companhiaIdByKey: Map<string, number>;
};

async function loadIdMaps(db: Db): Promise<IdMaps> {
  const [viagens, itens, pessoas, companhias] = await Promise.all([
    db.select({ id: schema.viagViagem.viagId, codigo: schema.viagViagem.codViag }).from(schema.viagViagem),
    db
      .select({ itemId: schema.viagItem.itemId, viagId: schema.viagItem.viagId, codItem: schema.viagItem.codItem })
      .from(schema.viagItem),
    db
      .select({ id: schema.viagPessoa.pessId, nome: schema.viagPessoa.nomCompleto })
      .from(schema.viagPessoa),
    db
      .select({ id: schema.viagCompanhia.compId, viagId: schema.viagCompanhia.viagId, pessId: schema.viagCompanhia.pessId })
      .from(schema.viagCompanhia),
  ]);
  const viagemIdByCodigo = new Map(viagens.map((v) => [v.codigo, v.id]));
  const viagemCodigoById = new Map(viagens.map((v) => [v.id, v.codigo]));
  const pessoaNomeById = new Map(pessoas.map((p) => [p.id, p.nome]));
  const itemIdByKey = new Map<string, number>();
  const itemByKey = new Map<string, { itemId: number; viagId: number; codItem: string }>();
  for (const i of itens) {
    const codigo = viagemCodigoById.get(i.viagId);
    if (!codigo) continue;
    const key = itemKey(codigo, i.codItem);
    itemIdByKey.set(key, i.itemId);
    itemByKey.set(key, i);
  }
  const pessoaIdByNome = new Map(pessoas.map((p) => [p.nome, p.id]));
  const companhiaIdByKey = new Map<string, number>();
  for (const c of companhias) {
    const codigo = viagemCodigoById.get(c.viagId);
    const nome = pessoaNomeById.get(c.pessId);
    if (!codigo || !nome) continue;
    companhiaIdByKey.set(companhiaKey(codigo, nome), c.id);
  }
  return { viagemIdByCodigo, itemIdByKey, itemByKey, pessoaIdByNome, companhiaIdByKey };
}

function ms(iso: string): number {
  return Date.parse(iso);
}

/**
 * Comparação de igualdade que trata NULL como valor (`coluna IS NULL`),
 * porque `eq(coluna, null)` gera `coluna = NULL` — que nunca é
 * verdadeiro em SQL. Vários campos de ligação (`item_id`, `viag_id`,
 * `dt_relato`...) são anuláveis e participam das chaves naturais.
 */
function eqOrNull(col: AnySQLiteColumn, value: string | number | null): SQL {
  return value === null ? isNull(col) : eq(col, value);
}

/** Devolve true quando a versão mesclada deve ser escrita por cima da local. */
function shouldWrite(localUpdatedAt: string | undefined, mergedUpdatedAt: string): boolean {
  if (localUpdatedAt === undefined) return true;
  return ms(mergedUpdatedAt) > ms(localUpdatedAt);
}

export async function applySnapshot(
  db: Db,
  incoming: SyncSnapshot,
): Promise<{ report: SyncReport }> {
  const parsed = syncSnapshotSchema.safeParse(incoming);
  if (!parsed.success) {
    throw new Error("Snapshot de sincronização inválido.");
  }
  const local = await buildSnapshot(db);
  const { snapshot: merged, report } = mergeSnapshots(local, parsed.data);

  const localViagem = new Map(local.viagens.map((v) => [viagemKey(v.codigo), v]));
  const localItem = new Map(local.itens.map((i) => [itemKey(i.viagemCodigo, i.codigo), i]));
  const localAgenda = new Map(
    local.agenda.map((a) => [agendaKey(a.viagemCodigo, a.itemCodigo, a.dtInicio), a]),
  );
  const localPrep = new Map(
    local.preparacao.map((p) => [preparacaoKey(p.viagemCodigo, p.codigo), p]),
  );
  const localAval = new Map(
    local.avaliacoes.map((a) => [avaliacaoKey(a.viagemCodigo, a.itemCodigo), a]),
  );
  const localMidia = new Map(
    local.midias.map((m) => [midiaKey(m.viagemCodigo, m.itemCodigo, m.tipo, m.arquivo), m]),
  );
  const localPedido = new Map(
    local.pedidos.map((p) => [pedidoKey(p.viagemCodigo, p.dtPedido), p]),
  );
  const localGosto = new Map(
    local.gostos.map((g) => [gostoKey(g.gosto, g.escopo, g.local, g.viagemCodigo), g]),
  );
  const localPessoa = new Map(local.pessoas.map((p) => [pessoaKey(p.nome), p]));
  const localComp = new Map(
    local.companhias.map((c) => [companhiaKey(c.viagemCodigo, c.pessoaNome), c]),
  );
  const localCompItem = new Map(
    local.companhiasItens.map((c) => [
      companhiaItemKey(c.viagemCodigo, c.pessoaNome, c.itemCodigo),
      c,
    ]),
  );
  const localRelato = new Map(
    local.relatos.map((r) => [relatoKey(r.viagemCodigo, r.itemCodigo, r.tipo, r.dtRelato), r]),
  );
  const localPerm = new Map(
    local.permanencias.map((p) => [permanenciaKey(p.viagemCodigo, p.dtChegada), p]),
  );

  let maps = await loadIdMaps(db);

  // Viagens primeiro (sem os ponteiros principal/base — os cards ainda não
  // foram aplicados; os ponteiros são preenchidos no segundo passo).
  for (const v of merged.viagens) {
    const prev = localViagem.get(viagemKey(v.codigo));
    if (!shouldWrite(prev?.updatedAt, v.updatedAt)) continue;
    const existingId = maps.viagemIdByCodigo.get(v.codigo);
    if (existingId === undefined) {
      const inserted = await db
        .insert(schema.viagViagem)
        .values({
          codViag: v.codigo,
          nomViag: v.nome,
          desViag: v.descricao,
          codTipoViag: v.tipo,
          nomLocal: v.local,
          dtInicio: v.dtInicio,
          dtFim: v.dtFim,
          codTransporte: v.transporte,
          listParticipantes: v.participantes,
          itemIdPrincipal: null,
          itemIdBase: null,
          indAtivo: v.ativo,
          dtAtualizacao: v.updatedAt,
        })
        .returning({ id: schema.viagViagem.viagId });
      if (inserted[0]) maps.viagemIdByCodigo.set(v.codigo, inserted[0].id);
    } else {
      await db
        .update(schema.viagViagem)
        .set({
          nomViag: v.nome,
          desViag: v.descricao,
          codTipoViag: v.tipo,
          nomLocal: v.local,
          dtInicio: v.dtInicio,
          dtFim: v.dtFim,
          codTransporte: v.transporte,
          listParticipantes: v.participantes,
          indAtivo: v.ativo,
          dtAtualizacao: v.updatedAt,
        })
        .where(eq(schema.viagViagem.viagId, existingId));
    }
  }

  // Pessoas (as companhias precisam delas).
  for (const p of merged.pessoas) {
    const prev = localPessoa.get(pessoaKey(p.nome));
    if (!shouldWrite(prev?.updatedAt, p.updatedAt)) continue;
    const existingId = maps.pessoaIdByNome.get(p.nome);
    if (existingId === undefined) {
      const inserted = await db
        .insert(schema.viagPessoa)
        .values({
          nomCompleto: p.nome,
          nomApelido: p.apelido,
          codRelacao: p.relacao,
          desRelacao: p.desRelacao,
          desObs: p.obs,
          indAtivo: p.ativo,
          dtAtualizacao: p.updatedAt,
        })
        .returning({ id: schema.viagPessoa.pessId });
      if (inserted[0]) maps.pessoaIdByNome.set(p.nome, inserted[0].id);
    } else {
      await db
        .update(schema.viagPessoa)
        .set({
          nomApelido: p.apelido,
          codRelacao: p.relacao,
          desRelacao: p.desRelacao,
          desObs: p.obs,
          indAtivo: p.ativo,
          dtAtualizacao: p.updatedAt,
        })
        .where(eq(schema.viagPessoa.pessId, existingId));
    }
  }

  // Cards (itens).
  for (const i of merged.itens) {
    const prev = localItem.get(itemKey(i.viagemCodigo, i.codigo));
    if (!shouldWrite(prev?.updatedAt, i.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(i.viagemCodigo);
    if (viagId === undefined) continue; // viagem ausente — o tombstone dela resolve.
    const key = itemKey(i.viagemCodigo, i.codigo);
    const existingId = maps.itemIdByKey.get(key);
    if (existingId === undefined) {
      const inserted = await db
        .insert(schema.viagItem)
        .values({
          viagId,
          codItem: i.codigo,
          codTipoItem: i.tipo,
          nomItem: i.nome,
          desItem: i.descricao,
          desEndereco: i.endereco,
          desHorarios: i.horarios,
          desPrecos: i.precos,
          desReserva: i.reserva,
          codStatus: i.status,
          indJaFui: i.jaFui,
          indClassico: i.classico,
          urlOficial: i.urlOficial,
          urlFonte: i.urlFonte,
          numOrdem: i.ordem,
          jsonAtributos: i.atributos,
          dtVisita: i.dtVisita,
          indAtivo: i.ativo,
          dtAtualizacao: i.updatedAt,
        })
        .returning({ id: schema.viagItem.itemId });
      if (inserted[0]) {
        maps.itemIdByKey.set(key, inserted[0].id);
        maps.itemByKey.set(key, { itemId: inserted[0].id, viagId, codItem: i.codigo });
      }
    } else {
      await db
        .update(schema.viagItem)
        .set({
          codTipoItem: i.tipo,
          nomItem: i.nome,
          desItem: i.descricao,
          desEndereco: i.endereco,
          desHorarios: i.horarios,
          desPrecos: i.precos,
          desReserva: i.reserva,
          codStatus: i.status,
          indJaFui: i.jaFui,
          indClassico: i.classico,
          urlOficial: i.urlOficial,
          urlFonte: i.urlFonte,
          numOrdem: i.ordem,
          jsonAtributos: i.atributos,
          dtVisita: i.dtVisita,
          indAtivo: i.ativo,
          dtAtualizacao: i.updatedAt,
        })
        .where(eq(schema.viagItem.itemId, existingId));
    }
  }

  // Ponteiros principal/base das viagens (só quando o card existe aqui;
  // senão o ponteiro local é preservado).
  maps = await loadIdMaps(db);
  for (const v of merged.viagens) {
    const viagId = maps.viagemIdByCodigo.get(v.codigo);
    if (viagId === undefined) continue;
    const set: { itemIdPrincipal?: number | null; itemIdBase?: number | null } = {};
    if (v.principalCodigo !== null) {
      const pid = maps.itemIdByKey.get(itemKey(v.codigo, v.principalCodigo));
      if (pid !== undefined) set.itemIdPrincipal = pid;
    }
    if (v.baseCodigo !== null) {
      const bid = maps.itemIdByKey.get(itemKey(v.codigo, v.baseCodigo));
      if (bid !== undefined) set.itemIdBase = bid;
    }
    if (Object.keys(set).length > 0) {
      await db
        .update(schema.viagViagem)
        .set(set)
        .where(eq(schema.viagViagem.viagId, viagId));
    }
  }

  const resolveItemId = (
    viagemCodigo: string,
    itemCodigo: string | null,
  ): number | null | undefined => {
    if (itemCodigo === null) return null;
    return maps.itemIdByKey.get(itemKey(viagemCodigo, itemCodigo));
  };

  // Agenda.
  for (const a of merged.agenda) {
    const prev = localAgenda.get(agendaKey(a.viagemCodigo, a.itemCodigo, a.dtInicio));
    if (!shouldWrite(prev?.updatedAt, a.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(a.viagemCodigo);
    if (viagId === undefined) continue;
    const itemId = resolveItemId(a.viagemCodigo, a.itemCodigo);
    if (itemId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagAgenda.agenId })
      .from(schema.viagAgenda)
      .where(
        and(
          eq(schema.viagAgenda.viagId, viagId),
          eqOrNull(schema.viagAgenda.itemId, itemId),
          eq(schema.viagAgenda.dtInicio, a.dtInicio),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagAgenda)
        .set({
          itemId,
          dtFim: a.dtFim,
          desAgen: a.descricao,
          indSolido: a.solido,
          numFolgaMin: a.folgaMin,
          dtSaida: a.dtSaida,
          dtAtualizacao: a.updatedAt,
        })
        .where(eq(schema.viagAgenda.agenId, existing[0].id));
    } else {
      await db.insert(schema.viagAgenda).values({
        viagId,
        itemId,
        dtInicio: a.dtInicio,
        dtFim: a.dtFim,
        desAgen: a.descricao,
        indSolido: a.solido,
        numFolgaMin: a.folgaMin,
        dtSaida: a.dtSaida,
        dtAtualizacao: a.updatedAt,
      });
    }
  }

  // Preparação.
  for (const p of merged.preparacao) {
    const prev = localPrep.get(preparacaoKey(p.viagemCodigo, p.codigo));
    if (!shouldWrite(prev?.updatedAt, p.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(p.viagemCodigo);
    if (viagId === undefined) continue;
    const itemId = resolveItemId(p.viagemCodigo, p.itemCodigo);
    if (itemId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagPreparacao.prepId })
      .from(schema.viagPreparacao)
      .where(
        and(
          eq(schema.viagPreparacao.viagId, viagId),
          eq(schema.viagPreparacao.codPrep, p.codigo),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagPreparacao)
        .set({
          itemId,
          desPrep: p.descricao,
          indFeito: p.feito,
          dtLimite: p.dtLimite,
          indTarefador: p.tarefador,
          codTarefador: p.codTarefador,
          dtAtualizacao: p.updatedAt,
        })
        .where(eq(schema.viagPreparacao.prepId, existing[0].id));
    } else {
      await db.insert(schema.viagPreparacao).values({
        viagId,
        itemId,
        codPrep: p.codigo,
        desPrep: p.descricao,
        indFeito: p.feito,
        dtLimite: p.dtLimite,
        indTarefador: p.tarefador,
        codTarefador: p.codTarefador,
        dtAtualizacao: p.updatedAt,
      });
    }
  }

  // Avaliações: uma por card (a mais recente, quando houver mais de uma).
  for (const a of merged.avaliacoes) {
    const prev = localAval.get(avaliacaoKey(a.viagemCodigo, a.itemCodigo));
    if (!shouldWrite(prev?.updatedAt, a.updatedAt)) continue;
    const itemId = resolveItemId(a.viagemCodigo, a.itemCodigo);
    if (itemId === undefined || itemId === null) continue;
    const existing = await db
      .select({ id: schema.viagAvaliacao.avalId })
      .from(schema.viagAvaliacao)
      .where(eq(schema.viagAvaliacao.itemId, itemId))
      .orderBy(desc(schema.viagAvaliacao.avalId))
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagAvaliacao)
        .set({
          numEstrelas: a.estrelas,
          numCifroes: a.cifroes,
          valPago: a.valorPago,
          desDestaque: a.destaque,
          desComentario: a.comentario,
          dtAvaliacao: a.dtAvaliacao,
          dtAtualizacao: a.updatedAt,
        })
        .where(eq(schema.viagAvaliacao.avalId, existing[0].id));
    } else {
      await db.insert(schema.viagAvaliacao).values({
        itemId,
        numEstrelas: a.estrelas,
        numCifroes: a.cifroes,
        valPago: a.valorPago,
        desDestaque: a.destaque,
        desComentario: a.comentario,
        dtAvaliacao: a.dtAvaliacao,
        dtAtualizacao: a.updatedAt,
      });
    }
  }

  // Mídias.
  for (const m of merged.midias) {
    const prev = localMidia.get(
      midiaKey(m.viagemCodigo, m.itemCodigo, m.tipo, m.arquivo),
    );
    if (!shouldWrite(prev?.updatedAt, m.updatedAt)) continue;
    const viagId =
      m.viagemCodigo === null
        ? null
        : maps.viagemIdByCodigo.get(m.viagemCodigo);
    if (viagId === undefined) continue;
    const itemId =
      m.itemCodigo === null
        ? null
        : m.viagemCodigo === null
          ? undefined
          : resolveItemId(m.viagemCodigo, m.itemCodigo);
    if (itemId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagMidia.midiId })
      .from(schema.viagMidia)
      .where(
        and(
          eqOrNull(schema.viagMidia.viagId, viagId),
          eqOrNull(schema.viagMidia.itemId, itemId),
          eq(schema.viagMidia.codTipoMidia, m.tipo),
          eq(schema.viagMidia.nomArquivo, m.arquivo),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagMidia)
        .set({
          arqCaminho: m.caminho,
          urlOrigem: m.urlOrigem,
          desMidia: m.descricao,
          numOrdem: m.ordem,
        })
        .where(eq(schema.viagMidia.midiId, existing[0].id));
    } else {
      await db.insert(schema.viagMidia).values({
        viagId,
        itemId,
        codTipoMidia: m.tipo,
        nomArquivo: m.arquivo,
        arqCaminho: m.caminho,
        urlOrigem: m.urlOrigem,
        desMidia: m.descricao,
        numOrdem: m.ordem,
      });
    }
  }

  // Pedidos.
  for (const p of merged.pedidos) {
    const prev = localPedido.get(pedidoKey(p.viagemCodigo, p.dtPedido));
    if (!shouldWrite(prev?.updatedAt, p.updatedAt)) continue;
    const viagId =
      p.viagemCodigo === null
        ? null
        : maps.viagemIdByCodigo.get(p.viagemCodigo);
    if (viagId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagPedido.pediId })
      .from(schema.viagPedido)
      .where(
        and(
          eqOrNull(schema.viagPedido.viagId, viagId),
          eq(schema.viagPedido.dtPedido, p.dtPedido),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagPedido)
        .set({
          desPedido: p.pedido,
          codOrigem: p.origem,
          codStatus: p.status,
          dtAplicacao: p.dtAplicacao,
          dtAtualizacao: p.updatedAt,
        })
        .where(eq(schema.viagPedido.pediId, existing[0].id));
    } else {
      await db.insert(schema.viagPedido).values({
        viagId,
        desPedido: p.pedido,
        codOrigem: p.origem,
        codStatus: p.status,
        dtPedido: p.dtPedido,
        dtAplicacao: p.dtAplicacao,
        dtAtualizacao: p.updatedAt,
      });
    }
  }

  // Gostos.
  for (const g of merged.gostos) {
    const prev = localGosto.get(
      gostoKey(g.gosto, g.escopo, g.local, g.viagemCodigo),
    );
    if (!shouldWrite(prev?.updatedAt, g.updatedAt)) continue;
    const viagId =
      g.viagemCodigo === null
        ? null
        : maps.viagemIdByCodigo.get(g.viagemCodigo);
    if (viagId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagGosto.gostId })
      .from(schema.viagGosto)
      .where(
        and(
          eq(schema.viagGosto.desGosto, g.gosto),
          eq(schema.viagGosto.codEscopo, g.escopo),
          eqOrNull(schema.viagGosto.nomLocal, g.local),
          eqOrNull(schema.viagGosto.viagId, viagId),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagGosto)
        .set({ indAtivo: g.ativo })
        .where(eq(schema.viagGosto.gostId, existing[0].id));
    } else {
      await db.insert(schema.viagGosto).values({
        desGosto: g.gosto,
        codEscopo: g.escopo,
        nomLocal: g.local,
        viagId,
        indAtivo: g.ativo,
      });
    }
  }

  // Companhias.
  for (const c of merged.companhias) {
    const prev = localComp.get(companhiaKey(c.viagemCodigo, c.pessoaNome));
    if (!shouldWrite(prev?.updatedAt, c.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(c.viagemCodigo);
    const pessId = maps.pessoaIdByNome.get(c.pessoaNome);
    if (viagId === undefined || pessId === undefined) continue;
    const existingId = maps.companhiaIdByKey.get(
      companhiaKey(c.viagemCodigo, c.pessoaNome),
    );
    if (existingId === undefined) {
      const inserted = await db
        .insert(schema.viagCompanhia)
        .values({
          viagId,
          pessId,
          codPapel: c.papel,
          desObs: c.obs,
          dtAtualizacao: c.updatedAt,
        })
        .returning({ id: schema.viagCompanhia.compId });
      if (inserted[0]) {
        maps.companhiaIdByKey.set(
          companhiaKey(c.viagemCodigo, c.pessoaNome),
          inserted[0].id,
        );
      }
    } else {
      await db
        .update(schema.viagCompanhia)
        .set({ codPapel: c.papel, desObs: c.obs, dtAtualizacao: c.updatedAt })
        .where(eq(schema.viagCompanhia.compId, existingId));
    }
  }

  // Companhias de item.
  for (const ci of merged.companhiasItens) {
    const prev = localCompItem.get(
      companhiaItemKey(ci.viagemCodigo, ci.pessoaNome, ci.itemCodigo),
    );
    if (!shouldWrite(prev?.updatedAt, ci.updatedAt)) continue;
    const compId = maps.companhiaIdByKey.get(
      companhiaKey(ci.viagemCodigo, ci.pessoaNome),
    );
    const itemId = resolveItemId(ci.viagemCodigo, ci.itemCodigo);
    if (compId === undefined || itemId === undefined || itemId === null) continue;
    const existing = await db
      .select({ id: schema.viagCompanhiaItem.cmitId })
      .from(schema.viagCompanhiaItem)
      .where(
        and(
          eq(schema.viagCompanhiaItem.compId, compId),
          eq(schema.viagCompanhiaItem.itemId, itemId),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagCompanhiaItem)
        .set({ desMomento: ci.momento })
        .where(eq(schema.viagCompanhiaItem.cmitId, existing[0].id));
    } else {
      await db.insert(schema.viagCompanhiaItem).values({
        compId,
        itemId,
        desMomento: ci.momento,
      });
    }
  }

  // Relatos.
  for (const r of merged.relatos) {
    const prev = localRelato.get(
      relatoKey(r.viagemCodigo, r.itemCodigo, r.tipo, r.dtRelato),
    );
    if (!shouldWrite(prev?.updatedAt, r.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(r.viagemCodigo);
    if (viagId === undefined) continue;
    const itemId = resolveItemId(r.viagemCodigo, r.itemCodigo);
    if (itemId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagRelato.relaId })
      .from(schema.viagRelato)
      .where(
        and(
          eq(schema.viagRelato.viagId, viagId),
          eqOrNull(schema.viagRelato.itemId, itemId),
          eq(schema.viagRelato.codTipoRelato, r.tipo),
          eqOrNull(schema.viagRelato.dtRelato, r.dtRelato),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagRelato)
        .set({
          desRelato: r.relato,
          dtAtualizacao: r.updatedAt,
        })
        .where(eq(schema.viagRelato.relaId, existing[0].id));
    } else {
      await db.insert(schema.viagRelato).values({
        viagId,
        itemId,
        codTipoRelato: r.tipo,
        desRelato: r.relato,
        dtRelato: r.dtRelato,
        dtAtualizacao: r.updatedAt,
      });
    }
  }

  // Permanências.
  for (const p of merged.permanencias) {
    const prev = localPerm.get(permanenciaKey(p.viagemCodigo, p.dtChegada));
    if (!shouldWrite(prev?.updatedAt, p.updatedAt)) continue;
    const viagId = maps.viagemIdByCodigo.get(p.viagemCodigo);
    if (viagId === undefined) continue;
    const itemId = resolveItemId(p.viagemCodigo, p.itemCodigo);
    if (itemId === undefined) continue;
    const existing = await db
      .select({ id: schema.viagPermanencia.permId })
      .from(schema.viagPermanencia)
      .where(
        and(
          eq(schema.viagPermanencia.viagId, viagId),
          eq(schema.viagPermanencia.dtChegada, p.dtChegada),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.viagPermanencia)
        .set({
          itemId,
          nomLocal: p.local,
          numLat: p.lat,
          numLon: p.lon,
          dtSaida: p.dtSaida,
          numMinutos: p.minutos,
          indConfirmado: p.confirmado,
          indBase: p.base,
          dtAtualizacao: p.updatedAt,
        })
        .where(eq(schema.viagPermanencia.permId, existing[0].id));
    } else {
      await db.insert(schema.viagPermanencia).values({
        viagId,
        itemId,
        nomLocal: p.local,
        numLat: p.lat,
        numLon: p.lon,
        dtChegada: p.dtChegada,
        dtSaida: p.dtSaida,
        numMinutos: p.minutos,
        indConfirmado: p.confirmado,
        indBase: p.base,
        dtAtualizacao: p.updatedAt,
      });
    }
  }

  // Tombstones: apagam o registro local (com cascata) e ficam guardados.
  maps = await loadIdMaps(db);
  for (const d of merged.deletions) {
    await applyDeletion(db, maps, d.kind, d.key);
    await db
      .insert(schema.viagSincronizacaoExclusao)
      .values({
        codTipo: d.kind,
        codChave: d.key,
        dtExclusao: d.deletedAt,
      })
      .onConflictDoUpdate({
        target: [
          schema.viagSincronizacaoExclusao.codTipo,
          schema.viagSincronizacaoExclusao.codChave,
        ],
        set: { dtExclusao: d.deletedAt },
      });
  }
  // Remove tombstones que o merge descartou como obsoletos.
  const mergedTombKeys = new Set(
    merged.deletions.map((d) => `${d.kind}:${d.key}`),
  );
  const localTombs = await db.select().from(schema.viagSincronizacaoExclusao);
  for (const t of localTombs) {
    if (!mergedTombKeys.has(`${t.codTipo}:${t.codChave}`)) {
      await db
        .delete(schema.viagSincronizacaoExclusao)
        .where(eq(schema.viagSincronizacaoExclusao.exclusaoId, t.exclusaoId));
    }
  }

  return { report };
}

/** Apaga o registro de um tombstone, com cascata nos filhos. */
async function applyDeletion(
  db: Db,
  maps: IdMaps,
  kind: DeletionKind,
  key: string,
): Promise<void> {
  const split = (n: number): string[] => {
    const parts = key.split(":");
    return parts.slice(0, n).concat([parts.slice(n).join(":")]);
  };
  if (kind === "viagem") {
    const viagId = maps.viagemIdByCodigo.get(key);
    if (viagId === undefined) return;
    await deleteViagemChildren(db, viagId);
    await db.delete(schema.viagViagem).where(eq(schema.viagViagem.viagId, viagId));
    return;
  }
  if (kind === "item") {
    const [viagemCodigo, codigo] = split(1);
    if (!viagemCodigo || !codigo) return;
    const itemId = maps.itemIdByKey.get(itemKey(viagemCodigo, codigo));
    if (itemId === undefined) return;
    await deleteItemChildren(db, itemId);
    await db
      .update(schema.viagViagem)
      .set({ itemIdPrincipal: null })
      .where(eq(schema.viagViagem.itemIdPrincipal, itemId));
    await db
      .update(schema.viagViagem)
      .set({ itemIdBase: null })
      .where(eq(schema.viagViagem.itemIdBase, itemId));
    await db.delete(schema.viagItem).where(eq(schema.viagItem.itemId, itemId));
    return;
  }
  if (kind === "agenda") {
    const [viagemCodigo, itemCodigo, dtInicio] = split(2);
    if (!viagemCodigo || !dtInicio) return;
    const viagId = maps.viagemIdByCodigo.get(viagemCodigo);
    if (viagId === undefined) return;
    const itemId =
      itemCodigo === "-" ? null : maps.itemIdByKey.get(itemKey(viagemCodigo, itemCodigo ?? ""));
    if (itemId === undefined) return;
    await db
      .delete(schema.viagAgenda)
      .where(
        and(
          eq(schema.viagAgenda.viagId, viagId),
          eqOrNull(schema.viagAgenda.itemId, itemId),
          eq(schema.viagAgenda.dtInicio, dtInicio),
        ),
      );
    return;
  }
  if (kind === "preparacao") {
    const [viagemCodigo, codigo] = split(1);
    if (!viagemCodigo || !codigo) return;
    const viagId = maps.viagemIdByCodigo.get(viagemCodigo);
    if (viagId === undefined) return;
    await db
      .delete(schema.viagPreparacao)
      .where(
        and(
          eq(schema.viagPreparacao.viagId, viagId),
          eq(schema.viagPreparacao.codPrep, codigo),
        ),
      );
    return;
  }
  if (kind === "avaliacao") {
    const [viagemCodigo, codigo] = split(1);
    if (!viagemCodigo || !codigo) return;
    const itemId = maps.itemIdByKey.get(itemKey(viagemCodigo, codigo));
    if (itemId === undefined) return;
    await db
      .delete(schema.viagAvaliacao)
      .where(eq(schema.viagAvaliacao.itemId, itemId));
    return;
  }
  if (kind === "midia") {
    const [viagemCodigo, itemCodigo, tipo, arquivo] = split(3);
    if (!tipo || !arquivo) return;
    const viagId =
      viagemCodigo === "-"
        ? null
        : maps.viagemIdByCodigo.get(viagemCodigo ?? "");
    if (viagId === undefined) return;
    const itemId =
      itemCodigo === "-"
        ? null
        : viagemCodigo === "-"
          ? undefined
          : maps.itemIdByKey.get(itemKey(viagemCodigo ?? "", itemCodigo ?? ""));
    if (itemId === undefined) return;
    await db
      .delete(schema.viagMidia)
      .where(
        and(
          eqOrNull(schema.viagMidia.viagId, viagId),
          eqOrNull(schema.viagMidia.itemId, itemId),
          eq(schema.viagMidia.codTipoMidia, tipo),
          eq(schema.viagMidia.nomArquivo, arquivo),
        ),
      );
    return;
  }
  if (kind === "pedido") {
    const [viagemCodigo, dtPedido] = split(1);
    if (!dtPedido) return;
    const viagId =
      viagemCodigo === "-"
        ? null
        : maps.viagemIdByCodigo.get(viagemCodigo ?? "");
    if (viagId === undefined) return;
    await db
      .delete(schema.viagPedido)
      .where(
        and(
          eqOrNull(schema.viagPedido.viagId, viagId),
          eq(schema.viagPedido.dtPedido, dtPedido),
        ),
      );
    return;
  }
  if (kind === "gosto") {
    const [gosto, escopo, local, viagemCodigo] = split(3);
    if (!gosto || !escopo) return;
    const viagId =
      viagemCodigo === "-" || !viagemCodigo
        ? null
        : maps.viagemIdByCodigo.get(viagemCodigo);
    if (viagId === undefined) return;
    await db
      .delete(schema.viagGosto)
      .where(
        and(
          eq(schema.viagGosto.desGosto, gosto),
          eq(schema.viagGosto.codEscopo, escopo),
          eqOrNull(schema.viagGosto.nomLocal, local === "-" ? null : (local ?? "")),
          eqOrNull(schema.viagGosto.viagId, viagId),
        ),
      );
    return;
  }
  if (kind === "pessoa") {
    const pessId = maps.pessoaIdByNome.get(key);
    if (pessId === undefined) return;
    const comps = await db
      .select({ id: schema.viagCompanhia.compId })
      .from(schema.viagCompanhia)
      .where(eq(schema.viagCompanhia.pessId, pessId));
    for (const c of comps) {
      await db
        .delete(schema.viagCompanhiaItem)
        .where(eq(schema.viagCompanhiaItem.compId, c.id));
    }
    await db
      .delete(schema.viagCompanhia)
      .where(eq(schema.viagCompanhia.pessId, pessId));
    await db.delete(schema.viagPessoa).where(eq(schema.viagPessoa.pessId, pessId));
    return;
  }
  if (kind === "companhia") {
    const [viagemCodigo, pessoaNome] = split(1);
    if (!viagemCodigo || !pessoaNome) return;
    const compId = maps.companhiaIdByKey.get(companhiaKey(viagemCodigo, pessoaNome));
    if (compId === undefined) return;
    await db
      .delete(schema.viagCompanhiaItem)
      .where(eq(schema.viagCompanhiaItem.compId, compId));
    await db
      .delete(schema.viagCompanhia)
      .where(eq(schema.viagCompanhia.compId, compId));
    return;
  }
  if (kind === "companhia_item") {
    const [viagemCodigo, pessoaNome, codigo] = split(2);
    if (!viagemCodigo || !pessoaNome || !codigo) return;
    const compId = maps.companhiaIdByKey.get(companhiaKey(viagemCodigo, pessoaNome));
    const itemId = maps.itemIdByKey.get(itemKey(viagemCodigo, codigo));
    if (compId === undefined || itemId === undefined) return;
    await db
      .delete(schema.viagCompanhiaItem)
      .where(
        and(
          eq(schema.viagCompanhiaItem.compId, compId),
          eq(schema.viagCompanhiaItem.itemId, itemId),
        ),
      );
    return;
  }
  if (kind === "relato") {
    const [viagemCodigo, itemCodigo, tipo, dtRelato] = split(3);
    if (!viagemCodigo || !tipo) return;
    const viagId = maps.viagemIdByCodigo.get(viagemCodigo);
    if (viagId === undefined) return;
    const itemId =
      itemCodigo === "-"
        ? null
        : maps.itemIdByKey.get(itemKey(viagemCodigo, itemCodigo ?? ""));
    if (itemId === undefined) return;
    await db
      .delete(schema.viagRelato)
      .where(
        and(
          eq(schema.viagRelato.viagId, viagId),
          eqOrNull(schema.viagRelato.itemId, itemId),
          eq(schema.viagRelato.codTipoRelato, tipo),
          eqOrNull(schema.viagRelato.dtRelato, dtRelato === "-" ? null : (dtRelato ?? "")),
        ),
      );
    return;
  }
  if (kind === "permanencia") {
    const [viagemCodigo, dtChegada] = split(1);
    if (!viagemCodigo || !dtChegada) return;
    const viagId = maps.viagemIdByCodigo.get(viagemCodigo);
    if (viagId === undefined) return;
    await db
      .delete(schema.viagPermanencia)
      .where(
        and(
          eq(schema.viagPermanencia.viagId, viagId),
          eq(schema.viagPermanencia.dtChegada, dtChegada),
        ),
      );
    return;
  }
}

async function deleteItemChildren(db: Db, itemId: number): Promise<void> {
  await db.delete(schema.viagAgenda).where(eq(schema.viagAgenda.itemId, itemId));
  await db
    .delete(schema.viagPreparacao)
    .where(eq(schema.viagPreparacao.itemId, itemId));
  await db
    .delete(schema.viagAvaliacao)
    .where(eq(schema.viagAvaliacao.itemId, itemId));
  await db.delete(schema.viagMidia).where(eq(schema.viagMidia.itemId, itemId));
  await db.delete(schema.viagRelato).where(eq(schema.viagRelato.itemId, itemId));
  await db
    .delete(schema.viagPermanencia)
    .where(eq(schema.viagPermanencia.itemId, itemId));
  await db
    .delete(schema.viagCompanhiaItem)
    .where(eq(schema.viagCompanhiaItem.itemId, itemId));
}

async function deleteViagemChildren(db: Db, viagId: number): Promise<void> {
  const itens = await db
    .select({ id: schema.viagItem.itemId })
    .from(schema.viagItem)
    .where(eq(schema.viagItem.viagId, viagId));
  for (const i of itens) {
    await deleteItemChildren(db, i.id);
  }
  const comps = await db
    .select({ id: schema.viagCompanhia.compId })
    .from(schema.viagCompanhia)
    .where(eq(schema.viagCompanhia.viagId, viagId));
  for (const c of comps) {
    await db
      .delete(schema.viagCompanhiaItem)
      .where(eq(schema.viagCompanhiaItem.compId, c.id));
  }
  await db
    .delete(schema.viagCompanhia)
    .where(eq(schema.viagCompanhia.viagId, viagId));
  await db.delete(schema.viagMidia).where(eq(schema.viagMidia.viagId, viagId));
  await db.delete(schema.viagPedido).where(eq(schema.viagPedido.viagId, viagId));
  await db.delete(schema.viagGosto).where(eq(schema.viagGosto.viagId, viagId));
  await db
    .delete(schema.viagPermanencia)
    .where(eq(schema.viagPermanencia.viagId, viagId));
  await db.delete(schema.viagRelato).where(eq(schema.viagRelato.viagId, viagId));
  await db
    .delete(schema.viagPreparacao)
    .where(eq(schema.viagPreparacao.viagId, viagId));
  await db.delete(schema.viagAgenda).where(eq(schema.viagAgenda.viagId, viagId));
  await db.delete(schema.viagItem).where(eq(schema.viagItem.viagId, viagId));
}

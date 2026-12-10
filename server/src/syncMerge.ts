// Mescla pura da sincronização bidirecional do Viage.
//
// Este módulo NÃO toca em banco, rede ou ambiente: recebe dois snapshots
// JSON (lado Muse e lado Worker) e devolve o snapshot mesclado + o
// relatório do que mudou. É o mesmo código usado pelos endpoints
// `/sync/export|import`, pelas ações `exportSyncSnapshot` /
// `applySyncSnapshot` / `runSync` — por isso ele vive separado e sem
// dependências do servidor.
//
// REGRAS (o desenho travado, espelhado do Coruja Nerd):
// - Last-write-wins POR REGISTRO, comparando `updatedAt` (milissegundos
//   desde a época Unix). Mais recente vence; igual = nada muda (fica a
//   versão do primeiro snapshot, `local`).
// - Chaves naturais (os `id` autoincremento NÃO são estáveis entre bancos
//   e nunca viajam no snapshot). Ver as funções `*Key` abaixo e o comentário
//   da tabela `viag_sincronizacao_exclusao` em `schema.ts`.
// - Exclusões via tombstones (`deletions`): um tombstone com `deletedAt`
//   MAIOR que o `updatedAt` do registro apaga o registro e impede que ele
//   volte; se o registro for mais recente que o tombstone (recriado ou
//   editado depois da exclusão), o registro vence e o tombstone é
//   descartado como obsoleto. Tombstone com `deletedAt` IGUAL ao
//   `updatedAt` não apaga (a exclusão precisa ser estritamente mais
//   recente).
// - As coleções sem `Dt_atualizacao` próprio (`midia`, `gosto`,
//   `companhia_item`) usam `Dt_criacao` como `updatedAt`: só sofrem
//   insert/delete, então o relógio de criação basta.

export type DeletionKind =
  | "viagem"
  | "item"
  | "agenda"
  | "preparacao"
  | "avaliacao"
  | "midia"
  | "pedido"
  | "gosto"
  | "pessoa"
  | "companhia"
  | "companhia_item"
  | "relato"
  | "permanencia";

export type ViagemSync = {
  codigo: string;
  nome: string;
  descricao: string | null;
  tipo: string;
  local: string;
  dtInicio: string;
  dtFim: string;
  transporte: string;
  participantes: string | null;
  principalCodigo: string | null;
  baseCodigo: string | null;
  ativo: boolean;
  updatedAt: string; // ISO 8601
};

export type ItemSync = {
  viagemCodigo: string;
  codigo: string;
  tipo: string;
  nome: string;
  descricao: string | null;
  endereco: string | null;
  horarios: string | null;
  precos: string | null;
  reserva: string | null;
  status: string;
  jaFui: boolean;
  classico: boolean;
  urlOficial: string | null;
  urlFonte: string | null;
  ordem: number;
  atributos: string | null;
  dtVisita: string | null;
  ativo: boolean;
  updatedAt: string; // ISO 8601
};

export type AgendaSync = {
  viagemCodigo: string;
  itemCodigo: string | null;
  dtInicio: string;
  dtFim: string | null;
  descricao: string | null;
  solido: boolean;
  folgaMin: number;
  dtSaida: string | null;
  updatedAt: string; // ISO 8601
};

export type PreparacaoSync = {
  viagemCodigo: string;
  itemCodigo: string | null;
  codigo: string;
  descricao: string;
  feito: boolean;
  dtLimite: string | null;
  tarefador: boolean;
  codTarefador: string | null;
  updatedAt: string; // ISO 8601
};

export type AvaliacaoSync = {
  viagemCodigo: string;
  itemCodigo: string;
  estrelas: number | null;
  cifroes: number | null;
  valorPago: number | null;
  destaque: string | null;
  comentario: string | null;
  dtAvaliacao: string;
  updatedAt: string; // ISO 8601
};

export type MidiaSync = {
  viagemCodigo: string | null;
  itemCodigo: string | null;
  tipo: string;
  arquivo: string;
  caminho: string;
  urlOrigem: string | null;
  descricao: string | null;
  ordem: number;
  updatedAt: string; // ISO 8601 (= Dt_criacao; mídia só sofre insert/delete)
};

export type PedidoSync = {
  viagemCodigo: string | null;
  pedido: string;
  origem: string;
  status: string;
  dtPedido: string;
  dtAplicacao: string | null;
  updatedAt: string; // ISO 8601
};

export type GostoSync = {
  gosto: string;
  escopo: string;
  local: string | null;
  viagemCodigo: string | null;
  ativo: boolean;
  updatedAt: string; // ISO 8601 (= Dt_criacao; gosto só sofre insert/delete)
};

export type PessoaSync = {
  nome: string;
  apelido: string | null;
  relacao: string;
  desRelacao: string | null;
  obs: string | null;
  ativo: boolean;
  updatedAt: string; // ISO 8601
};

export type CompanhiaSync = {
  viagemCodigo: string;
  pessoaNome: string;
  papel: string;
  obs: string | null;
  updatedAt: string; // ISO 8601
};

export type CompanhiaItemSync = {
  viagemCodigo: string;
  pessoaNome: string;
  itemCodigo: string;
  momento: string | null;
  updatedAt: string; // ISO 8601 (= Dt_criacao; só sofre insert/delete)
};

export type RelatoSync = {
  viagemCodigo: string;
  itemCodigo: string | null;
  tipo: string;
  relato: string;
  dtRelato: string | null;
  updatedAt: string; // ISO 8601
};

export type PermanenciaSync = {
  viagemCodigo: string;
  itemCodigo: string | null;
  local: string | null;
  lat: number | null;
  lon: number | null;
  dtChegada: string;
  dtSaida: string | null;
  minutos: number | null;
  confirmado: boolean;
  base: boolean;
  updatedAt: string; // ISO 8601
};

export type DeletionSync = {
  kind: DeletionKind;
  key: string;
  deletedAt: string; // ISO 8601
};

export type SyncSnapshot = {
  version: 1;
  exportedAt: string; // ISO 8601
  viagens: ViagemSync[];
  itens: ItemSync[];
  agenda: AgendaSync[];
  preparacao: PreparacaoSync[];
  avaliacoes: AvaliacaoSync[];
  midias: MidiaSync[];
  pedidos: PedidoSync[];
  gostos: GostoSync[];
  pessoas: PessoaSync[];
  companhias: CompanhiaSync[];
  companhiasItens: CompanhiaItemSync[];
  relatos: RelatoSync[];
  permanencias: PermanenciaSync[];
  deletions: DeletionSync[];
};

export type SyncConflict = {
  kind: DeletionKind;
  key: string;
  winner: "local" | "remote";
  localUpdatedAt: string;
  remoteUpdatedAt: string;
};

export type SyncCollectionReport = {
  added: number; // só existia de um lado (novidade para o outro)
  updated: number; // existia dos dois, com updatedAt diferente (LWW decidiu)
  deleted: number; // removido por tombstone
  conflicts: SyncConflict[];
};

export type SyncReport = {
  viagens: SyncCollectionReport;
  itens: SyncCollectionReport;
  agenda: SyncCollectionReport;
  preparacao: SyncCollectionReport;
  avaliacoes: SyncCollectionReport;
  midias: SyncCollectionReport;
  pedidos: SyncCollectionReport;
  gostos: SyncCollectionReport;
  pessoas: SyncCollectionReport;
  companhias: SyncCollectionReport;
  companhiasItens: SyncCollectionReport;
  relatos: SyncCollectionReport;
  permanencias: SyncCollectionReport;
};

// --- Chaves naturais -------------------------------------------------------

export function viagemKey(codigo: string): string {
  return codigo;
}

export function itemKey(viagemCodigo: string, codigo: string): string {
  return `${viagemCodigo}:${codigo}`;
}

export function agendaKey(
  viagemCodigo: string,
  itemCodigo: string | null,
  dtInicio: string,
): string {
  return `${viagemCodigo}:${itemCodigo ?? "-"}:${dtInicio}`;
}

export function preparacaoKey(viagemCodigo: string, codigo: string): string {
  return `${viagemCodigo}:${codigo}`;
}

export function avaliacaoKey(viagemCodigo: string, itemCodigo: string): string {
  return `${viagemCodigo}:${itemCodigo}`;
}

export function midiaKey(
  viagemCodigo: string | null,
  itemCodigo: string | null,
  tipo: string,
  arquivo: string,
): string {
  return `${viagemCodigo ?? "-"}:${itemCodigo ?? "-"}:${tipo}:${arquivo}`;
}

export function pedidoKey(
  viagemCodigo: string | null,
  dtPedido: string,
): string {
  return `${viagemCodigo ?? "-"}:${dtPedido}`;
}

export function gostoKey(
  gosto: string,
  escopo: string,
  local: string | null,
  viagemCodigo: string | null,
): string {
  return `${gosto}:${escopo}:${local ?? "-"}:${viagemCodigo ?? "-"}`;
}

export function pessoaKey(nome: string): string {
  return nome;
}

export function companhiaKey(viagemCodigo: string, pessoaNome: string): string {
  return `${viagemCodigo}:${pessoaNome}`;
}

export function companhiaItemKey(
  viagemCodigo: string,
  pessoaNome: string,
  itemCodigo: string,
): string {
  return `${viagemCodigo}:${pessoaNome}:${itemCodigo}`;
}

export function relatoKey(
  viagemCodigo: string,
  itemCodigo: string | null,
  tipo: string,
  dtRelato: string | null,
): string {
  return `${viagemCodigo}:${itemCodigo ?? "-"}:${tipo}:${dtRelato ?? "-"}`;
}

export function permanenciaKey(viagemCodigo: string, dtChegada: string): string {
  return `${viagemCodigo}:${dtChegada}`;
}

function toMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function emptyCollection(): SyncCollectionReport {
  return { added: 0, updated: 0, deleted: 0, conflicts: [] };
}

type Dated = { updatedAt: string };

function mergeRecords<T extends Dated>(
  kind: DeletionKind,
  keyOf: (r: T) => string,
  local: T[],
  remote: T[],
  deletions: Map<string, DeletionSync>,
): { merged: T[]; report: SyncCollectionReport } {
  const report = emptyCollection();
  const byKey = new Map<string, { local?: T; remote?: T }>();
  for (const r of local) {
    const entry = byKey.get(keyOf(r)) ?? {};
    entry.local = r;
    byKey.set(keyOf(r), entry);
  }
  for (const r of remote) {
    const entry = byKey.get(keyOf(r)) ?? {};
    entry.remote = r;
    byKey.set(keyOf(r), entry);
  }
  const merged: T[] = [];
  for (const [key, { local: l, remote: r }] of byKey) {
    const tomb = deletions.get(key);
    if (!l && r) {
      // Só existe no remoto: novidade para o local, salvo tombstone local.
      if (tomb && toMs(tomb.deletedAt) > toMs(r.updatedAt)) {
        report.deleted += 1;
        continue;
      }
      report.added += 1;
      merged.push(r);
      continue;
    }
    if (l && !r) {
      if (tomb && toMs(tomb.deletedAt) > toMs(l.updatedAt)) {
        report.deleted += 1;
        continue;
      }
      merged.push(l);
      continue;
    }
    if (!l || !r) continue;
    // Existe dos dois lados.
    if (
      tomb &&
      toMs(tomb.deletedAt) > Math.max(toMs(l.updatedAt), toMs(r.updatedAt))
    ) {
      report.deleted += 1;
      continue;
    }
    const lm = toMs(l.updatedAt);
    const rm = toMs(r.updatedAt);
    if (lm === rm) {
      merged.push(l);
      continue;
    }
    const winner: "local" | "remote" = lm > rm ? "local" : "remote";
    report.updated += 1;
    report.conflicts.push({
      kind,
      key,
      winner,
      localUpdatedAt: l.updatedAt,
      remoteUpdatedAt: r.updatedAt,
    });
    merged.push(winner === "local" ? l : r);
  }
  return { merged, report };
}

type CollectionDef<T extends Dated> = {
  field: keyof Omit<SyncSnapshot, "version" | "exportedAt" | "deletions">;
  kind: DeletionKind;
  keyOf: (r: T) => string;
};

const COLLECTIONS: CollectionDef<Dated>[] = [
  { field: "viagens", kind: "viagem", keyOf: (r) => viagemKey((r as ViagemSync).codigo) },
  { field: "itens", kind: "item", keyOf: (r) => itemKey((r as ItemSync).viagemCodigo, (r as ItemSync).codigo) },
  { field: "agenda", kind: "agenda", keyOf: (r) => agendaKey((r as AgendaSync).viagemCodigo, (r as AgendaSync).itemCodigo, (r as AgendaSync).dtInicio) },
  { field: "preparacao", kind: "preparacao", keyOf: (r) => preparacaoKey((r as PreparacaoSync).viagemCodigo, (r as PreparacaoSync).codigo) },
  { field: "avaliacoes", kind: "avaliacao", keyOf: (r) => avaliacaoKey((r as AvaliacaoSync).viagemCodigo, (r as AvaliacaoSync).itemCodigo) },
  { field: "midias", kind: "midia", keyOf: (r) => midiaKey((r as MidiaSync).viagemCodigo, (r as MidiaSync).itemCodigo, (r as MidiaSync).tipo, (r as MidiaSync).arquivo) },
  { field: "pedidos", kind: "pedido", keyOf: (r) => pedidoKey((r as PedidoSync).viagemCodigo, (r as PedidoSync).dtPedido) },
  { field: "gostos", kind: "gosto", keyOf: (r) => gostoKey((r as GostoSync).gosto, (r as GostoSync).escopo, (r as GostoSync).local, (r as GostoSync).viagemCodigo) },
  { field: "pessoas", kind: "pessoa", keyOf: (r) => pessoaKey((r as PessoaSync).nome) },
  { field: "companhias", kind: "companhia", keyOf: (r) => companhiaKey((r as CompanhiaSync).viagemCodigo, (r as CompanhiaSync).pessoaNome) },
  { field: "companhiasItens", kind: "companhia_item", keyOf: (r) => companhiaItemKey((r as CompanhiaItemSync).viagemCodigo, (r as CompanhiaItemSync).pessoaNome, (r as CompanhiaItemSync).itemCodigo) },
  { field: "relatos", kind: "relato", keyOf: (r) => relatoKey((r as RelatoSync).viagemCodigo, (r as RelatoSync).itemCodigo, (r as RelatoSync).tipo, (r as RelatoSync).dtRelato) },
  { field: "permanencias", kind: "permanencia", keyOf: (r) => permanenciaKey((r as PermanenciaSync).viagemCodigo, (r as PermanenciaSync).dtChegada) },
];

/**
 * Mescla dois snapshots e devolve o estado unido + o relatório.
 * Simétrica: merge(a, b) e merge(b, a) produzem o mesmo snapshot (o
 * relatório troca os rótulos local/remoto, mas os contadores e o vencedor
 * de cada conflito são os mesmos). Determinística e idempotente:
 * merge(merged, qualquer-lado) === merged.
 */
export function mergeSnapshots(
  local: SyncSnapshot,
  remote: SyncSnapshot,
): { snapshot: SyncSnapshot; report: SyncReport } {
  if (local.version !== 1 || remote.version !== 1) {
    throw new Error("Snapshot de sincronização com versão desconhecida.");
  }

  // Tombstones unidos por (kind, key): fica o deletedAt mais recente.
  const tombByKindKey = new Map<string, DeletionSync>();
  for (const d of [...local.deletions, ...remote.deletions]) {
    const k = `${d.kind}:${d.key}`;
    const prev = tombByKindKey.get(k);
    if (!prev || toMs(d.deletedAt) > toMs(prev.deletedAt)) {
      tombByKindKey.set(k, d);
    }
  }
  const tombFor = (kind: DeletionKind) => {
    const m = new Map<string, DeletionSync>();
    for (const d of tombByKindKey.values()) {
      if (d.kind === kind) m.set(d.key, d);
    }
    return m;
  };

  const mergedCollections = {} as Record<
    CollectionDef<Dated>["field"],
    Dated[]
  >;
  const report = {} as SyncReport;
  for (const def of COLLECTIONS) {
    const { merged, report: collReport } = mergeRecords(
      def.kind,
      def.keyOf,
      (local[def.field] as Dated[]) ?? [],
      (remote[def.field] as Dated[]) ?? [],
      tombFor(def.kind),
    );
    mergedCollections[def.field] = merged;
    (report as Record<string, SyncCollectionReport>)[def.field] = collReport;
  }

  // Tombstones sobreviventes: os que ainda guardam contra ressurreição.
  // Um tombstone some quando o registro correspondente existe no
  // mesclado com updatedAt >= deletedAt (o registro é mais recente que a
  // exclusão).
  const surviving = new Map<string, DeletionSync>();
  const recordMs = new Map<string, number>();
  for (const def of COLLECTIONS) {
    for (const r of mergedCollections[def.field] ?? []) {
      recordMs.set(`${def.kind}:${def.keyOf(r)}`, toMs(r.updatedAt));
    }
  }
  for (const [k, tomb] of tombByKindKey) {
    const ms = recordMs.get(k);
    if (ms !== undefined && ms >= toMs(tomb.deletedAt)) continue;
    surviving.set(k, tomb);
  }

  return {
    snapshot: {
      version: 1,
      exportedAt: new Date().toISOString(),
      viagens: mergedCollections.viagens as ViagemSync[],
      itens: mergedCollections.itens as ItemSync[],
      agenda: mergedCollections.agenda as AgendaSync[],
      preparacao: mergedCollections.preparacao as PreparacaoSync[],
      avaliacoes: mergedCollections.avaliacoes as AvaliacaoSync[],
      midias: mergedCollections.midias as MidiaSync[],
      pedidos: mergedCollections.pedidos as PedidoSync[],
      gostos: mergedCollections.gostos as GostoSync[],
      pessoas: mergedCollections.pessoas as PessoaSync[],
      companhias: mergedCollections.companhias as CompanhiaSync[],
      companhiasItens: mergedCollections.companhiasItens as CompanhiaItemSync[],
      relatos: mergedCollections.relatos as RelatoSync[],
      permanencias: mergedCollections.permanencias as PermanenciaSync[],
      deletions: [...surviving.values()],
    },
    report,
  };
}

/** Resumo legível em português do relatório — vira `lastSyncResult`. */
export function summarizeReport(report: SyncReport): string {
  const parts: string[] = [];
  const coll = (label: string, r: SyncCollectionReport) => {
    const bits: string[] = [];
    if (r.added > 0) bits.push(`${r.added} nova(s)`);
    if (r.updated > 0) {
      const remoteWon = r.conflicts.filter((c) => c.winner === "remote").length;
      const localWon = r.conflicts.filter((c) => c.winner === "local").length;
      bits.push(
        `${r.updated} atualizada(s)` +
          (remoteWon > 0 || localWon > 0
            ? ` (${remoteWon} do outro lado, ${localWon} deste lado)`
            : ""),
      );
    }
    if (r.deleted > 0) bits.push(`${r.deleted} removida(s)`);
    if (bits.length > 0) parts.push(`${label}: ${bits.join(", ")}`);
  };
  coll("viagens", report.viagens);
  coll("cards", report.itens);
  coll("agenda", report.agenda);
  coll("preparação", report.preparacao);
  coll("avaliações", report.avaliacoes);
  coll("mídias", report.midias);
  coll("pedidos", report.pedidos);
  coll("gostos", report.gostos);
  coll("pessoas", report.pessoas);
  coll("companhias", report.companhias);
  coll("companhias de item", report.companhiasItens);
  coll("relatos", report.relatos);
  coll("permanências", report.permanencias);
  if (parts.length === 0) return "nada mudou — os dois lados já estavam iguais";
  return parts.join("; ");
}

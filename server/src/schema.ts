// Drizzle schema do Viage — tabelas `viag_*`.
//
// NOMES DE COLUNA EXATOS da migração `drizzle/0001_viag_schema.sql` (que é
// cópia do DDL SQLite em `~/workspace/viage/build_viage_db.py`, espelho do
// schema MySQL em `~/workspace/viage/schema-viage.sql`). Nada aqui foi
// adivinhado: cada coluna confere com a 0001.
//
// DIFERENÇA PARA O CORUJA: aqui TODAS as datas são TEXT (a 0001 declara
// `Dt_* TEXT`, com `CURRENT_TIMESTAMP` no formato `YYYY-MM-DD HH:MM:SS`),
// não `integer ... timestamp_ms`. Por isso os campos de data são
// `text()` e os valores que o servidor grava são ISO 8601
// (`new Date().toISOString()`); a comparação last-write-wins do sync usa
// `Date.parse`, que aceita os dois formatos.
//
// As tabelas `viag_sessao_edicao`, `viag_config` e
// `viag_sincronizacao_exclusao`, e as colunas `Dt_atualizacao` de
// `viag_pedido`, `viag_avaliacao` e `viag_permanencia`, vêm da migração
// `drizzle/0004_sync.sql` (a 0001 não as tinha).

import {
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const nowIso = (): string => new Date().toISOString();

export const viagDominio = sqliteTable(
  "viag_dominio",
  {
    domiId: integer("domi_id").primaryKey({ autoIncrement: true }),
    nomCampo: text("Nom_campo").notNull(),
    codValor: text("Cod_valor").notNull(),
    desValor: text("Des_valor").notNull(),
    numOrdem: integer("Num_ordem").notNull().default(0),
    indAtivo: integer("ind_ativo", { mode: "boolean" })
      .notNull()
      .default(true),
    dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  },
  (t) => [
    uniqueIndex("viag_dominio_campo_valor_uk").on(t.nomCampo, t.codValor),
  ],
);

// A viagem referencia os seus dois cards âncora (`item_id_principal` e
// `item_id_base`, ambos em `viag_item`, que por sua vez referencia a
// viagem). A referência existe no DDL (migração 0001), mas NÃO é declarada
// aqui: declará-la nos dois sentidos cria um ciclo na inferência de tipos
// do Drizzle (`viagViagem` ↔ `viagItem`) e o `tsc` rejeita. As colunas
// continuam existindo e as ações as leem/gravam como inteiros; nenhuma
// query relacional depende da declaração.
export const viagViagem = sqliteTable("viag_viagem", {
  viagId: integer("viag_id").primaryKey({ autoIncrement: true }),
  codViag: text("Cod_viag").notNull().unique(),
  nomViag: text("Nom_viag").notNull(),
  desViag: text("Des_viag"),
  codTipoViag: text("Cod_tipo_viag").notNull().default("LAZER"),
  nomLocal: text("Nom_local").notNull(),
  dtInicio: text("Dt_inicio").notNull(),
  dtFim: text("Dt_fim").notNull(),
  codTransporte: text("Cod_transporte").notNull().default("AVIAO"),
  listParticipantes: text("List_participantes"),
  itemIdPrincipal: integer("item_id_principal"),
  itemIdBase: integer("item_id_base"),
  indAtivo: integer("ind_ativo", { mode: "boolean" }).notNull().default(true),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagItem = sqliteTable(
  "viag_item",
  {
    itemId: integer("item_id").primaryKey({ autoIncrement: true }),
    viagId: integer("viag_id")
      .notNull()
      .references(() => viagViagem.viagId),
    codItem: text("Cod_item").notNull(),
    codTipoItem: text("Cod_tipo_item").notNull(),
    nomItem: text("Nom_item").notNull(),
    desItem: text("Des_item"),
    desEndereco: text("Des_endereco"),
    desHorarios: text("Des_horarios"),
    desPrecos: text("Des_precos"),
    desReserva: text("Des_reserva"),
    codStatus: text("Cod_status").notNull().default("SUGERIDO"),
    indJaFui: integer("ind_ja_fui", { mode: "boolean" })
      .notNull()
      .default(false),
    indClassico: integer("ind_classico", { mode: "boolean" })
      .notNull()
      .default(false),
    urlOficial: text("Url_oficial"),
    urlFonte: text("Url_fonte"),
    numOrdem: integer("Num_ordem").notNull().default(0),
    jsonAtributos: text("Json_atributos"),
    dtVisita: text("Dt_visita"),
    indAtivo: integer("ind_ativo", { mode: "boolean" })
      .notNull()
      .default(true),
    dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
    dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
  },
  (t) => [uniqueIndex("viag_item_viagem_codigo_uk").on(t.viagId, t.codItem)],
);

export const viagAgenda = sqliteTable("viag_agenda", {
  agenId: integer("agen_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id")
    .notNull()
    .references(() => viagViagem.viagId),
  itemId: integer("item_id").references(() => viagItem.itemId),
  dtInicio: text("Dt_inicio").notNull(),
  dtFim: text("Dt_fim"),
  desAgen: text("Des_agen"),
  indSolido: integer("ind_solido", { mode: "boolean" })
    .notNull()
    .default(false),
  numFolgaMin: integer("Num_folga_min").notNull().default(5),
  dtSaida: text("Dt_saida"),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagPreparacao = sqliteTable(
  "viag_preparacao",
  {
    prepId: integer("prep_id").primaryKey({ autoIncrement: true }),
    viagId: integer("viag_id")
      .notNull()
      .references(() => viagViagem.viagId),
    itemId: integer("item_id").references(() => viagItem.itemId),
    codPrep: text("Cod_prep").notNull(),
    desPrep: text("Des_prep").notNull(),
    indFeito: integer("ind_feito", { mode: "boolean" })
      .notNull()
      .default(false),
    dtLimite: text("Dt_limite"),
    indTarefador: integer("ind_tarefador", { mode: "boolean" })
      .notNull()
      .default(false),
    codTarefador: text("Cod_tarefador"),
    dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
    dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
  },
  (t) => [
    uniqueIndex("viag_preparacao_viagem_codigo_uk").on(t.viagId, t.codPrep),
  ],
);

export const viagAvaliacao = sqliteTable("viag_avaliacao", {
  avalId: integer("aval_id").primaryKey({ autoIncrement: true }),
  itemId: integer("item_id")
    .notNull()
    .references(() => viagItem.itemId),
  numEstrelas: integer("Num_estrelas"),
  numCifroes: integer("Num_cifroes"),
  valPago: real("Val_pago"),
  desDestaque: text("Des_destaque"),
  desComentario: text("Des_comentario"),
  dtAvaliacao: text("Dt_avaliacao").notNull(),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  // Coluna criada pela migração 0004 (a 0001 não a tinha): sem ela, uma
  // atualização da avaliação não teria relógio para o sync.
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagPermanencia = sqliteTable("viag_permanencia", {
  permId: integer("perm_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id")
    .notNull()
    .references(() => viagViagem.viagId),
  itemId: integer("item_id").references(() => viagItem.itemId),
  nomLocal: text("Nom_local"),
  numLat: real("Num_lat"),
  numLon: real("Num_lon"),
  dtChegada: text("Dt_chegada").notNull(),
  dtSaida: text("Dt_saida"),
  numMinutos: integer("Num_minutos"),
  indConfirmado: integer("ind_confirmado", { mode: "boolean" })
    .notNull()
    .default(false),
  indBase: integer("ind_base", { mode: "boolean" }).notNull().default(false),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  // Coluna criada pela migração 0004 (a 0001 não a tinha): sem ela, a
  // confirmação da permanência (`setstayconfirmed`) não teria relógio.
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagMidia = sqliteTable("viag_midia", {
  midiId: integer("midi_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id").references(() => viagViagem.viagId),
  itemId: integer("item_id").references(() => viagItem.itemId),
  codTipoMidia: text("Cod_tipo_midia").notNull(),
  nomArquivo: text("Nom_arquivo").notNull(),
  arqCaminho: text("Arq_caminho").notNull(),
  urlOrigem: text("Url_origem"),
  desMidia: text("Des_midia"),
  numOrdem: integer("Num_ordem").notNull().default(0),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
});

export const viagPedido = sqliteTable("viag_pedido", {
  pediId: integer("pedi_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id").references(() => viagViagem.viagId),
  desPedido: text("Des_pedido").notNull(),
  codOrigem: text("Cod_origem").notNull().default("PAINEL"),
  codStatus: text("Cod_status").notNull().default("PENDENTE"),
  dtPedido: text("Dt_pedido").notNull().$defaultFn(nowIso),
  dtAplicacao: text("Dt_aplicacao"),
  // Coluna criada pela migração 0004 (a 0001 não a tinha): sem ela, a
  // mudança de status do pedido (`setrequeststatus`) não teria relógio.
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagGosto = sqliteTable("viag_gosto", {
  gostId: integer("gost_id").primaryKey({ autoIncrement: true }),
  desGosto: text("Des_gosto").notNull(),
  codEscopo: text("Cod_escopo").notNull().default("GERAL"),
  nomLocal: text("Nom_local"),
  viagId: integer("viag_id").references(() => viagViagem.viagId),
  indAtivo: integer("ind_ativo", { mode: "boolean" }).notNull().default(true),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
});

export const viagPessoa = sqliteTable("viag_pessoa", {
  pessId: integer("pess_id").primaryKey({ autoIncrement: true }),
  nomCompleto: text("Nom_completo").notNull(),
  nomApelido: text("Nom_apelido"),
  codRelacao: text("Cod_relacao").notNull().default("OUTRO"),
  desRelacao: text("Des_relacao"),
  desObs: text("Des_obs"),
  indAtivo: integer("ind_ativo", { mode: "boolean" }).notNull().default(true),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagCompanhia = sqliteTable("viag_companhia", {
  compId: integer("comp_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id")
    .notNull()
    .references(() => viagViagem.viagId),
  pessId: integer("pess_id")
    .notNull()
    .references(() => viagPessoa.pessId),
  codPapel: text("Cod_papel").notNull().default("INTEGRAL"),
  desObs: text("Des_obs"),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

export const viagCompanhiaItem = sqliteTable("viag_companhia_item", {
  cmitId: integer("cmit_id").primaryKey({ autoIncrement: true }),
  compId: integer("comp_id")
    .notNull()
    .references(() => viagCompanhia.compId),
  itemId: integer("item_id")
    .notNull()
    .references(() => viagItem.itemId),
  desMomento: text("Des_momento"),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
});

export const viagRelato = sqliteTable("viag_relato", {
  relaId: integer("rela_id").primaryKey({ autoIncrement: true }),
  viagId: integer("viag_id")
    .notNull()
    .references(() => viagViagem.viagId),
  itemId: integer("item_id").references(() => viagItem.itemId),
  codTipoRelato: text("Cod_tipo_relato").notNull().default("MEMORIA"),
  desRelato: text("Des_relato").notNull(),
  dtRelato: text("Dt_relato"),
  dtCriacao: text("Dt_criacao").notNull().$defaultFn(nowIso),
  dtAtualizacao: text("Dt_atualizacao").notNull().$defaultFn(nowIso),
});

// ---------------------------------------------------------------------------
// Tabelas de apoio do servidor (migração 0004; a 0001 não as tinha).
// ---------------------------------------------------------------------------

// Sessões de edição: token aleatório emitido pelo servidor após a senha
// correta (`login`). A leitura completa e todas as escritas exigem um
// token válido desta tabela; `logout` apaga a linha.
export const viagSessaoEdicao = sqliteTable("viag_sessao_edicao", {
  sessaoId: integer("sessao_id").primaryKey({ autoIncrement: true }),
  codToken: text("cod_token").notNull().unique(),
  dtCriacao: text("dt_criacao").notNull().$defaultFn(nowIso),
});

// Configuração chave→valor do servidor (espelha `cor_documento` do Coruja):
// `sync-status`, `sync-config`, `monitoramento` e `pedidos-vistos`.
// NUNCA viaja no snapshot de sincronização.
export const viagConfig = sqliteTable("viag_config", {
  codConfig: text("cod_config").primaryKey(),
  desConteudo: text("des_conteudo").notNull(),
  dtAtualizacao: text("dt_atualizacao").notNull().$defaultFn(nowIso),
});

// Tombstones da sincronização (ver `server/src/sync.ts`): quando um
// registro some de um lado, fica aqui a prova da exclusão — tipo, chave e
// a data em que foi excluído. O tombstone viaja no snapshot e impede que
// o registro volte ("ressuscite") a partir do outro lado, salvo se o
// outro lado tiver uma versão do registro MAIS RECENTE que a exclusão.
// Chaves (ver `syncMerge.ts`): viagem = `Cod_viag`; item =
// `Cod_viag:Cod_item`; agenda = `Cod_viag:Cod_item:Dt_inicio`;
// preparacao = `Cod_viag:Cod_prep`; avaliacao = `Cod_viag:Cod_item`;
// midia = `Cod_viag:Cod_item:Cod_tipo_midia:Nom_arquivo`; pedido =
// `Cod_viag:Dt_pedido`; gosto = `Des_gosto:Cod_escopo:Nom_local:Cod_viag`;
// pessoa = `Nom_completo`; companhia = `Cod_viag:Nom_completo`;
// companhia_item = `Cod_viag:Nom_completo:Cod_item`; relato =
// `Cod_viag:Cod_item:Cod_tipo_relato:Dt_relato`; permanencia =
// `Cod_viag:Dt_chegada`.
// Hoje o único caminho de exclusão no app é `removecardmedia` (mídia);
// os demais tombstones já estão prontos para quando existir exclusão.
export const viagSincronizacaoExclusao = sqliteTable(
  "viag_sincronizacao_exclusao",
  {
    exclusaoId: integer("exclusao_id").primaryKey({ autoIncrement: true }),
    codTipo: text("cod_tipo").notNull(),
    codChave: text("cod_chave").notNull(),
    dtExclusao: text("dt_exclusao").notNull().$defaultFn(nowIso),
  },
  (t) => [
    uniqueIndex("viag_sincronizacao_exclusao_tipo_chave_uk").on(
      t.codTipo,
      t.codChave,
    ),
  ],
);

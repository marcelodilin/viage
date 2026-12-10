-- Viage — migração 0001: tabelas viag_* (espelho SQLite do schema MySQL 8
-- em ~/workspace/viage/schema-viage.sql; DDL copiado de
-- ~/workspace/viage/build_viage_db.py). Só estrutura — nenhum dado de viagem.
-- A carga de dados (V1, B1) vem depois, da base canônica viage.db / getstate.
CREATE TABLE viag_dominio (
  domi_id INTEGER PRIMARY KEY AUTOINCREMENT,
  Nom_campo TEXT NOT NULL, Cod_valor TEXT NOT NULL, Des_valor TEXT NOT NULL,
  Num_ordem INTEGER NOT NULL DEFAULT 0, ind_ativo INTEGER NOT NULL DEFAULT 1,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (Nom_campo, Cod_valor));
CREATE TABLE viag_viagem (
  viag_id INTEGER PRIMARY KEY AUTOINCREMENT,
  Cod_viag TEXT NOT NULL UNIQUE, Nom_viag TEXT NOT NULL, Des_viag TEXT,
  Cod_tipo_viag TEXT NOT NULL DEFAULT 'LAZER', Nom_local TEXT NOT NULL,
  Dt_inicio TEXT NOT NULL, Dt_fim TEXT NOT NULL,
  Cod_transporte TEXT NOT NULL DEFAULT 'AVIAO', List_participantes TEXT,
  item_id_principal INTEGER REFERENCES viag_item(item_id),
  item_id_base INTEGER REFERENCES viag_item(item_id),
  ind_ativo INTEGER NOT NULL DEFAULT 1,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (Dt_fim >= Dt_inicio));
CREATE TABLE viag_item (
  item_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  Cod_item TEXT NOT NULL, Cod_tipo_item TEXT NOT NULL,
  Nom_item TEXT NOT NULL, Des_item TEXT, Des_endereco TEXT, Des_horarios TEXT,
  Des_precos TEXT, Des_reserva TEXT,
  Cod_status TEXT NOT NULL DEFAULT 'SUGERIDO'
    CHECK (Cod_status IN ('SUGERIDO','APROVADO','NA_PROGRAMACAO','FEITO',
                          'DESCARTADO_VIAGEM','DESCARTADO_DEFINITIVO')),
  ind_ja_fui INTEGER NOT NULL DEFAULT 0, ind_classico INTEGER NOT NULL DEFAULT 0,
  Url_oficial TEXT, Url_fonte TEXT, Num_ordem INTEGER NOT NULL DEFAULT 0,
  Json_atributos TEXT, Dt_visita TEXT, ind_ativo INTEGER NOT NULL DEFAULT 1,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (viag_id, Cod_item));
CREATE TABLE viag_agenda (
  agen_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  item_id INTEGER REFERENCES viag_item(item_id),
  Dt_inicio TEXT NOT NULL, Dt_fim TEXT, Des_agen TEXT,
  ind_solido INTEGER NOT NULL DEFAULT 0, Num_folga_min INTEGER NOT NULL DEFAULT 5,
  Dt_saida TEXT,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_preparacao (
  prep_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  item_id INTEGER REFERENCES viag_item(item_id),
  Cod_prep TEXT NOT NULL, Des_prep TEXT NOT NULL,
  ind_feito INTEGER NOT NULL DEFAULT 0, Dt_limite TEXT,
  ind_tarefador INTEGER NOT NULL DEFAULT 0, Cod_tarefador TEXT,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (viag_id, Cod_prep));
CREATE TABLE viag_avaliacao (
  aval_id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES viag_item(item_id),
  Num_estrelas INTEGER CHECK (Num_estrelas BETWEEN 1 AND 5),
  Num_cifroes INTEGER, Val_pago REAL, Des_destaque TEXT, Des_comentario TEXT,
  Dt_avaliacao TEXT NOT NULL,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_permanencia (
  perm_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  item_id INTEGER REFERENCES viag_item(item_id),
  Nom_local TEXT, Num_lat REAL, Num_lon REAL,
  Dt_chegada TEXT NOT NULL, Dt_saida TEXT, Num_minutos INTEGER,
  ind_confirmado INTEGER NOT NULL DEFAULT 0, ind_base INTEGER NOT NULL DEFAULT 0,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_midia (
  midi_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER REFERENCES viag_viagem(viag_id),
  item_id INTEGER REFERENCES viag_item(item_id),
  Cod_tipo_midia TEXT NOT NULL, Nom_arquivo TEXT NOT NULL, Arq_caminho TEXT NOT NULL,
  Url_origem TEXT, Des_midia TEXT, Num_ordem INTEGER NOT NULL DEFAULT 0,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_pedido (
  pedi_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER REFERENCES viag_viagem(viag_id),
  Des_pedido TEXT NOT NULL, Cod_origem TEXT NOT NULL DEFAULT 'PAINEL',
  Cod_status TEXT NOT NULL DEFAULT 'PENDENTE',
  Dt_pedido TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, Dt_aplicacao TEXT);
CREATE TABLE viag_gosto (
  gost_id INTEGER PRIMARY KEY AUTOINCREMENT,
  Des_gosto TEXT NOT NULL, Cod_escopo TEXT NOT NULL DEFAULT 'GERAL',
  Nom_local TEXT, viag_id INTEGER REFERENCES viag_viagem(viag_id),
  ind_ativo INTEGER NOT NULL DEFAULT 1,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_pessoa (
  pess_id INTEGER PRIMARY KEY AUTOINCREMENT,
  Nom_completo TEXT NOT NULL, Nom_apelido TEXT,
  Cod_relacao TEXT NOT NULL DEFAULT 'OUTRO', Des_relacao TEXT,
  Des_obs TEXT, ind_ativo INTEGER NOT NULL DEFAULT 1,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_companhia (
  comp_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  pess_id INTEGER NOT NULL REFERENCES viag_pessoa(pess_id),
  Cod_papel TEXT NOT NULL DEFAULT 'INTEGRAL', Des_obs TEXT,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_companhia_item (
  cmit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  comp_id INTEGER NOT NULL REFERENCES viag_companhia(comp_id),
  item_id INTEGER NOT NULL REFERENCES viag_item(item_id),
  Des_momento TEXT,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_relato (
  rela_id INTEGER PRIMARY KEY AUTOINCREMENT,
  viag_id INTEGER NOT NULL REFERENCES viag_viagem(viag_id),
  item_id INTEGER REFERENCES viag_item(item_id),
  Cod_tipo_relato TEXT NOT NULL DEFAULT 'MEMORIA',
  Des_relato TEXT NOT NULL, Dt_relato TEXT,
  Dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

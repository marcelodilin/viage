-- Viage — migração 0004: tabelas de apoio do servidor (sync + sessões + config).
--
-- A migração 0001 criou só as 14 tabelas de domínio `viag_*`; não há nela
-- nenhuma tabela de sessão de edição, de configuração chave→valor nem de
-- tombstones de sincronização. Esta migração cria as três, espelhando o
-- Coruja Nerd (migração 0008 `sync_deletions` + tabelas `cor_sessao_edicao`
-- e `cor_documento`, renomeadas pela 0009):
--
-- - `viag_sessao_edicao`: tokens de sessão do modo de edição (login/logout).
-- - `viag_config`: chave→valor do servidor — `sync-status`, `sync-config`
--   (nunca viajam no snapshot), `monitoramento` (estado do monitoramento
--   de localização por viagem, ação `setmonitoring`) e `pedidos-vistos`
--   (ids de pedidos já vistos, ação `markrequestseen`).
-- - `viag_sincronizacao_exclusao`: tombstones da sincronização bidirecional
--   (tipo, chave, data da exclusão; ver `server/src/sync.ts`).
--
-- Além disso, três tabelas de domínio ganham `Dt_atualizacao`, que a 0001
-- não previu mas a sincronização last-write-wins exige (sem ela, uma
-- mudança de status não teria relógio para comparar):
-- - `viag_pedido` (a ação `setrequeststatus` muda `Cod_status`),
-- - `viag_avaliacao` (a ação `saverating` atualiza a avaliação do card),
-- - `viag_permanencia` (a ação `setstayconfirmed` muda `ind_confirmado`).
-- As demais tabelas sem `Dt_atualizacao` (`viag_midia`, `viag_gosto`,
-- `viag_companhia_item`) só sofrem insert/delete — `Dt_criacao` basta
-- como relógio do snapshot.
--
-- A migração 0003 (seed V1 + B1) vem antes desta, na ordem lexicográfica.
CREATE TABLE viag_sessao_edicao (
  sessao_id INTEGER PRIMARY KEY AUTOINCREMENT,
  cod_token TEXT NOT NULL UNIQUE,
  dt_criacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_config (
  cod_config TEXT PRIMARY KEY,
  des_conteudo TEXT NOT NULL,
  dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE viag_sincronizacao_exclusao (
  exclusao_id INTEGER PRIMARY KEY AUTOINCREMENT,
  cod_tipo TEXT NOT NULL,
  cod_chave TEXT NOT NULL,
  dt_exclusao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX viag_sincronizacao_exclusao_tipo_chave_uk
  ON viag_sincronizacao_exclusao (cod_tipo, cod_chave);
ALTER TABLE viag_pedido ADD COLUMN Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE viag_avaliacao ADD COLUMN Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE viag_permanencia ADD COLUMN Dt_atualizacao TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;

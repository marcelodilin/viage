# Viage — hospedagem própria na Cloudflare (espelho do Coruja Nerd)

Publicação do Viage como o Coruja Nerd: site público em
`viage.marcelodilin.com.br`, com as viagens acessadas atrás da mesma
senha de edição do Coruja. Modelo separado Pages + Workers + D1, R$ 0/mês.

## Estado em 10/12/2026 (atualizado após a reconstrução autorizada)

| Parte | Estado |
|---|---|
| D1 `viage` (`7c0e9f42-a5dd-4eea-8c88-ae350d577f8a`) | Criado; migrações 0001–0004 aplicadas no remoto ✅ |
| `wrangler.toml` | Pronto (`viage-api`, binding `DB` → `viage`) |
| `client/` (front React para o Pages) | **Pronto** — build + typecheck passando; alinhado ao contrato do servidor |
| `server/` (Worker `viage-api`: ações + sync) | **Pronto** — typecheck passando; deploy feito ✅ |
| Worker `viage-api` | **No ar**: `https://viage-api.marcelo3738.workers.dev` — `/health` `{"ok":true}`; `getstate` público devolve V1 + B1 |
| Dados (V1 + B1) no D1 | **Semeados** (migração 0003): 2 viagens, 37 cards, 26 agenda, 14 preparação, 7 pessoas, 8 companhias, 7 gostos, 3 mídias, 1 relato — conferido no remoto |
| Repositório GitHub `marcelodilin/viage` | Não existe — passo pendente, com o Marcelo |
| Pages `viage.pages.dev` | Não criado — passo pendente (deploy direto ou via Git após o repo) |
| DNS `viage → viage.pages.dev` | Não criado — passo do Marcelo no registro.br |
| Segredos `EDIT_PASSWORD` / `SYNC_SECRET` | Não criados — na hora do deploy, com o Marcelo (EDIT_PASSWORD = a mesma do Coruja) |

## A reconstrução (10/12/2026, autorizada pelo Marcelo)

- `client/` e `server/` escritos espelhando o Coruja (`~/workspace/coruja-nerd/cloudflare/coruja-nerd/`): cliente React (lista de viagens, página por viagem, preparação, cards, agenda, avaliações, modo de edição com senha, "Pedir ajuste") + Worker com as 28 ações do Viage + sync (`getSyncStatus`, `runSync`, `saveSyncConfig`, `exportSyncSnapshot`, `applySyncSnapshot`).
- Seed 0003 gerado por script da base canônica e validado localmente (FKs ligadas, idempotente). **Atenção**: a 0003 original falhou no D1 remoto por FK (o D1 não honra `PRAGMA foreign_keys=OFF` nas migrações); regenerada sem depender do PRAGMA — viagem entra com `item_id_principal/base` NULL e restaura via UPDATE no fim.
- **B1 resolvido**: o site usa `B1` (base canônica); o artefato já mostra `B1` (a ação `syncb1` foi aplicada do lado do app).
- `getstate` público (sem token) omite descartados e pedidos/permanências/monitoramento, como no artefato: V1 devolve 15 cards (2 descartados fora), B1 devolve 19 (B2 Rock do Mané descartado fora).

## Divergências conhecidas (base canônica × artefato, 10/12/2026)

- Agenda: artefato tem 29 blocos, base tem 26 — os 3 extras são da V1 e só existem no app ("Voo de ida LA 3627", "Manhã livre", "Manhã leve"). O sync (runSync) os levará ao D1 depois.
- Pedidos: os 2 pedidos "feito" da V1 vivem só no artefato; a base tem 0. O sync os levará ao D1 depois.
- Mídias: os 3 arquivos em `~/workspace/viage/midia/` são caminhos locais, não links — o app só aceita mídia por link. Para exibir as fotos no site público é preciso hospedá-las (ex.: repo público de imagens + jsDelivr, como o Coruja) — pendente.
- Gostos: a base tem 7 (inclui o de Brasília sobre classificação etária); o artefato tem 6. O sync reconcilia.

## O bloqueio (decisão pendente) — RESOLVIDO 10/12/2026

O código-fonte do app Viage vivia só no artefato `viagens`. O Marcelo autorizou a reconstrução em 10/12/2026 e ela foi feita (ver acima).

## O bloqueio (decisão pendente)

O código-fonte do app Viage vive só no artefato `viagens`, e o código de
um artefato não pode ser lido diretamente. Não existe cópia em arquivos
nem repositório GitHub. Por isso **não foi feito rebuild do app aqui**:
reconstruir o cliente + servidor do zero é um trabalho grande (foi o que
aconteceu com o Coruja — a cópia em
`~/workspace/coruja-nerd/cloudflare/coruja-nerd/` foi escrita como
adaptação, em fases) e precisa de decisão explícita do Marcelo.

O que já está pronto para essa reconstrução:

- **Esquema**: `~/workspace/viage/schema-viage.sql` (MySQL) e o DDL
  SQLite em `~/workspace/viage/build_viage_db.py` — a migração 0001
  deste projeto é cópia dele.
- **Dados**: base canônica `~/workspace/viage/viage.db` (V1 + B1) e a
  ação `getstate` do artefato `viagens`, que devolve todas as viagens
  com cards, preparação, agenda, gostos, pedidos, pessoas, companhias,
  relatos, mídias e permanências num único JSON. É o caminho de
  exportação para semear o D1 (como a Fase 7 do Coruja).
- **Contrato de sync**: espelhar `scripts/sync/README.md` do Coruja
  (snapshot v1, mescla last-write-wins por registro, tombstones,
  `SYNC_SECRET` em `Authorization: Bearer`, endpoints
  `GET /sync/export` e `POST /sync/import`). O artefato Viage ainda NÃO
  tem as ações de sync (`getSyncStatus`, `runSync`, `saveSyncConfig`,
  `exportSyncSnapshot`, `applySyncSnapshot`) — elas precisam ser
  adicionadas ao artefato quando a reconstrução for autorizada.
- **Senha**: a mesma senha de edição do Coruja (decisão do Marcelo,
  10/12/2026). Nunca registrar o valor; chega transitoriamente no deploy.

## Observação — divergência de código da B1 (10/12/2026)

A viagem de Brasília está como `Cod_viag = "B1"` na base canônica, mas
o artefato a mostra com código `"V2"` (o `addtrip` do app numera a
próxima viagem como V2). Reconciliar antes de semear o D1 — a B1 ainda
estava sendo montada por outro agente quando esta infra foi criada.

## Próximos passos (depois da decisão)

1. Autorizar a reconstrução do app em arquivos (`client/` + `server/`,
   espelhando a estrutura do Coruja) e o repositório `marcelodilin/viage`.
2. Semear o D1 com V1 + B1 (via `getstate`, após a B1 pronta).
3. `wrangler deploy` (Worker `viage-api`).
4. Conectar o repo ao Pages: build `bun run build:client`, saída
   `client/dist`, `VITE_API_URL` com a URL do Worker.
5. Criar `EDIT_PASSWORD` (mesma do Coruja) e `SYNC_SECRET` no Worker.
6. DNS: CNAME `viage → viage.pages.dev` no registro.br (Marcelo, no
   navegador dele) + domínio customizado no Pages.
7. Verificar: `viage.marcelodilin.com.br` no ar com V1 e B1, e o login
   de edição funcionando com a senha.

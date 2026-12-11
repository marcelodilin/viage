// Viage — cliente React (espelho do cliente do Coruja Nerd).
//
// Telas: lista de viagens → página por viagem (painel-resumo, destaque do
// evento principal, preparação, cards vivos, agenda, avaliações, relatos).
// Tudo vem da API (`getstate`: pública sem token, completa com token de
// edição); sem viagens, as telas mostram estados vazios — nada é inventado.
// O modo de edição vive atrás do lápis + senha validada no servidor,
// como no Coruja; o botão "Pedir ajuste" salva um pedido (vira item a
// confirmar na caixa de pedidos, visível no modo de edição).
//
// Sem mapas de CDN: nenhum Leaflet/OpenStreetMap — endereços são texto.

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "./safe-area";
import { api, type ApiResponse } from "./api";

// Tipos das entidades, derivados do contrato do servidor
// (`server/src/actions.ts`, ação `getstate`) — sem contrato local.
type GetStateResponse = ApiResponse<typeof api, "getstate">;
type Viagem = GetStateResponse["viagens"][number];
type Item = Viagem["itens"][number];
type ItemStatus = Item["status"];
type ItemTipo = Item["tipo"];
type Avaliacao = NonNullable<Item["avaliacao"]>;
type AgendaBloco = Viagem["agenda"][number];
type Preparacao = Viagem["preparacao"][number];
type Pedido = GetStateResponse["pedidos"][number];
type PedidoStatus = Pedido["status"];

const TOKEN_KEY = "viage-edit-token";

function storedToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Formatação de datas (o banco guarda "YYYY-MM-DD" e "YYYY-MM-DD HH:MM").
// O parse é manual (ano/mês/dia locais) para o fuso não empurrar o dia.
// ---------------------------------------------------------------------------

function parseDate(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fmtDate(s: string): string {
  const d = parseDate(s);
  if (!d) return s;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}

function fmtDay(s: string): string {
  const d = parseDate(s);
  if (!d) return s;
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "long",
  }).format(d);
}

function fmtTime(s: string): string {
  const m = /(\d{2}):(\d{2})/.exec(s);
  return m ? `${m[1]}:${m[2]}` : "";
}

function fmtDateTime(s: string): string {
  const d = parseDate(s);
  const t = fmtTime(s);
  if (!d) return s;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return t ? `${dd}/${mm} ${t}` : `${dd}/${mm}`;
}

function tripDays(v: Viagem): number {
  const a = parseDate(v.dtInicio);
  const b = parseDate(v.dtFim);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
}

function formatBRL(n: number): string {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// ---------------------------------------------------------------------------
// Rótulos dos domínios
// ---------------------------------------------------------------------------

const TIPO_LABEL: Record<ItemTipo, string> = {
  FESTIVAL: "Festival",
  RESTAURANTE: "Restaurante",
  SHOW: "Show",
  EXPOSICAO: "Exposição",
  PASSEIO: "Passeio",
  NATUREZA: "Natureza",
  BAR_PUB: "Bar / Pub",
  HOSPEDAGEM: "Hospedagem",
  TRANSPORTE: "Transporte",
};

const STATUS_LABEL: Record<ItemStatus, string> = {
  SUGERIDO: "Sugerido",
  APROVADO: "Aprovado",
  NA_PROGRAMACAO: "Na programação",
  FEITO: "Feito",
  DESCARTADO_VIAGEM: "Descartado nesta viagem",
  DESCARTADO_DEFINITIVO: "Descartado definitivo",
};

const STATUS_OPTIONS: ItemStatus[] = [
  "SUGERIDO",
  "APROVADO",
  "NA_PROGRAMACAO",
  "FEITO",
  "DESCARTADO_VIAGEM",
  "DESCARTADO_DEFINITIVO",
];

// Fluxo de pedidos do servidor: A_CONFIRMAR → EXECUTAR → FEITO / CANCELADO.
const PEDIDO_LABEL: Record<PedidoStatus, string> = {
  A_CONFIRMAR: "A confirmar",
  EXECUTAR: "Em execução",
  FEITO: "Feito",
  CANCELADO: "Cancelado",
};

const TRANSPORTE_LABEL: Record<string, string> = {
  AVIAO: "Avião",
  CARRO: "Carro",
  MISTO: "Misto",
  OUTRO: "Outro",
};

function isDescartado(s: ItemStatus): boolean {
  return s === "DESCARTADO_VIAGEM" || s === "DESCARTADO_DEFINITIVO";
}

// Busca por texto sem caixa e sem acentos ("cafe" acha "café").
function normalizeSearchText(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function itemMatchesSearch(item: Item, query: string): boolean {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = normalizeSearchText(
    `${item.cod} ${item.nome} ${item.descricao ?? ""} ${item.endereco ?? ""} ${TIPO_LABEL[item.tipo]}`,
  );
  return words.every((w) => haystack.includes(w));
}

// ---------------------------------------------------------------------------
// Componentes pequenos
// ---------------------------------------------------------------------------

function TextSearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="text-search-wrap">
      <div className="text-search">
        <span className="text-search-icon" aria-hidden="true">
          ⌕
        </span>
        <input
          type="search"
          className="text-search-input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        {value && (
          <button
            type="button"
            className="text-search-clear"
            aria-label="Limpar a busca por texto"
            onClick={() => onChange("")}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

function Stars({ n }: { n: number }) {
  return (
    <span className="stars" aria-label={`${n} de 5 estrelas`}>
      {"★".repeat(n)}
      {"☆".repeat(5 - n)}
    </span>
  );
}

function Cifroes({ n }: { n: number }) {
  return (
    <span className="cifroes" aria-label={`${n} de 4 cifrões`}>
      {"$".repeat(n)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Formulário de avaliação pós-visita (só no modo de edição)
// ---------------------------------------------------------------------------

type AvalDraft = {
  estrelas: string;
  cifroes: string;
  valPago: string;
  destaque: string;
  comentario: string;
};

function draftFromAvaliacao(a: Avaliacao | null): AvalDraft {
  return {
    estrelas: a?.estrelas != null ? String(a.estrelas) : "",
    cifroes: a?.cifroes != null ? String(a.cifroes) : "",
    valPago: a?.valPago != null ? String(a.valPago) : "",
    destaque: a?.destaque ?? "",
    comentario: a?.comentario ?? "",
  };
}

function AvalForm({
  item,
  onSave,
  saving,
  saved,
  error,
}: {
  item: Item;
  onSave: (draft: AvalDraft) => void;
  saving: boolean;
  saved: boolean;
  error: string | null;
}) {
  const [draft, setDraft] = useState<AvalDraft>(() =>
    draftFromAvaliacao(item.avaliacao),
  );
  const patch = (p: Partial<AvalDraft>) =>
    setDraft((d) => ({ ...d, ...p }));
  return (
    <div>
      <h4>Avaliação pós-visita</h4>
      <div className="aval-form-grid">
        <div>
          <label className="edit-label" htmlFor={`est-${item.cod}`}>
            Nota (1 a 5)
          </label>
          <select
            id={`est-${item.cod}`}
            className="edit-input"
            value={draft.estrelas}
            onChange={(e) => patch({ estrelas: e.target.value })}
          >
            <option value="">Sem nota</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={String(n)}>
                {n} estrela{n > 1 ? "s" : ""}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="edit-label" htmlFor={`cif-${item.cod}`}>
            Preço (1 a 4 cifrões)
          </label>
          <select
            id={`cif-${item.cod}`}
            className="edit-input"
            value={draft.cifroes}
            onChange={(e) => patch({ cifroes: e.target.value })}
          >
            <option value="">Sem preço</option>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={String(n)}>
                {"$".repeat(n)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <label className="edit-label" htmlFor={`val-${item.cod}`}>
        Valor pago (R$)
      </label>
      <input
        id={`val-${item.cod}`}
        className="edit-input"
        type="number"
        min="0"
        step="0.01"
        inputMode="decimal"
        value={draft.valPago}
        onChange={(e) => patch({ valPago: e.target.value })}
        placeholder="Ex.: 89,90"
      />
      <label className="edit-label" htmlFor={`des-${item.cod}`}>
        O que marcou
      </label>
      <input
        id={`des-${item.cod}`}
        className="edit-input"
        type="text"
        value={draft.destaque}
        onChange={(e) => patch({ destaque: e.target.value })}
        placeholder="O destaque da visita"
      />
      <label className="edit-label" htmlFor={`com-${item.cod}`}>
        Comentário
      </label>
      <textarea
        id={`com-${item.cod}`}
        className="edit-textarea"
        value={draft.comentario}
        onChange={(e) => patch({ comentario: e.target.value })}
        placeholder="Como foi, o que valeu, o que não volta"
      />
      <div className="edit-actions">
        <button
          type="button"
          className="btn-save"
          disabled={saving}
          onClick={() => onSave(draft)}
        >
          {saving ? "Salvando…" : "Salvar avaliação"}
        </button>
        {saved && <span className="save-state ok">Salvo.</span>}
        {error && <span className="save-state err">{error}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Card vivo
// ---------------------------------------------------------------------------

function ItemCard({
  item,
  viagemCod,
  editing,
  token,
  open,
  onToggleOpen,
  onItemSaved,
}: {
  item: Item;
  viagemCod: string;
  editing: boolean;
  token: string | null;
  open: boolean;
  onToggleOpen: () => void;
  onItemSaved: () => void;
}) {
  const [avalSaved, setAvalSaved] = useState(false);
  const [avalError, setAvalError] = useState<string | null>(null);

  const updateCard = useMutation({
    mutationFn: async (args: {
      status?: ItemStatus;
      jaFui?: boolean;
    }) =>
      await api.updatecard({
        token: token ?? "",
        itemId: item.id,
        ...args,
      }),
    onSuccess: () => onItemSaved(),
  });

  const saveAval = useMutation({
    mutationFn: async (draft: AvalDraft) =>
      await api.saverating({
        token: token ?? "",
        itemId: item.id,
        estrelas: draft.estrelas ? Number(draft.estrelas) : null,
        cifroes: draft.cifroes ? Number(draft.cifroes) : null,
        valorPago: draft.valPago ? Number(draft.valPago) : null,
        destaque: draft.destaque.trim() || null,
        comentario: draft.comentario.trim() || null,
      }),
    onSuccess: () => {
      setAvalSaved(true);
      setAvalError(null);
      onItemSaved();
    },
    onError: (error) => {
      setAvalError(
        error instanceof Error
          ? error.message
          : "Não foi possível salvar a avaliação.",
      );
    },
  });

  return (
    <article className={`card${editing ? " editing" : ""}`}>
      <div className="card-head">
        <span
          className={`card-code tipo-${item.tipo}`}
          title={`${TIPO_LABEL[item.tipo]} — ${item.cod}`}
        >
          {item.cod}
        </span>
        <h3 className="card-title">
          <button type="button" onClick={onToggleOpen} aria-expanded={open}>
            {item.nome}
          </button>
        </h3>
      </div>
      {item.descricao && <p className="card-desc">{item.descricao}</p>}
      <div className="card-foot">
        <span className={`status-badge st-${item.status}`}>
          {STATUS_LABEL[item.status]}
        </span>
        {item.jaFui && (
          <span className="ja-fui">
            ✓ Já fui{item.dtVisita ? ` · ${fmtDate(item.dtVisita)}` : ""}
          </span>
        )}
        {item.classico && <span className="classico-tag">Clássico</span>}
        <button
          type="button"
          className="btn-open"
          onClick={onToggleOpen}
          aria-expanded={open}
        >
          {open ? "Fechar" : "Ver mais"}
        </button>
      </div>
      {open && (
        <div className="card-detail">
          {(item.endereco || item.horarios || item.precos || item.reserva) && (
            <dl className="card-meta">
              {item.endereco && (
                <>
                  <dt>Endereço</dt>
                  <dd>{item.endereco}</dd>
                </>
              )}
              {item.horarios && (
                <>
                  <dt>Horários</dt>
                  <dd>{item.horarios}</dd>
                </>
              )}
              {item.precos && (
                <>
                  <dt>Preços</dt>
                  <dd>{item.precos}</dd>
                </>
              )}
              {item.reserva && (
                <>
                  <dt>Reserva</dt>
                  <dd>{item.reserva}</dd>
                </>
              )}
            </dl>
          )}
          {(item.urlOficial || item.urlFonte) && (
            <p className="card-meta">
              {item.urlOficial && (
                <a href={item.urlOficial} target="_blank" rel="noopener">
                  Site oficial ↗
                </a>
              )}
              {item.urlFonte && (
                <a href={item.urlFonte} target="_blank" rel="noopener">
                  Saiba mais ↗
                </a>
              )}
            </p>
          )}
          {item.avaliacao && (
            <div>
              <h4>Avaliação pós-visita</h4>
              <p>
                {item.avaliacao.estrelas != null && (
                  <Stars n={item.avaliacao.estrelas} />
                )}{" "}
                {item.avaliacao.cifroes != null && (
                  <Cifroes n={item.avaliacao.cifroes} />
                )}{" "}
                {item.avaliacao.valPago != null && (
                  <span className="aval-valor">
                    · {formatBRL(item.avaliacao.valPago)}
                  </span>
                )}
              </p>
              {item.avaliacao.destaque && (
                <p>
                  <span className="aval-destaque">
                    {item.avaliacao.destaque}
                  </span>
                </p>
              )}
              {item.avaliacao.comentario && (
                <p>{item.avaliacao.comentario}</p>
              )}
            </div>
          )}
          {editing && (
            <div>
              <h4>Editar card</h4>
              <label
                className="edit-label"
                htmlFor={`status-${viagemCod}-${item.cod}`}
              >
                Status
              </label>
              <select
                id={`status-${viagemCod}-${item.cod}`}
                className="edit-input"
                value={item.status}
                disabled={updateCard.isPending}
                onChange={(e) => {
                  updateCard.mutate({
                    status: e.target.value as ItemStatus,
                  });
                }}
              >
                {STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
              <label
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  marginTop: 10,
                  fontWeight: 600,
                  fontSize: ".92rem",
                }}
              >
                <input
                  type="checkbox"
                  checked={item.jaFui}
                  disabled={updateCard.isPending}
                  onChange={(e) =>
                    updateCard.mutate({ jaFui: e.target.checked })
                  }
                />
                Já fui (marca a visita)
              </label>
              {updateCard.isError && (
                <p className="field-error">
                  {updateCard.error instanceof Error
                    ? updateCard.error.message
                    : "Não foi possível salvar."}
                </p>
              )}
              <AvalForm
                item={item}
                saving={saveAval.isPending}
                saved={avalSaved}
                error={avalError}
                onSave={(draft) => {
                  setAvalSaved(false);
                  saveAval.mutate(draft);
                }}
              />
            </div>
          )}
        </div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

type View = { kind: "lista" } | { kind: "viagem"; cod: string };

export function App() {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(() => storedToken());
  const [editing, setEditing] = useState<boolean>(() => storedToken() !== null);
  const [view, setView] = useState<View>({ kind: "lista" });

  // Filtros dos cards
  const [filterTipo, setFilterTipo] = useState<string>("todos");
  const [filterStatus, setFilterStatus] = useState<string>("ativos");
  const [searchText, setSearchText] = useState("");
  const [openCard, setOpenCard] = useState<string | null>(null);

  // Login
  const [loginOpen, setLoginOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);

  // Pedir ajuste
  const [pedidoOpen, setPedidoOpen] = useState(false);
  const [pedidoViag, setPedidoViag] = useState<string>("");
  const [pedidoText, setPedidoText] = useState("");
  const [pedidoError, setPedidoError] = useState<string | null>(null);
  const [pedidoSent, setPedidoSent] = useState(false);

  const savedScroll = useRef(0);

  const clearSession = () => {
    try {
      window.sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* sessão indisponível */
    }
    setToken(null);
    setEditing(false);
    setLoginOpen(false);
  };

  const handleAuthError = (error: unknown) => {
    if (
      error instanceof Error &&
      error.message.includes("Sessão de edição inválida")
    ) {
      clearSession();
    }
  };

  const login = useMutation({
    mutationFn: async (pw: string) => await api.login({ password: pw }),
    onSuccess: (data) => {
      if (data.ok && data.token) {
        try {
          window.sessionStorage.setItem(TOKEN_KEY, data.token);
        } catch {
          /* sessão indisponível */
        }
        setToken(data.token);
        setEditing(true);
        setLoginOpen(false);
        setPassword("");
        setLoginError(null);
        window.scrollTo(0, 0);
      } else {
        setLoginError("Senha incorreta. Nada muda — tente de novo.");
      }
    },
    onError: (error) => {
      setLoginError(
        error instanceof Error
          ? error.message
          : "Não foi possível entrar. Tente de novo.",
      );
    },
  });

  const logout = useMutation({
    mutationFn: async (t: string) => await api.logout({ token: t }),
    onSettled: () => {
      clearSession();
      queryClient.invalidateQueries({ queryKey: ["publicState"] });
    },
  });

  // ---- Consultas ------------------------------------------------------------
  // O `getstate` com token devolve a visão completa (admin); sem token,
  // só a visão pública — não há ação `getAdminState` separada.
  const publicState = useQuery({
    queryKey: ["publicState"],
    queryFn: () => api.getstate({}),
  });

  const adminState = useQuery({
    queryKey: ["adminState", token],
    queryFn: () => api.getstate({ token: token ?? "" }),
    enabled: editing && !!token,
  });

  // Token guardado que o servidor não reconhece mais: volta à visão pública.
  useEffect(() => {
    if (editing && adminState.isError) {
      handleAuthError(adminState.error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, adminState.isError]);

  // Ordenação do Viage (regra 11/12/2026): sempre da data mais recente para a menos.
  const viagens: Viagem[] = useMemo(
    () =>
      [
        ...((editing ? adminState.data?.viagens : publicState.data?.viagens) ??
          publicState.data?.viagens ??
          []),
      ].sort((a, b) => (a.dtInicio < b.dtInicio ? 1 : a.dtInicio > b.dtInicio ? -1 : 0)),
    [editing, adminState.data, publicState.data],
  );
  const pedidos: Pedido[] = adminState.data?.pedidos ?? [];
  const loading = editing ? adminState.isPending : publicState.isPending;
  const loadError = editing ? adminState.error : publicState.error;

  const selected: Viagem | null =
    view.kind === "viagem"
      ? (viagens.find((v) => v.cod === view.cod) ?? null)
      : null;

  const invalidateState = () => {
    queryClient.invalidateQueries({ queryKey: ["publicState"] });
    queryClient.invalidateQueries({ queryKey: ["adminState"] });
  };

  const togglePrep = useMutation({
    mutationFn: async (args: { prepId: number }) =>
      await api.toggleprepdone({
        token: token ?? "",
        prepId: args.prepId,
      }),
    onSuccess: invalidateState,
    onError: (error) => handleAuthError(error),
  });

  const savePedido = useMutation({
    mutationFn: async (args: { codViag: string | null; descricao: string }) =>
      await api.submitrequest({
        viagemCodigo: args.codViag ?? undefined,
        pedido: args.descricao,
      }),
    onSuccess: () => {
      setPedidoSent(true);
      setPedidoError(null);
      setPedidoText("");
      queryClient.invalidateQueries({ queryKey: ["adminState"] });
    },
    onError: (error) => {
      setPedidoError(
        error instanceof Error
          ? error.message
          : "Não foi possível salvar o pedido. Tente de novo.",
      );
    },
  });

  function openTrip(cod: string) {
    savedScroll.current = window.scrollY || 0;
    setView({ kind: "viagem", cod });
    setFilterTipo("todos");
    setFilterStatus("ativos");
    setSearchText("");
    setOpenCard(null);
    setPedidoViag(cod);
    window.scrollTo(0, 0);
  }

  function backToList() {
    setView({ kind: "lista" });
    requestAnimationFrame(() => window.scrollTo(0, savedScroll.current || 0));
  }

  function openPedido(codViag: string) {
    setPedidoViag(codViag);
    setPedidoText("");
    setPedidoError(null);
    setPedidoSent(false);
    setPedidoOpen(true);
  }

  // ---- Derivados da viagem selecionada --------------------------------------
  const tipoCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of selected?.itens ?? []) {
      map.set(it.tipo, (map.get(it.tipo) ?? 0) + 1);
    }
    return [...map.entries()]
      .map(([tipo, count]) => ({ tipo: tipo as ItemTipo, count }))
      .sort((a, b) => b.count - a.count);
  }, [selected]);

  const searching = searchText.trim() !== "";
  const filtersActive = searching || filterTipo !== "todos" || filterStatus !== "ativos";

  const visibleItems = useMemo(() => {
    if (!selected) return [];
    let list = selected.itens;
    if (filterStatus === "ativos") {
      list = list.filter((it) => !isDescartado(it.status));
    } else if (filterStatus !== "todos") {
      list = list.filter((it) => it.status === filterStatus);
    }
    if (filterTipo !== "todos") {
      list = list.filter((it) => it.tipo === filterTipo);
    }
    if (searching) {
      list = list.filter((it) => itemMatchesSearch(it, searchText.trim()));
    }
    // Ordem viva: na programação e feitos primeiro, sugeridos depois,
    // descartados por último; dentro do grupo, pela ordem do card.
    return [...list].sort((a, b) => {
      const rank = (s: ItemStatus) =>
        s === "NA_PROGRAMACAO" ? 0 : s === "FEITO" ? 1 : s === "APROVADO" ? 2 : s === "SUGERIDO" ? 3 : 4;
      return rank(a.status) - rank(b.status) || a.ordem - b.ordem;
    });
  }, [selected, filterStatus, filterTipo, searching, searchText]);

  const hiddenDescartados = useMemo(() => {
    if (!selected) return 0;
    return selected.itens.filter((it) => isDescartado(it.status)).length;
  }, [selected]);

  const agendaByDay = useMemo(() => {
    const groups = new Map<string, AgendaBloco[]>();
    for (const b of selected?.agenda ?? []) {
      const day = b.dtInicio.slice(0, 10);
      const arr = groups.get(day);
      if (arr) arr.push(b);
      else groups.set(day, [b]);
    }
    return [...groups.entries()]
      // Dias da agenda também da data mais recente para a menos; dentro do dia,
      // a programação segue cronológica (a ordem do dia).
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .map(([day, blocos]) => ({
        day,
        blocos: [...blocos].sort((x, y) =>
          x.dtInicio < y.dtInicio ? -1 : x.dtInicio > y.dtInicio ? 1 : 0,
        ),
      }));
  }, [selected]);

  const prepDone = selected?.preparacao.filter((p) => p.feito).length ?? 0;
  const prepTotal = selected?.preparacao.length ?? 0;

  const avaliados = useMemo(
    () => (selected?.itens ?? []).filter((it) => it.avaliacao != null),
    [selected],
  );

  const itemByCod = (cod: string | null): Item | null => {
    if (!cod || !selected) return null;
    return selected.itens.find((it) => it.cod === cod) ?? null;
  };

  // ---- Render -----------------------------------------------------------------

  const headerTitle =
    view.kind === "viagem" && selected
      ? `${selected.local} — ${selected.cod}`
      : "Viage";

  return (
    <div className="min-h-screen" style={{ background: "var(--bg)" }}>
      <SafeAreaTopScrim backgroundColor="#0a2e3f" />

      <header className="masthead">
        <div className="vg-container">
          <div className="masthead-inner">
            <div className="masthead-text">
              <p className="brand-line">Viage</p>
              <h1>{headerTitle}</h1>
              {view.kind === "viagem" && selected && (
                <div className="meta-row">
                  <span className="meta-pill">
                    {fmtDate(selected.dtInicio)} – {fmtDate(selected.dtFim)}
                  </span>
                  <span className="meta-pill">
                    {TRANSPORTE_LABEL[selected.transporte] ?? selected.transporte}
                  </span>
                </div>
              )}
            </div>
            {!editing && (
              <button
                type="button"
                className="pencil-btn"
                aria-label="Entrar no modo de edição"
                title="Modo de edição"
                onClick={() => {
                  setLoginError(null);
                  setLoginOpen(true);
                }}
              >
                ✎
              </button>
            )}
          </div>
        </div>
      </header>

      {editing && (
        <div className="edit-banner">
          <div className="vg-container">
            <span className="eb-title">Modo de edição</span>
            <span className="eb-hint">
              Você pode marcar a preparação, mudar o status dos cards e salvar
              avaliações.
            </span>
            <button
              type="button"
              className="btn-done"
              disabled={logout.isPending}
              onClick={() => token && logout.mutate(token)}
            >
              Sair da edição
            </button>
          </div>
        </div>
      )}

      {view.kind === "viagem" && (
        <div className="voltar-bar">
          <div className="vg-container">
            <button type="button" className="voltar-link" onClick={backToList}>
              ← Todas as viagens
            </button>
          </div>
        </div>
      )}

      <main className="vg-container">
        {loading && (
          <section className="block">
            <div className="empty">
              <strong>Carregando…</strong>
              Buscando as viagens no servidor.
            </div>
          </section>
        )}

        {!loading && loadError && (
          <section className="block">
            <div className="empty">
              <strong>Não foi possível carregar as viagens.</strong>
              {loadError instanceof Error
                ? loadError.message
                : "Tente de novo."}
            </div>
          </section>
        )}

        {!loading && !loadError && view.kind === "lista" && (
          <>
            <section className="block">
              <div className="block-head">
                <h2>Minhas viagens</h2>
                <span className="hint">
                  {viagens.length === 0
                    ? "nenhuma viagem"
                    : `${viagens.length} ${viagens.length === 1 ? "viagem" : "viagens"}`}
                </span>
              </div>
              {viagens.length === 0 ? (
                <div className="empty">
                  <strong>Nenhuma viagem por aqui ainda.</strong>
                  Quando uma viagem for criada, ela aparece aqui com os cards,
                  a agenda e a preparação.
                </div>
              ) : (
                <div className="trip-list">
                  {viagens.map((v) => {
                    const naProg = v.itens.filter(
                      (it) => it.status === "NA_PROGRAMACAO",
                    ).length;
                    const feitos = v.itens.filter(
                      (it) => it.status === "FEITO" || it.jaFui,
                    ).length;
                    return (
                      <button
                        key={v.cod}
                        type="button"
                        className="trip-card"
                        onClick={() => openTrip(v.cod)}
                      >
                        <span className="trip-top">
                          <span className="trip-code">{v.cod}</span>
                          <span className="trip-name">{v.nome}</span>
                        </span>
                        <p className="trip-meta">
                          {v.local} · {fmtDate(v.dtInicio)} –{" "}
                          {fmtDate(v.dtFim)}
                          {tripDays(v) > 0 ? ` · ${tripDays(v)} dias` : ""} ·{" "}
                          {TRANSPORTE_LABEL[v.transporte] ?? v.transporte}
                        </p>
                        {v.descricao && (
                          <p className="trip-meta">{v.descricao}</p>
                        )}
                        <span className="trip-counts">
                          <span className="count-pill">
                            {v.itens.length} cards
                          </span>
                          <span className="count-pill">
                            {naProg} na programação
                          </span>
                          <span className="count-pill">{feitos} feitos</span>
                          <span className="count-pill">
                            {v.preparacao.length} itens de preparação
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {!loading && !loadError && view.kind === "viagem" && selected && (
          <>
            {/* Painel-resumo */}
            <section className="block">
              <div className="block-head">
                <h2>{selected.nome}</h2>
                <span className="hint">{selected.cod}</span>
              </div>
              <div className="resumo-grid">
                <div className="resumo-item">
                  <div className="k">Destino</div>
                  <div className="v">{selected.local}</div>
                </div>
                <div className="resumo-item">
                  <div className="k">Datas</div>
                  <div className="v">
                    {fmtDate(selected.dtInicio)} – {fmtDate(selected.dtFim)}
                    {tripDays(selected) > 0 && (
                      <small>{tripDays(selected)} dias</small>
                    )}
                  </div>
                </div>
                <div className="resumo-item">
                  <div className="k">Transporte</div>
                  <div className="v">
                    {TRANSPORTE_LABEL[selected.transporte] ??
                      selected.transporte}
                  </div>
                </div>
                <div className="resumo-item">
                  <div className="k">Quem vai</div>
                  <div className="v">
                    {selected.participantes.length === 0
                      ? "Só eu"
                      : selected.participantes
                          .map(
                            (p) =>
                              `${p.apelido ?? p.nome}${p.papel === "PARCIAL" ? " (parcial)" : ""}`,
                          )
                          .join(", ")}
                  </div>
                </div>
              </div>
              {selected.descricao && (
                <p className="trip-desc">{selected.descricao}</p>
              )}
            </section>

            {/* Destaque do evento principal */}
            {selected.principal && (
              <section className="block">
                <div className="destaque">
                  <span className="dk">Evento principal</span>
                  <h3>{selected.principal.nome}</h3>
                  {selected.principal.descricao && (
                    <p>{selected.principal.descricao}</p>
                  )}
                  <span className="d-code">
                    {selected.principal.cod} ·{" "}
                    {TIPO_LABEL[selected.principal.tipo]} ·{" "}
                    {STATUS_LABEL[selected.principal.status]}
                  </span>
                </div>
              </section>
            )}

            {/* Preparação */}
            <section className="block">
              <div className="block-head">
                <h2>Preparação</h2>
                <span className="prep-progress">
                  {prepDone}/{prepTotal} prontos
                </span>
              </div>
              {prepTotal === 0 ? (
                <div className="empty">
                  <strong>Nada para preparar ainda.</strong>
                  Os itens de preparação desta viagem aparecem aqui.
                </div>
              ) : (
                <div className="prep-list">
                  {selected.preparacao.map((p: Preparacao) => (
                    <label key={p.cod} className={`prep-row${p.feito ? " done" : ""}`}>
                      <input
                        type="checkbox"
                        checked={p.feito}
                        disabled={!editing || togglePrep.isPending}
                        onChange={() =>
                          togglePrep.mutate({ prepId: p.id })
                        }
                      />
                      <span className="prep-main">
                        <span className="prep-code">{p.cod}</span>
                        <span className="prep-text">{p.descricao}</span>
                        {p.dtLimite && (
                          <span className="prep-limit">
                            até {fmtDateTime(p.dtLimite)}
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {!editing && prepTotal > 0 && (
                <p className="hint" style={{ marginTop: 6 }}>
                  Marcar os itens é coisa do modo de edição (lápis, no topo).
                </p>
              )}
            </section>

            {/* Cards vivos */}
            <section className="block">
              <div className="block-head">
                <h2>Cards da viagem</h2>
                <span className="hint">
                  {selected.itens.length} cards
                </span>
              </div>
              <TextSearchField
                value={searchText}
                onChange={setSearchText}
                placeholder="Buscar por nome, lugar ou código (ex.: R1)"
              />
              <div className="chip-row" role="group" aria-label="Filtrar por tipo">
                <button
                  type="button"
                  className="chip"
                  aria-pressed={filterTipo === "todos"}
                  onClick={() => setFilterTipo("todos")}
                >
                  Todos <span className="count">{selected.itens.length}</span>
                </button>
                {tipoCounts.map(({ tipo, count }) => (
                  <button
                    key={tipo}
                    type="button"
                    className="chip"
                    aria-pressed={filterTipo === tipo}
                    onClick={() => setFilterTipo(tipo)}
                  >
                    {TIPO_LABEL[tipo]} <span className="count">{count}</span>
                  </button>
                ))}
                <select
                  className="status-select"
                  aria-label="Filtrar por status"
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                >
                  <option value="ativos">Status: ativos</option>
                  <option value="todos">Status: todos</option>
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
              {filtersActive && (
                <div className="filter-bar on">
                  <span>
                    {visibleItems.length}{" "}
                    {visibleItems.length === 1 ? "card" : "cards"}
                    {searching ? " · com busca" : ""}
                    {filterTipo !== "todos"
                      ? ` · ${TIPO_LABEL[filterTipo as ItemTipo]}`
                      : ""}
                    {filterStatus !== "ativos"
                      ? ` · ${filterStatus === "todos" ? "todos os status" : STATUS_LABEL[filterStatus as ItemStatus]}`
                      : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterTipo("todos");
                      setFilterStatus("ativos");
                      setSearchText("");
                    }}
                  >
                    Limpar filtros
                  </button>
                </div>
              )}
              {!filtersActive && hiddenDescartados > 0 && (
                <p className="result-count">
                  {hiddenDescartados}{" "}
                  {hiddenDescartados === 1 ? "card descartado" : "cards descartados"}{" "}
                  oculto{hiddenDescartados === 1 ? "" : "s"} — escolha o status
                  para ver.
                </p>
              )}
              {visibleItems.length === 0 ? (
                <div className="empty">
                  <strong>Nenhum card por aqui.</strong>
                  {selected.itens.length === 0
                    ? "Esta viagem ainda não tem cards."
                    : "Nada bateu com os filtros — limpe a busca ou mude o tipo/status."}
                </div>
              ) : (
                visibleItems.map((item) => (
                  <ItemCard
                    key={item.cod}
                    item={item}
                    viagemCod={selected.cod}
                    editing={editing}
                    token={token}
                    open={openCard === item.cod}
                    onToggleOpen={() =>
                      setOpenCard((cur) => (cur === item.cod ? null : item.cod))
                    }
                    onItemSaved={invalidateState}
                  />
                ))
              )}
            </section>

            {/* Agenda */}
            <section className="block">
              <div className="block-head">
                <h2>Agenda</h2>
                <span className="hint">{selected.agenda.length} blocos</span>
              </div>
              {agendaByDay.length === 0 ? (
                <div className="empty">
                  <strong>Agenda vazia.</strong>
                  Os blocos do dia a dia desta viagem aparecem aqui.
                </div>
              ) : (
                agendaByDay.map(({ day, blocos }) => (
                  <div key={day} className="agenda-day">
                    <h3>{fmtDay(day)}</h3>
                    {blocos.map((b: AgendaBloco) => {
                      const item = itemByCod(b.itemCod);
                      return (
                        <div key={b.id} className="agenda-row">
                          <span className="agenda-time">
                            {fmtTime(b.dtInicio)}
                            {b.dtFim ? `–${fmtTime(b.dtFim)}` : ""}
                          </span>
                          <p>
                            {item && (
                              <span className="agenda-item-cod">
                                {item.cod} ·{" "}
                              </span>
                            )}
                            {b.descricao ?? item?.nome ?? "Bloco livre"}
                            {b.dtSaida && (
                              <span
                                style={{ color: "var(--muted)", fontSize: ".85rem" }}
                              >
                                {" "}
                                · sair às {fmtTime(b.dtSaida)}
                              </span>
                            )}
                          </p>
                          {b.solido && (
                            <span className="solido-tag">Sólido</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </section>

            {/* Avaliações pós-visita */}
            <section className="block">
              <div className="block-head">
                <h2>Avaliações pós-visita</h2>
                <span className="hint">
                  {avaliados.length === 0
                    ? "nenhuma ainda"
                    : `${avaliados.length} ${avaliados.length === 1 ? "avaliação" : "avaliações"}`}
                </span>
              </div>
              {avaliados.length === 0 ? (
                <div className="empty">
                  <strong>Nenhuma avaliação ainda.</strong>
                  Depois da visita, cada card ganha nota, preço e comentário —
                  no modo de edição.
                </div>
              ) : (
                avaliados.map((item) => {
                  const av = item.avaliacao;
                  if (!av) return null;
                  return (
                    <div key={item.cod} className="aval-box">
                      <div className="aval-head">
                        <strong>
                          {item.cod} · {item.nome}
                        </strong>
                        {av.estrelas != null && <Stars n={av.estrelas} />}
                        {av.cifroes != null && <Cifroes n={av.cifroes} />}
                        {av.valPago != null && (
                          <span className="aval-valor">
                            {formatBRL(av.valPago)}
                          </span>
                        )}
                      </div>
                      {av.destaque && (
                        <p>
                          <span className="aval-destaque">{av.destaque}</span>
                        </p>
                      )}
                      {av.comentario && <p>{av.comentario}</p>}
                      <p className="aval-valor">
                        Avaliado em {fmtDate(av.dtAvaliacao)}
                      </p>
                    </div>
                  );
                })
              )}
            </section>

            {/* Relatos */}
            {selected.relatos.length > 0 && (
              <section className="block">
                <div className="block-head">
                  <h2>Relatos</h2>
                </div>
                {selected.relatos.map((r) => (
                  <div key={r.id} className="relato">
                    <p>{r.texto}</p>
                    <p className="r-meta">
                      {r.itemCod ? `Sobre ${r.itemCod} · ` : ""}
                      {r.dtRelato ? fmtDate(r.dtRelato) : ""}
                    </p>
                  </div>
                ))}
              </section>
            )}

            {/* Pedidos (só no modo de edição) */}
            {editing && (
              <section className="block">
                <div className="block-head">
                  <h2>Pedidos a confirmar</h2>
                  <span className="hint">
                    {pedidos.filter((p) => p.status === "A_CONFIRMAR").length}{" "}
                    pendentes
                  </span>
                </div>
                {pedidos.length === 0 ? (
                  <div className="empty">
                    <strong>Nenhum pedido.</strong>
                    Os pedidos feitos pelo botão “Pedir ajuste” aparecem aqui.
                  </div>
                ) : (
                  pedidos
                    .filter((p) => p.codViag === selected.cod || !p.codViag)
                    .map((p) => (
                      <div key={p.id} className="pedido-row">
                        <p>{p.descricao}</p>
                        <p className="pedido-meta">
                          {PEDIDO_LABEL[p.status]} · {fmtDateTime(p.dtPedido)} ·{" "}
                          {p.origem}
                        </p>
                      </div>
                    ))
                )}
              </section>
            )}

            <button
              type="button"
              className="fab-pedir"
              onClick={() => openPedido(selected.cod)}
            >
              ✎ Pedir ajuste
            </button>
          </>
        )}

        {!loading && !loadError && view.kind === "viagem" && !selected && (
          <section className="block">
            <div className="empty">
              <strong>Viagem não encontrada.</strong>
              Ela pode ter sido removida — volte para a lista.
            </div>
            <p style={{ textAlign: "center" }}>
              <button
                type="button"
                className="btn-save"
                onClick={backToList}
              >
                Voltar para as viagens
              </button>
            </p>
          </section>
        )}
      </main>

      <footer className="site">
        <div className="vg-container">
          <p>
            <strong>Viage</strong> — as viagens do Marcelo, com cards, agenda
            e memória.
          </p>
        </div>
      </footer>

      {/* Login do modo de edição */}
      {loginOpen && (
        <div className="login-overlay" role="dialog" aria-modal="true" aria-label="Entrar no modo de edição">
          <div className="login-card">
            <h2>Modo de edição</h2>
            <p className="login-hint">
              Digite a senha de edição (a mesma do Coruja Nerd). A senha é
              validada no servidor — nada dela fica no navegador.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (password) login.mutate(password);
              }}
            >
              <label className="edit-label" htmlFor="viage-password">
                Senha de edição
              </label>
              <input
                id="viage-password"
                className="edit-input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
              />
              {loginError && <p className="field-error">{loginError}</p>}
              <div className="login-actions">
                <button
                  type="submit"
                  className="btn-save"
                  disabled={login.isPending || !password}
                >
                  {login.isPending ? "Entrando…" : "Entrar"}
                </button>
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => {
                    setLoginOpen(false);
                    setPassword("");
                    setLoginError(null);
                  }}
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pedir ajuste */}
      {pedidoOpen && (
        <div className="login-overlay" role="dialog" aria-modal="true" aria-label="Pedir ajuste">
          <div className="login-card">
            <h2>Pedir ajuste</h2>
            <p className="login-hint">
              Escreva o que precisa mudar — o pedido fica salvo como item a
              confirmar e o Zion aplica depois.
            </p>
            {viagens.length > 1 && (
              <>
                <label className="edit-label" htmlFor="pedido-viag">
                  Viagem
                </label>
                <select
                  id="pedido-viag"
                  className="edit-input"
                  value={pedidoViag}
                  onChange={(e) => setPedidoViag(e.target.value)}
                >
                  {viagens.map((v) => (
                    <option key={v.cod} value={v.cod}>
                      {v.cod} — {v.nome}
                    </option>
                  ))}
                </select>
              </>
            )}
            <label className="edit-label" htmlFor="pedido-texto">
              O que ajustar
            </label>
            <textarea
              id="pedido-texto"
              className="edit-textarea"
              value={pedidoText}
              onChange={(e) => setPedidoText(e.target.value)}
              placeholder="Ex.: trocar o restaurante de sexta por um italiano perto do hotel"
              autoFocus
            />
            {pedidoError && <p className="field-error">{pedidoError}</p>}
            {pedidoSent && (
              <p className="save-state ok" style={{ fontWeight: 700 }}>
                Pedido salvo — a confirmar.
              </p>
            )}
            <div className="login-actions">
              <button
                type="button"
                className="btn-save"
                disabled={savePedido.isPending || !pedidoText.trim()}
                onClick={() =>
                  savePedido.mutate({
                    codViag: pedidoViag || null,
                    descricao: pedidoText.trim(),
                  })
                }
              >
                {savePedido.isPending ? "Salvando…" : "Salvar pedido"}
              </button>
              <button
                type="button"
                className="btn-cancel"
                onClick={() => {
                  setPedidoOpen(false);
                  setPedidoText("");
                  setPedidoSent(false);
                  setPedidoError(null);
                }}
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

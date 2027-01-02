"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { DealAmountField, DealWonDialog } from "@/components/DealAmount";
import StyledDropdown from "@/components/StyledDropdown";
import { formatAmount } from "@/lib/ads-format";
import { parseDealAmount } from "@/lib/deal-amount";
import { useDialog } from "@/lib/use-dialog";

type PipelineStage = "new" | "in_progress" | "qualified" | "won" | "lost";

const STAGES: { key: PipelineStage; label: string }[] = [
  { key: "new", label: "Новый" },
  { key: "in_progress", label: "В работе" },
  { key: "qualified", label: "Квалифицирован" },
  { key: "won", label: "Успешно" },
  { key: "lost", label: "Отказ" },
];

const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<PipelineStage, string>;

// Незнакомые значения показываем как есть
const SOURCE_LABEL: Record<string, string> = {
  manual: "Вручную",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  web: "Сайт",
  meta_leadgen: "Meta Lead Ads",
};
const ROLE_LABEL = { admin: "админ", manager: "менеджер", viewer: "наблюдатель" } as const;
const MESSAGE_ROLE_LABEL: Record<string, string> = {
  user: "Клиент",
  assistant: "ИИ-продавец",
  operator: "Менеджер",
};
const CHANGED_BY_LABEL: Record<string, string> = {
  ai_sales_agent: "ИИ-продавец",
  "ai-voice-sales": "ИИ-обзвон",
  "system:ingest": "новая заявка",
};

type DealRow = {
  id: string;
  title: string;
  stage: PipelineStage;
  amount: number;
  currency: string;
  assignedToId: string | null;
  tags: string[];
  notes: string | null;
  source: string | null;
  adId: string | null;
  campaignId: string | null;
  ctwaClid: string | null;
  conversationId: string | null;
  createdAt: string;
  lead: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    channel: string | null;
    username: string | null;
  };
};

type CrmTaskRow = {
  id: string;
  title: string;
  dueAt: string | null;
  completed: boolean;
  externalCalendarEventId: string | null;
  createdAt: string;
};

type DealDetail = DealRow & {
  tasks?: CrmTaskRow[];
  stageHistory: Array<{
    id: string;
    fromStage: PipelineStage | null;
    toStage: PipelineStage;
    changedBy: string;
    note: string | null;
    createdAt: string;
  }>;
  conversation: {
    id: string;
    channel: string;
    messages: Array<{
      id: string;
      role: string;
      content: string;
      createdAt: string;
    }>;
  } | null;
};

type TeamMember = {
  id: string;
  email: string;
  name: string;
  role: "admin" | "manager" | "viewer";
};

type OutboxEventRow = {
  id: string;
  target: string;
  eventType: string;
  status: string;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string | null;
  createdAt: string;
};

type OutboxCounts = {
  pending: number;
  processing: number;
  sent: number;
  failed: number;
  skipped: number;
};

type Props = {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
  actorId: string;
  consultantEnabled: boolean;
  auditEnabled?: boolean;
  voiceEnabled?: boolean;
};

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const pad2 = (n: number) => String(n).padStart(2, "0");

const toLocalDateInput = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;

const daysAgoInput = (daysBack: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  return toLocalDateInput(d);
};

const toLocalDayBoundaryIso = (value: string, boundary: "start" | "end"): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const dt =
    boundary === "start"
      ? new Date(year, month, day, 0, 0, 0, 0)
      : new Date(year, month, day, 23, 59, 59, 999);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
};

export default function CrmBoardPanel({
  workspaceId,
  role,
  consultantEnabled,
  voiceEnabled = false,
}: Props) {
  const [deals, setDeals] = useState<DealRow[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [view, setView] = useState<"kanban" | "list">("kanban");
  const [q, setQ] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const filterWrapRef = useRef<HTMLDivElement>(null);
  const [adIdFilter, setAdIdFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  // Ошибки по сделкам: сбой одной не должен показаться в карточке другой
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});
  const [openErrorId, setOpenErrorId] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const loadSeq = useRef(0);
  const [selected, setSelected] = useState<DealDetail | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [outboxCounts, setOutboxCounts] = useState<OutboxCounts | null>(null);
  const [outboxEvents, setOutboxEvents] = useState<OutboxEventRow[]>([]);
  const [outboxOpen, setOutboxOpen] = useState(false);

  // Сделка, для которой спрашиваем сумму перед переводом в «Успешно»
  const [wonDeal, setWonDeal] = useState<DealRow | null>(null);

  // Модалка ручного создания сделки
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newLeadName, setNewLeadName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newAmount, setNewAmount] = useState("");
  const [newSource, setNewSource] = useState("manual");
  const [newAssignedToId, setNewAssignedToId] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState("");

  // Drag-and-drop на канбане
  const [dragDealId, setDragDealId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<PipelineStage | null>(null);

  // Задачи и удаление сделки в правой шторке
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDueAt, setTaskDueAt] = useState("");
  const [taskBusy, setTaskBusy] = useState(false);
  const [confirmDeleteDeal, setConfirmDeleteDeal] = useState(false);

  // AI-обзвон (mimora_voice) из карточки сделки
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceConfigured, setVoiceConfigured] = useState<boolean | null>(null);
  const [voiceTemplates, setVoiceTemplates] = useState<Array<{ id: string; name: string }>>([]);
  const [voiceMode, setVoiceMode] = useState<"immediate" | "queue">("immediate");
  // null: менеджер ещё не выбирал, подойдёт шаблон по умолчанию; пустая строка: выбрано «Без шаблона»
  const [voiceTemplateId, setVoiceTemplateId] = useState<string | null>(null);
  const [voiceCompany, setVoiceCompany] = useState("");
  const [voiceReason, setVoiceReason] = useState("");
  const [voiceProduct, setVoiceProduct] = useState("");
  const [voiceDefaults, setVoiceDefaults] = useState({ company: "", product: "" });
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const loadDeals = useCallback(async () => {
    // Ответ на прежний запрос не должен затереть результат нового поиска
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ workspaceId });
      if (q.trim()) params.set("q", q.trim());
      if (stageFilter) params.set("stage", stageFilter);
      if (sourceFilter) params.set("source", sourceFilter);
      if (adIdFilter.trim()) params.set("adId", adIdFilter.trim());
      const fromIso = dateFrom ? toLocalDayBoundaryIso(dateFrom, "start") : null;
      const toIso = dateTo ? toLocalDayBoundaryIso(dateTo, "end") : null;
      if (fromIso) params.set("dateFrom", fromIso);
      if (toIso) params.set("dateTo", toIso);

      const res = await fetch(`/api/crm/deals?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as { deals?: DealRow[]; error?: string };
      if (seq !== loadSeq.current) return;
      if (res.ok && data.deals) {
        setDeals(data.deals);
        setLoadError("");
      } else {
        setLoadError(data.error || `Не удалось загрузить сделки, ошибка ${res.status}`);
      }
    } catch {
      if (seq === loadSeq.current) setLoadError("Нет связи с сервером, сделки не обновились");
    } finally {
      if (seq === loadSeq.current) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [workspaceId, q, stageFilter, sourceFilter, adIdFilter, dateFrom, dateTo]);

  const loadOutbox = useCallback(async () => {
    if (role !== "admin") return;
    try {
      const res = await fetch(
        `/api/crm/outbox?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        counts?: OutboxCounts;
        events?: OutboxEventRow[];
      };
      if (res.ok && data.counts) {
        setOutboxCounts(data.counts);
        setOutboxEvents(data.events || []);
      }
    } catch {
      // Игнорируем фоновую загрузку статуса очереди
    }
  }, [workspaceId, role]);

  useEffect(() => {
    void loadDeals();
    void loadOutbox();
  }, [loadDeals, loadOutbox]);

  const requeueOutbox = async (id: string) => {
    const res = await fetch("/api/crm/outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, id }),
    });
    if (res.ok) {
      await loadOutbox();
    }
  };

  useEffect(() => {
    void fetch(`/api/crm/team?workspaceId=${encodeURIComponent(workspaceId)}`)
      .then((r) => r.json())
      .then((d: { users?: TeamMember[] }) => {
        if (d.users) setTeam(d.users);
      })
      .catch(() => {});
  }, [workspaceId]);

  // Какую карточку открыли последней: ответ о звонке не должен вернуть менеджера в прежнюю
  const openedDealRef = useRef<string | null>(null);
  // Какая карточка сейчас на экране
  const shownDealRef = useRef<string | null>(null);
  // Запросы карточки по номерам. Ответы с номером не больше stale устарели: после них
  // карточку закрыли, сохранили или уже показали свежее
  const openSeqRef = useRef({ last: 0, stale: 0, pending: new Map<number, string>() });

  const openDetail = async (dealId: string) => {
    openedDealRef.current = dealId;
    const requests = openSeqRef.current;
    const seq = ++requests.last;
    requests.pending.set(seq, dealId);
    setOpenErrorId(null);
    setConfirmDeleteDeal(false);
    setVoiceOpen(false);
    setVoiceNotice(null);
    setVoiceReason("");
    setVoiceCompany("");
    setVoiceProduct("");
    setVoiceTemplateId(null);
    setVoiceMode("immediate");
    let deal: DealDetail | undefined;
    try {
      const res = await fetch(
        `/api/crm/deals/${encodeURIComponent(dealId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      if (res.ok) deal = ((await res.json()) as { deal?: DealDetail }).deal;
    } catch {
      // Нет связи: ниже вернёмся к карточке, которая уже открыта
    } finally {
      requests.pending.delete(seq);
    }
    // Карточку уже закрыли, открыли другую или ответ устарел
    if (openedDealRef.current !== dealId || seq <= requests.stale) return;
    if (!deal) {
      // При двойном клике сбой одного запроса не отменяет другой
      if ([...requests.pending].some(([n, id]) => id === dealId && n > requests.stale)) return;
      openedDealRef.current = shownDealRef.current;
      if (shownDealRef.current !== dealId) setOpenErrorId(dealId);
      return;
    }
    setOpenErrorId(null);
    requests.stale = seq;
    shownDealRef.current = dealId;
    setSelected(deal);
    setNotesDraft(deal.notes || "");
    setTagsDraft((deal.tags || []).join(", "));
  };

  const clearSaveError = (dealId: string) =>
    setSaveErrors((prev) => {
      const next = { ...prev };
      delete next[dealId];
      return next;
    });

  const patchDeal = async (
    dealId: string,
    payload: Record<string, unknown>
  ): Promise<string | null> => {
    setSaving(true);
    clearSaveError(dealId);
    try {
      const res = await fetch(`/api/crm/deals/${encodeURIComponent(dealId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, ...payload }),
      });
      if (res.ok) {
        if (openedDealRef.current === dealId) openSeqRef.current.stale = openSeqRef.current.last;
        // Уже сохранено: сбой обновления доски не должен выглядеть как ошибка сохранения
        await Promise.allSettled([
          loadDeals(),
          loadOutbox(),
          openedDealRef.current === dealId ? openDetail(dealId) : null,
        ]);
        return null;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return data.error || `Ошибка HTTP ${res.status}`;
    } catch {
      return "Нет связи с сервером, попробуйте ещё раз";
    } finally {
      setSaving(false);
    }
  };

  const save = async (dealId: string, payload: Record<string, unknown>) => {
    const error = await patchDeal(dealId, payload);
    if (error) setSaveErrors((prev) => ({ ...prev, [dealId]: error }));
  };

  const changeStage = (deal: DealRow, stage: string) => {
    if (stage === deal.stage) return;
    if (stage === "won") setWonDeal(deal);
    else void save(deal.id, { stage });
  };

  const exportUrl = (() => {
    const params = new URLSearchParams({ workspaceId });
    if (q.trim()) params.set("q", q.trim());
    if (stageFilter) params.set("stage", stageFilter);
    if (sourceFilter) params.set("source", sourceFilter);
    if (adIdFilter.trim()) params.set("adId", adIdFilter.trim());
    const fromIso = dateFrom ? toLocalDayBoundaryIso(dateFrom, "start") : null;
    const toIso = dateTo ? toLocalDayBoundaryIso(dateTo, "end") : null;
    if (fromIso) params.set("dateFrom", fromIso);
    if (toIso) params.set("dateTo", toIso);
    return `/api/crm/deals/export?${params.toString()}`;
  })();

  const activeFilterCount =
    (sourceFilter ? 1 : 0) + (stageFilter ? 1 : 0) + (dateFrom || dateTo ? 1 : 0);

  const todayStr = toLocalDateInput(new Date());
  const datePresets = [
    { id: "all", label: "Всё время", from: "", to: "" },
    { id: "today", label: "Сегодня", from: todayStr, to: todayStr },
    { id: "7d", label: "7 дней", from: daysAgoInput(6), to: todayStr },
    { id: "30d", label: "30 дней", from: daysAgoInput(29), to: todayStr },
  ] as const;

  const resetFilters = () => {
    setSourceFilter("");
    setStageFilter("");
    setDateFrom("");
    setDateTo("");
  };

  useEffect(() => {
    if (!filterOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!filterWrapRef.current?.contains(event.target as Node)) {
        setFilterOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [filterOpen]);

  const canEdit = role !== "viewer";

  const handleCreateDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !newTitle.trim()) return;
    setCreateBusy(true);
    setCreateError("");
    try {
      const amount = newAmount.trim() ? parseDealAmount(newAmount) : undefined;
      if (amount === null) {
        setCreateError("Сумма должна быть числом больше нуля, например 150 000");
        return;
      }
      const res = await fetch("/api/crm/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          title: newTitle.trim(),
          leadName: newLeadName.trim() || undefined,
          phone: newPhone.trim() || undefined,
          amount,
          source: newSource || undefined,
          assignedToId: role === "admin" && newAssignedToId ? newAssignedToId : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        deal?: { id: string };
        error?: string;
      };
      if (!res.ok) {
        setCreateError(data.error || `Ошибка HTTP ${res.status}`);
        return;
      }
      setCreateOpen(false);
      setNewTitle("");
      setNewLeadName("");
      setNewPhone("");
      setNewAmount("");
      setNewSource("manual");
      setNewAssignedToId("");
      await loadDeals();
      if (data.deal?.id) {
        await openDetail(data.deal.id);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Ошибка сети");
    } finally {
      setCreateBusy(false);
    }
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !canEdit || !taskTitle.trim()) return;
    setTaskBusy(true);
    try {
      const res = await fetch("/api/crm/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          dealId: selected.id,
          leadId: selected.lead.id,
          title: taskTitle.trim(),
          dueAt: taskDueAt ? new Date(taskDueAt).toISOString() : undefined,
        }),
      });
      if (res.ok) {
        setTaskTitle("");
        setTaskDueAt("");
        await openDetail(selected.id);
      }
    } finally {
      setTaskBusy(false);
    }
  };

  const handleToggleTask = async (task: CrmTaskRow) => {
    if (!selected || !canEdit) return;
    setTaskBusy(true);
    try {
      const res = await fetch(`/api/crm/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, completed: !task.completed }),
      });
      if (res.ok) {
        await openDetail(selected.id);
      }
    } finally {
      setTaskBusy(false);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (!selected || !canEdit) return;
    setTaskBusy(true);
    try {
      const res = await fetch(
        `/api/crm/tasks/${encodeURIComponent(taskId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        await openDetail(selected.id);
      }
    } finally {
      setTaskBusy(false);
    }
  };

  // С шаблоном общие значения не действуют: пустое поле берётся из шаблона
  const voicePlaceholder = (label: string, common: string) => {
    if (voiceMode === "queue" && voiceTemplateId) return `${label}: из шаблона`;
    return common ? `${label}: ${common}` : label;
  };

  const closeDetail = () => {
    openedDealRef.current = null;
    shownDealRef.current = null;
    openSeqRef.current.stale = openSeqRef.current.last;
    if (selected) clearSaveError(selected.id);
    setSelected(null);
  };

  const toggleVoicePanel = async () => {
    if (voiceOpen) {
      setVoiceOpen(false);
      return;
    }
    setVoiceNotice(null);
    if (selected && !voiceReason) {
      setVoiceReason(`Заявка: ${selected.title}`);
    }
    setVoiceOpen(true);
    try {
      const res = await fetch(
        `/api/crm/voice-calls?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        enabled?: boolean;
        configured?: boolean;
        defaultCompany?: string | null;
        defaultProduct?: string | null;
        defaultTemplateId?: string | null;
        templates?: Array<{ id: string; name: string }>;
      };
      if (res.ok) {
        setVoiceConfigured(Boolean(data.enabled && data.configured));
        setVoiceTemplates(Array.isArray(data.templates) ? data.templates : []);
        setVoiceDefaults({ company: data.defaultCompany || "", product: data.defaultProduct || "" });
        setVoiceTemplateId((chosen) => chosen ?? data.defaultTemplateId ?? null);
      } else {
        setVoiceConfigured(false);
      }
    } catch {
      setVoiceConfigured(false);
    }
  };

  const handleStartVoiceCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const dealId = selected.id;
    const notify = (notice: { ok: boolean; text: string }) => {
      if (openedDealRef.current === dealId) setVoiceNotice(notice);
    };
    setVoiceBusy(true);
    setVoiceNotice(null);
    try {
      const res = await fetch("/api/crm/voice-calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          dealId,
          mode: voiceMode,
          templateId: voiceTemplateId ?? "",
          company: voiceCompany.trim() || undefined,
          reason: voiceReason.trim() || `Заявка: ${selected.title}`,
          product: voiceProduct.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        callId?: string;
        queueId?: string;
        mode?: string;
      };
      if (!res.ok) {
        notify({ ok: false, text: data.error || "Не удалось запустить AI-обзвон" });
        return;
      }
      if (openedDealRef.current === dealId) await openDetail(dealId);
      notify({
        ok: true,
        text:
          data.mode === "queue"
            ? `Поставлено в очередь${data.queueId ? ` #${data.queueId}` : ""}.`
            : `Звонок запущен${data.callId ? ` #${data.callId}` : ""}.`,
      });
    } catch {
      notify({ ok: false, text: "Ошибка сети при запуске AI-обзвона" });
    } finally {
      setVoiceBusy(false);
    }
  };

  const handleDeleteDeal = async (dealId: string) => {
    if (!canEdit) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/crm/deals/${encodeURIComponent(dealId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        closeDetail();
        setConfirmDeleteDeal(false);
        await loadDeals();
      }
    } finally {
      setSaving(false);
    }
  };

  // Доска листается внутри: без фокуса в ней PageDown и стрелки не работают
  useEffect(() => boardRef.current?.focus({ preventScroll: true }), []);
  const drawerRef = useDialog<HTMLElement>(Boolean(selected), wonDeal ? null : closeDetail, boardRef);
  const createRef = useDialog<HTMLFormElement>(
    createOpen,
    createBusy ? null : () => setCreateOpen(false),
    boardRef
  );

  const dealPrefix = (id: string) => {
    const title = deals.find((d) => d.id === id)?.title;
    return title ? `«${title}»: ` : "";
  };
  const openError = openErrorId && (
    <AdsNote tone="error">{dealPrefix(openErrorId)}Не удалось открыть сделку, попробуйте ещё раз</AdsNote>
  );

  const teamOptions = [
    { value: "", label: "Не назначен" },
    ...team.map((m) => ({ value: m.id, label: `${m.name} (${ROLE_LABEL[m.role] ?? m.role})` })),
  ];
  // Неразрывные пробелы: номер телефона не рвётся между строками
  const who = ({ lead }: DealRow) =>
    [lead.name, lead.phone?.replace(/ /g, "\u00a0")].filter(Boolean).join(" · ");
  const sourceLabel = (source: string | null) => (source ? (SOURCE_LABEL[source] ?? source) : "—");

  return (
    <div className="mcrm-page">
      <header className="mcrm-head">
        <div className="mcrm-head__row">
          <h1>Сделки</h1>
        </div>
        <div className="mcrm-filters">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Имя или телефон"
            aria-label="Поиск сделок"
            className="mcat-input mcrm-search"
          />
          <div className="mcrm-filter-wrap" ref={filterWrapRef}>
            <button
              type="button"
              className="mcrm-filter-btn"
              data-active={activeFilterCount > 0 ? "true" : undefined}
              aria-expanded={filterOpen}
              aria-haspopup="dialog"
              aria-label={
                activeFilterCount > 0 ? `Фильтры (активно: ${activeFilterCount})` : "Фильтры"
              }
              title="Фильтры"
              onClick={() => setFilterOpen((v) => !v)}
            >
              <SlidersHorizontal size={17} aria-hidden="true" />
              {activeFilterCount > 0 && (
                <span className="mcrm-filter-badge">{activeFilterCount}</span>
              )}
            </button>

            {filterOpen && (
              <div className="mcrm-filter-panel" role="dialog" aria-label="Фильтры сделок">
                <div className="mcrm-filter-group">
                  <span className="mcat-label">Канал</span>
                  <StyledDropdown
                    value={sourceFilter}
                    onChange={setSourceFilter}
                    className="mads-select"
                    options={[
                      { value: "", label: "Все каналы" },
                      { value: "whatsapp", label: "WhatsApp" },
                      { value: "instagram", label: "Instagram" },
                      { value: "web", label: "Сайт" },
                      { value: "meta_leadgen", label: "Meta Lead Ads" },
                      { value: "manual", label: "Вручную" },
                    ]}
                  />
                </div>
                <div className="mcrm-filter-group">
                  <span className="mcat-label">Стадия</span>
                  <StyledDropdown
                    value={stageFilter}
                    onChange={setStageFilter}
                    className="mads-select"
                    options={[
                      { value: "", label: "Все стадии" },
                      ...STAGES.map((s) => ({ value: s.key, label: s.label })),
                    ]}
                  />
                </div>
                <div className="mcrm-filter-group">
                  <span className="mcat-label">По дате</span>
                  <div className="mcrm-filter-presets" role="group" aria-label="Быстрый выбор периода">
                    {datePresets.map((preset) => {
                      const active = dateFrom === preset.from && dateTo === preset.to;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className="mcrm-filter-preset"
                          aria-pressed={active}
                          onClick={() => {
                            setDateFrom(preset.from);
                            setDateTo(preset.to);
                          }}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mcrm-filter-dates">
                    <label>
                      <span>С</span>
                      <input
                        type="date"
                        value={dateFrom}
                        max={dateTo || undefined}
                        onChange={(e) => setDateFrom(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span>По</span>
                      <input
                        type="date"
                        value={dateTo}
                        min={dateFrom || undefined}
                        onChange={(e) => setDateTo(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                  </div>
                </div>
                <div className="mcrm-filter-foot">
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--quiet mcrm-filter-foot-btn"
                    disabled={activeFilterCount === 0}
                    onClick={resetFilters}
                  >
                    Сбросить
                  </button>
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--primary mcrm-filter-foot-btn"
                    onClick={() => setFilterOpen(false)}
                  >
                    Готово
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="mcat-tabs" role="group" aria-label="Вид">
            <button
              type="button"
              aria-pressed={view === "kanban"}
              onClick={() => setView("kanban")}
              className="mcat-tab"
            >
              Канбан
            </button>
            <button
              type="button"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
              className="mcat-tab"
            >
              Список
            </button>
          </div>
          <a href={exportUrl} className="mcat-btn mcat-btn--quiet mcrm-toolbar-btn mcrm-export-btn">
            Экспорт CSV
          </a>
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                setCreateError("");
                setCreateOpen(true);
              }}
              className="mcat-btn mcat-btn--primary mcrm-toolbar-btn"
            >
              Новая сделка
            </button>
          )}
        </div>
      </header>

      <div className="mcrm-notes mads-notes" style={{ marginTop: 0 }}>
        {loadError && <AdsNote tone="error">{loadError}</AdsNote>}
        {!selected && openError}
        {!selected &&
          Object.entries(saveErrors).map(([id, text]) => (
            <AdsNote key={id} tone="error">
              {dealPrefix(id)}
              {text}
            </AdsNote>
          ))}
      </div>

      {role === "admin" && outboxOpen && (
        <div className="border-b border-[var(--line)] bg-[var(--panel)] px-5 py-3 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-[var(--tg-hint)]">
              Очередь интеграций (CrmOutbox) · pending: {outboxCounts?.pending ?? 0}, sent:{" "}
              {outboxCounts?.sent ?? 0}, failed: {outboxCounts?.failed ?? 0}, skipped:{" "}
              {outboxCounts?.skipped ?? 0}
            </span>
            <button
              type="button"
              onClick={() => void loadOutbox()}
              className="rounded border border-[var(--line-strong)] px-2 py-0.5 text-[var(--text-1)] hover:bg-[var(--field)]"
            >
              Обновить
            </button>
          </div>
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {outboxEvents.map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-3 rounded border border-[var(--line)] bg-[var(--card)] px-2.5 py-1"
              >
                <div className="truncate font-mono text-[11px]">
                  <span className="font-medium text-[var(--accent)]">{ev.target}</span> · {ev.eventType} ·{" "}
                  <span>{ev.status}</span> (try {ev.attempts})
                  {ev.lastError ? ` — ${ev.lastError}` : ""}
                </div>
                {ev.status === "failed" && (
                  <button
                    type="button"
                    onClick={() => void requeueOutbox(ev.id)}
                    className="shrink-0 rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:opacity-85"
                  >
                    Повторить
                  </button>
                )}
              </div>
            ))}
            {outboxEvents.length === 0 && (
              <div className="text-[var(--tg-hint)]">Событий в очереди нет</div>
            )}
          </div>
        </div>
      )}

      <div
        ref={boardRef}
        tabIndex={-1}
        aria-busy={loading && loaded}
        className={`mcrm-board mcrm-board--${view}`}
      >
        {!loaded ? (
          <div className="mads-body" style={{ marginTop: 0 }} role="status" aria-label="Загрузка сделок">
            <div className="mads-skeleton" />
          </div>
        ) : view === "kanban" ? (
          <div className="mcrm-cols">
            {STAGES.map((stage) => {
              const col = deals.filter((d) => d.stage === stage.key);
              return (
                <section
                  key={stage.key}
                  aria-label={stage.label}
                  data-over={dragOverStage === stage.key}
                  onDragOver={(e) => {
                    if (!canEdit || !dragDealId) return;
                    e.preventDefault();
                    setDragOverStage(stage.key);
                  }}
                  onDragLeave={() => {
                    if (dragOverStage === stage.key) setDragOverStage(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId = dragDealId || e.dataTransfer.getData("text/plain");
                    setDragOverStage(null);
                    setDragDealId(null);
                    if (!canEdit || !droppedId) return;
                    const currentDeal = deals.find((d) => d.id === droppedId);
                    if (currentDeal) changeStage(currentDeal, stage.key);
                  }}
                  className="mcrm-col"
                >
                  <div className="mcrm-col__head">
                    <h2>{stage.label}</h2>
                    <span>{col.length}</span>
                  </div>
                  {col.length === 0 && <p className="mcrm-col__empty">Нет сделок</p>}
                  <div className="mcrm-cards">
                    {col.map((deal) => (
                      <button
                        key={deal.id}
                        type="button"
                        draggable={canEdit}
                        data-drag={dragDealId === deal.id}
                        onDragStart={(e) => {
                          setDragDealId(deal.id);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", deal.id);
                        }}
                        onDragEnd={() => {
                          setDragDealId(null);
                          setDragOverStage(null);
                        }}
                        onClick={() => void openDetail(deal.id)}
                        className="mcrm-card"
                      >
                        <strong>{deal.title}</strong>
                        <span className="mcrm-card__who">{who(deal)}</span>
                        {(deal.amount > 0 || deal.stage === "won") && (
                          <span className={`mcrm-card__sum ${deal.amount > 0 ? "" : "mcrm-danger"}`}>
                            {deal.amount > 0 ? formatAmount(deal.amount, deal.currency) : "Сумма не указана"}
                          </span>
                        )}
                        {(deal.source || deal.adId) && (
                          <span className="mcrm-tags">
                            {deal.source && <span className="mcrm-tag">{sourceLabel(deal.source)}</span>}
                            {deal.adId && <span className="mcrm-tag">ad {deal.adId}</span>}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        ) : deals.length === 0 ? (
          <p className="mads-empty">Сделок не найдено</p>
        ) : (
          <div className="mads-table mcrm-list">
            <table>
              <thead>
                <tr>
                  <th scope="col">Сделка</th>
                  <th scope="col">Клиент</th>
                  <th scope="col">Стадия</th>
                  <th scope="col">Канал</th>
                  <th scope="col">Объявление</th>
                  <th scope="col" className="is-num">
                    Сумма
                  </th>
                </tr>
              </thead>
              <tbody>
                {deals.map((d) => (
                  <tr key={d.id} onClick={() => void openDetail(d.id)}>
                    <td>
                      <button type="button">{d.title}</button>
                    </td>
                    <td>{who(d)}</td>
                    <td>{STAGE_LABEL[d.stage] ?? d.stage}</td>
                    <td>{sourceLabel(d.source)}</td>
                    <td>{d.adId || "—"}</td>
                    <td className="is-num">{d.amount > 0 ? formatAmount(d.amount, d.currency) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Карточка сделки поверх доски */}
      {selected && (
        <div className="mcrm-scrim" role="presentation" onClick={closeDetail}>
          <aside
            ref={drawerRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="deal-title"
            onClick={(e) => e.stopPropagation()}
            className="mcrm-drawer"
          >
            <div className="mcrm-top">
              <div>
                <h2 id="deal-title">{selected.title}</h2>
                <p className="mcrm-sub">{who(selected)}</p>
              </div>
              <button type="button" onClick={closeDetail} aria-label="Закрыть" className="mcrm-x">
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {openError}
            {saveErrors[selected.id] && <AdsNote tone="error">{saveErrors[selected.id]}</AdsNote>}

            {consultantEnabled && selected.conversationId && (
              <a
                href={`/sales?tab=chats&conversationId=${encodeURIComponent(selected.conversationId)}`}
                className="mcat-btn mcat-btn--primary mcat-btn--block"
              >
                Открыть диалог с клиентом
              </a>
            )}

            <div className="mcrm-fields">
              <div>
                <span className="mcat-label">Стадия</span>
                <StyledDropdown
                  disabled={!canEdit || saving}
                  value={selected.stage}
                  onChange={(val) => changeStage(selected, val)}
                  className="mads-select"
                  options={STAGES.map((s) => ({ value: s.key, label: s.label }))}
                />
              </div>

              <DealAmountField
                key={`${selected.id}:${selected.amount}`}
                deal={selected}
                disabled={!canEdit}
                onSave={(amount) => patchDeal(selected.id, { amount })}
              />

              {role === "admin" && (
                <div>
                  <span className="mcat-label">Ответственный</span>
                  <StyledDropdown
                    disabled={saving}
                    value={selected.assignedToId || ""}
                    onChange={(val) => void save(selected.id, { assignedToId: val || null })}
                    className="mads-select"
                    options={teamOptions}
                  />
                </div>
              )}

              <label>
                <span className="mcat-label">Теги через запятую</span>
                <input
                  disabled={!canEdit}
                  type="text"
                  value={tagsDraft}
                  onChange={(e) => setTagsDraft(e.target.value)}
                  className="mcat-input"
                />
              </label>

              <label>
                <span className="mcat-label">Заметки</span>
                <textarea
                  disabled={!canEdit}
                  rows={3}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="mcat-input"
                />
              </label>
              {canEdit && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void save(selected.id, {
                      notes: notesDraft,
                      tags: tagsDraft
                        .split(",")
                        .map((t) => t.trim())
                        .filter(Boolean),
                    })
                  }
                  className="mcat-btn mcat-btn--quiet"
                >
                  Сохранить заметки и теги
                </button>
              )}
            </div>

            {voiceEnabled && canEdit && selected.lead?.phone && (
              <section className="mcrm-voice">
                <div className="mcrm-head__row">
                  <h3>ИИ-обзвон</h3>
                  <button
                    type="button"
                    onClick={() => void toggleVoicePanel()}
                    className="mcat-btn mcat-btn--quiet"
                  >
                    {voiceOpen ? "Скрыть" : "Позвонить ИИ"}
                  </button>
                </div>
                {voiceNotice && (
                  <AdsNote tone={voiceNotice.ok ? "ok" : "error"}>{voiceNotice.text}</AdsNote>
                )}
                {voiceOpen && (
                  <form onSubmit={(e) => void handleStartVoiceCall(e)}>
                    {voiceConfigured === false && (
                      <AdsNote tone="error">
                        Сервис mimora_voice ещё не подключён. Задайте <code>VOICE_SALES_URL</code> и{" "}
                        <code>VOICE_SALES_API_KEY</code>.
                      </AdsNote>
                    )}
                    <div className="mcat-tabs" role="group" aria-label="Когда позвонить">
                      <button
                        type="button"
                        aria-pressed={voiceMode === "immediate"}
                        onClick={() => setVoiceMode("immediate")}
                        className="mcat-tab"
                      >
                        Позвонить сейчас
                      </button>
                      <button
                        type="button"
                        aria-pressed={voiceMode === "queue"}
                        onClick={() => setVoiceMode("queue")}
                        className="mcat-tab"
                      >
                        В очередь
                      </button>
                    </div>
                    {voiceMode === "queue" && voiceTemplates.length > 0 && (
                      <select
                        value={voiceTemplateId ?? ""}
                        onChange={(e) => setVoiceTemplateId(e.target.value)}
                        aria-label="Шаблон сценария"
                        className="mcat-input"
                      >
                        <option value="">Без шаблона</option>
                        {voiceTemplates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {voiceMode === "immediate" && voiceTemplates.length > 0 && (
                      <p className="mcrm-hint" style={{ marginTop: 0 }}>
                        Шаблоны сценариев применяются в режиме «В очередь».
                      </p>
                    )}
                    <input
                      type="text"
                      value={voiceCompany}
                      onChange={(e) => setVoiceCompany(e.target.value)}
                      placeholder={voicePlaceholder("Компания", voiceDefaults.company)}
                      aria-label="Компания"
                      className="mcat-input"
                    />
                    <input
                      type="text"
                      value={voiceReason}
                      onChange={(e) => setVoiceReason(e.target.value)}
                      placeholder="Повод звонка"
                      aria-label="Повод звонка"
                      className="mcat-input"
                    />
                    <input
                      type="text"
                      value={voiceProduct}
                      onChange={(e) => setVoiceProduct(e.target.value)}
                      placeholder={voicePlaceholder("Продукт / оффер", voiceDefaults.product)}
                      aria-label="Продукт или оффер"
                      className="mcat-input"
                    />
                    <button
                      type="submit"
                      disabled={voiceBusy || !voiceConfigured}
                      className="mcat-btn mcat-btn--primary mcat-btn--block"
                    >
                      {voiceBusy
                        ? "Запускаю…"
                        : voiceMode === "queue"
                          ? "Поставить в очередь"
                          : "Запустить обзвон"}
                    </button>
                  </form>
                )}
              </section>
            )}

            <section>
              <h3>Задачи</h3>
              {canEdit && (
                <form
                  onSubmit={(e) => void handleAddTask(e)}
                  className="mcrm-fields"
                  style={{ gap: 8, marginTop: 10 }}
                >
                  <input
                    type="text"
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="Перезвонить клиенту"
                    aria-label="Новая задача"
                    className="mcat-input"
                  />
                  <div className="mcrm-line">
                    <input
                      type="datetime-local"
                      value={taskDueAt}
                      onChange={(e) => setTaskDueAt(e.target.value)}
                      aria-label="Срок задачи"
                      className="mcat-input"
                    />
                    <button
                      type="submit"
                      disabled={taskBusy || !taskTitle.trim()}
                      className="mcat-btn mcat-btn--quiet"
                    >
                      Добавить
                    </button>
                  </div>
                </form>
              )}
              {(selected.tasks || []).length === 0 ? (
                <p className="mcrm-hint">Задач по сделке нет</p>
              ) : (
                <div className="mcrm-items">
                  {(selected.tasks || []).map((t) => (
                    <div key={t.id} className="mcrm-item">
                      <label>
                        <input
                          type="checkbox"
                          disabled={!canEdit || taskBusy}
                          checked={t.completed}
                          onChange={() => void handleToggleTask(t)}
                        />
                        <span>
                          <span className={t.completed ? "is-done" : undefined}>{t.title}</span>
                          {(t.dueAt || t.externalCalendarEventId) && (
                            <small>
                              {[
                                t.dueAt && formatDate(t.dueAt),
                                t.externalCalendarEventId && "в календаре",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </small>
                          )}
                        </span>
                      </label>
                      {canEdit && (
                        <button
                          type="button"
                          disabled={taskBusy}
                          onClick={() => void handleDeleteTask(t.id)}
                          title="Удалить задачу"
                          aria-label={`Удалить задачу «${t.title}»`}
                          className="mcrm-x mcrm-x--sm"
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section>
              <h3>Переписка</h3>
              {selected.conversation?.messages?.length ? (
                <div className="mcrm-chat" tabIndex={0} role="group" aria-label="Переписка">
                  {selected.conversation.messages.map((m) => (
                    <p key={m.id}>
                      <b>{MESSAGE_ROLE_LABEL[m.role] ?? m.role}</b>
                      {m.content}
                    </p>
                  ))}
                </div>
              ) : (
                <p className="mcrm-hint">Сообщений нет</p>
              )}
            </section>

            <section>
              <h3>Откуда пришёл клиент</h3>
              <dl className="mcrm-attr">
                <div>
                  <dt>Канал</dt>
                  <dd>{sourceLabel(selected.source)}</dd>
                </div>
                <div>
                  <dt>Объявление</dt>
                  <dd>{selected.adId || "—"}</dd>
                </div>
                <div>
                  <dt>Кампания</dt>
                  <dd>{selected.campaignId || "—"}</dd>
                </div>
                <div>
                  <dt>Метка WhatsApp</dt>
                  <dd>{selected.ctwaClid || "—"}</dd>
                </div>
              </dl>
            </section>

            {selected.stageHistory.length > 0 && (
              <section>
                <h3>История стадий</h3>
                <ul className="mcrm-history">
                  {selected.stageHistory.map((h) => (
                    <li key={h.id}>
                      {h.fromStage ? `${STAGE_LABEL[h.fromStage] ?? h.fromStage} → ` : ""}
                      <b>{STAGE_LABEL[h.toStage] ?? h.toStage}</b> · {formatDate(h.createdAt)} ·{" "}
                      {CHANGED_BY_LABEL[h.changedBy] ?? h.changedBy}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {canEdit && (
              <div className="mcrm-delete">
                {confirmDeleteDeal ? (
                  <>
                    <span>Удалить сделку?</span>
                    <div className="mcrm-line">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setConfirmDeleteDeal(false)}
                        className="mcat-btn mcat-btn--quiet"
                      >
                        Нет
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleDeleteDeal(selected.id)}
                        className="mcat-btn mcat-btn--quiet mcrm-danger"
                      >
                        Да, удалить
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDeal(true)}
                    className="mcat-btn mcat-btn--quiet mcat-btn--block mcrm-danger"
                  >
                    Удалить сделку
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {wonDeal && (
        <DealWonDialog
          deal={wonDeal}
          returnFocusTo={boardRef}
          onClose={() => setWonDeal(null)}
          onSave={async (amount) => {
            const error = await patchDeal(wonDeal.id, { stage: "won", amount });
            if (!error) setWonDeal(null);
            return error;
          }}
        />
      )}

      {/* Окно создания сделки */}
      {createOpen && (
        <div
          className="mcrm-scrim mcrm-scrim--center"
          role="presentation"
          onClick={() => !createBusy && setCreateOpen(false)}
        >
          <form
            ref={createRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="deal-create-title"
            onSubmit={(e) => void handleCreateDeal(e)}
            onClick={(e) => e.stopPropagation()}
            className="mcrm-dialog"
          >
            <div className="mcrm-top">
              <h2 id="deal-create-title">Новая сделка</h2>
              <button
                type="button"
                disabled={createBusy}
                onClick={() => setCreateOpen(false)}
                aria-label="Закрыть"
                className="mcrm-x"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {createError && <AdsNote tone="error">{createError}</AdsNote>}

            <div className="mcrm-fields mcrm-fields--2">
              <label className="is-full">
                <span className="mcat-label">Название</span>
                <input
                  required
                  data-autofocus
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Консультация или курс"
                  className="mcat-input"
                />
              </label>
              <label>
                <span className="mcat-label">Имя клиента</span>
                <input
                  type="text"
                  value={newLeadName}
                  onChange={(e) => setNewLeadName(e.target.value)}
                  placeholder="Иван"
                  className="mcat-input"
                />
              </label>
              <label>
                <span className="mcat-label">Телефон</span>
                <input
                  type="text"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="+7 777 000 00 00"
                  className="mcat-input"
                />
              </label>
              <label>
                <span className="mcat-label">Сумма, ₸</span>
                <input
                  inputMode="decimal"
                  value={newAmount}
                  onChange={(e) => setNewAmount(e.target.value)}
                  placeholder="150 000"
                  className="mcat-input"
                />
              </label>
              <div>
                <span className="mcat-label">Канал</span>
                <StyledDropdown
                  value={newSource}
                  onChange={setNewSource}
                  className="mads-select"
                  options={[
                    { value: "manual", label: "Вручную" },
                    { value: "whatsapp", label: "WhatsApp" },
                    { value: "instagram", label: "Instagram" },
                    { value: "web", label: "Сайт" },
                  ]}
                />
              </div>
              {role === "admin" && team.length > 0 && (
                <div className="is-full">
                  <span className="mcat-label">Ответственный</span>
                  <StyledDropdown
                    value={newAssignedToId}
                    onChange={setNewAssignedToId}
                    className="mads-select"
                    options={teamOptions}
                  />
                </div>
              )}
            </div>

            <div className="mcrm-foot">
              <button
                type="button"
                disabled={createBusy}
                onClick={() => setCreateOpen(false)}
                className="mcat-btn mcat-btn--quiet"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={createBusy || !newTitle.trim()}
                className="mcat-btn mcat-btn--primary"
              >
                {createBusy ? "Создаём…" : "Создать сделку"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

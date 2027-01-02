"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import HomeLogo from "@/components/HomeLogo";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import SiteThemeToggle from "@/components/SiteThemeToggle";
import AdsNote from "@/components/ads/AdsNote";
import StyledDropdown from "@/components/StyledDropdown";
import TeamSidebar, { type TeamTab, type TeamTabItem } from "@/components/TeamSidebar";
import { formatAmount } from "@/lib/ads-format";

type DigestType = "monday" | "friday" | "manual";
type TaskFilterStatus = "all" | "open" | "overdue" | "done";

type TeamSignalKind = "done" | "progress" | "problem" | "move_due" | "question";

type RecurringTaskTemplate = {
  id: string;
  title: string;
  rule: string;
  atTime: string | null;
  assigneeUserId: string | null;
  enabled: boolean;
  lastSpawnedDate: string | null;
};

type TeamSignalRow = {
  id: string;
  kind: TeamSignalKind;
  taskId: string | null;
  taskTitle: string | null;
  authorName: string;
  note: string;
  quote: string;
  topicId: string | null;
  createdAt: string;
  resolved: boolean;
};

type TeamRhythmData = {
  morningPollEnabled: boolean;
  morningPollHour: number;
  morningPollText: string;
  lastMorningPollDate: string | null;
  recurringTasks: RecurringTaskTemplate[];
  recentSignals: TeamSignalRow[];
};

const SIGNAL_KIND_LABEL: Record<TeamSignalKind, string> = {
  problem: "Проблема",
  move_due: "Перенос срока",
  done: "Выполнено",
  progress: "Прогресс",
  question: "Вопрос",
};

const RECURRING_RULE_OPTIONS = [
  { value: "daily", label: "Каждый рабочий день (Пн–Сб)" },
  { value: "mon,wed,fri", label: "По Пн, Ср и Пт" },
  { value: "mon", label: "По понедельникам" },
  { value: "fri", label: "По пятницам" },
  { value: "month-1", label: "1-го числа месяца" },
  { value: "month-last", label: "В последний день месяца" },
];

function formatRuleShort(rule: string, atTime: string | null): string {
  const [kind, val] = rule.split(":");
  let base = rule;
  if (kind === "m") {
    base = val === "31" ? "последний день месяца" : `${val}-е число месяца`;
  } else if (val === "1,2,3,4,5,6") {
    base = "каждый день (Пн–Сб)";
  } else if (val === "1,3,5") {
    base = "Пн, Ср, Пт";
  } else if (val === "1") {
    base = "по понедельникам";
  } else if (val === "5") {
    base = "по пятницам";
  }
  return atTime ? `${base}, к ${atTime}` : base;
}

type ManagerDigestMetrics = {
  managerId: string;
  managerName: string;
  dealsCount: number;
  qualifiedCount: number;
  wonCount: number;
  wonAmount: number;
  completedTasks: number;
  overdueTasks: number;
  activeTasks: number;
  targetDeals: number | null;
  targetWon: number | null;
  deviationDeals: number | null;
  deviationWon: number | null;
};

type DigestRow = {
  id: string;
  digestType: string;
  periodFrom: string;
  periodTo: string;
  createdAt: string;
  payloadJson: {
    summaryText?: string;
    totals?: {
      dealsCount: number;
      qualifiedCount: number;
      wonCount: number;
      wonAmount: number;
      completedTasks: number;
      overdueTasks: number;
      activeTasks: number;
    };
    managers?: ManagerDigestMetrics[];
  };
};

type TeamUser = {
  id: string;
  email: string;
  name: string;
  role: "admin" | "manager" | "viewer";
  telegramUsername: string | null;
  telegramUserId: string | null;
  targetDeals: number | null;
  targetWon: number | null;
};

type TrackerConfigSummary = {
  enabled: boolean;
  chatId: string | null;
  managerChatId: string | null;
  reminderCooldownHours: number;
  draftTtlHours: number;
  hasBotToken: boolean;
  hasWebhookSecret: boolean;
  webhookPath: string;
};

type CrmTaskRow = {
  id: string;
  title: string;
  completed: boolean;
  dueAt: string | null;
  assignedToId: string | null;
  externalCalendarEventId: string | null;
  lastReminderSentAt: string | null;
  escalationSentAt: string | null;
  assignee?: {
    id: string;
    name: string;
    email: string;
    telegramUsername: string | null;
  } | null;
};

type TaskDraftRow = {
  id: string;
  chatId: string;
  title: string;
  assigneeUserId: string | null;
  assigneeHandle: string | null;
  dueAt: string | null;
  confidence: number;
  status: "pending" | "confirmed" | "cancelled" | "expired";
  expiresAt: string;
  createdAt: string;
};

const DIGEST_TYPE_LABEL: Record<string, string> = {
  monday: "Понедельник",
  friday: "Пятница",
  manual: "Внеплановая",
};

const DRAFT_STATUS_LABEL: Record<TaskDraftRow["status"], string> = {
  pending: "Ждёт подтверждения",
  confirmed: "Подтверждён",
  cancelled: "Отменён",
  expired: "Истёк",
};

const ROLE_LABEL: Record<string, string> = {
  admin: "Админ",
  manager: "Менеджер",
  viewer: "Наблюдатель",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function StandupDigestsPanel({
  workspaceId,
  role,
  initialCalendarEnabled: _initialCalendarEnabled,
  showHubLink = true,
}: {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
  initialCalendarEnabled: boolean;
  showHubLink?: boolean;
}) {
  const [activeTab, setActiveTab] = useState<TeamTab>("digests");

  // Планёрки
  const [digests, setDigests] = useState<DigestRow[]>([]);
  const [digestType, setDigestType] = useState<DigestType>("monday");
  const [digestModalOpen, setDigestModalOpen] = useState(false);
  const [generating, setGenerating] = useState(false);

  // Задачи и черновики
  const [tasks, setTasks] = useState<CrmTaskRow[]>([]);
  const [drafts, setDrafts] = useState<TaskDraftRow[]>([]);
  const [taskStatusFilter, setTaskStatusFilter] = useState<TaskFilterStatus>("open");
  const [taskAssigneeFilter, setTaskAssigneeFilter] = useState<string>("all");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDueAt, setNewTaskDueAt] = useState("");
  const [newTaskAssigneeId, setNewTaskAssigneeId] = useState("");
  const [creatingTask, setCreatingTask] = useState(false);
  const [draftAssignees, setDraftAssignees] = useState<Record<string, string>>({});

  // Команда и бот
  const [teamUsers, setTeamUsers] = useState<TeamUser[]>([]);
  const [trackerConfig, setTrackerConfig] = useState<TrackerConfigSummary | null>(null);
  const [userDrafts, setUserDrafts] = useState<
    Record<
      string,
      {
        telegramUsername: string;
        telegramUserId: string;
        targetDeals: string;
        targetWon: string;
      }
    >
  >({});
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<"manager" | "admin" | "viewer">("manager");
  const [addingMember, setAddingMember] = useState(false);

  // Командный ритм и сигналы рабочего чата
  const [rhythm, setRhythm] = useState<TeamRhythmData | null>(null);
  const [pollEnabled, setPollEnabled] = useState(false);
  const [pollHour, setPollHour] = useState("10");
  const [pollText, setPollText] = useState("Доброе утро! Над чем сегодня работаете?");
  const [savingPoll, setSavingPoll] = useState(false);
  const [recTitle, setRecTitle] = useState("");
  const [recRule, setRecRule] = useState("daily");
  const [recAtTime, setRecAtTime] = useState("10:00");
  const [recAssigneeId, setRecAssigneeId] = useState("");
  const [addingRec, setAddingRec] = useState(false);

  // Общие состояния
  const [loading, setLoading] = useState(true);
  const [tasksReady, setTasksReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Страница листается во внутренней области: без фокуса в ней PageDown и пробел не работают
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => mainRef.current?.focus({ preventScroll: true }), []);

  const loadDigests = useCallback(async () => {
    const res = await fetch(
      `/api/crm/digests?workspaceId=${encodeURIComponent(workspaceId)}`,
      { cache: "no-store" }
    );
    const data = (await res.json()) as { digests?: DigestRow[]; error?: string };
    if (!res.ok) throw new Error(data.error || "Ошибка загрузки сводок");
    setDigests(data.digests || []);
  }, [workspaceId]);

  const loadTasksAndDrafts = useCallback(async () => {
    const params = new URLSearchParams({ workspaceId });
    if (taskStatusFilter !== "all") params.set("status", taskStatusFilter);
    if (taskAssigneeFilter !== "all") params.set("assignedToId", taskAssigneeFilter);

    const [tasksRes, draftsRes] = await Promise.all([
      fetch(`/api/crm/tasks?${params.toString()}`, { cache: "no-store" }),
      fetch(`/api/crm/tasks/drafts?workspaceId=${encodeURIComponent(workspaceId)}`, {
        cache: "no-store",
      }),
    ]);
    const tasksData = (await tasksRes.json()) as { tasks?: CrmTaskRow[]; error?: string };
    const draftsData = (await draftsRes.json()) as {
      drafts?: TaskDraftRow[];
      error?: string;
    };
    if (!tasksRes.ok) throw new Error(tasksData.error || "Ошибка загрузки задач");
    if (!draftsRes.ok) throw new Error(draftsData.error || "Ошибка загрузки черновиков");
    setTasks(tasksData.tasks || []);
    setDrafts(draftsData.drafts || []);
  }, [workspaceId, taskStatusFilter, taskAssigneeFilter]);

  const loadTeam = useCallback(async () => {
    const res = await fetch(
      `/api/crm/team?workspaceId=${encodeURIComponent(workspaceId)}`,
      { cache: "no-store" }
    );
    const data = (await res.json()) as {
      users?: TeamUser[];
      trackerConfig?: TrackerConfigSummary;
      error?: string;
    };
    if (!res.ok) throw new Error(data.error || "Ошибка загрузки команды");
    const users = data.users || [];
    setTeamUsers(users);
    if (data.trackerConfig) setTrackerConfig(data.trackerConfig);

    const nextDrafts: Record<
      string,
      {
        telegramUsername: string;
        telegramUserId: string;
        targetDeals: string;
        targetWon: string;
      }
    > = {};
    for (const u of users) {
      nextDrafts[u.id] = {
        telegramUsername: u.telegramUsername ? `@${u.telegramUsername}` : "",
        telegramUserId: u.telegramUserId || "",
        targetDeals: u.targetDeals !== null ? String(u.targetDeals) : "",
        targetWon: u.targetWon !== null ? String(u.targetWon) : "",
      };
    }
    setUserDrafts(nextDrafts);
  }, [workspaceId]);

  const loadRhythm = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/crm/team/rhythm?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { rhythm?: TeamRhythmData };
      if (data.rhythm) {
        setRhythm(data.rhythm);
        setPollEnabled(data.rhythm.morningPollEnabled);
        setPollHour(String(data.rhythm.morningPollHour));
        setPollText(data.rhythm.morningPollText);
      }
    } catch {
      // Не блокируем остальные вкладки при временной ошибке ритма.
    }
  }, [workspaceId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([loadDigests(), loadTeam(), loadRhythm()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка загрузки раздела");
    } finally {
      setLoading(false);
    }
  }, [loadDigests, loadTeam, loadRhythm]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Задачи грузятся отдельно: смена фильтра не прячет раздел и не сбрасывает поля участников
  useEffect(() => {
    void loadTasksAndDrafts()
      .catch((e) => {
        setError(e instanceof Error ? e.message : "Ошибка фильтрации задач");
      })
      .finally(() => setTasksReady(true));
  }, [loadTasksAndDrafts]);

  // Фокус получает само окно, а не кнопка: зажатый Enter не должен сразу отправить сводку.
  // После закрытия фокус возвращается, иначе страница перестаёт листаться с клавиатуры.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!digestModalOpen) return;
    const opener = document.activeElement;
    const main = mainRef.current;
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      const back = opener instanceof HTMLElement && main?.contains(opener) ? opener : main;
      back?.focus({ preventScroll: true });
    };
  }, [digestModalOpen]);

  useEffect(() => {
    if (!digestModalOpen || generating) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDigestModalOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [digestModalOpen, generating]);

  const handleGenerateDigest = async () => {
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/digests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, digestType }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось сформировать сводку");
      setNotice("Сводка планёрки сформирована.");
      setDigestModalOpen(false);
      await loadDigests();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка генерации");
    } finally {
      setGenerating(false);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    setCreatingTask(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          title: newTaskTitle.trim(),
          dueAt: newTaskDueAt ? new Date(newTaskDueAt).toISOString() : undefined,
          assignedToId:
            role === "admin" && newTaskAssigneeId ? newTaskAssigneeId : undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось создать задачу");
      setNewTaskTitle("");
      setNewTaskDueAt("");
      setNotice("Задача создана.");
      await loadTasksAndDrafts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка создания задачи");
    } finally {
      setCreatingTask(false);
    }
  };

  const handleToggleTask = async (task: CrmTaskRow) => {
    setError(null);
    try {
      const res = await fetch(`/api/crm/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, completed: !task.completed }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось обновить задачу");
      await loadTasksAndDrafts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка обновления задачи");
    }
  };

  const handleSnoozeTask24h = async (task: CrmTaskRow) => {
    setError(null);
    try {
      const baseMs = task.dueAt
        ? Math.max(Date.now(), new Date(task.dueAt).getTime())
        : Date.now();
      const nextDueAt = new Date(baseMs + 24 * 60 * 60 * 1000).toISOString();
      const res = await fetch(`/api/crm/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, dueAt: nextDueAt }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось перенести срок");
      setNotice(`Срок задачи «${task.title}» перенесён на +24ч.`);
      await loadTasksAndDrafts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка переноса срока");
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/crm/tasks/${encodeURIComponent(taskId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось удалить задачу");
      await loadTasksAndDrafts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка удаления задачи");
    }
  };

  const handleDraftAction = async (
    draft: TaskDraftRow,
    action: "confirm" | "cancel"
  ) => {
    setError(null);
    setNotice(null);
    try {
      const assigneeUserId =
        draftAssignees[draft.id] !== undefined
          ? draftAssignees[draft.id] || null
          : draft.assigneeUserId;
      const res = await fetch("/api/crm/tasks/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          draftId: draft.id,
          action,
          ...(action === "confirm" ? { assigneeUserId } : {}),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Ошибка обработки черновика");
      setNotice(
        action === "confirm"
          ? "Черновик подтверждён и добавлен в задачи."
          : "Черновик отменён."
      );
      await loadTasksAndDrafts();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка обработки черновика");
    }
  };

  const handleSaveTeamUser = async (userId: string) => {
    const draft = userDrafts[userId];
    if (!draft) return;
    setSavingUserId(userId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/team", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          id: userId,
          telegramUsername: draft.telegramUsername.trim() || null,
          telegramUserId: draft.telegramUserId.trim() || null,
          targetDeals: draft.targetDeals.trim() === "" ? null : Number(draft.targetDeals),
          targetWon: draft.targetWon.trim() === "" ? null : Number(draft.targetWon),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось сохранить настройки участника");
      setNotice("Настройки участника обновлены.");
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сохранения участника");
    } finally {
      setSavingUserId(null);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberEmail.trim() || !newMemberName.trim()) return;
    setAddingMember(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          email: newMemberEmail.trim(),
          name: newMemberName.trim(),
          role: newMemberRole,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось добавить участника");
      setNewMemberEmail("");
      setNewMemberName("");
      setNotice("Участник добавлен в команду.");
      await loadTeam();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка добавления участника");
    } finally {
      setAddingMember(false);
    }
  };

  const latest = digests[0] ?? null;
  const totals = latest?.payloadJson?.totals;
  // Первый абзац повторяет цифры, дальше идут цитаты из рабочего чата
  const [latestLead = "", ...latestFacts] = (latest?.payloadJson?.summaryText || "").split("\n\n");
  const managers = latest?.payloadJson?.managers || [];
  const pendingDraftsCount = useMemo(
    () => drafts.filter((d) => d.status === "pending").length,
    [drafts]
  );
  const unresolvedSignalsCount = useMemo(
    () => (rhythm?.recentSignals || []).filter((s) => !s.resolved).length,
    [rhythm]
  );

  const runRhythmAction = async (
    payload: Record<string, unknown>,
    successMsg?: string
  ) => {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/crm/team/rhythm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, ...payload }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      rhythm?: TeamRhythmData;
      tick?: { spawnedTasks?: number; pollSent?: boolean; errors?: string[] };
    };
    if (!res.ok) {
      throw new Error(data.error || "Ошибка операции командного ритма");
    }
    if (data.rhythm) {
      setRhythm(data.rhythm);
      setPollEnabled(data.rhythm.morningPollEnabled);
      setPollHour(String(data.rhythm.morningPollHour));
      setPollText(data.rhythm.morningPollText);
    }
    if (data.tick?.errors?.length) {
      setError(data.tick.errors.join(" · "));
    } else if (successMsg) {
      setNotice(successMsg);
    }
    return data;
  };

  const assigneeOptions = useMemo(
    () => [
      { value: "", label: "Без изменения / текущий" },
      ...teamUsers.map((u) => ({
        value: u.id,
        label: u.telegramUsername ? `${u.name} (@${u.telegramUsername})` : u.name,
      })),
    ],
    [teamUsers]
  );

  const tabs: TeamTabItem[] = [
    { key: "digests", label: "Планёрки" },
    { key: "tasks", label: "Задачи и бот", count: pendingDraftsCount },
    { key: "rhythm", label: "Ритм и чат", count: unresolvedSignalsCount },
    ...(role === "admin" ? [{ key: "team" as const, label: "Команда и бот" }] : []),
  ];

  const failWith = (fallback: string) => (err: unknown) =>
    setError(err instanceof Error ? err.message : fallback);

  const selectTab = (tab: TeamTab) => {
    setNotice(null);
    setActiveTab(tab);
  };

  return (
    <div className="mteam-shell">
      <TeamSidebar
        tabs={tabs}
        active={activeTab}
        onSelect={selectTab}
        showHubLink={showHubLink}
      />
      <div className="mteam-page">
        <header className="mcat-header mads-header">
          <div className="mcat-header__bar">
            <HomeLogo dot="after" link={showHubLink} />
            <div className="mads-header__side">
              <SiteThemeToggle />
              <AdminLogoutButton />
            </div>
          </div>
        </header>

        <main ref={mainRef} tabIndex={-1} className="mcat-wrap mads-main">
          <div className="mads-title">
            <div>
              <h1>Управление командой</h1>
              <p>Планёрки, задачи и рабочий чат в Telegram</p>
            </div>
            {activeTab === "digests" && (
              <div className="mads-title__side">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setDigestModalOpen(true);
                  }}
                  className="mcat-btn mcat-btn--primary"
                >
                  Сформировать сводку
                </button>
              </div>
            )}
          </div>

          <div className="mcat-tabs" role="group" aria-label="Разделы">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={activeTab === tab.key}
                onClick={() => selectTab(tab.key)}
                className="mcat-tab"
              >
                {tab.label}
                {tab.count ? <span>{tab.count}</span> : null}
              </button>
            ))}
          </div>

          <div className="mads-notes">
            {error && <AdsNote tone="error">{error}</AdsNote>}
            {notice && <AdsNote tone="ok">{notice}</AdsNote>}
          </div>

          {loading || !tasksReady ? (
            <div className="mads-body" role="status" aria-label="Загрузка данных команды">
              <div className="mads-skeleton" />
              <div className="mads-skeleton" />
            </div>
          ) : activeTab === "digests" ? (
            <div className="mads-body">
              {latest ? (
                <section className="mteam-card">
                  <h2>
                    Последняя сводка · {DIGEST_TYPE_LABEL[latest.digestType] ?? latest.digestType}
                  </h2>
                  <p className="mteam-sub">
                    {new Date(latest.periodFrom).toLocaleDateString("ru-RU")} —{" "}
                    {new Date(latest.periodTo).toLocaleDateString("ru-RU")}, собрана{" "}
                    {formatDateTime(latest.createdAt)}
                  </p>

                  {totals ? (
                    <dl className="mteam-stats">
                      <div>
                        <dt>Сделки</dt>
                        <dd>{totals.dealsCount}</dd>
                      </div>
                      <div>
                        <dt>Квалифицировано</dt>
                        <dd>{totals.qualifiedCount}</dd>
                      </div>
                      <div>
                        <dt>Успешно</dt>
                        <dd>{totals.wonCount}</dd>
                      </div>
                      <div>
                        <dt>Сумма продаж</dt>
                        <dd>{formatAmount(totals.wonAmount)}</dd>
                      </div>
                      <div>
                        <dt>Задач закрыто</dt>
                        <dd>{totals.completedTasks}</dd>
                      </div>
                      <div>
                        <dt>Просрочено</dt>
                        <dd className={totals.overdueTasks > 0 ? "is-bad" : undefined}>
                          {totals.overdueTasks}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="mteam-facts">{latestLead}</p>
                  )}
                  {latestFacts.length > 0 && (
                    <p className="mteam-facts">{latestFacts.join("\n\n")}</p>
                  )}

                  {managers.length > 0 && (
                    <div className="mteam-table">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">Менеджер</th>
                            <th scope="col">Сделки / план</th>
                            <th scope="col">Квалиф.</th>
                            <th scope="col">Успешно / план</th>
                            <th scope="col">Сумма</th>
                            <th scope="col">Закрыто задач</th>
                            <th scope="col">Просрочено</th>
                          </tr>
                        </thead>
                        <tbody>
                          {managers.map((m) => (
                            <tr key={m.managerId}>
                              <th scope="row">{m.managerName}</th>
                              <td className={(m.deviationDeals ?? 0) < 0 ? "is-bad" : undefined}>
                                {m.dealsCount} / {m.targetDeals ?? "—"}
                              </td>
                              <td>{m.qualifiedCount}</td>
                              <td className={(m.deviationWon ?? 0) < 0 ? "is-bad" : undefined}>
                                {m.wonCount} / {m.targetWon ?? "—"}
                              </td>
                              <td>{formatAmount(m.wonAmount)}</td>
                              <td>{m.completedTasks}</td>
                              <td className={m.overdueTasks > 0 ? "is-bad" : undefined}>
                                {m.overdueTasks}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              ) : (
                <section className="mteam-card">
                  <h2>Сводок пока нет</h2>
                  <p className="mteam-sub">
                    Нажмите «Сформировать сводку»: соберём сделки и задачи команды за период.
                  </p>
                </section>
              )}

              {digests.length > 1 && (
                <section className="mteam-card">
                  <h2>История сводок</h2>
                  <div className="mteam-list">
                    {digests.slice(1, 10).map((d) => (
                      <div key={d.id} className="mteam-row">
                        <div className="mteam-row__main">
                          <div className="mteam-row__title">
                            <strong>{DIGEST_TYPE_LABEL[d.digestType] ?? d.digestType}</strong>
                            <span className="mteam-meta" style={{ marginTop: 0 }}>
                              {formatDateTime(d.createdAt)}
                            </span>
                          </div>
                          <p className="mteam-meta">
                            {d.payloadJson?.summaryText?.split("\n\n")[0] || "Сводка"}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : activeTab === "tasks" ? (
            <div className="mads-body">
              <section className="mteam-card">
                <h2>Новая задача</h2>
                <form
                  onSubmit={handleCreateTask}
                  className="mteam-form mteam-form--task"
                  data-admin={role === "admin"}
                >
                  <label>
                    <span className="mcat-label">Что сделать</span>
                    <input
                      type="text"
                      value={newTaskTitle}
                      onChange={(e) => setNewTaskTitle(e.target.value)}
                      placeholder="Перезвонить клиенту по сделке"
                      className="mcat-input"
                    />
                  </label>
                  <label>
                    <span className="mcat-label">Срок</span>
                    <input
                      type="datetime-local"
                      value={newTaskDueAt}
                      onChange={(e) => setNewTaskDueAt(e.target.value)}
                      className="mcat-input"
                    />
                  </label>
                  {role === "admin" && (
                    <div>
                      <span className="mcat-label">Исполнитель</span>
                      <StyledDropdown
                        value={newTaskAssigneeId}
                        onChange={setNewTaskAssigneeId}
                        className="mads-select"
                        options={[
                          { value: "", label: "На себя" },
                          ...teamUsers.map((u) => ({ value: u.id, label: u.name })),
                        ]}
                      />
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={creatingTask || !newTaskTitle.trim()}
                    className="mcat-btn mcat-btn--primary"
                  >
                    {creatingTask ? "Создаём…" : "Создать задачу"}
                  </button>
                </form>
              </section>

              {/* Черновики из Telegram-чата */}
              <section className="mteam-card">
                <h2>Черновики из Telegram-чата</h2>
                <p className="mteam-sub">
                  Бот распознал эти задачи в рабочем чате. После подтверждения они попадут в CRM и
                  Google Календарь.
                </p>
                {drafts.length === 0 ? (
                  <p className="mteam-empty">Черновиков пока нет.</p>
                ) : (
                  <div className="mteam-list">
                    {drafts.map((d) => {
                      const isPending = d.status === "pending";
                      const selectedAssignee =
                        draftAssignees[d.id] !== undefined
                          ? draftAssignees[d.id]
                          : d.assigneeUserId || "";
                      return (
                        <div key={d.id} className={`mteam-row ${isPending ? "" : "is-off"}`}>
                          <div className="mteam-row__main">
                            <div className="mteam-row__title">
                              <strong>{d.title}</strong>
                              <span className={`mteam-tag ${isPending ? "mteam-tag--accent" : ""}`}>
                                {DRAFT_STATUS_LABEL[d.status] ?? d.status}
                              </span>
                            </div>
                            <p className="mteam-meta">
                              Срок: {formatDateTime(d.dueAt)} · Кому:{" "}
                              {d.assigneeHandle ? `@${d.assigneeHandle}` : "не указан"} · Уверенность:{" "}
                              {Math.round(d.confidence * 100)}%
                              {isPending ? ` · Истекает: ${formatDateTime(d.expiresAt)}` : ""}
                            </p>
                          </div>
                          {isPending && (
                            <div className="mteam-actions">
                              <StyledDropdown
                                value={selectedAssignee}
                                onChange={(val) =>
                                  setDraftAssignees((prev) => ({ ...prev, [d.id]: val }))
                                }
                                className="mads-select"
                                options={assigneeOptions}
                              />
                              <button
                                type="button"
                                onClick={() => handleDraftAction(d, "confirm")}
                                className="mcat-btn mcat-btn--primary"
                              >
                                Подтвердить
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDraftAction(d, "cancel")}
                                className="mcat-btn mcat-btn--quiet"
                              >
                                Отменить
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Фильтры и список задач */}
              <section className="mteam-card">
                <div className="mteam-head">
                  <div>
                    <h2>Задачи команды: {tasks.length}</h2>
                  </div>
                  <div className="mteam-actions">
                    <StyledDropdown
                      value={taskStatusFilter}
                      onChange={(v) => {
                        setError(null);
                        setTaskStatusFilter(v as TaskFilterStatus);
                      }}
                      className="mads-select"
                      options={[
                        { value: "open", label: "Открытые" },
                        { value: "overdue", label: "Просроченные" },
                        { value: "done", label: "Выполненные" },
                        { value: "all", label: "Все статусы" },
                      ]}
                    />
                    {role === "admin" && (
                      <StyledDropdown
                        value={taskAssigneeFilter}
                        onChange={(v) => {
                          setError(null);
                          setTaskAssigneeFilter(v);
                        }}
                        className="mads-select"
                        options={[
                          { value: "all", label: "Все исполнители" },
                          ...teamUsers.map((u) => ({ value: u.id, label: u.name })),
                        ]}
                      />
                    )}
                  </div>
                </div>

                {tasks.length === 0 ? (
                  <p className="mteam-empty">По выбранным фильтрам задач нет.</p>
                ) : (
                  <div className="mteam-list">
                    {tasks.map((t) => {
                      const isOverdue =
                        !t.completed &&
                        Boolean(t.dueAt) &&
                        new Date(t.dueAt as string).getTime() < Date.now();
                      return (
                        <div key={t.id} className="mteam-row">
                          <div className="mteam-row__main">
                            <div className="mteam-row__title">
                              <strong className={t.completed ? "is-done" : undefined}>{t.title}</strong>
                              {isOverdue && <span className="mteam-tag mteam-tag--bad">Просрочено</span>}
                              {t.externalCalendarEventId && (
                                <span className="mteam-tag">В календаре</span>
                              )}
                            </div>
                            <p className="mteam-meta">
                              {t.assignee?.name || "Не назначен"} · Срок: {formatDateTime(t.dueAt)}
                            </p>
                          </div>
                          <div className="mteam-actions">
                            <button
                              type="button"
                              onClick={() => handleToggleTask(t)}
                              className={`mcat-btn ${t.completed ? "mcat-btn--quiet" : "mcat-btn--primary"}`}
                            >
                              {t.completed ? "Вернуть" : "Сделано"}
                            </button>
                            {!t.completed && (
                              <button
                                type="button"
                                onClick={() => handleSnoozeTask24h(t)}
                                className="mcat-btn mcat-btn--quiet"
                                title="Перенести срок на сутки"
                              >
                                +24 ч
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteTask(t.id)}
                              className="mcat-btn mteam-danger"
                            >
                              Удалить
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          ) : activeTab === "team" ? (
            /* Вкладка «Команда и бот» (только admin) */
            <div className="mads-body">
              <section className="mteam-card">
                <h2>Участники и планы</h2>
                <p className="mteam-sub">
                  Telegram нужен боту, чтобы узнавать автора сообщения. Планы сравниваются с фактом в
                  сводках.
                </p>
                <div className="mteam-list">
                  {teamUsers.map((u) => {
                    const draft = userDrafts[u.id] ?? {
                      telegramUsername: "",
                      telegramUserId: "",
                      targetDeals: "",
                      targetWon: "",
                    };
                    const setDraft = (patch: Partial<typeof draft>) =>
                      setUserDrafts((prev) => ({ ...prev, [u.id]: { ...draft, ...patch } }));
                    return (
                      <div key={u.id} className="mteam-member mteam-form" style={{ marginTop: 0 }}>
                        <div className="mteam-member__who">
                          <div className="mteam-row__title">
                            <strong>{u.name}</strong>
                            <span className="mteam-tag">{ROLE_LABEL[u.role] ?? u.role}</span>
                          </div>
                          <p className="mteam-meta">{u.email}</p>
                        </div>
                        <div className="mcat-form-fields">
                          <label>
                            <span className="mcat-label">Telegram</span>
                            <input
                              type="text"
                              value={draft.telegramUsername}
                              onChange={(e) => setDraft({ telegramUsername: e.target.value })}
                              placeholder="@username"
                              className="mcat-input"
                            />
                          </label>
                          <label>
                            <span className="mcat-label">Telegram ID</span>
                            <input
                              type="text"
                              value={draft.telegramUserId}
                              onChange={(e) => setDraft({ telegramUserId: e.target.value })}
                              placeholder="123456789"
                              className="mcat-input"
                            />
                          </label>
                          <label>
                            <span className="mcat-label">План сделок</span>
                            <input
                              type="number"
                              min={0}
                              value={draft.targetDeals}
                              onChange={(e) => setDraft({ targetDeals: e.target.value })}
                              placeholder="—"
                              className="mcat-input"
                            />
                          </label>
                          <label>
                            <span className="mcat-label">План продаж</span>
                            <input
                              type="number"
                              min={0}
                              value={draft.targetWon}
                              onChange={(e) => setDraft({ targetWon: e.target.value })}
                              placeholder="—"
                              className="mcat-input"
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          disabled={savingUserId === u.id}
                          onClick={() => handleSaveTeamUser(u.id)}
                          className="mcat-btn mcat-btn--quiet"
                        >
                          {savingUserId === u.id ? "Сохраняем…" : "Сохранить"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="mteam-card">
                <h2>Новый участник</h2>
                <form onSubmit={handleAddMember} className="mteam-form mteam-form--member">
                  <label>
                    <span className="mcat-label">Имя</span>
                    <input
                      type="text"
                      value={newMemberName}
                      onChange={(e) => setNewMemberName(e.target.value)}
                      placeholder="Иван Петров"
                      className="mcat-input"
                    />
                  </label>
                  <label>
                    <span className="mcat-label">Email</span>
                    <input
                      type="email"
                      value={newMemberEmail}
                      onChange={(e) => setNewMemberEmail(e.target.value)}
                      placeholder="ivan@company.kz"
                      className="mcat-input"
                    />
                  </label>
                  <div>
                    <span className="mcat-label">Роль</span>
                    <StyledDropdown
                      value={newMemberRole}
                      onChange={(v) => setNewMemberRole(v as "manager" | "admin" | "viewer")}
                      className="mads-select"
                      options={[
                        { value: "manager", label: "Менеджер" },
                        { value: "admin", label: "Админ" },
                        { value: "viewer", label: "Наблюдатель" },
                      ]}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={addingMember || !newMemberEmail.trim() || !newMemberName.trim()}
                    className="mcat-btn mcat-btn--primary"
                  >
                    {addingMember ? "Добавляем…" : "Добавить участника"}
                  </button>
                </form>
              </section>

              {/* Статус бота и вебхука (без секретов) */}
              <section className="mteam-card mads-card">
                <h2>Telegram-бот</h2>
                <p className="mteam-sub">
                  Включение и настройки (chatId, managerChatId, botTokenRef) находятся в разделе
                  «Воркспейсы»: /superadmin/workspaces.
                </p>
                <dl>
                  <div>
                    <dt>Модуль</dt>
                    <dd>{trackerConfig?.enabled ? "Включён" : "Выключен"}</dd>
                  </div>
                  <div>
                    <dt>Рабочий чат</dt>
                    <dd>{trackerConfig?.chatId || "—"}</dd>
                  </div>
                  <div>
                    <dt>Чат руководителя</dt>
                    <dd>{trackerConfig?.managerChatId || "—"}</dd>
                  </div>
                  <div>
                    <dt>Токен бота</dt>
                    <dd>{trackerConfig?.hasBotToken ? "Задан" : "Не задан"}</dd>
                  </div>
                  <div>
                    <dt>Секрет вебхука</dt>
                    <dd>{trackerConfig?.hasWebhookSecret ? "Задан" : "Не задан"}</dd>
                  </div>
                  <div>
                    <dt>Адрес вебхука</dt>
                    <dd className="mcat-mono">
                      {trackerConfig?.webhookPath || "/api/webhooks/telegram/tasks"}
                    </dd>
                  </div>
                </dl>
              </section>
            </div>
          ) : (
            <div className="mads-body">
              {/* Сигналы из рабочего чата */}
              <section className="mteam-card">
                <h2>Сигналы из рабочего чата</h2>
                <p className="mteam-sub">
                  Бот находит в сообщениях и голосовых отчёты, проблемы, переносы сроков и вопросы.
                </p>
                {(rhythm?.recentSignals || []).length === 0 ? (
                  <p className="mteam-empty">
                    Пока сигналов нет. Подключите Telegram-трекер, если он ещё не работает.
                  </p>
                ) : (
                  <div className="mteam-list">
                    {(rhythm?.recentSignals || []).map((sig) => (
                      <div key={sig.id} className={`mteam-row ${sig.resolved ? "is-off" : ""}`}>
                        <div className="mteam-row__main">
                          <div className="mteam-row__title">
                            <span
                              className={`mteam-tag ${
                                sig.resolved
                                  ? ""
                                  : sig.kind === "problem"
                                    ? "mteam-tag--bad"
                                    : sig.kind === "move_due"
                                      ? "mteam-tag--accent"
                                      : ""
                              }`}
                            >
                              {SIGNAL_KIND_LABEL[sig.kind]}
                            </span>
                            <span className="mteam-meta" style={{ marginTop: 0 }}>
                              {sig.authorName} · {formatDateTime(sig.createdAt)}
                              {sig.topicId ? ` · тема #${sig.topicId}` : ""}
                            </span>
                          </div>
                          <p className="mteam-quote">«{sig.quote}»</p>
                          {sig.taskTitle ? (
                            <p className="mteam-meta">Задача: {sig.taskTitle}</p>
                          ) : null}
                        </div>
                        {!sig.resolved && (
                          <div className="mteam-actions">
                            <button
                              type="button"
                              onClick={() =>
                                void runRhythmAction({ action: "resolve_signal", id: sig.id }).catch(
                                  failWith("Ошибка")
                                )
                              }
                              className="mcat-btn mcat-btn--quiet"
                            >
                              Обработано
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Утренний чек-ин */}
              <section className="mteam-card">
                <div className="mteam-head">
                  <div>
                    <h2>Утренний опрос</h2>
                    <p className="mteam-sub">
                      С понедельника по субботу бот спрашивает команду о планах дня и собирает ответы в
                      сводку.
                    </p>
                  </div>
                  {role === "admin" ? (
                    <label className="mteam-check">
                      <input
                        type="checkbox"
                        checked={pollEnabled}
                        onChange={(e) => setPollEnabled(e.target.checked)}
                      />
                      {pollEnabled ? "Включён" : "Выключен"}
                    </label>
                  ) : (
                    <span className="mteam-tag">{pollEnabled ? "Включён" : "Выключен"}</span>
                  )}
                </div>

                {role === "admin" ? (
                  <>
                    <div className="mteam-form mteam-form--poll">
                      <div>
                        <span className="mcat-label">Время (UTC+5)</span>
                        <StyledDropdown
                          value={pollHour}
                          onChange={setPollHour}
                          className="mads-select"
                          options={[
                            { value: "8", label: "08:00" },
                            { value: "9", label: "09:00" },
                            { value: "10", label: "10:00" },
                            { value: "11", label: "11:00" },
                            { value: "12", label: "12:00" },
                          ]}
                        />
                      </div>
                      <label>
                        <span className="mcat-label">Текст вопроса</span>
                        <input
                          type="text"
                          value={pollText}
                          onChange={(e) => setPollText(e.target.value)}
                          maxLength={400}
                          className="mcat-input"
                        />
                      </label>
                    </div>
                    <div className="mteam-actions" style={{ marginTop: 16 }}>
                      <button
                        type="button"
                        disabled={savingPoll}
                        onClick={async () => {
                          setSavingPoll(true);
                          try {
                            await runRhythmAction(
                              {
                                action: "update_poll",
                                morningPollEnabled: pollEnabled,
                                morningPollHour: Number(pollHour),
                                morningPollText: pollText,
                              },
                              "Настройки утреннего опроса сохранены."
                            );
                          } catch (err) {
                            failWith("Ошибка сохранения")(err);
                          } finally {
                            setSavingPoll(false);
                          }
                        }}
                        className="mcat-btn mcat-btn--primary"
                      >
                        {savingPoll ? "Сохраняем…" : "Сохранить"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void runRhythmAction(
                            { action: "send_poll_now" },
                            "Утренний опрос отправлен в рабочий чат."
                          ).catch(failWith("Ошибка отправки"))
                        }
                        className="mcat-btn mcat-btn--quiet"
                      >
                        Отправить сейчас
                      </button>
                      {rhythm?.lastMorningPollDate ? (
                        <span className="mteam-meta" style={{ marginTop: 0 }}>
                          Последняя отправка: {rhythm.lastMorningPollDate}
                        </span>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="mteam-empty">
                    В {pollHour}:00 (UTC+5): «{pollText}»
                    {rhythm?.lastMorningPollDate
                      ? ` · последняя отправка ${rhythm.lastMorningPollDate}`
                      : ""}
                  </p>
                )}
              </section>

              {/* Повторяющиеся задачи */}
              <section className="mteam-card">
                <div className="mteam-head">
                  <div>
                    <h2>Повторяющиеся задачи</h2>
                    <p className="mteam-sub">
                      Создаются по расписанию и приходят в рабочий чат с кнопками выполнения.
                    </p>
                  </div>
                  {role === "admin" && (
                    <div className="mteam-actions">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await runRhythmAction({ action: "run_recurring_now" });
                            setNotice(
                              `Создано регулярных задач на сегодня: ${res.tick?.spawnedTasks ?? 0}`
                            );
                            await loadTasksAndDrafts();
                          } catch (err) {
                            failWith("Ошибка запуска")(err);
                          }
                        }}
                        className="mcat-btn mcat-btn--quiet"
                      >
                        Создать на сегодня
                      </button>
                    </div>
                  )}
                </div>

                {role === "admin" && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!recTitle.trim()) return;
                      setAddingRec(true);
                      try {
                        await runRhythmAction(
                          {
                            action: "add_recurring",
                            title: recTitle.trim(),
                            rule: recRule,
                            atTime: recAtTime,
                            assigneeUserId: recAssigneeId || null,
                          },
                          "Шаблон повторяющейся задачи добавлен."
                        );
                        setRecTitle("");
                      } catch (err) {
                        failWith("Ошибка добавления")(err);
                      } finally {
                        setAddingRec(false);
                      }
                    }}
                    className="mteam-form mteam-form--rule"
                  >
                    <label>
                      <span className="mcat-label">Что сделать</span>
                      <input
                        type="text"
                        value={recTitle}
                        onChange={(e) => setRecTitle(e.target.value)}
                        placeholder="Проверить заявки в CRM"
                        maxLength={200}
                        required
                        className="mcat-input"
                      />
                    </label>
                    <div>
                      <span className="mcat-label">Повтор</span>
                      <StyledDropdown
                        value={recRule}
                        onChange={setRecRule}
                        className="mads-select"
                        options={RECURRING_RULE_OPTIONS}
                      />
                    </div>
                    <label>
                      <span className="mcat-label">К</span>
                      <input
                        type="time"
                        value={recAtTime}
                        onChange={(e) => setRecAtTime(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <div>
                      <span className="mcat-label">Исполнитель</span>
                      <StyledDropdown
                        value={recAssigneeId}
                        onChange={setRecAssigneeId}
                        className="mads-select"
                        options={[
                          { value: "", label: "Без ответственного" },
                          ...teamUsers.map((u) => ({ value: u.id, label: u.name })),
                        ]}
                      />
                    </div>
                    <button type="submit" disabled={addingRec} className="mcat-btn mcat-btn--primary">
                      {addingRec ? "Добавляем…" : "Добавить"}
                    </button>
                  </form>
                )}

                {(rhythm?.recurringTasks || []).length === 0 ? (
                  <p className="mteam-empty">Повторяющихся задач пока нет.</p>
                ) : (
                  <div className="mteam-list">
                    {(rhythm?.recurringTasks || []).map((tpl) => {
                      const assignee = teamUsers.find((u) => u.id === tpl.assigneeUserId);
                      return (
                        <div key={tpl.id} className={`mteam-row ${tpl.enabled ? "" : "is-off"}`}>
                          <div className="mteam-row__main">
                            <div className="mteam-row__title">
                              <strong>{tpl.title}</strong>
                              {!tpl.enabled && <span className="mteam-tag">На паузе</span>}
                            </div>
                            <p className="mteam-meta">
                              {formatRuleShort(tpl.rule, tpl.atTime)}
                              {assignee ? ` · ${assignee.name}` : ""}
                              {tpl.lastSpawnedDate ? ` · создана ${tpl.lastSpawnedDate}` : ""}
                            </p>
                          </div>
                          {role === "admin" && (
                            <div className="mteam-actions">
                              <button
                                type="button"
                                onClick={() =>
                                  void runRhythmAction({
                                    action: "toggle_recurring",
                                    id: tpl.id,
                                    enabled: !tpl.enabled,
                                  }).catch(failWith("Ошибка"))
                                }
                                className="mcat-btn mcat-btn--quiet"
                              >
                                {tpl.enabled ? "Приостановить" : "Включить"}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void runRhythmAction(
                                    { action: "delete_recurring", id: tpl.id },
                                    "Шаблон удалён."
                                  ).catch(failWith("Ошибка"))
                                }
                                className="mcat-btn mteam-danger"
                              >
                                Удалить
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Окно формирования сводки */}
      {digestModalOpen && (
        <div className="mteam-scrim" onClick={() => !generating && setDigestModalOpen(false)}>
          <div
            ref={dialogRef}
            tabIndex={-1}
            className="mteam-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="digest-dialog-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="digest-dialog-title">Сводка к планёрке</h2>
            <p className="mteam-sub">
              Соберём сделки и задачи команды за период, отправим в Telegram и добавим встречу в
              Google Календарь, если они подключены.
            </p>
            {error && (
              <div style={{ marginTop: 16 }}>
                <AdsNote tone="error">{error}</AdsNote>
              </div>
            )}
            <div style={{ marginTop: 20 }}>
              <span className="mcat-label">Период</span>
              <StyledDropdown
                value={digestType}
                onChange={(v) => setDigestType(v as DigestType)}
                className="mads-select"
                options={[
                  { value: "monday", label: "Понедельник (7 дней)" },
                  { value: "friday", label: "Пятница (5 дней)" },
                  { value: "manual", label: "Внеплановая" },
                ]}
              />
            </div>
            <div className="mteam-dialog__foot">
              <button
                type="button"
                disabled={generating}
                onClick={() => setDigestModalOpen(false)}
                className="mcat-btn mcat-btn--quiet"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleGenerateDigest}
                disabled={generating}
                className="mcat-btn mcat-btn--primary"
              >
                {generating ? "Считаем…" : "Сформировать"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

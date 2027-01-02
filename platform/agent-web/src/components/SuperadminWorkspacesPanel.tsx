"use client";

import { LoaderCircle } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import AdsNote from "@/components/ads/AdsNote";
import { SaveRow, Switch } from "@/components/agent/AgentControls";
import { ToolChips } from "@/components/sales/ToolField";
import type { KnownWorkspaceSummary, WorkspaceModuleEffectiveDTO } from "@/lib/workspace-modules";

const API = "/api/admin/workspace-modules";
const OFFLINE = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

const FILTERS = [
  { id: "all", label: "Все" },
  { id: "overrides", label: "Со своими настройками" },
  { id: "bridge", label: "С мостом рекламы" },
] as const;

type Reply = {
  ok: boolean;
  modules?: WorkspaceModuleEffectiveDTO[];
  workspaces?: KnownWorkspaceSummary[];
  error: string;
};

async function call(url: string, init?: RequestInit): Promise<Reply> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const data = (await res.json().catch(() => ({}))) as Partial<Reply>;
    return { ...data, ok: res.ok, error: data.error || "Сервер не ответил как нужно. Попробуйте ещё раз." };
  } catch {
    return { ok: false, error: OFFLINE };
  }
}

const toJson = (config: WorkspaceModuleEffectiveDTO["config"]) => JSON.stringify(config ?? {}, null, 2);

/** null: пусто, настройки убираем. undefined: это не JSON-объект. */
function parseConfig(raw: string): Record<string, unknown> | null | undefined {
  if (!raw.trim()) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export default function SuperadminWorkspacesPanel({
  initialWorkspaces,
  initialWorkspaceId,
  initialModules,
}: {
  initialWorkspaces: KnownWorkspaceSummary[];
  initialWorkspaceId: string;
  initialModules: WorkspaceModuleEffectiveDTO[];
}) {
  const [workspaces, setWorkspaces] = useState(initialWorkspaces);
  const [selectedId, setSelectedId] = useState(initialWorkspaceId);
  // null: модули выбранного пространства ещё не пришли. Чужие показывать нельзя.
  const [modules, setModules] = useState<WorkspaceModuleEffectiveDTO[] | null>(initialModules);
  const [loadError, setLoadError] = useState("");
  const current = useRef(initialWorkspaceId);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [newId, setNewId] = useState("");
  const [addError, setAddError] = useState("");
  const [tab, setTab] = useState<"product" | "integration">("product");

  // Всё по модулю хранится с ключом «пространство:модуль», чтобы правки не попали к другому клиенту
  const [saving, setSaving] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [openKey, setOpenKey] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workspaces.filter(
      (w) =>
        w.workspaceId.toLowerCase().includes(q) &&
        (filter !== "overrides" || w.overrideCount > 0) &&
        (filter !== "bridge" || w.bridgeEnabled)
    );
  }, [workspaces, search, filter]);

  async function fetchModules(workspaceId: string) {
    const reply = await call(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`);
    if (current.current !== workspaceId) return;
    if (reply.ok && reply.modules) {
      setModules(reply.modules);
      setLoadError("");
    } else {
      setModules(null);
      setLoadError(reply.error);
    }
  }

  function choose(workspaceId: string) {
    current.current = workspaceId;
    setSelectedId(workspaceId);
    setModules(null);
    setLoadError("");
    setOpenKey(null);
    void fetchModules(workspaceId);
  }

  function dropDraft(key: string) {
    setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)));
  }

  function setError(key: string, text: string) {
    setErrors((prev) => ({ ...prev, [key]: text }));
  }

  async function save(
    mod: WorkspaceModuleEffectiveDTO,
    enabled: boolean,
    config?: Record<string, unknown> | null
  ) {
    const workspaceId = selectedId;
    const key = `${workspaceId}:${mod.moduleKey}`;
    setSaving(key);
    setError(key, "");
    const reply = await call(API, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, moduleKey: mod.moduleKey, enabled, config }),
    });
    if (reply.ok) {
      if (config !== undefined) {
        dropDraft(key);
      }
      const [list] = await Promise.all([
        call(`${API}?listWorkspaces=1`),
        current.current === workspaceId ? fetchModules(workspaceId) : null,
      ]);
      if (list.workspaces) setWorkspaces(list.workspaces);
    } else {
      setError(key, reply.error);
    }
    setSaving(null);
  }

  function saveConfig(mod: WorkspaceModuleEffectiveDTO, raw: string) {
    const config = parseConfig(raw);
    if (config === undefined) {
      setError(
        `${selectedId}:${mod.moduleKey}`,
        "Настройки не сохранены: нужен объект JSON в фигурных скобках. Проверьте кавычки и запятые."
      );
      return;
    }
    void save(mod, mod.enabled, config);
  }

  function add(e: FormEvent) {
    e.preventDefault();
    const id = newId.trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      setAddError("Только латинские буквы, цифры, _ и -, до 64 знаков.");
      return;
    }
    if (!workspaces.some((w) => w.workspaceId === id)) {
      setWorkspaces((prev) => [...prev, { workspaceId: id, overrideCount: 0, bridgeEnabled: false }]);
    }
    setAddError("");
    setNewId("");
    setSearch("");
    setFilter("all");
    choose(id);
  }

  const groups = {
    product: modules?.filter((m) => m.group !== "integration") ?? [],
    integration: modules?.filter((m) => m.group === "integration") ?? [],
  };
  const count = (list: WorkspaceModuleEffectiveDTO[]) =>
    modules ? ` ${list.filter((m) => m.enabled).length}/${list.length}` : "";
  const isNew = workspaces.find((w) => w.workspaceId === selectedId)?.overrideCount === 0;

  return (
    <div className="mtool maudit mteam">
      <aside className="mtool-side" aria-label="Пространства">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Найти пространство"
          aria-label="Найти пространство"
          className="mcat-input"
        />
        <ToolChips label="Показать" options={FILTERS} value={filter} onChange={setFilter} />
        <div className="mquiz-list mws-list">
          {visible.map((w) => (
            <button
              key={w.workspaceId}
              type="button"
              className="maudit-call"
              aria-pressed={w.workspaceId === selectedId}
              onClick={() => choose(w.workspaceId)}
            >
              <span className="maudit-call__top">
                <strong>{w.workspaceId}</strong>
              </span>
              <span className="maudit-call__meta">
                {w.overrideCount ? `Своих настроек: ${w.overrideCount}` : "Всё по умолчанию"}
                {w.bridgeEnabled && " · мост рекламы"}
              </span>
            </button>
          ))}
          {!visible.length && <p className="maudit-hint">Ничего не нашлось</p>}
        </div>
        <form className="mteam-card maudit-stack" onSubmit={add}>
          <div>
            <label className="mcat-label" htmlFor="ws-new">
              Новое пространство
            </label>
            <div className="maudit-line">
              <input
                id="ws-new"
                value={newId}
                onChange={(e) => {
                  setNewId(e.target.value);
                  setAddError("");
                }}
                placeholder="dental_almaty"
                autoCapitalize="none"
                spellCheck={false}
                className="mcat-input"
              />
              <button type="submit" className="mcat-btn mcat-btn--quiet" disabled={!newId.trim()}>
                Открыть
              </button>
            </div>
          </div>
          {addError && <AdsNote tone="error">{addError}</AdsNote>}
        </form>
      </aside>

      <div className="mtool-main">
        <section className="mteam-card maudit-stack" aria-busy={!modules && !loadError}>
          <div>
            <h2 className="break-words">{selectedId}</h2>
            <p className="mteam-sub">
              {isNew
                ? "Своих настроек нет. Пространство сохранится, когда вы переключите первый модуль"
                : "Настройки клиента важнее общих настроек сервера"}
            </p>
          </div>
          <div className="mcat-tabs" role="group" aria-label="Группа модулей">
            {(
              [
                ["product", "Продукты"],
                ["integration", "Интеграции"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="mcat-tab"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
              >
                {label}
                {count(groups[id])}
              </button>
            ))}
          </div>

          {loadError ? (
            <>
              <AdsNote tone="error">Модули не загрузились. {loadError}</AdsNote>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet justify-self-start"
                onClick={() => choose(selectedId)}
              >
                Попробовать ещё раз
              </button>
            </>
          ) : !modules ? (
            <p className="maudit-hint" role="status">
              <LoaderCircle className="mads-spin inline" size={16} aria-hidden="true" /> Загружаем модули…
            </p>
          ) : (
            <ul className="mws-modules">
              {groups[tab].map((mod) => {
                const key = `${selectedId}:${mod.moduleKey}`;
                const stored = toJson(mod.config);
                const draft = drafts[key] ?? stored;
                const open = openKey === key;
                return (
                  <li key={mod.moduleKey}>
                    <div className="mws-module">
                      <div>
                        <h3>{mod.title}</h3>
                        <p>{mod.description}</p>
                        <div className="mws-tags">
                          <code>{mod.moduleKey}</code>
                          <span>{mod.source === "db" ? "Настроено для клиента" : "По умолчанию"}</span>
                          {mod.status === "planned" && <span>Ещё в разработке</span>}
                          {mod.updatedAt && (
                            <span suppressHydrationWarning>
                              Изменено {new Date(mod.updatedAt).toLocaleDateString("ru-RU")}
                            </span>
                          )}
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`Настройки JSON: ${mod.title}`}
                            onClick={() => setOpenKey(open ? null : key)}
                          >
                            {draft !== stored ? "Настройки JSON, не сохранены" : "Настройки JSON"}
                          </button>
                        </div>
                      </div>
                      <Switch
                        checked={mod.enabled}
                        disabled={saving !== null}
                        label={mod.title}
                        onChange={(next) => void save(mod, next)}
                      />
                    </div>
                    {open && (
                      <div className="maudit-stack">
                        <textarea
                          rows={6}
                          value={draft}
                          readOnly={saving === key}
                          onChange={(e) => {
                            const value = e.target.value;
                            setDrafts((prev) => ({ ...prev, [key]: value }));
                          }}
                          aria-label={`Настройки JSON: ${mod.title}`}
                          spellCheck={false}
                          className="mcat-input mws-config"
                        />
                        <SaveRow
                          dirty={draft !== stored}
                          saving={saving === key}
                          onSave={() => saveConfig(mod, draft)}
                          onCancel={() => {
                            dropDraft(key);
                            setError(key, "");
                          }}
                        />
                      </div>
                    )}
                    {errors[key] && <AdsNote tone="error">{errors[key]}</AdsNote>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

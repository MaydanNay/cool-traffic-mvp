"use client";

import { useMemo, useState } from "react";
import { ArrowDown, Plus, Printer, X } from "lucide-react";
import AgentDialog from "@/components/agent/AgentDialog";
import CopyButton from "@/components/sales/CopyButton";
import KpPaper from "@/components/sales/KpPaper";
import ToolField, { ToolChips } from "@/components/sales/ToolField";
import { buildPersonalKp, KP_PRESETS, type KpAudience, type KpDeployment } from "@/lib/kp-builder";
import { CATALOG_CATEGORIES, SERVICE_CATALOG } from "@/lib/service-catalog";

const GROUPS = CATALOG_CATEGORIES.map((c) => ({
  ...c,
  items: SERVICE_CATALOG.filter((i) => i.category === c.id),
})).filter((c) => c.items.length > 0);

const AUDIENCES: Array<{ id: KpAudience; label: string }> = [
  { id: "owner", label: "Собственник" },
  { id: "targetologist", label: "Таргетолог" },
];
const DEPLOYMENTS: Array<{ id: KpDeployment; label: string }> = [
  { id: "saas", label: "Облако" },
  { id: "dedicated", label: "Отдельный сервер" },
];

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

export default function KpBuilderPanel() {
  const first = KP_PRESETS[1];
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [niche, setNiche] = useState("");
  const [price, setPrice] = useState("");
  const [manager, setManager] = useState("");
  const [note, setNote] = useState("");
  const [audience, setAudience] = useState<KpAudience>(first.audience);
  const [deployment, setDeployment] = useState<KpDeployment>("saas");
  const [ids, setIds] = useState<string[]>(first.selectedIds);
  const [view, setView] = useState<"pdf" | "text">("pdf");
  const [modulesOpen, setModulesOpen] = useState(false);
  const [moduleQuery, setModuleQuery] = useState("");

  function toggleModule(id: string) {
    setIds((now) => (now.includes(id) ? now.filter((item) => item !== id) : [...now, id]));
  }

  function closeModules() {
    setModulesOpen(false);
    setModuleQuery("");
  }

  const filteredGroups = useMemo(() => {
    const q = moduleQuery.trim().toLowerCase();
    if (!q) return GROUPS;
    return GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((item) =>
        `${item.title} ${item.subtitle} ${item.summary} ${item.setupTime}`.toLowerCase().includes(q)
      ),
    })).filter((g) => g.items.length > 0);
  }, [moduleQuery]);

  const kp = useMemo(
    () =>
      buildPersonalKp({
        companyName: company,
        contactName: contact,
        niche,
        audience,
        deployment,
        selectedIds: ids,
        priceText: price,
        managerName: manager,
        extraNote: note,
      }),
    [company, contact, niche, audience, deployment, ids, price, manager, note]
  );
  const empty = kp.selectedItems.length === 0;

  return (
    <div className="mtool maudit mteam">
      <a href="#kp-result" className="mcat-btn mcat-btn--quiet mstool-jump print:hidden">
        <ArrowDown size={16} aria-hidden="true" /> К готовому предложению
      </a>
      <div className="mtool-side print:hidden">
        <section className="mteam-card maudit-stack">
          <h2>Клиент</h2>
          <ToolField id="kp-company" label="Компания" value={company} onChange={setCompany} />
          <ToolField id="kp-contact" label="Имя" value={contact} onChange={setContact} />
          <ToolField
            id="kp-niche"
            label="Ниша"
            value={niche}
            onChange={setNiche}
            placeholder="Стоматология, Алматы"
          />
          <ToolChips label="Кто читает" options={AUDIENCES} value={audience} onChange={setAudience} />
        </section>

        <section className="mteam-card maudit-stack">
          <h2>Условия</h2>
          <ToolField
            id="kp-price"
            label="Цена"
            value={price}
            onChange={setPrice}
            placeholder="150 000 ₸ в месяц"
          />
          <ToolChips label="Где работает" options={DEPLOYMENTS} value={deployment} onChange={setDeployment} />
          <ToolField
            id="kp-note"
            label="Комментарий"
            rows={3}
            maxLength={1000}
            value={note}
            onChange={setNote}
            placeholder="Скидка при оплате за 3 месяца"
          />
          <ToolField id="kp-manager" label="Менеджер" value={manager} onChange={setManager} />
        </section>

        <section className="mteam-card maudit-stack">
          <div className="maudit-row maudit-row--between">
            <h2>Модули: {kp.selectedItems.length}</h2>
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              onClick={() => setModulesOpen(true)}
            >
              <Plus size={15} aria-hidden="true" /> Модуль
            </button>
          </div>
          {kp.selectedItems.length === 0 ? (
            <p className="maudit-hint">Модули не выбраны. Нажмите «+ Модуль», чтобы собрать предложение.</p>
          ) : (
            <>
              <ul className="mkp-picked">
                {kp.selectedItems.map((item) => (
                  <li key={item.id} className="mkp-picked__item">
                    <div>
                      <strong>{item.title}</strong>
                      <small>{item.setupTime}</small>
                    </div>
                    <button
                      type="button"
                      className="mkp-picked__remove"
                      aria-label={`Убрать модуль «${item.title}»`}
                      title="Убрать модуль"
                      onClick={() => toggleModule(item.id)}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="maudit-link justify-self-start"
                onClick={() => setIds([])}
              >
                Снять все
              </button>
            </>
          )}
        </section>
      </div>

      <div className="mtool-main" id="kp-result">
        <div className="mtool-bar print:hidden">
          <div className="mcat-tabs" role="group" aria-label="Вид предложения">
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={view === "pdf"}
              onClick={() => setView("pdf")}
            >
              Предложение
            </button>
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={view === "text"}
              onClick={() => setView("text")}
            >
              Текст для мессенджера
            </button>
          </div>
          <div className="mteam-actions">
            {view === "pdf" ? (
              <>
                <CopyButton key="md" text={empty ? "" : kp.markdownText} label="Копировать текст" />
                <button
                  type="button"
                  className="mcat-btn mcat-btn--primary"
                  disabled={empty}
                  onClick={() => window.print()}
                >
                  <Printer size={16} aria-hidden="true" /> Сохранить в PDF
                </button>
              </>
            ) : (
              <CopyButton key="msg" primary text={empty ? "" : kp.messengerText} />
            )}
          </div>
        </div>
        {empty && <p className="maudit-hint is-warn print:hidden">Отметьте хотя бы один модуль.</p>}
        {view === "text" && (
          <pre className="mteam-card mtool-text print:hidden" tabIndex={0}>
            {kp.messengerText}
          </pre>
        )}
        {/* Лист всегда на странице, чтобы печать работала с любой вкладки */}
        <KpPaper
          kp={kp}
          contact={contact.trim()}
          price={price.trim()}
          note={note.trim()}
          manager={manager.trim()}
          hidden={view === "text"}
        />
      </div>

      {modulesOpen && (
        <AgentDialog
          wide
          title="Выбор модулей"
          sub={`Выбрано: ${kp.selectedItems.length} из ${SERVICE_CATALOG.length}`}
          onClose={closeModules}
          foot={
            <>
              {ids.length > 0 && (
                <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setIds([])}>
                  Снять все
                </button>
              )}
              <button type="button" className="mcat-btn mcat-btn--primary" onClick={closeModules}>
                Готово
              </button>
            </>
          }
        >
          <input
            type="search"
            value={moduleQuery}
            onChange={(e) => setModuleQuery(e.target.value)}
            placeholder="Найти модуль по названию или задаче"
            aria-label="Найти модуль"
            className="mcat-input"
          />
          {!moduleQuery.trim() && (
            <details className="mkp-group">
              <summary className="maudit-link">Готовые наборы</summary>
              <div className="mkp-presets">
                {KP_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="maudit-call"
                    aria-pressed={audience === p.audience && sameIds(ids, p.selectedIds)}
                    onClick={() => {
                      setAudience(p.audience);
                      setIds(p.selectedIds);
                    }}
                  >
                    <span className="maudit-call__top">
                      <strong>{p.label}</strong>
                    </span>
                    <span className="maudit-call__meta">{p.description}</span>
                  </button>
                ))}
              </div>
            </details>
          )}
          <div className="mkp-modal-groups">
            {filteredGroups.length === 0 ? (
              <p className="maudit-hint">По запросу ничего не найдено.</p>
            ) : (
              filteredGroups.map((g) => (
                <fieldset key={g.id} className="mkp-modal-group">
                  <legend className="mcat-label">{g.label}</legend>
                  <div className="mkp-modal-grid">
                    {g.items.map((item) => {
                      const checked = ids.includes(item.id);
                      return (
                        <label
                          key={item.id}
                          className="mkp-option"
                          data-on={checked ? "true" : "false"}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleModule(item.id)}
                          />
                          <span>
                            <strong>{item.title}</strong>
                            <small>{item.setupTime}</small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ))
            )}
          </div>
        </AgentDialog>
      )}
    </div>
  );
}

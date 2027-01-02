"use client";

import { useMemo, useState } from "react";
import { ArrowDown } from "lucide-react";
import { NumberInput } from "@/components/agent/AgentControls";
import CopyButton from "@/components/sales/CopyButton";
import ToolField, { ToolChips } from "@/components/sales/ToolField";
import {
  buildSalesScripts,
  NICHE_PRESETS,
  type NichePreset,
  type RoiInput,
  SCRIPT_CATEGORIES,
  SCRIPT_PRODUCTS,
  SCRIPT_TONES,
  type ScriptCategory,
  type ScriptProductFocus,
  type ScriptTone,
} from "@/lib/sales-scripts";

const presetRoi = (p: NichePreset): RoiInput => ({
  leadsPerDay: p.defaultLeadsPerDay,
  avgCheckKzt: p.defaultAvgCheckKzt,
  lostPct: p.defaultLostPct,
  conversionPct: p.defaultConversionPct,
});

/** Границы те же, что в расчёте: вне их сумма была бы не по введённым цифрам. */
const ROI_FIELDS: Array<{ key: keyof RoiInput; label: string; min: number; max: number }> = [
  { key: "leadsPerDay", label: "Заявок в день", min: 0, max: 5000 },
  { key: "avgCheckKzt", label: "Средний чек, ₸", min: 0, max: 50_000_000 },
  { key: "lostPct", label: "Теряется заявок, %", min: 0, max: 95 },
  { key: "conversionPct", label: "Покупают из заявок, %", min: 1, max: 100 },
];
const NO_ROI: RoiInput = { leadsPerDay: 0, avgCheckKzt: 0, lostPct: 0, conversionPct: 1 };

const ruNum = (n: number) => n.toLocaleString("ru-RU");

export default function SalesScriptsPanel() {
  const [first] = NICHE_PRESETS;
  const [clientName, setClientName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [niche, setNiche] = useState(first.nicheText);
  const [priceText, setPriceText] = useState("");
  const [managerName, setManagerName] = useState("");
  const [catalogUrl, setCatalogUrl] = useState("");
  const [productFocus, setProductFocus] = useState<ScriptProductFocus>("ai_seller");
  const [tone, setTone] = useState<ScriptTone>("business");
  const [preset, setPreset] = useState(first);
  /** Цифры клиента. null: пока показываем пример ниши */
  const [ownRoi, setOwnRoi] = useState<RoiInput | null>(null);
  const [category, setCategory] = useState<"all" | ScriptCategory>("all");
  const [query, setQuery] = useState("");

  const roi = ownRoi ?? presetRoi(preset);
  const badField = ROI_FIELDS.find(({ key, min, max }) => !(roi[key] >= min && roi[key] <= max));

  const bundle = useMemo(
    () =>
      buildSalesScripts({
        clientName,
        companyName,
        niche,
        productFocus,
        tone,
        priceText,
        managerName,
        catalogUrl,
        roi: badField ? NO_ROI : roi,
      }),
    [clientName, companyName, niche, productFocus, tone, priceText, managerName, catalogUrl, roi, badField]
  );

  const q = query.trim().toLowerCase();
  const found = bundle.scripts.filter(
    (s) => !q || [s.title, s.whenToUse, s.text, ...s.tags].join(" ").toLowerCase().includes(q)
  );
  const shown = found.filter((s) => category === "all" || s.category === category);
  const hasSum = bundle.roi.lostRevenuePerMonthKzt > 0;

  return (
    <div className="mtool maudit mteam">
      <a href="#sc-result" className="mcat-btn mcat-btn--quiet mstool-jump print:hidden">
        <ArrowDown size={16} aria-hidden="true" /> Сразу к скриптам
      </a>
      <div className="mtool-side">
        <section className="mteam-card maudit-stack">
          <h2>Клиент</h2>
          <ToolField id="sc-name" label="Имя" value={clientName} onChange={setClientName} />
          <ToolField id="sc-company" label="Компания" value={companyName} onChange={setCompanyName} />
          <ToolChips
            label="Ниша"
            options={NICHE_PRESETS}
            value={niche === preset.nicheText ? preset.id : null}
            onChange={(id) => {
              const next = NICHE_PRESETS.find((p) => p.id === id);
              if (!next) return;
              setPreset(next);
              setNiche(next.nicheText);
            }}
          />
          <ToolField id="sc-niche" label="Как написать нишу в тексте" value={niche} onChange={setNiche} />
        </section>

        <section className="mteam-card maudit-stack">
          <h2>Предложение</h2>
          <ToolChips
            label="Продукт"
            options={SCRIPT_PRODUCTS}
            value={productFocus}
            onChange={setProductFocus}
          />
          <ToolChips label="Тон" options={SCRIPT_TONES} value={tone} onChange={setTone} />
          <ToolField
            id="sc-price"
            label="Цена"
            value={priceText}
            onChange={setPriceText}
            placeholder="от 150 000 ₸ в месяц"
          />
          <ToolField
            id="sc-url"
            label="Ссылка на каталог или кейс"
            value={catalogUrl}
            onChange={setCatalogUrl}
            maxLength={300}
            placeholder="https://"
          />
          <ToolField id="sc-manager" label="Менеджер" value={managerName} onChange={setManagerName} />
        </section>

        <section className="mteam-card maudit-stack">
          <div>
            <h2>Сколько теряет клиент</h2>
            <p className="mteam-sub">Сумма попадает в ответ на «Дорого» и сообщение на 3-й день.</p>
          </div>
          <div className="mscript-roi">
            {ROI_FIELDS.map(({ key, label, min, max }) => (
              <div key={key}>
                <label className="mcat-label" htmlFor={`sc-${key}`}>
                  {label}
                </label>
                <NumberInput
                  id={`sc-${key}`}
                  min={min}
                  max={max}
                  step="any"
                  value={roi[key]}
                  onChange={(value) => setOwnRoi({ ...roi, [key]: value })}
                />
              </div>
            ))}
          </div>
          {badField ? (
            <p className="maudit-hint is-warn">
              «{badField.label}»: нужно от {ruNum(badField.min)} до {ruNum(badField.max)}. Пока в скриптах нет
              суммы.
            </p>
          ) : (
            <div className="mscript-sum">
              <strong>{bundle.roi.lostRevenueFormatted}</strong>
              <span>
                в месяц: {ruNum(bundle.roi.lostLeadsPerMonth)} из {ruNum(bundle.roi.monthlyLeads)} заявок,{" "}
                {ruNum(bundle.roi.lostDealsPerMonth)} продаж
              </span>
            </div>
          )}
          {ownRoi ? (
            <button type="button" className="maudit-link" onClick={() => setOwnRoi(null)}>
              Вернуть цифры примера
            </button>
          ) : (
            <p className="maudit-hint is-warn">Это пример для ниши. Впишите цифры клиента.</p>
          )}
        </section>
      </div>

      <div className="mtool-main" id="sc-result">
        <div className="mscript-find">
          <input
            type="search"
            value={query}
            aria-label="Поиск по скриптам"
            placeholder="Найти возражение или слово"
            onChange={(e) => setQuery(e.target.value)}
            className="mcat-input"
          />
          <CopyButton
            text={bundle.fullFollowupChain}
            label="Копировать дожим"
            title="Копировать три сообщения дожима"
          />
        </div>
        <div className="mtool-chips" role="group" aria-label="Этап продажи">
          {[{ id: "all" as const, label: "Все" }, ...SCRIPT_CATEGORIES].map((c) => (
            <button
              key={c.id}
              type="button"
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              aria-pressed={category === c.id}
              onClick={() => setCategory(c.id)}
            >
              {c.label} {c.id === "all" ? found.length : found.filter((s) => s.category === c.id).length}
            </button>
          ))}
        </div>
        {shown.length === 0 && (
          <div className="mteam-card maudit-stack">
            <p>Ничего не нашлось.</p>
            <div>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                onClick={() => {
                  setQuery("");
                  setCategory("all");
                }}
              >
                Показать все
              </button>
            </div>
          </div>
        )}
        {shown.map((s) => (
          <article key={s.id} className="mteam-card maudit-stack">
            <div className="mscript-head">
              <div>
                <h2>{s.title}</h2>
                <p className="mteam-sub">{s.whenToUse}</p>
              </div>
              <CopyButton text={s.text} title={`Копировать: ${s.title}`} />
            </div>
            <p className="mtool-text">{s.text}</p>
            {!ownRoi && hasSum && s.text.includes(bundle.roi.lostRevenueFormatted) && (
              <p className="maudit-hint is-warn">Сумма из примера. Перед отправкой впишите цифры клиента.</p>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}

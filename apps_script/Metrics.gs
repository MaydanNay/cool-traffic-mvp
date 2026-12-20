/**
 * Слой расчётов метрик РНП, агрегации по датам, дельт и флагов внимания.
 * Все вычисления защищены от деления на ноль, пустых строк и дублей.
 */

/**
 * Преобразует значение ячейки в конечное число или 0.
 * Поддерживает пробелы-разделители тысяч и запятую как десятичный разделитель.
 * @param {*} val
 * @return {number}
 */
function toNumber_(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return isFinite(val) ? val : 0;
  var s = String(val)
    .replace(/\u00a0/g, '')
    .replace(/\s+/g, '')
    .replace(/,/g, '.')
    .replace(/[^\d.-]/g, '');
  if (!s || s === '-' || s === '.') return 0;
  var n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

/**
 * Безопасное деление: при делителе <= 0 или некорректных числах возвращает 0.
 * @param {number} numerator
 * @param {number} denominator
 * @param {number=} multiplier
 * @return {number}
 */
function safeDiv(numerator, denominator, multiplier) {
  var mult = multiplier === undefined ? 1 : multiplier;
  if (!isFinite(numerator) || !isFinite(denominator) || denominator <= 0) return 0;
  var res = (numerator / denominator) * mult;
  return isFinite(res) ? res : 0;
}

/**
 * Округляет число до заданного количества знаков после запятой.
 * @param {number} val
 * @param {number=} digits
 * @return {number}
 */
function roundNum(val, digits) {
  var d = digits === undefined ? 2 : digits;
  if (!isFinite(val)) return 0;
  var factor = Math.pow(10, d);
  return Math.round(val * factor) / factor;
}

/**
 * Считает процентное изменение (дельта %) к предыдущему периоду.
 * Возвращает null, если база для сравнения равна 0 (чтобы не делить на 0).
 * @param {number} cur
 * @param {number} prev
 * @return {number|null}
 */
function calcDeltaPct(cur, prev) {
  if (!isFinite(cur) || !isFinite(prev) || prev === 0) return null;
  return roundNum(((cur - prev) / Math.abs(prev)) * 100, 1);
}

/**
 * Извлекает и агрегирует по дате записи из 2D-массива листа «РНП».
 * @param {Array<Array<*>>} values
 * @param {string=} projectFilter
 * @return {{
 *   days: Array<Object>,
 *   projects: Array<string>,
 *   campaigns: Array<Object>,
 *   hasCampaigns: boolean,
 *   hasProjects: boolean,
 *   colMap: Object<string, number>
 * }}
 */
function extractRnpRecords(values, projectFilter) {
  if (!values || values.length < 2) {
    return {
      days: [],
      projects: [],
      campaigns: [],
      hasCampaigns: false,
      hasProjects: false,
      colMap: values && values.length ? buildColumnMap(values[0]) : {}
    };
  }

  var colMap = buildColumnMap(values[0]);
  if (colMap.date === undefined) {
    return { days: [], projects: [], campaigns: [], hasCampaigns: false, hasProjects: false, colMap: colMap };
  }

  var filterNorm = projectFilter && String(projectFilter).trim() !== '' && String(projectFilter).trim() !== 'Все'
    ? String(projectFilter).trim().toLowerCase()
    : null;

  var byDate = {};
  var projectsSet = {};
  var rawCampaignRows = [];
  var hasCampaigns = colMap.campaign !== undefined;
  var hasProjects = colMap.project !== undefined;

  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    if (!row || row.length === 0) continue;

    var dt = parseRnpDate(row[colMap.date]);
    if (!dt) continue; // пропускаем пустые строки и строки «Итого»

    var projName = hasProjects ? String(row[colMap.project] || '').trim() : '';
    if (projName) projectsSet[projName] = true;
    if (filterNorm && hasProjects && projName.toLowerCase() !== filterNorm) {
      continue;
    }

    var spend = colMap.spend !== undefined ? toNumber_(row[colMap.spend]) : 0;
    var impressions = colMap.impressions !== undefined ? toNumber_(row[colMap.impressions]) : 0;
    var clicks = colMap.clicks !== undefined ? toNumber_(row[colMap.clicks]) : 0;
    var leads = colMap.leads !== undefined ? toNumber_(row[colMap.leads]) : 0;
    var deals = colMap.deals !== undefined ? toNumber_(row[colMap.deals]) : 0;
    var payments = colMap.payments !== undefined ? toNumber_(row[colMap.payments]) : 0;
    var revenue = colMap.revenue !== undefined ? toNumber_(row[colMap.revenue]) : 0;
    var activeCampaigns = colMap.activeCampaigns !== undefined ? toNumber_(row[colMap.activeCampaigns]) : 0;
    var disapprovedAds = colMap.disapprovedAds !== undefined ? toNumber_(row[colMap.disapprovedAds]) : 0;

    var key = formatDateKey(dt);
    if (!byDate[key]) {
      byDate[key] = {
        date: dt,
        dateKey: key,
        spend: 0,
        impressions: 0,
        clicks: 0,
        leads: 0,
        deals: 0,
        payments: 0,
        revenue: 0,
        activeCampaigns: 0,
        disapprovedAds: 0
      };
    }

    var d = byDate[key];
    d.spend += spend;
    d.impressions += impressions;
    d.clicks += clicks;
    d.leads += leads;
    d.deals += deals;
    d.payments += payments;
    d.revenue += revenue;
    d.activeCampaigns = Math.max(d.activeCampaigns, activeCampaigns);
    d.disapprovedAds = Math.max(d.disapprovedAds, disapprovedAds);

    if (hasCampaigns) {
      var camp = String(row[colMap.campaign] || '').trim() || 'Без названия';
      var st = colMap.status !== undefined ? String(row[colMap.status] || '').trim() : '';
      rawCampaignRows.push({
        dateKey: key,
        campaign: camp,
        status: st || '—',
        spend: spend,
        impressions: impressions,
        clicks: clicks,
        leads: leads,
        payments: payments,
        revenue: revenue
      });
    }
  }

  var days = Object.keys(byDate).sort().map(function (k) {
    var item = byDate[k];
    item.spend = roundNum(item.spend, 2);
    item.revenue = roundNum(item.revenue, 2);
    item.ctr = roundNum(safeDiv(item.clicks, item.impressions, 100), 2);
    item.cpl = roundNum(safeDiv(item.spend, item.leads), 2);
    item.cr = roundNum(safeDiv(item.payments, item.leads, 100), 2);
    item.roas = roundNum(safeDiv(item.revenue, item.spend), 2);
    return item;
  });

  return {
    days: days,
    projects: Object.keys(projectsSet).sort(),
    rawCampaignRows: rawCampaignRows,
    hasCampaigns: hasCampaigns && rawCampaignRows.length > 0,
    hasProjects: hasProjects && Object.keys(projectsSet).length > 0,
    colMap: colMap
  };
}

/**
 * Агрегирует кампании строго за выбранный период [fromKey, toKey].
 * @param {Array<Object>} rawCampaignRows
 * @param {string} fromKey
 * @param {string} toKey
 * @return {Array<Object>}
 */
function aggregateCampaignsInRange_(rawCampaignRows, fromKey, toKey) {
  var byCampaign = {};
  for (var i = 0; i < (rawCampaignRows || []).length; i++) {
    var r = rawCampaignRows[i];
    if (r.dateKey < fromKey || r.dateKey > toKey) continue;
    var ck = r.campaign + '||' + r.status;
    if (!byCampaign[ck]) {
      byCampaign[ck] = {
        campaign: r.campaign,
        status: r.status,
        spend: 0,
        impressions: 0,
        clicks: 0,
        leads: 0,
        payments: 0,
        revenue: 0
      };
    }
    byCampaign[ck].spend += r.spend;
    byCampaign[ck].impressions += r.impressions;
    byCampaign[ck].clicks += r.clicks;
    byCampaign[ck].leads += r.leads;
    byCampaign[ck].payments += r.payments;
    byCampaign[ck].revenue += r.revenue;
  }
  return Object.keys(byCampaign).map(function (ck) {
    var c = byCampaign[ck];
    c.spend = roundNum(c.spend, 2);
    c.revenue = roundNum(c.revenue, 2);
    c.ctr = roundNum(safeDiv(c.clicks, c.impressions, 100), 2);
    c.cpl = roundNum(safeDiv(c.spend, c.leads), 2);
    c.roas = roundNum(safeDiv(c.revenue, c.spend), 2);
    return c;
  }).sort(function (a, b) { return b.spend - a.spend; });
}

/**
 * Агрегирует массив дневных записей в итоговые метрики периода.
 * @param {Array<Object>} days
 * @return {Object}
 */
function aggregateDays(days) {
  var t = {
    daysCount: days.length,
    spend: 0,
    impressions: 0,
    clicks: 0,
    leads: 0,
    deals: 0,
    payments: 0,
    revenue: 0,
    maxDisapproved: 0,
    lastActiveCampaigns: 0
  };

  for (var i = 0; i < days.length; i++) {
    var d = days[i];
    t.spend += d.spend;
    t.impressions += d.impressions;
    t.clicks += d.clicks;
    t.leads += d.leads;
    t.deals += d.deals;
    t.payments += d.payments;
    t.revenue += d.revenue;
    if (d.disapprovedAds > t.maxDisapproved) t.maxDisapproved = d.disapprovedAds;
    t.lastActiveCampaigns = d.activeCampaigns;
  }

  t.spend = roundNum(t.spend, 2);
  t.revenue = roundNum(t.revenue, 2);
  t.ctr = roundNum(safeDiv(t.clicks, t.impressions, 100), 2);
  t.cpl = roundNum(safeDiv(t.spend, t.leads), 2);
  t.cr = roundNum(safeDiv(t.payments, t.leads, 100), 2);
  t.roas = roundNum(safeDiv(t.revenue, t.spend), 2);
  return t;
}

/**
 * Вычисляет метрики для текущего и предыдущего периодов, дельты и флаги внимания.
 * @param {Array<Object>} allDays Отсортированный список дневных записей
 * @param {{from: Date, to: Date, prevFrom: Date, prevTo: Date}} range
 * @return {Object}
 */
function computeDashboardMetrics(allDays, range, rawCampaignRows) {
  var fromKey = formatDateKey(range.from);
  var toKey = formatDateKey(range.to);
  var prevFromKey = formatDateKey(range.prevFrom);
  var prevToKey = formatDateKey(range.prevTo);

  var curDays = [];
  var prevDays = [];

  for (var i = 0; i < allDays.length; i++) {
    var d = allDays[i];
    if (d.dateKey >= fromKey && d.dateKey <= toKey) curDays.push(d);
    else if (d.dateKey >= prevFromKey && d.dateKey <= prevToKey) prevDays.push(d);
  }

  var current = aggregateDays(curDays);
  var previous = aggregateDays(prevDays);

  var metricKeys = [
    'spend', 'impressions', 'clicks', 'ctr',
    'leads', 'cpl', 'deals', 'payments', 'revenue', 'cr', 'roas'
  ];
  var deltas = {};
  for (var k = 0; k < metricKeys.length; k++) {
    var key = metricKeys[k];
    deltas[key] = calcDeltaPct(current[key], previous[key]);
  }

  var flags = buildAttentionFlags_(curDays, current);
  var summaryText = buildClientSummaryText_(current, deltas, range);
  var campaigns = aggregateCampaignsInRange_(rawCampaignRows, fromKey, toKey);

  return {
    range: range,
    curDays: curDays,
    prevDays: prevDays,
    current: current,
    previous: previous,
    deltas: deltas,
    campaigns: campaigns,
    flags: flags,
    summaryText: summaryText
  };
}

/**
 * Формирует список флагов внимания для версии «Таргетолог».
 * @param {Array<Object>} curDays
 * @param {Object} current
 * @return {Array<{level: string, date: string, title: string, detail: string}>}
 */
function buildAttentionFlags_(curDays, current) {
  var flags = [];
  if (!curDays.length) {
    flags.push({
      level: 'info',
      date: '—',
      title: 'Нет данных за период',
      detail: 'Проверьте наличие строк в листе «РНП» или расширьте диапазон дат.'
    });
    return flags;
  }

  var avgCpl = current.cpl;
  var avgCr = current.cr;

  for (var i = 0; i < curDays.length; i++) {
    var d = curDays[i];
    if (d.spend > 0 && d.leads === 0) {
      flags.push({
        level: 'critical',
        date: d.dateKey,
        title: 'Нулевые лиды при расходе',
        detail: 'Расход ' + d.spend + ', лидов 0'
      });
    } else if (avgCpl > 0 && d.cpl > avgCpl * CT_CONFIG.FLAGS.CPL_SPIKE_RATIO) {
      flags.push({
        level: 'warning',
        date: d.dateKey,
        title: 'CPL выше среднего',
        detail: 'CPL ' + d.cpl + ' (средний за период ' + avgCpl + ')'
      });
    }

    if (avgCr > 0 && d.leads >= 3 && d.cr < avgCr * CT_CONFIG.FLAGS.CR_DROP_RATIO) {
      flags.push({
        level: 'warning',
        date: d.dateKey,
        title: 'Просадка CR (лид→продажа)',
        detail: 'CR ' + d.cr + '% (средний ' + avgCr + '%)'
      });
    }

    if (d.disapprovedAds > 0) {
      flags.push({
        level: 'critical',
        date: d.dateKey,
        title: 'Отклонённые объявления',
        detail: 'Количество: ' + d.disapprovedAds
      });
    }
  }

  return flags;
}

/**
 * Генерирует краткий текстовый итог за период для клиентского дашборда.
 * @param {Object} current
 * @param {Object} deltas
 * @param {Object} range
 * @return {string}
 */
function buildClientSummaryText_(current, deltas, range) {
  if (!current.daysCount) {
    return 'За выбранный период (' + range.label + ') данные пока не поступили.';
  }
  var fmtD = function (v) { return v === null ? 'н/д' : (v > 0 ? '+' + v + '%' : v + '%'); };
  var parts = [
    'Период ' + range.label + ' (' + current.daysCount + ' дн.):',
    '• Расход: ' + current.spend + ' (' + fmtD(deltas.spend) + ' к прошлому периоду)',
    '• Лиды: ' + current.leads + ' (' + fmtD(deltas.leads) + '), стоимость лида (CPL): ' + current.cpl + ' (' + fmtD(deltas.cpl) + ')',
    '• Продажи/оплаты: ' + current.payments + ' (' + fmtD(deltas.payments) + ')'
  ];
  if (current.revenue > 0) {
    parts.push('• Выручка: ' + current.revenue + ', окупаемость (ROAS): ' + current.roas + 'x');
  }
  return parts.join('\n');
}

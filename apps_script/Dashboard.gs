/**
 * Построение и обновление двух версий дашборда РНП:
 * 1) «Дашборд_Таргетолог» — подробная аналитика, флаги внимания, графики, кампании.
 * 2) «Дашборд_Клиент» — чистый светлый вид без служебных метрик и технического шума.
 *
 * Сырой лист «РНП» используется только на чтение и никогда не изменяется.
 */

/**
 * Создаёт кастомное меню Cool Traffic при открытии таблицы.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Cool Traffic')
    .addItem('Обновить оба дашборда', 'refreshAllDashboards')
    .addItem('Только Таргетолог', 'refreshTargetologDashboard')
    .addItem('Только Клиент', 'refreshClientDashboard')
    .addSeparator()
    .addItem('Пересобрать формат', 'rebuildDashboardsFormat')
    .addItem('Защитить лист Клиента', 'protectClientSheet')
    .addItem('Установить автообновление (08:15)', 'installDailyTrigger')
    .addToUi();
}

/**
 * Автоматически обновляет дашборды при изменении фильтров периода/проекта на листе таргетолога.
 * @param {Object} e
 */
function onEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  if (sheet.getName() !== CT_CONFIG.TARGETOLOG_SHEET) return;
  var a1 = e.range.getA1Notation();
  if (a1 === CT_CONFIG.CTRL.PERIOD_PRESET ||
      a1 === CT_CONFIG.CTRL.DATE_FROM ||
      a1 === CT_CONFIG.CTRL.DATE_TO ||
      a1 === CT_CONFIG.CTRL.PROJECT_FILTER) {
    refreshAllDashboards();
  }
}

/**
 * Обновляет оба дашборда (Таргетолог + Клиент).
 */
function refreshAllDashboards() {
  var ctx = loadDashboardContext_(false);
  renderTargetologSheet_(ctx, false);
  renderClientSheet_(ctx, false);
}

/**
 * Обновляет только лист «Дашборд_Таргетолог».
 */
function refreshTargetologDashboard() {
  var ctx = loadDashboardContext_(false);
  renderTargetologSheet_(ctx, false);
}

/**
 * Обновляет только лист «Дашборд_Клиент».
 */
function refreshClientDashboard() {
  var ctx = loadDashboardContext_(false);
  renderClientSheet_(ctx, false);
}

/**
 * Полностью пересобирает структуру и форматирование обоих дашбордов.
 */
function rebuildDashboardsFormat() {
  var ctx = loadDashboardContext_(true);
  renderTargetologSheet_(ctx, true);
  renderClientSheet_(ctx, true);
}

/**
 * Читает сырой лист «РНП» (read-only), фильтры управления и вычисляет метрики.
 * @param {boolean} resetControls
 * @return {Object}
 */
function loadDashboardContext_(resetControls) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rnpSheet = ss.getSheetByName(CT_CONFIG.RNP_SHEET);
  var values = rnpSheet ? rnpSheet.getDataRange().getValues() : [];

  var tSheet = getOrCreateSheet_(ss, CT_CONFIG.TARGETOLOG_SHEET);
  var preset = '14d';
  var customFrom = null;
  var customTo = null;
  var projectFilter = 'Все';

  if (!resetControls) {
    var rawPreset = String(tSheet.getRange(CT_CONFIG.CTRL.PERIOD_PRESET).getValue() || '').trim();
    if (rawPreset) preset = rawPreset;
    customFrom = parseRnpDate(tSheet.getRange(CT_CONFIG.CTRL.DATE_FROM).getValue());
    customTo = parseRnpDate(tSheet.getRange(CT_CONFIG.CTRL.DATE_TO).getValue());
    var rawProj = String(tSheet.getRange(CT_CONFIG.CTRL.PROJECT_FILTER).getValue() || '').trim();
    if (rawProj) projectFilter = rawProj;
  }

  var extracted = extractRnpRecords(values, projectFilter);
  var anchorDate = extracted.days.length
    ? extracted.days[extracted.days.length - 1].date
    : parseRnpDate(new Date());

  var range = resolvePeriodRange(preset, customFrom, customTo, anchorDate);
  var metrics = computeDashboardMetrics(extracted.days, range, extracted.rawCampaignRows);

  return {
    ss: ss,
    extracted: extracted,
    range: range,
    metrics: metrics,
    projectFilter: projectFilter,
    updatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Moscow', 'dd.MM.yyyy HH:mm')
  };
}

/**
 * Возвращает лист по имени или создаёт новый.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} name
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

/**
 * Удаляет все существующие графики на листе (защита от дублей при повторном обновлении).
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function clearCharts_(sheet) {
  var charts = sheet.getCharts();
  for (var i = 0; i < charts.length; i++) {
    sheet.removeChart(charts[i]);
  }
}

/**
 * Форматирует дельту % для отображения в ячейке.
 * @param {number|null} val
 * @return {string}
 */
function fmtDelta_(val) {
  if (val === null || val === undefined || !isFinite(val)) return 'н/д';
  return (val > 0 ? '+' : '') + val + '%';
}

// ============================================================================
// 1. ВЕРСИЯ «ТАРГЕТОЛОГ»
// ============================================================================

/**
 * Строит и обновляет лист «Дашборд_Таргетолог».
 * @param {Object} ctx
 * @param {boolean} rebuildFormat
 */
function renderTargetologSheet_(ctx, rebuildFormat) {
  var sheet = getOrCreateSheet_(ctx.ss, CT_CONFIG.TARGETOLOG_SHEET);
  clearCharts_(sheet);

  // Сохраняем текущие фильтры перед очисткой рабочей области (ниже строки 4)
  if (rebuildFormat || !sheet.getRange('A1').getValue()) {
    sheet.clear();
    setupTargetologControls_(sheet, ctx);
  } else {
    // Очищаем всё ниже панели управления (строка 5 и ниже)
    var maxRows = Math.max(sheet.getMaxRows(), 60);
    sheet.getRange(5, 1, maxRows - 4, 14).clearContent().clearFormat();
    updateProjectDropdown_(sheet, ctx.extracted.projects);
  }

  // Шапка
  sheet.getRange('A1:J1').merge()
    .setValue('Cool Traffic — Дашборд таргетолога')
    .setFontSize(14).setFontWeight('bold')
    .setBackground('#16181d').setFontColor('#ffffff').setVerticalAlignment('middle');
  sheet.setRowHeight(1, 36);

  sheet.getRange('A2:J2').merge()
    .setValue('Период: ' + ctx.range.label + ' (' + ctx.range.days + ' дн.) · Обновлено: ' + ctx.updatedAt)
    .setFontSize(10).setFontColor('#6b7280').setBackground('#f5f6f8');

  var cur = ctx.metrics.current;
  var del = ctx.metrics.deltas;

  // Блок KPI (строки 5–8)
  sheet.getRange('A5:J5').merge()
    .setValue('Ключевые показатели за период (сравнение с предыдущими ' + ctx.range.days + ' дн.)')
    .setFontWeight('bold').setFontSize(11).setBackground('#eef2ff').setFontColor('#1e293b');

  var kpiHeaders = [
    'Расход', 'Показы', 'Клики', 'CTR, %', 'Лиды',
    'CPL', 'Записи (CRM)', 'Продажи', 'Выручка', 'ROAS'
  ];
  var kpiValues = [
    cur.spend, cur.impressions, cur.clicks, cur.ctr, cur.leads,
    cur.cpl, cur.deals, cur.payments, cur.revenue, cur.roas
  ];
  var kpiDeltas = [
    fmtDelta_(del.spend), fmtDelta_(del.impressions), fmtDelta_(del.clicks), fmtDelta_(del.ctr), fmtDelta_(del.leads),
    fmtDelta_(del.cpl), fmtDelta_(del.deals), fmtDelta_(del.payments), fmtDelta_(del.revenue), fmtDelta_(del.roas)
  ];

  sheet.getRange(6, 1, 1, 10).setValues([kpiHeaders])
    .setFontWeight('bold').setFontSize(9).setFontColor('#6b7280').setBackground('#f9fafb')
    .setHorizontalAlignment('center');
  sheet.getRange(7, 1, 1, 10).setValues([kpiValues])
    .setFontWeight('bold').setFontSize(12).setHorizontalAlignment('center')
    .setNumberFormats([['#,##0.00', '#,##0', '#,##0', '0.00"%"', '#,##0', '#,##0.00', '#,##0', '#,##0', '#,##0.00', '0.00"x"']]);
  sheet.getRange(8, 1, 1, 10).setValues([kpiDeltas])
    .setFontSize(9).setFontColor('#4b5563').setHorizontalAlignment('center');
  sheet.getRange(6, 1, 3, 10).setBorder(true, true, true, true, true, true, '#e5e7eb', SpreadsheetApp.BorderStyle.SOLID);

  // Доп. строка: CR и статусы
  sheet.getRange('A9').setValue('CR (лид→продажа):').setFontSize(10).setFontColor('#6b7280');
  sheet.getRange('B9').setValue(cur.cr / 100).setNumberFormat('0.00%').setFontWeight('bold');
  sheet.getRange('C9').setValue(fmtDelta_(del.cr)).setFontSize(9).setFontColor('#4b5563');
  sheet.getRange('E9').setValue('Активных кампаний:').setFontSize(10).setFontColor('#6b7280');
  sheet.getRange('F9').setValue(cur.lastActiveCampaigns).setFontWeight('bold');
  sheet.getRange('H9').setValue('Макс. отклонённых:').setFontSize(10).setFontColor('#6b7280');
  sheet.getRange('I9').setValue(cur.maxDisapproved).setFontWeight('bold')
    .setFontColor(cur.maxDisapproved > 0 ? '#b91c1c' : '#15803d');

  // Блок «Флаги внимания» (строки 11+)
  var rowCursor = 11;
  sheet.getRange(rowCursor, 1, 1, 10).merge()
    .setValue('Флаги внимания')
    .setFontWeight('bold').setFontSize(11).setBackground('#fef3c7').setFontColor('#92400e');
  rowCursor++;

  var flags = ctx.metrics.flags;
  sheet.getRange(rowCursor, 1, 1, 4).setValues([['Уровень', 'Дата', 'Флаг', 'Детали']])
    .setFontWeight('bold').setFontSize(9).setBackground('#f9fafb');
  rowCursor++;

  if (flags.length) {
    var flagRows = flags.map(function (f) {
      var label = f.level === 'critical' ? 'КРИТИЧНО' : (f.level === 'warning' ? 'ВНИМАНИЕ' : 'ИНФО');
      return [label, f.date, f.title, f.detail];
    });
    sheet.getRange(rowCursor, 1, flagRows.length, 4).setValues(flagRows).setFontSize(10);
    for (var fi = 0; fi < flags.length; fi++) {
      var bg = flags[fi].level === 'critical' ? '#fee2e2' : (flags[fi].level === 'warning' ? '#fef3c7' : '#f3f4f6');
      sheet.getRange(rowCursor + fi, 1, 1, 1).setBackground(bg).setFontWeight('bold');
    }
    rowCursor += flagRows.length + 1;
  } else {
    sheet.getRange(rowCursor, 1, 1, 4).setValues([['OK', '—', 'Аномалий не обнаружено', 'Все показатели в пределах нормы']])
      .setFontSize(10).setFontColor('#15803d');
    rowCursor += 2;
  }

  // Разбивка по кампаниям (если есть в РНП)
  if (ctx.extracted.hasCampaigns && ctx.metrics.campaigns.length) {
    sheet.getRange(rowCursor, 1, 1, 8).merge()
      .setValue('Разбивка по кампаниям')
      .setFontWeight('bold').setFontSize(11).setBackground('#eef2ff');
    rowCursor++;
    sheet.getRange(rowCursor, 1, 1, 8)
      .setValues([['Кампания', 'Статус', 'Расход', 'Показы', 'Клики', 'CTR %', 'Лиды', 'CPL']])
      .setFontWeight('bold').setFontSize(9).setBackground('#f9fafb');
    rowCursor++;
    var campRows = ctx.metrics.campaigns.map(function (c) {
      return [c.campaign, c.status, c.spend, c.impressions, c.clicks, c.ctr, c.leads, c.cpl];
    });
    sheet.getRange(rowCursor, 1, campRows.length, 8).setValues(campRows).setFontSize(10);
    rowCursor += campRows.length + 1;
  }

  // Таблица динамики по дням (источник для графиков)
  var daysStartRow = rowCursor;
  sheet.getRange(daysStartRow, 1, 1, 10).merge()
    .setValue('Динамика по дням')
    .setFontWeight('bold').setFontSize(11).setBackground('#eef2ff');
  var headerRow = daysStartRow + 1;
  sheet.getRange(headerRow, 1, 1, 10)
    .setValues([['Дата', 'Расход', 'Лиды', 'CPL', 'Показы', 'Клики', 'CTR %', 'Продажи', 'Выручка', 'ROAS']])
    .setFontWeight('bold').setFontSize(9).setBackground('#f9fafb');

  var curDays = ctx.metrics.curDays;
  if (curDays.length) {
    var dayRows = curDays.map(function (d) {
      return [d.dateKey, d.spend, d.leads, d.cpl, d.impressions, d.clicks, d.ctr, d.payments, d.revenue, d.roas];
    });
    var dataRange = sheet.getRange(headerRow + 1, 1, dayRows.length, 10);
    dataRange.setValues(dayRows).setFontSize(10);
    sheet.getRange(headerRow + 1, 2, dayRows.length, 1).setNumberFormat('#,##0.00');
    sheet.getRange(headerRow + 1, 4, dayRows.length, 1).setNumberFormat('#,##0.00');
    sheet.getRange(headerRow + 1, 9, dayRows.length, 1).setNumberFormat('#,##0.00');
    sheet.getRange(headerRow + 1, 10, dayRows.length, 1).setNumberFormat('0.00');

    // Графики справа от всех таблиц (начиная с колонки L = 12, чтобы не перекрывать A..J)
    var chartAnchorRow = 5;
    var chartCol = 12;
    var dateCol = sheet.getRange(headerRow, 1, dayRows.length + 1, 1);
    var spendCol = sheet.getRange(headerRow, 2, dayRows.length + 1, 1);
    var leadsCol = sheet.getRange(headerRow, 3, dayRows.length + 1, 1);
    var cplCol = sheet.getRange(headerRow, 4, dayRows.length + 1, 1);
    var revCol = sheet.getRange(headerRow, 9, dayRows.length + 1, 1);
    var roasCol = sheet.getRange(headerRow, 10, dayRows.length + 1, 1);

    var chart1 = sheet.newChart()
      .setChartType(Charts.ChartType.COLUMN)
      .addRange(dateCol).addRange(spendCol).addRange(leadsCol)
      .setMergeStrategy(Charts.ChartMergeStrategy.MERGE_COLUMNS)
      .setNumHeaders(1)
      .setOption('title', 'Расход и Лиды по дням')
      .setOption('legend', { position: 'bottom' })
      .setPosition(chartAnchorRow, chartCol, 0, 0)
      .setOption('width', 460).setOption('height', 230)
      .build();
    sheet.insertChart(chart1);

    var chart2 = sheet.newChart()
      .setChartType(Charts.ChartType.LINE)
      .addRange(dateCol).addRange(cplCol)
      .setMergeStrategy(Charts.ChartMergeStrategy.MERGE_COLUMNS)
      .setNumHeaders(1)
      .setOption('title', 'Динамика CPL')
      .setOption('legend', { position: 'none' })
      .setPosition(chartAnchorRow + 12, chartCol, 0, 0)
      .setOption('width', 460).setOption('height', 210)
      .build();
    sheet.insertChart(chart2);

    if (cur.revenue > 0) {
      var chart3 = sheet.newChart()
        .setChartType(Charts.ChartType.COLUMN)
        .addRange(dateCol).addRange(revCol).addRange(roasCol)
        .setMergeStrategy(Charts.ChartMergeStrategy.MERGE_COLUMNS)
        .setNumHeaders(1)
        .setOption('title', 'Выручка и ROAS по дням')
        .setOption('legend', { position: 'bottom' })
        .setPosition(chartAnchorRow + 23, chartCol, 0, 0)
        .setOption('width', 460).setOption('height', 210)
        .build();
      sheet.insertChart(chart3);
    }
  } else {
    sheet.getRange(headerRow + 1, 1, 1, 10).merge()
      .setValue('Нет данных за выбранный период').setFontColor('#6b7280');
  }

  for (var col = 1; col <= 10; col++) {
    sheet.setColumnWidth(col, col === 1 ? 120 : 108);
  }
}

/**
 * Настраивает ячейки фильтров на листе «Дашборд_Таргетолог».
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {Object} ctx
 */
function setupTargetologControls_(sheet, ctx) {
  sheet.getRange('A3').setValue('Период:').setFontWeight('bold').setHorizontalAlignment('right');
  var rulePeriod = SpreadsheetApp.newDataValidation()
    .requireValueInList(['7d', '14d', '30d', 'MTD', 'custom'], true)
    .build();
  sheet.getRange(CT_CONFIG.CTRL.PERIOD_PRESET)
    .setValue('14d').setDataValidation(rulePeriod)
    .setBackground('#ffffff').setBorder(true, true, true, true, false, false, '#2f5bea', SpreadsheetApp.BorderStyle.SOLID);

  sheet.getRange('C3').setValue('С:').setFontWeight('bold').setHorizontalAlignment('right');
  sheet.getRange(CT_CONFIG.CTRL.DATE_FROM).setNumberFormat('yyyy-mm-dd').setBackground('#ffffff')
    .setBorder(true, true, true, true, false, false, '#d1d5db', SpreadsheetApp.BorderStyle.SOLID);

  sheet.getRange('E3').setValue('По:').setFontWeight('bold').setHorizontalAlignment('right');
  sheet.getRange(CT_CONFIG.CTRL.DATE_TO).setNumberFormat('yyyy-mm-dd').setBackground('#ffffff')
    .setBorder(true, true, true, true, false, false, '#d1d5db', SpreadsheetApp.BorderStyle.SOLID);

  sheet.getRange('G3').setValue('Проект:').setFontWeight('bold').setHorizontalAlignment('right');
  sheet.getRange(CT_CONFIG.CTRL.PROJECT_FILTER).setValue('Все').setBackground('#ffffff')
    .setBorder(true, true, true, true, false, false, '#d1d5db', SpreadsheetApp.BorderStyle.SOLID);
  updateProjectDropdown_(sheet, ctx.extracted.projects);
}

/**
 * Обновляет выпадающий список проектов в ячейке фильтра H3.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {Array<string>} projects
 */
function updateProjectDropdown_(sheet, projects) {
  var list = ['Все'].concat(projects || []);
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(list, true).build();
  sheet.getRange(CT_CONFIG.CTRL.PROJECT_FILTER).setDataValidation(rule);
}

// ============================================================================
// 2. ВЕРСИЯ «КЛИЕНТ»
// ============================================================================

/**
 * Строит и обновляет минималистичный светлый лист «Дашборд_Клиент».
 * Не содержит технических колонок, ошибок API, статусов кабинетов и чужих проектов.
 * @param {Object} ctx
 * @param {boolean} rebuildFormat
 */
function renderClientSheet_(ctx, rebuildFormat) {
  var sheet = getOrCreateSheet_(ctx.ss, CT_CONFIG.CLIENT_SHEET);
  clearCharts_(sheet);

  // Сохраняем пользовательский текст итога, если он был отредактирован вручную
  var existingSummary = '';
  if (!rebuildFormat) {
    existingSummary = String(sheet.getRange(CT_CONFIG.CLIENT_SUMMARY_CELL).getValue() || '').trim();
  }

  sheet.clear();
  sheet.setHiddenGridlines(true);

  var titleProject = (ctx.projectFilter && ctx.projectFilter !== 'Все') ? ' — ' + ctx.projectFilter : '';
  sheet.getRange('B2:F2').merge()
    .setValue('Отчёт по рекламе' + titleProject)
    .setFontSize(16).setFontWeight('bold').setFontColor('#16181d')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(2, 34);

  sheet.getRange('B3:F3').merge()
    .setValue('Период: ' + ctx.range.label + ' · Обновлено: ' + ctx.updatedAt)
    .setFontSize(10).setFontColor('#6b7280');

  var cur = ctx.metrics.current;
  var del = ctx.metrics.deltas;
  var hasRevenue = cur.revenue > 0;

  // 5 ключевых KPI (строки 5–8)
  var headers = ['Расход', 'Заявки (лиды)', 'Стоимость заявки', 'Продажи / визиты', hasRevenue ? 'Окупаемость (ROAS)' : 'Конверсия'];
  var values = [
    cur.spend,
    cur.leads,
    cur.cpl,
    cur.payments,
    hasRevenue ? cur.roas : cur.cr / 100
  ];
  var deltas = [
    fmtDelta_(del.spend),
    fmtDelta_(del.leads),
    fmtDelta_(del.cpl),
    fmtDelta_(del.payments),
    hasRevenue ? fmtDelta_(del.roas) : fmtDelta_(del.cr)
  ];

  sheet.getRange('B5:F5').setValues([headers])
    .setFontSize(10).setFontWeight('bold').setFontColor('#6b7280')
    .setBackground('#f8fafc').setHorizontalAlignment('center');
  sheet.getRange('B6:F6').setValues([values])
    .setFontSize(14).setFontWeight('bold').setFontColor('#16181d')
    .setBackground('#ffffff').setHorizontalAlignment('center')
    .setNumberFormats([['#,##0.00', '#,##0', '#,##0.00', '#,##0', hasRevenue ? '0.00"x"' : '0.00%']]);
  sheet.getRange('B7:F7').setValues([deltas])
    .setFontSize(9).setFontColor('#6b7280')
    .setBackground('#ffffff').setHorizontalAlignment('center');
  sheet.getRange('B5:F7').setBorder(true, true, true, true, true, true, '#e5e7eb', SpreadsheetApp.BorderStyle.SOLID);
  sheet.setRowHeight(6, 30);

  // Текстовый блок «Краткий итог за период» (строки 13–14)
  sheet.getRange('B13:F13').merge()
    .setValue('Краткий итог за период')
    .setFontSize(11).setFontWeight('bold').setFontColor('#16181d')
    .setBackground('#f8fafc');
  var summaryToWrite = (existingSummary && existingSummary.indexOf('Период ') !== 0 && existingSummary.indexOf('За выбранный период') !== 0)
    ? existingSummary
    : ctx.metrics.summaryText;
  sheet.getRange('B14:F17').merge()
    .setValue(summaryToWrite)
    .setFontSize(10).setFontColor('#374151').setVerticalAlignment('top').setWrap(true)
    .setBackground('#ffffff')
    .setBorder(true, true, true, true, false, false, '#e5e7eb', SpreadsheetApp.BorderStyle.SOLID);

  // Чистая таблица по дням для клиентских графиков (строки 20+)
  var startRow = 20;
  sheet.getRange(startRow, 2, 1, 5)
    .setValues([['Дата', 'Заявки', 'Расход', 'Стоимость заявки', 'Продажи']])
    .setFontSize(9).setFontWeight('bold').setFontColor('#6b7280').setBackground('#f8fafc');

  var curDays = ctx.metrics.curDays;
  if (curDays.length) {
    var rows = curDays.map(function (d) {
      return [d.dateKey, d.leads, d.spend, d.cpl, d.payments];
    });
    sheet.getRange(startRow + 1, 2, rows.length, 5).setValues(rows).setFontSize(10);
    sheet.getRange(startRow + 1, 3, rows.length, 1).setNumberFormat('#,##0');
    sheet.getRange(startRow + 1, 4, rows.length, 2).setNumberFormat('#,##0.00');

    var dateCol = sheet.getRange(startRow, 2, rows.length + 1, 1);
    var leadsCol = sheet.getRange(startRow, 3, rows.length + 1, 1);
    var spendCol = sheet.getRange(startRow, 4, rows.length + 1, 1);
    var cplCol = sheet.getRange(startRow, 5, rows.length + 1, 1);

    var c1 = sheet.newChart()
      .setChartType(Charts.ChartType.COLUMN)
      .addRange(dateCol).addRange(leadsCol).addRange(spendCol)
      .setMergeStrategy(Charts.ChartMergeStrategy.MERGE_COLUMNS)
      .setNumHeaders(1)
      .setOption('title', 'Заявки и расход по дням')
      .setOption('legend', { position: 'bottom' })
      .setPosition(startRow, 8, 10, 0)
      .setOption('width', 440).setOption('height', 230)
      .build();
    sheet.insertChart(c1);

    var c2 = sheet.newChart()
      .setChartType(Charts.ChartType.LINE)
      .addRange(dateCol).addRange(cplCol)
      .setMergeStrategy(Charts.ChartMergeStrategy.MERGE_COLUMNS)
      .setNumHeaders(1)
      .setOption('title', 'Стоимость заявки по дням')
      .setOption('legend', { position: 'none' })
      .setPosition(startRow + 13, 8, 10, 0)
      .setOption('width', 440).setOption('height', 210)
      .build();
    sheet.insertChart(c2);
  } else {
    sheet.getRange(startRow + 1, 2, 1, 5).merge()
      .setValue('Данные за выбранный период ещё не поступили').setFontColor('#6b7280');
  }

  sheet.setColumnWidth(1, 24);
  for (var col = 2; col <= 6; col++) {
    sheet.setColumnWidth(col, 150);
  }
}

/**
 * Защищает лист «Дашборд_Клиент» от случайного редактирования (оставляя только предупреждение/владельца).
 */
function protectClientSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrCreateSheet_(ss, CT_CONFIG.CLIENT_SHEET);
  var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
  for (var i = 0; i < protections.length; i++) {
    protections[i].remove();
  }
  var p = sheet.protect().setDescription('Защита клиентского дашборда Cool Traffic');
  p.setWarningOnly(false);
  var me = Session.getEffectiveUser();
  p.removeEditors(p.getEditors());
  p.addEditor(me);
  if (p.canDomainEdit()) p.setDomainEdit(false);
}

// ============================================================================
// 3. АВТООБНОВЛЕНИЕ (ТРИГГЕРЫ)
// ============================================================================

/**
 * Устанавливает ежедневный триггер обновления дашбордов в 08:15 (через 15 мин после sync_rnp).
 * Предварительно удаляет дубли этого триггера.
 */
function installDailyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'refreshAllDashboards') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('refreshAllDashboards')
    .timeBased()
    .everyDays(1)
    .atHour(8)
    .nearMinute(15)
    .create();
}

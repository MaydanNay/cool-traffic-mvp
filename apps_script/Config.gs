/**
 * Конфигурация дашбордов РНП и маппинг колонок листа «РНП».
 * Совместимо со структурой, которую записывает сервис cool-traffic-mvp.
 */

var CT_CONFIG = {
  // Названия листов
  RNP_SHEET: 'РНП',
  LEADS_SHEET: 'Лиды',
  TARGETOLOG_SHEET: 'Дашборд_Таргетолог',
  CLIENT_SHEET: 'Дашборд_Клиент',

  // Ячейки управления на листе Дашборд_Таргетолог
  CTRL: {
    PERIOD_PRESET: 'B3', // 7d | 14d | 30d | MTD | custom
    DATE_FROM: 'D3',     // для custom
    DATE_TO: 'F3',       // для custom
    PROJECT_FILTER: 'H3' // опциональный фильтр проекта (Все или название/ID)
  },

  // Ячейка ручного/автоматического итога на листе Дашборд_Клиент
  CLIENT_SUMMARY_CELL: 'B14',

  // Синонимы заголовков колонок листа «РНП» (поиск без учёта регистра)
  HEADER_ALIASES: {
    date: ['дата', 'date'],
    spend: ['расход', 'spend'],
    impressions: ['показы', 'impressions'],
    clicks: ['клики', 'clicks'],
    ctr: ['ctr, %', 'ctr %', 'ctr'],
    leads: ['лиды', 'leads'],
    cpl: ['cpl'],
    deals: ['записи/сделки (crm)', 'записи/сделки', 'сделки', 'записи'],
    payments: ['продажи/оплаты (crm)', 'продажи/оплаты', 'продажи', 'оплаты'],
    revenue: ['выручка', 'revenue'],
    cr: ['конверсия лид→продажа, %', 'конверсия лид->продажа, %', 'конверсия %', 'cr'],
    roas: ['roas'],
    activeCampaigns: ['активные кампании', 'active campaigns'],
    disapprovedAds: ['отклонённые объявления', 'отклоненные объявления', 'disapproved ads'],
    updatedAt: ['обновлено', 'updated_at'],
    // Опциональные колонки (если в таблице есть мультиклиентские строки или кампании)
    project: ['проект', 'project', 'project_id'],
    campaign: ['кампания', 'campaign'],
    status: ['статус', 'status']
  },

  // Пороги для блока «Флаги внимания» у таргетолога
  FLAGS: {
    CPL_SPIKE_RATIO: 1.25, // день с CPL на 25%+ выше среднего за период
    CR_DROP_RATIO: 0.6     // день с CR ниже 60% от среднего (при наличии лидов)
  }
};

/**
 * Нормализует строку заголовка для сравнения.
 * @param {*} val
 * @return {string}
 */
function normalizeHeader_(val) {
  return String(val === null || val === undefined ? '' : val)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Строит карту индексов колонок { fieldKey: 0-based index } по первой строке листа «РНП».
 * @param {Array<*>} headerRow
 * @return {Object<string, number>}
 */
function buildColumnMap(headerRow) {
  var normalized = (headerRow || []).map(normalizeHeader_);
  var map = {};
  var keys = Object.keys(CT_CONFIG.HEADER_ALIASES);
  for (var i = 0; i < keys.length; i++) {
    var field = keys[i];
    var aliases = CT_CONFIG.HEADER_ALIASES[field];
    for (var j = 0; j < aliases.length; j++) {
      var idx = normalized.indexOf(aliases[j]);
      if (idx !== -1) {
        map[field] = idx;
        break;
      }
    }
  }
  return map;
}

/**
 * Парсит дату из ячейки Google Sheets (Date, YYYY-MM-DD, DD.MM.YYYY, YYYY-MM-DDTHH:MM...).
 * Возвращает Date в 00:00:00 локального времени или null.
 * @param {*} value
 * @return {Date|null}
 */
function parseRnpDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return null;
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  var s = String(value).trim();
  if (!s) return null;

  // YYYY-MM-DD (или ISO с временем)
  var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return makeValidDate_(parseInt(iso[1], 10), parseInt(iso[2], 10), parseInt(iso[3], 10));
  }

  // DD.MM.YYYY
  var ru = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (ru) {
    return makeValidDate_(parseInt(ru[3], 10), parseInt(ru[2], 10), parseInt(ru[1], 10));
  }

  return null;
}

/**
 * Создаёт Date с проверкой календарной валидности (исключает 31.02 и т.п.).
 * @param {number} y
 * @param {number} m 1..12
 * @param {number} d 1..31
 * @return {Date|null}
 */
function makeValidDate_(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  var dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

/**
 * Форматирует Date в ключ YYYY-MM-DD.
 * @param {Date} dt
 * @return {string}
 */
function formatDateKey(dt) {
  var y = dt.getFullYear();
  var m = ('0' + (dt.getMonth() + 1)).slice(-2);
  var d = ('0' + dt.getDate()).slice(-2);
  return y + '-' + m + '-' + d;
}

/**
 * Возвращает диапазон дат { from: Date, to: Date, prevFrom: Date, prevTo: Date, label: string }
 * для заданного пресета периода ('7d', '14d', '30d', 'MTD', 'custom').
 * @param {string} preset
 * @param {Date|null} customFrom
 * @param {Date|null} customTo
 * @param {Date|null} anchorDate Последняя доступная дата (или сегодня)
 * @return {{from: Date, to: Date, prevFrom: Date, prevTo: Date, label: string}}
 */
function resolvePeriodRange(preset, customFrom, customTo, anchorDate) {
  var end = anchorDate
    ? new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate())
    : parseRnpDate(new Date());
  var p = String(preset || '14d').trim();
  var from;
  var to = end;

  if (p === 'custom' && customFrom && customTo) {
    from = customFrom <= customTo ? customFrom : customTo;
    to = customFrom <= customTo ? customTo : customFrom;
  } else if (p === '7d') {
    from = addDays_(to, -6);
  } else if (p === '30d') {
    from = addDays_(to, -29);
  } else if (p === 'MTD') {
    from = new Date(to.getFullYear(), to.getMonth(), 1);
  } else {
    p = '14d';
    from = addDays_(to, -13);
  }

  var daysCount = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
  var prevTo = addDays_(from, -1);
  var prevFrom = addDays_(prevTo, -(daysCount - 1));

  return {
    preset: p,
    from: from,
    to: to,
    prevFrom: prevFrom,
    prevTo: prevTo,
    days: daysCount,
    label: formatDateKey(from) + ' — ' + formatDateKey(to)
  };
}

/**
 * Сдвигает дату на delta дней без мутации исходной.
 * @param {Date} dt
 * @param {number} delta
 * @return {Date}
 */
function addDays_(dt, delta) {
  return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + delta);
}

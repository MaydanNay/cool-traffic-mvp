/**
 * Локальный тест логики Config.gs, Metrics.gs и синтаксиса Dashboard.gs на фикстурах.
 * Запуск: node apps_script/test_metrics.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ctx = vm.createContext({ console, Math, Date, Object, Array, String, Number, parseInt, parseFloat, isNaN, isFinite });

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, filename), 'utf8');
  vm.runInContext(code, ctx, { filename });
}

loadGs('Config.gs');
loadGs('Metrics.gs');
// Проверяем синтаксическую валидность Dashboard.gs
new vm.Script(fs.readFileSync(path.join(__dirname, 'Dashboard.gs'), 'utf8'), { filename: 'Dashboard.gs' });

const HEADERS = [
  'Дата', 'Расход', 'Показы', 'Клики', 'CTR, %', 'Лиды', 'CPL',
  'Записи/сделки (CRM)', 'Продажи/оплаты (CRM)', 'Выручка',
  'Конверсия лид→продажа, %', 'ROAS', 'Активные кампании', 'Отклонённые объявления', 'Обновлено'
];

function assertNoBadValues(obj, label) {
  const json = JSON.stringify(obj);
  for (const bad of ['NaN', 'Infinity', '#DIV/0!', '#REF!', '#VALUE!']) {
    assert(!json.includes(bad), `${label}: обнаружено запрещённое значение ${bad}`);
  }
}

// 1. Пустой лист РНП
{
  const extEmpty = ctx.extractRnpRecords([]);
  assert.strictEqual(extEmpty.days.length, 0);
  const range = ctx.resolvePeriodRange('14d', null, null, new Date(2026, 11, 20));
  const res = ctx.computeDashboardMetrics(extEmpty.days, range);
  assert.strictEqual(res.current.spend, 0);
  assert.strictEqual(res.current.cpl, 0);
  assert.strictEqual(res.deltas.spend, null);
  assertNoBadValues(res, 'empty_rnp');
}

// 2. 1-дневный лист РНП с нулевыми лидами при расходе (проверка safeDiv и флагов)
{
  const rows = [
    HEADERS,
    ['2026-12-19', '1 500,50', 10000, 120, 1.2, 0, 0, 0, 0, 0, 0, 0, 2, 1, '']
  ];
  const ext = ctx.extractRnpRecords(rows);
  assert.strictEqual(ext.days.length, 1);
  const range = ctx.resolvePeriodRange('7d', null, null, ext.days[0].date);
  const res = ctx.computeDashboardMetrics(ext.days, range);
  assert.strictEqual(res.current.spend, 1500.5);
  assert.strictEqual(res.current.cpl, 0);
  assert.strictEqual(res.current.roas, 0);
  assert.strictEqual(res.deltas.spend, null);
  assert(res.flags.some(f => f.title === 'Нулевые лиды при расходе'));
  assert(res.flags.some(f => f.title === 'Отклонённые объявления'));
  assertNoBadValues(res, 'one_day_rnp');
}

// 3. 30-дневный лист РНП: разные форматы дат, дубль по дате, строка Итого
{
  const rows = [HEADERS];
  for (let i = 0; i < 30; i++) {
    const dt = new Date(2026, 10, 20 + i); // 20 нояб - 19 дек
    const dateVal = i % 3 === 0
      ? `${('0' + dt.getDate()).slice(-2)}.${('0' + (dt.getMonth() + 1)).slice(-2)}.${dt.getFullYear()}`
      : (i % 3 === 1 ? dt : `${dt.getFullYear()}-${('0' + (dt.getMonth() + 1)).slice(-2)}-${('0' + dt.getDate()).slice(-2)}`);
    // Первые 15 дней: расход 1000, лидов 2; вторые 15 дней: расход 2000, лидов 4
    const isSecondHalf = i >= 15;
    rows.push([
      dateVal,
      isSecondHalf ? 2000 : 1000,
      10000,
      200,
      2.0,
      isSecondHalf ? 4 : 2,
      500,
      isSecondHalf ? 3 : 1,
      isSecondHalf ? 2 : 1,
      isSecondHalf ? 10000 : 3000,
      50,
      isSecondHalf ? 5 : 3,
      3,
      0,
      ''
    ]);
  }
  // Добавляем дубль последнего дня и строку Итого
  rows.push(['2026-12-19', 1000, 5000, 100, 2.0, 2, 500, 1, 1, 5000, 50, 5, 3, 0, '']);
  rows.push(['Итого', 999999, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '']);

  const ext = ctx.extractRnpRecords(rows);
  assert.strictEqual(ext.days.length, 30, 'Дубль даты должен агрегироваться, а строка Итого игнорироваться');
  const lastDay = ext.days[ext.days.length - 1];
  assert.strictEqual(lastDay.spend, 3000);
  assert.strictEqual(lastDay.leads, 6);

  const range7 = ctx.resolvePeriodRange('7d', null, null, lastDay.date);
  const res7 = ctx.computeDashboardMetrics(ext.days, range7, ext.rawCampaignRows);
  assert.strictEqual(res7.current.daysCount, 7);
  assert.strictEqual(res7.previous.daysCount, 7);
  // Текущие 7 дней: 6*2000 + 3000 = 15000; прошлые 7 дней: 7*2000 = 14000 (дельта +7.1%)
  assert.strictEqual(res7.current.spend, 15000);
  assert.strictEqual(res7.previous.spend, 14000);
  assert.strictEqual(res7.deltas.spend, 7.1);
  assertNoBadValues(res7, 'thirty_days_rnp');
}

// 4. Фильтрация мультиклиентских строк по проекту
{
  const multiHeaders = ['Проект', ...HEADERS];
  const rows = [
    multiHeaders,
    ['Клиент А', '2026-12-19', 1000, 5000, 100, 2, 5, 200, 2, 1, 5000, 20, 5, 1, 0, ''],
    ['Клиент Б', '2026-12-19', 9000, 9000, 300, 3, 1, 9000, 0, 0, 0, 0, 0, 1, 0, '']
  ];
  const extA = ctx.extractRnpRecords(rows, 'Клиент А');
  assert.deepStrictEqual(extA.projects, ['Клиент А', 'Клиент Б']);
  assert.strictEqual(extA.days.length, 1);
  assert.strictEqual(extA.days[0].spend, 1000);
  assert.strictEqual(extA.days[0].leads, 5);
  assertNoBadValues(extA, 'multi_project');
}

// 5. Разбивка по кампаниям фильтруется строго по выбранному периоду
{
  const campHeaders = ['Кампания', 'Статус', ...HEADERS];
  const rows = [
    campHeaders,
    ['Кампания Старая', 'ACTIVE', '2026-12-01', 5000, 1000, 50, 5, 10, 500, 0, 0, 0, 0, 0, 1, 0, ''],
    ['Кампания Новая', 'ACTIVE', '2026-12-19', 1500, 1000, 40, 4, 3, 500, 0, 0, 0, 0, 0, 1, 0, '']
  ];
  const ext = ctx.extractRnpRecords(rows);
  const range7 = ctx.resolvePeriodRange('7d', null, null, new Date(2026, 11, 19));
  const res = ctx.computeDashboardMetrics(ext.days, range7, ext.rawCampaignRows);
  assert.strictEqual(res.campaigns.length, 1);
  assert.strictEqual(res.campaigns[0].campaign, 'Кампания Новая');
  assert.strictEqual(res.campaigns[0].spend, 1500);
}

console.log('Все тесты Apps Script (Config.gs, Metrics.gs, Dashboard.gs) прошли успешно!');

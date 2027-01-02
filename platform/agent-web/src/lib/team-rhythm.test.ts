import { describe, expect, it } from "vitest";
import {
  analyzeTeamMessageDeterministic,
  computeDueAtForLocalDay,
  fallsOnLocalDate,
  formatRecurringRuleRu,
  isAcknowledgementOnly,
  parseRecurringRule,
  validateAtTime,
} from "./team-rhythm";

describe("team-rhythm", () => {
  it("разбирает и форматирует правила повторения задач", () => {
    expect(parseRecurringRule("daily")).toBe("w:1,2,3,4,5,6");
    expect(formatRecurringRuleRu("w:1,2,3,4,5,6", "10:00")).toBe(
      "каждый рабочий день (Пн–Сб), к 10:00"
    );

    expect(parseRecurringRule("mon,wed,fri")).toBe("w:1,3,5");
    expect(formatRecurringRuleRu("w:1,3,5")).toBe(
      "по понедельникам, средам и пятницам"
    );

    expect(parseRecurringRule("month-15")).toBe("m:15");
    expect(formatRecurringRuleRu("m:15")).toBe("каждый месяц 15-го числа");

    expect(parseRecurringRule("month-last")).toBe("m:31");
    expect(formatRecurringRuleRu("m:31")).toBe("в последний день месяца");

    expect(parseRecurringRule("invalid-rule")).toBeNull();
    expect(parseRecurringRule("month-35")).toBeNull();
    expect(validateAtTime("9:05")).toBe("09:05");
    expect(validateAtTime("25:00")).toBeNull();
  });

  it("корректно проверяет выпадение даты (включая последний день февраля и апреля)", () => {
    expect(fallsOnLocalDate("w:1,2,3,4,5,6", { year: 2026, month: 12, day: 28, weekday: 1 })).toBe(
      true
    );
    expect(fallsOnLocalDate("w:1,2,3,4,5,6", { year: 2026, month: 12, day: 27, weekday: 0 })).toBe(
      false
    );

    expect(fallsOnLocalDate("m:31", { year: 2025, month: 2, day: 28, weekday: 5 })).toBe(true);
    expect(fallsOnLocalDate("m:31", { year: 2025, month: 2, day: 27, weekday: 4 })).toBe(false);
    expect(fallsOnLocalDate("m:31", { year: 2026, month: 4, day: 30, weekday: 4 })).toBe(true);
    // Пятничная задача не должна выпадать на понедельник
    expect(fallsOnLocalDate("w:5", { year: 2026, month: 12, day: 28, weekday: 1 })).toBe(false);
    expect(fallsOnLocalDate("w:5", { year: 2027, month: 1, day: 1, weekday: 5 })).toBe(true);

    const due = computeDueAtForLocalDay({ year: 2026, month: 12, day: 28 }, "10:00", 300);
    expect(due.toISOString()).toBe("2026-12-28T05:00:00.000Z");
  });

  it("отсеивает пустые подтверждения без смысла", () => {
    expect(isAcknowledgementOnly("ок")).toBe(true);
    expect(isAcknowledgementOnly("Принял!")).toBe(true);
    expect(isAcknowledgementOnly("👍")).toBe(true);
    expect(isAcknowledgementOnly("Сделал отчёт по рекламе")).toBe(false);
  });

  it("классифицирует сигналы команды и привязывает к открытой задаче", () => {
    const openTasks = [
      { id: "t1", title: "Подготовить отчёт по рекламе Meta" },
      { id: "t2", title: "Позвонить клиенту в клинику" },
    ];

    expect(analyzeTeamMessageDeterministic({ text: "ок, понял", openTasks }).kind).toBe("ignore");
    expect(analyzeTeamMessageDeterministic({ text: "принял", openTasks }).kind).toBe("ignore");

    const doneRes = analyzeTeamMessageDeterministic({
      text: "Готово, отчёт по рекламе отправил",
      openTasks,
    });
    expect(doneRes.kind).toBe("done");
    expect(doneRes.taskId).toBe("t1");

    const probRes = analyzeTeamMessageDeterministic({
      text: "Блокер: не получается позвонить клиенту, номер недоступен",
      openTasks,
    });
    expect(probRes.kind).toBe("problem");
    expect(probRes.taskId).toBe("t2");

    const moveRes = analyzeTeamMessageDeterministic({
      text: "Не успеваю с отчётом по рекламе, перенесу на завтра",
      openTasks,
    });
    expect(moveRes.kind).toBe("move_due");
    expect(moveRes.taskId).toBe("t1");

    const progRes = analyzeTeamMessageDeterministic({
      text: "Сегодня занимаюсь настройкой кампании",
      openTasks,
      isReplyToMorningPoll: true,
    });
    expect(progRes.kind).toBe("progress");

    const qRes = analyzeTeamMessageDeterministic({
      text: "Подскажите, нужно ли обновлять прайс?",
      openTasks,
    });
    expect(qRes.kind).toBe("question");
  });
});

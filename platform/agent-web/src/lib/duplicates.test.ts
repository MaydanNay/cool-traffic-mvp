import { describe, expect, it } from "vitest";
import { decodeCsv, findDuplicates, normalizePhone, readParties, type Party } from "@/lib/duplicates";

const party = (id: string, name: string, extra: Partial<Party> = {}): Party => ({ id, name, origin: "crm", ...extra });
const reasons = (list: Party[]) => findDuplicates(list).pairs.map((p) => p.reasons);

describe("дубли", () => {
  it("один телефон в разной записи", () => {
    expect(normalizePhone("8 (701) 123-45-67")).toBe("77011234567");
    expect(reasons([party("1", "Асель", { phone: "+7 701 123 45 67" }), party("2", "Асель К", { phone: "87011234567" })])).toEqual([["phone"]]);
  });

  it("разные БИН не предлагаются даже при одинаковом названии и телефоне", () => {
    const list = [
      party("1", "ТОО Алмаз Строй", { bin: "123456789012", phone: "77011234567" }),
      party("2", "ТОО Алмаз Строй", { bin: "999999999999", phone: "77011234567" }),
    ];
    expect(reasons(list)).toEqual([]);
  });

  it("одинаковый БИН и название без правовой формы", () => {
    expect(reasons([party("1", "ТОО «Алмаз Строй»", { bin: "123456789012" }), party("2", "Строй Алмаз, LLP", { bin: "123456789012" })])).toEqual([["bin", "name"]]);
  });

  it("опечатка в названии да, одно лишь имя нет", () => {
    expect(reasons([party("1", "Серикбаев Нурлан"), party("2", "Серикбаев Нурлн")])).toEqual([["name"]]);
    expect(reasons([party("1", "Айгерим"), party("2", "Айгерим")])).toEqual([]);
  });

  it("казахские и русские буквы в имени не мешают", () => {
    expect(reasons([party("1", "Серікбаев Нұрлан"), party("2", "Серикбаев Нурлан")])).toEqual([["name"]]);
  });

  it("читает выгрузку с точкой с запятой и windows-1251", () => {
    // «Наименование;БИН» и «ТОО А;123456789012» в windows-1251
    const bytes = new Uint8Array([0xcd, 0xe0, 0xe8, 0xec, 0xe5, 0xed, 0xee, 0xe2, 0xe0, 0xed, 0xe8, 0xe5, 0x3b, 0xc1, 0xc8, 0xcd, 0x0a,
      0x22, 0xd2, 0xce, 0xce, 0x20, 0xc0, 0x22, 0x3b, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x30, 0x31, 0x32]);
    const read = readParties(decodeCsv(bytes));
    expect(read.ok && read.parties).toEqual([{ id: "file:2", origin: "file", name: "ТОО А", bin: "123456789012", phone: null }]);
  });

  it("без столбца названия объясняет, что не так", () => {
    expect(readParties("a;b\n1;2").ok).toBe(false);
  });
});

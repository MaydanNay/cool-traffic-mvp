import { describe, expect, it } from "vitest";
import { parseLeadsFileText, parseManualLeadInput } from "./manual-leads";

describe("parseManualLeadInput", () => {
  it("requires name and a contact field", () => {
    expect(parseManualLeadInput({ name: "A" }).ok).toBe(false);
    const ok = parseManualLeadInput({ name: "A", phone: "+77001234567" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data.phone).toBe("+77001234567");
  });
});

describe("parseLeadsFileText", () => {
  it("parses csv with header", () => {
    const text = `name,phone,email,username
Айгуль,+77001234567,a@ex.com,aigul
Данияр,87007654321,,`;
    const { rows, errors } = parseLeadsFileText(text);
    expect(errors).toHaveLength(0);
    expect(rows).toHaveLength(2);
    expect(rows[0].username).toBe("aigul");
    expect(rows[1].phone).toBe("87007654321");
  });

  it("parses semicolon without header", () => {
    const { rows } = parseLeadsFileText("Мария;+77001112233");
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Мария");
  });
});

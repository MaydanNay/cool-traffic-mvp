import { writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { MAX_OCR_PAGES, ocrDocument, OcrUnavailable, type RunCommand } from "@/lib/ocr";

/** pdftoppm «создаёт» страницы, tesseract «читает» их. */
const fake = (pageCount: number): RunCommand =>
  vi.fn(async (command: string, args: string[]) => {
    if (command === "pdftoppm") {
      const prefix = args.at(-1)!;
      for (let i = 1; i <= pageCount; i += 1) await writeFile(`${prefix}-${String(i).padStart(2, "0")}.png`, "x");
      return "";
    }
    return `стр ${args[0]!.match(/-(\d+)\.png$/)?.[1] ?? "фото"}\n`;
  });

describe("ocrDocument", () => {
  it("читает фото одним вызовом", async () => {
    const exec = fake(0);
    expect(await ocrDocument(Buffer.from("x"), "image", exec)).toEqual({ text: "стр фото", truncated: false });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("склеивает страницы по порядку", async () => {
    expect(await ocrDocument(Buffer.from("x"), "pdf", fake(2))).toEqual({ text: "стр 01\n\nстр 02", truncated: false });
  });

  it("длинный документ обрезает и говорит об этом", async () => {
    const result = await ocrDocument(Buffer.from("x"), "pdf", fake(MAX_OCR_PAGES + 1));
    expect(result.truncated).toBe(true);
    expect(result.text.split("\n\n")).toHaveLength(MAX_OCR_PAGES);
  });

  it("сбой одного файла не останавливает очередь", async () => {
    const broken: RunCommand = async () => {
      throw new OcrUnavailable("tesseract");
    };
    await expect(ocrDocument(Buffer.from("x"), "image", broken)).rejects.toBeInstanceOf(OcrUnavailable);
    expect((await ocrDocument(Buffer.from("x"), "image", fake(0))).text).toBe("стр фото");
  });
});

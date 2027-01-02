/**
 * Распознавание сканов на своём сервере: Tesseract (русский, казахский, английский) и pdftoppm из poppler.
 * Программы ставятся в образ панели; файлы никуда не отправляются.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const MAX_OCR_PAGES = 20;
const PAGE_TIMEOUT_MS = 60_000;
const TOTAL_TIMEOUT_MS = 180_000;

export type RunCommand = (command: string, args: string[], timeoutMs: number) => Promise<string>;

export class OcrUnavailable extends Error {}

const run: RunCommand = (command, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      // один поток на страницу: сканы не должны занимать весь сервер
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: "1" } },
      (error, stdout) => {
        if (!error) return resolve(stdout);
        reject((error as NodeJS.ErrnoException).code === "ENOENT" ? new OcrUnavailable(command) : error);
      }
    );
  });

/** Распознаётся один файл за раз. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
}

export function ocrDocument(
  bytes: Buffer,
  kind: "pdf" | "image",
  exec: RunCommand = run
): Promise<{ text: string; truncated: boolean }> {
  return inTurn(async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ocr-"));
    const deadline = Date.now() + TOTAL_TIMEOUT_MS;
    const left = () => Math.max(1, Math.min(PAGE_TIMEOUT_MS, deadline - Date.now()));
    try {
      const source = path.join(dir, kind === "pdf" ? "source.pdf" : "source.img");
      await writeFile(source, bytes);
      let pages = [source];
      if (kind === "pdf") {
        // -scale-to ограничивает страницу в пикселях, какой бы огромной она ни была в файле
        await exec("pdftoppm", ["-png", "-gray", "-scale-to", "2500", "-f", "1", "-l", String(MAX_OCR_PAGES + 1), source, path.join(dir, "page")], left());
        pages = (await readdir(dir))
          .filter((name) => name.endsWith(".png"))
          .sort()
          .map((name) => path.join(dir, name));
      }
      const texts: string[] = [];
      let truncated = pages.length > MAX_OCR_PAGES;
      for (const page of pages.slice(0, MAX_OCR_PAGES)) {
        if (Date.now() >= deadline) {
          truncated = true;
          break;
        }
        texts.push((await exec("tesseract", [page, "stdout", "-l", "rus+kaz+eng"], left())).trim());
      }
      return { text: texts.filter(Boolean).join("\n\n"), truncated };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

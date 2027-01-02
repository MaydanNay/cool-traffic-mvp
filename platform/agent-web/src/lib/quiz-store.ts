/**
 * Серверное хранилище пользовательских квиз-воронок в таблице WorkspaceModule
 * (ключ `quiz_funnels`, JSON config) — без миграций общей базы данных.
 */

import { getClientBrand } from "@/lib/brand";
import {
  BUILT_IN_QUIZZES,
  QUIZ_SLUG_RE,
  type QuizDefinition,
  sanitizeQuizDefinition,
} from "@/lib/quiz-funnel";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
  normalizeWorkspaceId,
  setWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export const QUIZ_MODULE_KEY = "quiz_funnels";
const MAX_CUSTOM_QUIZZES = 30;

function extractStoredQuizzes(config: Record<string, unknown> | null): QuizDefinition[] {
  if (!config || !Array.isArray(config.quizzes)) return [];
  const result: QuizDefinition[] = [];
  const seen = new Set<string>();

  for (const raw of config.quizzes) {
    if (result.length >= MAX_CUSTOM_QUIZZES) break;
    const sanitized = sanitizeQuizDefinition(raw);
    if (!sanitized.ok) continue;
    if (seen.has(sanitized.quiz.slug)) continue;
    seen.add(sanitized.quiz.slug);
    const updatedAt =
      raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).updatedAt === "string"
        ? ((raw as Record<string, unknown>).updatedAt as string)
        : sanitized.quiz.updatedAt;
    result.push({ ...sanitized.quiz, isBuiltIn: false, updatedAt });
  }

  return result;
}

/** Встроенные шаблоны. Квиз с продажей услуг maydi на сервере клиента не показываем. */
const builtInQuizzes = () =>
  getClientBrand() ? BUILT_IN_QUIZZES.filter((quiz) => quiz.slug !== "maydi-sales-system") : BUILT_IN_QUIZZES;

/**
 * Возвращает список всех квизов workspace:
 * пользовательские версии (включая переопределения встроенных) + встроенные шаблоны.
 */
export async function listWorkspaceQuizzes(
  workspaceIdRaw?: string | null
): Promise<QuizDefinition[]> {
  let workspaceId = DEFAULT_WORKSPACE_ID;
  try {
    workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  } catch {
    workspaceId = DEFAULT_WORKSPACE_ID;
  }

  const config = await getWorkspaceModuleConfig(workspaceId, QUIZ_MODULE_KEY);
  const custom = extractStoredQuizzes(config);
  const customBySlug = new Map(custom.map((q) => [q.slug, q]));

  const builtInSlugs = new Set(builtInQuizzes().map((q) => q.slug));
  const merged: QuizDefinition[] = [];

  // Сначала пользовательские уникальные квизы.
  for (const q of custom) {
    if (!builtInSlugs.has(q.slug)) {
      merged.push(q);
    }
  }
  // Затем встроенные шаблоны (или их сохранённые переопределения).
  for (const tpl of builtInQuizzes()) {
    merged.push(customBySlug.get(tpl.slug) ?? { ...tpl, isBuiltIn: true });
  }

  return merged;
}

/** Возвращает квиз по slug для указанного workspace (или встроенный шаблон). */
export async function getQuizBySlug(
  slugRaw: string,
  workspaceIdRaw?: string | null
): Promise<QuizDefinition | null> {
  const slug = slugRaw.trim().toLowerCase();
  if (!QUIZ_SLUG_RE.test(slug)) return null;

  const list = await listWorkspaceQuizzes(workspaceIdRaw);
  return list.find((q) => q.slug === slug) ?? null;
}

/** Сохраняет новый или обновлённый квиз в WorkspaceModule.config. */
export async function saveWorkspaceQuiz(
  workspaceIdRaw: string,
  rawQuiz: unknown,
  actor?: string,
  /** Адрес до правки (null у нового квиза): не даёт молча заменить чужой квиз */
  previousSlug?: string | null
): Promise<{ ok: true; quiz: QuizDefinition } | { ok: false; error: string; status: number }> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const validated = sanitizeQuizDefinition(rawQuiz);
  if (!validated.ok) {
    return { ok: false, error: validated.error, status: 400 };
  }

  const existingConfig = await getWorkspaceModuleConfig(workspaceId, QUIZ_MODULE_KEY);
  const current = extractStoredQuizzes(existingConfig);
  const idx = current.findIndex((q) => q.slug === validated.quiz.slug);

  if (previousSlug !== undefined && validated.quiz.slug !== previousSlug) {
    if (idx !== -1 || builtInQuizzes().some((q) => q.slug === validated.quiz.slug)) {
      return { ok: false, error: "Квиз с таким адресом уже есть. Укажите другой адрес.", status: 409 };
    }
  }

  if (idx === -1 && current.length >= MAX_CUSTOM_QUIZZES) {
    return {
      ok: false,
      error: `Можно хранить не больше ${MAX_CUSTOM_QUIZZES} квизов. Удалите ненужный.`,
      status: 400,
    };
  }

  const updatedList = [...current];
  if (idx === -1) {
    updatedList.unshift(validated.quiz);
  } else {
    updatedList[idx] = validated.quiz;
  }

  await setWorkspaceModuleEnabled({
    workspaceId,
    moduleKey: QUIZ_MODULE_KEY,
    enabled: true,
    config: { quizzes: updatedList },
    actor,
  });

  return { ok: true, quiz: validated.quiz };
}

/** Удаляет пользовательский квиз (или сбрасывает переопределение встроенного шаблона). */
export async function deleteWorkspaceQuiz(
  workspaceIdRaw: string,
  slugRaw: string,
  actor?: string
): Promise<{ ok: true; deleted: boolean; resetToBuiltIn: boolean }> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const slug = slugRaw.trim().toLowerCase();
  const isBuiltIn = builtInQuizzes().some((q) => q.slug === slug);

  const existingConfig = await getWorkspaceModuleConfig(workspaceId, QUIZ_MODULE_KEY);
  const current = extractStoredQuizzes(existingConfig);
  const filtered = current.filter((q) => q.slug !== slug);

  if (filtered.length === current.length) {
    return { ok: true, deleted: false, resetToBuiltIn: isBuiltIn };
  }

  await setWorkspaceModuleEnabled({
    workspaceId,
    moduleKey: QUIZ_MODULE_KEY,
    enabled: true,
    config: { quizzes: filtered },
    actor,
  });

  return { ok: true, deleted: true, resetToBuiltIn: isBuiltIn };
}

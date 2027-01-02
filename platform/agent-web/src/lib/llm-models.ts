export const DEFAULT_LLM_MODEL = "gpt-6-luna";

export type LlmModelId =
  | "gpt-6-luna"
  | "gpt-6-sol"
  | "claude-sonnet-5-5"
  | "claude-haiku-5-5";

export type LlmModelOption = {
  id: LlmModelId;
  label: string;
  provider: "OpenAI" | "Anthropic";
  hint: string;
};

export const LLM_MODEL_OPTIONS: LlmModelOption[] = [
  {
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    provider: "OpenAI",
    hint: "быстрая и дешёвая, для объёма",
  },
  {
    id: "gpt-6-sol",
    label: "GPT-6 Sol",
    provider: "OpenAI",
    hint: "сложнее задачи и агентные сценарии",
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    provider: "Anthropic",
    hint: "баланс скорости и качества",
  },
  {
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    provider: "Anthropic",
    hint: "самая быстрая и дешёвая Claude",
  },
];

const ALLOWED = new Set<string>(LLM_MODEL_OPTIONS.map((o) => o.id));

export function normalizeLlmModel(value: unknown): LlmModelId {
  if (typeof value === "string" && ALLOWED.has(value)) {
    return value as LlmModelId;
  }
  return DEFAULT_LLM_MODEL;
}

export function getLlmModelLabel(id: string): string {
  return LLM_MODEL_OPTIONS.find((o) => o.id === id)?.label || id;
}

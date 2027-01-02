import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Обратная совместимость старых ссылок: кабинет «AI-репутация» вынесен на /reputation. */
export default function LegacyCrmReputationPage() {
  redirect("/reputation");
}

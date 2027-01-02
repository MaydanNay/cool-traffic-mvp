import type { ReactNode } from "react";
import { Check, TriangleAlert } from "lucide-react";

export default function AdsNote({ tone, children }: { tone: "ok" | "error"; children: ReactNode }) {
  const Icon = tone === "ok" ? Check : TriangleAlert;
  return (
    <div className={`mads-note mads-note--${tone}`} role={tone === "ok" ? "status" : "alert"}>
      <Icon size={17} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

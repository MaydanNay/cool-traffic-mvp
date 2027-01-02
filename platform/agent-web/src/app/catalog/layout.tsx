import type { ReactNode } from "react";
import { medeo } from "./font";
import "./catalog.css";

export default function CatalogLayout({ children }: { children: ReactNode }) {
  return <div className={`mcat ${medeo.variable}`}>{children}</div>;
}

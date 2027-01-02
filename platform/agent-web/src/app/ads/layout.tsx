import type { ReactNode } from "react";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "./ads.css";

/** Раздел рекламы: основа оформления (цвета, кнопки, поля) общая с каталогом и единой темой День/Ночь. */
export default function AdsLayout({ children }: { children: ReactNode }) {
  return <div className={`mcat mads ${medeo.variable}`}>{children}</div>;
}

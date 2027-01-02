"use client";

import { createContext, useContext, type ReactNode } from "react";
import { MAYDI_BRAND, type BrandConfig } from "@/lib/brand";

const BrandContext = createContext<BrandConfig>(MAYDI_BRAND);

export default function BrandProvider({ brand, children }: { brand: BrandConfig; children: ReactNode }) {
  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}

/** Бренд для клиентских компонентов: клиент из CLIENT_BRAND_NAME, иначе maydi. */
export const useBrand = () => useContext(BrandContext);

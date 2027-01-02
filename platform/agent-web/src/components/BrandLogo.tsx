import type { BrandConfig } from "@/lib/brand";

/** Логотип бренда для шапки: картинка, у maydi название с точкой, у остальных как есть. */
export default function BrandLogo({ brand, dot = "before" }: { brand: BrandConfig; dot?: "before" | "after" }) {
  if (brand.logo) {
    // Логотип клиента приходит из настроек сервера, оптимизация next/image для него не настроена
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={brand.logo} alt={brand.name} className="mcat-logo__img" />;
  }
  const mark = brand.key === "maydi" ? <span>.</span> : null;
  return (
    <>
      {dot === "before" && mark}
      {brand.name}
      {dot === "after" && mark}
    </>
  );
}

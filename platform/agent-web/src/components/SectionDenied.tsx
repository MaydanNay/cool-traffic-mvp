import AdsDenied from "@/components/ads/AdsDenied";
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";

/** Экран вместо раздела: нет доступа, не подключён, не настроен. */
export default function SectionDenied(props: { text: string; href?: string; link?: string }) {
  return (
    <div className={`mcat mads ${medeo.variable}`}>
      <AdsDenied {...props} />
    </div>
  );
}

export const LOGIN_NOT_CONFIGURED = "Вход не настроен: на сервере не заданы данные администратора.";

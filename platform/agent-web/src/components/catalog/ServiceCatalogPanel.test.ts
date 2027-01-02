import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ServiceCatalogPanel from "@/components/ServiceCatalogPanel";
import {
  CATALOG_BUNDLES,
  formatServicesCountRu,
  getBundleIntegrations,
  getBundleServices,
} from "@/lib/catalog-bundles";
import { catalogCopy } from "@/lib/catalog-copy";
import { SERVICE_CATALOG } from "@/lib/service-catalog";

const connected = (authenticated: boolean, enabledModules: string[]) =>
  renderToStaticMarkup(createElement(ServiceCatalogPanel, { authenticated, enabledModules }))
    .split("Подключено").length - 1;

describe("Статус «Подключено» в каталоге", () => {
  it("виден только у включённых модулей вошедшего пользователя", () => {
    expect(connected(true, ["crm_core"])).toBeGreaterThan(0);
    // Решения без модуля раньше ошибочно показывались подключёнными.
    expect(connected(true, [])).toBe(0);
    expect(connected(false, ["crm_core"])).toBe(0);
  });

  it("показывает блок «С чем внедряем любое решение» и ключевые интеграции", () => {
    const html = renderToStaticMarkup(
      createElement(ServiceCatalogPanel, { authenticated: false, enabledModules: [] })
    );
    expect(html).toContain("С чем внедряем любое решение");
    expect(html).toContain("amoCRM");
    expect(html).toContain("Битрикс24");
    expect(html).toContain("WhatsApp");
    expect(html).toContain("Instagram");
    expect(html).toContain("Marquiz");
    expect(html).toContain("Google Таблицы");
    expect(html).toContain("Нет вашего сервиса в списке?");
  });

  it("у каждого решения в каталоге заполнен блок «Почему это нужно бизнесу»", () => {
    for (const item of SERVICE_CATALOG) {
      const copy = catalogCopy(item);
      expect(copy.why.length, `нет why для ${item.id}`).toBeGreaterThanOrEqual(3);
      for (const point of copy.why) {
        expect(point.title.trim().length, `пустой title в ${item.id}`).toBeGreaterThan(0);
        expect(point.text.trim().length, `пустой text в ${item.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("полные решения ссылаются на реальные уникальные сервисы и непустые интеграции", () => {
    const validIds = new Set(SERVICE_CATALOG.map((item) => item.id));
    expect(CATALOG_BUNDLES.length).toBe(4);
    for (const bundle of CATALOG_BUNDLES) {
      expect(bundle.serviceIds.length, `пустой состав ${bundle.id}`).toBeGreaterThan(0);
      expect(new Set(bundle.serviceIds).size, `дубли в ${bundle.id}`).toBe(
        bundle.serviceIds.length
      );
      for (const id of bundle.serviceIds) {
        expect(validIds.has(id), `несуществующий serviceId ${id} в ${bundle.id}`).toBe(true);
      }
      expect(getBundleServices(bundle).length).toBe(bundle.serviceIds.length);
      expect(getBundleIntegrations(bundle).length).toBeGreaterThan(0);
    }
    expect(formatServicesCountRu(1)).toBe("1 сервис");
    expect(formatServicesCountRu(3)).toBe("3 сервиса");
    expect(formatServicesCountRu(6)).toBe("6 сервисов");
    expect(formatServicesCountRu(13)).toBe("13 сервисов");
  });

  it("витрина рендерит «Полные решения», «Соберите своё решение», переключатель темы и без блока «Форматы»", () => {
    const html = renderToStaticMarkup(
      createElement(ServiceCatalogPanel, { authenticated: false, enabledModules: [] })
    );
    expect(html).toContain("Полные решения");
    expect(html).toContain("Соберите своё решение");
    expect(html).toContain('aria-label="Сменить тему: день или ночь"');
    expect(html).not.toContain('id="packages"');
    for (const bundle of CATALOG_BUNDLES) {
      expect(html).toContain(bundle.title);
      expect(html).toContain(`/catalog/solutions/${bundle.id}`);
    }
  });
});

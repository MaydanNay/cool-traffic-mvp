import SalesScriptsPanel from "@/components/SalesScriptsPanel";
import SalesToolPage from "@/components/sales/SalesToolPage";

export const dynamic = "force-dynamic";

export default function SalesScriptsPage() {
  return (
    <SalesToolPage
      href="/sales/scripts"
      title="Скрипты продаж"
      sub="Готовые сообщения для клиента и расчёт потерянных заявок"
    >
      <SalesScriptsPanel />
    </SalesToolPage>
  );
}

import KpBuilderPanel from "@/components/KpBuilderPanel";
import SalesToolPage from "@/components/sales/SalesToolPage";

export const dynamic = "force-dynamic";

export default function KpBuilderPage() {
  return (
    <SalesToolPage
      href="/sales/kp"
      title="Конструктор КП"
      sub="Соберите предложение из модулей и отправьте клиенту"
    >
      <KpBuilderPanel />
    </SalesToolPage>
  );
}

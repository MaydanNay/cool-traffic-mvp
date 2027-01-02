import WhatsAppSandboxPanel from "@/components/WhatsAppSandboxPanel";
import SalesToolPage from "@/components/sales/SalesToolPage";

export const dynamic = "force-dynamic";

export default function WhatsAppSandboxPage() {
  return (
    <SalesToolPage
      href="/sales/sandbox"
      title="Песочница WhatsApp"
      sub="Путь заявки с рекламы до Meta. В CRM и Meta ничего не отправляется"
    >
      <WhatsAppSandboxPanel />
    </SalesToolPage>
  );
}

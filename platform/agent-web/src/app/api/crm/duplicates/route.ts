import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { decodeCsv, findDuplicates, readParties, type Party } from "@/lib/duplicates";
import { prisma } from "@/lib/prisma";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_FILE_BYTES = 3 * 1024 * 1024;
const MAX_LEADS = 5000;

/** Только для администратора: в подсказках видны заявки всех менеджеров. */
async function guard(request: Request) {
  const auth = await authorizeCrmFromRequest(request, new URL(request.url).searchParams.get("workspaceId"));
  if (!auth.ok) return { error: NextResponse.json({ error: auth.error }, { status: auth.status }) };
  if (auth.actor.role !== "admin") {
    return { error: NextResponse.json({ error: "Дубли видит только администратор" }, { status: 403 }) };
  }
  if (!(await isWorkspaceModuleEnabled(auth.actor.workspaceId, "crm_core", { fallback: true }))) {
    return { error: NextResponse.json({ error: "Модуль CRM отключён" }, { status: 403 }) };
  }
  return { actor: auth.actor };
}

async function crmParties(workspaceId: string): Promise<Party[]> {
  const leads = await prisma.lead.findMany({
    where: { workspaceId },
    select: { id: true, name: true, phone: true },
    orderBy: { createdAt: "desc" },
    take: MAX_LEADS,
  });
  return leads.map((l) => ({ id: l.id, origin: "crm", name: l.name, phone: l.phone }));
}

/** Возможные дубли среди заявок CRM. */
export async function GET(request: Request) {
  const access = await guard(request);
  if ("error" in access) return access.error;
  try {
    const parties = await crmParties(access.actor.workspaceId);
    return NextResponse.json({ checked: parties.length, ...findDuplicates(parties) });
  } catch (error) {
    console.error("[agent-web/api/crm/duplicates GET]", error);
    return NextResponse.json({ error: "Не удалось проверить дубли" }, { status: 500 });
  }
}

/** Сравнить файл из 1С: внутри себя и с заявками CRM. Файл не сохраняется. */
export async function POST(request: Request) {
  const access = await guard(request);
  if ("error" in access) return access.error;
  try {
    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Нужен файл CSV" }, { status: 400 });
    if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: "Файл CSV до 3 МБ" }, { status: 400 });
    }
    const read = readParties(decodeCsv(new Uint8Array(await file.arrayBuffer())));
    if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });

    const crm = await crmParties(access.actor.workspaceId);
    const found = findDuplicates([...read.parties, ...crm]);
    // пары внутри самой CRM здесь не нужны: они на первой вкладке
    const pairs = found.pairs.filter((p) => p.a.origin === "file" || p.b.origin === "file");
    return NextResponse.json({ checked: read.parties.length, pairs, truncated: found.truncated });
  } catch (error) {
    console.error("[agent-web/api/crm/duplicates POST]", error);
    return NextResponse.json({ error: "Не удалось разобрать файл" }, { status: 500 });
  }
}

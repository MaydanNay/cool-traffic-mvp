import { prisma } from "@/lib/prisma";
import {
  IMPORT_LEAD_SOURCE,
  MANUAL_LEAD_SOURCE,
  type ManualLeadInput,
} from "@/lib/manual-leads";

const OPEN = ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED"] as const;

export type ManualUpsertResult =
  | { ok: true; id: string; updated: boolean }
  | { ok: false; error: string };

/**
 * Create or enrich an open lead by phone / email / username match.
 * Manual entries never invent channel identities.
 */
export async function upsertManualLead(
  input: ManualLeadInput,
  source: typeof MANUAL_LEAD_SOURCE | typeof IMPORT_LEAD_SOURCE,
  workspaceId: string
): Promise<ManualUpsertResult> {
  try {
    const or: Array<Record<string, string>> = [];
    if (input.phone) or.push({ phone: input.phone });
    if (input.email) or.push({ email: input.email });
    if (input.username) or.push({ username: input.username });

    const existing =
      or.length > 0
        ? await prisma.lead.findFirst({
            where: {
              workspaceId,
              status: { in: [...OPEN] },
              OR: or,
            },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              name: true,
              phone: true,
              email: true,
              username: true,
              source: true,
            },
          })
        : null;

    if (existing) {
      const lead = await prisma.lead.update({
        where: { id: existing.id },
        data: {
          name: input.name || existing.name,
          phone: existing.phone || input.phone,
          email: existing.email || input.email,
          username: existing.username || input.username,
          source: existing.source || source,
        },
        select: { id: true },
      });
      return { ok: true, id: lead.id, updated: true };
    }

    const lead = await prisma.lead.create({
      data: {
        workspaceId,
        name: input.name,
        phone: input.phone,
        email: input.email,
        username: input.username,
        source,
        status: "NEW",
      },
      select: { id: true },
    });
    return { ok: true, id: lead.id, updated: false };
  } catch (error) {
    console.error("[manual-lead-upsert]", error);
    return { ok: false, error: "Не удалось сохранить контакт" };
  }
}

export async function upsertManualLeadsBatch(
  rows: ManualLeadInput[],
  source: typeof MANUAL_LEAD_SOURCE | typeof IMPORT_LEAD_SOURCE,
  workspaceId: string
): Promise<{ created: number; updated: number; failed: number }> {
  let created = 0;
  let updated = 0;
  let failed = 0;
  for (const row of rows) {
    const result = await upsertManualLead(row, source, workspaceId);
    if (!result.ok) {
      failed += 1;
      continue;
    }
    if (result.updated) updated += 1;
    else created += 1;
  }
  return { created, updated, failed };
}

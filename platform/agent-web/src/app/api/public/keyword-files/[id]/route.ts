import { NextResponse } from "next/server";
import { keywordFileResponseHeaders } from "@/lib/keyword-file-safety";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Public file bytes for Meta (Instagram/WhatsApp) to fetch when sending keyword attachments.
 * IDs are UUIDs; only enabled keywords with a file are served.
 */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const row = await prisma.agentKeyword.findFirst({
      where: { id: id.trim(), enabled: true },
      select: {
        fileName: true,
        fileMimeType: true,
        fileData: true,
        fileSize: true,
      },
    });

    if (!row?.fileData?.length || !row.fileName) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const bytes = Buffer.from(row.fileData);

    return new NextResponse(bytes, {
      status: 200,
      // HTTP header values must be ByteString (Latin-1). Cyrillic filenames
      // crash NextResponse — use ASCII fallback + RFC 5987 filename*.
      headers: keywordFileResponseHeaders({
        fileName: row.fileName,
        storedMime: row.fileMimeType,
        byteLength: bytes.length,
        cacheControl: "public, max-age=300",
      }),
    });
  } catch (error) {
    console.error("[public/keyword-files]", error);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}

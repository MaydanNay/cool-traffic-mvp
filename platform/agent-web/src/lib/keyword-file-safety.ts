const ALLOWED_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "bmp",
  "heic",
  "heif",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "zip",
  "rar",
]);

const BLOCKED_MIME = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/javascript",
  "text/javascript",
  "application/xml",
  "text/xml",
]);

const INLINE_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/heic",
  "image/heif",
  "application/pdf",
  "text/plain",
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  zip: "application/zip",
  rar: "application/vnd.rar",
};

export function keywordFileExtension(fileName: string): string {
  const name = fileName.trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1);
}

export function isAllowedKeywordFile(fileName: string, mimeType: string): boolean {
  const ext = keywordFileExtension(fileName);
  if (!ALLOWED_EXTENSIONS.has(ext)) return false;
  const mime = mimeType.split(";")[0].trim().toLowerCase();
  if (BLOCKED_MIME.has(mime)) return false;
  return true;
}

function startsWith(bytes: Buffer, signature: number[] | string): boolean {
  const expected = typeof signature === "string" ? Buffer.from(signature, "ascii") : Buffer.from(signature);
  return bytes.length >= expected.length && bytes.subarray(0, expected.length).equals(expected);
}

/** Reject content that looks like markup even when the extension says otherwise. */
export function keywordFileContentLooksActive(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<svg") ||
    head.startsWith("<script") ||
    (head.startsWith("<?xml") && head.includes("<svg"))
  );
}

export function keywordFileMatchesExtension(fileName: string, bytes: Buffer): boolean {
  const ext = keywordFileExtension(fileName);
  switch (ext) {
    case "jpg":
    case "jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]);
    case "gif":
      return startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a");
    case "webp":
      return startsWith(bytes, "RIFF") && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    case "bmp":
      return startsWith(bytes, "BM");
    case "pdf":
      return startsWith(bytes, "%PDF");
    case "zip":
    case "docx":
    case "xlsx":
    case "pptx":
      return startsWith(bytes, [0x50, 0x4b]);
    case "rar":
      return startsWith(bytes, "Rar!");
    case "doc":
    case "xls":
    case "ppt":
      return startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0]);
    default:
      return true;
  }
}

export function keywordFileResponseHeaders(params: {
  fileName: string;
  storedMime: string | null;
  byteLength: number;
  cacheControl: string;
}): Record<string, string> {
  const ext = keywordFileExtension(params.fileName);
  const expected = MIME_BY_EXTENSION[ext];
  const allowed = ALLOWED_EXTENSIONS.has(ext) && Boolean(expected);
  const mime = allowed ? expected || "application/octet-stream" : "application/octet-stream";
  const inline = allowed && INLINE_MIME.has(mime);

  const extPart = ext && /^[a-z0-9]+$/.test(ext) ? `.${ext}` : ".bin";
  const asciiName = `file${extPart}`.slice(0, 120);
  const utf8Name = encodeURIComponent(params.fileName).slice(0, 400);

  return {
    "Content-Type": mime,
    "Content-Length": String(params.byteLength),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": params.cacheControl,
  };
}

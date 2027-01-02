import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.join(appRoot, "../.env") });

const nextConfig: NextConfig = {
  turbopack: {
    root: appRoot,
  },
  serverExternalPackages: ["pdf-parse"],
  // Allow base64 photo/file payloads in consultant-chat (up to ~3×3.5MB).
  experimental: {
    proxyClientMaxBodySize: "12mb",
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
  async redirects() {
    return [
      // Meta sometimes prefers underscore / static HTML for data deletion URLs.
      {
        source: "/data-deletion.html",
        destination: "/data_deletion.html",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

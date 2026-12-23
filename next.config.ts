import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // The microphone is allowed for this site's own pages only, for dictation; the browser still asks the person each time it is first used.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self), payment=()" },
  // Patient data must never be stored by shared proxies or the back/forward cache.
  { key: "Cache-Control", value: "no-store" },
];

const config: NextConfig = {
  output: "standalone", // small Docker image
  poweredByHeader: false,
  images: { unoptimized: true }, // no remote images, and no image-optimizer attack surface
  // Imaging uploads: up to 3 pictures of 5 MB each. Everything else stays far below this.
  experimental: { serverActions: { bodySizeLimit: "16mb" }, proxyClientMaxBodySize: "16mb" },
  async headers() {
    return [{ source: "/((?!_next/static).*)", headers: securityHeaders }];
  },
};

export default config;

import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(), payment=()" },
  // Patient data must never be stored by shared proxies or the back/forward cache.
  { key: "Cache-Control", value: "no-store" },
];

const config: NextConfig = {
  output: "standalone", // small Docker image
  poweredByHeader: false,
  images: { unoptimized: true }, // no remote images, and no image-optimizer attack surface
  async headers() {
    return [{ source: "/((?!_next/static).*)", headers: securityHeaders }];
  },
};

export default config;

import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: { default: BRAND.product, template: `%s · ${BRAND.short}` }, description: BRAND.tagline, robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

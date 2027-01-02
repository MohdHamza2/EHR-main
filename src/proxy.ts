import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

const PUBLIC = [/^\/login$/, /^\/api\/auth\//, /^\/api\/health$/, /^\/api\/fhir\/metadata$/, /^\/api\/hl7$/, /^\/api\/dicomweb\/studies$/]; // the two machine interfaces (laboratory, imaging) check their own keys

// shortcut: per-process memory, so the limit is per server instance. Move to Redis when running more than one.
const attempts = new Map<string, number[]>();
const WINDOW_MS = 15 * 60_000;
const MAX_LOGIN_POSTS = 20;

function loginRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  attempts.set(ip, recent);
  if (attempts.size > 10_000) attempts.clear();
  return recent.length > MAX_LOGIN_POSTS;
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (req.method === "POST" && pathname === "/api/auth/callback/credentials") {
    // The last entry is the one our own reverse proxy appended; earlier ones are whatever the client sent.
    const ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "local";
    if (loginRateLimited(ip)) return NextResponse.json({ error: "Too many sign-in attempts. Try again in 15 minutes." }, { status: 429 });
  }

  if (pathname === "/login" && req.method !== "GET" && req.method !== "HEAD") return new NextResponse(null, { status: 405 }); // the form posts to /api/auth; nothing unauthenticated needs to send a body here
  const isPublic = PUBLIC.some((p) => p.test(pathname));
  const token = isPublic ? null : await getToken({ req });
  if (!isPublic && !token?.id) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const login = new URL("/login", req.url);
    if (pathname !== "/") login.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(login);
  }
  // Patients live in the portal; staff never see it. Authorization itself is re-checked in every service call.
  if (token?.id) {
    const inPortal = pathname.startsWith("/portal");
    const isPage = !pathname.startsWith("/api/") && pathname !== "/account"; // the password page is shared
    if (isPage && token.role === "PATIENT" && !inPortal) return NextResponse.redirect(new URL("/portal", req.url));
    if (isPage && token.role !== "PATIENT" && inPortal) return NextResponse.redirect(new URL("/", req.url));
  }

  // Per-request nonce: only scripts Next.js emits for this response may run.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV !== "production";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'", // inline style attributes from charts and animations
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "media-src 'self' blob:",
    `connect-src 'self'${dev ? " ws:" : ""}`, // the browser never talks to an AI provider directly
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  matcher: [
    { source: "/((?!_next/static|_next/image|favicon.ico|api/dicomweb/studies$|api/imaging/upload$).*)", missing: [{ type: "header", key: "next-router-prefetch" }] },
    { source: "/login" }, // so a request body can never reach the sign-in page by adding a prefetch header
    // API and sign-in requests are always checked, whatever headers the caller adds. The two exceptions take DICOM files, and running the
    // proxy would buffer and cut them at proxyClientMaxBodySize (16 MB): the imaging interface checks its own key, and the upload from
    // the browser checks the session, the origin and the size itself.
    // Each is left out by its whole path ($): a path that only begins the same way is still checked here.
    { source: "/api/((?!dicomweb/studies$|imaging/upload$).*)" },
  ],
};

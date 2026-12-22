"use client";

// Replaces the root layout when it fails, so it carries its own <html> and uses no shared styles.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", padding: "3rem", textAlign: "center" }}>
        <h1>Something went wrong</h1>
        <p>Please try again. If it keeps happening, tell your clinic administrator.</p>
        <button onClick={reset} style={{ padding: "0.5rem 1rem" }}>Try again</button>
      </body>
    </html>
  );
}

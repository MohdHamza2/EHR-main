"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";

// Server error details never reach the browser in production, so this page says only what is safe to say.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-md space-y-4 p-8 text-center">
      <h1>This page could not be shown</h1>
      <p className="hint">You may not have access to it, or something went wrong on our side. Nothing you entered on other pages has been lost.</p>
      {error.digest && <p className="hint text-xs">Reference for your administrator: {error.digest}</p>}
      <div className="flex justify-center gap-3">
        <Button onClick={reset}>Try again</Button>
        <Button asChild variant="outline"><Link href="/">Go to the home page</Link></Button>
      </div>
    </main>
  );
}

import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md space-y-4 p-8 text-center">
      <h1>Page not found</h1>
      <p className="hint">The page or record does not exist, or you do not have access to it.</p>
      <Link href="/" className="font-medium text-primary hover:underline">Go to the home page</Link>
    </main>
  );
}

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "next-env.d.ts", "node_modules/**", "test-results/**"]) /* test-results: the browser test report bundles its own viewer */,
  // The rule-based diagnosis aid predates the rewrite and is loosely typed; it is covered by tests.
  { files: ["src/lib/clinicalEngine.ts", "src/components/clinical/**", "prisma/data.ts", "src/app/(app)/diagnosis/**"], rules: { "@typescript-eslint/no-explicit-any": "off", "react-hooks/set-state-in-effect": "off" } },
]);

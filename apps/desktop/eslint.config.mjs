import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Regla más estricta desde eslint-config-next 16.5: señala código anterior que
  // funciona. Queda como aviso hasta revisarlo caso por caso.
  { rules: { "react-hooks/set-state-in-effect": "warn" } },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // describe/it/expect/vi without imports; tsconfig adds "vitest/globals" for their types.
    globals: true,
    include: ["**/src/tests/**/*.test.ts"],
    // agent worktrees live under .claude/worktrees; don't run their copies of the tests.
    // Relative to the root, since a worktree's own path contains /.claude/.
    // The integration suites use the real MySQL (DB_* in .env) and Schwab or Massive market data,
    // so they run only when asked: `npm run test:integration` (INTEGRATION=1).
    exclude: [...configDefaults.exclude, ".claude/**", ...(process.env.INTEGRATION === "1" ? [] : ["src/tests/integration/**"])],
    // Jest's defaults, which the suites were written against (Vitest's hook default is 10 s).
    testTimeout: 5000,
    hookTimeout: 5000,
  },
});

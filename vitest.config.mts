import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // describe/it/expect/vi without imports; tsconfig adds "vitest/globals" for their types.
    globals: true,
    include: ["**/src/tests/**/*.test.ts"],
    // agent worktrees live under .claude/worktrees; don't run their copies of the tests.
    // Relative to the root, since a worktree's own path contains /.claude/.
    exclude: [...configDefaults.exclude, ".claude/**"],
    // Jest's defaults, which the suites were written against (Vitest's hook default is 10 s).
    testTimeout: 5000,
    hookTimeout: 5000,
  },
});

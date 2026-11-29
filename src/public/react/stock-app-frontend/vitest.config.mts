import { defineConfig } from "vitest/config";

// Tests only. Webpack (webpack.config.js) still builds the app.
export default defineConfig({
  test: {
    environment: "jsdom",
    // Jest-style globals (describe, it, expect, vi). Testing Library's
    // automatic cleanup after each test also needs a global afterEach.
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // CSS and SCSS imports load as empty modules (Vitest's default, stated
    // here). Jest mapped them to identity-obj-proxy for the same reason.
    css: false,
  },
});

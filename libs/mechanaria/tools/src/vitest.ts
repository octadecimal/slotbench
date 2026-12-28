import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "make-game/**/*.test.ts"],
    // A new library has no test yet.
    passWithNoTests: true,
  },
});

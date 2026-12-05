import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/.context/**", "examples/**"],
    // Every transport test talks to a real in-process HTTP(S) server over
    // loopback; nothing waits on a sleep, so this only bounds how long a
    // broken test takes to fail on a loaded machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

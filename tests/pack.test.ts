// What an adopter's sessions receive is what npm would publish: the built
// entry and its docs, nothing from src, tests, examples or scripts.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

describe("npm pack", () => {
  it("ships only dist, README, CHANGELOG, LICENSE and package.json", () => {
    // --ignore-scripts: `pnpm test` builds first (pretest); prepack would build again.
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
    });
    const [report] = JSON.parse(out) as [{ files: { path: string }[] }];
    const paths = report.files.map((file) => file.path);
    const allowed = new Set(["README.md", "CHANGELOG.md", "LICENSE", "package.json"]);
    expect(paths.filter((path) => !path.startsWith("dist/") && !allowed.has(path))).toEqual([]);
    for (const required of [...allowed, "dist/index.js", "dist/index.d.ts", "dist/executor.js"])
      expect(paths).toContain(required);
  });
});

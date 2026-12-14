import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// This package turns public notes into pages. It reaches the vault only
// through the PublicVault it is handed, so it must not import the vault
// client or anything else that could read a private note (ADR 0008).
describe("package boundary", () => {
  it("imports only its own files and its declared dependencies", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const allowed = new Set(Object.keys(manifest.dependencies));
    expect([...allowed].sort()).toEqual(["obsidian-markdown", "publish-rules"]);
    const dir = new URL("../src/", import.meta.url);
    const foreign: string[] = [];
    for (const file of readdirSync(dir)) {
      const source = readFileSync(new URL(file, dir), "utf8");
      for (const match of source.matchAll(/from\s+"([^"]+)"/g)) {
        const specifier = match[1]!;
        if (!specifier.startsWith("./") && !allowed.has(specifier)) foreign.push(`${file}: ${specifier}`);
      }
    }
    expect(foreign).toEqual([]);
  });
});

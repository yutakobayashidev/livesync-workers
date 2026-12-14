import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// This package parses notes; deciding what is public is publish-rules' job and
// reading the vault is the Worker's. It may import only the parser libraries
// it declares, so neither concern can leak in.
describe("package boundary", () => {
  it("imports only its own files and its declared dependencies", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const allowed = new Set([...Object.keys(manifest.dependencies), "mdast", "hast"]);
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

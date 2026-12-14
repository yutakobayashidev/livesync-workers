import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The rules are used inside the Durable Object as well as by the public site,
// so they must stay free of dependencies: only relative imports are allowed.
describe("package boundary", () => {
  it("imports nothing but its own files", () => {
    const dir = new URL("../src/", import.meta.url);
    const foreign: string[] = [];
    for (const file of readdirSync(dir)) {
      const source = readFileSync(new URL(file, dir), "utf8");
      for (const match of source.matchAll(/from\s+"([^"]+)"/g)) {
        if (!match[1]!.startsWith("./")) foreign.push(`${file}: ${match[1]}`);
      }
    }
    expect(foreign).toEqual([]);
  });
});

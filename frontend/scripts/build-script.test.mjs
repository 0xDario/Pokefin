// The build script of package.json, without a build: a stand-in for `next`
// reports what the real one would have found.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Next keeps the results of unstable_cache in .next/cache/fetch-cache, and Vercel
// brings .next/cache back for the next build. Figures from there would count as
// fresh for a day, so a release would show the prices of an earlier one.
test("a build starts without the figures of an earlier build, and keeps the rest of the cache", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "pokefin-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "bin"));
  const next = path.join(dir, "bin", "next");
  writeFileSync(next, '#!/bin/sh\necho "next $*"\nls .next/cache 2>/dev/null || true\n');
  chmodSync(next, 0o755);
  const build = () =>
    execFileSync("sh", ["-c", scripts.build], {
      cwd: dir,
      env: { ...process.env, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH}` },
      encoding: "utf8",
    }).trim().split("\n");

  // The very first build has no cache at all.
  assert.deepEqual(build(), ["next build"]);
  for (const kept of ["fetch-cache", "turbopack"]) {
    mkdirSync(path.join(dir, ".next", "cache", kept), { recursive: true });
    writeFileSync(path.join(dir, ".next", "cache", kept, "entry"), "118.64");
  }
  assert.deepEqual(build(), ["next build", "turbopack"]);
});

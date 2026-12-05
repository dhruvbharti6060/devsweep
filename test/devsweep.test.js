import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, utimesSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scan, remove, measure } from "../src/scan.js";
import { resolveSelection, match } from "../src/detectors.js";
import { formatBytes, parseSize, parseDuration, formatAge, globToRegExp } from "../src/format.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "devsweep.js");
const KB = (n) => "x".repeat(n * 1024);

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "devsweep-"));
  for (const [p, content] of Object.entries(files)) {
    const full = join(root, p);
    if (p.endsWith("/")) mkdirSync(full, { recursive: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  return root;
}
const run = (args, opts = {}) =>
  spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, input: opts.input ?? "", cwd: opts.cwd });
const ids = (items, root) => items.map((i) => `${i.detector.id}:${i.path.slice(root.length + 1).replace(/\\/g, "/")}`).sort();

const ECOSYSTEMS = {
  "web/package.json": "{}",
  "web/node_modules/react/index.js": KB(40),
  "web/.next/cache/a": KB(10),
  "rs/Cargo.toml": "",
  "rs/target/debug/app": KB(30),
  "java/pom.xml": "",
  "java/target/classes/A.class": KB(5),
  "kt/build.gradle.kts": "",
  "kt/build/out.jar": KB(5),
  "kt/.gradle/cache": KB(1),
  "py/pyproject.toml": "",
  "py/.venv/pyvenv.cfg": "home = /usr",
  "py/.venv/lib/site.py": KB(20),
  "py/pkg/__pycache__/m.pyc": KB(1),
  "py/.pytest_cache/v": KB(1),
  "ios/Podfile": "",
  "ios/Pods/Lib/a.m": KB(8),
  "flutter/pubspec.yaml": "",
  "flutter/.dart_tool/x": KB(2),
  "flutter/build/app": KB(4),
  "net/App.csproj": "",
  "net/bin/Debug/app.dll": KB(3),
  "net/obj/x": KB(1),
  "cpp/CMakeLists.txt": "",
  "cpp/build/CMakeCache.txt": "x",
  "tf/main.tf": "",
  "tf/.terraform/providers/p": KB(6),
};

test("detects artifacts across ecosystems", async () => {
  const root = tree(ECOSYSTEMS);
  const items = await scan([root], { checkGit: false });
  assert.deepEqual(ids(items, root), [
    "cmake:cpp/build",
    "dart:flutter/.dart_tool",
    "dotnet-bin:net/bin",
    "dotnet-obj:net/obj",
    "flutter:flutter/build",
    "gradle-cache:kt/.gradle",
    "gradle:kt/build",
    "maven:java/target",
    "next:web/.next",
    "node:web/node_modules",
    "pods:ios/Pods",
    "pycache:py/pkg/__pycache__",
    "pytest:py/.pytest_cache",
    "rust:rs/target",
    "terraform:tf/.terraform",
    "venv:py/.venv",
  ]);
  assert.ok(items[0].size >= items[items.length - 1].size, "sorted by size, largest first");
});

test("never flags look-alikes without their project marker", async () => {
  const root = tree({
    "notes/target/plan.md": "x", // no Cargo.toml / pom.xml
    "site/build/index.html": "x", // no gradle / pubspec / cmake
    "docs/node_modules/x": "x", // no package.json
    "cfg/.env/secrets": "x", // .env folder without pyvenv.cfg
    "cmake/CMakeLists.txt": "",
    "cmake/build/README.md": "x", // build without CMakeCache.txt
    "php/vendor/lib.php": "x", // no composer.json
    "bin/tool": "x", // bin without a .csproj
  });
  assert.deepEqual(await scan([root], { checkGit: false }), []);
});

test("does not descend into artifacts or follow symlinks", async () => {
  const root = tree({
    "app/package.json": "{}",
    "app/node_modules/dep/package.json": "{}",
    "app/node_modules/dep/node_modules/inner/i.js": "x",
    "outside/package.json": "{}",
    "outside/node_modules/x.js": KB(5),
  });
  try {
    symlinkSync(join(root, "outside"), join(root, "app", "linked"), "dir");
  } catch {
    /* Windows without symlink rights */
  }
  const items = await scan([join(root, "app")], { checkGit: false });
  assert.deepEqual(ids(items, join(root, "app")), ["node:node_modules"]);
});

test("filters: only/skip groups and exclude globs", async () => {
  const root = tree(ECOSYSTEMS);
  const py = await scan([root], { checkGit: false, enabled: resolveSelection(["python"]) });
  assert.deepEqual(ids(py, root), ["pycache:py/pkg/__pycache__", "pytest:py/.pytest_cache", "venv:py/.venv"]);
  const ex = await scan([root], { checkGit: false, exclude: [globToRegExp("py/**"), globToRegExp("web")] });
  assert.ok(!ex.some((i) => i.path.includes(`${join(root, "py")}`) || i.path.includes(join(root, "web"))));
  assert.throws(() => resolveSelection(["cobol"]), /unknown type/);
});

test("skips folders committed to git", async (t) => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    return t.skip("git not installed");
  }
  const root = tree({ "wp/composer.json": "{}", "wp/vendor/lib.php": "<?php", "app/package.json": "{}", "app/node_modules/x.js": "x" });
  const g = (args, cwd) => execFileSync("git", args, { cwd, stdio: "ignore" });
  g(["init", "-q"], root);
  g(["-c", "user.email=t@t", "-c", "user.name=t", "add", "wp"], root);
  g(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"], root);
  const items = await scan([root]);
  const vendor = items.find((i) => i.detector.id === "php");
  const nm = items.find((i) => i.detector.id === "node");
  assert.equal(vendor.tracked, true);
  assert.equal(nm.tracked, false);
});

test("measure counts files and bytes", async () => {
  const root = tree({ "a/1": KB(4), "a/b/2": KB(4), "a/b/c/3": "" });
  const m = await measure(join(root, "a"));
  assert.equal(m.files, 3);
  assert.ok(m.size >= 8 * 1024);
});

test("project activity ignores the artifact folder itself", async () => {
  const root = tree({ "old/package.json": "{}", "old/node_modules/x": "x" });
  const longAgo = new Date(Date.now() - 400 * 86_400_000);
  utimesSync(join(root, "old/package.json"), longAgo, longAgo);
  const [item] = await scan([root], { checkGit: false });
  assert.ok(Date.now() - item.projectModified > 300 * 86_400_000);
});

test("remove deletes only inside roots", async () => {
  const root = tree({ "p/package.json": "{}", "p/node_modules/x": KB(2) });
  const items = await scan([root], { checkGit: false });
  const bad = await remove(items, { roots: [join(root, "elsewhere")] });
  assert.equal(bad.deleted, 0);
  assert.match(bad.failed[0].error.message, /outside/);
  assert.ok(existsSync(join(root, "p/node_modules")));
  const ok = await remove(items, { roots: [root] });
  assert.equal(ok.deleted, 1);
  assert.ok(!existsSync(join(root, "p/node_modules")));
  assert.ok(existsSync(join(root, "p/package.json")));
});

test("format helpers", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(5 * 1024 ** 3), "5.0 GB");
  assert.equal(formatBytes(150 * 1024 ** 2), "150 MB");
  assert.equal(parseSize("100MB"), 100 * 1024 ** 2);
  assert.equal(parseSize("1.5 gb"), 1.5 * 1024 ** 3);
  assert.equal(parseSize("500k"), 500 * 1024);
  assert.equal(parseSize("lots"), null);
  assert.equal(parseDuration("30d"), 30 * 86_400_000);
  assert.equal(parseDuration("2w"), 14 * 86_400_000);
  assert.equal(parseDuration("soon"), null);
  assert.equal(formatAge(3 * 86_400_000), "3d");
  assert.equal(formatAge(100 * 86_400_000), "3mo");
  assert.equal(formatAge(800 * 86_400_000), "2.2y");
  assert.equal(formatAge(1000), "today");
});

test("match() respects the enabled set", () => {
  const parent = new Set(["package.json"]);
  assert.equal(match("node_modules", parent, () => new Set(), new Set(["rust"])), null);
  assert.equal(match("node_modules", parent, () => new Set(), new Set(["node"])).id, "node");
});

test("CLI: dry run never deletes", () => {
  const root = tree({ "p/package.json": "{}", "p/node_modules/x": KB(4) });
  const r = run([root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /node_modules/);
  assert.match(r.stdout, /1 folder, .* reclaimable/);
  assert.match(r.stdout, /Dry run/);
  assert.ok(existsSync(join(root, "p/node_modules")));
});

test("CLI: --delete refuses without a terminal unless --yes", () => {
  const root = tree({ "p/package.json": "{}", "p/node_modules/x": KB(4) });
  const r = run([root, "--delete"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing/);
  assert.ok(existsSync(join(root, "p/node_modules")));
  const ok = run([root, "--delete", "--yes"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Freed .* from 1 folder/);
  assert.ok(!existsSync(join(root, "p/node_modules")));
});

test("CLI: filters and JSON", () => {
  const root = tree({ "a/package.json": "{}", "a/node_modules/x": KB(200), "b/Cargo.toml": "", "b/target/x": KB(2) });
  const j = JSON.parse(run([root, "--json"]).stdout);
  assert.equal(j.items.length, 2);
  assert.ok(j.items[0].bytes >= j.items[1].bytes);
  assert.deepEqual(Object.keys(j.items[0]).sort(), ["bytes", "files", "label", "path", "project", "projectModified", "regenerate", "tracked", "type"]);
  assert.equal(JSON.parse(run([root, "--json", "--min-size", "100KB"]).stdout).items.length, 1);
  assert.equal(JSON.parse(run([root, "--json", "--only", "rust"]).stdout).items[0].type, "rust");
  assert.equal(JSON.parse(run([root, "--json", "--older-than", "30d"]).stdout).items.length, 0);
  assert.match(run([root, "--only", "rust", "--skip", "rust"]).stdout, /Nothing to clean up/);
});

test("CLI: usage errors", () => {
  assert.equal(run(["--bogus"]).status, 2);
  assert.equal(run(["--min-size", "huge"]).status, 2);
  assert.equal(run(["--older-than", "forever"]).status, 2);
  assert.equal(run(["--only", "cobol"]).status, 2);
  assert.equal(run(["--yes"]).status, 2);
  assert.match(run(["--types"]).stdout, /node_modules/);
  assert.match(run(["--help"]).stdout, /Usage/);
});

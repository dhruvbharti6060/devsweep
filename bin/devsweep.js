#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { DETECTORS, GROUPS, resolveSelection } from "../src/detectors.js";
import { remove, scan } from "../src/scan.js";
import { formatAge, formatBytes, parseDuration, parseSize, globToRegExp } from "../src/format.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `devsweep ${VERSION}
Find and delete regenerable build & dependency folders (node_modules, target, .venv,
Pods, .gradle, build, __pycache__ and 30+ more) across all your projects.

Usage: devsweep [folders...] [options]          (default folder: current directory)

Filters:
  --older-than <age>   Only projects untouched for this long, e.g. 30d, 6w, 3m, 1y
  --min-size <size>    Only folders at least this big, e.g. 100MB, 1GB
  --only <types>       Comma list of types/groups, e.g. js,python,rust
  --skip <types>       Exclude types/groups
  --exclude <glob>     Skip paths (relative to the folder), repeatable, e.g. "work/**"
  --include-tracked    Also include folders that are committed to git (skipped by default)

Actions:
  --delete             Delete what was found (asks for confirmation)
  --pick               Choose one by one what to delete
  -y, --yes            Don't ask (for scripts); only with --delete

Output:
  --json               Machine-readable output
  --types              List every supported folder type
  -h, --help / -v, --version

Nothing is deleted unless you pass --delete or --pick.`;

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);

function die(msg, code = 2) {
  process.stderr.write(`devsweep: ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const o = { roots: [], exclude: [], only: null, skip: null, delete: false, pick: false, yes: false, json: false, includeTracked: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => (argv[i + 1] === undefined ? die(`missing value for ${a}`) : argv[++i]);
    switch (a) {
      case "-h": case "--help": o.help = true; break;
      case "-v": case "--version": o.version = true; break;
      case "--types": o.types = true; break;
      case "--older-than": o.olderThan = parseDuration(val()) ?? die(`bad --older-than (try 30d, 6w, 3m, 1y)`); break;
      case "--min-size": o.minSize = parseSize(val()) ?? die(`bad --min-size (try 100MB, 1.5GB)`); break;
      case "--only": o.only = val().split(","); break;
      case "--skip": o.skip = val().split(","); break;
      case "--exclude": o.exclude.push(globToRegExp(val())); break;
      case "--include-tracked": o.includeTracked = true; break;
      case "--delete": o.delete = true; break;
      case "--pick": o.pick = true; break;
      case "-y": case "--yes": o.yes = true; break;
      case "--json": o.json = true; break;
      default:
        if (a.startsWith("-")) die(`unknown option ${a}`);
        o.roots.push(a.replace(/^~(?=$|[/\\])/, homedir()));
    }
  }
  if (!o.roots.length) o.roots.push(".");
  if (o.yes && !o.delete) die("--yes only makes sense with --delete");
  if (o.pick && o.json) die("--pick can't be combined with --json");
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) return console.log(HELP);
  if (o.version) return console.log(VERSION);
  if (o.types) {
    for (const d of DETECTORS) console.log(`${d.id.padEnd(14)} ${d.label.padEnd(22)} regenerate: ${d.regenerate}`);
    console.log(`\nGroups: ${Object.keys(GROUPS).join(", ")}`);
    return;
  }

  let enabled;
  try {
    enabled = new Set(o.only ? resolveSelection(o.only) : DETECTORS.map((d) => d.id));
    if (o.skip) for (const id of resolveSelection(o.skip)) enabled.delete(id);
  } catch (e) {
    die(e.message);
  }

  const progress = process.stderr.isTTY && !o.json;
  const t0 = Date.now();
  let items = await scan(o.roots, {
    enabled,
    exclude: o.exclude,
    onProgress: progress ? (dirs, found) => process.stderr.write(`\r${c(2, `scanning… ${dirs} folders, ${found} found`)}`) : undefined,
  });
  if (progress) process.stderr.write("\r\x1b[K");

  const now = Date.now();
  const skippedTracked = items.filter((i) => i.tracked && !o.includeTracked);
  items = items.filter((i) => o.includeTracked || !i.tracked);
  if (o.olderThan) items = items.filter((i) => now - i.projectModified >= o.olderThan);
  if (o.minSize) items = items.filter((i) => i.size >= o.minSize);
  const total = items.reduce((s, i) => s + i.size, 0);

  if (o.json && !o.delete) {
    console.log(JSON.stringify({ totalBytes: total, items: items.map(toJson), skippedTracked: skippedTracked.map((i) => i.path) }, null, 2));
    return;
  }

  if (!o.json) {
    if (!items.length) {
      console.log(c(32, "Nothing to clean up. ✨") + c(2, `  (${((Date.now() - t0) / 1000).toFixed(1)}s)`));
      return;
    }
    printTable(items, now);
    console.log(
      `\n${c(1, `${items.length} folder${items.length === 1 ? "" : "s"}, ${formatBytes(total)} reclaimable`)}` +
        c(2, `  (scanned in ${((Date.now() - t0) / 1000).toFixed(1)}s)`),
    );
    if (skippedTracked.length) console.log(c(2, `Skipped ${skippedTracked.length} folder(s) committed to git. Use --include-tracked to include them.`));
  }

  let chosen = items;
  if (o.pick) {
    chosen = await pick(items);
    if (!chosen.length) return console.log("Nothing selected.");
  } else if (!o.delete) {
    console.log(c(2, `\nDry run. Nothing was deleted. Run again with --delete (or --pick to choose).`));
    return;
  } else if (!o.yes) {
    if (!process.stdin.isTTY) die("refusing to delete without a terminal to confirm; add --yes", 1);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question(`\nDelete ${chosen.length} folder(s), ${formatBytes(total)}? [y/N] `)).trim().toLowerCase();
    rl.close();
    if (ans !== "y" && ans !== "yes") return console.log("Cancelled. Nothing was deleted.");
  }

  const res = await remove(chosen, {
    roots: o.roots,
    onDeleted: o.json ? undefined : (a, err) => console.log(err ? c(31, `  ✖ ${a.path}: ${err.message}`) : c(2, `  ✓ ${a.path}`)),
  });
  if (o.json) {
    console.log(JSON.stringify({ freedBytes: res.freed, deleted: res.deleted, failed: res.failed.map((f) => ({ path: f.item.path, error: f.error.message })) }, null, 2));
  } else {
    console.log(`\n${c(32, `Freed ${formatBytes(res.freed)}`)} from ${res.deleted} folder(s).` + (res.failed.length ? c(31, ` ${res.failed.length} failed.`) : ""));
  }
  if (res.failed.length) process.exitCode = 1;
}

function toJson(i) {
  return { path: i.path, project: i.project, type: i.detector.id, label: i.detector.label, bytes: i.size, files: i.files, projectModified: new Date(i.projectModified).toISOString(), tracked: i.tracked, regenerate: i.detector.regenerate };
}

function printTable(items, now) {
  const cwd = process.cwd();
  const rows = items.map((i) => [formatBytes(i.size), formatAge(now - i.projectModified), i.detector.label, i.path.startsWith(cwd) ? "." + i.path.slice(cwd.length) : i.path]);
  const w = [0, 1, 2].map((k) => Math.max(...rows.map((r) => r[k].length), ["SIZE", "IDLE", "TYPE"][k].length));
  console.log(c(2, `${"SIZE".padStart(w[0])}  ${"IDLE".padEnd(w[1])}  ${"TYPE".padEnd(w[2])}  PATH`));
  for (const r of rows) console.log(`${c(1, r[0].padStart(w[0]))}  ${c(2, r[1].padEnd(w[1]))}  ${c(36, r[2].padEnd(w[2]))}  ${r[3]}`);
}

async function pick(items) {
  if (!process.stdin.isTTY) die("--pick needs an interactive terminal", 1);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const chosen = [];
  console.log(c(2, "\nFor each folder: y = delete, n = keep, a = delete this and all remaining, q = stop"));
  for (let k = 0; k < items.length; k++) {
    const i = items[k];
    const ans = (await rl.question(`${formatBytes(i.size).padStart(9)}  ${i.path}  [y/n/a/q] `)).trim().toLowerCase();
    if (ans === "q") break;
    if (ans === "a") {
      chosen.push(...items.slice(k));
      break;
    }
    if (ans === "y" || ans === "yes") chosen.push(i);
  }
  rl.close();
  return chosen;
}

main().catch((e) => die(e.stack || String(e), 1));

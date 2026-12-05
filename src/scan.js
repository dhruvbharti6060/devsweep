import { promises as fs, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, resolve, sep } from "node:path";
import { match } from "./detectors.js";

/**
 * @typedef {import("./detectors.js").Detector} Detector
 * @typedef {{ path: string, project: string, detector: Detector, size: number, files: number, projectModified: number, tracked: boolean }} Artifact
 */

// Folders that never hold projects worth scanning, or that belong to the OS.
const NEVER_ENTER = new Set([".git", ".hg", ".svn", ".Trash", "$RECYCLE.BIN", "System Volume Information", "proc", "sys", "dev"]);

/** Small concurrency limiter so huge trees don't exhaust file handles. */
function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, res, rej } = queue.shift();
    fn().then(res, rej).finally(() => {
      active--;
      next();
    });
  };
  return (fn) => new Promise((res, rej) => {
    queue.push({ fn, res, rej });
    next();
  });
}

const limit = limiter(64);
const readdir = (p) => limit(() => fs.readdir(p, { withFileTypes: true }));
const lstat = (p) => limit(() => fs.lstat(p));

/** Total bytes and file count under `dir`, without following symlinks. */
export async function measure(dir) {
  let size = 0;
  let files = 0;
  const walk = async (d) => {
    let entries;
    try {
      entries = await readdir(d);
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (e) => {
        const p = join(d, e.name);
        if (e.isDirectory()) return walk(p);
        try {
          const st = await lstat(p);
          // st.blocks is what the file really occupies on disk (sparse/compressed aware); fall back to size
          size += st.blocks ? st.blocks * 512 : st.size;
          files++;
        } catch {
          /* vanished */
        }
      }),
    );
  };
  await walk(dir);
  return { size, files };
}

/** Is anything inside `dir` tracked by git? Then it's committed on purpose, so we leave it alone. */
export function isTracked(dir) {
  try {
    const out = execFileSync("git", ["ls-files", "--", "."], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 20 });
    return out.trim().length > 0;
  } catch (e) {
    // ENOBUFS means lots of tracked files
    return e && e.code === "ENOBUFS";
  }
}

/**
 * Find disposable build/dependency folders under `roots`.
 * @param {string[]} roots
 * @param {{ enabled?: Set<string>, exclude?: RegExp[], maxDepth?: number, onProgress?: (dirs: number, found: number) => void, checkGit?: boolean }} [opts]
 * @returns {Promise<Artifact[]>}
 */
export async function scan(roots, opts = {}) {
  const { enabled, exclude = [], maxDepth = 12, onProgress, checkGit = true } = opts;
  const found = [];
  let visited = 0;

  const visit = async (dir, depth, root) => {
    visited++;
    if (onProgress && visited % 200 === 0) onProgress(visited, found.length);
    let entries;
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    const names = new Set(entries.map((e) => e.name));
    const subdirs = [];
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      const rel = relative(root, full).split(sep).join("/");
      if (NEVER_ENTER.has(e.name) || exclude.some((re) => re.test(rel))) continue;
      // the synchronous peek inside only runs for the few folders whose name already matched
      const peek = () => {
        try {
          return new Set(readdirSync(full));
        } catch {
          return new Set();
        }
      };
      const det = match(e.name, names, peek, enabled);
      if (det) found.push({ path: full, project: dir, detector: det });
      else if (depth < maxDepth) subdirs.push(full);
    }
    await Promise.all(subdirs.map((s) => visit(s, depth + 1, root)));
  };

  for (const r of roots) await visit(resolve(r), 0, resolve(r));

  // Nested artifacts (node_modules inside node_modules is already skipped; but e.g. a venv inside a target/)
  found.sort((a, b) => a.path.localeCompare(b.path));
  const outer = [];
  for (const f of found) {
    const last = outer[outer.length - 1];
    if (last && (f.path + sep).startsWith(last.path + sep)) continue;
    outer.push(f);
  }

  const results = await Promise.all(
    outer.map(async (f) => {
      const [{ size, files }, projectModified] = await Promise.all([measure(f.path), projectActivity(f.project, outer)]);
      const tracked = checkGit ? isTracked(f.path) : false;
      return { ...f, size, files, projectModified, tracked };
    }),
  );
  return results.sort((a, b) => b.size - a.size);
}

/**
 * When was the project last worked on? Newest mtime among the project's own top-level
 * entries, ignoring the artifact folders themselves (installing deps touches those).
 */
async function projectActivity(project, artifacts) {
  const skip = new Set(artifacts.filter((a) => a.project === project).map((a) => a.path));
  let newest = 0;
  let entries;
  try {
    entries = await readdir(project);
  } catch {
    return 0;
  }
  await Promise.all(
    entries.map(async (e) => {
      const p = join(project, e.name);
      if (skip.has(p) || e.name === ".git" || e.name === ".DS_Store") return;
      try {
        const st = await lstat(p);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch {
        /* ignore */
      }
    }),
  );
  return newest;
}

/**
 * Delete artifacts, re-checking each one first. Returns what was freed.
 * @param {Artifact[]} items
 * @param {{ roots: string[], onDeleted?: (a: Artifact, err?: Error) => void }} opts
 */
export async function remove(items, { roots, onDeleted }) {
  const absRoots = roots.map((r) => resolve(r) + sep);
  let freed = 0;
  let deleted = 0;
  const failed = [];
  for (const a of items) {
    try {
      const abs = resolve(a.path);
      if (!absRoots.some((r) => abs.startsWith(r))) throw new Error("outside the scanned folders");
      const st = await fs.lstat(abs);
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("no longer a plain folder");
      await fs.rm(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      freed += a.size;
      deleted++;
      onDeleted?.(a);
    } catch (err) {
      failed.push({ item: a, error: /** @type {Error} */ (err) });
      onDeleted?.(a, /** @type {Error} */ (err));
    }
  }
  return { freed, deleted, failed };
}

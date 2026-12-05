# devsweep

Zero-dependency Node.js CLI (ESM, Node 18+) that finds and deletes regenerable build/dependency folders.

## Layout

- `bin/devsweep.js`: CLI, prompts and table output
- `src/detectors.js`: the list of folder types; each needs a name and the marker file that proves the context
- `src/scan.js`: async walk, size measurement, git-tracked check, `remove()`
- `src/format.js`: size/duration parsing and formatting
- `test/devsweep.test.js`: `node:test` tests on throwaway folder trees

## Rules

- Run `npm test` before every commit.
- Safety first: never add a detector that matches on folder name alone unless the folder is always disposable (like `__pycache__`).
- Every new detector needs a test that it matches and a test that a look-alike without its marker does not.
- No runtime dependencies.

<div align="center">

# 🧹 devsweep

**Get back the gigabytes your old projects are hoarding.**

One command finds every `node_modules`, `target`, `.venv`, `Pods`, `.gradle`, `build`, `__pycache__`
and 30+ other regenerable folders across all your projects, shows what they cost, and deletes only what you choose.

[![CI](https://github.com/dhruvbharti6060/devsweep/actions/workflows/ci.yml/badge.svg)](https://github.com/dhruvbharti6060/devsweep/actions/workflows/ci.yml)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Platforms](https://img.shields.io/badge/macOS%20%7C%20Linux%20%7C%20Windows-supported-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

</div>

---

```console
$ npx github:dhruvbharti6060/devsweep ~/code --older-than 30d

   SIZE  IDLE  TYPE               PATH
 2.1 GB  8mo   Rust target        /Users/you/code/old-game/target
 1.4 GB  1.2y  node_modules       /Users/you/code/hackathon-2024/node_modules
 812 MB  5mo   Python virtualenv  /Users/you/code/ml-course/.venv
 640 MB  3mo   CocoaPods          /Users/you/code/ios-app/Pods
 233 MB  6w    Gradle build       /Users/you/code/android-demo/build
  ...

41 folders, 9.8 GB reclaimable  (scanned in 2.3s)

Dry run. Nothing was deleted. Run again with --delete (or --pick to choose).
```

`npkill` only knows `node_modules`. Your disk also holds Rust targets, Python venvs, Gradle caches, CocoaPods, Flutter builds and .NET `bin/obj` from every tutorial you ever followed. **devsweep finds all of them in one pass**, and everything it finds can be rebuilt with one install or build command.

## Quick start

```bash
# see what you could free (nothing is deleted)
npx github:dhruvbharti6060/devsweep ~/code

# delete everything from projects you haven't touched in 2 months
npx github:dhruvbharti6060/devsweep ~/code --older-than 2m --delete

# choose folder by folder
npx github:dhruvbharti6060/devsweep ~/code --pick
```

Or install it: `npm install -g github:dhruvbharti6060/devsweep`, then run `devsweep`.

Node 18+, zero dependencies, macOS / Linux / Windows.

## Safe by design

Deleting folders is scary, so devsweep is built not to surprise you:

- **Dry run by default.** Nothing is deleted without `--delete` or `--pick`, and `--delete` asks for confirmation.
- **Folders are only matched in context.** `target/` counts only next to a `Cargo.toml`, `pom.xml` or `build.sbt`. `build/` counts only in a Gradle, Flutter or CMake project. A `.venv` must contain `pyvenv.cfg`. A `notes/target/` or a website's `build/` folder is never touched.
- **Anything committed to git is skipped**, like a PHP `vendor/` you check in on purpose. (`--include-tracked` overrides.)
- **Symlinks are never followed**, and nothing outside the folders you pass can be deleted.
- **"Idle" is measured on your source files**, not the dependency folder, so `--older-than` really means "projects I haven't worked on".
- **Sizes are actual disk usage** (blocks on disk), not apparent size, so what it reports is what you get back.

## Supported folders

| Ecosystem | Folders (and the file that must sit next to them) |
|---|---|
| **JavaScript / TypeScript** | `node_modules`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache`, `.angular`, `.expo` |
| **Rust** | `target` (Cargo.toml) |
| **Java / Kotlin / Scala** | `target` (pom.xml, build.sbt), `build` and `.gradle` (Gradle) |
| **Python** | `.venv` / `venv` / `env` (with pyvenv.cfg), `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`, `.nox` |
| **iOS / Flutter / Dart** | `Pods` (Podfile), `.dart_tool` and `build` (pubspec.yaml) |
| **.NET** | `bin`, `obj` (next to a .csproj / .fsproj / .vbproj) |
| **PHP** | `vendor` (composer.json) |
| **Elixir** | `_build`, `deps` (mix.exs) |
| **Haskell / Elm / Zig** | `.stack-work`, `elm-stuff`, `.zig-cache` / `zig-out` |
| **C / C++** | `build`, `cmake-build-*` (CMakeLists.txt + CMakeCache.txt) |
| **Swift** | `.build` (Package.swift) |
| **Terraform** | `.terraform` (next to .tf files) |
| **Game dev** | Unity `Library` / `Temp`, Godot `.godot` |

Run `devsweep --types` to see each one with the command that regenerates it.

## Options

```
devsweep [folders...] [options]          default folder: current directory

Filters
  --older-than <age>   Only projects untouched for this long: 12h, 30d, 6w, 3m, 1y
  --min-size <size>    Only folders at least this big: 500KB, 100MB, 1.5GB
  --only <types>       e.g. --only js,python,rust     (groups or ids from --types)
  --skip <types>       e.g. --skip venv
  --exclude <glob>     Skip paths, repeatable: --exclude "work/**"
  --include-tracked    Include folders committed to git

Actions
  --delete             Delete what was found (asks first)
  --pick               Decide folder by folder (y / n / a = all remaining / q)
  -y, --yes            Skip the question, for scripts (only with --delete)

Output
  --json               Machine-readable results
  --types              List supported folder types
```

Groups for `--only` / `--skip`: `js`, `node`, `rust`, `java`, `python`, `mobile`, `dotnet`, `php`, `elixir`, `haskell`, `elm`, `zig`, `cpp`, `terraform`, `swift`, `gamedev`.

## Recipes

```bash
# Monthly cleanup, unattended (cron / launchd / Task Scheduler)
devsweep ~/code --older-than 3m --min-size 50MB --delete --yes

# Only the big offenders
devsweep ~ --min-size 1GB

# Everything except Python environments you still use
devsweep ~/code --skip python

# Feed another tool
devsweep ~/code --json | jq '.totalBytes'
```

## Programmatic use

```js
import { scan, remove } from "devsweep";

const items = await scan(["/Users/me/code"]);           // sorted by size
const stale = items.filter((i) => Date.now() - i.projectModified > 90 * 864e5);
await remove(stale, { roots: ["/Users/me/code"] });
```

## FAQ

**Is it safe to delete these?** Yes, for the folders listed: they are downloaded dependencies or build output, and the "regenerate" command (`npm install`, `cargo build`, `pod install`, …) rebuilds them. The cost is the time to reinstall the next time you open the project.

**Why not `rm -rf **/node_modules`?** That misses every other ecosystem, deletes `node_modules` in projects you're actively using, can't tell a `build/` output folder from a source folder called `build`, and doesn't tell you what you got back.

**Does it touch global caches** (`~/.npm`, `~/.cargo/registry`, Xcode DerivedData)? Not yet: those are shared across projects and have their own clean commands. It's on the roadmap behind an explicit flag.

## Contributing

Know a regenerable folder that's missing? Add a detector in [`src/detectors.js`](src/detectors.js) plus a test that it matches, and a test that a look-alike without the marker file does *not* match. PRs welcome.

## License

[MIT](LICENSE)

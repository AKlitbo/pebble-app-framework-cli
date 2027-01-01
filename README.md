# Pebble App Framework CLI

`paf` gives each Pebble watchface, plugin app, or lib of faces in a repo its own copy of the [Pebble App Framework](https://github.com/AKlitbo/pebble-app-framework), pinned to a version, and builds and checks it against that copy.

Moving one unit to a new framework leaves every other unit on the tag it already has. `paf build` stages the face into `targets/` and runs `pebble build`, and you run every other `pebble` command the usual way. The [paf pages](https://aklitbo.github.io/pebble-app-framework/main/paf/) on the framework's docs site cover each command with examples, workflows, and troubleshooting.

## Install

Each release on GitHub carries the built package. Install it with npm (in both WSL and Windows if you use both):

```sh
npm i -g https://github.com/AKlitbo/pebble-app-framework-cli/releases/download/v3.0.0/pebble-app-framework-cli-3.0.0.tgz
```

`paf` needs Node 22.18 or later and `git`, with no runtime dependencies. Which `paf` a unit needs depends on its framework and layout:

- **Framework 4 and Later:** `paf 2.0.0` or later. A plugin app needs `paf 2.2.0` and framework 6, and a lib needs `paf 3.0.0` and framework 9.
- **The Family Layout:** A `core/` beside its faces needs `paf 2.2.1`, since `paf` 3 refuses it.
- **Framework 3:** `paf 1.0.0`.

## Getting Started

1. **Make a Unit.** Give a face a `paf.config.json` (even an empty `{}`), or give a lib a `paf.lib.json` listing its faces. Then run `paf pin <unit> latest` to write the newest framework tag into it.
2. **List the Workspaces.** The unit's `package.json` lists `paf` and `paf/plugins/*` as npm workspaces.
3. **Ignore What paf Fills.** Add `paf/`, `paf.paf-*/`, `node_modules/`, and `targets/` to the unit's `.gitignore`.
4. **Sync and Build.** `paf sync` fills the unit's `paf/` and installs its `node_modules`, and `paf build <face>` makes the `.pbw`.

## Units

A unit is a folder paf gives its own framework:

* a face of its own under `watchfaces/`, `watchapps/`, or `plugins/`, with a `paf.config.json`
* the repo root, for a repo that is one face
* a lib under `libs/`, with a `paf.lib.json` that lists the faces sharing its code

```
watchfaces/my-face/
  paf.config.json     the framework tag and its commit, the plugins, and the unit's own generators
  package.json        the unit's scripts, with workspaces: ["paf", "paf/plugins/*"]
  pebble.appinfo.json
  config/             the unit's own tsconfigs and vitest.config.ts
  paf/                the framework, filled by paf sync
  src/, resources/
```

`paf/` is a copy of the framework's `src/` at the pinned tag, without its specs or the plugins the unit doesn't list, so the editor and the build read the same framework. If the tag later points at a different commit, `paf sync` stops until you accept the change with `paf pin <unit> <tag>`.

A plugin app is a face whose `pebble.appinfo.json` sets `"projectType": "plugin"`. It needs framework 6 or later.

### Libs

A lib holds the code a handful of faces share, and the framework they all build on. Its faces sit outside it, usually under `watchfaces/`:

```json
{
  "framework": "v9.0.0",
  "commit": "...",
  "faces": ["../../watchfaces/my-face", "../../watchfaces/other-face"],
  "plugins": { "icons": {} }
}
```

- **Names:** A face in a lib goes by its folder's name. Faces include the lib's shared C from its `src/c` as `"my-kit/..."`.
- **One Pin:** The faces build on the lib's framework, in the lib's `paf/` and `targets/`, and have no `paf.config.json` of their own.
- **Commands:** A command given a face works on its lib. `paf pin my-face <tag>` stops and names the lib to pin instead, and `paf pin my-kit <tag>` moves every face the lib lists.

`paf` 3 stops on the older family layout and prints the steps to move it to a lib. [Units](https://aklitbo.github.io/pebble-app-framework/main/paf/units/) covers those errors and how to move a face out of a lib.

## Commands

Wherever a command takes `[unit]`, a face name works too and picks the unit that holds it. Leaving it out runs the command on every unit.

| Command | What It Does |
| :-- | :-- |
| `paf sync [unit] [--locked] [--force]` | Fills each unit's `paf/` from its tag and installs its `node_modules`. `--locked` installs from the lockfile for CI. `--force` reinstalls a `node_modules` made on another system, such as Windows when you run in WSL. |
| `paf status` | Shows each unit, its faces, its tag, the newest tag, and whether it is ready. |
| `paf pin <unit> <tag\|latest>` | Moves a unit to another tag and prints the breaking changelog entries between the old and new tags. |
| `paf use <unit> local [path]`, `paf use <unit> pinned` | Fills a unit's `paf/` from a local framework clone, uncommitted edits included, or puts it back on its tag. |
| `paf build <face\|all> [--clean] [--dev]` | Builds a face, running a clean build when its keys, dependencies, or framework changed. Runs on Linux, WSL, or macOS. |
| `paf gen <face> <kind\|all> [args]` | Runs one generator for a face, or all of them in order. |
| `paf check [unit]` | Runs every check the framework and the unit's plugins ship. |
| `paf tool <face> <name> [args]` | Runs a tool a listed plugin offers, such as `settings-dev` or `tap-walk`. |
| `paf run <unit\|face> <script> [args]` | Runs one of the unit's own npm scripts. |
| `paf test [unit]` | Runs the unit's own `test` script. |
| `paf spec [unit]` | Builds and runs the unit's C host specs. |
| `paf typecheck [unit]` | Runs `tsc --noEmit` on each of the unit's own tsconfigs. |
| `paf lint [unit] [--fix]` | Lints a unit with its linting plugin, normally the framework's `code-style`. |
| `paf format [unit] [--check]` | Formats a unit the same way. |
| `paf doctor` | Checks git, Node, the pins, the layout, the SDK, and the workflows. |

## C Specs

`paf spec` builds each `*.spec.c` under a face's `src/c` as its own program in `targets/spec/` and runs it, with the framework's C, Unity, and `-Werror`. The include path follows the watch build's order. A spec in a lib's `src/c` runs once for each of its faces that has a `src/c`. It needs gcc, so on Windows it runs in WSL.

## CI

The sync action installs the version of `paf` matching the action's tag and runs `paf sync --locked`:

```yaml
- uses: AKlitbo/pebble-app-framework-cli/.github/actions/sync@v3.0.0
  with:
    face: my-face
```

Its `face` input fills only the unit that face builds from, and leaving it empty fills every unit.

## The Cache

The framework mirrors live in `~/.cache/paf/`, or `$XDG_CACHE_HOME/paf/` when that is set, and in `%LOCALAPPDATA%\paf\` on Windows. `PAF_HOME` moves them, and `PAF_REPO` fetches the framework from another URL or a local path.

A unit's `node_modules` holds native binaries for one system, so `paf sync` stops on a unit installed from the other side of WSL until `--force` reinstalls it.

## Development

```sh
npm ci
npm test
npm run lint
npm run typecheck
node <this repo>/src/cli.ts status   # run from source, from inside a face repo
```

## Licence

AGPL-3.0-or-later or PolyForm Noncommercial 1.0.0, whichever the licensee picks. See [LICENSE](LICENSE).

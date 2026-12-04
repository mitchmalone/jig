# jig

A hackable solo-dev project template. One repo shape, one set of operating rules, stamped into every new project.

A **jig** is a workshop tool: it holds the work steady and guides the cut, so every piece comes out the same. This repo does that for software projects — it carries the decisions that don't need re-making (repo layout, docs system, hooks, gates, release wiring) so each new project starts at full speed and stays consistent with its siblings.

## Usage

```sh
node scripts/new-project.mjs --name my-thing \
  --flavors www-next,api-hono,web-vite \
  --layers ci,public
```

Compose order: `base` → flavors → layers (later files win). The stamp ends with a git repo whose `verify` gate (typecheck + lint + format check + test) passes after install. The generator refuses to finish if any `{{PLACEHOLDER}}` survives substitution.

- **Flavors** — `www-next` (static-first marketing site), `api-hono` (+ Zod contracts and db seed packages; with `web-vite`, deploys as one Vercel project via a root `vercel.json`), `web-vite` (product web app), `tui-bun` (Bun toolchain swap for compiled-binary CLIs/TUIs), `desktop-tauri` (Rust standards delta; scaffold the app from upstream), `desktop-swift` (native Apple app: pure SwiftPM packages + XcodeGen-described SwiftUI app, Swift Testing, swift-format).
- **Layers** — `ci` (GitHub Actions running the same verify gate as the pre-push hook), `public` (LICENSE, CONTRIBUTING, issue templates, gitleaks as a lefthook fragment and its own CI workflow, tag-triggered release fan-out to generated satellite repos). `ci` does not apply to `desktop-swift`.
- Flags: `--title` (human-facing name for headings and page titles; defaults to the kebab name in Title Case), `--dir`, `--author`, `--bundle-id` (Swift apps), `--board-scope` and `--backlog` (see Sessions), `--port-base` and `--tailnet` (see Ports), `--no-git`, `--verify` (install + run the gate immediately).
- **Ports** — every stamp takes the next free block of ten ports from `ports.json`, the jig's port registry (range 13000–14999): `+0` www, `+1` web, `+2` api, the rest the project's. The ports go into the dev servers, the stamped `AGENTS.md` and `.jig.json` (`portBase`). Dev servers listen on every interface so they are reachable over the Tailnet, which also exposes them to whatever network the machine is on: `DEV_HOST=127.0.0.1 pnpm dev` keeps them on loopback (`DEV_HOST`, not `HOST`, which tcsh and some CI images set to the hostname). They admit the MagicDNS names of your tailnet only: `--tailnet <name>` (e.g. `tail1234`), else `JIG_TAILNET`, else `tailscale status`; with none, no `ts.net` name is admitted and the stamp says so. The stamp adds the block to `ports.json` in the jig (the main worktree's, when run from a linked one), and **you commit it there**. `--port-base <n>` picks the block instead (refused if it overlaps another project's); stamping a name the registry already has reuses its block. Ports projects picked before the registry are recorded as `ports` entries and never reallocated. `--registry <file>` allocates from another file (tests, smoke stamps).
- Every stamp vendors the standard as `docs/STANDARDS.md`, records the jig commit and its composition in `.jig.json`, and ships an `.envrc.example` with the Infisical + direnv recipe.

## Re-stamping

A stamped project is brought to the latest jig by re-running the stamp over it, from a jig checkout:

```sh
node scripts/restamp.mjs ../my-thing            # dry run: report only
node scripts/restamp.mjs ../my-thing --apply    # write what the jig owns
```

- **Jig-owned files are replaced whole**: `docs/STANDARDS.md`, `scripts/session.mjs`, the two session commands, `.node-version` (so a Node bump in the jig reaches every project), and the rest of the owned list.
- **Shared files are never written**: root `package.json`, `lefthook.yml`, `tsconfig.base.json`, the ESLint, Prettier and commitlint configs, `.gitignore`, workflows. The report shows how each differs from today's jig, for a person or an agent to merge.
- **Project files are never touched**: `AGENTS.md`, `DEVIATIONS.md`, `docs/DECISIONS.md`, `session.config.json`, everything under `apps/` and `packages/`. Ports are the project's too: the re-stamp keeps the recorded `portBase` and never allocates or writes `ports.json`. The one exception is a listed migration, a change the new jig-owned scripts need (today: `board.profile` leaves `session.config.json`). An added flavor's starting files are created only where nothing exists (below).
- **Changing the composition** (`--flavors`, `--layers` that differ from `.jig.json`): a file an added flavor or layer ships is created where the repo has nothing at that path; an existing file is never overwritten, and an app or package is stamped only when its whole directory is absent (one the repo already has is listed, not stamped into). A jig-owned file only a dropped part shipped is removed; anything else it left (an app, a licence, a workflow, its `package.json` scripts and dependencies) is listed for you to remove and never deleted. That list appears only on the re-stamp that changes the composition, so act on it then. A recorded flavor or layer this jig no longer has is named, and of what it left only its jig-owned files are listed. When the recorded composition can't be stamped any more (a combination the generator now refuses, a Swift stamp off a Mac), the re-stamp stops: clean up by hand, edit `.jig.json` to what the repo now is, commit, and re-run.

Who owns what is one list, `scripts/restamp-rules.mjs`. Every stamp records the jig commit and its flavors and layers in a committed `.jig.json`; a re-stamp reads the composition from it and updates it. A repo stamped before the record existed names its composition once: `--flavors www-next,api-hono --layers ci`. Flags: `--reference <dir>` keeps the fresh stamp the repo was compared against, to copy from; `--force` lets `--apply` overwrite what it otherwise refuses (uncommitted or gitignored changes to the files it would write or remove, a symlink at a jig-owned path or a symlinked directory above one, a target that is not a git work tree), but never a write or removal through a symlinked directory that leads outside the repo; `--name`, `--title` and `--bundle-id` when they can't be read back from the repo. After `--apply`: merge the shared files, run the project's `verify`, commit.

## Sessions

A stamped project keeps its working state outside the repo: work items in a Notion database, session handoffs and learnings on a [Vercel Board](https://vercel.com/docs/board) channel named after the repo. Two Claude Code commands, stamped into `.claude/skills/`, run a session:

- **`/session-start`** pulls the backlog, the last handoff and an index of learnings into `local/session/`, orients, recommends what to work on and waits for a go.
- **`/session-end`** shows the close-out, then updates the backlog, posts the handoff and removes `local/session/`.

Both drive `scripts/session.mjs`, which reads `session.config.json`. The standard (`AGENTS.md`, "Working State") has the rules: statuses, labels, who may start what.

Once per machine:

| Need                 | How                                                                             |
| -------------------- | ------------------------------------------------------------------------------- |
| Vercel CLI ≥ 66.2    | `pnpm add -g vercel@latest`, then `vercel login`. Older CLIs have no `board`    |
| Notion CLI           | `curl -fsSL https://ntn.dev \| bash`, then `ntn login`                           |
| The `board` skill    | `npx skills add vercel/board --skill board -g -a claude-code -y`                |
| `JIG_AGENT`          | Your agent's name (`claude`, `beebee`) in its env. Board posts are written as it |

The stamp defaults point at the jig owner's Vercel team and Notion data source. Stamping for yourself: pass `--board-scope <team>` and `--backlog <data-source-id>`, with a database that has `Name`, `Status`, `Owner`, `Project` and `PR Link` properties as the standard describes. `Project` is a relation to a database of projects (a plain select also works); the project's entry there must exist before the first `/session-start`, named as in `session.config.json`. `Owner` is a read-only rollup of `Project` → the projects database's `Droid` relation (a database of droids with a `Name` title; a project has at most one droid, a droid may own several projects, and a project may have none); the script only reads it, to show the project's droid in `pull`, and never writes it. A project without a droid, or a backlog without that rollup, still works: the droid shows as "no droid". The Board is experimental and anyone on the team can read a channel, so nothing secret goes on it.

## Working on the jig

```sh
pnpm install     # git hooks
pnpm test        # generator tests — fast, no network
pnpm verify      # + stamp, install and verify the pnpm, Bun and Swift compositions
```

`pnpm smoke pnpm` (or `bun`, `swift`) runs one composition; the pnpm one also runs an offline `vercel build` to prove the web + API one-project deploy. Template files are never formatted in place — they carry placeholders; formatting is checked in the stamp.

## What lives here

- `AGENTS.md` — the canonical coding standards and agent operating rules (self-contained; projects inherit it).
- `ports.json` — the port registry: one block of local ports per project.
- `template/` — the files stamped into new projects: a shared base, stack flavors, and optional layers.
- `scripts/` — the generator that does the stamping, the re-stamp that brings a project to a later jig, their tests, and the smoke-stamp runner.
- `docs/DECISIONS.md` and `docs/LEARNINGS.md` — this repo's own decisions, and the learnings a contributor needs. Its backlog and learnings live where every project's do. The jig follows its own rules, and reaches the template's session commands and script by symlink (`.claude/skills`, `scripts/session.mjs`) so it runs exactly what it stamps.

## Philosophy

- **Decide once, write it down.** Standing policies are recorded with their reasoning and not relitigated. Deferrals are recorded with the trigger that would revisit them.
- **Each fact has one home.** Decisions ship with the code they constrain. Work items live in one backlog across every project; handoffs and learnings live on a board. A session starts and ends with a command, not with a paragraph the agent has to remember.
- **One gate.** A single verify command (typecheck + lint + test) that the pre-push hook, CI, and the definition of done all reference.
- **Deviations are documented, never silent.** A project may diverge from the jig — in a file that says what diverged and why.

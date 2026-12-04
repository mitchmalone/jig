# jig

A hackable solo-dev project template. One repo shape, one set of operating rules, stamped into every new project.

A **jig** is a workshop tool: it holds the work steady and guides the cut, so every piece comes out the same. This repo does that for software projects — it carries the decisions that don't need re-making (repo layout, docs system, hooks, gates, release wiring) so each new project starts at full speed and stays consistent with its siblings.

## Usage

```sh
node scripts/new-project.mjs --name my-thing \
  --flavors www-next,api-hono,web-vite \
  --layers ci,public
```

Compose order: `base` → flavors → layers (later files win). The stamp ends with a git repo whose `verify` gate (env-check + typecheck + lint + format check + test) passes after install. The generator refuses to finish if any `{{PLACEHOLDER}}` survives substitution.

- **Flavors** — `www-next` (static-first marketing site), `api-hono` (+ Zod contracts and db seed packages; with `web-vite`, deploys as one Vercel project via a root `vercel.json`), `web-vite` (product web app), `tui-bun` (Bun toolchain swap for compiled-binary CLIs/TUIs), `desktop-tauri` (Rust standards delta; scaffold the app from upstream), `desktop-swift` (native Apple app: pure SwiftPM packages + XcodeGen-described SwiftUI app, Swift Testing, swift-format).
- **Layers** — `ci` (GitHub Actions running the same verify gate as the pre-push hook), `public` (LICENSE, CONTRIBUTING, issue templates, gitleaks as a lefthook fragment and its own CI workflow, tag-triggered release fan-out to generated satellite repos). `ci` does not apply to `desktop-swift`.
- Flags: `--title` (human-facing name for headings and page titles; defaults to the kebab name in Title Case), `--dir`, `--author`, `--bundle-id` (Swift apps), `--board-scope` and `--backlog` (see Sessions), `--no-git`, `--verify` (install + run the gate immediately).
- Every stamp vendors the standard as `docs/STANDARDS.md`, records the jig commit and its composition in `.jig.json`, and ships an `.envrc.example` with the Infisical + direnv recipe. Its `verify` starts with `scripts/env-check.mjs`, which fails when any `.env` file holds a value. `docs/SECRETS.md` is the runbook for getting values into Infisical and synced out.

## Re-stamping

A stamped project is brought to the latest jig by re-running the stamp over it, from a jig checkout:

```sh
node scripts/restamp.mjs ../my-thing            # dry run: report only
node scripts/restamp.mjs ../my-thing --apply    # write what the jig owns
```

- **Jig-owned files are replaced whole**: `docs/STANDARDS.md`, `scripts/session.mjs`, the two session commands, `.node-version` (so a Node bump in the jig reaches every project), and the rest of the owned list.
- **Shared files are never written**: root `package.json`, `lefthook.yml`, `tsconfig.base.json`, the ESLint, Prettier and commitlint configs, `.gitignore`, workflows. The report shows how each differs from today's jig, for a person or an agent to merge.
- **Project files are never touched**: `AGENTS.md`, `DEVIATIONS.md`, `docs/DECISIONS.md`, `session.config.json`, everything under `apps/` and `packages/`. The one exception is a listed migration, a change the new jig-owned scripts need (today: `board.profile` leaves `session.config.json`). An added flavor's starting files are created only where nothing exists (below).
- **Changing the composition** (`--flavors`, `--layers` that differ from `.jig.json`): a file an added flavor or layer ships is created where the repo has nothing at that path; an existing file is never overwritten, and an app or package is stamped only when its whole directory is absent (one the repo already has is listed, not stamped into). A jig-owned file only a dropped part shipped is removed; anything else it left (an app, a licence, a workflow, its `package.json` scripts and dependencies) is listed for you to remove and never deleted. That list appears only on the re-stamp that changes the composition, so act on it then. A recorded flavor or layer this jig no longer has is named, and of what it left only its jig-owned files are listed. When the recorded composition can't be stamped any more (a combination the generator now refuses, a Swift stamp off a Mac), the re-stamp stops: clean up by hand, edit `.jig.json` to what the repo now is, commit, and re-run.

Who owns what is one list, `scripts/restamp-rules.mjs`. Every stamp records the jig commit and its flavors and layers in a committed `.jig.json`; a re-stamp reads the composition from it and updates it. A repo stamped before the record existed names its composition once: `--flavors www-next,api-hono --layers ci`. Flags: `--reference <dir>` keeps the fresh stamp the repo was compared against, to copy from; `--force` lets `--apply` overwrite what it otherwise refuses (uncommitted or gitignored changes to the files it would write or remove, a symlink at a jig-owned path or a symlinked directory above one, a target that is not a git work tree), but never a write or removal through a symlinked directory that leads outside the repo; `--name`, `--title` and `--bundle-id` when they can't be read back from the repo. After `--apply`: merge the shared files, walk the checklist below, run the project's `verify`, commit, all as one change on its own branch.

### After `--apply`: the checklist

A re-stamp brings the jig's files; it cannot see Infisical, Vercel or DNS, where most of the secrets and domain rules live. Each item below is met, or recorded in the project's `DEVIATIONS.md` with why and the trigger that would reconverge it. A gap that is neither is not done. A decision the reconciliation makes goes in the project's `docs/DECISIONS.md`.

Secrets:

- [ ] `env-check` passes: no `.env` file holds a value, gitignored ones included. `scripts/env-check.mjs` arrives with `--apply`; the report on the shared `package.json` shows the `env:check` script to merge, first in `verify`.
- [ ] Each Infisical environment has one folder per consumer the project has (`/api`, `/www`, `/ci`, `/infra`), and each synced folder holds exactly the keys its consumer reads. `/infra` is not synced.
- [ ] Every synced folder has a recorded sync: it exists in Infisical and the project `AGENTS.md` lists it (name, source folder, destination, environment).
- [ ] No destination secret without an Infisical source: every Vercel env var and GitHub Actions secret comes from a sync, unless the platform injects it.
- [ ] Destination keys match their folders (`docs/SECRETS.md`, step 5): deletion protection leaves a key removed from a folder behind in the destination, so this check recurs at every reconciliation, not only when a sync is created.
- [ ] Prod folders hold prod values: no prod value has the same fingerprint as its dev counterpart unless it should (`docs/SECRETS.md`, step 3).

Domains:

- [ ] Do the domains listed in the project `AGENTS.md` match the layout? Root canonical with `www` redirecting to it, `app.<domain>` for the app with its API at `/api/*`, `mcp.<domain>` only with an MCP server and on the app project. If the domains aren't listed, list them first.
- [ ] Does any config or env value point at an `api.` host? Search the code and config (`git grep -n 'api\.'`), the Infisical folders and the destinations' env. If one does, plan the move (`docs/SECRETS.md`, "Moving an existing API from `api.` to `app.`") or record the deviation.

Everything else:

- [ ] Read the jig's `docs/DECISIONS.md` entries added since the stamp being replaced. The header of the `docs/STANDARDS.md` that `--apply` overwrote names the jig commit (`git show HEAD:docs/STANDARDS.md | head -1`); in the jig, `git diff <commit> HEAD -- docs/DECISIONS.md` shows exactly those entries, whatever their dates. A header with a date and no commit: read every entry dated on or after it. Each rule they change is either followed or recorded as a deviation.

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
- `template/` — the files stamped into new projects: a shared base, stack flavors, and optional layers.
- `scripts/` — the generator that does the stamping, the re-stamp that brings a project to a later jig, their tests, and the smoke-stamp runner.
- `docs/DECISIONS.md` and `docs/LEARNINGS.md` — this repo's own decisions, and the learnings a contributor needs. Its backlog and learnings live where every project's do. The jig follows its own rules, and reaches the template's session commands and scripts by symlink (`.claude/skills`, `scripts/session.mjs`, `scripts/env-check.mjs`) so it runs exactly what it stamps.

## Philosophy

- **Decide once, write it down.** Standing policies are recorded with their reasoning and not relitigated. Deferrals are recorded with the trigger that would revisit them.
- **Each fact has one home.** Decisions ship with the code they constrain. Work items live in one backlog across every project; handoffs and learnings live on a board. A session starts and ends with a command, not with a paragraph the agent has to remember.
- **One gate.** A single verify command (env-check + typecheck + lint + test) that the pre-push hook, CI, and the definition of done all reference.
- **Deviations are documented, never silent.** A project may diverge from the jig — in a file that says what diverged and why.

# +public layer

Everything a repo needs to stand alone in the open:

- **Hygiene files** — LICENSE (MIT), CONTRIBUTING, CODE_OF_CONDUCT, issue templates.
- **Vendored standard** — every stamp carries `docs/STANDARDS.md` (base behavior); for public repos this doubles as the contributor-facing rulebook, no private file needed.
- **Curated learnings** — `docs/LEARNINGS.md`. The project's learnings live on a private Board; this file carries the ones an outside contributor needs. `/session-end` promotes a learning here only when it qualifies.
- **Secret scanning** — `.lefthook/gitleaks.yml` adds a gitleaks pre-commit scan; every toolchain's `lefthook.yml` picks it up through its `extends` glob, so this layer composes with pnpm, Bun, and Swift repos alike. Needs `brew install gitleaks`. The hook can be skipped or uninstalled, so `.github/workflows/gitleaks.yml` scans the whole history again on every push to `main` and every PR. It ships with this layer, not `ci`, so it runs in Swift repos and in repos without `ci` too. It runs the gitleaks CLI from a pinned release checked against its SHA-256 (gitleaks-action needs a paid license for organization repos); upgrade by bumping `GITLEAKS_VERSION` and `GITLEAKS_SHA256` together. Allowlist a false positive in `.gitleaksignore` (its fingerprint) or `.gitleaks.toml`; both the hook and CI read them. Adding this layer to an older repo: the first CI run scans the whole history and may flag old secrets the pre-commit hook never saw — rotate any real one, then allowlist its fingerprint in `.gitleaksignore`.
- **Release fan-out** — `release.yml`: tag `v*` → verify → build → GitHub Release (gated on a release-notes file written first from `docs/releases/_TEMPLATE.md`) → satellite jobs (e.g. Homebrew tap) that no-op honestly when their repo variable/token isn't configured. **One shared tap per person, not per project**: `vars.HOMEBREW_TAP_REPO=<owner>/homebrew-tap`, formulas under `Formula/`, casks under `Casks/`, installs as `brew install <owner>/tap/<name>`. Auth: `secrets.HOMEBREW_TAP_TOKEN` — one fine-grained PAT (Contents r/w) scoped to the single tap repo, same value stored per app repo, and it lives ONLY on GitHub: the local release script never touches the tap — fan-out is CI's job. New projects never create a `homebrew-<project>` repo. Satellites are generated output: fix the generator, not the output. The build job is a scaffold — replace the build step with your artifact (bun compile matrix, tauri build, etc.).

Publishable-repo hygiene extends to copy: marketing claims in `apps/www` must trace to the code that backs them — one repo makes that a same-commit concern.

The release workflow's notes-first gate should also assert that any in-repo release facts (e.g. `apps/www/src/data/release.json`) match the tag version — with branch protection on `main`, the workflow can't push corrections back, so the check must fail the release instead.

## When artifacts are built locally (codesigning etc.)

- **No-race tag mint**: the local script pushes `main` WITHOUT tagging; `gh release create` mints the tag remotely — the tag-triggered fan-out workflow then always fires with the release and assets already published.
- **Preflight, all fail-fast**: required tools present; repo clean AND on `main`; `gh` authed; repo visibility PUBLIC (private repos 404 release assets for brew/site consumers); tag free locally AND on origin (`ls-remote`); notes file exists with no placeholders; signing identity + notary profile present in the keychain.
- Bash gotchas for release scripts: under `pipefail`, never `cmd | grep -q` (grep's early exit SIGPIPEs the writer, exit 141 — capture to a var, grep the var); `codesign -dv` omits Authority lines, only `-dvv` prints them.

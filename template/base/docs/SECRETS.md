# Secrets runbook

The standard (`docs/STANDARDS.md`, "Environment & Configuration") has the rules. This file has the steps. Run them in order: steps 3 and 5 exist because on emberstash a dirty production folder, synced without a check, pushed dev values into Vercel.

## 1. Workspace and folders

- One Infisical workspace per project. `infisical init` writes `.infisical.json`; commit it.
- Environments: `dev` and `prod` (add others only when a destination needs them).
- In each environment, one folder per consumer, and only for consumers the project has:
  - `/api` — the app Vercel project (the API and the web build it serves)
  - `/www` — the marketing site's Vercel project
  - `/ci` — GitHub Actions
  - `/infra` — operator credentials (deploy tokens, DNS keys, prod DB passwords). Never synced.
- Locally, `.envrc` exports the dev environment into the shell (start from `.envrc.example`), one `infisical export --env=dev --path=<folder>` per app folder the local stack runs: `/api`, and `/www` when the project has the marketing site. An export without `--path` reads only the root `/`, which holds nothing, and the CLI has no recursive export. Never export `/ci` (only CI reads it) or `/infra` (fetched at time of use). The shell is shared, so a key in two folders takes the later export's value: give a shared key the same dev value in both, or different names.

## 2. Get values in, check by fingerprint

Add each value in the Infisical dashboard or with `infisical secrets set`, in the folder of the consumer that reads it. Take production values from their source (the provider's dashboard), never from a dev folder or an old `.env` file.

Check a value by its fingerprint, never by printing it:

```sh
infisical secrets get STRIPE_SECRET_KEY --env=prod --path=/api --plain --silent \
  | tr -d '\n' | shasum -a 256 | cut -c1-12
```

Compare that with the fingerprint of the value at its source (for a copied value, `pbpaste | tr -d '\n' | shasum -a 256 | cut -c1-12`). Equal fingerprints mean equal values. `tr -d '\n'` strips the newline the CLI adds and any the copy picked up, so both sides hash the same bytes. A value that really holds newlines (a PEM key) hashes without them on both sides, which still compares. `--plain` prints values only on `secrets get`; the deprecation note in `infisical secrets --help` is about the parent command, not this one (checked on CLI 0.45).

## 3. Clean the folder before any sync exists

A sync pushes the whole folder, so the folder must hold exactly what its consumer reads and nothing else. Before creating a sync:

1. List the folder's keys, without values:

   ```sh
   infisical export --env=prod --path=/api --format=json --silent \
     | jq -r '.[].key' | sort
   ```

   JSON keeps a multi-line value on one line, so no part of a value is printed; cutting dotenv output at `=` would print the lines of a PEM key.

2. Compare with the consumer's manifest: the keys in the app's `src/env.ts`, or the secrets its workflows name (`grep -ho 'secrets\.[A-Z0-9_]*' .github/workflows/*.yml | sort -u`).
3. Delete every extra key. Move operator credentials to `/infra`. Remove anything a platform injects (Marketplace Neon and Blob, `VERCEL_OIDC_TOKEN`).
4. Add every missing key.
5. For a prod folder, fingerprint each value against its source (step 2). A prod value that matches the dev folder's fingerprint is a dev value: replace it.

## 4. Create the sync

One sync per Infisical environment per destination, through the organization's existing app connection (Vercel or GitHub). Infisical environments map to Vercel environments one to one:

| Infisical | Vercel      |
| --------- | ----------- |
| `prod`    | Production  |
| `dev`     | Preview     |
| —         | Development |

Vercel Development gets no sync: local work reads the dev environment through direnv. Since each Infisical environment feeds one Vercel environment, the name below stays unique.

- **Name** `<project>-<surface>-<env>`, where `<env>` is the Infisical environment: `{{PROJECT_NAME}}-api-prod`, `{{PROJECT_NAME}}-api-dev`, `{{PROJECT_NAME}}-www-prod`, `{{PROJECT_NAME}}-ci-prod`.
- **Source**: the environment and folder, for example `prod` and `/api`.
- **Destination**: the Vercel project and its environment (from the table), or the GitHub repository's Actions secrets.
- **Initial sync: overwrite** the destination, so Infisical's values replace whatever was set by hand.
- **Deletion protection on** (Infisical's "Disable Secret Deletion"), so the sync never removes a destination variable it doesn't own, such as the ones a Marketplace integration injects. The cost: removing a key from the folder leaves it in the destination. Delete it there too, by hand, and run the destination check (step 5).
- **Auto-sync on**, so a change in Infisical reaches the destination without anyone remembering to push it.

Then add the sync to the project `AGENTS.md`, under Secrets: name, source folder, destination, environment.

## 5. Verify from the destination, then deploy

Check what the destination holds, not what you meant to send:

1. The sync shows a successful run in Infisical.
2. List the destination's keys and compare them with the folder: `vercel env ls production` (or `preview`) for Vercel, `gh secret list` for GitHub. Repeat this check whenever a key leaves a folder and at each reconciliation, since deletion protection leaves removed keys behind.
3. Any destination key with no Infisical source is either platform-injected (leave it) or hand-set (delete it, or move its value into the folder).
4. Deploy, and confirm the app starts. Its `env.ts` validation is the last check that every key it needs arrived.

## 6. Migrating a repo with `.env` files or hand-set secrets

1. Inventory. `node scripts/env-check.mjs` lists every `.env` key that holds a value. `vercel env ls <environment>` and `gh secret list` list what the destinations hold.
2. Sort each key: which consumer reads it (its folder), whether a platform injects it (leave it out), or nobody reads it (drop it).
3. Put each value into its folder (step 2). Prod values come from their source, not from the dev `.env` file.
4. Delete the `.env` files and every local copy, and switch to `.envrc`. `env-check` must pass. It is strict: a committed `.env.example` with `PORT=3000` fails too. Defaults belong in `env.ts`; public config such as `NEXT_PUBLIC_*` goes in code, `env.ts` or Infisical, not a committed `.env` file.
5. If a value was ever committed, rotate it: git history still has it.
6. Clean each folder (step 3), create its sync (step 4), and verify (step 5). The overwrite replaces hand-set values; delete any remaining destination secret with no Infisical source that the platform didn't inject.

## Moving an existing API from `api.` to `app.`

The standard puts the API at `app.<domain>/api/*`, in the app project. Moving an API off its own host:

- **Same-origin replaces cross-origin.** Delete the CORS config and the cross-origin cookie settings (`SameSite=None`, a shared parent cookie domain, trusted origins for the old host). Don't adjust them; the browser no longer crosses an origin.
- **Update every URL a third party holds**: OAuth callback URLs, webhook targets, cron and uptime URLs, and the app's own `env.ts` values that name the old host.
- **Keep `api.<domain>` alive as a redirect** while any client has the old host baked in: a shipped mobile build, a browser extension, a CLI. Remove it once those are replaced.
- **Remove the separate API Vercel project last**, after its traffic has stopped.

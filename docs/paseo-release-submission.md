# Paseo Registry Submission Automation

Poolside remains a GitHub-source Paseo plugin (`package.json` keeps `"private": true`; there is no npm publishing or npm registry switch). Upstream plugin review and merge stay owned by [`getpaseo/plugins`](https://github.com/getpaseo/plugins).

This repository's GitHub Actions workflow [`.github/workflows/paseo-release-submission.yml`](../.github/workflows/paseo-release-submission.yml) verifies a published stable release and writes a one-click prefilled submission draft link into the Actions Job Summary so the maintainer only clicks **Create** once on GitHub.

## How it works

1. **Triggers & scope**
   - Automatically runs on `release` (`types: [published]`) for non-draft, non-prerelease releases on `plaonn/paseo-poolside`.
   - Allows manual `workflow_dispatch` **dry-run verification** for an already-published stable release tag (for example, re-verifying `v1.0.2` or retrying after a transient upstream outage).
   - Never runs on `pull_request`, `pull_request_target`, `push`, or forks.
2. **Release & reachability pre-check (`scripts/paseo-submission.ts resolve`)**
   - Rejects non-SemVer, prerelease, or injected tag inputs (`^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`).
   - Confirms the source repository is public and the GitHub release is published (`draft: false`, `prerelease: false`, non-empty `published_at`).
   - Resolves `refs/tags/<tag>` (peeling annotated tag objects to their commit SHA), verifies the commit exists and is reachable on the default branch, and confirms `github.sha` matches on `release` events.
3. **Exact-commit build & test verification**
   - Checks out the exact resolved 40-character commit SHA into an isolated `release-checkout` directory with `persist-credentials: false`.
   - Runs `npm ci`, `npm run typecheck`, and `npm test` inside `release-checkout` without exposing `GITHUB_TOKEN`.
4. **Post-test re-verification & upstream fail-safe check (`scripts/paseo-submission.ts prepare`)**
   - Verifies `release-checkout` `HEAD`, `package.json` (`"private": true` and `version === <tag without v>`), and `paseo-plugin.json` (`id: "poolside"`, `name: "Poolside"`).
   - Re-queries `plaonn/paseo-poolside` to confirm the release tag was not concurrently moved, retargeted, or deleted while tests ran.
   - Queries `getpaseo/plugins` read-only via `GET` only:
     - `plugins/plaonn/poolside.json` on `main` (checks whether the commit is already approved or the tag conflicts with an older approved commit).
     - All open issues and open PRs on `getpaseo/plugins` (following cursor `Link` pagination with an origin guard and page cap) to detect duplicate open Poolside submissions or review PRs.
   - Fails closed (`unknown_upstream`, exit code 1, **no link emitted**) if `getpaseo/plugins` cannot be verified cleanly (network error, rate limit, non-200 status, malformed JSON, or truncated pagination).

## Prefilled form and manual step

When all checks pass (`status: ready`), the Actions Job Summary provides:

- The verified release tag and exact 40-character commit SHA.
- A prefilled link to `https://github.com/getpaseo/plugins/issues/new` using template `submit-plugin.yml`, label `submission`, title `Poolside`, and `source=https://github.com/plaonn/paseo-poolside/tree/<exact-40-char-commit>`.
- **Manual Categories selection:** GitHub Issue Forms do not reliably prefill `checkboxes` fields from URL query parameters. After opening the link, verify **Title** (`Poolside`) and **Source** (`https://github.com/plaonn/paseo-poolside/tree/<commit>`), manually check **Sidebar** and **Utils** under **Categories**, and click **Create** once.

## Security model

- Top-level `permissions: {}`; job-level `permissions: { contents: read }` only.
- Uses only `github.token` (`contents: read`) or anonymous public `GET` queries. No PAT, GitHub App credential, `NPM_TOKEN`, or external write token is used or stored.
- All third-party GitHub Actions are pinned to 40-character commit SHAs and checkouts set `persist-credentials: false`.
- Untrusted event/input values are never interpolated into `run:` shell commands.
- The script never sends `POST`, `PUT`, `PATCH`, or `DELETE` requests and never creates issues, PRs, tags, releases, or npm packages.

## Local testing (no network or external writes)

```sh
node --test tests/paseo-submission.test.ts
```

When `node_modules` is installed in the checkout:

```sh
npm run typecheck
npm test
```

## Remaining live verification (not executed locally)

The following end-to-end checks require live GitHub UI / Actions execution and are intentionally not run during local development:

1. Opening the generated prefilled `getpaseo/plugins` issue form URL in a browser to confirm GitHub renders `title=Poolside` and `source=https://github.com/plaonn/paseo-poolside/tree/<sha>` as expected (while manually ticking `Sidebar` and `Utils`).
2. Running the workflow on GitHub Actions for the first real stable published release (or a manual `workflow_dispatch` dry-run against `v1.0.2` after integration to `main`).

# Paseo Registry Submission & Direct Update PR Automation

Poolside remains a GitHub-source Paseo plugin (`package.json` keeps `"private": true`; there is no npm publishing or npm registry switch). Upstream plugin review, `review`/`reviewedAt` updates, and merge stay owned by [`getpaseo/plugins`](https://github.com/getpaseo/plugins).

## Official upstream policies (`getpaseo/plugins:main`)

- **Git updates are manual (`README.md`, `BOTS.md`):** `getpaseo/plugins` does not auto-bump Git plugins. Upstream explicitly accepts either a new manual submission issue or a pull request proposing a new commit in the existing registry record (`plugins/plaonn/poolside.json`).
- **Why direct record-update PR instead of API issue creation:** Creating a GitHub issue with `labels: ["submission"]` via API requires push/triage permission on `getpaseo/plugins`, and `getpaseo/plugins`'s `submit.yml` skips issues without the `submission` label. Proposing a single-file update PR against `plugins/plaonn/poolside.json` from a dedicated public fork (`plaonn/plugins`) works without LLM intervention or upstream push permissions.
- **Schema & review ownership (`REVIEW.md`, `scripts/lib/record.ts`, `scripts/lib/validate-registry.ts`):**
  - `submittedAt` and `publishedAt` must remain unchanged on updates.
  - `reviewedAt` and `review` belong to the upstream reviewer when approving the new artifact (`validate.ts --online --changed` accepts preserving them untouched until review).
  - The automation updates **only** `artifact.commit`, `artifact.tag`, and `repository.commit` in `plugins/plaonn/poolside.json`. It never fabricates a new `review`, `score`, `passed`, `reviewedAt`, or `publishedAt`, and never merges, approves, labels, or deletes branches.

## Workflows & job isolation

### 1. Normal release & nonwriting dry-run (`.github/workflows/paseo-release-submission.yml`)

- **Job 1 (`prepare-submission-draft`):**
  - Runs on `release` (`types: [published]`, non-draft, non-prerelease) and manual `workflow_dispatch` (**strictly nonwriting dry-run**).
  - `permissions: { contents: read }` only; **zero** custom secrets or PATs.
  - Runs `scripts/paseo-submission.ts resolve`, checks out the exact 40-char commit into isolated `release-checkout` (`persist-credentials: false`), runs `npm ci`, `npm run typecheck`, `npm test` without `GITHUB_TOKEN`, then runs `scripts/paseo-submission.ts prepare`.
  - Only the nonwriting dry-run emits the prefilled manual submission link, and only after confirming there is no open or closed submission and no deterministic fork branch. Release and recovery runs withhold it because the write job is still pending.
- **Job 2 (`open-upstream-update-pr`):**
  - Runs **only** on `github.event_name == 'release'` (`published`, non-draft, non-prerelease) when Job 1 finishes with `status == 'ready'`. Never runs on `workflow_dispatch`, `pull_request`, `pull_request_target`, `push`, or forks.
  - Checks out `${{ github.workflow_sha }}` (`persist-credentials: false`), sets up Node.js 24, and executes **only** `node scripts/paseo-submission.ts open-pr` (no `npm install`, no `release-checkout`, no plugin code). For a `release` event that SHA is the tagged commit, which Job 1 has already required to be reachable from the default branch.
  - Injects `PASEO_PLUGINS_PR_TOKEN` solely into that single step's `env:`.

### 2. Separate version-bound manual recovery (`.github/workflows/paseo-release-pr-recovery.yml`)

For an already-published stable release that predates automated PR creation (such as `v1.0.3` at `3aaf431fd738f9c316a31fbe9f52c0f72af69fa4`), use this separate manual operator workflow **only after** approvals and initial setup are complete (no trial release needed):

- Requires explicit version-bound inputs:
  - `release_tag` (e.g. `v1.0.3`)
  - `expected_commit_sha` (exact 40-char SHA)
  - `confirm_open_pr` (`open-pr:<release_tag>`, e.g. `open-pr:v1.0.3`)
- Must be dispatched from `main`: both jobs require `github.ref == 'refs/heads/main'` and the script refuses any other ref before making a network call.
- Uses the same two-job secret/test isolation: Job 1 verifies the exact release, tests, and upstream state without any PAT; Job 2 checks out the dispatch's immutable `workflow_sha` without `npm ci` and opens the single-file update PR.

### 3. One registration write at a time

The write jobs in both workflows share the job-level concurrency group `paseo-registry-registration-write` (`cancel-in-progress: false`), across all tags and recovery. All duplicate checks run inside that job. GitHub keeps at most one pending run per group and may cancel an older pending one; a cancelled job writes nothing, so re-run it through dry-run or recovery.

## Safety & fail-closed guarantees (`scripts/paseo-submission.ts open-pr`)

- **Fixed destination/path & API allowlist:** Hardcoded to source `plaonn/paseo-poolside`, fork `plaonn/plugins`, upstream `getpaseo/plugins:main`, and path `plugins/plaonn/poolside.json`. `GitHubPrWriteClient` enforces `https://api.github.com` same-origin and rejects any HTTP method other than `GET`/`POST`/`PUT` or any write path outside `merge-upstream`, `git/refs`, `contents/plugins/plaonn/poolside.json`, and `pulls`.
- **Deterministic branch (no force-push):** `poolside/update-<tag>-<40-char-sha>`. If the remote branch already exists, fails closed (`blocked_branch_exists`) without force-pushing or deleting it.
- **Exact base & record validation:** Pins `plugins/plaonn/poolside.json` to the exact `getpaseo/plugins:main` commit SHA, verifies same-origin `artifact.remote`/`repository.url`, rejects stale/older tags or already-approved commits, and verifies the JSON diff modifies only `artifact.commit`, `artifact.tag`, and `repository.commit`.
- **Collision guards (before the PAT is used):** Blocks on open submission issues, open Poolside PRs, open/closed/merged/reopened PRs matching the deterministic head branch, upstream PRs referencing the exact commit SHA, and an existing deterministic fork branch.
- **Fork sync:** `merge-upstream` runs only after the compare API proves fork `main` is purely behind the verified base (`status: behind`, `ahead_by: 0`, merge base equal to the fork head). Diverged, ahead, or unprovable states stop with no write.
- **Commit proof before the PR:** branch head, single parent equal to the verified base, exactly one `modified` file with the expected blob SHA, byte-identical content, unchanged upstream record, and unmoved source tag. Otherwise `blocked_commit_unverified` and no PR.
- **PR proof:** success requires the response and a read-only readback to agree on number, URL, `open` status, actor, head ref/SHA/fork, base ref/repository, one commit, and one file with the expected blob. Anything else is `ambiguous_pr_state`.
- **Ambiguity & no blind retries:** Never retries failed or timed-out write calls. On an ambiguous timeout/5xx during `POST /pulls`, lists the exact head once and applies the same PR proof; if that does not identify exactly one matching PR, it fails closed without opening a second one.
- **Manual fallback:** the write job shows the link only when every duplicate check completed cleanly and no write was attempted. After any `POST`/`PUT`, or when a lookup failed, it is withheld; inspect the fork branch and upstream issues/PRs first.
- **Secret hygiene:** Missing `PASEO_PLUGINS_PR_TOKEN` fails closed (`blocked_missing_token`) after read-only checks only, and prints setup steps plus the manual fallback if those checks were clean. Active tokens are checked via `GET /user` for exact `plaonn` identity and strict `X-OAuth-Scopes: public_repo` only (rejects `repo`, `workflow`, `delete_repo`, or other scopes) and are redacted from all outputs and summaries.

## Initial operator setup (required before live PR automation)

1. **Create public fork `plaonn/plugins`:** Fork `getpaseo/plugins` into `plaonn/plugins` (read-only check confirmed `plaonn/plugins` currently returns HTTP 404). Keep `plaonn/plugins:main` clean and un-diverged from `getpaseo/plugins:main`.
2. **Create a classic PAT with `public_repo` scope only:**
   - Select **only** `public_repo`. Do **not** grant `repo` (private repositories), `workflow`, `delete_repo`, `admin:*`, or any other scope.
   - **Security note:** GitHub's classic PAT `public_repo` scope grants write access to **all public repositories** owned by the `plaonn` account (GitHub does not currently support a single-repo classic PAT or cross-owner fork+upstream PR fine-grained PAT cleanly without broad scope). This is why the workflow isolates the token to a single step running audited `main` code with zero `npm install` or plugin execution.
3. **Configure Actions secret:** Save the PAT as repository Actions secret `PASEO_PLUGINS_PR_TOKEN` on `plaonn/paseo-poolside`.

## Direct submission link fallback

Until `plaonn/plugins` and `PASEO_PLUGINS_PR_TOKEN` are set up, or after an automated run stopped before writing, use the link from the write job's summary. If no link is shown there, run the `workflow_dispatch` dry-run: it emits the prefilled `https://github.com/getpaseo/plugins/issues/new` link (`template=submit-plugin.yml`, `labels=submission`, `title=Poolside`, `source=https://github.com/plaonn/paseo-poolside/tree/<exact-40-char-commit>`) only when it finds no earlier submission trace. Do not submit while a release or recovery run is queued or running. Manually tick **Sidebar** and **Utils** under **Categories** before clicking **Create**.

## Local testing (no network or external writes)

```sh
npm run typecheck
npm test
```

## Limits of the in-repository guards

A repository secret is readable by any workflow file that someone with write access dispatches from their own ref, or tags and releases. The `main` and reachability guards prevent accidents, not that actor. Restricting the secret to an Actions environment with a deployment branch/tag rule would be a GitHub-side setting and is not configured by this repository.

## Remaining unverified live behavior

The following require live GitHub setup and execution and are intentionally **not** run during isolated implementation:

1. Creating the `plaonn/plugins` fork and `PASEO_PLUGINS_PR_TOKEN` Actions secret on GitHub.
2. Live GitHub API `merge-upstream`, branch creation, single-file `PUT /contents`, and cross-fork `POST /repos/getpaseo/plugins/pulls` behavior with a real `public_repo` classic PAT.
3. The fork compare with an upstream base SHA, the commit/PR readback fields, and GitHub's concurrency scheduling; all are covered only by synthetic mocks.
4. Live `getpaseo/plugins` `validate.yml` (`node scripts/validate.ts --online --changed`) and `paseo-plugin-review` bot execution against a real PR opened by this workflow.
5. Operator dispatch of `paseo-release-pr-recovery.yml` for `v1.0.3` (or the next live `release` event).

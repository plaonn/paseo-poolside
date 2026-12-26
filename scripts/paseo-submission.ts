import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const DEFAULT_SOURCE_REPO = "plaonn/paseo-poolside";
export const DEFAULT_UPSTREAM_REPO = "getpaseo/plugins";
export const DEFAULT_UPSTREAM_BASE_BRANCH = "main";
export const DEFAULT_FORK_REPO = "plaonn/plugins";
export const DEFAULT_REGISTRY_RECORD_PATH = "plugins/plaonn/poolside.json";
export const DEFAULT_PLUGIN_ID = "poolside";
export const DEFAULT_PLUGIN_REGISTRY_ID = "plaonn/poolside";
export const DEFAULT_PLUGIN_TITLE = "Poolside";
export const DEFAULT_TEMPLATE_NAME = "submit-plugin.yml";
export const DEFAULT_CATEGORIES = ["Sidebar", "Utils"] as const;
export const DEFAULT_API_BASE = "https://api.github.com";
export const DEFAULT_PR_TOKEN_ENV = "PASEO_PLUGINS_PR_TOKEN";
export const TRUSTED_RECOVERY_REF = "refs/heads/main";
export const REQUIRED_PAT_SCOPE = "public_repo";
export const MAX_UPSTREAM_PAGES = 10;
export const MAX_TAG_PEEL_DEPTH = 5;

const STABLE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TEMPLATE_NAME_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const GITHUB_COMMIT_TREE_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tree\/[0-9a-f]{40}$/;

export type WorkflowMode =
  | "release"
  | "workflow_dispatch_dry_run"
  | "manual_recovery"
  | "scheduled_reconcile";

export type SubmissionStatus =
  | "ready"
  | "already_approved"
  | "duplicate_open"
  | "duplicate_closed"
  | "blocked_branch_exists"
  | "blocked_invalid_input"
  | "blocked_untrusted_repository"
  | "blocked_not_stable_release"
  | "blocked_tag_changed"
  | "blocked_unreachable"
  | "blocked_manifest_mismatch"
  | "unknown_upstream";

export type UpdatePrStatus =
  | "pr_created"
  | "ready_to_submit"
  | "skipped_not_latest"
  | "blocked_prior_attempt"
  | "unknown_source"
  | "already_approved"
  | "duplicate_open"
  | "duplicate_closed"
  | "blocked_dry_run_mode"
  | "blocked_invalid_input"
  | "blocked_untrusted_repository"
  | "blocked_not_stable_release"
  | "blocked_tag_changed"
  | "blocked_unreachable"
  | "blocked_missing_token"
  | "blocked_token_identity"
  | "blocked_excessive_token_scope"
  | "blocked_token_permissions"
  | "blocked_fork_missing"
  | "blocked_fork_conflict"
  | "blocked_fork_diverged"
  | "blocked_missing_upstream_record"
  | "blocked_upstream_record_changed"
  | "blocked_stale_release"
  | "blocked_fork_sync_rejected"
  | "blocked_branch_exists"
  | "blocked_commit_unverified"
  | "unknown_upstream"
  | "unknown_fork_state"
  | "ambiguous_write_state"
  | "ambiguous_pr_state";

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  headers: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export type WriteFetchLike = (
  url: string,
  init: {
    method: "GET" | "POST" | "PUT" | "PATCH";
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface ApprovedRecordSummary {
  id: string;
  commit: string;
  tag?: string;
  reviewedAt?: string;
  reviewUrl?: string;
}

export interface DuplicateMatch {
  kind: "issue" | "pull_request";
  number: number;
  title: string;
  url: string;
  matchedBy: string[];
}

export interface ResolvedRelease {
  sourceRepo: string;
  tag: string;
  version: string;
  commitSha: string;
  defaultBranch: string;
  publishedAt: string;
  releaseUrl: string;
  commitSourceUrl: string;
  tagSourceUrl: string;
  tagObjectType: "commit" | "tag";
}

export interface ResolveReleaseResult {
  ok: boolean;
  status:
    | "resolved"
    | "blocked_invalid_input"
    | "blocked_untrusted_repository"
    | "blocked_not_stable_release"
    | "blocked_tag_changed"
    | "blocked_unreachable";
  reason: string;
  resolved?: ResolvedRelease;
}

export interface SubmissionPreparationResult {
  status: SubmissionStatus;
  mode: WorkflowMode;
  exitCode: 0 | 1;
  reason: string;
  resolved?: ResolvedRelease;
  approvedRecord?: ApprovedRecordSummary | null;
  duplicates?: DuplicateMatch[];
  submissionUrl?: string;
  prefill?: {
    title: string;
    source: string;
    template: string;
    labels: string[];
    manualCategories: readonly string[];
  };
}

export interface UpdatePrResult {
  status: UpdatePrStatus;
  mode: WorkflowMode;
  exitCode: 0 | 1;
  reason: string;
  resolved?: ResolvedRelease;
  upstreamBaseSha?: string;
  forkRepo?: string;
  branchName?: string;
  updatedCommitSha?: string;
  previousCommit?: string;
  previousTag?: string;
  pullRequest?: {
    number: number;
    url: string;
    title: string;
    head: string;
    base: string;
    recoveredByReadback?: boolean;
  };
  duplicates?: DuplicateMatch[];
  fallbackSubmissionUrl?: string;
  setupInstructions?: string[];
  prBody?: string;
}

export function compareStableVersions(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(v);
    if (!match) {
      throw new Error(`Invalid stable SemVer version: ${sanitizeForDisplay(v)}`);
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

export function buildUpdateBranchName(tag: string, commitSha: string): string {
  const tagCheck = validateStableTag(tag);
  if (!tagCheck.ok) throw new Error(tagCheck.reason);
  const shaCheck = validateCommitSha(commitSha);
  if (!shaCheck.ok) throw new Error(shaCheck.reason);
  return `poolside/update-${tagCheck.tag}-${shaCheck.sha}`;
}

export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[],
): string {
  let output = text;
  for (const rawSecret of secrets) {
    if (!rawSecret) continue;
    const trimmed = rawSecret.trim();
    if (trimmed.length < 4) continue;
    const variants = new Set<string>([
      trimmed,
      encodeURIComponent(trimmed),
      Buffer.from(trimmed, "utf8").toString("base64"),
    ]);
    for (const variant of variants) {
      if (variant.length >= 4 && output.includes(variant)) {
        output = output.split(variant).join("[REDACTED]");
      }
    }
  }
  return output;
}

export function validateOAuthScopesHeader(
  headerValue: string | null,
): { ok: true; scopes: string[] } | { ok: false; reason: string } {
  if (headerValue === null) {
    return {
      ok: false,
      reason: `GitHub API did not return an X-OAuth-Scopes header; refusing write because classic PAT "${REQUIRED_PAT_SCOPE}"-only scope cannot be verified.`,
    };
  }
  const scopes = headerValue
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (scopes.length === 0) {
    return {
      ok: false,
      reason: `PAT has no OAuth scopes; classic PAT with "${REQUIRED_PAT_SCOPE}" scope only is required.`,
    };
  }
  const extraScopes = scopes.filter((s) => s !== REQUIRED_PAT_SCOPE);
  if (extraScopes.length > 0) {
    return {
      ok: false,
      reason: `PAT carries disallowed scope(s) (${extraScopes.join(", ")}); only classic PAT "${REQUIRED_PAT_SCOPE}" scope is permitted (no private or broader scopes).`,
    };
  }
  if (!scopes.includes(REQUIRED_PAT_SCOPE)) {
    return {
      ok: false,
      reason: `PAT is missing required "${REQUIRED_PAT_SCOPE}" scope.`,
    };
  }
  return { ok: true, scopes };
}

function collectJsonDiffPaths(
  before: unknown,
  after: unknown,
  prefix = "",
  out: string[] = [],
): string[] {
  if (Object.is(before, after)) return out;
  if (
    typeof before !== "object" ||
    before === null ||
    typeof after !== "object" ||
    after === null ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    out.push(prefix || "<root>");
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const maxLen = Math.max(before.length, after.length);
    for (let i = 0; i < maxLen; i += 1) {
      collectJsonDiffPaths(before[i], after[i], `${prefix}[${i}]`, out);
    }
    return out;
  }
  const aObj = before as Record<string, unknown>;
  const bObj = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(aObj), ...Object.keys(bObj)]);
  for (const key of keys) {
    const childPath = prefix ? `${prefix}.${key}` : key;
    if (!(key in aObj) || !(key in bObj)) {
      out.push(childPath);
    } else {
      collectJsonDiffPaths(aObj[key], bObj[key], childPath, out);
    }
  }
  return out;
}

export function buildUpdatedRegistryRecord(
  rawJsonText: string,
  options: {
    expectedRegistryId?: string;
    expectedSourceRepo?: string;
    tag: string;
    commitSha: string;
  },
):
  | {
      ok: true;
      updatedJson: string;
      previousCommit: string;
      previousTag?: string;
      categories: string[];
      changedPaths: string[];
    }
  | {
      ok: false;
      status:
        | "already_approved"
        | "blocked_tag_changed"
        | "blocked_stale_release"
        | "blocked_upstream_record_changed";
      reason: string;
      previousCommit?: string;
      previousTag?: string;
    } {
  const expectedRegistryId = options.expectedRegistryId ?? DEFAULT_PLUGIN_REGISTRY_ID;
  const expectedSourceRepo = options.expectedSourceRepo ?? DEFAULT_SOURCE_REPO;
  const tagCheck = validateStableTag(options.tag);
  if (!tagCheck.ok) {
    return { ok: false, status: "blocked_upstream_record_changed", reason: tagCheck.reason };
  }
  const shaCheck = validateCommitSha(options.commitSha);
  if (!shaCheck.ok) {
    return { ok: false, status: "blocked_upstream_record_changed", reason: shaCheck.reason };
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(rawJsonText);
  } catch {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record is not valid JSON.",
    };
  }
  if (!parsedUnknown || typeof parsedUnknown !== "object" || Array.isArray(parsedUnknown)) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record is not a JSON object.",
    };
  }
  const record = parsedUnknown as Record<string, unknown>;

  if (record.id !== expectedRegistryId) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: `Upstream registry record id (${sanitizeForDisplay(String(record.id ?? ""))}) does not match "${expectedRegistryId}".`,
    };
  }

  const expectedRemote = `https://github.com/${expectedSourceRepo}.git`;
  const expectedRepoUrl = `https://github.com/${expectedSourceRepo}`;

  const artifact = record.artifact;
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record is missing an artifact object.",
    };
  }
  const artifactObj = artifact as Record<string, unknown>;
  if (artifactObj.kind !== "git") {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: `Upstream registry record artifact.kind is "${sanitizeForDisplay(String(artifactObj.kind ?? ""))}", expected "git".`,
    };
  }
  if (artifactObj.remote !== expectedRemote) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: `Upstream registry record artifact.remote (${sanitizeForDisplay(String(artifactObj.remote ?? ""))}) does not match "${expectedRemote}".`,
    };
  }
  if (typeof artifactObj.commit !== "string" || !COMMIT_SHA_RE.test(artifactObj.commit)) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record artifact.commit is not a valid 40-character SHA.",
    };
  }
  const previousCommit = artifactObj.commit;
  const previousTag =
    typeof artifactObj.tag === "string" && artifactObj.tag.length > 0
      ? artifactObj.tag
      : undefined;

  const repository = record.repository;
  if (!repository || typeof repository !== "object" || Array.isArray(repository)) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record is missing a repository object.",
    };
  }
  const repoObj = repository as Record<string, unknown>;
  if (repoObj.url !== expectedRepoUrl) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: `Upstream registry record repository.url (${sanitizeForDisplay(String(repoObj.url ?? ""))}) does not match "${expectedRepoUrl}".`,
    };
  }
  if (typeof repoObj.commit !== "string" || repoObj.commit !== previousCommit) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record repository.commit is missing or diverges from artifact.commit.",
    };
  }

  if (
    !Array.isArray(record.categories) ||
    record.categories.length === 0 ||
    !record.categories.every((c) => typeof c === "string" && c.trim().length > 0)
  ) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: "Upstream registry record categories must be a non-empty string array.",
    };
  }
  const categories = [...(record.categories as string[])];

  for (const dateKey of ["submittedAt", "publishedAt", "reviewedAt"] as const) {
    if (typeof record[dateKey] !== "string" || !record[dateKey].trim()) {
      return {
        ok: false,
        status: "blocked_upstream_record_changed",
        reason: `Upstream registry record is missing required timestamp "${dateKey}".`,
      };
    }
  }

  if (previousCommit === shaCheck.sha) {
    return {
      ok: false,
      status: "already_approved",
      reason: `Commit ${shaCheck.sha} is already approved in upstream ${expectedRegistryId}${previousTag ? ` (${previousTag})` : ""}.`,
      previousCommit,
      previousTag,
    };
  }

  if (previousTag !== undefined) {
    if (previousTag === tagCheck.tag) {
      return {
        ok: false,
        status: "blocked_tag_changed",
        reason: `Tag ${tagCheck.tag} is already approved upstream at a different commit (${previousCommit} vs ${shaCheck.sha}).`,
        previousCommit,
        previousTag,
      };
    }
    const prevTagCheck = validateStableTag(previousTag);
    if (!prevTagCheck.ok) {
      return {
        ok: false,
        status: "blocked_upstream_record_changed",
        reason: `Upstream registry record artifact.tag ("${sanitizeForDisplay(previousTag)}") is not a strict stable SemVer tag; refusing automatic version comparison.`,
        previousCommit,
        previousTag,
      };
    }
    if (compareStableVersions(tagCheck.version, prevTagCheck.version) <= 0) {
      return {
        ok: false,
        status: "blocked_stale_release",
        reason: `Release tag ${tagCheck.tag} is not newer than currently approved upstream tag ${previousTag} (${previousCommit}).`,
        previousCommit,
        previousTag,
      };
    }
  }

  const nextArtifact: Record<string, unknown> = {
    ...artifactObj,
    commit: shaCheck.sha,
    tag: tagCheck.tag,
  };
  const nextRepository: Record<string, unknown> = {
    ...repoObj,
    commit: shaCheck.sha,
  };
  // Preserve every other field (id, categories, submittedAt, submittedBy, publishedAt, reviewedAt, review, listing, etc.) verbatim.
  const nextRecord: Record<string, unknown> = {
    ...record,
    artifact: nextArtifact,
    repository: nextRepository,
  };

  const allowedChanged = new Set(["artifact.commit", "artifact.tag", "repository.commit"]);
  const changedPaths = collectJsonDiffPaths(record, nextRecord).sort();
  if (
    changedPaths.length === 0 ||
    changedPaths.some((p) => !allowedChanged.has(p)) ||
    !changedPaths.includes("artifact.commit") ||
    !changedPaths.includes("artifact.tag") ||
    !changedPaths.includes("repository.commit")
  ) {
    return {
      ok: false,
      status: "blocked_upstream_record_changed",
      reason: `Refused update: unexpected diff paths (${changedPaths.join(", ") || "none"}).`,
      previousCommit,
      previousTag,
    };
  }

  const updatedJson = `${JSON.stringify(nextRecord, null, 2)}\n`;
  return {
    ok: true,
    updatedJson,
    previousCommit,
    previousTag,
    categories,
    changedPaths,
  };
}

export function buildUpdatePullRequestBody(options: {
  registryId?: string;
  recordPath?: string;
  sourceRepo?: string;
  tag: string;
  commitSha: string;
  previousCommit: string;
  previousTag?: string;
  categories: readonly string[];
  mode: WorkflowMode;
}): string {
  const registryId = options.registryId ?? DEFAULT_PLUGIN_REGISTRY_ID;
  const recordPath = options.recordPath ?? DEFAULT_REGISTRY_RECORD_PATH;
  const sourceRepo = options.sourceRepo ?? DEFAULT_SOURCE_REPO;
  const fromLabel = options.previousTag
    ? `\`${options.previousTag}\` (\`${options.previousCommit}\`)`
    : `\`${options.previousCommit}\``;
  const triggerLine =
    options.mode === "manual_recovery"
      ? "Opened by the maintainer's version-bound manual recovery workflow in `plaonn/paseo-poolside` after verifying the published stable release."
      : options.mode === "scheduled_reconcile"
        ? "Opened automatically by the maintainer's scheduled reconciliation in `plaonn/paseo-poolside` for the latest published stable release after verification passed (`npm run typecheck`, `npm test`)."
        : "Opened automatically by the maintainer's release workflow in `plaonn/paseo-poolside` after published stable release verification passed (`npm run typecheck`, `npm test`).";

  return [
    `Proposes updating the existing Git plugin pin for \`${registryId}\` from ${fromLabel} to \`${options.tag}\` (\`${options.commitSha}\`).`,
    "",
    "### Release details",
    "",
    `- **Plugin ID:** \`${registryId}\``,
    `- **Previous pinned commit:** \`${options.previousCommit}\`${options.previousTag ? ` (\`${options.previousTag}\`)` : ""}`,
    `- **Proposed release tag:** \`${options.tag}\` (https://github.com/${sourceRepo}/releases/tag/${options.tag})`,
    `- **Proposed exact commit:** \`${options.commitSha}\` (https://github.com/${sourceRepo}/tree/${options.commitSha})`,
    `- **Source diff:** https://github.com/${sourceRepo}/compare/${options.previousCommit}...${options.commitSha}`,
    `- **Preserved categories:** ${options.categories.map((c) => `\`${c}\``).join(", ")}`,
    "",
    "### Scope & review ownership",
    "",
    `- Only \`${recordPath}\` is modified (\`artifact.commit\`, \`artifact.tag\`, and \`repository.commit\`).`,
    "- All other fields—including `categories`, `submittedAt`, `submittedBy`, `publishedAt`, and the existing `reviewedAt` and `review` metadata from the previously approved version—are left untouched.",
    "- This PR is a maintainer update proposal, **not** an upstream review or approval. Upstream review, updating `review` / `reviewedAt`, and merge belong exclusively to the `getpaseo/plugins` reviewer under `REVIEW.md`.",
    "",
    `> ${triggerLine} Submitted for @plaonn.`,
    "",
  ].join("\n");
}

export function validateStableTag(
  rawTag: string,
): { ok: true; tag: string; version: string } | { ok: false; reason: string } {
  const tag = rawTag.trim();
  if (!tag || tag !== rawTag) {
    return { ok: false, reason: "Release tag must not be empty or contain surrounding whitespace." };
  }
  const match = STABLE_TAG_RE.exec(tag);
  if (!match) {
    return {
      ok: false,
      reason: `Release tag "${sanitizeForDisplay(tag)}" is not a strict stable SemVer tag (expected vMAJOR.MINOR.PATCH with no prerelease or ref syntax).`,
    };
  }
  return { ok: true, tag, version: `${match[1]}.${match[2]}.${match[3]}` };
}

export function validateCommitSha(
  rawSha: string,
): { ok: true; sha: string } | { ok: false; reason: string } {
  if (!COMMIT_SHA_RE.test(rawSha)) {
    return {
      ok: false,
      reason: `Commit SHA "${sanitizeForDisplay(rawSha)}" is not a valid lowercase 40-character hexadecimal Git SHA.`,
    };
  }
  return { ok: true, sha: rawSha };
}

export function validateRepoSlug(
  rawRepo: string,
): { ok: true; owner: string; name: string; full: string } | { ok: false; reason: string } {
  if (!REPO_SLUG_RE.test(rawRepo)) {
    return {
      ok: false,
      reason: `Repository "${sanitizeForDisplay(rawRepo)}" is not a valid owner/repo slug.`,
    };
  }
  const [owner, name] = rawRepo.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    return {
      ok: false,
      reason: `Repository "${sanitizeForDisplay(rawRepo)}" contains invalid path segments.`,
    };
  }
  return { ok: true, owner, name, full: `${owner}/${name}` };
}

export function sanitizeForDisplay(value: string, maxLen = 120): string {
  const cleaned = value.replace(/[\x00-\x1f\x7f`<>[\]\r\n]+/g, " ").trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function buildSourceUrls(
  sourceRepo: string,
  tag: string,
  commitSha: string,
): { commitSourceUrl: string; tagSourceUrl: string } {
  const repoCheck = validateRepoSlug(sourceRepo);
  if (!repoCheck.ok) throw new Error(repoCheck.reason);
  const tagCheck = validateStableTag(tag);
  if (!tagCheck.ok) throw new Error(tagCheck.reason);
  const shaCheck = validateCommitSha(commitSha);
  if (!shaCheck.ok) throw new Error(shaCheck.reason);

  return {
    commitSourceUrl: `https://github.com/${repoCheck.full}/tree/${shaCheck.sha}`,
    tagSourceUrl: `https://github.com/${repoCheck.full}/tree/${tagCheck.tag}`,
  };
}

export function buildSubmissionIssueUrl(options: {
  upstreamRepo?: string;
  template?: string;
  labels?: string[];
  title?: string;
  sourceUrl: string;
}): string {
  const upstreamRepo = options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO;
  const repoCheck = validateRepoSlug(upstreamRepo);
  if (!repoCheck.ok) throw new Error(repoCheck.reason);

  const template = options.template ?? DEFAULT_TEMPLATE_NAME;
  if (!TEMPLATE_NAME_RE.test(template)) {
    throw new Error(`Invalid issue template name: ${sanitizeForDisplay(template)}`);
  }

  const title = options.title ?? DEFAULT_PLUGIN_TITLE;
  if (!title || /[\x00-\x1f\x7f\r\n]/.test(title)) {
    throw new Error("Submission issue title must be a non-empty single-line string.");
  }

  if (!GITHUB_COMMIT_TREE_URL_RE.test(options.sourceUrl)) {
    throw new Error(
      `Submission source URL must pin an exact 40-character GitHub commit tree URL: ${sanitizeForDisplay(options.sourceUrl)}`,
    );
  }

  const labels = options.labels ?? ["submission"];
  for (const label of labels) {
    if (!/^[A-Za-z0-9_.-]+$/.test(label)) {
      throw new Error(`Invalid issue label: ${sanitizeForDisplay(label)}`);
    }
  }

  const url = new URL(`https://github.com/${repoCheck.full}/issues/new`);
  url.searchParams.set("template", template);
  if (labels.length > 0) {
    url.searchParams.set("labels", labels.join(","));
  }
  url.searchParams.set("title", title);
  url.searchParams.set("source", options.sourceUrl);
  return url.toString();
}

export function parseNextLinkUrl(linkHeader: string | null, allowedOrigin: string): {
  nextUrl: string | null;
  error?: string;
} {
  if (!linkHeader) return { nextUrl: null };
  const segments = linkHeader.split(",");
  for (const segment of segments) {
    const match = /^\s*<([^>]+)>\s*;\s*(.+)$/.exec(segment);
    if (!match) continue;
    const rawUrl = match[1].trim();
    const params = match[2];
    if (!/(?:^|;)\s*rel="?next"?(?:\s*;|$)/i.test(params)) continue;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { nextUrl: null, error: "Upstream Link header contained a malformed next URL." };
    }
    if (parsed.origin !== allowedOrigin || parsed.protocol !== "https:") {
      return {
        nextUrl: null,
        error: `Upstream Link header next URL origin "${parsed.origin}" did not match allowed API origin "${allowedOrigin}".`,
      };
    }
    return { nextUrl: parsed.toString() };
  }
  return { nextUrl: null };
}

interface HttpJsonResult<T> {
  ok: true;
  status: number;
  data: T;
  headers: FetchResponseLike["headers"];
}

interface HttpErrorResult {
  ok: false;
  status: number;
  kind: "not_found" | "http_error" | "network_error" | "malformed_json" | "invalid_url";
  reason: string;
}

export class GitHubReadOnlyClient {
  private readonly apiBaseUrl: URL;
  private readonly token?: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options?: {
    apiBase?: string;
    token?: string;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  }) {
    const apiBase = options?.apiBase ?? DEFAULT_API_BASE;
    this.apiBaseUrl = new URL(apiBase);
    if (this.apiBaseUrl.protocol !== "https:") {
      throw new Error(`GitHub API base URL must use https: ${sanitizeForDisplay(apiBase)}`);
    }
    this.token = options?.token?.trim() || undefined;
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) => fetch(url, init) as Promise<FetchResponseLike>);
    this.timeoutMs = options?.timeoutMs ?? 15_000;
  }

  get origin(): string {
    return this.apiBaseUrl.origin;
  }

  async getJson<T>(pathOrUrl: string): Promise<HttpJsonResult<T> | HttpErrorResult> {
    let targetUrl: URL;
    try {
      targetUrl = pathOrUrl.startsWith("https://")
        ? new URL(pathOrUrl)
        : new URL(pathOrUrl, this.apiBaseUrl);
    } catch {
      return {
        ok: false,
        status: 0,
        kind: "invalid_url",
        reason: "Constructed GitHub API URL was invalid.",
      };
    }

    if (targetUrl.origin !== this.apiBaseUrl.origin || targetUrl.protocol !== "https:") {
      return {
        ok: false,
        status: 0,
        kind: "invalid_url",
        reason: `Refused request outside allowed GitHub API origin ${this.apiBaseUrl.origin}.`,
      };
    }

    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "paseo-poolside-release-submission",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    // Not unref'd: on Node 22.13 an unref'd timer does not keep the loop alive while
    // fetch is pending, so a stuck request could drain the loop instead of failing
    // as network_error. The timer is cleared in finally.

    let response: FetchResponseLike;
    let rawText: string;
    try {
      response = await this.fetchImpl(targetUrl.toString(), {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (response.status === 404) {
        return {
          ok: false,
          status: 404,
          kind: "not_found",
          reason: `GitHub API returned 404 for ${targetUrl.pathname}.`,
        };
      }

      if (!response.ok) {
        const remaining = response.headers.get("x-ratelimit-remaining");
        const rateHint =
          remaining === "0" || response.status === 429 ? " (rate limited)" : "";
        return {
          ok: false,
          status: response.status,
          kind: "http_error",
          reason: `GitHub API returned HTTP ${response.status}${rateHint} for ${targetUrl.pathname}.`,
        };
      }

      rawText = await response.text();
    } catch (error) {
      const message = timedOut
        ? `Request timed out after ${this.timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error);
      return {
        ok: false,
        status: 0,
        kind: "network_error",
        reason: `Network request failed for ${targetUrl.pathname}: ${sanitizeForDisplay(message)}`,
      };
    } finally {
      clearTimeout(timer);
    }

    try {
      const data = JSON.parse(rawText) as T;
      return { ok: true, status: response.status, data, headers: response.headers };
    } catch {
      return {
        ok: false,
        status: response.status,
        kind: "malformed_json",
        reason: `GitHub API returned malformed JSON for ${targetUrl.pathname}.`,
      };
    }
  }

  async getPaginatedArray<T>(
    initialPath: string,
    maxPages = MAX_UPSTREAM_PAGES,
  ): Promise<{ ok: true; items: T[] } | { ok: false; reason: string; notFound?: boolean }> {
    const items: T[] = [];
    let currentTarget: string | null = initialPath;
    let pages = 0;

    while (currentTarget !== null) {
      pages += 1;
      if (pages > maxPages) {
        return {
          ok: false,
          reason: `Upstream pagination exceeded safe page cap (${maxPages} pages) for ${initialPath}; refusing incomplete duplicate check.`,
        };
      }

      const res = await this.getJson<unknown>(currentTarget);
      if (!res.ok) {
        return { ok: false, reason: res.reason, notFound: res.kind === "not_found" && pages === 1 };
      }
      if (!Array.isArray(res.data)) {
        return {
          ok: false,
          reason: `Expected JSON array from ${initialPath}, got ${typeof res.data}.`,
        };
      }
      items.push(...(res.data as T[]));

      const next = parseNextLinkUrl(res.headers.get("link"), this.origin);
      if (next.error) {
        return { ok: false, reason: next.error };
      }
      currentTarget = next.nextUrl;
    }

    return { ok: true, items };
  }
}

interface WriteHttpErrorResult {
  ok: false;
  status: number;
  kind:
    | "not_found"
    | "http_error"
    | "network_error"
    | "malformed_json"
    | "invalid_url"
    | "disallowed_write";
  reason: string;
  timedOut?: boolean;
  ambiguous: boolean;
}

export class GitHubPrWriteClient {
  private readonly apiBaseUrl: URL;
  private readonly token: string;
  private readonly fetchImpl: WriteFetchLike;
  private readonly timeoutMs: number;
  private readonly allowedPostPaths: ReadonlySet<string>;
  private readonly allowedPutPaths: ReadonlySet<string>;
  private readonly forkMainPatch?: { path: string; sha: string };

  constructor(options: {
    token: string;
    forkRepo: string;
    upstreamRepo: string;
    recordPath: string;
    /** Verified upstream main SHA; the only value fork main may be moved to. */
    verifiedBaseSha?: string;
    apiBase?: string;
    fetchImpl?: WriteFetchLike;
    timeoutMs?: number;
  }) {
    const trimmedToken = options.token.trim();
    if (!trimmedToken) {
      throw new Error("GitHubPrWriteClient requires a non-empty token.");
    }
    const forkCheck = validateRepoSlug(options.forkRepo);
    if (!forkCheck.ok) throw new Error(forkCheck.reason);
    const upstreamCheck = validateRepoSlug(options.upstreamRepo);
    if (!upstreamCheck.ok) throw new Error(upstreamCheck.reason);
    if (options.recordPath !== DEFAULT_REGISTRY_RECORD_PATH) {
      throw new Error(
        `Refused unexpected write path "${sanitizeForDisplay(options.recordPath)}"; only "${DEFAULT_REGISTRY_RECORD_PATH}" is allowed.`,
      );
    }
    const apiBase = options.apiBase ?? DEFAULT_API_BASE;
    this.apiBaseUrl = new URL(apiBase);
    if (this.apiBaseUrl.protocol !== "https:") {
      throw new Error(`GitHub API base URL must use https: ${sanitizeForDisplay(apiBase)}`);
    }
    this.token = trimmedToken;
    this.fetchImpl =
      options.fetchImpl ??
      ((url, init) => fetch(url, init) as Promise<FetchResponseLike>);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    if (options.verifiedBaseSha !== undefined) {
      const shaCheck = validateCommitSha(options.verifiedBaseSha);
      if (!shaCheck.ok) throw new Error(shaCheck.reason);
      // Only the dedicated fork can ever have a branch updated, whatever was configured.
      if (forkCheck.full === DEFAULT_FORK_REPO && forkCheck.full !== upstreamCheck.full) {
        this.forkMainPatch = {
          path: `/repos/${DEFAULT_FORK_REPO}/git/refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
          sha: shaCheck.sha,
        };
      }
    }
    this.allowedPostPaths = new Set([
      `/repos/${forkCheck.full}/git/refs`,
      `/repos/${upstreamCheck.full}/pulls`,
    ]);
    this.allowedPutPaths = new Set([
      `/repos/${forkCheck.full}/contents/${options.recordPath}`,
    ]);
  }

  get origin(): string {
    return this.apiBaseUrl.origin;
  }

  private redact(text: string): string {
    return redactSecrets(text, [this.token]);
  }

  async requestJson<T>(
    method: "GET" | "POST" | "PUT" | "PATCH",
    pathOrUrl: string,
    body?: Record<string, unknown>,
  ): Promise<HttpJsonResult<T> | WriteHttpErrorResult> {
    if (method !== "GET" && method !== "POST" && method !== "PUT" && method !== "PATCH") {
      return {
        ok: false,
        status: 0,
        kind: "disallowed_write",
        reason: `Disallowed HTTP method "${sanitizeForDisplay(String(method))}".`,
        ambiguous: false,
      };
    }

    let targetUrl: URL;
    try {
      targetUrl = pathOrUrl.startsWith("https://")
        ? new URL(pathOrUrl)
        : new URL(pathOrUrl, this.apiBaseUrl);
    } catch {
      return {
        ok: false,
        status: 0,
        kind: "invalid_url",
        reason: "Constructed GitHub API URL was invalid.",
        ambiguous: false,
      };
    }

    if (targetUrl.origin !== this.apiBaseUrl.origin || targetUrl.protocol !== "https:") {
      return {
        ok: false,
        status: 0,
        kind: "invalid_url",
        reason: `Refused request outside allowed GitHub API origin ${this.apiBaseUrl.origin}.`,
        ambiguous: false,
      };
    }

    if (method === "POST") {
      if (targetUrl.search || !this.allowedPostPaths.has(targetUrl.pathname)) {
        return {
          ok: false,
          status: 0,
          kind: "disallowed_write",
          reason: `Refused POST to non-allowlisted path ${targetUrl.pathname}.`,
          ambiguous: false,
        };
      }
    } else if (method === "PUT") {
      if (targetUrl.search || !this.allowedPutPaths.has(targetUrl.pathname)) {
        return {
          ok: false,
          status: 0,
          kind: "disallowed_write",
          reason: `Refused PUT to non-allowlisted path ${targetUrl.pathname}.`,
          ambiguous: false,
        };
      }
    } else if (method === "PATCH") {
      const patch = this.forkMainPatch;
      if (
        !patch ||
        targetUrl.search ||
        targetUrl.pathname !== patch.path ||
        !body ||
        Object.keys(body).sort().join(",") !== "force,sha" ||
        body.sha !== patch.sha ||
        body.force !== false
      ) {
        return {
          ok: false,
          status: 0,
          kind: "disallowed_write",
          reason: `Refused PATCH to ${targetUrl.pathname}; only a non-force update of the dedicated fork main to the verified SHA is allowed.`,
          ambiguous: false,
        };
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "paseo-poolside-release-submission",
      Authorization: `Bearer ${this.token}`,
    };
    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      // A PATCH sends the validated values themselves, never the caller's object.
      serializedBody = JSON.stringify(
        method === "PATCH" ? { sha: this.forkMainPatch?.sha, force: false } : body,
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    // Not unref'd: on Node 22.13 an unref'd timer does not keep the loop alive while
    // fetch is pending, so a stuck request could drain the loop instead of failing
    // as network_error. The timer is cleared in finally.

    let response: FetchResponseLike;
    let rawText: string;
    try {
      response = await this.fetchImpl(targetUrl.toString(), {
        method,
        headers,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        signal: controller.signal,
      });

      if (response.status === 404) {
        return {
          ok: false,
          status: 404,
          kind: "not_found",
          reason: this.redact(`GitHub API returned 404 for ${targetUrl.pathname}.`),
          ambiguous: false,
        };
      }

      if (!response.ok) {
        const remaining = response.headers.get("x-ratelimit-remaining");
        const rateHint =
          remaining === "0" || response.status === 429 ? " (rate limited)" : "";
        return {
          ok: false,
          status: response.status,
          kind: "http_error",
          reason: this.redact(
            `GitHub API returned HTTP ${response.status}${rateHint} for ${method} ${targetUrl.pathname}.`,
          ),
          ambiguous: response.status >= 500 || response.status === 408,
        };
      }

      rawText = await response.text();
    } catch (error) {
      const message = timedOut
        ? `Request timed out after ${this.timeoutMs}ms`
        : error instanceof Error
          ? error.message
          : String(error);
      return {
        ok: false,
        status: 0,
        kind: "network_error",
        reason: this.redact(
          `Network request failed for ${method} ${targetUrl.pathname}: ${sanitizeForDisplay(message)}`,
        ),
        timedOut,
        ambiguous: true,
      };
    } finally {
      clearTimeout(timer);
    }

    try {
      const data = JSON.parse(rawText) as T;
      return { ok: true, status: response.status, data, headers: response.headers };
    } catch {
      return {
        ok: false,
        status: response.status,
        kind: "malformed_json",
        reason: this.redact(
          `GitHub API returned malformed JSON for ${method} ${targetUrl.pathname}.`,
        ),
        ambiguous: method !== "GET",
      };
    }
  }

  getJson<T>(pathOrUrl: string): Promise<HttpJsonResult<T> | WriteHttpErrorResult> {
    return this.requestJson<T>("GET", pathOrUrl);
  }

  postJson<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<HttpJsonResult<T> | WriteHttpErrorResult> {
    return this.requestJson<T>("POST", path, body);
  }

  putJson<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<HttpJsonResult<T> | WriteHttpErrorResult> {
    return this.requestJson<T>("PUT", path, body);
  }

  patchJson<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<HttpJsonResult<T> | WriteHttpErrorResult> {
    return this.requestJson<T>("PATCH", path, body);
  }

  async getPaginatedArray<T>(
    initialPath: string,
    maxPages = MAX_UPSTREAM_PAGES,
  ): Promise<{ ok: true; items: T[] } | { ok: false; reason: string }> {
    const items: T[] = [];
    let currentTarget: string | null = initialPath;
    let pages = 0;

    while (currentTarget !== null) {
      pages += 1;
      if (pages > maxPages) {
        return {
          ok: false,
          reason: `Pagination exceeded safe page cap (${maxPages} pages) for ${initialPath}; refusing incomplete check.`,
        };
      }

      const res = await this.getJson<unknown>(currentTarget);
      if (!res.ok) {
        return { ok: false, reason: res.reason };
      }
      if (!Array.isArray(res.data)) {
        return {
          ok: false,
          reason: `Expected JSON array from ${initialPath}, got ${typeof res.data}.`,
        };
      }
      items.push(...(res.data as T[]));

      const next = parseNextLinkUrl(res.headers.get("link"), this.origin);
      if (next.error) {
        return { ok: false, reason: next.error };
      }
      currentTarget = next.nextUrl;
    }

    return { ok: true, items };
  }
}

export async function resolveStableRelease(options: {
  client: GitHubReadOnlyClient;
  sourceRepo: string;
  expectedSourceRepo?: string;
  tag: string;
  eventName?: string;
  eventRef?: string;
  eventSha?: string;
  expectedCommit?: string;
}): Promise<ResolveReleaseResult> {
  const expectedSourceRepo = options.expectedSourceRepo ?? DEFAULT_SOURCE_REPO;
  const repoCheck = validateRepoSlug(options.sourceRepo);
  if (!repoCheck.ok) {
    return { ok: false, status: "blocked_invalid_input", reason: repoCheck.reason };
  }
  if (repoCheck.full.toLowerCase() !== expectedSourceRepo.toLowerCase()) {
    return {
      ok: false,
      status: "blocked_untrusted_repository",
      reason: `Repository "${repoCheck.full}" does not match canonical repository "${expectedSourceRepo}" (forks are blocked).`,
    };
  }

  const tagCheck = validateStableTag(options.tag);
  if (!tagCheck.ok) {
    return { ok: false, status: "blocked_not_stable_release", reason: tagCheck.reason };
  }

  if (options.expectedCommit !== undefined) {
    const expectedShaCheck = validateCommitSha(options.expectedCommit);
    if (!expectedShaCheck.ok) {
      return { ok: false, status: "blocked_invalid_input", reason: expectedShaCheck.reason };
    }
  }

  if (options.eventName === "release") {
    if (options.eventRef && options.eventRef !== `refs/tags/${tagCheck.tag}`) {
      return {
        ok: false,
        status: "blocked_tag_changed",
        reason: `Release event ref "${sanitizeForDisplay(options.eventRef)}" does not match tag "refs/tags/${tagCheck.tag}".`,
      };
    }
    if (options.eventSha !== undefined) {
      const eventShaCheck = validateCommitSha(options.eventSha);
      if (!eventShaCheck.ok) {
        return { ok: false, status: "blocked_invalid_input", reason: eventShaCheck.reason };
      }
    }
  }

  // 1. Check repository visibility and default branch.
  const repoRes = await options.client.getJson<{
    full_name?: unknown;
    private?: unknown;
    default_branch?: unknown;
  }>(`/repos/${repoCheck.full}`);
  if (!repoRes.ok) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Unable to verify source repository ${repoCheck.full}: ${repoRes.reason}`,
    };
  }
  if (repoRes.data.private !== false) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Source repository ${repoCheck.full} is not confirmed public (private !== false).`,
    };
  }
  const defaultBranch =
    typeof repoRes.data.default_branch === "string" && repoRes.data.default_branch.trim()
      ? repoRes.data.default_branch.trim()
      : "";
  if (!defaultBranch || /[\s\x00-\x1f]/.test(defaultBranch)) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Source repository ${repoCheck.full} returned an invalid default_branch.`,
    };
  }

  // 2. Verify published stable release metadata.
  const releaseRes = await options.client.getJson<{
    tag_name?: unknown;
    draft?: unknown;
    prerelease?: unknown;
    published_at?: unknown;
    html_url?: unknown;
  }>(`/repos/${repoCheck.full}/releases/tags/${encodeURIComponent(tagCheck.tag)}`);
  if (!releaseRes.ok) {
    if (releaseRes.kind === "not_found") {
      return {
        ok: false,
        status: "blocked_not_stable_release",
        reason: `No published GitHub release was found for tag ${tagCheck.tag}.`,
      };
    }
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Unable to verify GitHub release for ${tagCheck.tag}: ${releaseRes.reason}`,
    };
  }
  if (releaseRes.data.tag_name !== tagCheck.tag) {
    return {
      ok: false,
      status: "blocked_not_stable_release",
      reason: `Release metadata tag_name did not match requested tag ${tagCheck.tag}.`,
    };
  }
  if (releaseRes.data.draft === true) {
    return {
      ok: false,
      status: "blocked_not_stable_release",
      reason: `Release ${tagCheck.tag} is a draft release and is not eligible for Paseo submission.`,
    };
  }
  if (releaseRes.data.prerelease === true) {
    return {
      ok: false,
      status: "blocked_not_stable_release",
      reason: `Release ${tagCheck.tag} is a prerelease and is not eligible for Paseo submission.`,
    };
  }
  if (
    typeof releaseRes.data.published_at !== "string" ||
    !releaseRes.data.published_at.trim()
  ) {
    return {
      ok: false,
      status: "blocked_not_stable_release",
      reason: `Release ${tagCheck.tag} has no published_at timestamp.`,
    };
  }

  // 3. Resolve exact tag ref (peeling annotated tag objects).
  const refRes = await options.client.getJson<unknown>(
    `/repos/${repoCheck.full}/git/ref/tags/${encodeURIComponent(tagCheck.tag)}`,
  );
  if (!refRes.ok) {
    if (refRes.kind === "not_found" && options.expectedCommit) {
      return {
        ok: false,
        status: "blocked_tag_changed",
        reason: `Release tag ${tagCheck.tag} disappeared before final verification (expected commit ${options.expectedCommit}).`,
      };
    }
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Unable to resolve Git ref refs/tags/${tagCheck.tag}: ${refRes.reason}`,
    };
  }
  if (
    !refRes.data ||
    Array.isArray(refRes.data) ||
    typeof refRes.data !== "object"
  ) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Git ref lookup for refs/tags/${tagCheck.tag} did not return a single exact ref object.`,
    };
  }
  const refObj = refRes.data as {
    ref?: unknown;
    object?: { type?: unknown; sha?: unknown };
  };
  if (refObj.ref !== `refs/tags/${tagCheck.tag}`) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Git ref lookup returned "${sanitizeForDisplay(String(refObj.ref ?? ""))}" instead of exact "refs/tags/${tagCheck.tag}".`,
    };
  }

  let currentType = refObj.object?.type;
  let currentSha = refObj.object?.sha;
  const tagObjectType: "commit" | "tag" = currentType === "tag" ? "tag" : "commit";

  let depth = 0;
  while (currentType === "tag") {
    depth += 1;
    if (depth > MAX_TAG_PEEL_DEPTH) {
      return {
        ok: false,
        status: "blocked_unreachable",
        reason: `Annotated tag ${tagCheck.tag} exceeded max tag peel depth (${MAX_TAG_PEEL_DEPTH}).`,
      };
    }
    if (typeof currentSha !== "string" || !COMMIT_SHA_RE.test(currentSha)) {
      return {
        ok: false,
        status: "blocked_unreachable",
        reason: `Annotated tag ${tagCheck.tag} referenced an invalid tag object SHA.`,
      };
    }
    const tagObjRes = await options.client.getJson<{
      object?: { type?: unknown; sha?: unknown };
    }>(`/repos/${repoCheck.full}/git/tags/${currentSha}`);
    if (!tagObjRes.ok) {
      return {
        ok: false,
        status: "blocked_unreachable",
        reason: `Unable to peel annotated tag ${tagCheck.tag}: ${tagObjRes.reason}`,
      };
    }
    currentType = tagObjRes.data.object?.type;
    currentSha = tagObjRes.data.object?.sha;
  }

  if (currentType !== "commit" || typeof currentSha !== "string") {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Release tag ${tagCheck.tag} did not resolve to a Git commit object.`,
    };
  }
  const commitCheck = validateCommitSha(currentSha);
  if (!commitCheck.ok) {
    return { ok: false, status: "blocked_unreachable", reason: commitCheck.reason };
  }

  // 4. Concurrent tag-change detection against event SHA and pre-test commit SHA.
  if (options.eventName === "release" && options.eventSha && options.eventSha !== commitCheck.sha) {
    return {
      ok: false,
      status: "blocked_tag_changed",
      reason: `Tag ${tagCheck.tag} now resolves to ${commitCheck.sha}, which differs from release event commit ${options.eventSha}.`,
    };
  }
  if (options.expectedCommit && options.expectedCommit !== commitCheck.sha) {
    return {
      ok: false,
      status: "blocked_tag_changed",
      reason: `Tag ${tagCheck.tag} changed concurrently from verified commit ${options.expectedCommit} to ${commitCheck.sha}.`,
    };
  }

  // 5. Verify commit exists and is reachable on default_branch.
  const commitRes = await options.client.getJson<{ sha?: unknown }>(
    `/repos/${repoCheck.full}/commits/${commitCheck.sha}`,
  );
  if (!commitRes.ok || commitRes.data.sha !== commitCheck.sha) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Resolved commit ${commitCheck.sha} could not be fetched from ${repoCheck.full}.`,
    };
  }

  const compareRes = await options.client.getJson<{ status?: unknown }>(
    `/repos/${repoCheck.full}/compare/${commitCheck.sha}...${encodeURIComponent(defaultBranch)}`,
  );
  if (!compareRes.ok) {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Could not verify commit ${commitCheck.sha} reachability against default branch ${defaultBranch}: ${compareRes.reason}`,
    };
  }
  if (compareRes.data.status !== "identical" && compareRes.data.status !== "ahead") {
    return {
      ok: false,
      status: "blocked_unreachable",
      reason: `Commit ${commitCheck.sha} is not reachable on default branch ${defaultBranch} (compare status: ${sanitizeForDisplay(String(compareRes.data.status ?? "unknown"))}).`,
    };
  }

  const urls = buildSourceUrls(repoCheck.full, tagCheck.tag, commitCheck.sha);
  const releaseUrl =
    typeof releaseRes.data.html_url === "string" &&
    releaseRes.data.html_url.startsWith(`https://github.com/${repoCheck.full}/releases/`)
      ? releaseRes.data.html_url
      : `https://github.com/${repoCheck.full}/releases/tag/${tagCheck.tag}`;

  return {
    ok: true,
    status: "resolved",
    reason: `Verified published stable release ${tagCheck.tag} at reachable commit ${commitCheck.sha}.`,
    resolved: {
      sourceRepo: repoCheck.full,
      tag: tagCheck.tag,
      version: tagCheck.version,
      commitSha: commitCheck.sha,
      defaultBranch,
      publishedAt: releaseRes.data.published_at,
      releaseUrl,
      commitSourceUrl: urls.commitSourceUrl,
      tagSourceUrl: urls.tagSourceUrl,
      tagObjectType,
    },
  };
}

export function verifyReleaseCheckout(options: {
  checkoutDir: string;
  expectedVersion: string;
  expectedCommitSha?: string;
  actualHeadSha?: string;
  expectedPluginId?: string;
  expectedPluginName?: string;
}): { ok: true } | { ok: false; reason: string } {
  if (options.expectedCommitSha && options.actualHeadSha) {
    if (options.actualHeadSha !== options.expectedCommitSha) {
      return {
        ok: false,
        reason: `Release checkout HEAD (${sanitizeForDisplay(options.actualHeadSha)}) does not match expected commit ${options.expectedCommitSha}.`,
      };
    }
  }

  let pkgRaw: string;
  try {
    pkgRaw = readFileSync(join(options.checkoutDir, "package.json"), "utf8");
  } catch {
    return { ok: false, reason: "Release checkout is missing package.json." };
  }

  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(pkgRaw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "Release checkout package.json is not a JSON object." };
    }
    pkg = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "Release checkout package.json is not valid JSON." };
  }

  if (pkg.private !== true) {
    return {
      ok: false,
      reason: 'Release checkout package.json must keep "private": true (GitHub source distribution only; npm publishing is disabled).',
    };
  }
  if (pkg.version !== options.expectedVersion) {
    return {
      ok: false,
      reason: `Release checkout package.json version (${sanitizeForDisplay(String(pkg.version ?? ""))}) does not match release version ${options.expectedVersion}.`,
    };
  }

  let manifestRaw: string;
  try {
    manifestRaw = readFileSync(join(options.checkoutDir, "paseo-plugin.json"), "utf8");
  } catch {
    return { ok: false, reason: "Release checkout is missing paseo-plugin.json." };
  }

  let manifest: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(manifestRaw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "Release checkout paseo-plugin.json is not a JSON object." };
    }
    manifest = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "Release checkout paseo-plugin.json is not valid JSON." };
  }

  const expectedPluginId = options.expectedPluginId ?? DEFAULT_PLUGIN_ID;
  const expectedPluginName = options.expectedPluginName ?? DEFAULT_PLUGIN_TITLE;
  if (manifest.id !== expectedPluginId) {
    return {
      ok: false,
      reason: `Release checkout paseo-plugin.json id (${sanitizeForDisplay(String(manifest.id ?? ""))}) does not match "${expectedPluginId}".`,
    };
  }
  if (manifest.name !== expectedPluginName) {
    return {
      ok: false,
      reason: `Release checkout paseo-plugin.json name (${sanitizeForDisplay(String(manifest.name ?? ""))}) does not match "${expectedPluginName}".`,
    };
  }

  return { ok: true };
}

interface RawGitHubLabel {
  name?: unknown;
}

interface RawGitHubIssue {
  number?: unknown;
  title?: unknown;
  body?: unknown;
  state?: unknown;
  html_url?: unknown;
  pull_request?: unknown;
  labels?: unknown;
  user?: { login?: unknown } | null;
}

interface RawGitHubPull {
  number?: unknown;
  title?: unknown;
  body?: unknown;
  state?: unknown;
  html_url?: unknown;
  head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null } | null;
  base?: { ref?: unknown; repo?: { full_name?: unknown } | null } | null;
  changed_files?: unknown;
  commits?: unknown;
  labels?: unknown;
  user?: { login?: unknown } | null;
  merged_at?: unknown;
}

function extractLabelNames(rawLabels: unknown): string[] {
  if (!Array.isArray(rawLabels)) return [];
  return rawLabels
    .map((entry) =>
      entry && typeof entry === "object" && typeof (entry as RawGitHubLabel).name === "string"
        ? (entry as RawGitHubLabel).name
        : null,
    )
    .filter((name): name is string => name !== null);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsSourceRepo(text: string, sourceRepo: string): boolean {
  const re = new RegExp(`(^|[^A-Za-z0-9_.-])${escapeRegex(sourceRepo)}(?:\\.git)?(?=$|[^A-Za-z0-9_.-])`, "i");
  return re.test(text);
}

function containsRegistryId(text: string, registryId: string): boolean {
  const re = new RegExp(`(^|[^A-Za-z0-9_.-])${escapeRegex(registryId)}(?:\\.json)?(?=$|[^A-Za-z0-9_.-])`, "i");
  return re.test(text);
}

function isSubmissionIssueBody(body: string): boolean {
  return /^(?:###\s+Source\s*|Source:)\s*$/im.test(body);
}

export function findDuplicateSubmissions(options: {
  openIssues: RawGitHubIssue[];
  openPulls: RawGitHubPull[];
  sourceRepo: string;
  registryId: string;
  recordPath: string;
  pluginTitle: string;
  commitSha: string;
  ownerLogin: string;
}): { ok: true; matches: DuplicateMatch[] } | { ok: false; reason: string } {
  const matches: DuplicateMatch[] = [];
  const matchedIssueNumbers = new Set<number>();
  const titleLower = options.pluginTitle.toLowerCase();
  const titleWordRe = new RegExp(`\\b${escapeRegex(options.pluginTitle)}\\b`, "i");
  const reviewTitleRe = new RegExp(`^(?:review\\s+)?${escapeRegex(options.pluginTitle)}(?:\\b|$)`, "i");
  const ownerMentionRe = new RegExp(`@${escapeRegex(options.ownerLogin)}\\b`, "i");

  for (const item of options.openIssues) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.number !== "number" ||
      !Number.isInteger(item.number) ||
      typeof item.title !== "string" ||
      typeof item.html_url !== "string"
    ) {
      return { ok: false, reason: "Upstream open issues API returned an unexpected item shape." };
    }
    // GitHub /issues includes pull requests; inspect PRs separately with full head ref data.
    if (item.pull_request) continue;
    if (item.state !== "open") continue;

    const title = item.title.trim();
    const body = typeof item.body === "string" ? item.body : "";
    const labels = extractLabelNames(item.labels).map((l) => l.toLowerCase());
    const matchedBy: string[] = [];

    if (containsSourceRepo(body, options.sourceRepo) || containsSourceRepo(title, options.sourceRepo)) {
      matchedBy.push("source_repo");
    }
    if (containsRegistryId(body, options.registryId) || containsRegistryId(title, options.registryId)) {
      matchedBy.push("registry_id");
    }
    if (body.toLowerCase().includes(options.commitSha)) {
      matchedBy.push("commit_sha");
    }
    const isSubmissionLike = labels.includes("submission") || isSubmissionIssueBody(body);
    if (
      isSubmissionLike &&
      (title.toLowerCase() === titleLower ||
        title.toLowerCase() === `review ${titleLower}` ||
        reviewTitleRe.test(title))
    ) {
      matchedBy.push("submission_title");
    }

    if (matchedBy.length > 0) {
      matchedIssueNumbers.add(item.number);
      matches.push({
        kind: "issue",
        number: item.number,
        title,
        url: item.html_url,
        matchedBy,
      });
    }
  }

  for (const pr of options.openPulls) {
    if (
      !pr ||
      typeof pr !== "object" ||
      typeof pr.number !== "number" ||
      !Number.isInteger(pr.number) ||
      typeof pr.title !== "string" ||
      typeof pr.html_url !== "string"
    ) {
      return { ok: false, reason: "Upstream open pulls API returned an unexpected item shape." };
    }
    if (pr.state !== "open") continue;

    const title = pr.title.trim();
    const body = typeof pr.body === "string" ? pr.body : "";
    const headRef = typeof pr.head?.ref === "string" ? pr.head.ref : "";
    const authorLogin = typeof pr.user?.login === "string" ? pr.user.login.toLowerCase() : "";
    const labels = extractLabelNames(pr.labels).map((l) => l.toLowerCase());
    const matchedBy: string[] = [];

    if (containsSourceRepo(body, options.sourceRepo) || containsSourceRepo(title, options.sourceRepo)) {
      matchedBy.push("source_repo");
    }
    if (
      containsRegistryId(body, options.registryId) ||
      containsRegistryId(title, options.registryId) ||
      body.toLowerCase().includes(options.recordPath.toLowerCase())
    ) {
      matchedBy.push("registry_id");
    }
    if (body.toLowerCase().includes(options.commitSha) || title.toLowerCase().includes(options.commitSha)) {
      matchedBy.push("commit_sha");
    }

    const headIssueMatch = /^submit\/issue-(\d+)$/.exec(headRef);
    if (headIssueMatch && matchedIssueNumbers.has(Number(headIssueMatch[1]))) {
      matchedBy.push(`linked_submission_issue_#${headIssueMatch[1]}`);
    } else {
      for (const issueNo of matchedIssueNumbers) {
        if (
          new RegExp(`\\bCloses\\s+#${issueNo}\\b`, "i").test(body) ||
          body.includes(`submissions/${issueNo}.json`)
        ) {
          matchedBy.push(`linked_submission_issue_#${issueNo}`);
          break;
        }
      }
    }

    const isSubmissionOrReviewPr =
      labels.includes("submission") ||
      labels.includes("bump") ||
      headRef.startsWith("submit/issue-") ||
      ownerMentionRe.test(body) ||
      authorLogin === options.ownerLogin.toLowerCase();

    if (reviewTitleRe.test(title) && isSubmissionOrReviewPr) {
      matchedBy.push("review_pr_title");
    } else if (
      titleWordRe.test(title) &&
      (ownerMentionRe.test(body) ||
        authorLogin === options.ownerLogin.toLowerCase() ||
        headRef.toLowerCase().includes(titleLower))
    ) {
      matchedBy.push("plugin_pr_title");
    }

    if (matchedBy.length > 0) {
      matches.push({
        kind: "pull_request",
        number: pr.number,
        title,
        url: pr.html_url,
        matchedBy,
      });
    }
  }

  return { ok: true, matches };
}

export async function inspectUpstreamRegistry(options: {
  client: GitHubReadOnlyClient;
  upstreamRepo?: string;
  recordPath?: string;
  registryId?: string;
  sourceRepo: string;
  pluginTitle?: string;
  commitSha: string;
  maxPages?: number;
}): Promise<
  | {
      ok: true;
      approvedRecord: ApprovedRecordSummary | null;
      duplicates: DuplicateMatch[];
    }
  | { ok: false; reason: string }
> {
  const upstreamRepo = options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO;
  const repoCheck = validateRepoSlug(upstreamRepo);
  if (!repoCheck.ok) return { ok: false, reason: repoCheck.reason };

  const sourceCheck = validateRepoSlug(options.sourceRepo);
  if (!sourceCheck.ok) return { ok: false, reason: sourceCheck.reason };

  const recordPath = options.recordPath ?? DEFAULT_REGISTRY_RECORD_PATH;
  const registryId = options.registryId ?? DEFAULT_PLUGIN_REGISTRY_ID;
  const pluginTitle = options.pluginTitle ?? DEFAULT_PLUGIN_TITLE;
  const maxPages = options.maxPages ?? MAX_UPSTREAM_PAGES;

  // 1. Read existing approved registry record from upstream main.
  const recordRes = await options.client.getJson<{
    encoding?: unknown;
    content?: unknown;
  }>(`/repos/${repoCheck.full}/contents/${recordPath}?ref=main`);

  let approvedRecord: ApprovedRecordSummary | null = null;
  if (!recordRes.ok) {
    if (recordRes.kind !== "not_found") {
      return {
        ok: false,
        reason: `Failed to read upstream registry record ${upstreamRepo}/${recordPath}: ${recordRes.reason}`,
      };
    }
  } else {
    if (
      recordRes.data.encoding !== "base64" ||
      typeof recordRes.data.content !== "string"
    ) {
      return {
        ok: false,
        reason: `Upstream registry record ${upstreamRepo}/${recordPath} returned unexpected contents payload.`,
      };
    }
    let parsed: Record<string, unknown>;
    try {
      const decoded = Buffer.from(
        recordRes.data.content.replace(/\s+/g, ""),
        "base64",
      ).toString("utf8");
      const json: unknown = JSON.parse(decoded);
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        return {
          ok: false,
          reason: `Upstream registry record ${recordPath} is not a JSON object.`,
        };
      }
      parsed = json as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        reason: `Upstream registry record ${recordPath} contained invalid base64 or JSON.`,
      };
    }

    const artifact = parsed.artifact as Record<string, unknown> | undefined;
    if (
      parsed.id !== registryId ||
      !artifact ||
      typeof artifact !== "object" ||
      artifact.kind !== "git" ||
      typeof artifact.commit !== "string" ||
      !COMMIT_SHA_RE.test(artifact.commit)
    ) {
      return {
        ok: false,
        reason: `Upstream registry record ${recordPath} did not match expected git artifact schema for ${registryId}.`,
      };
    }

    const review = parsed.review as Record<string, unknown> | undefined;
    approvedRecord = {
      id: registryId,
      commit: artifact.commit,
      ...(typeof artifact.tag === "string" ? { tag: artifact.tag } : {}),
      ...(typeof parsed.reviewedAt === "string" ? { reviewedAt: parsed.reviewedAt } : {}),
      ...(review && typeof review.reviewUrl === "string"
        ? { reviewUrl: review.reviewUrl }
        : {}),
    };
  }

  // 2. Read all open issues and open PRs on upstream repo.
  const openIssuesRes = await options.client.getPaginatedArray<RawGitHubIssue>(
    `/repos/${repoCheck.full}/issues?state=open&per_page=100`,
    maxPages,
  );
  if (!openIssuesRes.ok) {
    return {
      ok: false,
      reason: `Failed to inspect open upstream issues on ${upstreamRepo}: ${openIssuesRes.reason}`,
    };
  }

  const openPullsRes = await options.client.getPaginatedArray<RawGitHubPull>(
    `/repos/${repoCheck.full}/pulls?state=open&per_page=100`,
    maxPages,
  );
  if (!openPullsRes.ok) {
    return {
      ok: false,
      reason: `Failed to inspect open upstream pull requests on ${upstreamRepo}: ${openPullsRes.reason}`,
    };
  }

  const duplicateResult = findDuplicateSubmissions({
    openIssues: openIssuesRes.items,
    openPulls: openPullsRes.items,
    sourceRepo: sourceCheck.full,
    registryId,
    recordPath,
    pluginTitle,
    commitSha: options.commitSha,
    ownerLogin: sourceCheck.owner,
  });
  if (!duplicateResult.ok) {
    return { ok: false, reason: duplicateResult.reason };
  }

  return {
    ok: true,
    approvedRecord,
    duplicates: duplicateResult.matches,
  };
}

type ExistingSubmission =
  | { kind: "clear" }
  | { kind: "duplicate"; anyOpen: boolean; matches: DuplicateMatch[]; reason: string }
  | { kind: "branch_exists"; reason: string }
  | { kind: "unknown"; side: "upstream" | "fork"; reason: string };

// Read-only. "clear" is returned only when every lookup completed and found
// neither an existing submission nor a trace of an earlier automated write.
async function inspectExistingSubmission(options: {
  client: GitHubReadOnlyClient;
  upstreamRepo: string;
  forkRepo: string;
  branchName: string;
  sourceRepo: string;
  registryId: string;
  recordPath: string;
  pluginTitle: string;
  commitSha: string;
  maxPages: number;
}): Promise<ExistingSubmission> {
  const { client, upstreamRepo, forkRepo, branchName, commitSha, maxPages } = options;
  const forkOwner = forkRepo.split("/")[0];
  const upstreamUnknown = (reason: string): ExistingSubmission => ({
    kind: "unknown",
    side: "upstream",
    reason,
  });

  const openIssuesRes = await client.getPaginatedArray<RawGitHubIssue>(
    `/repos/${upstreamRepo}/issues?state=open&per_page=100`,
    maxPages,
  );
  if (!openIssuesRes.ok) {
    return upstreamUnknown(`Failed to inspect open issues on ${upstreamRepo}: ${openIssuesRes.reason}`);
  }
  const openPullsRes = await client.getPaginatedArray<RawGitHubPull>(
    `/repos/${upstreamRepo}/pulls?state=open&per_page=100`,
    maxPages,
  );
  if (!openPullsRes.ok) {
    return upstreamUnknown(`Failed to inspect open pull requests on ${upstreamRepo}: ${openPullsRes.reason}`);
  }
  const openDupes = findDuplicateSubmissions({
    openIssues: openIssuesRes.items,
    openPulls: openPullsRes.items,
    sourceRepo: options.sourceRepo,
    registryId: options.registryId,
    recordPath: options.recordPath,
    pluginTitle: options.pluginTitle,
    commitSha,
    ownerLogin: options.sourceRepo.split("/")[0],
  });
  if (!openDupes.ok) return upstreamUnknown(openDupes.reason);
  if (openDupes.matches.length > 0) {
    return {
      kind: "duplicate",
      anyOpen: true,
      matches: openDupes.matches,
      reason: `Found ${openDupes.matches.length} open Poolside submission issue/PR on ${upstreamRepo}; refusing to open a duplicate PR.`,
    };
  }

  // Exact head collision check across ALL states (open, closed, merged, reopened).
  const headQuery = encodeURIComponent(`${forkOwner}:${branchName}`);
  const exactHeadPullsRes = await client.getPaginatedArray<RawGitHubPull>(
    `/repos/${upstreamRepo}/pulls?state=all&head=${headQuery}&per_page=100`,
    maxPages,
  );
  if (!exactHeadPullsRes.ok) {
    return upstreamUnknown(
      `Failed to inspect existing PRs for head ${forkOwner}:${branchName}: ${exactHeadPullsRes.reason}`,
    );
  }
  if (exactHeadPullsRes.items.length > 0) {
    const matches: DuplicateMatch[] = [];
    let anyOpen = false;
    for (const pr of exactHeadPullsRes.items) {
      if (
        typeof pr.number !== "number" ||
        typeof pr.title !== "string" ||
        typeof pr.html_url !== "string"
      ) {
        return upstreamUnknown("Upstream exact-head pulls API returned an unexpected item shape.");
      }
      const isOpen = pr.state === "open";
      if (isOpen) anyOpen = true;
      matches.push({
        kind: "pull_request",
        number: pr.number,
        title: pr.title.trim(),
        url: pr.html_url,
        matchedBy: [isOpen ? "exact_head_open" : "exact_head_closed"],
      });
    }
    return {
      kind: "duplicate",
      anyOpen,
      matches,
      reason: anyOpen
        ? `An open PR already exists for deterministic branch ${forkOwner}:${branchName}.`
        : `A closed/merged PR already exists for deterministic branch ${forkOwner}:${branchName}; refusing to recreate or reopen automatically.`,
    };
  }

  // Exact commit SHA search across ALL upstream PRs (open, closed, merged, reopened).
  const searchQuery = encodeURIComponent(`repo:${upstreamRepo} is:pr "${commitSha}"`);
  const shaSearchRes = await client.getJson<{
    incomplete_results?: unknown;
    items?: unknown;
  }>(`/search/issues?q=${searchQuery}&per_page=30`);
  if (!shaSearchRes.ok) {
    return upstreamUnknown(
      `Failed to search upstream PR history for commit ${commitSha}: ${shaSearchRes.reason}`,
    );
  }
  if (shaSearchRes.data.incomplete_results !== false || !Array.isArray(shaSearchRes.data.items)) {
    return upstreamUnknown(
      `Upstream PR history search for commit ${commitSha} returned incomplete or malformed results; failing closed.`,
    );
  }
  if (shaSearchRes.data.items.length > 0) {
    const matches: DuplicateMatch[] = [];
    let anyOpen = false;
    for (const rawItem of shaSearchRes.data.items) {
      const item = rawItem as RawGitHubIssue;
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.number !== "number" ||
        typeof item.title !== "string" ||
        typeof item.html_url !== "string"
      ) {
        return upstreamUnknown("Upstream PR search API returned an unexpected item shape.");
      }
      const isOpen = item.state === "open";
      if (isOpen) anyOpen = true;
      matches.push({
        kind: "pull_request",
        number: item.number,
        title: item.title.trim(),
        url: item.html_url,
        matchedBy: [isOpen ? "commit_sha_pr_open" : "commit_sha_pr_closed"],
      });
    }
    return {
      kind: "duplicate",
      anyOpen,
      matches,
      reason: anyOpen
        ? `An open upstream PR already references commit ${commitSha}.`
        : `A closed/merged upstream PR already references commit ${commitSha}; refusing to open a duplicate PR.`,
    };
  }

  // The deterministic fork branch is the trace an earlier automated run leaves behind.
  const branchRes = await client.getJson<unknown>(
    `/repos/${forkRepo}/git/ref/heads/${encodeRefPath(branchName)}`,
  );
  if (!branchRes.ok) {
    if (branchRes.kind === "not_found") return { kind: "clear" };
    return {
      kind: "unknown",
      side: "fork",
      reason: `Unable to verify whether ${forkRepo}:${branchName} exists: ${branchRes.reason}`,
    };
  }
  const branchMatch = extractExactRefFromLookup(branchRes.data, `refs/heads/${branchName}`);
  if ("error" in branchMatch) {
    return { kind: "unknown", side: "fork", reason: branchMatch.error };
  }
  if (!branchMatch.found) return { kind: "clear" };
  return {
    kind: "branch_exists",
    reason: `Remote branch ${forkRepo}:${branchName} already exists at ${branchMatch.sha}; refusing to force-push or reuse existing branch.`,
  };
}

// Highest strict stable version among all published releases. Anything that could
// hide or blur the maximum (truncation, malformed or duplicated items) fails.
export async function selectLatestStableRelease(options: {
  client: GitHubReadOnlyClient;
  sourceRepo: string;
  maxPages?: number;
}): Promise<{ ok: true; latest: { tag: string; version: string } | null } | { ok: false; reason: string }> {
  const repoCheck = validateRepoSlug(options.sourceRepo);
  if (!repoCheck.ok) return { ok: false, reason: repoCheck.reason };
  const res = await options.client.getPaginatedArray<unknown>(
    `/repos/${repoCheck.full}/releases?per_page=100`,
    options.maxPages ?? MAX_UPSTREAM_PAGES,
  );
  if (!res.ok) return { ok: false, reason: `Failed to list published releases: ${res.reason}` };

  let latest: { tag: string; version: string } | null = null;
  const seen = new Set<string>();
  for (const item of res.items) {
    const release = item as {
      tag_name?: unknown;
      draft?: unknown;
      prerelease?: unknown;
      published_at?: unknown;
    } | null;
    if (
      !release ||
      typeof release !== "object" ||
      typeof release.tag_name !== "string" ||
      typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean"
    ) {
      return { ok: false, reason: "Release list returned a malformed item." };
    }
    if (release.draft || release.prerelease) continue;
    const tagCheck = validateStableTag(release.tag_name);
    if (!tagCheck.ok) continue;
    if (typeof release.published_at !== "string" || !release.published_at) {
      return { ok: false, reason: `Release ${tagCheck.tag} has no publication time.` };
    }
    if (seen.has(tagCheck.tag)) {
      return { ok: false, reason: `Release list contains ${tagCheck.tag} more than once.` };
    }
    seen.add(tagCheck.tag);
    if (!latest || compareStableVersions(tagCheck.version, latest.version) > 0) {
      latest = { tag: tagCheck.tag, version: tagCheck.version };
    }
  }
  return { ok: true, latest };
}

type AutomationHistory =
  | { kind: "clear" }
  | { kind: "prior_attempt"; reason: string }
  | { kind: "unknown"; side: "upstream" | "fork"; reason: string };

// Read-only. Automatic modes never recreate a tag that was tried before, and never
// go below a version that was already tried (a withdrawn release needs a person).
async function inspectAutomationHistory(options: {
  client: GitHubReadOnlyClient;
  upstreamRepo: string;
  forkRepo: string;
  sourceRepo: string;
  registryId: string;
  tag: string;
  version: string;
  commitSha: string;
  maxPages: number;
}): Promise<AutomationHistory> {
  const { client, upstreamRepo, forkRepo, tag, maxPages } = options;

  const refsRes = await client.getPaginatedArray<{ ref?: unknown } | null>(
    `/repos/${forkRepo}/git/matching-refs/heads/poolside/update-`,
    maxPages,
  );
  if (!refsRes.ok && !refsRes.notFound) {
    return { kind: "unknown", side: "fork", reason: `Failed to list earlier update branches: ${refsRes.reason}` };
  }
  for (const item of refsRes.ok ? refsRes.items : []) {
    if (typeof item?.ref !== "string") {
      return { kind: "unknown", side: "fork", reason: "Branch list returned a malformed item." };
    }
    const match = /^refs\/heads\/poolside\/update-(v[0-9.]+)-[0-9a-f]{40}$/.exec(item.ref);
    const earlier = match ? validateStableTag(match[1]) : null;
    if (!earlier?.ok) continue;
    const order = compareStableVersions(earlier.version, options.version);
    if (order >= 0) {
      return {
        kind: "prior_attempt",
        reason:
          order === 0
            ? `An update branch for ${tag} already exists (${item.ref}); automation never retries a tag. Use manual judgment.`
            : `An update branch for newer ${earlier.tag} exists while the latest release is ${tag}; a withdrawn release needs manual judgment.`,
      };
    }
  }

  const tagRe = new RegExp(`(^|[^0-9A-Za-z.])${escapeRegex(tag)}(?![0-9A-Za-z-]|\\.[0-9])`);
  const searches = [
    { query: `repo:${upstreamRepo} is:issue "${options.commitSha}"`, filterByTag: false },
    { query: `repo:${upstreamRepo} is:pr "${tag}" poolside`, filterByTag: true },
    { query: `repo:${upstreamRepo} is:issue "${tag}" poolside`, filterByTag: true },
  ];
  for (const search of searches) {
    const res = await client.getJson<{
      total_count?: unknown;
      incomplete_results?: unknown;
      items?: unknown;
    }>(`/search/issues?q=${encodeURIComponent(search.query)}&per_page=100`);
    if (
      !res.ok ||
      res.data.incomplete_results !== false ||
      !Array.isArray(res.data.items) ||
      typeof res.data.total_count !== "number" ||
      res.data.total_count > res.data.items.length
    ) {
      return {
        kind: "unknown",
        side: "upstream",
        reason: res.ok
          ? "Upstream history search returned incomplete or malformed results."
          : `Upstream history search failed: ${res.reason}`,
      };
    }
    for (const raw of res.data.items as Array<RawGitHubIssue | null>) {
      if (!raw || typeof raw.number !== "number" || typeof raw.title !== "string") {
        return { kind: "unknown", side: "upstream", reason: "Upstream history search returned an unexpected item." };
      }
      if (search.filterByTag) {
        const text = `${raw.title}\n${typeof raw.body === "string" ? raw.body : ""}`;
        const aboutPlugin =
          containsSourceRepo(text, options.sourceRepo) || containsRegistryId(text, options.registryId);
        if (!aboutPlugin || !tagRe.test(text)) continue;
      }
      return {
        kind: "prior_attempt",
        reason: `Upstream #${raw.number} already covers ${tag}; automation never recreates a submission. Use manual judgment.`,
      };
    }
  }
  return { kind: "clear" };
}

export function gitBlobSha1(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

// Read-only proof that the new branch head is exactly one commit on the verified
// base that changes only the registry record to the expected bytes.
async function verifyUpdateCommit(options: {
  forkClient: GitHubPrWriteClient;
  upstreamClient: GitHubReadOnlyClient;
  upstreamRepo: string;
  forkRepo: string;
  branchName: string;
  recordPath: string;
  baseSha: string;
  headSha: string;
  expectedContent: string;
  originalBlobSha: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { forkClient, forkRepo, branchName, recordPath, baseSha, headSha } = options;
  const expectedBlobSha = gitBlobSha1(options.expectedContent);
  const fail = (reason: string) => ({ ok: false as const, reason });

  const refRes = await forkClient.getJson<unknown>(
    `/repos/${forkRepo}/git/ref/heads/${encodeRefPath(branchName)}`,
  );
  if (!refRes.ok) return fail(`branch head readback failed: ${refRes.reason}`);
  const ref = extractExactRefFromLookup(refRes.data, `refs/heads/${branchName}`);
  if ("error" in ref || !ref.found || ref.sha !== headSha) {
    return fail(`branch head is not the committed SHA ${headSha}`);
  }

  const commitRes = await forkClient.getJson<{
    sha?: unknown;
    parents?: unknown;
    files?: unknown;
  }>(`/repos/${forkRepo}/commits/${headSha}`);
  if (!commitRes.ok) return fail(`commit readback failed: ${commitRes.reason}`);
  const { parents, files } = commitRes.data;
  if (commitRes.data.sha !== headSha) return fail("commit readback returned another commit");
  if (
    !Array.isArray(parents) ||
    parents.length !== 1 ||
    (parents[0] as { sha?: unknown } | null)?.sha !== baseSha
  ) {
    return fail(`commit parent is not exactly the verified base ${baseSha}`);
  }
  if (!Array.isArray(files) || !isExactRecordChange(files, recordPath, expectedBlobSha)) {
    return fail(`commit does not change exactly ${recordPath} to the expected blob`);
  }

  const contentRes = await forkClient.getJson<{
    sha?: unknown;
    path?: unknown;
    encoding?: unknown;
    content?: unknown;
  }>(`/repos/${forkRepo}/contents/${recordPath}?ref=${headSha}`);
  if (!contentRes.ok) return fail(`content readback failed: ${contentRes.reason}`);
  if (
    contentRes.data.path !== recordPath ||
    contentRes.data.sha !== expectedBlobSha ||
    contentRes.data.encoding !== "base64" ||
    typeof contentRes.data.content !== "string" ||
    !Buffer.from(contentRes.data.content.replace(/\s+/g, ""), "base64").equals(
      Buffer.from(options.expectedContent, "utf8"),
    )
  ) {
    return fail("committed content differs from the expected registry record");
  }

  // Upstream main may advance for other plugins, but this record must be unchanged.
  const baseRecordRes = await options.upstreamClient.getJson<{ sha?: unknown }>(
    `/repos/${options.upstreamRepo}/contents/${recordPath}?ref=${DEFAULT_UPSTREAM_BASE_BRANCH}`,
  );
  if (!baseRecordRes.ok) return fail(`upstream record re-read failed: ${baseRecordRes.reason}`);
  if (baseRecordRes.data.sha !== options.originalBlobSha) {
    return fail("upstream registry record changed after it was verified");
  }

  return { ok: true };
}

function isExactRecordChange(files: unknown[], recordPath: string, blobSha: string): boolean {
  if (files.length !== 1) return false;
  const file = files[0] as { filename?: unknown; status?: unknown; sha?: unknown } | null;
  return file?.filename === recordPath && file.status === "modified" && file.sha === blobSha;
}

interface ExpectedPullRequest {
  upstreamRepo: string;
  forkRepo: string;
  actorLogin: string;
  branchName: string;
  headSha: string;
}

function pullRequestMismatches(pr: RawGitHubPull, expected: ExpectedPullRequest): string[] {
  const sameName = (value: unknown, name: string) =>
    typeof value === "string" && value.toLowerCase() === name.toLowerCase();
  const mismatches: string[] = [];
  const validNumber = typeof pr.number === "number" && Number.isInteger(pr.number) && pr.number > 0;
  if (!validNumber) mismatches.push("number");
  if (pr.html_url !== `https://github.com/${expected.upstreamRepo}/pull/${String(pr.number)}`) {
    mismatches.push("url");
  }
  if (pr.state !== "open") mismatches.push("status");
  if (!sameName(pr.user?.login, expected.actorLogin)) mismatches.push("actor");
  if (pr.head?.ref !== expected.branchName) mismatches.push("head ref");
  if (pr.head?.sha !== expected.headSha) mismatches.push("head SHA");
  if (!sameName(pr.head?.repo?.full_name, expected.forkRepo)) mismatches.push("head fork");
  if (pr.base?.ref !== DEFAULT_UPSTREAM_BASE_BRANCH) mismatches.push("base ref");
  if (!sameName(pr.base?.repo?.full_name, expected.upstreamRepo)) mismatches.push("base repository");
  return mismatches;
}

// Read-only readback of a specific PR: identity, commit count and file list.
async function verifyOpenedPullRequest(
  options: ExpectedPullRequest & {
    client: GitHubReadOnlyClient;
    number: number;
    recordPath: string;
    blobSha: string;
  },
): Promise<{ ok: true; url: string; title?: string } | { ok: false; reason: string }> {
  const path = `/repos/${options.upstreamRepo}/pulls/${options.number}`;
  const prRes = await options.client.getJson<RawGitHubPull>(path);
  if (!prRes.ok) return { ok: false, reason: `PR readback failed: ${prRes.reason}` };
  const pr = prRes.data;
  const mismatches = pullRequestMismatches(pr, options);
  if (pr.number !== options.number) mismatches.push("requested number");
  if (pr.changed_files !== 1) mismatches.push("changed file count");
  if (pr.commits !== 1) mismatches.push("commit count");
  const filesRes = await options.client.getPaginatedArray<unknown>(`${path}/files?per_page=100`);
  if (!filesRes.ok) return { ok: false, reason: `PR file readback failed: ${filesRes.reason}` };
  if (!isExactRecordChange(filesRes.items, options.recordPath, options.blobSha)) {
    mismatches.push("files");
  }
  if (mismatches.length > 0) {
    return { ok: false, reason: `PR #${options.number} readback mismatch: ${mismatches.join(", ")}` };
  }
  return {
    ok: true,
    url: pr.html_url as string,
    ...(typeof pr.title === "string" ? { title: pr.title } : {}),
  };
}

export async function preparePaseoSubmission(options: {
  client: GitHubReadOnlyClient;
  mode: WorkflowMode;
  sourceRepo: string;
  expectedSourceRepo?: string;
  upstreamRepo?: string;
  recordPath?: string;
  registryId?: string;
  pluginId?: string;
  pluginTitle?: string;
  tag: string;
  eventName?: string;
  eventRef?: string;
  eventSha?: string;
  expectedCommit?: string;
  checkoutDir?: string;
  checkoutHeadSha?: string;
  maxUpstreamPages?: number;
}): Promise<SubmissionPreparationResult> {
  const resolvedResult = await resolveStableRelease({
    client: options.client,
    sourceRepo: options.sourceRepo,
    expectedSourceRepo: options.expectedSourceRepo,
    tag: options.tag,
    eventName: options.eventName,
    eventRef: options.eventRef,
    eventSha: options.eventSha,
    expectedCommit: options.expectedCommit,
  });

  if (!resolvedResult.ok || !resolvedResult.resolved) {
    return {
      status: resolvedResult.status === "resolved" ? "blocked_unreachable" : resolvedResult.status,
      mode: options.mode,
      exitCode: 1,
      reason: resolvedResult.reason,
    };
  }

  const resolved = resolvedResult.resolved;

  if (options.checkoutDir) {
    const manifestCheck = verifyReleaseCheckout({
      checkoutDir: options.checkoutDir,
      expectedVersion: resolved.version,
      expectedCommitSha: resolved.commitSha,
      actualHeadSha: options.checkoutHeadSha,
      expectedPluginId: options.pluginId,
      expectedPluginName: options.pluginTitle,
    });
    if (!manifestCheck.ok) {
      return {
        status: "blocked_manifest_mismatch",
        mode: options.mode,
        exitCode: 1,
        reason: manifestCheck.reason,
        resolved,
      };
    }
  }

  const upstream = await inspectUpstreamRegistry({
    client: options.client,
    upstreamRepo: options.upstreamRepo,
    recordPath: options.recordPath,
    registryId: options.registryId,
    sourceRepo: resolved.sourceRepo,
    pluginTitle: options.pluginTitle,
    commitSha: resolved.commitSha,
    maxPages: options.maxUpstreamPages,
  });

  if (!upstream.ok) {
    return {
      status: "unknown_upstream",
      mode: options.mode,
      exitCode: 1,
      reason: `${upstream.reason} Upstream state is unknown; submission link is withheld fail-safe.`,
      resolved,
    };
  }

  if (upstream.approvedRecord) {
    if (upstream.approvedRecord.commit === resolved.commitSha) {
      return {
        status: "already_approved",
        mode: options.mode,
        exitCode: 0,
        reason: `Commit ${resolved.commitSha} is already approved in ${options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO} (${upstream.approvedRecord.id}${upstream.approvedRecord.tag ? ` ${upstream.approvedRecord.tag}` : ""}).`,
        resolved,
        approvedRecord: upstream.approvedRecord,
        duplicates: upstream.duplicates,
      };
    }
    if (upstream.approvedRecord.tag && upstream.approvedRecord.tag === resolved.tag) {
      return {
        status: "blocked_tag_changed",
        mode: options.mode,
        exitCode: 1,
        reason: `Tag ${resolved.tag} is already approved in ${options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO} at a different commit (${upstream.approvedRecord.commit} vs ${resolved.commitSha}).`,
        resolved,
        approvedRecord: upstream.approvedRecord,
        duplicates: upstream.duplicates,
      };
    }
  }

  if (upstream.duplicates.length > 0) {
    return {
      status: "duplicate_open",
      mode: options.mode,
      exitCode: 0,
      reason: `Found ${upstream.duplicates.length} open Poolside submission issue/PR on ${options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO}; submission link is withheld to avoid duplicates.`,
      resolved,
      approvedRecord: upstream.approvedRecord,
      duplicates: upstream.duplicates,
    };
  }

  const title = options.pluginTitle ?? DEFAULT_PLUGIN_TITLE;

  // Release and recovery runs are followed by the write job, so a manual link here
  // would invite a second submission while the automated one is pending.
  if (options.mode !== "workflow_dispatch_dry_run") {
    return {
      status: "ready",
      mode: options.mode,
      exitCode: 0,
      reason: `Published stable release ${resolved.tag} (${resolved.commitSha}) passed all checks. Manual submission link is withheld while the automated PR job is pending.`,
      resolved,
      approvedRecord: upstream.approvedRecord,
      duplicates: [],
    };
  }

  const existing = await inspectExistingSubmission({
    client: options.client,
    upstreamRepo: options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO,
    forkRepo: DEFAULT_FORK_REPO,
    branchName: buildUpdateBranchName(resolved.tag, resolved.commitSha),
    sourceRepo: resolved.sourceRepo,
    registryId: options.registryId ?? DEFAULT_PLUGIN_REGISTRY_ID,
    recordPath: options.recordPath ?? DEFAULT_REGISTRY_RECORD_PATH,
    pluginTitle: title,
    commitSha: resolved.commitSha,
    maxPages: options.maxUpstreamPages ?? MAX_UPSTREAM_PAGES,
  });
  if (existing.kind !== "clear") {
    return {
      status:
        existing.kind === "duplicate"
          ? existing.anyOpen
            ? "duplicate_open"
            : "duplicate_closed"
          : existing.kind === "branch_exists"
            ? "blocked_branch_exists"
            : "unknown_upstream",
      mode: options.mode,
      exitCode: existing.kind === "duplicate" && existing.anyOpen ? 0 : 1,
      reason: `${existing.reason} Submission link is withheld.`,
      resolved,
      approvedRecord: upstream.approvedRecord,
      duplicates: existing.kind === "duplicate" ? existing.matches : [],
    };
  }

  const submissionUrl = buildSubmissionIssueUrl({
    upstreamRepo: options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO,
    template: DEFAULT_TEMPLATE_NAME,
    labels: ["submission"],
    title,
    sourceUrl: resolved.commitSourceUrl,
  });

  return {
    status: "ready",
    mode: options.mode,
    exitCode: 0,
    reason: `Dry-run verification passed for published stable release ${resolved.tag} (${resolved.commitSha}). Manual submission draft link is ready below.`,
    resolved,
    approvedRecord: upstream.approvedRecord,
    duplicates: [],
    submissionUrl,
    prefill: {
      title,
      source: resolved.commitSourceUrl,
      template: DEFAULT_TEMPLATE_NAME,
      labels: ["submission"],
      manualCategories: DEFAULT_CATEGORIES,
    },
  };
}

export function renderStepSummary(result: SubmissionPreparationResult): string {
  const modeLabel =
    result.mode === "workflow_dispatch_dry_run"
      ? "Dry-run (`workflow_dispatch`)"
      : result.mode === "manual_recovery"
        ? "Manual version-bound recovery (`workflow_dispatch`)"
        : result.mode === "scheduled_reconcile"
          ? "Scheduled reconciliation (`schedule`)"
          : "Release published (`release`)";

  const lines: string[] = [
    "## Paseo Registry Submission Check",
    "",
    `- **Mode:** ${modeLabel}`,
    `- **Status:** \`${result.status}\``,
    `- **Details:** ${result.reason}`,
  ];

  if (result.resolved) {
    lines.push(
      `- **Release Tag:** \`${result.resolved.tag}\` ([release](${result.resolved.releaseUrl}), [tag tree](${result.resolved.tagSourceUrl}))`,
      `- **Exact Commit SHA:** \`${result.resolved.commitSha}\` ([commit tree](${result.resolved.commitSourceUrl}))`,
      `- **Distribution:** GitHub source only (\`package.json\` \`"private": true\`, no npm publish)`,
    );
  }

  if (result.approvedRecord) {
    const tagPart = result.approvedRecord.tag ? ` (\`${result.approvedRecord.tag}\`)` : "";
    const reviewPart = result.approvedRecord.reviewUrl
      ? ` — [review PR](${result.approvedRecord.reviewUrl})`
      : "";
    lines.push(
      `- **Currently Approved Upstream:** \`${result.approvedRecord.id}\` at \`${result.approvedRecord.commit}\`${tagPart}${reviewPart}`,
    );
  }

  lines.push("");

  if (result.status === "ready" && result.submissionUrl && result.prefill) {
    lines.push(
      "### Next Step (Single Manual Submit Click)",
      "",
      `[Open prefilled Paseo plugin submission form](${result.submissionUrl})`,
      "",
      "Before clicking **Create** / **Submit new issue** on GitHub, confirm these fields:",
      "",
      `1. **Title (prefilled):** \`${result.prefill.title}\``,
      `2. **Source (prefilled exact commit):** \`${result.prefill.source}\``,
      `3. **Categories (manual selection required):** tick **${result.prefill.manualCategories[0]}** and **${result.prefill.manualCategories[1]}** (GitHub Issue Forms do not reliably prefill checkboxes via URL query parameters; do not assume they are pre-checked).`,
      `4. **Submit once:** click **Create** to open the submission issue. The \`getpaseo/plugins\` bot will open the review PR and upstream review/merge proceeds normally.`,
      "",
      "> This workflow performed read-only verification only. It did not create an upstream issue, PR, tag, release, or npm package.",
      ">",
      "> The link reflects the state at the time of this check. Do not submit while a release or recovery run for this plugin is queued or running.",
    );
  } else {
    lines.push(
      "### Submission Link Withheld",
      "",
      "No submission link was generated for this run.",
    );

    if (result.duplicates && result.duplicates.length > 0) {
      lines.push("", "**Existing open upstream items:**", "");
      for (const item of result.duplicates) {
        const label = item.kind === "pull_request" ? "PR" : "Issue";
        lines.push(
          `- ${label} [#${item.number}](${item.url}) — ${sanitizeForDisplay(item.title)} (matched by: \`${item.matchedBy.join(", ")}\`)`,
        );
      }
    }

    if (result.status === "unknown_upstream") {
      lines.push(
        "",
        "Because `getpaseo/plugins` could not be verified, the submission link was safely withheld. Once upstream GitHub API access recovers, re-run this workflow via manual `workflow_dispatch` with the published release tag.",
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

function encodeRefPath(refPath: string): string {
  return refPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildFallbackManualSubmissionUrl(
  sourceRepo: string,
  tag: string,
  commitSha: string,
  upstreamRepo = DEFAULT_UPSTREAM_REPO,
): string | undefined {
  try {
    const urls = buildSourceUrls(sourceRepo, tag, commitSha);
    return buildSubmissionIssueUrl({
      upstreamRepo,
      template: DEFAULT_TEMPLATE_NAME,
      labels: ["submission"],
      title: DEFAULT_PLUGIN_TITLE,
      sourceUrl: urls.commitSourceUrl,
    });
  } catch {
    return undefined;
  }
}

function defaultSetupInstructions(forkRepo: string, upstreamRepo: string): string[] {
  return [
    `Create a public fork of ${upstreamRepo} at ${forkRepo} (keeping main clean and tracking ${upstreamRepo}:main).`,
    `Create a classic GitHub PAT with ONLY the "${REQUIRED_PAT_SCOPE}" scope (no private "repo", "workflow", "delete_repo", or org/admin scopes). Note: GitHub classic PAT "${REQUIRED_PAT_SCOPE}" grants write access across all public repositories owned by the token account.`,
    `Store that token in repository Actions secret "${DEFAULT_PR_TOKEN_ENV}" on ${DEFAULT_SOURCE_REPO}.`,
    "Until setup is complete, use the manual submission link if one is shown below (tick Sidebar and Utils manually before clicking Create).",
  ];
}

function extractExactRefFromLookup(
  data: unknown,
  expectedFullRef: string,
): { found: true; sha: string; objectType: string } | { found: false } | { error: string } {
  const matchEntry = (entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const obj = entry as { ref?: unknown; object?: { type?: unknown; sha?: unknown } };
    if (obj.ref !== expectedFullRef) return null;
    if (typeof obj.object?.sha !== "string" || !COMMIT_SHA_RE.test(obj.object.sha)) {
      return { error: `Git ref ${expectedFullRef} returned an invalid object SHA.` };
    }
    return {
      found: true as const,
      sha: obj.object.sha,
      objectType: typeof obj.object.type === "string" ? obj.object.type : "unknown",
    };
  };

  if (Array.isArray(data)) {
    for (const item of data) {
      const matched = matchEntry(item);
      if (matched) return matched;
    }
    return { found: false };
  }
  const matched = matchEntry(data);
  if (matched) return matched;
  return { found: false };
}

const SCHEDULED_SKIPS: ReadonlySet<UpdatePrStatus> = new Set([
  "duplicate_closed",
  "blocked_branch_exists",
  "blocked_prior_attempt",
  "blocked_stale_release",
  "blocked_missing_token",
  "blocked_fork_missing",
]);

export async function openUpstreamUpdatePr(options: {
  mode: WorkflowMode;
  sourceRepo: string;
  expectedSourceRepo?: string;
  upstreamRepo?: string;
  forkRepo?: string;
  recordPath?: string;
  registryId?: string;
  pluginTitle?: string;
  tag: string;
  expectedCommit: string;
  eventName?: string;
  eventRef?: string;
  eventSha?: string;
  confirmOpenPr?: string;
  readToken?: string;
  prToken?: string;
  apiBase?: string;
  fetchImpl?: WriteFetchLike;
  timeoutMs?: number;
  maxUpstreamPages?: number;
  /** Run every read-only eligibility check and stop before the PAT is needed. */
  preflightOnly?: boolean;
}): Promise<UpdatePrResult> {
  const expectedSourceRepo = options.expectedSourceRepo ?? DEFAULT_SOURCE_REPO;
  const upstreamRepo = options.upstreamRepo ?? DEFAULT_UPSTREAM_REPO;
  const forkRepo = options.forkRepo ?? DEFAULT_FORK_REPO;
  const recordPath = options.recordPath ?? DEFAULT_REGISTRY_RECORD_PATH;
  const registryId = options.registryId ?? DEFAULT_PLUGIN_REGISTRY_ID;
  const pluginTitle = options.pluginTitle ?? DEFAULT_PLUGIN_TITLE;
  const maxPages = options.maxUpstreamPages ?? MAX_UPSTREAM_PAGES;
  const secretsToRedact = [options.prToken, options.readToken];

  // Manual fallback is offered only while it is proven that nothing was written and
  // no submission exists: set after the preflight, cleared before the first write.
  let safeFallbackUrl: string | undefined;
  let writeAttempted = false;
  const beginWrite = () => {
    writeAttempted = true;
    safeFallbackUrl = undefined;
  };
  const automatic = options.mode === "release" || options.mode === "scheduled_reconcile";
  const finish = (res: UpdatePrResult): UpdatePrResult => ({
    ...res,
    ...(safeFallbackUrl && res.exitCode === 1 ? { fallbackSubmissionUrl: safeFallbackUrl } : {}),
    // An hourly run that changes nothing because a person has to act is a skip, not a failure.
    ...(options.mode === "scheduled_reconcile" && !writeAttempted && SCHEDULED_SKIPS.has(res.status)
      ? { exitCode: 0 as const }
      : {}),
    reason: redactSecrets(res.reason, secretsToRedact),
    ...(res.prBody ? { prBody: redactSecrets(res.prBody, secretsToRedact) } : {}),
  });

  // 1. Strict mode gate: dry-run workflow_dispatch MUST NEVER write.
  if (options.mode === "workflow_dispatch_dry_run") {
    return finish({
      status: "blocked_dry_run_mode",
      mode: options.mode,
      exitCode: 1,
      reason:
        "Refused write in workflow_dispatch_dry_run mode. Dry-run verification is strictly nonwriting.",
    });
  }

  // 2. Canonical repository, destination, path, tag, and commit validation before ANY network call.
  const sourceCheck = validateRepoSlug(options.sourceRepo);
  if (!sourceCheck.ok) {
    return finish({
      status: "blocked_invalid_input",
      mode: options.mode,
      exitCode: 1,
      reason: sourceCheck.reason,
    });
  }
  if (sourceCheck.full.toLowerCase() !== expectedSourceRepo.toLowerCase()) {
    return finish({
      status: "blocked_untrusted_repository",
      mode: options.mode,
      exitCode: 1,
      reason: `Repository "${sourceCheck.full}" does not match canonical repository "${expectedSourceRepo}" (forks are blocked).`,
    });
  }

  const upstreamCheck = validateRepoSlug(upstreamRepo);
  if (!upstreamCheck.ok) {
    return finish({
      status: "blocked_invalid_input",
      mode: options.mode,
      exitCode: 1,
      reason: upstreamCheck.reason,
    });
  }
  const forkCheck = validateRepoSlug(forkRepo);
  if (!forkCheck.ok) {
    return finish({
      status: "blocked_invalid_input",
      mode: options.mode,
      exitCode: 1,
      reason: forkCheck.reason,
    });
  }
  if (recordPath !== DEFAULT_REGISTRY_RECORD_PATH) {
    return finish({
      status: "blocked_invalid_input",
      mode: options.mode,
      exitCode: 1,
      reason: `Refused write path "${sanitizeForDisplay(recordPath)}"; only "${DEFAULT_REGISTRY_RECORD_PATH}" is allowed.`,
    });
  }

  const tagCheck = validateStableTag(options.tag);
  if (!tagCheck.ok) {
    return finish({
      status: "blocked_not_stable_release",
      mode: options.mode,
      exitCode: 1,
      reason: tagCheck.reason,
    });
  }
  const commitCheck = validateCommitSha(options.expectedCommit);
  if (!commitCheck.ok) {
    return finish({
      status: "blocked_invalid_input",
      mode: options.mode,
      exitCode: 1,
      reason: commitCheck.reason,
    });
  }

  if (options.mode === "manual_recovery") {
    const expectedConfirm = `open-pr:${tagCheck.tag}`;
    if (options.confirmOpenPr !== expectedConfirm) {
      return finish({
        status: "blocked_invalid_input",
        mode: options.mode,
        exitCode: 1,
        reason: `Manual recovery requires exact confirmation "${expectedConfirm}".`,
      });
    }
  }

  const branchName = buildUpdateBranchName(tagCheck.tag, commitCheck.sha);
  const context = { mode: options.mode, forkRepo: forkCheck.full, branchName };

  // 3. Re-verify published stable release & tag stability on source repo (read-only).
  const readFetch: FetchLike | undefined = options.fetchImpl
    ? (url, init) => options.fetchImpl!(url, init)
    : undefined;
  const readClient = new GitHubReadOnlyClient({
    apiBase: options.apiBase,
    token: options.readToken,
    fetchImpl: readFetch,
    timeoutMs: options.timeoutMs,
  });
  const resolveSource = () =>
    resolveStableRelease({
      client: readClient,
      sourceRepo: sourceCheck.full,
      expectedSourceRepo,
      tag: tagCheck.tag,
      eventName: options.eventName,
      eventRef: options.eventRef,
      eventSha: options.eventSha,
      expectedCommit: commitCheck.sha,
    });
  const resolvedResult = await resolveSource();
  if (!resolvedResult.ok || !resolvedResult.resolved) {
    return finish({
      ...context,
      status:
        resolvedResult.status === "resolved" ? "blocked_unreachable" : resolvedResult.status,
      exitCode: 1,
      reason: resolvedResult.reason,
    });
  }
  const resolved = resolvedResult.resolved;

  // 4. Verify official upstream repo & exact main base SHA.
  const unknownUpstream = (reason: string) =>
    finish({ ...context, status: "unknown_upstream", exitCode: 1, reason, resolved });
  const upstreamRepoRes = await readClient.getJson<{
    private?: unknown;
    default_branch?: unknown;
  }>(`/repos/${upstreamCheck.full}`);
  if (!upstreamRepoRes.ok) {
    return unknownUpstream(
      `Unable to verify upstream repository ${upstreamCheck.full}: ${upstreamRepoRes.reason}`,
    );
  }
  if (
    upstreamRepoRes.data.private !== false ||
    upstreamRepoRes.data.default_branch !== DEFAULT_UPSTREAM_BASE_BRANCH
  ) {
    return unknownUpstream(
      `Upstream repository ${upstreamCheck.full} is not confirmed public with default branch "${DEFAULT_UPSTREAM_BASE_BRANCH}".`,
    );
  }
  const upstreamMainRefRes = await readClient.getJson<unknown>(
    `/repos/${upstreamCheck.full}/git/ref/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
  );
  if (!upstreamMainRefRes.ok) {
    return unknownUpstream(
      `Unable to resolve ${upstreamCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH}: ${upstreamMainRefRes.reason}`,
    );
  }
  const upstreamMainRef = extractExactRefFromLookup(
    upstreamMainRefRes.data,
    `refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
  );
  if ("error" in upstreamMainRef || !upstreamMainRef.found) {
    return unknownUpstream(
      "error" in upstreamMainRef
        ? upstreamMainRef.error
        : `Could not locate exact refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH} on ${upstreamCheck.full}.`,
    );
  }
  const upstreamBaseSha = upstreamMainRef.sha;
  const baseContext = { ...context, resolved, upstreamBaseSha };

  // 5. Read exact existing registry record at upstreamBaseSha and prepare exact minimal JSON update.
  const recordRes = await readClient.getJson<{
    sha?: unknown;
    path?: unknown;
    encoding?: unknown;
    content?: unknown;
  }>(`/repos/${upstreamCheck.full}/contents/${recordPath}?ref=${upstreamBaseSha}`);
  if (!recordRes.ok) {
    if (recordRes.kind === "not_found") {
      return finish({
        ...baseContext,
        status: "blocked_missing_upstream_record",
        exitCode: 1,
        reason: `Existing registry record ${upstreamCheck.full}/${recordPath} was not found at ${upstreamBaseSha}; direct update PR automation only updates existing approved records.`,
      });
    }
    return unknownUpstream(
      `Failed to read ${upstreamCheck.full}/${recordPath} at ${upstreamBaseSha}: ${recordRes.reason}`,
    );
  }
  const originalBlobSha =
    typeof recordRes.data.sha === "string" && COMMIT_SHA_RE.test(recordRes.data.sha)
      ? recordRes.data.sha
      : "";
  if (
    !originalBlobSha ||
    recordRes.data.path !== recordPath ||
    recordRes.data.encoding !== "base64" ||
    typeof recordRes.data.content !== "string"
  ) {
    return finish({
      ...baseContext,
      status: "blocked_upstream_record_changed",
      exitCode: 1,
      reason: `Upstream contents payload for ${recordPath} at ${upstreamBaseSha} was malformed or missing exact blob SHA.`,
    });
  }
  const recordUpdate = buildUpdatedRegistryRecord(
    Buffer.from(recordRes.data.content.replace(/\s+/g, ""), "base64").toString("utf8"),
    {
      expectedRegistryId: registryId,
      expectedSourceRepo: sourceCheck.full,
      tag: resolved.tag,
      commitSha: resolved.commitSha,
    },
  );
  if (!recordUpdate.ok) {
    return finish({
      ...baseContext,
      status: recordUpdate.status,
      exitCode: recordUpdate.status === "already_approved" ? 0 : 1,
      reason: recordUpdate.reason,
      previousCommit: recordUpdate.previousCommit,
      previousTag: recordUpdate.previousTag,
    });
  }
  const recordContext = {
    ...baseContext,
    previousCommit: recordUpdate.previousCommit,
    previousTag: recordUpdate.previousTag,
  };

  // Automatic modes submit only the newest release, and only past a known approved tag.
  if (automatic) {
    if (!recordUpdate.previousTag) {
      return finish({
        ...recordContext,
        status: "blocked_upstream_record_changed",
        exitCode: 1,
        reason: "Approved upstream record has no tag, so a newer version cannot be proven.",
      });
    }
    const newest = await selectLatestStableRelease({
      client: readClient,
      sourceRepo: sourceCheck.full,
      maxPages,
    });
    if (!newest.ok) {
      return finish({ ...recordContext, status: "unknown_source", exitCode: 1, reason: newest.reason });
    }
    if (newest.latest?.tag !== resolved.tag) {
      return finish({
        ...recordContext,
        status: "skipped_not_latest",
        exitCode: 0,
        reason: `${resolved.tag} is not the latest published stable release (${newest.latest?.tag ?? "none listed"}); a later scheduled run takes the latest.`,
      });
    }
  }

  // 6. Duplicate & collision guards (read-only, before the PAT is used at all).
  const existing = await inspectExistingSubmission({
    client: readClient,
    upstreamRepo: upstreamCheck.full,
    forkRepo: forkCheck.full,
    branchName,
    sourceRepo: sourceCheck.full,
    registryId,
    recordPath,
    pluginTitle,
    commitSha: resolved.commitSha,
    maxPages,
  });
  if (existing.kind === "duplicate") {
    return finish({
      ...recordContext,
      status: existing.anyOpen ? "duplicate_open" : "duplicate_closed",
      exitCode: existing.anyOpen ? 0 : 1,
      reason: existing.reason,
      duplicates: existing.matches,
    });
  }
  if (existing.kind === "branch_exists") {
    return finish({
      ...recordContext,
      status: "blocked_branch_exists",
      exitCode: 1,
      reason: existing.reason,
    });
  }
  if (existing.kind === "unknown") {
    return finish({
      ...recordContext,
      status: existing.side === "fork" ? "unknown_fork_state" : "unknown_upstream",
      exitCode: 1,
      reason: existing.reason,
    });
  }
  if (automatic) {
    const history = await inspectAutomationHistory({
      client: readClient,
      upstreamRepo: upstreamCheck.full,
      forkRepo: forkCheck.full,
      sourceRepo: sourceCheck.full,
      registryId,
      tag: resolved.tag,
      version: resolved.version,
      commitSha: resolved.commitSha,
      maxPages,
    });
    if (history.kind !== "clear") {
      return finish({
        ...recordContext,
        status:
          history.kind === "prior_attempt"
            ? "blocked_prior_attempt"
            : history.side === "fork"
              ? "unknown_fork_state"
              : "unknown_upstream",
        exitCode: 1,
        reason: history.reason,
      });
    }
  }
  if (options.preflightOnly) {
    return finish({
      ...recordContext,
      status: "ready_to_submit",
      exitCode: 0,
      reason: `${resolved.tag} (${resolved.commitSha}) is the latest release, newer than the approved record, with no open or earlier submission.`,
    });
  }
  safeFallbackUrl = buildFallbackManualSubmissionUrl(
    sourceCheck.full,
    tagCheck.tag,
    commitCheck.sha,
    upstreamCheck.full,
  );

  // 7. Token presence gate.
  const prToken = options.prToken?.trim() ?? "";
  if (!prToken) {
    return finish({
      ...recordContext,
      status: "blocked_missing_token",
      exitCode: 1,
      reason: `Secret "${DEFAULT_PR_TOKEN_ENV}" is not configured; automated upstream PR creation is skipped fail-closed. Complete initial setup or use the manual submission fallback.`,
      setupInstructions: defaultSetupInstructions(forkCheck.full, upstreamCheck.full),
    });
  }
  const writeClient = new GitHubPrWriteClient({
    token: prToken,
    forkRepo: forkCheck.full,
    upstreamRepo: upstreamCheck.full,
    recordPath,
    verifiedBaseSha: upstreamBaseSha,
    apiBase: options.apiBase,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  });

  // 8. Verify PAT actor identity and classic public_repo-only OAuth scope (read-only GET /user).
  const userRes = await writeClient.getJson<{ login?: unknown }>("/user");
  if (!userRes.ok) {
    return finish({
      ...recordContext,
      status:
        userRes.status === 401 || userRes.status === 403
          ? "blocked_token_permissions"
          : "unknown_fork_state",
      exitCode: 1,
      reason: `Unable to verify ${DEFAULT_PR_TOKEN_ENV} identity via /user: ${userRes.reason}`,
    });
  }
  const actorLogin = typeof userRes.data.login === "string" ? userRes.data.login : "";
  if (actorLogin.toLowerCase() !== forkCheck.owner.toLowerCase()) {
    return finish({
      ...recordContext,
      status: "blocked_token_identity",
      exitCode: 1,
      reason: `${DEFAULT_PR_TOKEN_ENV} authenticated as "${sanitizeForDisplay(actorLogin || "unknown")}", expected "${forkCheck.owner}".`,
    });
  }
  const scopeCheck = validateOAuthScopesHeader(userRes.headers.get("x-oauth-scopes"));
  if (!scopeCheck.ok) {
    return finish({
      ...recordContext,
      status: "blocked_excessive_token_scope",
      exitCode: 1,
      reason: scopeCheck.reason,
      setupInstructions: defaultSetupInstructions(forkCheck.full, upstreamCheck.full),
    });
  }

  // 9. Verify dedicated fork exists, is public, is a fork of official upstream, and grants push access.
  const forkRepoRes = await writeClient.getJson<{
    private?: unknown;
    fork?: unknown;
    default_branch?: unknown;
    parent?: { full_name?: unknown } | null;
    source?: { full_name?: unknown } | null;
    permissions?: { push?: unknown } | null;
  }>(`/repos/${forkCheck.full}`);
  if (!forkRepoRes.ok) {
    if (forkRepoRes.kind === "not_found") {
      return finish({
        ...recordContext,
        status: "blocked_fork_missing",
        exitCode: 1,
        reason: `Dedicated fork ${forkCheck.full} does not exist yet (HTTP 404). Create the public fork of ${upstreamCheck.full} first.`,
        setupInstructions: defaultSetupInstructions(forkCheck.full, upstreamCheck.full),
      });
    }
    return finish({
      ...recordContext,
      status:
        forkRepoRes.status === 401 || forkRepoRes.status === 403
          ? "blocked_token_permissions"
          : "unknown_fork_state",
      exitCode: 1,
      reason: `Unable to verify fork ${forkCheck.full}: ${forkRepoRes.reason}`,
    });
  }
  const parentName =
    typeof forkRepoRes.data.parent?.full_name === "string"
      ? forkRepoRes.data.parent.full_name
      : "";
  const sourceName =
    typeof forkRepoRes.data.source?.full_name === "string"
      ? forkRepoRes.data.source.full_name
      : "";
  if (
    forkRepoRes.data.private !== false ||
    forkRepoRes.data.fork !== true ||
    parentName.toLowerCase() !== upstreamCheck.full.toLowerCase() ||
    (sourceName && sourceName.toLowerCase() !== upstreamCheck.full.toLowerCase()) ||
    forkRepoRes.data.default_branch !== DEFAULT_UPSTREAM_BASE_BRANCH
  ) {
    return finish({
      ...recordContext,
      status: "blocked_fork_conflict",
      exitCode: 1,
      reason: `Repository ${forkCheck.full} is not a clean public fork of ${upstreamCheck.full} (branch "${DEFAULT_UPSTREAM_BASE_BRANCH}"); refusing to write.`,
      setupInstructions: defaultSetupInstructions(forkCheck.full, upstreamCheck.full),
    });
  }
  if (forkRepoRes.data.permissions?.push !== true) {
    return finish({
      ...recordContext,
      status: "blocked_token_permissions",
      exitCode: 1,
      reason: `${DEFAULT_PR_TOKEN_ENV} does not report push permission on ${forkCheck.full}.`,
    });
  }

  // 10. Fork main must equal the verified base, or be purely behind it before a fast-forward.
  const forkFailure = (status: UpdatePrStatus, reason: string) =>
    finish({ ...recordContext, status, exitCode: 1, reason });
  const manualSync = `Nothing else was written. If ${upstreamBaseSha} is not available in ${forkCheck.full}, sync its ${DEFAULT_UPSTREAM_BASE_BRANCH} by hand without discarding commits, then re-run.`;
  const readForkMain = async () => {
    const res = await writeClient.getJson<unknown>(
      `/repos/${forkCheck.full}/git/ref/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
    );
    if (!res.ok) return { error: res.reason };
    const ref = extractExactRefFromLookup(res.data, `refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`);
    if ("error" in ref) return { error: ref.error };
    if (!ref.found) return { error: `missing refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}` };
    if (ref.objectType !== "commit") return { error: "fork main does not point at a commit" };
    return { sha: ref.sha };
  };
  const forkMain = await readForkMain();
  if (forkMain.sha === undefined) {
    return forkFailure(
      "unknown_fork_state",
      `Unable to read ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH}: ${forkMain.error}`,
    );
  }
  if (forkMain.sha !== upstreamBaseSha) {
    const compareRes = await writeClient.getJson<{
      status?: unknown;
      ahead_by?: unknown;
      behind_by?: unknown;
      merge_base_commit?: { sha?: unknown } | null;
    }>(`/repos/${forkCheck.full}/compare/${upstreamBaseSha}...${forkMain.sha}`);
    if (!compareRes.ok) {
      return forkFailure(
        "unknown_fork_state",
        `Unable to prove ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH} is behind upstream: ${compareRes.reason}. ${manualSync}`,
      );
    }
    const compare = compareRes.data;
    if (
      compare.status !== "behind" ||
      compare.ahead_by !== 0 ||
      typeof compare.behind_by !== "number" ||
      !(compare.behind_by > 0) ||
      compare.merge_base_commit?.sha !== forkMain.sha
    ) {
      return forkFailure(
        compare.status === "diverged" || compare.status === "ahead"
          ? "blocked_fork_diverged"
          : "unknown_fork_state",
        `Fork ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH} is not purely behind ${upstreamBaseSha} (compare status "${sanitizeForDisplay(String(compare.status ?? ""))}"); refusing to sync or force.`,
      );
    }

    // Non-force ref update: GitHub applies it only as a fast-forward, so a fork main that
    // moved after the compare cannot lose commits or gain a merge commit. No other sync path.
    beginWrite();
    const syncRes = await writeClient.patchJson<unknown>(
      `/repos/${forkCheck.full}/git/refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
      { sha: upstreamBaseSha, force: false },
    );
    if (!syncRes.ok) {
      if (syncRes.ambiguous) {
        return forkFailure(
          "ambiguous_write_state",
          `Fast-forward of ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH} ended ambiguously: ${syncRes.reason}. No retry, branch or PR.`,
        );
      }
      return forkFailure(
        syncRes.status === 401 || syncRes.status === 403
          ? "blocked_token_permissions"
          : "blocked_fork_sync_rejected",
        `GitHub rejected the non-force update of ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH}: ${syncRes.reason}. ${manualSync}`,
      );
    }
    const patched = extractExactRefFromLookup(
      syncRes.data,
      `refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH}`,
    );
    if (
      Array.isArray(syncRes.data) ||
      "error" in patched ||
      !patched.found ||
      patched.objectType !== "commit" ||
      patched.sha !== upstreamBaseSha
    ) {
      return forkFailure(
        "ambiguous_write_state",
        `Fast-forward response did not confirm refs/heads/${DEFAULT_UPSTREAM_BASE_BRANCH} at commit ${upstreamBaseSha}. No branch or PR was created.`,
      );
    }
    const synced = await readForkMain();
    if (synced.sha !== upstreamBaseSha) {
      return forkFailure(
        "ambiguous_write_state",
        `Readback after fast-forward did not confirm ${forkCheck.full}:${DEFAULT_UPSTREAM_BASE_BRANCH} at ${upstreamBaseSha} (${synced.sha ?? synced.error}). No branch or PR was created.`,
      );
    }
  }

  // 11. Create exact deterministic branch on fork (POST only; never force-push, never retry).
  beginWrite();
  const createRefRes = await writeClient.postJson<{
    ref?: unknown;
    object?: { sha?: unknown };
  }>(`/repos/${forkCheck.full}/git/refs`, {
    ref: `refs/heads/${branchName}`,
    sha: upstreamBaseSha,
  });
  if (!createRefRes.ok) {
    if (createRefRes.status === 422) {
      return finish({
        ...baseContext,
        status: "blocked_branch_exists",
        exitCode: 1,
        reason: `Branch creation rejected (HTTP 422) for ${forkCheck.full}:${branchName}; refusing to overwrite or retry.`,
      });
    }
    // Read-only diagnostic readback without retrying or proceeding.
    const diagBranchRes = await writeClient.getJson<unknown>(
      `/repos/${forkCheck.full}/git/ref/heads/${encodeRefPath(branchName)}`,
    );
    const diagNote = diagBranchRes.ok
      ? " Diagnostic readback observed the branch ref on fork; inspect manually before retrying."
      : " Diagnostic readback did not confirm the branch ref.";
    return finish({
      ...baseContext,
      status: "ambiguous_write_state",
      exitCode: 1,
      reason: `Branch creation failed ambiguously for ${forkCheck.full}:${branchName}: ${createRefRes.reason}.${diagNote} No retry and no PR creation were attempted.`,
    });
  }
  if (
    createRefRes.data.ref !== `refs/heads/${branchName}` ||
    createRefRes.data.object?.sha !== upstreamBaseSha
  ) {
    return finish({
      ...baseContext,
      status: "ambiguous_write_state",
      exitCode: 1,
      reason: `Branch creation response did not confirm exact refs/heads/${branchName} at ${upstreamBaseSha}; stopping without committing or opening a PR.`,
    });
  }

  // 12. Commit exact single-file update on the new branch (PUT only, exact blob SHA).
  const updateFileRes = await writeClient.putJson<{
    content?: { path?: unknown; sha?: unknown };
    commit?: { sha?: unknown };
  }>(`/repos/${forkCheck.full}/contents/${recordPath}`, {
    message: `Update ${registryId} to ${resolved.tag}`,
    content: Buffer.from(recordUpdate.updatedJson, "utf8").toString("base64"),
    sha: originalBlobSha,
    branch: branchName,
  });
  if (!updateFileRes.ok) {
    return finish({
      ...recordContext,
      status: "ambiguous_write_state",
      exitCode: 1,
      reason: `Single-file commit failed for ${forkCheck.full}/${recordPath} on ${branchName}: ${updateFileRes.reason}. Stopped before opening any PR (no retry, no branch deletion).`,
    });
  }
  const updatedCommitSha =
    typeof updateFileRes.data.commit?.sha === "string" &&
    COMMIT_SHA_RE.test(updateFileRes.data.commit.sha)
      ? updateFileRes.data.commit.sha
      : "";
  const updatedBlobSha = gitBlobSha1(recordUpdate.updatedJson);
  if (
    !updatedCommitSha ||
    updatedCommitSha === upstreamBaseSha ||
    updateFileRes.data.content?.path !== recordPath ||
    updateFileRes.data.content?.sha !== updatedBlobSha
  ) {
    return finish({
      ...recordContext,
      status: "ambiguous_write_state",
      exitCode: 1,
      reason: `Single-file commit response did not confirm a new commit with the expected content for ${recordPath}; stopped before opening any PR.`,
    });
  }
  const commitContext = { ...recordContext, updatedCommitSha };

  // 13. Prove head, parent, one-file content, upstream record and source tag before the PR.
  const commitProof = await verifyUpdateCommit({
    forkClient: writeClient,
    upstreamClient: readClient,
    upstreamRepo: upstreamCheck.full,
    forkRepo: forkCheck.full,
    branchName,
    recordPath,
    baseSha: upstreamBaseSha,
    headSha: updatedCommitSha,
    expectedContent: recordUpdate.updatedJson,
    originalBlobSha,
  });
  const tagProof = commitProof.ok ? await resolveSource() : null;
  if (!commitProof.ok || !tagProof?.ok) {
    const why = !commitProof.ok ? commitProof.reason : `source tag re-check failed: ${tagProof?.reason}`;
    return finish({
      ...commitContext,
      status: "blocked_commit_unverified",
      exitCode: 1,
      reason: `Stopped before opening any PR: ${why}. No retry and no branch deletion.`,
    });
  }

  // 14. Open EXACTLY ONE PR (no auto-merge/approve/label/branch-delete), then read it back.
  const prTitle = `Update ${registryId} to ${resolved.tag}`;
  const prHead = `${forkCheck.owner}:${branchName}`;
  const prBody = buildUpdatePullRequestBody({
    registryId,
    recordPath,
    sourceRepo: sourceCheck.full,
    tag: resolved.tag,
    commitSha: resolved.commitSha,
    previousCommit: recordUpdate.previousCommit,
    previousTag: recordUpdate.previousTag,
    categories: recordUpdate.categories,
    mode: options.mode,
  });
  const createPrRes = await writeClient.postJson<RawGitHubPull>(
    `/repos/${upstreamCheck.full}/pulls`,
    {
      title: prTitle,
      head: prHead,
      base: DEFAULT_UPSTREAM_BASE_BRANCH,
      body: prBody,
      maintainer_can_modify: true,
    },
  );

  const expectedPr: ExpectedPullRequest = {
    upstreamRepo: upstreamCheck.full,
    forkRepo: forkCheck.full,
    actorLogin,
    branchName,
    headSha: updatedCommitSha,
  };
  const ambiguousPr = (reason: string) =>
    finish({
      ...commitContext,
      status: "ambiguous_pr_state",
      exitCode: 1,
      reason: `${reason} No retry and no second PR were attempted; inspect upstream PRs for ${prHead} before any further action.`,
    });

  let prNumber: number;
  let recoveredByReadback = false;
  if (createPrRes.ok) {
    const mismatches = pullRequestMismatches(createPrRes.data, expectedPr);
    if (mismatches.length > 0) {
      return ambiguousPr(`PR creation response did not match: ${mismatches.join(", ")}.`);
    }
    prNumber = createPrRes.data.number as number;
  } else {
    if (!createPrRes.ambiguous) {
      return ambiguousPr(`PR creation failed on ${upstreamCheck.full}: ${createPrRes.reason}.`);
    }
    // Ambiguous timeout / network / 5xx: NEVER retry POST /pulls. Read back exact head once.
    const listRes = await readClient.getPaginatedArray<RawGitHubPull>(
      `/repos/${upstreamCheck.full}/pulls?state=all&head=${encodeURIComponent(prHead)}&per_page=100`,
      maxPages,
    );
    const only = listRes.ok && listRes.items.length === 1 ? listRes.items[0] : undefined;
    if (!only || typeof only.number !== "number" || !Number.isInteger(only.number) || only.number <= 0) {
      return ambiguousPr(
        `PR creation failed ambiguously (${createPrRes.reason}) and readback did not find exactly one PR.`,
      );
    }
    prNumber = only.number;
    recoveredByReadback = true;
  }

  const readback = await verifyOpenedPullRequest({
    ...expectedPr,
    client: readClient,
    number: prNumber,
    recordPath,
    blobSha: updatedBlobSha,
  });
  if (!readback.ok) {
    return ambiguousPr(`${readback.reason}.`);
  }

  return finish({
    ...commitContext,
    status: "pr_created",
    exitCode: 0,
    reason: recoveredByReadback
      ? `PR creation response was ambiguous, but read-only readback verified exact PR #${prNumber} (${readback.url}) without retrying.`
      : `Opened and verified update PR #${prNumber} on ${upstreamCheck.full} (${prHead} -> ${DEFAULT_UPSTREAM_BASE_BRANCH}). Upstream reviewer owns review and merge.`,
    pullRequest: {
      number: prNumber,
      url: readback.url,
      title: readback.title ?? prTitle,
      head: prHead,
      base: DEFAULT_UPSTREAM_BASE_BRANCH,
      ...(recoveredByReadback ? { recoveredByReadback: true } : {}),
    },
    prBody,
  });
}

export interface ReconcilePlan {
  status: "candidate" | "skip" | "error";
  exitCode: 0 | 1;
  reason: string;
  releaseTag?: string;
  commitSha?: string;
}

// Cheap read-only decision made before any dependency install and without the PAT.
export async function planReconciliation(options: {
  sourceRepo: string;
  readToken?: string;
  fetchImpl?: WriteFetchLike;
  maxPages?: number;
}): Promise<ReconcilePlan> {
  const readFetch: FetchLike | undefined = options.fetchImpl
    ? (url, init) => options.fetchImpl!(url, init)
    : undefined;
  const client = new GitHubReadOnlyClient({ token: options.readToken, fetchImpl: readFetch });
  const error = (reason: string): ReconcilePlan => ({ status: "error", exitCode: 1, reason });
  const skip = (reason: string): ReconcilePlan => ({ status: "skip", exitCode: 0, reason });

  const newest = await selectLatestStableRelease({
    client,
    sourceRepo: options.sourceRepo,
    maxPages: options.maxPages,
  });
  if (!newest.ok) return error(newest.reason);
  if (!newest.latest) return skip("No published stable release exists.");

  const resolved = await resolveStableRelease({
    client,
    sourceRepo: options.sourceRepo,
    tag: newest.latest.tag,
  });
  if (!resolved.ok || !resolved.resolved) return error(resolved.reason);

  const check = await openUpstreamUpdatePr({
    mode: "scheduled_reconcile",
    preflightOnly: true,
    sourceRepo: options.sourceRepo,
    tag: resolved.resolved.tag,
    expectedCommit: resolved.resolved.commitSha,
    readToken: options.readToken,
    fetchImpl: options.fetchImpl,
    maxUpstreamPages: options.maxPages,
  });
  if (check.status !== "ready_to_submit") {
    return check.exitCode === 0
      ? skip(`${check.status}: ${check.reason}`)
      : error(`${check.status}: ${check.reason}`);
  }

  const fork = await client.getJson<unknown>(`/repos/${DEFAULT_FORK_REPO}`);
  if (!fork.ok) {
    return fork.kind === "not_found"
      ? skip(`Initial setup is incomplete: ${DEFAULT_FORK_REPO} does not exist.`)
      : error(`Unable to check ${DEFAULT_FORK_REPO}: ${fork.reason}`);
  }
  return {
    status: "candidate",
    exitCode: 0,
    reason: check.reason,
    releaseTag: resolved.resolved.tag,
    commitSha: resolved.resolved.commitSha,
  };
}

export function renderUpdatePrStepSummary(result: UpdatePrResult): string {
  const modeLabel =
    result.mode === "manual_recovery"
      ? "Manual version-bound recovery (`workflow_dispatch`)"
      : result.mode === "workflow_dispatch_dry_run"
        ? "Dry-run (`workflow_dispatch`)"
        : result.mode === "scheduled_reconcile"
          ? "Scheduled reconciliation (`schedule`)"
          : "Release published (`release`)";

  const lines: string[] = [
    "## Paseo Registry Direct Update PR",
    "",
    `- **Mode:** ${modeLabel}`,
    `- **Status:** \`${result.status}\``,
    `- **Details:** ${result.reason}`,
  ];

  if (result.resolved) {
    lines.push(
      `- **Release Tag:** \`${result.resolved.tag}\` ([release](${result.resolved.releaseUrl}))`,
      `- **Exact Commit SHA:** \`${result.resolved.commitSha}\` ([commit tree](${result.resolved.commitSourceUrl}))`,
    );
  }
  if (result.forkRepo && result.branchName) {
    lines.push(`- **Fork Branch:** \`${result.forkRepo}:${result.branchName}\``);
  }
  if (result.upstreamBaseSha) {
    lines.push(`- **Upstream Base SHA:** \`${result.upstreamBaseSha}\``);
  }

  lines.push("");

  if (result.status === "pr_created" && result.pullRequest) {
    lines.push(
      "### Upstream Update PR Opened",
      "",
      `- **Pull Request:** [#${result.pullRequest.number}](${result.pullRequest.url}) — ${sanitizeForDisplay(result.pullRequest.title)}`,
      `- **Head -> Base:** \`${result.pullRequest.head}\` -> \`${result.pullRequest.base}\``,
      "- **Changed Path:** `plugins/plaonn/poolside.json` only (`artifact.commit`, `artifact.tag`, `repository.commit`)",
      "- **Ownership:** Upstream `getpaseo/plugins` reviewer owns review, updating `review`/`reviewedAt`, and merge. This workflow performed no auto-merge, approval, labeling, or branch deletion.",
    );
    if (result.pullRequest.recoveredByReadback) {
      lines.push(
        "- **Readback Note:** The PR creation HTTP call ended ambiguously, and read-only readback confirmed this exact PR without retrying.",
      );
    }
  } else {
    lines.push("### No Upstream PR Created", "");
    if (result.duplicates && result.duplicates.length > 0) {
      lines.push("**Existing upstream items detected:**", "");
      for (const item of result.duplicates) {
        const label = item.kind === "pull_request" ? "PR" : "Issue";
        lines.push(
          `- ${label} [#${item.number}](${item.url}) — ${sanitizeForDisplay(item.title)} (matched by: \`${item.matchedBy.join(", ")}\`)`,
        );
      }
      lines.push("");
    }
    if (result.setupInstructions && result.setupInstructions.length > 0) {
      lines.push("**Required initial setup:**", "");
      for (const step of result.setupInstructions) {
        lines.push(`1. ${step}`);
      }
      lines.push("");
    }
    if (result.fallbackSubmissionUrl) {
      lines.push(
        "**Manual submission link fallback:**",
        "",
        `[Open prefilled Paseo plugin submission form](${result.fallbackSubmissionUrl}) (tick **Sidebar** and **Utils** manually before clicking **Create**).`,
      );
    } else if (result.exitCode !== 0) {
      lines.push(
        "Manual submission link is withheld: this run could not confirm that nothing was written and no submission exists. Inspect the fork branch and upstream issues/PRs before submitting manually or re-running.",
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

function writeSummaryFile(markdown: string, summaryPath?: string): void {
  if (summaryPath) {
    appendFileSync(summaryPath, markdown, "utf8");
  }
}

function writeOutputFile(outputs: Record<string, string>, outputPath?: string): void {
  if (!outputPath) return;
  const lines = Object.entries(outputs).map(([key, value]) => {
    if (/[\r\n]/.test(value)) {
      throw new Error(`Refusing multiline GITHUB_OUTPUT value for ${key}`);
    }
    return `${key}=${value}`;
  });
  appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
}

function parseCliArgs(argv: string[]): {
  command: string;
  flags: Record<string, string>;
} {
  const [command = "", ...rest] = argv;
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--")) {
      flags[key] = "true";
    } else {
      flags[key] = value;
      i += 1;
    }
  }
  return { command, flags };
}

export async function runCli(
  argv: string[],
  deps?: {
    fetchImpl?: FetchLike | WriteFetchLike;
    env?: Record<string, string | undefined>;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  },
): Promise<number> {
  const env = deps?.env ?? process.env;
  const secretsToRedact = [env.GITHUB_TOKEN, env[DEFAULT_PR_TOKEN_ENV]];
  const rawStdout = deps?.stdout ?? ((line: string) => console.log(line));
  const rawStderr = deps?.stderr ?? ((line: string) => console.error(line));
  const stdout = (line: string) => rawStdout(redactSecrets(line, secretsToRedact));
  const stderr = (line: string) => rawStderr(redactSecrets(line, secretsToRedact));

  const { command, flags } = parseCliArgs(argv);
  const eventName = flags["event-name"] ?? env.GITHUB_EVENT_NAME ?? "";
  const isRecovery = env.RECOVERY_MODE === "true";
  const mode: WorkflowMode =
    eventName === "workflow_dispatch"
      ? isRecovery
        ? "manual_recovery"
        : "workflow_dispatch_dry_run"
      : eventName === "schedule"
        ? "scheduled_reconcile"
        : "release";
  const sourceRepo = flags["source-repo"] ?? env.GITHUB_REPOSITORY ?? DEFAULT_SOURCE_REPO;
  const tag = flags.tag ?? env.RELEASE_TAG ?? "";
  const eventRef = flags["event-ref"] ?? env.GITHUB_REF;
  const eventSha = flags["event-sha"] ?? env.GITHUB_SHA;
  const token = env.GITHUB_TOKEN;
  const readFetch: FetchLike | undefined = deps?.fetchImpl
    ? (url, init) => (deps.fetchImpl as WriteFetchLike)(url, init)
    : undefined;
  const client = new GitHubReadOnlyClient({ token, fetchImpl: readFetch });

  if (command === "resolve") {
    const res = await resolveStableRelease({
      client,
      sourceRepo,
      tag,
      eventName,
      eventRef,
      eventSha,
      expectedCommit: flags["expected-commit"] ?? env.EXPECTED_COMMIT_SHA,
    });
    if (!res.ok || !res.resolved) {
      const failureResult: SubmissionPreparationResult = {
        status: res.status === "resolved" ? "blocked_unreachable" : res.status,
        mode,
        exitCode: 1,
        reason: res.reason,
      };
      writeSummaryFile(
        redactSecrets(renderStepSummary(failureResult), secretsToRedact),
        env.GITHUB_STEP_SUMMARY,
      );
      stderr(JSON.stringify(failureResult, null, 2));
      return 1;
    }
    writeOutputFile(
      {
        release_tag: res.resolved.tag,
        commit_sha: res.resolved.commitSha,
        version: res.resolved.version,
      },
      env.GITHUB_OUTPUT,
    );
    stdout(JSON.stringify(res, null, 2));
    return 0;
  }

  if (command === "prepare") {
    const result = await preparePaseoSubmission({
      client,
      mode,
      sourceRepo,
      tag,
      eventName,
      eventRef,
      eventSha,
      expectedCommit: flags["expected-commit"] ?? env.EXPECTED_COMMIT_SHA,
      checkoutDir: flags["checkout-dir"] ?? env.RELEASE_CHECKOUT_DIR,
      checkoutHeadSha: flags["checkout-head-sha"] ?? env.RELEASE_CHECKOUT_HEAD_SHA,
    });
    if (env.GITHUB_OUTPUT) {
      writeOutputFile(
        {
          status: result.status,
          ...(result.resolved
            ? {
                release_tag: result.resolved.tag,
                commit_sha: result.resolved.commitSha,
                version: result.resolved.version,
              }
            : {}),
        },
        env.GITHUB_OUTPUT,
      );
    }
    writeSummaryFile(
      redactSecrets(renderStepSummary(result), secretsToRedact),
      env.GITHUB_STEP_SUMMARY,
    );
    stdout(JSON.stringify(result, null, 2));
    return result.exitCode;
  }

  if (command === "reconcile") {
    const plan = await planReconciliation({
      sourceRepo,
      readToken: token,
      fetchImpl: deps?.fetchImpl as WriteFetchLike | undefined,
    });
    writeOutputFile(
      {
        status: plan.status,
        ...(plan.releaseTag && plan.commitSha
          ? { release_tag: plan.releaseTag, commit_sha: plan.commitSha }
          : {}),
      },
      env.GITHUB_OUTPUT,
    );
    writeSummaryFile(
      redactSecrets(
        `## Paseo Release Reconciliation\n\n- **Status:** \`${plan.status}\`\n- **Details:** ${plan.reason}\n`,
        secretsToRedact,
      ),
      env.GITHUB_STEP_SUMMARY,
    );
    stdout(JSON.stringify(plan, null, 2));
    return plan.exitCode;
  }

  if (command === "open-pr") {
    if (eventName !== "release" && eventName !== "workflow_dispatch" && eventName !== "schedule") {
      const blocked: UpdatePrResult = {
        status: "blocked_invalid_input",
        mode: "workflow_dispatch_dry_run",
        exitCode: 1,
        reason: `Refused open-pr for unsupported event "${sanitizeForDisplay(eventName || "unset")}" (only "release", "schedule" or explicit recovery "workflow_dispatch" is permitted).`,
      };
      writeSummaryFile(
        redactSecrets(renderUpdatePrStepSummary(blocked), secretsToRedact),
        env.GITHUB_STEP_SUMMARY,
      );
      stderr(JSON.stringify(blocked, null, 2));
      return 1;
    }
    if (
      (mode === "manual_recovery" || mode === "scheduled_reconcile") &&
      env.GITHUB_REF !== TRUSTED_RECOVERY_REF
    ) {
      const blocked: UpdatePrResult = {
        status: "blocked_invalid_input",
        mode,
        exitCode: 1,
        reason: `Refused ${mode} from ref "${sanitizeForDisplay(env.GITHUB_REF || "unset")}"; it runs only from "${TRUSTED_RECOVERY_REF}".`,
      };
      writeSummaryFile(
        redactSecrets(renderUpdatePrStepSummary(blocked), secretsToRedact),
        env.GITHUB_STEP_SUMMARY,
      );
      stderr(JSON.stringify(blocked, null, 2));
      return 1;
    }
    // Fixed canonical destination/fork/path in CLI mode; never allow env/flags to redirect writes.
    const result = await openUpstreamUpdatePr({
      mode,
      sourceRepo,
      expectedSourceRepo: DEFAULT_SOURCE_REPO,
      upstreamRepo: DEFAULT_UPSTREAM_REPO,
      forkRepo: DEFAULT_FORK_REPO,
      recordPath: DEFAULT_REGISTRY_RECORD_PATH,
      tag,
      expectedCommit: flags["expected-commit"] ?? env.EXPECTED_COMMIT_SHA ?? "",
      eventName,
      eventRef,
      eventSha,
      confirmOpenPr: flags["confirm-open-pr"] ?? env.CONFIRM_OPEN_PR,
      readToken: token,
      prToken: env[DEFAULT_PR_TOKEN_ENV],
      fetchImpl: deps?.fetchImpl as WriteFetchLike | undefined,
    });
    writeSummaryFile(
      redactSecrets(renderUpdatePrStepSummary(result), secretsToRedact),
      env.GITHUB_STEP_SUMMARY,
    );
    stdout(JSON.stringify(result, null, 2));
    return result.exitCode;
  }

  stderr("Usage: node scripts/paseo-submission.ts <resolve|prepare|reconcile|open-pr> [options]");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}

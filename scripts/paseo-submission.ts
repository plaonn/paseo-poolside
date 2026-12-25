import { readFileSync } from "node:fs";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const DEFAULT_SOURCE_REPO = "plaonn/paseo-poolside";
export const DEFAULT_UPSTREAM_REPO = "getpaseo/plugins";
export const DEFAULT_REGISTRY_RECORD_PATH = "plugins/plaonn/poolside.json";
export const DEFAULT_PLUGIN_ID = "poolside";
export const DEFAULT_PLUGIN_REGISTRY_ID = "plaonn/poolside";
export const DEFAULT_PLUGIN_TITLE = "Poolside";
export const DEFAULT_TEMPLATE_NAME = "submit-plugin.yml";
export const DEFAULT_CATEGORIES = ["Sidebar", "Utils"] as const;
export const DEFAULT_API_BASE = "https://api.github.com";
export const MAX_UPSTREAM_PAGES = 10;
export const MAX_TAG_PEEL_DEPTH = 5;

const STABLE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TEMPLATE_NAME_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;
const GITHUB_COMMIT_TREE_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tree\/[0-9a-f]{40}$/;

export type WorkflowMode = "release" | "workflow_dispatch_dry_run";

export type SubmissionStatus =
  | "ready"
  | "already_approved"
  | "duplicate_open"
  | "blocked_invalid_input"
  | "blocked_untrusted_repository"
  | "blocked_not_stable_release"
  | "blocked_tag_changed"
  | "blocked_unreachable"
  | "blocked_manifest_mismatch"
  | "unknown_upstream";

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
    timer.unref?.();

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
  ): Promise<{ ok: true; items: T[] } | { ok: false; reason: string }> {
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
  head?: { ref?: unknown } | null;
  labels?: unknown;
  user?: { login?: unknown } | null;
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
    reason:
      options.mode === "workflow_dispatch_dry_run"
        ? `Dry-run verification passed for published stable release ${resolved.tag} (${resolved.commitSha}). Manual submission draft link is ready below.`
        : `Published stable release ${resolved.tag} (${resolved.commitSha}) passed all checks and is ready for one-click manual submission.`,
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
    fetchImpl?: FetchLike;
    env?: Record<string, string | undefined>;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  },
): Promise<number> {
  const env = deps?.env ?? process.env;
  const stdout = deps?.stdout ?? ((line: string) => console.log(line));
  const stderr = deps?.stderr ?? ((line: string) => console.error(line));

  const { command, flags } = parseCliArgs(argv);
  const eventName = flags["event-name"] ?? env.GITHUB_EVENT_NAME ?? "";
  const mode: WorkflowMode =
    eventName === "workflow_dispatch" ? "workflow_dispatch_dry_run" : "release";
  const sourceRepo = flags["source-repo"] ?? env.GITHUB_REPOSITORY ?? DEFAULT_SOURCE_REPO;
  const tag = flags.tag ?? env.RELEASE_TAG ?? "";
  const eventRef = flags["event-ref"] ?? env.GITHUB_REF;
  const eventSha = flags["event-sha"] ?? env.GITHUB_SHA;
  const token = env.GITHUB_TOKEN;
  const client = new GitHubReadOnlyClient({ token, fetchImpl: deps?.fetchImpl });

  if (command === "resolve") {
    const res = await resolveStableRelease({
      client,
      sourceRepo,
      tag,
      eventName,
      eventRef,
      eventSha,
    });
    if (!res.ok || !res.resolved) {
      const failureResult: SubmissionPreparationResult = {
        status: res.status === "resolved" ? "blocked_unreachable" : res.status,
        mode,
        exitCode: 1,
        reason: res.reason,
      };
      writeSummaryFile(renderStepSummary(failureResult), env.GITHUB_STEP_SUMMARY);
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
    writeSummaryFile(renderStepSummary(result), env.GITHUB_STEP_SUMMARY);
    stdout(JSON.stringify(result, null, 2));
    return result.exitCode;
  }

  stderr("Usage: node scripts/paseo-submission.ts <resolve|prepare> [options]");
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

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL as NodeURL } from "node:url";
import {
  buildSourceUrls,
  buildSubmissionIssueUrl,
  buildUpdateBranchName,
  buildUpdatedRegistryRecord,
  buildUpdatePullRequestBody,
  compareStableVersions,
  gitBlobSha1,
  GitHubPrWriteClient,
  GitHubReadOnlyClient,
  openUpstreamUpdatePr,
  parseNextLinkUrl,
  planReconciliation,
  preparePaseoSubmission,
  redactSecrets,
  renderStepSummary,
  renderUpdatePrStepSummary,
  resolveStableRelease,
  runCli,
  selectLatestStableRelease,
  validateCommitSha,
  validateOAuthScopesHeader,
  validateRepoSlug,
  validateStableTag,
  verifyReleaseCheckout,
  type FetchLike,
  type FetchResponseLike,
  type WriteFetchLike,
} from "../scripts/paseo-submission.ts";

const COMMIT_V102 = "1dd73aec7c0ff4f2606c6c06f224e16172592fbc";
const TAG_OBJ_V102 = "4b02d031542263bb11530dffde560fe03d43f77b";
const COMMIT_V103 = "3aaf431fd738f9c316a31fbe9f52c0f72af69fa4";
const COMMIT_V103_MOVED = "3bb95cae9e2116b4828e8e28b446038394714bde";
const TAG_OBJ_V103 = "5c13e142653374cc22641e00ef6710f14e54088c";
const UPSTREAM_MAIN_SHA = "8d9102c4f6b1a234567890abcdef1234567890ab";
const FORK_BEHIND_SHA = "7c8091b3e5a09123456789abcdef1234567890aa";
const RECORD_BLOB_SHA = "9e0213d5a7c2b34567890abcdef1234567890abc";
const UPDATED_COMMIT_SHA = "af1324e6b8d3c45678901bcdef2345678901abcd";
const SYNTHETIC_PR_TOKEN = "ghp_synthetic_isolated_test_token_only_0001";
const SYNTHETIC_READ_TOKEN = "ghs_synthetic_read_only_test_token_0001";

function jsonResponse(
  body: unknown,
  options?: { status?: number; headers?: Record<string, string> },
): FetchResponseLike {
  const status = options?.status ?? 200;
  const headerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(options?.headers ?? {})) {
    headerMap.set(k.toLowerCase(), v);
  }
  const textBody = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name: string) {
        return headerMap.get(name.toLowerCase()) ?? null;
      },
    },
    async text() {
      return textBody;
    },
  };
}

function encodeContentsJson(record: unknown): { encoding: "base64"; content: string } {
  return {
    encoding: "base64",
    content: Buffer.from(JSON.stringify(record, null, 2), "utf8").toString("base64"),
  };
}

const APPROVED_V102_RECORD = {
  id: "plaonn/poolside",
  artifact: {
    kind: "git",
    remote: "https://github.com/plaonn/paseo-poolside.git",
    commit: COMMIT_V102,
    tag: "v1.0.2",
  },
  repository: {
    url: "https://github.com/plaonn/paseo-poolside",
    commit: COMMIT_V102,
  },
  categories: ["sidebar", "utils"],
  submittedAt: "2026-12-19T17:58:20Z",
  submittedBy: "plaonn",
  reviewedAt: "2026-12-23T02:39:12Z",
  publishedAt: "2026-12-23T02:39:12Z",
  review: {
    status: "passed",
    reviewUrl: "https://github.com/getpaseo/plugins/pull/6484",
  },
};

function makeCheckoutFixture(
  t: test.TestContext,
  options?: {
    pkg?: Record<string, unknown> | string | null;
    manifest?: Record<string, unknown> | string | null;
  },
): string {
  const dir = mkdtempSync(join(tmpdir(), "poolside-release-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pkg =
    options?.pkg === undefined
      ? { name: "paseo-poolside", version: "1.0.3", private: true }
      : options.pkg;
  if (pkg !== null) {
    writeFileSync(
      join(dir, "package.json"),
      typeof pkg === "string" ? pkg : JSON.stringify(pkg, null, 2),
    );
  }

  const manifest =
    options?.manifest === undefined
      ? { id: "poolside", name: "Poolside", requirements: { paseo: ">=0.21.3" } }
      : options.manifest;
  if (manifest !== null) {
    writeFileSync(
      join(dir, "paseo-plugin.json"),
      typeof manifest === "string" ? manifest : JSON.stringify(manifest, null, 2),
    );
  }
  return dir;
}

interface MockRoute {
  (url: URL, callIndex: number): FetchResponseLike | Promise<FetchResponseLike>;
}

function createRecordedFetch(routes: Record<string, MockRoute | FetchResponseLike>): {
  fetchImpl: FetchLike;
  calls: Array<{ url: string; method: string; hasAuth: boolean }>;
} {
  const calls: Array<{ url: string; method: string; hasAuth: boolean }> = [];
  const fetchImpl: FetchLike = async (urlStr, init) => {
    assert.equal(init.method, "GET", "Read-only client must only issue GET requests");
    calls.push({
      url: urlStr,
      method: init.method,
      hasAuth: Boolean(init.headers.Authorization),
    });
    const parsed = new URL(urlStr);
    const keyWithQuery = `${parsed.pathname}${parsed.search}`;
    const handler = routes[keyWithQuery] ?? routes[parsed.pathname];
    if (!handler) {
      return jsonResponse({ message: `Unmocked route ${keyWithQuery}` }, { status: 404 });
    }
    if (typeof handler === "function") {
      return await handler(parsed, calls.length);
    }
    return handler;
  };
  return { fetchImpl, calls };
}

function baseStableReleaseRoutes(overrides?: {
  tag?: string;
  commit?: string;
  annotatedTagSha?: string | null;
  release?: Record<string, unknown>;
  compareStatus?: string;
  repoPrivate?: boolean;
  upstreamRecord?: FetchResponseLike;
  openIssues?: FetchResponseLike;
  openPulls?: FetchResponseLike;
  extraRoutes?: Record<string, MockRoute | FetchResponseLike>;
}): Record<string, MockRoute | FetchResponseLike> {
  const tag = overrides?.tag ?? "v1.0.3";
  const commit = overrides?.commit ?? COMMIT_V103;
  const annotatedTagSha =
    overrides?.annotatedTagSha === undefined ? TAG_OBJ_V103 : overrides.annotatedTagSha;

  const routes: Record<string, MockRoute | FetchResponseLike> = {
    "/repos/plaonn/paseo-poolside": jsonResponse({
      full_name: "plaonn/paseo-poolside",
      private: overrides?.repoPrivate ?? false,
      default_branch: "main",
    }),
    [`/repos/plaonn/paseo-poolside/releases/tags/${tag}`]: jsonResponse({
      tag_name: tag,
      draft: false,
      prerelease: false,
      published_at: "2026-12-25T12:00:00Z",
      html_url: `https://github.com/plaonn/paseo-poolside/releases/tag/${tag}`,
      ...(overrides?.release ?? {}),
    }),
    [`/repos/plaonn/paseo-poolside/git/ref/tags/${tag}`]: jsonResponse(
      annotatedTagSha
        ? {
            ref: `refs/tags/${tag}`,
            object: { type: "tag", sha: annotatedTagSha },
          }
        : {
            ref: `refs/tags/${tag}`,
            object: { type: "commit", sha: commit },
          },
    ),
    [`/repos/plaonn/paseo-poolside/commits/${commit}`]: jsonResponse({ sha: commit }),
    [`/repos/plaonn/paseo-poolside/compare/${commit}...main`]: jsonResponse({
      status: overrides?.compareStatus ?? "identical",
    }),
    "/repos/getpaseo/plugins/contents/plugins/plaonn/poolside.json?ref=main":
      overrides?.upstreamRecord ?? jsonResponse(encodeContentsJson(APPROVED_V102_RECORD)),
    "/repos/getpaseo/plugins/issues?state=open&per_page=100":
      overrides?.openIssues ??
      jsonResponse([
        {
          number: 7282,
          title: "Dogear",
          state: "open",
          labels: [{ name: "submission" }],
          html_url: "https://github.com/getpaseo/plugins/issues/7282",
          body: "### Source\n\nhttps://github.com/x6ncraft/paseo-dogear/tree/v0.3.0\n",
        },
        {
          number: 7283,
          title: "Review Dogear",
          state: "open",
          pull_request: { url: "https://api.github.com/repos/getpaseo/plugins/pulls/7283" },
          labels: [{ name: "submission" }],
          html_url: "https://github.com/getpaseo/plugins/pull/7283",
          body: "Closes #7282. Submitted by @x6ncraft.",
        },
      ]),
    "/repos/getpaseo/plugins/pulls?state=open&per_page=100":
      overrides?.openPulls ??
      jsonResponse([
        {
          number: 7283,
          title: "Review Dogear",
          state: "open",
          head: { ref: "submit/issue-7282" },
          labels: [{ name: "submission" }],
          user: { login: "github-actions[bot]" },
          html_url: "https://github.com/getpaseo/plugins/pull/7283",
          body: "Closes #7282. Submitted by @x6ncraft.\n\nSubmission: `submissions/7282.json`.",
        },
      ]),
    "/repos/getpaseo/plugins/pulls": jsonResponse([]),
    "/repos/plaonn/paseo-poolside/releases": jsonResponse([
      { tag_name: tag, draft: false, prerelease: false, published_at: "2026-12-25T12:00:00Z" },
    ]),
    "/search/issues": jsonResponse({ total_count: 0, incomplete_results: false, items: [] }),
    ...(overrides?.extraRoutes ?? {}),
  };

  if (annotatedTagSha) {
    routes[`/repos/plaonn/paseo-poolside/git/tags/${annotatedTagSha}`] = jsonResponse({
      sha: annotatedTagSha,
      object: { type: "commit", sha: commit },
    });
  }

  return routes;
}

test("strict tag, SHA, repo validation and URL encoding reject injection attempts", () => {
  assert.deepEqual(validateStableTag("v1.0.2"), { ok: true, tag: "v1.0.2", version: "1.0.2" });
  assert.deepEqual(validateStableTag("v0.10.0"), { ok: true, tag: "v0.10.0", version: "0.10.0" });

  for (const badTag of [
    "",
    " v1.0.2",
    "v1.0.2 ",
    "1.0.2",
    "v01.0.2",
    "v1.0.3-rc.1",
    "v1.0.3-alpha.0",
    "v1.0.3+build.1",
    "main",
    "HEAD",
    "../main",
    "v1.0.2/../../etc",
    "v1.0.2..v1.0.3",
    "v1.0.2?labels=admin&source=https://evil.example",
    "v1.0.2#evil",
    "v1.0.2; rm -rf /",
    "v1.0.2\nfoo",
    "-v1.0.2",
    "--upload-pack=evil",
  ]) {
    assert.equal(validateStableTag(badTag).ok, false, `Expected tag rejection for ${JSON.stringify(badTag)}`);
  }

  assert.equal(validateCommitSha(COMMIT_V102).ok, true);
  for (const badSha of [
    "1dd73ae",
    COMMIT_V102.toUpperCase(),
    `${COMMIT_V102}?foo=bar`,
    "g".repeat(40),
  ]) {
    assert.equal(validateCommitSha(badSha).ok, false, `Expected SHA rejection for ${badSha}`);
  }

  assert.equal(validateRepoSlug("plaonn/paseo-poolside").ok, true);
  assert.equal(validateRepoSlug("../evil").ok, false);
  assert.equal(validateRepoSlug("plaonn/paseo-poolside/extra").ok, false);

  const urls = buildSourceUrls("plaonn/paseo-poolside", "v1.0.3", COMMIT_V103);
  assert.equal(urls.commitSourceUrl, `https://github.com/plaonn/paseo-poolside/tree/${COMMIT_V103}`);
  assert.equal(urls.tagSourceUrl, "https://github.com/plaonn/paseo-poolside/tree/v1.0.3");

  const issueUrl = buildSubmissionIssueUrl({ sourceUrl: urls.commitSourceUrl });
  const parsed = new URL(issueUrl);
  assert.equal(parsed.origin, "https://github.com");
  assert.equal(parsed.pathname, "/getpaseo/plugins/issues/new");
  assert.equal(parsed.searchParams.get("template"), "submit-plugin.yml");
  assert.equal(parsed.searchParams.get("labels"), "submission");
  assert.equal(parsed.searchParams.get("title"), "Poolside");
  assert.equal(parsed.searchParams.get("source"), urls.commitSourceUrl);
  assert.equal(parsed.searchParams.has("categories"), false, "Must not claim or emit unreliable checkbox prefill");
  assert.match(issueUrl, /source=https%3A%2F%2Fgithub\.com%2Fplaonn%2Fpaseo-poolside%2Ftree%2F/);

  assert.throws(() =>
    buildSubmissionIssueUrl({
      sourceUrl: "https://github.com/plaonn/paseo-poolside/tree/v1.0.3",
    }),
  );
  assert.throws(() =>
    buildSubmissionIssueUrl({
      sourceUrl: `${urls.commitSourceUrl}?injected=1`,
    }),
  );
  assert.throws(() =>
    buildSubmissionIssueUrl({
      sourceUrl: urls.commitSourceUrl,
      title: "Poolside\nInjected",
    }),
  );
  assert.throws(() =>
    buildSubmissionIssueUrl({
      sourceUrl: urls.commitSourceUrl,
      template: "../evil.yml",
    }),
  );

  // Link header origin guard prevents SSRF / credential leak
  assert.equal(
    parseNextLinkUrl(
      '<https://api.github.com/repositories/1/issues?page=2>; rel="next"',
      "https://api.github.com",
    ).nextUrl,
    "https://api.github.com/repositories/1/issues?page=2",
  );
  assert.ok(
    parseNextLinkUrl(
      '<https://evil.example/issues?page=2>; rel="next"',
      "https://api.github.com",
    ).error,
  );
  assert.ok(
    parseNextLinkUrl(
      '<http://api.github.com/issues?page=2>; rel="next"',
      "https://api.github.com",
    ).error,
  );
});

test("ready stable release with annotated tag produces exact commit prefill and manual checkbox guidance", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);
  const { fetchImpl, calls } = createRecordedFetch(baseStableReleaseRoutes());
  const client = new GitHubReadOnlyClient({ fetchImpl, token: "read-only-test-token" });

  const result = await preparePaseoSubmission({
    client,
    mode: "workflow_dispatch_dry_run",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    eventName: "workflow_dispatch",
    expectedCommit: COMMIT_V103,
    checkoutDir,
    checkoutHeadSha: COMMIT_V103,
  });

  assert.equal(result.status, "ready");
  assert.equal(result.exitCode, 0);
  assert.equal(result.resolved?.tagObjectType, "tag");
  assert.equal(result.resolved?.commitSha, COMMIT_V103);
  assert.equal(result.approvedRecord?.commit, COMMIT_V102);
  assert.ok(result.submissionUrl);
  assert.equal(result.prefill?.title, "Poolside");
  assert.deepEqual(result.prefill?.manualCategories, ["Sidebar", "Utils"]);
  assert.ok(calls.every((c) => c.method === "GET"));

  const summary = renderStepSummary(result);
  assert.match(summary, /`ready`/);
  assert.match(summary, new RegExp(COMMIT_V103));
  assert.match(summary, /`v1\.0\.3`/);
  assert.match(summary, /Open prefilled Paseo plugin submission form/);
  assert.match(summary, /Sidebar/);
  assert.match(summary, /Utils/);
  assert.match(summary, /do not reliably prefill checkboxes/i);
  assert.match(summary, /did not create an upstream issue, PR/i);
});

test("lightweight tag and unlisted upstream plugin (404 record) also succeed cleanly", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);
  const { fetchImpl } = createRecordedFetch(
    baseStableReleaseRoutes({
      annotatedTagSha: null,
      upstreamRecord: jsonResponse({ message: "Not Found" }, { status: 404 }),
    }),
  );
  const client = new GitHubReadOnlyClient({ fetchImpl });

  const result = await preparePaseoSubmission({
    client,
    mode: "workflow_dispatch_dry_run",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    eventName: "workflow_dispatch",
    expectedCommit: COMMIT_V103,
    checkoutDir,
    checkoutHeadSha: COMMIT_V103,
  });

  assert.equal(result.status, "ready");
  assert.equal(result.exitCode, 0);
  assert.equal(result.resolved?.tagObjectType, "commit");
  assert.equal(result.approvedRecord, null);
  const summary = renderStepSummary(result);
  assert.match(summary, /Dry-run \(`workflow_dispatch`\)/);
});

test("already approved v1.0.2 release withholds submission link (both release and dry-run)", async (t) => {
  const checkoutDir = makeCheckoutFixture(t, {
    pkg: { name: "paseo-poolside", version: "1.0.2", private: true },
  });
  const { fetchImpl } = createRecordedFetch(
    baseStableReleaseRoutes({
      tag: "v1.0.2",
      commit: COMMIT_V102,
      annotatedTagSha: TAG_OBJ_V102,
    }),
  );
  const client = new GitHubReadOnlyClient({ fetchImpl });

  const result = await preparePaseoSubmission({
    client,
    mode: "workflow_dispatch_dry_run",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.2",
    eventName: "workflow_dispatch",
    expectedCommit: COMMIT_V102,
    checkoutDir,
    checkoutHeadSha: COMMIT_V102,
  });

  assert.equal(result.status, "already_approved");
  assert.equal(result.exitCode, 0);
  assert.equal(result.submissionUrl, undefined);

  const summary = renderStepSummary(result);
  assert.match(summary, /`already_approved`/);
  assert.match(summary, /Submission Link Withheld/);
  assert.doesNotMatch(summary, /issues\/new/);
});

test("duplicate open submission issue on paginated page 2 withholds submission link", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);
  const routes = baseStableReleaseRoutes({
    openIssues: jsonResponse(
      [
        {
          number: 7282,
          title: "Dogear",
          state: "open",
          labels: [{ name: "submission" }],
          html_url: "https://github.com/getpaseo/plugins/issues/7282",
          body: "### Source\n\nhttps://github.com/x6ncraft/paseo-dogear/tree/v0.3.0\n",
        },
      ],
      {
        headers: {
          link: '<https://api.github.com/repositories/1403299836/issues?state=open&per_page=100&after=cursor1&page=2>; rel="next"',
        },
      },
    ),
    extraRoutes: {
      "/repositories/1403299836/issues?state=open&per_page=100&after=cursor1&page=2": jsonResponse([
        {
          number: 7301,
          title: "Poolside",
          state: "open",
          labels: [{ name: "submission" }],
          html_url: "https://github.com/getpaseo/plugins/issues/7301",
          body: `### Source\n\nhttps://github.com/plaonn/paseo-poolside/tree/${COMMIT_V103}\n`,
        },
      ]),
    },
  });
  const { fetchImpl } = createRecordedFetch(routes);
  const client = new GitHubReadOnlyClient({ fetchImpl });

  const result = await preparePaseoSubmission({
    client,
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    expectedCommit: COMMIT_V103,
    checkoutDir,
  });

  assert.equal(result.status, "duplicate_open");
  assert.equal(result.exitCode, 0);
  assert.equal(result.submissionUrl, undefined);
  assert.equal(result.duplicates?.length, 1);
  assert.equal(result.duplicates?.[0].number, 7301);
  assert.ok(result.duplicates?.[0].matchedBy.includes("source_repo"));
  assert.doesNotMatch(renderStepSummary(result), /issues\/new/);
});

test("duplicate open bot review PR without repo URL in body still withholds submission link", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);
  const { fetchImpl } = createRecordedFetch(
    baseStableReleaseRoutes({
      openPulls: jsonResponse([
        {
          number: 7302,
          title: "Review Poolside",
          state: "open",
          head: { ref: "submit/issue-7301" },
          labels: [{ name: "submission" }],
          user: { login: "github-actions[bot]" },
          html_url: "https://github.com/getpaseo/plugins/pull/7302",
          body: "Closes #7301. Submitted by @plaonn.\n\nReady for artifact review.\n\nSubmission: `submissions/7301.json`.",
        },
      ]),
    }),
  );
  const client = new GitHubReadOnlyClient({ fetchImpl });

  const result = await preparePaseoSubmission({
    client,
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    expectedCommit: COMMIT_V103,
    checkoutDir,
  });

  assert.equal(result.status, "duplicate_open");
  assert.equal(result.exitCode, 0);
  assert.equal(result.submissionUrl, undefined);
  assert.equal(result.duplicates?.[0].kind, "pull_request");
  assert.equal(result.duplicates?.[0].number, 7302);
  assert.doesNotMatch(renderStepSummary(result), /issues\/new/);
});

test("duplicate open manual PR touching plugins/plaonn/poolside.json withholds submission link", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);
  const { fetchImpl } = createRecordedFetch(
    baseStableReleaseRoutes({
      openPulls: jsonResponse([
        {
          number: 7400,
          title: "Update registry record for v1.0.3",
          state: "open",
          head: { ref: "update-poolside" },
          labels: [],
          user: { login: "plaonn" },
          html_url: "https://github.com/getpaseo/plugins/pull/7400",
          body: "Updates `plugins/plaonn/poolside.json` to v1.0.3.",
        },
      ]),
    }),
  );
  const client = new GitHubReadOnlyClient({ fetchImpl });

  const result = await preparePaseoSubmission({
    client,
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    expectedCommit: COMMIT_V103,
    checkoutDir,
  });

  assert.equal(result.status, "duplicate_open");
  assert.equal(result.submissionUrl, undefined);
  assert.equal(result.duplicates?.[0].number, 7400);
});

test("concurrent tag change, tag deletion, and upstream tag conflict fail safe with no link", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);

  // Case 1: Tag moved between pre-test resolve (COMMIT_V103) and post-test prepare (COMMIT_V103_MOVED)
  {
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({
        commit: COMMIT_V103_MOVED,
        annotatedTagSha: null,
      }),
    );
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const result = await preparePaseoSubmission({
      client,
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      checkoutDir,
    });
    assert.equal(result.status, "blocked_tag_changed");
    assert.equal(result.exitCode, 1);
    assert.equal(result.submissionUrl, undefined);
    assert.doesNotMatch(renderStepSummary(result), /issues\/new/);
  }

  // Case 2: Release event SHA differs from live tag ref
  {
    const { fetchImpl } = createRecordedFetch(baseStableReleaseRoutes());
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const res = await resolveStableRelease({
      client,
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      eventName: "release",
      eventRef: "refs/tags/v1.0.3",
      eventSha: COMMIT_V103_MOVED,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_tag_changed");
  }

  // Case 3: Tag disappeared before post-test re-check
  {
    const routes = baseStableReleaseRoutes();
    routes["/repos/plaonn/paseo-poolside/git/ref/tags/v1.0.3"] = jsonResponse(
      { message: "Not Found" },
      { status: 404 },
    );
    const { fetchImpl } = createRecordedFetch(routes);
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const result = await preparePaseoSubmission({
      client,
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      checkoutDir,
    });
    assert.equal(result.status, "blocked_tag_changed");
    assert.equal(result.exitCode, 1);
    assert.equal(result.submissionUrl, undefined);
  }

  // Case 4: Upstream already approved v1.0.2 at COMMIT_V102, but v1.0.2 was retargeted to COMMIT_V103
  {
    const checkoutV102 = makeCheckoutFixture(t, {
      pkg: { name: "paseo-poolside", version: "1.0.2", private: true },
    });
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({
        tag: "v1.0.2",
        commit: COMMIT_V103,
        annotatedTagSha: null,
      }),
    );
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const result = await preparePaseoSubmission({
      client,
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.2",
      expectedCommit: COMMIT_V103,
      checkoutDir: checkoutV102,
    });
    assert.equal(result.status, "blocked_tag_changed");
    assert.equal(result.exitCode, 1);
    assert.equal(result.submissionUrl, undefined);
  }
});

test("draft, prerelease, unreachable commit, prefix-array ref trap, and forks fail closed", async () => {
  // Fork blocked before any network call
  {
    const { fetchImpl, calls } = createRecordedFetch(baseStableReleaseRoutes());
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const res = await resolveStableRelease({
      client,
      sourceRepo: "attacker/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_untrusted_repository");
    assert.equal(calls.length, 0);
  }

  // Draft release
  {
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({ release: { draft: true } }),
    );
    const res = await resolveStableRelease({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_not_stable_release");
  }

  // Prerelease
  {
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({ release: { prerelease: true } }),
    );
    const res = await resolveStableRelease({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_not_stable_release");
  }

  // Diverged/orphaned commit not on default branch
  {
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({ compareStatus: "diverged" }),
    );
    const res = await resolveStableRelease({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_unreachable");
  }

  // GitHub prefix-match array response on /git/ref/tags/
  {
    const routes = baseStableReleaseRoutes();
    routes["/repos/plaonn/paseo-poolside/git/ref/tags/v1.0.3"] = jsonResponse([
      { ref: "refs/tags/v1.0.30", object: { type: "commit", sha: COMMIT_V103 } },
    ]);
    const { fetchImpl } = createRecordedFetch(routes);
    const res = await resolveStableRelease({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_unreachable");
  }

  // Private repo
  {
    const { fetchImpl } = createRecordedFetch(
      baseStableReleaseRoutes({ repoPrivate: true }),
    );
    const res = await resolveStableRelease({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, "blocked_unreachable");
  }
});

test("upstream lookup failure, rate limit, malformed data, and truncated pagination fail safe as unknown_upstream", async (t) => {
  const checkoutDir = makeCheckoutFixture(t);

  const failureCases: Array<{ name: string; routes: Record<string, MockRoute | FetchResponseLike> }> = [
    {
      name: "503 on registry record",
      routes: baseStableReleaseRoutes({
        upstreamRecord: jsonResponse({ message: "Service Unavailable" }, { status: 503 }),
      }),
    },
    {
      name: "403 rate limit on open issues",
      routes: baseStableReleaseRoutes({
        openIssues: jsonResponse(
          { message: "API rate limit exceeded" },
          { status: 403, headers: { "x-ratelimit-remaining": "0" } },
        ),
      }),
    },
    {
      name: "malformed JSON on open pulls",
      routes: baseStableReleaseRoutes({
        openPulls: jsonResponse("{broken json"),
      }),
    },
    {
      name: "unexpected npm artifact schema in poolside.json",
      routes: baseStableReleaseRoutes({
        upstreamRecord: jsonResponse(
          encodeContentsJson({
            id: "plaonn/poolside",
            artifact: { kind: "npm", package: "paseo-poolside", version: "1.0.2" },
          }),
        ),
      }),
    },
    {
      name: "off-origin Link next header",
      routes: baseStableReleaseRoutes({
        openIssues: jsonResponse([], {
          headers: { link: '<https://evil.example/steal-token>; rel="next"' },
        }),
      }),
    },
    {
      name: "truncated pagination exceeding maxUpstreamPages",
      routes: baseStableReleaseRoutes({
        openIssues: jsonResponse([], {
          headers: {
            link: '<https://api.github.com/repos/getpaseo/plugins/issues?state=open&per_page=100&page=2>; rel="next"',
          },
        }),
        extraRoutes: {
          "/repos/getpaseo/plugins/issues?state=open&per_page=100&page=2": jsonResponse([], {
            headers: {
              link: '<https://api.github.com/repos/getpaseo/plugins/issues?state=open&per_page=100&page=3>; rel="next"',
            },
          }),
        },
      }),
    },
  ];

  for (const tc of failureCases) {
    const { fetchImpl } = createRecordedFetch(tc.routes);
    const client = new GitHubReadOnlyClient({ fetchImpl });
    const result = await preparePaseoSubmission({
      client,
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      checkoutDir,
      maxUpstreamPages: 2,
    });
    assert.equal(result.status, "unknown_upstream", `Case "${tc.name}" must fail safe as unknown_upstream`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.submissionUrl, undefined, `Case "${tc.name}" must withhold submission link`);
    const summary = renderStepSummary(result);
    assert.match(summary, /`unknown_upstream`/);
    assert.match(summary, /Submission Link Withheld/);
    assert.doesNotMatch(summary, /issues\/new/);
  }

  // Network throw on upstream issues
  {
    const base = baseStableReleaseRoutes();
    const { fetchImpl } = createRecordedFetch({
      ...base,
      "/repos/getpaseo/plugins/issues?state=open&per_page=100": async () => {
        throw new Error("ECONNRESET");
      },
    });
    const result = await preparePaseoSubmission({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      checkoutDir,
    });
    assert.equal(result.status, "unknown_upstream");
    assert.equal(result.submissionUrl, undefined);
  }

  // Request timeout aborts via AbortController and fails safe as network_error
  {
    let aborted = false;
    const client = new GitHubReadOnlyClient({
      timeoutMs: 25,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted on timeout"));
          });
        }),
    });
    const res = await client.getJson("/repos/getpaseo/plugins/issues?state=open&per_page=100");
    assert.equal(res.ok, false);
    assert.equal(aborted, true);
    if (!res.ok) {
      assert.equal(res.kind, "network_error");
    }
  }
});

test("release checkout verifier enforces private:true, version match, manifest identity, and HEAD pin", (t) => {
  const validDir = makeCheckoutFixture(t);
  assert.deepEqual(
    verifyReleaseCheckout({
      checkoutDir: validDir,
      expectedVersion: "1.0.3",
      expectedCommitSha: COMMIT_V103,
      actualHeadSha: COMMIT_V103,
    }),
    { ok: true },
  );

  // HEAD mismatch
  assert.equal(
    verifyReleaseCheckout({
      checkoutDir: validDir,
      expectedVersion: "1.0.3",
      expectedCommitSha: COMMIT_V103,
      actualHeadSha: COMMIT_V103_MOVED,
    }).ok,
    false,
  );

  // package.json private !== true
  const publicPkgDir = makeCheckoutFixture(t, {
    pkg: { name: "paseo-poolside", version: "1.0.3", private: false },
  });
  assert.equal(
    verifyReleaseCheckout({ checkoutDir: publicPkgDir, expectedVersion: "1.0.3" }).ok,
    false,
  );

  // package.json version mismatch
  const wrongVersionDir = makeCheckoutFixture(t, {
    pkg: { name: "paseo-poolside", version: "1.0.2", private: true },
  });
  assert.equal(
    verifyReleaseCheckout({ checkoutDir: wrongVersionDir, expectedVersion: "1.0.3" }).ok,
    false,
  );

  // paseo-plugin.json mismatch
  const wrongManifestDir = makeCheckoutFixture(t, {
    manifest: { id: "other", name: "Poolside" },
  });
  assert.equal(
    verifyReleaseCheckout({ checkoutDir: wrongManifestDir, expectedVersion: "1.0.3" }).ok,
    false,
  );
});

test("workflow YAML enforces strict trigger, fork, permission, secret-scope, pinning, and test/secret separation", () => {
  const workflowPath = fileURLToPath(
    new NodeURL("../.github/workflows/paseo-release-submission.yml", import.meta.url),
  );
  const recoveryWorkflowPath = fileURLToPath(
    new NodeURL("../.github/workflows/paseo-release-pr-recovery.yml", import.meta.url),
  );
  const yaml = readFileSync(workflowPath, "utf8");
  const recoveryYaml = readFileSync(recoveryWorkflowPath, "utf8");

  // 1. Main workflow trigger scope: only published release and strictly nonwriting dry-run workflow_dispatch
  assert.match(yaml, /^on:\s*$/m);
  assert.match(yaml, /^\s{2}release:\s*\n\s{4}types:\s*\[published\]/m);
  assert.match(yaml, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(yaml, /^\s{2}pull_request(_target)?:/m);
  assert.doesNotMatch(yaml, /^\s{2}push:/m);
  assert.doesNotMatch(yaml, /^\s{2}issue_comment:/m);
  assert.doesNotMatch(yaml, /^\s{2}schedule:/m);

  // Split main workflow into Job 1 (prepare-submission-draft) and Job 2 (open-upstream-update-pr)
  const job2Marker = "\n  open-upstream-update-pr:";
  const splitIdx = yaml.indexOf(job2Marker);
  assert.ok(splitIdx > 0, "Expected separate trusted job open-upstream-update-pr");
  const job1Yaml = yaml.slice(0, splitIdx);
  const job2Yaml = yaml.slice(splitIdx);

  // 2. Canonical repo (fork guard) + draft/prerelease guards in both jobs
  assert.match(job1Yaml, /github\.repository == 'plaonn\/paseo-poolside'/);
  assert.match(job1Yaml, /!github\.event\.release\.draft/);
  assert.match(job1Yaml, /!github\.event\.release\.prerelease/);

  // Job 2 MUST ONLY run on published non-draft non-prerelease release AND ready verification (never workflow_dispatch!)
  assert.match(job2Yaml, /needs:\s*\[prepare-submission-draft\]/);
  assert.match(job2Yaml, /github\.repository == 'plaonn\/paseo-poolside'/);
  assert.match(job2Yaml, /github\.event_name == 'release'/);
  assert.match(job2Yaml, /github\.event\.action == 'published'/);
  assert.match(job2Yaml, /!github\.event\.release\.draft/);
  assert.match(job2Yaml, /!github\.event\.release\.prerelease/);
  assert.match(job2Yaml, /needs\.prepare-submission-draft\.outputs\.status == 'ready'/);
  assert.doesNotMatch(job2Yaml, /workflow_dispatch/);

  // 3. Minimal GITHUB_TOKEN permissions: top-level {}, jobs contents: read ONLY; zero write permissions
  for (const [label, doc] of [
    ["paseo-release-submission.yml", yaml],
    ["paseo-release-pr-recovery.yml", recoveryYaml],
  ] as const) {
    assert.match(doc, /^permissions:\s*\{\s*\}\s*$/m, `${label}: top-level permissions must be {}`);
    assert.doesNotMatch(doc, /:\s*write\b/, `${label}: must not grant GITHUB_TOKEN write permissions`);
    assert.doesNotMatch(doc, /write-all/, `${label}: must not grant write-all`);
    assert.doesNotMatch(doc, /\bnpm\s+publish\b/, `${label}: must not npm publish`);
    assert.doesNotMatch(doc, /\bgh\s+(issue|pr)\s+create\b/, `${label}: must not call gh create`);
    assert.doesNotMatch(doc, /\bgit\s+push\b/, `${label}: must not call git push`);
    assert.doesNotMatch(doc, /NPM_TOKEN|APP_PRIVATE_KEY/i, `${label}: must not reference npm/app keys`);

    // Every uses: action pinned to 40-char commit SHA
    const usesMatches = [...doc.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
    assert.ok(usesMatches.length >= 5, `${label}: expected pinned checkout/setup-node uses across both jobs`);
    for (const ref of usesMatches) {
      assert.match(
        ref,
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/,
        `${label}: Action ${ref} must be pinned to a 40-char commit SHA`,
      );
    }

    // Every actions/checkout sets persist-credentials: false
    const checkoutBlocks = doc
      .split(/(?=- name:)/g)
      .filter((block) => block.includes("actions/checkout@"));
    assert.equal(checkoutBlocks.length, 3, `${label}: expected 3 checkouts (2 verify + 1 trusted main)`);
    for (const block of checkoutBlocks) {
      assert.match(block, /persist-credentials:\s*false/, `${label}: checkout must disable persist-credentials`);
    }

    // No untrusted ${{ github.event.* }} or ${{ inputs.* }} inside run: scripts
    const stepBlocks = doc.split(/(?=\n\s*- name:)/g);
    for (const block of stepBlocks) {
      const runMatch = /\n\s+run:\s*([\s\S]*)$/.exec(block);
      if (!runMatch) continue;
      assert.doesNotMatch(
        runMatch[1],
        /\$\{\{\s*(github\.event|inputs)\./,
        `${label}: must never interpolate github.event or inputs inside run:`,
      );
    }

    // Release install/typecheck/test steps must NEVER see GITHUB_TOKEN or secrets
    for (const block of stepBlocks) {
      if (/run:\s*npm\s+(ci|run\s+typecheck|test)/.test(block)) {
        assert.doesNotMatch(block, /GITHUB_TOKEN/, `${label}: test/install steps must not receive GITHUB_TOKEN`);
        assert.doesNotMatch(block, /secrets\./, `${label}: test/install steps must not receive secrets`);
      }
    }
  }

  // 4. Secret isolation: Job 1 has ZERO secrets.*; Job 2 checks out ref: main, runs NO npm/plugin code, and scopes PASEO_PLUGINS_PR_TOKEN only to open-pr step
  assert.doesNotMatch(job1Yaml, /\$\{\{\s*secrets\./);
  assert.match(job2Yaml, /ref:\s*\$\{\{ github\.workflow_sha \}\}/);
  assert.doesNotMatch(job2Yaml, /release-checkout/);
  assert.doesNotMatch(job2Yaml, /\bnpm\s+(ci|install|run|test)\b/);
  const job2SecretMatches = [...job2Yaml.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/g)];
  assert.deepEqual(
    job2SecretMatches.map((m) => m[1]),
    ["PASEO_PLUGINS_PR_TOKEN"],
    "Only PASEO_PLUGINS_PR_TOKEN may appear in trusted write job and only once",
  );
  const job2Steps = job2Yaml.split(/(?=\n\s*- name:)/g).filter((s) => s.includes("- name:"));
  for (const step of job2Steps) {
    if (step.includes("PASEO_PLUGINS_PR_TOKEN")) {
      assert.match(step, /run:\s*node scripts\/paseo-submission\.ts open-pr/);
    } else {
      assert.doesNotMatch(step, /secrets\./);
    }
  }

  // 5. Separate version-bound manual recovery workflow checks
  assert.match(recoveryYaml, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(recoveryYaml, /^\s{2}release:/m);
  assert.doesNotMatch(recoveryYaml, /^\s{2}pull_request(_target)?:/m);
  assert.doesNotMatch(recoveryYaml, /^\s{2}push:/m);
  assert.match(recoveryYaml, /\brelease_tag:/);
  assert.match(recoveryYaml, /\bexpected_commit_sha:/);
  assert.match(recoveryYaml, /\bconfirm_open_pr:/);
  const recSplitIdx = recoveryYaml.indexOf(job2Marker);
  assert.ok(recSplitIdx > 0);
  const recJob1 = recoveryYaml.slice(0, recSplitIdx);
  const recJob2 = recoveryYaml.slice(recSplitIdx);
  assert.doesNotMatch(recJob1, /\$\{\{\s*secrets\./);
  assert.match(recJob2, /ref:\s*\$\{\{ github\.workflow_sha \}\}/);
  assert.doesNotMatch(recJob2, /\bnpm\s+(ci|install|run|test)\b/);
  assert.doesNotMatch(recJob2, /release-checkout/);

  // 6. Verify repository package.json still keeps private: true (no npm switch)
  const repoPkg = JSON.parse(
    readFileSync(fileURLToPath(new NodeURL("../package.json", import.meta.url)), "utf8"),
  ) as { private?: unknown };
  assert.equal(repoPkg.private, true);
});

test("CLI resolve and prepare write GITHUB_OUTPUT and GITHUB_STEP_SUMMARY cleanly without real network", async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), "poolside-cli-test-"));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const checkoutDir = makeCheckoutFixture(t);
  const outputPath = join(workDir, "github_output.txt");
  const summaryPath = join(workDir, "step_summary.md");
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];

  const { fetchImpl } = createRecordedFetch(baseStableReleaseRoutes());

  const resolveCode = await runCli(["resolve"], {
    fetchImpl,
    env: {
      GITHUB_EVENT_NAME: "release",
      GITHUB_REPOSITORY: "plaonn/paseo-poolside",
      GITHUB_REF: "refs/tags/v1.0.3",
      GITHUB_SHA: COMMIT_V103,
      RELEASE_TAG: "v1.0.3",
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  });
  assert.equal(resolveCode, 0);
  const outputs = readFileSync(outputPath, "utf8");
  assert.match(outputs, /release_tag=v1\.0\.3/);
  assert.match(outputs, new RegExp(`commit_sha=${COMMIT_V103}`));
  assert.match(outputs, /version=1\.0\.3/);

  const releaseSummaryPath = join(workDir, "release_prepare_summary.md");
  assert.equal(
    await runCli(["prepare"], {
      fetchImpl,
      env: {
        GITHUB_EVENT_NAME: "release",
        GITHUB_REPOSITORY: "plaonn/paseo-poolside",
        GITHUB_REF: "refs/tags/v1.0.3",
        GITHUB_SHA: COMMIT_V103,
        RELEASE_TAG: "v1.0.3",
        EXPECTED_COMMIT_SHA: COMMIT_V103,
        GITHUB_STEP_SUMMARY: releaseSummaryPath,
      },
      stdout: (line) => stdoutLines.push(line),
      stderr: (line) => stderrLines.push(line),
    }),
    0,
  );
  assert.doesNotMatch(readFileSync(releaseSummaryPath, "utf8"), /issues\/new/);
  assert.doesNotMatch(stdoutLines.join("\n"), /issues\/new/);

  const prepareCode = await runCli(["prepare"], {
    fetchImpl,
    env: {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REPOSITORY: "plaonn/paseo-poolside",
      GITHUB_REF: "refs/tags/v1.0.3",
      GITHUB_SHA: COMMIT_V103,
      RELEASE_TAG: "v1.0.3",
      EXPECTED_COMMIT_SHA: COMMIT_V103,
      RELEASE_CHECKOUT_DIR: checkoutDir,
      RELEASE_CHECKOUT_HEAD_SHA: COMMIT_V103,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  });
  assert.equal(prepareCode, 0);
  const summary = readFileSync(summaryPath, "utf8");
  assert.match(summary, /Open prefilled Paseo plugin submission form/);
  assert.match(summary, /Sidebar/);
  assert.match(summary, /Utils/);

  // Invalid tag writes fail-safe summary with no submission link and exits 1
  const failSummaryPath = join(workDir, "fail_summary.md");
  const failCode = await runCli(["resolve"], {
    fetchImpl,
    env: {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REPOSITORY: "plaonn/paseo-poolside",
      RELEASE_TAG: "v1.0.3-rc.1",
      GITHUB_STEP_SUMMARY: failSummaryPath,
    },
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  });
  assert.equal(failCode, 1);
  const failSummary = readFileSync(failSummaryPath, "utf8");
  assert.match(failSummary, /`blocked_not_stable_release`/);
  assert.doesNotMatch(failSummary, /issues\/new/);

  // Unknown subcommand exits 2
  assert.equal(
    await runCli(["unknown"], {
      fetchImpl,
      env: {},
      stdout: () => {},
      stderr: () => {},
    }),
    2,
  );
});


// ============================================================================
// Direct Upstream Record Update PR Automation — Synthetic Mock & Security Tests
// ============================================================================

const REALISTIC_APPROVED_V102_RECORD = {
  id: "plaonn/poolside",
  artifact: {
    kind: "git",
    remote: "https://github.com/plaonn/paseo-poolside.git",
    commit: COMMIT_V102,
    tag: "v1.0.2",
  },
  repository: {
    url: "https://github.com/plaonn/paseo-poolside",
    commit: COMMIT_V102,
  },
  categories: ["sidebar", "utils"],
  submittedAt: "2026-12-19T17:58:20Z",
  submittedBy: "plaonn",
  reviewedAt: "2026-12-23T02:39:12Z",
  publishedAt: "2026-12-23T02:39:12Z",
  review: {
    status: "passed",
    score: 4,
    platforms: ["desktop", "web", "ios", "android"],
    notes: [],
    capabilities: [
      {
        id: "cap.local-commands",
        label: "Local commands",
        summary: "Runs the Paseo usage CLI regularly and requests a provider refresh when you press refresh.",
      },
      {
        id: "cap.local-history",
        label: "Local history",
        summary: "Stores usage measurements and card order on the host using hashed identifiers.",
      },
    ],
    reviewUrl: "https://github.com/getpaseo/plugins/pull/6484",
    passed: [
      {
        id: "integrity",
        summary: "Verified the pinned Git tree and plugin entry files.",
      },
      {
        id: "dependencies",
        summary: "No dependency installation or build step is required.",
      },
      {
        id: "scope",
        summary: "Runs the Paseo usage CLI regularly and requests a provider refresh when you press refresh.",
      },
    ],
  },
};

interface RecordedWriteCall {
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH";
  pathname: string;
  search: string;
  body?: Record<string, unknown>;
  authHeader?: string;
}

type WriteMockRoute = (
  req: RecordedWriteCall,
  callIndex: number,
  init: { signal?: AbortSignal },
) => FetchResponseLike | Promise<FetchResponseLike>;

function createRecordedWriteFetch(
  routes: Record<string, WriteMockRoute | FetchResponseLike>,
): {
  fetchImpl: WriteFetchLike;
  calls: RecordedWriteCall[];
} {
  const calls: RecordedWriteCall[] = [];
  const fetchImpl: WriteFetchLike = async (urlStr, init) => {
    const parsed = new URL(urlStr);
    const parsedBody =
      typeof init.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    const record: RecordedWriteCall = {
      url: urlStr,
      method: init.method,
      pathname: parsed.pathname,
      search: parsed.search,
      body: parsedBody,
      authHeader: init.headers.Authorization,
    };
    calls.push(record);

    const keyMethodQuery = `${init.method} ${parsed.pathname}${parsed.search}`;
    const keyMethodPath = `${init.method} ${parsed.pathname}`;
    const keyQuery = `${parsed.pathname}${parsed.search}`;
    const handler =
      routes[keyMethodQuery] ??
      routes[keyMethodPath] ??
      (init.method === "GET" ? routes[keyQuery] ?? routes[parsed.pathname] : undefined);

    if (!handler) {
      return jsonResponse(
        { message: `Unmocked write-test route ${keyMethodQuery}` },
        { status: 404 },
      );
    }
    if (typeof handler === "function") {
      return await handler(record, calls.length, { signal: init.signal });
    }
    return handler;
  };
  return { fetchImpl, calls };
}

const RECORD_PATH = "plugins/plaonn/poolside.json";
const MAIN_REF = "GET /repos/plaonn/plugins/git/ref/heads/main";
const PATCH_MAIN = "PATCH /repos/plaonn/plugins/git/refs/heads/main";
const mainRef = (sha: string) => ({ ref: "refs/heads/main", object: { type: "commit", sha } });

function blobSha(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function pullPayload(
  branchName: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const number = typeof overrides.number === "number" ? overrides.number : 7450;
  return {
    number,
    title: "Update plaonn/poolside to v1.0.3",
    state: "open",
    html_url: `https://github.com/getpaseo/plugins/pull/${number}`,
    head: { ref: branchName, sha: UPDATED_COMMIT_SHA, repo: { full_name: "plaonn/plugins" } },
    base: { ref: "main", repo: { full_name: "getpaseo/plugins" } },
    user: { login: "plaonn" },
    changed_files: 1,
    commits: 1,
    ...overrides,
  };
}

function baseUpdatePrRoutes(overrides?: {
  tag?: string;
  commit?: string;
  userResponse?: FetchResponseLike;
  forkRepoResponse?: FetchResponseLike;
  upstreamMainSha?: string;
  forkMainSha?: string;
  upstreamRecord?: Record<string, unknown> | FetchResponseLike;
  openIssues?: FetchResponseLike;
  openPulls?: FetchResponseLike;
  exactHeadPulls?: WriteMockRoute | FetchResponseLike;
  shaSearch?: FetchResponseLike;
  existingForkBranch?: FetchResponseLike;
  patchMain?: WriteMockRoute | FetchResponseLike;
  createRef?: WriteMockRoute | FetchResponseLike;
  putContents?: WriteMockRoute | FetchResponseLike;
  createPull?: WriteMockRoute | FetchResponseLike;
  extraRoutes?: Record<string, WriteMockRoute | FetchResponseLike>;
}): Record<string, WriteMockRoute | FetchResponseLike> {
  const tag = overrides?.tag ?? "v1.0.3";
  const commit = overrides?.commit ?? COMMIT_V103;
  const upstreamMainSha = overrides?.upstreamMainSha ?? UPSTREAM_MAIN_SHA;
  const forkMainSha = overrides?.forkMainSha ?? upstreamMainSha;
  const branchName = buildUpdateBranchName(tag, commit);
  const headQuery = encodeURIComponent(`plaonn:${branchName}`);
  const searchQuery = encodeURIComponent(`repo:getpaseo/plugins is:pr "${commit}"`);

  const readBase = baseStableReleaseRoutes({
    tag,
    commit,
    annotatedTagSha: TAG_OBJ_V103,
    openIssues: overrides?.openIssues,
    openPulls: overrides?.openPulls,
  });

  const recordPayload =
    overrides?.upstreamRecord && "ok" in overrides.upstreamRecord
      ? (overrides.upstreamRecord as FetchResponseLike)
      : jsonResponse({
          sha: RECORD_BLOB_SHA,
          path: "plugins/plaonn/poolside.json",
          ...encodeContentsJson(overrides?.upstreamRecord ?? REALISTIC_APPROVED_V102_RECORD),
        });

  let committed: string | null = null;
  let forkMain = forkMainSha;
  const branchRef = () =>
    jsonResponse({
      ref: `refs/heads/${branchName}`,
      object: { type: "commit", sha: UPDATED_COMMIT_SHA },
    });
  const recordBody = () => ({
    sha: blobSha(committed ?? ""),
    path: RECORD_PATH,
    encoding: "base64",
    content: Buffer.from(committed ?? "", "utf8").toString("base64"),
  });
  const changedFile = () => ({
    filename: RECORD_PATH,
    status: "modified",
    sha: blobSha(committed ?? ""),
  });

  const routes: Record<string, WriteMockRoute | FetchResponseLike> = {};
  for (const [k, v] of Object.entries(readBase)) {
    routes[`GET ${k}`] =
      typeof v === "function"
        ? (req, idx) => (v as MockRoute)(new URL(req.url), idx)
        : v;
  }

  Object.assign(routes, {
    "GET /user":
      overrides?.userResponse ??
      jsonResponse(
        { login: "plaonn" },
        { headers: { "x-oauth-scopes": "public_repo" } },
      ),
    "GET /repos/plaonn/plugins":
      overrides?.forkRepoResponse ??
      jsonResponse({
        full_name: "plaonn/plugins",
        private: false,
        fork: true,
        default_branch: "main",
        parent: { full_name: "getpaseo/plugins" },
        source: { full_name: "getpaseo/plugins" },
        permissions: { push: true, pull: true, admin: true },
      }),
    "GET /repos/getpaseo/plugins": jsonResponse({
      full_name: "getpaseo/plugins",
      private: false,
      default_branch: "main",
    }),
    "GET /repos/getpaseo/plugins/git/ref/heads/main": jsonResponse({
      ref: "refs/heads/main",
      object: { type: "commit", sha: upstreamMainSha },
    }),
    [`GET /repos/getpaseo/plugins/contents/plugins/plaonn/poolside.json?ref=${upstreamMainSha}`]:
      recordPayload,
    [`GET /repos/getpaseo/plugins/pulls?state=all&head=${headQuery}&per_page=100`]:
      overrides?.exactHeadPulls ?? jsonResponse([]),
    [`GET /search/issues?q=${searchQuery}&per_page=30`]:
      overrides?.shaSearch ??
      jsonResponse({ total_count: 0, incomplete_results: false, items: [] }),
    [`GET /repos/plaonn/plugins/git/ref/heads/${branchName}`]:
      overrides?.existingForkBranch ??
      (() =>
        committed === null ? jsonResponse({ message: "Not Found" }, { status: 404 }) : branchRef()),
    [`GET /repos/plaonn/plugins/compare/${upstreamMainSha}...${forkMainSha}`]: jsonResponse({
      status: "behind",
      ahead_by: 0,
      behind_by: 3,
      merge_base_commit: { sha: forkMainSha },
    }),
    [`GET /repos/plaonn/plugins/commits/${UPDATED_COMMIT_SHA}`]: () =>
      jsonResponse({
        sha: UPDATED_COMMIT_SHA,
        parents: [{ sha: upstreamMainSha }],
        files: [changedFile()],
      }),
    [`GET /repos/plaonn/plugins/contents/${RECORD_PATH}?ref=${UPDATED_COMMIT_SHA}`]: () =>
      jsonResponse(recordBody()),
    [`GET /repos/getpaseo/plugins/contents/${RECORD_PATH}?ref=main`]: jsonResponse({
      sha: RECORD_BLOB_SHA,
      path: RECORD_PATH,
    }),
    ...Object.fromEntries(
      [7450, 7451, 7452].flatMap((number) => [
        [
          `GET /repos/getpaseo/plugins/pulls/${number}`,
          () => jsonResponse(pullPayload(branchName, { number })),
        ],
        [`GET /repos/getpaseo/plugins/pulls/${number}/files`, () => jsonResponse([changedFile()])],
      ]),
    ),
    "GET /repos/plaonn/plugins/git/ref/heads/main": () => jsonResponse(mainRef(forkMain)),
    "PATCH /repos/plaonn/plugins/git/refs/heads/main":
      overrides?.patchMain ??
      ((req) => {
        forkMain = String(req.body?.sha);
        return jsonResponse(mainRef(forkMain));
      }),
    "POST /repos/plaonn/plugins/git/refs":
      overrides?.createRef ??
      jsonResponse(
        {
          ref: `refs/heads/${branchName}`,
          object: { type: "commit", sha: upstreamMainSha },
        },
        { status: 201 },
      ),
    "PUT /repos/plaonn/plugins/contents/plugins/plaonn/poolside.json":
      overrides?.putContents ??
      ((req) => {
        committed = Buffer.from(String(req.body?.content), "base64").toString("utf8");
        return jsonResponse({
          content: { path: RECORD_PATH, sha: blobSha(committed) },
          commit: { sha: UPDATED_COMMIT_SHA },
        });
      }),
    "POST /repos/getpaseo/plugins/pulls":
      overrides?.createPull ??
      jsonResponse(pullPayload(branchName), { status: 201 }),
    ...(overrides?.extraRoutes ?? {}),
  });

  return routes;
}

test("pure helpers enforce SemVer ordering, deterministic branch names, strict PAT scope, minimal record diff, and secret redaction", () => {
  assert.equal(compareStableVersions("1.0.3", "1.0.2"), 1);
  assert.equal(compareStableVersions("1.0.2", "1.0.2"), 0);
  assert.equal(compareStableVersions("1.0.2", "1.0.3"), -1);
  assert.equal(compareStableVersions("1.10.0", "1.2.9"), 1);

  assert.equal(
    buildUpdateBranchName("v1.0.3", COMMIT_V103),
    `poolside/update-v1.0.3-${COMMIT_V103}`,
  );
  assert.throws(() => buildUpdateBranchName("v1.0.3-rc.1", COMMIT_V103));

  // OAuth scope validation: ONLY classic public_repo allowed; private/broader scopes fail closed
  assert.equal(validateOAuthScopesHeader("public_repo").ok, true);
  assert.equal(validateOAuthScopesHeader("repo").ok, false);
  assert.equal(validateOAuthScopesHeader("public_repo, repo").ok, false);
  assert.equal(validateOAuthScopesHeader("public_repo, workflow").ok, false);
  assert.equal(validateOAuthScopesHeader("public_repo, delete_repo").ok, false);
  assert.equal(validateOAuthScopesHeader("").ok, false);
  assert.equal(validateOAuthScopesHeader(null).ok, false);

  // Record update mutates ONLY artifact.commit, artifact.tag, repository.commit; preserves review/timestamps/categories verbatim
  const rawOriginal = `${JSON.stringify(REALISTIC_APPROVED_V102_RECORD, null, 2)}\n`;
  const updated = buildUpdatedRegistryRecord(rawOriginal, {
    tag: "v1.0.3",
    commitSha: COMMIT_V103,
  });
  assert.equal(updated.ok, true);
  if (updated.ok) {
    assert.deepEqual(updated.changedPaths, [
      "artifact.commit",
      "artifact.tag",
      "repository.commit",
    ]);
    assert.deepEqual(updated.categories, ["sidebar", "utils"]);
    const parsedUpdated = JSON.parse(updated.updatedJson) as typeof REALISTIC_APPROVED_V102_RECORD;
    assert.equal(parsedUpdated.artifact.commit, COMMIT_V103);
    assert.equal(parsedUpdated.artifact.tag, "v1.0.3");
    assert.equal(parsedUpdated.repository.commit, COMMIT_V103);
    assert.equal(parsedUpdated.artifact.remote, REALISTIC_APPROVED_V102_RECORD.artifact.remote);
    assert.equal(parsedUpdated.repository.url, REALISTIC_APPROVED_V102_RECORD.repository.url);
    assert.deepEqual(parsedUpdated.categories, REALISTIC_APPROVED_V102_RECORD.categories);
    assert.equal(parsedUpdated.submittedAt, REALISTIC_APPROVED_V102_RECORD.submittedAt);
    assert.equal(parsedUpdated.submittedBy, REALISTIC_APPROVED_V102_RECORD.submittedBy);
    assert.equal(parsedUpdated.publishedAt, REALISTIC_APPROVED_V102_RECORD.publishedAt);
    assert.equal(parsedUpdated.reviewedAt, REALISTIC_APPROVED_V102_RECORD.reviewedAt);
    assert.deepEqual(parsedUpdated.review, REALISTIC_APPROVED_V102_RECORD.review);
    assert.deepEqual(
      Object.keys(parsedUpdated),
      Object.keys(REALISTIC_APPROVED_V102_RECORD),
    );
  }

  // PR body is factual and explicitly does not impersonate upstream reviewer
  const prBody = buildUpdatePullRequestBody({
    tag: "v1.0.3",
    commitSha: COMMIT_V103,
    previousCommit: COMMIT_V102,
    previousTag: "v1.0.2",
    categories: ["sidebar", "utils"],
    mode: "release",
  });
  assert.match(prBody, /plaonn\/poolside/);
  assert.match(prBody, new RegExp(COMMIT_V103));
  assert.match(prBody, /not\*\* an upstream review or approval/i);
  assert.match(prBody, /Submitted for @plaonn/);
  assert.doesNotMatch(prBody, /Review passed|Score:\s*4|paseo-bot approved/i);

  // Secret redaction removes raw, URL-encoded, and base64 forms
  const encoded = encodeURIComponent(SYNTHETIC_PR_TOKEN);
  const b64 = Buffer.from(SYNTHETIC_PR_TOKEN, "utf8").toString("base64");
  const redacted = redactSecrets(
    `raw=${SYNTHETIC_PR_TOKEN} enc=${encoded} b64=${b64}`,
    [SYNTHETIC_PR_TOKEN],
  );
  assert.equal(redacted.includes(SYNTHETIC_PR_TOKEN), false);
  assert.equal(redacted.includes(b64), false);
  assert.match(redacted, /\[REDACTED\]/);
});

test("GitHubPrWriteClient enforces fixed destination/path allowlist and blocks forbidden methods before calling fetch", async () => {
  const { fetchImpl, calls } = createRecordedWriteFetch({});
  const client = new GitHubPrWriteClient({
    token: SYNTHETIC_PR_TOKEN,
    forkRepo: "plaonn/plugins",
    upstreamRepo: "getpaseo/plugins",
    recordPath: "plugins/plaonn/poolside.json",
    fetchImpl,
  });

  // Constructor refuses unexpected record path
  assert.throws(() =>
    new GitHubPrWriteClient({
      token: SYNTHETIC_PR_TOKEN,
      forkRepo: "plaonn/plugins",
      upstreamRepo: "getpaseo/plugins",
      recordPath: "plugins/other/evil.json",
      fetchImpl,
    }),
  );

  // Disallowed write targets: merge, review approval, labels, issue create, branch delete, other file, other repo, off-origin
  const disallowedCalls = [
    client.requestJson("DELETE" as "POST", "/repos/plaonn/plugins/git/refs/heads/poolside/update-v1.0.3"),
    client.requestJson("PATCH" as "POST", "/repos/plaonn/plugins/git/refs/heads/poolside/update-v1.0.3", { force: true }),
    client.putJson("/repos/getpaseo/plugins/pulls/7450/merge", {}),
    client.postJson("/repos/getpaseo/plugins/pulls/7450/reviews", { event: "APPROVE" }),
    client.postJson("/repos/getpaseo/plugins/issues/7450/labels", { labels: ["submission"] }),
    client.postJson("/repos/getpaseo/plugins/issues", { title: "Poolside" }),
    client.putJson("/repos/plaonn/plugins/contents/plugins/other/other.json", {}),
    client.putJson("/repos/getpaseo/plugins/contents/plugins/plaonn/poolside.json", {}),
    client.postJson("https://evil.example/repos/getpaseo/plugins/pulls", {}),
    client.postJson("/repos/getpaseo/plugins/pulls?extra=1", {}),
  ];

  for (const promise of disallowedCalls) {
    const res = await promise;
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.kind === "disallowed_write" || res.kind === "invalid_url");
    }
  }
  assert.equal(calls.length, 0, "Zero network/fetch calls may be issued for disallowed write paths or methods");
});

test("happy path opens exact one PR with synthetic credentials, exact single-file diff, zero real network, and no secret in outputs", async (t) => {
  // Guard globalThis.fetch to prove zero real network calls happen on mocked write paths
  const originalGlobalFetch = globalThis.fetch;
  let globalFetchCalled = false;
  globalThis.fetch = (async () => {
    globalFetchCalled = true;
    throw new Error("Real network fetch must never be called during mocked write tests");
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalGlobalFetch;
  });

  const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
  const result = await openUpstreamUpdatePr({
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    expectedCommit: COMMIT_V103,
    eventName: "release",
    eventRef: "refs/tags/v1.0.3",
    eventSha: COMMIT_V103,
    readToken: SYNTHETIC_READ_TOKEN,
    prToken: SYNTHETIC_PR_TOKEN,
    fetchImpl,
  });

  assert.equal(globalFetchCalled, false);
  assert.equal(result.status, "pr_created");
  assert.equal(result.exitCode, 0);
  assert.equal(result.pullRequest?.number, 7450);
  assert.equal(result.pullRequest?.url, "https://github.com/getpaseo/plugins/pull/7450");
  assert.equal(result.branchName, `poolside/update-v1.0.3-${COMMIT_V103}`);

  // Verify EXACT write calls: 1 branch create, 1 single-file PUT, 1 PR create — NO merge/approve/label/delete/force-push
  const writeCalls = calls.filter((c) => c.method !== "GET");
  assert.deepEqual(
    writeCalls.map((c) => `${c.method} ${c.pathname}`),
    [
      "POST /repos/plaonn/plugins/git/refs",
      "PUT /repos/plaonn/plugins/contents/plugins/plaonn/poolside.json",
      "POST /repos/getpaseo/plugins/pulls",
    ],
  );

  // Verify exact branch payload
  assert.deepEqual(writeCalls[0].body, {
    ref: `refs/heads/poolside/update-v1.0.3-${COMMIT_V103}`,
    sha: UPSTREAM_MAIN_SHA,
  });

  // Verify exact PUT file content mutates ONLY artifact.commit, artifact.tag, repository.commit
  const putBody = writeCalls[1].body!;
  assert.equal(putBody.sha, RECORD_BLOB_SHA);
  assert.equal(putBody.branch, `poolside/update-v1.0.3-${COMMIT_V103}`);
  const committedText = Buffer.from(String(putBody.content), "base64").toString("utf8");
  const committedJson = JSON.parse(committedText) as typeof REALISTIC_APPROVED_V102_RECORD;
  assert.equal(committedJson.artifact.commit, COMMIT_V103);
  assert.equal(committedJson.artifact.tag, "v1.0.3");
  assert.equal(committedJson.repository.commit, COMMIT_V103);
  assert.deepEqual(committedJson.review, REALISTIC_APPROVED_V102_RECORD.review);
  assert.equal(committedJson.reviewedAt, REALISTIC_APPROVED_V102_RECORD.reviewedAt);
  assert.equal(committedJson.publishedAt, REALISTIC_APPROVED_V102_RECORD.publishedAt);
  assert.equal(committedJson.submittedAt, REALISTIC_APPROVED_V102_RECORD.submittedAt);
  assert.deepEqual(committedJson.categories, REALISTIC_APPROVED_V102_RECORD.categories);

  // Verify exact PR payload
  const prPayload = writeCalls[2].body!;
  assert.equal(prPayload.title, "Update plaonn/poolside to v1.0.3");
  assert.equal(prPayload.head, `plaonn:poolside/update-v1.0.3-${COMMIT_V103}`);
  assert.equal(prPayload.base, "main");
  assert.equal(prPayload.maintainer_can_modify, true);

  // Verify zero secret leakage in result JSON or rendered summary
  const summary = renderUpdatePrStepSummary(result);
  const serialized = JSON.stringify(result) + "\n" + summary;
  assert.equal(serialized.includes(SYNTHETIC_PR_TOKEN), false);
  assert.equal(serialized.includes(SYNTHETIC_READ_TOKEN), false);
  assert.match(summary, /#7450/);
  assert.match(summary, /plugins\/plaonn\/poolside\.json/);
});

test("fork behind upstream is fast-forwarded by exactly one non-force update of fork main", async () => {
  const behind = await runUpdate(baseUpdatePrRoutes({ forkMainSha: FORK_BEHIND_SHA }));
  assert.equal(behind.result.status, "pr_created");
  assert.deepEqual(behind.writes, [
    PATCH_MAIN,
    "POST /repos/plaonn/plugins/git/refs",
    "PUT /repos/plaonn/plugins/contents/plugins/plaonn/poolside.json",
    "POST /repos/getpaseo/plugins/pulls",
  ]);
  const patchAt = behind.calls.findIndex((c) => c.method === "PATCH");
  assert.deepEqual(behind.calls[patchAt].body, { sha: UPSTREAM_MAIN_SHA, force: false });
  assert.equal(behind.calls[patchAt + 1].pathname, "/repos/plaonn/plugins/git/ref/heads/main");

  const current = await runUpdate(baseUpdatePrRoutes());
  assert.equal(current.result.status, "pr_created");
  assert.equal(current.calls.filter((c) => c.method === "PATCH").length, 0);
});

test("duplicate remote branch, open/closed/reopened PRs, and already-approved commits block all writes", async () => {
  const branchName = buildUpdateBranchName("v1.0.3", COMMIT_V103);

  const cases: Array<{
    name: string;
    routes: Record<string, WriteMockRoute | FetchResponseLike>;
    expectedStatus: string;
    expectedExitCode: 0 | 1;
  }> = [
    {
      name: "existing remote branch on fork (no force push)",
      routes: baseUpdatePrRoutes({
        existingForkBranch: jsonResponse({
          ref: `refs/heads/${branchName}`,
          object: { type: "commit", sha: UPSTREAM_MAIN_SHA },
        }),
      }),
      expectedStatus: "blocked_branch_exists",
      expectedExitCode: 1,
    },
    {
      name: "exact closed PR on deterministic branch",
      routes: baseUpdatePrRoutes({
        exactHeadPulls: jsonResponse([
          {
            number: 7401,
            title: "Update plaonn/poolside to v1.0.3",
            state: "closed",
            html_url: "https://github.com/getpaseo/plugins/pull/7401",
            head: { ref: branchName, sha: UPDATED_COMMIT_SHA },
            base: { ref: "main" },
            user: { login: "plaonn" },
          },
        ]),
      }),
      expectedStatus: "duplicate_closed",
      expectedExitCode: 1,
    },
    {
      name: "exact reopened (open) PR on deterministic branch",
      routes: baseUpdatePrRoutes({
        exactHeadPulls: jsonResponse([
          {
            number: 7402,
            title: "Update plaonn/poolside to v1.0.3",
            state: "open",
            html_url: "https://github.com/getpaseo/plugins/pull/7402",
            head: { ref: branchName, sha: UPDATED_COMMIT_SHA },
            base: { ref: "main" },
            user: { login: "plaonn" },
          },
        ]),
      }),
      expectedStatus: "duplicate_open",
      expectedExitCode: 0,
    },
    {
      name: "closed PR referencing same commit SHA via search",
      routes: baseUpdatePrRoutes({
        shaSearch: jsonResponse({
          total_count: 1,
          incomplete_results: false,
          items: [
            {
              number: 7403,
              title: "Review Poolside",
              state: "closed",
              html_url: "https://github.com/getpaseo/plugins/pull/7403",
            },
          ],
        }),
      }),
      expectedStatus: "duplicate_closed",
      expectedExitCode: 1,
    },
    {
      name: "open Poolside submission issue",
      routes: baseUpdatePrRoutes({
        openIssues: jsonResponse([
          {
            number: 7404,
            title: "Poolside",
            state: "open",
            labels: [{ name: "submission" }],
            html_url: "https://github.com/getpaseo/plugins/issues/7404",
            body: `### Source\n\nhttps://github.com/plaonn/paseo-poolside/tree/${COMMIT_V103}\n`,
          },
        ]),
      }),
      expectedStatus: "duplicate_open",
      expectedExitCode: 0,
    },
    {
      name: "already approved commit on upstream main",
      routes: baseUpdatePrRoutes({
        upstreamRecord: {
          ...REALISTIC_APPROVED_V102_RECORD,
          artifact: {
            ...REALISTIC_APPROVED_V102_RECORD.artifact,
            commit: COMMIT_V103,
            tag: "v1.0.3",
          },
          repository: {
            ...REALISTIC_APPROVED_V102_RECORD.repository,
            commit: COMMIT_V103,
          },
        },
      }),
      expectedStatus: "already_approved",
      expectedExitCode: 0,
    },
  ];

  for (const tc of cases) {
    const { fetchImpl, calls } = createRecordedWriteFetch(tc.routes);
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, tc.expectedStatus, `Case "${tc.name}" status mismatch`);
    assert.equal(result.exitCode, tc.expectedExitCode, `Case "${tc.name}" exitCode mismatch`);
    assert.equal(
      calls.filter((c) => c.method !== "GET").length,
      0,
      `Case "${tc.name}" must issue ZERO write requests`,
    );
  }
});

test("old/changed upstream record, stale/moved tag, missing fork, fork conflict, and token/scope problems fail closed with zero writes", async () => {
  // 1. Missing token -> read-only preflight only, then fallback submission link + setup instructions
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: "",
      fetchImpl,
    });
    assert.equal(result.status, "blocked_missing_token");
    assert.equal(result.exitCode, 1);
    assert.ok(
      calls.every((c) => c.method === "GET" && c.authHeader === undefined && c.pathname !== "/user"),
      "Missing token must issue only anonymous/read-token GETs",
    );
    assert.ok(result.fallbackSubmissionUrl?.includes(COMMIT_V103));
    assert.ok((result.setupInstructions?.length ?? 0) >= 3);
    const summary = renderUpdatePrStepSummary(result);
    assert.match(summary, /Open prefilled Paseo plugin submission form/);
    assert.match(summary, /plaonn\/plugins/);
  }

  // 2. Dry-run mode -> ZERO network calls
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const result = await openUpstreamUpdatePr({
      mode: "workflow_dispatch_dry_run",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "blocked_dry_run_mode");
    assert.equal(result.exitCode, 1);
    assert.equal(calls.length, 0);
  }

  // 3. Manual recovery without exact version-bound confirm -> ZERO network calls
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const result = await openUpstreamUpdatePr({
      mode: "manual_recovery",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      confirmOpenPr: "open-pr:v1.0.2",
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "blocked_invalid_input");
    assert.equal(result.exitCode, 1);
    assert.equal(calls.length, 0);
  }

  const readOnlyFailCases: Array<{
    name: string;
    routes: Record<string, WriteMockRoute | FetchResponseLike>;
    expectedStatus: string;
  }> = [
    {
      name: "plaonn/plugins fork missing (404)",
      routes: baseUpdatePrRoutes({
        forkRepoResponse: jsonResponse({ message: "Not Found" }, { status: 404 }),
      }),
      expectedStatus: "blocked_fork_missing",
    },
    {
      name: "plaonn/plugins exists as non-fork conflict",
      routes: baseUpdatePrRoutes({
        forkRepoResponse: jsonResponse({
          full_name: "plaonn/plugins",
          private: false,
          fork: false,
          default_branch: "main",
          permissions: { push: true },
        }),
      }),
      expectedStatus: "blocked_fork_conflict",
    },
    {
      name: "PAT carries private repo scope",
      routes: baseUpdatePrRoutes({
        userResponse: jsonResponse(
          { login: "plaonn" },
          { headers: { "x-oauth-scopes": "repo" } },
        ),
      }),
      expectedStatus: "blocked_excessive_token_scope",
    },
    {
      name: "PAT authenticated as wrong GitHub user",
      routes: baseUpdatePrRoutes({
        userResponse: jsonResponse(
          { login: "someone-else" },
          { headers: { "x-oauth-scopes": "public_repo" } },
        ),
      }),
      expectedStatus: "blocked_token_identity",
    },
    {
      name: "PAT lacks push permission on fork",
      routes: baseUpdatePrRoutes({
        forkRepoResponse: jsonResponse({
          full_name: "plaonn/plugins",
          private: false,
          fork: true,
          default_branch: "main",
          parent: { full_name: "getpaseo/plugins" },
          source: { full_name: "getpaseo/plugins" },
          permissions: { push: false },
        }),
      }),
      expectedStatus: "blocked_token_permissions",
    },
    {
      name: "upstream already approved newer v1.0.4 (stale release)",
      routes: baseUpdatePrRoutes({
        upstreamRecord: {
          ...REALISTIC_APPROVED_V102_RECORD,
          artifact: {
            ...REALISTIC_APPROVED_V102_RECORD.artifact,
            tag: "v1.0.4",
            commit: COMMIT_V103_MOVED,
          },
          repository: {
            ...REALISTIC_APPROVED_V102_RECORD.repository,
            commit: COMMIT_V103_MOVED,
          },
        },
      }),
      expectedStatus: "blocked_stale_release",
    },
    {
      name: "upstream record missing (404)",
      routes: baseUpdatePrRoutes({
        upstreamRecord: jsonResponse({ message: "Not Found" }, { status: 404 }),
      }),
      expectedStatus: "blocked_missing_upstream_record",
    },
    {
      name: "upstream record remote origin changed",
      routes: baseUpdatePrRoutes({
        upstreamRecord: {
          ...REALISTIC_APPROVED_V102_RECORD,
          artifact: {
            ...REALISTIC_APPROVED_V102_RECORD.artifact,
            remote: "https://github.com/other/paseo-poolside.git",
          },
        },
      }),
      expectedStatus: "blocked_upstream_record_changed",
    },
    {
      name: "tag moved concurrently on source repo",
      routes: baseUpdatePrRoutes({
        commit: COMMIT_V103_MOVED,
      }),
      expectedStatus: "blocked_tag_changed",
    },
    {
      name: "incomplete search results fail closed as unknown_upstream",
      routes: baseUpdatePrRoutes({
        shaSearch: jsonResponse({ total_count: 0, incomplete_results: true, items: [] }),
      }),
      expectedStatus: "unknown_upstream",
    },
  ];

  for (const tc of readOnlyFailCases) {
    const { fetchImpl, calls } = createRecordedWriteFetch(tc.routes);
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, tc.expectedStatus, `Case "${tc.name}" status mismatch`);
    assert.equal(result.exitCode, 1, `Case "${tc.name}" must fail closed`);
    assert.equal(
      calls.filter((c) => c.method !== "GET").length,
      0,
      `Case "${tc.name}" must issue ZERO write requests`,
    );
  }
});

test("HTTP timeout and 5xx ambiguity never retry writes and perform exact readback before deciding PR state", async () => {
  const branchName = buildUpdateBranchName("v1.0.3", COMMIT_V103);

  // Case 1: Timeout on POST /pulls + readback finds 0 PRs -> ambiguous_pr_state, NO retry (1 POST only)
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(
      baseUpdatePrRoutes({
        createPull: async (_req, _idx, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new Error(`timeout echoing ${SYNTHETIC_PR_TOKEN}`)),
            );
          }),
      }),
    );
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      timeoutMs: 25,
      fetchImpl,
    });
    assert.equal(result.status, "ambiguous_pr_state");
    assert.equal(result.exitCode, 1);
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.pathname === "/repos/getpaseo/plugins/pulls").length,
      1,
      "Must NEVER retry POST /pulls after ambiguous timeout",
    );
    assert.equal(
      JSON.stringify(result).includes(SYNTHETIC_PR_TOKEN),
      false,
      "Token echoed by network error must be redacted",
    );
  }

  // Case 2: 502 on POST /pulls + readback confirms EXACT 1 open PR with matching head ref & updatedCommitSha -> pr_created (recoveredByReadback)
  {
    let pullQueryCount = 0;
    const { fetchImpl, calls } = createRecordedWriteFetch(
      baseUpdatePrRoutes({
        exactHeadPulls: () => {
          pullQueryCount += 1;
          if (pullQueryCount === 1) return jsonResponse([]);
          return jsonResponse([
            {
              number: 7451,
              title: "Update plaonn/poolside to v1.0.3",
              state: "open",
              html_url: "https://github.com/getpaseo/plugins/pull/7451",
              head: { ref: branchName, sha: UPDATED_COMMIT_SHA },
              base: { ref: "main" },
              user: { login: "plaonn" },
            },
          ]);
        },
        createPull: jsonResponse({ message: "Bad Gateway" }, { status: 502 }),
      }),
    );
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "pr_created");
    assert.equal(result.exitCode, 0);
    assert.equal(result.pullRequest?.number, 7451);
    assert.equal(result.pullRequest?.recoveredByReadback, true);
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.pathname === "/repos/getpaseo/plugins/pulls").length,
      1,
    );
  }

  // Case 3: 502 on POST /pulls + readback has mismatched head SHA -> ambiguous_pr_state (no retry!)
  {
    let pullQueryCount = 0;
    const { fetchImpl, calls } = createRecordedWriteFetch(
      baseUpdatePrRoutes({
        exactHeadPulls: () => {
          pullQueryCount += 1;
          if (pullQueryCount === 1) return jsonResponse([]);
          return jsonResponse([
            {
              number: 7452,
              title: "Update plaonn/poolside to v1.0.3",
              state: "open",
              html_url: "https://github.com/getpaseo/plugins/pull/7452",
              head: { ref: branchName, sha: "0".repeat(40) },
              base: { ref: "main" },
              user: { login: "plaonn" },
            },
          ]);
        },
        createPull: jsonResponse({ message: "Bad Gateway" }, { status: 502 }),
        extraRoutes: {
          "GET /repos/getpaseo/plugins/pulls/7452": jsonResponse(
            pullPayload(branchName, {
              number: 7452,
              head: { ref: branchName, sha: "0".repeat(40), repo: { full_name: "plaonn/plugins" } },
            }),
          ),
        },
      }),
    );
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "ambiguous_pr_state");
    assert.equal(result.exitCode, 1);
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.pathname === "/repos/getpaseo/plugins/pulls").length,
      1,
    );
  }

  // Case 4: 500 on branch create -> stops immediately without PUT contents or POST pulls
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(
      baseUpdatePrRoutes({
        createRef: jsonResponse({ message: "Internal Server Error" }, { status: 500 }),
      }),
    );
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "ambiguous_write_state");
    assert.equal(result.exitCode, 1);
    assert.equal(calls.filter((c) => c.method === "PUT").length, 0);
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.pathname === "/repos/getpaseo/plugins/pulls").length,
      0,
    );
  }

  // Case 5: 500 on single-file PUT -> stops before opening any PR (no retry, no branch delete)
  {
    const { fetchImpl, calls } = createRecordedWriteFetch(
      baseUpdatePrRoutes({
        putContents: jsonResponse({ message: "Internal Server Error" }, { status: 500 }),
      }),
    );
    const result = await openUpstreamUpdatePr({
      mode: "release",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
      prToken: SYNTHETIC_PR_TOKEN,
      fetchImpl,
    });
    assert.equal(result.status, "ambiguous_write_state");
    assert.equal(result.exitCode, 1);
    assert.equal(
      calls.filter((c) => c.method === "POST" && c.pathname === "/repos/getpaseo/plugins/pulls").length,
      0,
    );
  }
});

test("CLI open-pr supports release and version-bound manual recovery, blocks dry-run/unsupported events, and redacts secrets", async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), "poolside-openpr-cli-"));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const checkoutDir = makeCheckoutFixture(t);

  // 1. CLI prepare writes GITHUB_OUTPUT status=ready for job 2 gating
  {
    const outputPath = join(workDir, "prepare_output.txt");
    const summaryPath = join(workDir, "prepare_summary.md");
    const { fetchImpl } = createRecordedFetch(baseStableReleaseRoutes());
    const code = await runCli(["prepare"], {
      fetchImpl,
      env: {
        GITHUB_EVENT_NAME: "release",
        GITHUB_REPOSITORY: "plaonn/paseo-poolside",
        GITHUB_REF: "refs/tags/v1.0.3",
        GITHUB_SHA: COMMIT_V103,
        RELEASE_TAG: "v1.0.3",
        EXPECTED_COMMIT_SHA: COMMIT_V103,
        RELEASE_CHECKOUT_DIR: checkoutDir,
        RELEASE_CHECKOUT_HEAD_SHA: COMMIT_V103,
        GITHUB_OUTPUT: outputPath,
        GITHUB_STEP_SUMMARY: summaryPath,
      },
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(code, 0);
    const out = readFileSync(outputPath, "utf8");
    assert.match(out, /^status=ready$/m);
    assert.match(out, /^release_tag=v1\.0\.3$/m);
    assert.match(out, new RegExp(`^commit_sha=${COMMIT_V103}$`, "m"));
  }

  // 2. CLI open-pr in manual recovery mode with exact confirmation succeeds with zero secret leakage
  {
    const summaryPath = join(workDir, "recovery_summary.md");
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const { fetchImpl } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const code = await runCli(["open-pr"], {
      fetchImpl,
      env: {
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RECOVERY_MODE: "true",
        GITHUB_REF: "refs/heads/main",
        GITHUB_REPOSITORY: "plaonn/paseo-poolside",
        RELEASE_TAG: "v1.0.3",
        EXPECTED_COMMIT_SHA: COMMIT_V103,
        CONFIRM_OPEN_PR: "open-pr:v1.0.3",
        GITHUB_TOKEN: SYNTHETIC_READ_TOKEN,
        PASEO_PLUGINS_PR_TOKEN: SYNTHETIC_PR_TOKEN,
        GITHUB_STEP_SUMMARY: summaryPath,
      },
      stdout: (line) => stdoutLines.push(line),
      stderr: (line) => stderrLines.push(line),
    });
    assert.equal(code, 0);
    const combined = `${stdoutLines.join("\n")}\n${stderrLines.join("\n")}\n${readFileSync(summaryPath, "utf8")}`;
    assert.match(combined, /pr_created/);
    assert.match(combined, /Manual version-bound recovery/);
    assert.equal(combined.includes(SYNTHETIC_PR_TOKEN), false);
    assert.equal(combined.includes(SYNTHETIC_READ_TOKEN), false);
  }

  // 3. CLI open-pr rejects dry-run workflow_dispatch (no RECOVERY_MODE) and pull_request with ZERO network calls
  for (const eventName of ["workflow_dispatch", "pull_request", ""]) {
    const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const code = await runCli(["open-pr"], {
      fetchImpl,
      env: {
        GITHUB_EVENT_NAME: eventName,
        GITHUB_REPOSITORY: "plaonn/paseo-poolside",
        RELEASE_TAG: "v1.0.3",
        EXPECTED_COMMIT_SHA: COMMIT_V103,
        PASEO_PLUGINS_PR_TOKEN: SYNTHETIC_PR_TOKEN,
      },
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(code, 1);
    assert.equal(calls.length, 0, `Event "${eventName}" must make zero network calls`);
  }
});

// ============================================================================
// Safety counterexamples: identity, one-file proof, ancestry, fallback, mutex
// ============================================================================

const BRANCH_V103 = buildUpdateBranchName("v1.0.3", COMMIT_V103);

async function runUpdate(routes: Record<string, WriteMockRoute | FetchResponseLike>) {
  const { fetchImpl, calls } = createRecordedWriteFetch(routes);
  const result = await openUpstreamUpdatePr({
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    expectedCommit: COMMIT_V103,
    prToken: SYNTHETIC_PR_TOKEN,
    fetchImpl,
  });
  const writes = calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.pathname}`);
  const prPosts = writes.filter((w) => w === "POST /repos/getpaseo/plugins/pulls").length;
  return { result, calls, writes, prPosts };
}

const head = (patch: Record<string, unknown>) => ({
  head: {
    ref: BRANCH_V103,
    sha: UPDATED_COMMIT_SHA,
    repo: { full_name: "plaonn/plugins" },
    ...patch,
  },
});

const WRONG_IDENTITIES: Array<[string, Record<string, unknown>]> = [
  ["wrong actor", { user: { login: "mallory" } }],
  ["missing actor", { user: null }],
  ["wrong head SHA", head({ sha: "0".repeat(40) })],
  ["wrong head ref", head({ ref: "other-branch" })],
  ["wrong head fork", head({ repo: { full_name: "mallory/plugins" } })],
  ["missing head fork", head({ repo: null })],
  ["wrong base ref", { base: { ref: "dev", repo: { full_name: "getpaseo/plugins" } } }],
  ["wrong base repository", { base: { ref: "main", repo: { full_name: "mallory/plugins" } } }],
  ["closed status", { state: "closed" }],
  ["foreign URL", { html_url: "https://github.com/mallory/plugins/pull/7450" }],
  ["URL for another number", { html_url: "https://github.com/getpaseo/plugins/pull/1" }],
  ["invalid number", { number: 0 }],
];

function assertAmbiguousPr(label: string, run: Awaited<ReturnType<typeof runUpdate>>) {
  assert.equal(run.result.status, "ambiguous_pr_state", label);
  assert.equal(run.result.exitCode, 1, label);
  assert.equal(run.result.pullRequest, undefined, label);
  assert.equal(run.result.fallbackSubmissionUrl, undefined, label);
  assert.equal(run.prPosts, 1, `${label}: POST /pulls must never be retried`);
  assert.doesNotMatch(renderUpdatePrStepSummary(run.result), /issues\/new/, label);
}

test("a 201 PR response with wrong actor, head, base, fork, status or URL is never success", async () => {
  for (const [label, patch] of WRONG_IDENTITIES) {
    const run = await runUpdate(
      baseUpdatePrRoutes({
        createPull: jsonResponse(pullPayload(BRANCH_V103, patch), { status: 201 }),
      }),
    );
    assertAmbiguousPr(label, run);
  }
});

test("normal and ambiguous PR creation both require an exact identity, count and file readback", async () => {
  const otherFile = { filename: "plugins/other/x.json", status: "modified", sha: "c".repeat(40) };
  const committedFile = (routes: ReturnType<typeof baseUpdatePrRoutes>) =>
    routes["GET /repos/getpaseo/plugins/pulls/7450/files"] as WriteMockRoute;
  const fileCases: Array<[string, (files: Array<Record<string, unknown>>) => unknown[]]> = [
    ["extra file", (files) => [...files, otherFile]],
    ["no files", () => []],
    ["other path", () => [otherFile]],
    ["renamed status", ([file]) => [{ ...file, status: "renamed" }]],
    ["different content blob", ([file]) => [{ ...file, sha: "c".repeat(40) }]],
  ];

  for (const ambiguous of [false, true]) {
    let listCount = 0;
    const createRoutes = () => {
      listCount = 0;
      return baseUpdatePrRoutes(
        ambiguous
          ? {
              createPull: jsonResponse({ message: "Bad Gateway" }, { status: 502 }),
              exactHeadPulls: () => {
                listCount += 1;
                return jsonResponse(listCount === 1 ? [] : [pullPayload(BRANCH_V103)]);
              },
            }
          : {},
      );
    };
    const label = (name: string) => `${ambiguous ? "ambiguous" : "normal"}: ${name}`;

    const good = await runUpdate(createRoutes());
    assert.equal(good.result.status, "pr_created", label("control"));
    assert.ok(good.calls.some((c) => c.pathname === "/repos/getpaseo/plugins/pulls/7450"));
    assert.ok(good.calls.some((c) => c.pathname === "/repos/getpaseo/plugins/pulls/7450/files"));

    const detailCases: Array<[string, Record<string, unknown>]> = [
      ...WRONG_IDENTITIES,
      ["another number", { number: 7451 }],
      ["two changed files", { changed_files: 2 }],
      ["two commits", { commits: 2 }],
    ];
    for (const [name, patch] of detailCases) {
      const routes = createRoutes();
      routes["GET /repos/getpaseo/plugins/pulls/7450"] = jsonResponse(
        pullPayload(BRANCH_V103, patch),
      );
      assertAmbiguousPr(label(name), await runUpdate(routes));
    }

    for (const [name, mutate] of fileCases) {
      const routes = createRoutes();
      const original = committedFile(routes);
      routes["GET /repos/getpaseo/plugins/pulls/7450/files"] = async (req, idx, init) => {
        const files = JSON.parse(await (await original(req, idx, init)).text()) as Array<
          Record<string, unknown>
        >;
        return jsonResponse(mutate(files));
      };
      assertAmbiguousPr(label(name), await runUpdate(routes));
    }

    for (const path of ["pulls/7450", "pulls/7450/files"]) {
      const routes = createRoutes();
      routes[`GET /repos/getpaseo/plugins/${path}`] = jsonResponse({}, { status: 500 });
      assertAmbiguousPr(label(`${path} unreadable`), await runUpdate(routes));
    }
  }
});

test("the commit must be proven as one exact file on the verified base before any PR", async () => {
  assert.equal(gitBlobSha1("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");

  const commitPath = `GET /repos/plaonn/plugins/commits/${UPDATED_COMMIT_SHA}`;
  const contentPath = `GET /repos/plaonn/plugins/contents/${RECORD_PATH}?ref=${UPDATED_COMMIT_SHA}`;
  const patchJson =
    (path: string, mutate: (body: Record<string, any>) => unknown) =>
    (routes: ReturnType<typeof baseUpdatePrRoutes>) => {
      const original = routes[path] as WriteMockRoute;
      routes[path] = async (req, idx, init) =>
        jsonResponse(mutate(JSON.parse(await (await original(req, idx, init)).text())));
    };
  const cases: Array<[string, (routes: ReturnType<typeof baseUpdatePrRoutes>) => void]> = [
    ["wrong parent", patchJson(commitPath, (b) => ({ ...b, parents: [{ sha: FORK_BEHIND_SHA }] }))],
    ["merge commit", patchJson(commitPath, (b) => ({ ...b, parents: [...b.parents, ...b.parents] }))],
    ["wrong commit", patchJson(commitPath, (b) => ({ ...b, sha: FORK_BEHIND_SHA }))],
    ["extra file", patchJson(commitPath, (b) => ({ ...b, files: [...b.files, b.files[0]] }))],
    ["added file", patchJson(commitPath, (b) => ({ ...b, files: [{ ...b.files[0], status: "added" }] }))],
    ["wrong blob", patchJson(commitPath, (b) => ({ ...b, files: [{ ...b.files[0], sha: "c".repeat(40) }] }))],
    [
      "different content",
      patchJson(contentPath, (b) => ({ ...b, content: Buffer.from("{}").toString("base64") })),
    ],
    [
      "upstream record changed",
      (routes) => {
        routes[`GET /repos/getpaseo/plugins/contents/${RECORD_PATH}?ref=main`] = jsonResponse({
          sha: "c".repeat(40),
        });
      },
    ],
    [
      "branch head moved",
      (routes) => {
        const path = `GET /repos/plaonn/plugins/git/ref/heads/${BRANCH_V103}`;
        const original = routes[path] as WriteMockRoute;
        let reads = 0;
        routes[path] = (req, idx, init) =>
          ++reads === 1
            ? original(req, idx, init)
            : jsonResponse({
                ref: `refs/heads/${BRANCH_V103}`,
                object: { type: "commit", sha: FORK_BEHIND_SHA },
              });
      },
    ],
    [
      "source tag moved after commit",
      (routes) => {
        const path = `GET /repos/plaonn/paseo-poolside/git/tags/${TAG_OBJ_V103}`;
        let reads = 0;
        routes[path] = () =>
          jsonResponse({
            sha: TAG_OBJ_V103,
            object: { type: "commit", sha: ++reads === 1 ? COMMIT_V103 : COMMIT_V103_MOVED },
          });
      },
    ],
  ];

  for (const [label, arrange] of cases) {
    const routes = baseUpdatePrRoutes();
    arrange(routes);
    const run = await runUpdate(routes);
    assert.equal(run.result.status, "blocked_commit_unverified", label);
    assert.equal(run.result.exitCode, 1, label);
    assert.equal(run.prPosts, 0, `${label}: no PR may be opened`);
    assert.equal(run.result.fallbackSubmissionUrl, undefined, label);
  }

  const wrongPut = await runUpdate(
    baseUpdatePrRoutes({
      putContents: jsonResponse({
        content: { path: RECORD_PATH, sha: "c".repeat(40) },
        commit: { sha: UPDATED_COMMIT_SHA },
      }),
    }),
  );
  assert.equal(wrongPut.result.status, "ambiguous_write_state");
  assert.equal(wrongPut.prPosts, 0);
});

test("fork main is updated only when proven purely behind; no write otherwise", async () => {
  const comparePath = `GET /repos/plaonn/plugins/compare/${UPSTREAM_MAIN_SHA}...${FORK_BEHIND_SHA}`;
  const behind = {
    status: "behind",
    ahead_by: 0,
    behind_by: 2,
    merge_base_commit: { sha: FORK_BEHIND_SHA },
  };
  const cases: Array<[string, FetchResponseLike, string]> = [
    ["diverged", jsonResponse({ ...behind, status: "diverged", ahead_by: 1 }), "blocked_fork_diverged"],
    ["ahead", jsonResponse({ ...behind, status: "ahead", ahead_by: 1, behind_by: 0 }), "blocked_fork_diverged"],
    ["behind with own commits", jsonResponse({ ...behind, ahead_by: 1 }), "unknown_fork_state"],
    ["zero behind_by", jsonResponse({ ...behind, behind_by: 0 }), "unknown_fork_state"],
    ["merge base mismatch", jsonResponse({ ...behind, merge_base_commit: { sha: "0".repeat(40) } }), "unknown_fork_state"],
    ["malformed", jsonResponse({}), "unknown_fork_state"],
    ["compare missing", jsonResponse({}, { status: 404 }), "unknown_fork_state"],
    ["compare failing", jsonResponse({}, { status: 502 }), "unknown_fork_state"],
  ];
  for (const [label, compare, status] of cases) {
    const run = await runUpdate(
      baseUpdatePrRoutes({
        forkMainSha: FORK_BEHIND_SHA,
        extraRoutes: { [comparePath]: compare },
      }),
    );
    assert.equal(run.result.status, status, label);
    assert.deepEqual(run.writes, [], `${label}: no ref update, branch or PR write`);
  }
});

test("manual fallback appears only when no write happened and no submission or branch exists", async () => {
  const existingBranch = jsonResponse({
    ref: `refs/heads/${BRANCH_V103}`,
    object: { type: "commit", sha: UPSTREAM_MAIN_SHA },
  });
  const closedBySha = jsonResponse({
    total_count: 1,
    incomplete_results: false,
    items: [{ number: 7403, title: "Review Poolside", state: "closed", html_url: "https://github.com/getpaseo/plugins/pull/7403" }],
  });
  const missingFork = jsonResponse({}, { status: 404 });

  const safe = await runUpdate(baseUpdatePrRoutes({ forkRepoResponse: missingFork }));
  assert.equal(safe.result.status, "blocked_fork_missing");
  assert.match(renderUpdatePrStepSummary(safe.result), /issues\/new/);

  const unsafe: Array<[string, Parameters<typeof baseUpdatePrRoutes>[0]]> = [
    ["existing branch", { forkRepoResponse: missingFork, existingForkBranch: existingBranch }],
    ["closed PR for commit", { forkRepoResponse: missingFork, shaSearch: closedBySha }],
    ["PR history unreadable", { forkRepoResponse: missingFork, shaSearch: jsonResponse({}, { status: 500 }) }],
    ["branch state unreadable", { existingForkBranch: jsonResponse({}, { status: 500 }) }],
    ["fork sync attempted", { forkMainSha: FORK_BEHIND_SHA, patchMain: jsonResponse({}, { status: 500 }) }],
    ["branch write failed", { createRef: jsonResponse({}, { status: 500 }) }],
    ["branch write rejected", { createRef: jsonResponse({}, { status: 422 }) }],
    ["file write failed", { putContents: jsonResponse({}, { status: 500 }) }],
    ["PR rejected", { createPull: jsonResponse({}, { status: 422 }) }],
  ];
  for (const [label, overrides] of unsafe) {
    const run = await runUpdate(baseUpdatePrRoutes(overrides));
    assert.equal(run.result.exitCode, 1, label);
    assert.equal(run.result.fallbackSubmissionUrl, undefined, label);
    const summary = renderUpdatePrStepSummary(run.result);
    assert.doesNotMatch(summary, /issues\/new/, label);
    assert.match(summary, /Manual submission link is withheld/, label);
  }
});

test("dry-run link is withheld on any earlier submission trace and never offered while a write job is pending", async () => {
  const branchPath = `/repos/plaonn/plugins/git/ref/heads/${BRANCH_V103}`;
  const headPath = `/repos/getpaseo/plugins/pulls?state=all&head=${encodeURIComponent(`plaonn:${BRANCH_V103}`)}&per_page=100`;
  const closed = { number: 7401, title: "Update", state: "closed", html_url: "https://github.com/getpaseo/plugins/pull/7401" };
  const cases: Array<[string, Record<string, FetchResponseLike>, string]> = [
    ["fork branch", { [branchPath]: jsonResponse({ ref: `refs/heads/${BRANCH_V103}`, object: { type: "commit", sha: UPSTREAM_MAIN_SHA } }) }, "blocked_branch_exists"],
    ["closed head PR", { [headPath]: jsonResponse([closed]) }, "duplicate_closed"],
    ["closed SHA PR", { "/search/issues": jsonResponse({ incomplete_results: false, items: [closed] }) }, "duplicate_closed"],
    ["search incomplete", { "/search/issues": jsonResponse({ incomplete_results: true, items: [] }) }, "unknown_upstream"],
  ];
  for (const [label, extraRoutes, status] of cases) {
    const { fetchImpl } = createRecordedFetch(baseStableReleaseRoutes({ extraRoutes }));
    const result = await preparePaseoSubmission({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      mode: "workflow_dispatch_dry_run",
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
    });
    assert.equal(result.status, status, label);
    assert.equal(result.submissionUrl, undefined, label);
    assert.doesNotMatch(renderStepSummary(result), /issues\/new/, label);
  }

  for (const mode of ["release", "manual_recovery"] as const) {
    const { fetchImpl } = createRecordedFetch(baseStableReleaseRoutes());
    const result = await preparePaseoSubmission({
      client: new GitHubReadOnlyClient({ fetchImpl }),
      mode,
      sourceRepo: "plaonn/paseo-poolside",
      tag: "v1.0.3",
      expectedCommit: COMMIT_V103,
    });
    assert.equal(result.status, "ready", mode);
    assert.equal(result.submissionUrl, undefined, mode);
    assert.doesNotMatch(renderStepSummary(result), /issues\/new/, mode);
  }
});

const readWorkflow = (name: string) =>
  readFileSync(fileURLToPath(new NodeURL(`../.github/workflows/${name}`, import.meta.url)), "utf8");

const WRITE_WORKFLOWS = [
  "paseo-release-submission.yml",
  "paseo-release-pr-recovery.yml",
  "paseo-release-reconcile.yml",
];

test("trusted code is pinned to the immutable workflow_sha and recovery is main-only", () => {
  for (const name of WRITE_WORKFLOWS) {
    const doc = readWorkflow(name);
    const refs = [...doc.matchAll(/^\s+ref:\s*(.+)$/gm)].map((m) => m[1].trim());
    assert.deepEqual(
      refs,
      [
        "${{ github.workflow_sha }}",
        name.includes("reconcile")
          ? "${{ steps.select.outputs.commit_sha }}"
          : "${{ steps.resolve.outputs.commit_sha }}",
        "${{ github.workflow_sha }}",
      ],
      name,
    );
    const writeJob = doc.slice(doc.indexOf("\n  open-upstream-update-pr:"));
    assert.equal(writeJob.match(/actions\/checkout@/g)?.length, 1, name);
    assert.doesNotMatch(writeJob, /\bnpm\b|release-checkout|steps\.(resolve|select)/, name);
  }
  const recovery = readWorkflow("paseo-release-pr-recovery.yml");
  assert.equal(recovery.match(/github\.ref == 'refs\/heads\/main'/g)?.length, 2);
});

test("CLI refuses manual recovery from any ref other than main with zero network calls", async () => {
  for (const ref of [undefined, "refs/heads/feature", "refs/tags/v1.0.3"]) {
    const { fetchImpl, calls } = createRecordedWriteFetch(baseUpdatePrRoutes());
    const code = await runCli(["open-pr"], {
      fetchImpl,
      env: {
        GITHUB_EVENT_NAME: "workflow_dispatch",
        RECOVERY_MODE: "true",
        GITHUB_REF: ref,
        GITHUB_REPOSITORY: "plaonn/paseo-poolside",
        RELEASE_TAG: "v1.0.3",
        EXPECTED_COMMIT_SHA: COMMIT_V103,
        CONFIRM_OPEN_PR: "open-pr:v1.0.3",
        PASEO_PLUGINS_PR_TOKEN: SYNTHETIC_PR_TOKEN,
      },
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(code, 1, String(ref));
    assert.equal(calls.length, 0, String(ref));
  }
});

test("every registration write job shares one non-cancelling repository-wide mutex", () => {
  const groups: string[] = [];
  for (const name of WRITE_WORKFLOWS) {
    const jobs = readWorkflow(name).split(/^jobs:\s*$/m)[1].split(/(?=^ {2}[a-z][a-z-]*:\s*$)/m);
    const writeJobs = jobs.filter((job) => job.includes("secrets."));
    assert.equal(writeJobs.length, 1, name);
    const mutex = /^ {4}concurrency:\n {6}group: (.+)\n {6}cancel-in-progress: false$/m.exec(writeJobs[0]);
    assert.ok(mutex, `${name}: write job needs a job-level mutex`);
    assert.doesNotMatch(mutex[1], /\$\{\{/, "group must not vary by tag, input or event");
    groups.push(mutex[1]);
  }
  assert.equal(new Set(groups).size, 1);
});

// Two different releases against one shared synthetic upstream. This models the
// mutex with a promise chain; it does not exercise GitHub's own scheduler.
test("racing releases open two PRs unlocked, and exactly one under the mutex", async () => {
  const COMMIT_V104 = "4".repeat(40);
  const race = async (locked: boolean) => {
    const openPulls: Record<string, unknown>[] = [];
    const writesByTag = new Map<string, number>();
    let tail: Promise<unknown> = Promise.resolve();
    const run = (tag: string, commit: string) => {
      const branch = buildUpdateBranchName(tag, commit);
      const routes = baseUpdatePrRoutes({ tag, commit });
      routes["GET /repos/getpaseo/plugins/pulls?state=open&per_page=100"] = () =>
        jsonResponse(openPulls);
      routes["POST /repos/getpaseo/plugins/pulls"] = () => {
        const payload = pullPayload(branch, { title: `Update plaonn/poolside to ${tag}` });
        openPulls.push(payload);
        return jsonResponse(payload, { status: 201 });
      };
      routes["GET /repos/getpaseo/plugins/pulls/7450"] = () => jsonResponse(pullPayload(branch));
      const { fetchImpl, calls } = createRecordedWriteFetch(routes);
      const execute = async () => {
        const result = await openUpstreamUpdatePr({
          mode: "release",
          sourceRepo: "plaonn/paseo-poolside",
          tag,
          expectedCommit: commit,
          prToken: SYNTHETIC_PR_TOKEN,
          fetchImpl,
        });
        writesByTag.set(tag, calls.filter((c) => c.method !== "GET").length);
        return result;
      };
      if (!locked) return execute();
      const next = tail.then(execute);
      tail = next;
      return next;
    };
    const results = await Promise.all([run("v1.0.3", COMMIT_V103), run("v1.0.4", COMMIT_V104)]);
    return { openPulls, writesByTag, statuses: results.map((r) => r.status) };
  };

  const unlocked = await race(false);
  assert.equal(unlocked.openPulls.length, 2, "duplicate check alone cannot close the race");

  const locked = await race(true);
  assert.deepEqual(locked.statuses, ["pr_created", "duplicate_open"]);
  assert.equal(locked.openPulls.length, 1);
  assert.equal(locked.writesByTag.get("v1.0.4"), 0);
});

// ============================================================================
// Scheduled reconciliation: wait for the open submission, then take the latest
// ============================================================================

const COMMIT_V104 = "4".repeat(40);
const COMMIT_V105 = "5".repeat(40);
const COMMITS: Record<string, string> = {
  "v1.0.2": COMMIT_V102,
  "v1.0.3": COMMIT_V103,
  "v1.0.4": COMMIT_V104,
  "v1.0.5": COMMIT_V105,
  "v1.0.6": "6".repeat(40),
};
const RELEASES_PATH = "/repos/plaonn/paseo-poolside/releases";
const REFS_PATH = "/repos/plaonn/plugins/git/matching-refs/heads/poolside/update-";

const releaseItem = (tag: string, patch: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: "2026-12-25T12:00:00Z",
  ...patch,
});

const NOISE_RELEASES = [
  releaseItem("v9.0.0", { draft: true, published_at: null }),
  releaseItem("v8.0.0", { prerelease: true }),
  releaseItem("v7.0.0-rc.1"),
  releaseItem("nightly"),
];
const THREE_VERSIONS = [
  releaseItem("v1.0.4"),
  ...NOISE_RELEASES,
  releaseItem("v1.0.5"),
  releaseItem("v1.0.3"),
];

const approvedAt = (tag: string) => ({
  ...REALISTIC_APPROVED_V102_RECORD,
  artifact: { ...REALISTIC_APPROVED_V102_RECORD.artifact, tag, commit: COMMITS[tag] },
  repository: { ...REALISTIC_APPROVED_V102_RECORD.repository, commit: COMMITS[tag] },
});

const branchRefs = (...tags: string[]) =>
  jsonResponse(
    tags.map((tag) => ({ ref: `refs/heads/${buildUpdateBranchName(tag, COMMITS[tag])}` })),
  );

function worldRoutes(options: {
  target?: string;
  approved?: string;
  releases?: unknown[];
  extra?: Record<string, WriteMockRoute | FetchResponseLike>;
} = {}) {
  const tag = options.target ?? "v1.0.5";
  return baseUpdatePrRoutes({
    tag,
    commit: COMMITS[tag],
    upstreamRecord: approvedAt(options.approved ?? "v1.0.2"),
    extraRoutes: {
      [`GET ${RELEASES_PATH}`]: jsonResponse(options.releases ?? THREE_VERSIONS),
      [`GET ${REFS_PATH}`]: jsonResponse([]),
      ...options.extra,
    },
  });
}

async function plan(routes: Record<string, WriteMockRoute | FetchResponseLike>) {
  const { fetchImpl, calls } = createRecordedWriteFetch(routes);
  const result = await planReconciliation({
    sourceRepo: "plaonn/paseo-poolside",
    readToken: SYNTHETIC_READ_TOKEN,
    fetchImpl,
  });
  assert.ok(
    calls.every((c) => c.method === "GET" && c.authHeader === `Bearer ${SYNTHETIC_READ_TOKEN}`),
    "preflight is read-only and never uses the PAT",
  );
  return { result, calls };
}

async function submit(
  routes: Record<string, WriteMockRoute | FetchResponseLike>,
  tag: string,
  mode: "release" | "scheduled_reconcile" | "manual_recovery" = "scheduled_reconcile",
) {
  const { fetchImpl, calls } = createRecordedWriteFetch(routes);
  const result = await openUpstreamUpdatePr({
    mode,
    sourceRepo: "plaonn/paseo-poolside",
    tag,
    expectedCommit: COMMITS[tag],
    ...(mode === "manual_recovery" ? { confirmOpenPr: `open-pr:${tag}` } : {}),
    prToken: SYNTHETIC_PR_TOKEN,
    fetchImpl,
  });
  return { result, calls, writes: calls.filter((c) => c.method !== "GET") };
}

async function latestFrom(pages: FetchResponseLike[], maxPages?: number) {
  const routes: Record<string, MockRoute | FetchResponseLike> = {
    [`${RELEASES_PATH}?per_page=100`]: pages[0],
  };
  pages.slice(1).forEach((page, i) => {
    routes[`${RELEASES_PATH}?page=${i + 2}`] = page;
  });
  const { fetchImpl } = createRecordedFetch(routes);
  return selectLatestStableRelease({
    client: new GitHubReadOnlyClient({ fetchImpl }),
    sourceRepo: "plaonn/paseo-poolside",
    maxPages,
  });
}

const nextPage = (items: unknown[], page: number) =>
  jsonResponse(items, {
    headers: { link: `<https://api.github.com${RELEASES_PATH}?page=${page}>; rel="next"` },
  });

test("latest selection is numeric SemVer over every page and excludes draft, prerelease and nonstable", async () => {
  const picked = await latestFrom([
    nextPage([releaseItem("v1.0.9"), ...NOISE_RELEASES], 2),
    jsonResponse([releaseItem("v1.0.10"), releaseItem("v1.0.2")]),
  ]);
  assert.deepEqual(picked, { ok: true, latest: { tag: "v1.0.10", version: "1.0.10" } });
  assert.deepEqual(await latestFrom([jsonResponse(NOISE_RELEASES)]), { ok: true, latest: null });
});

test("truncated, rate-limited, malformed or ambiguous release metadata fails closed", async () => {
  const good = releaseItem("v1.0.3");
  const cases: Array<[string, FetchResponseLike[], number?]> = [
    ["page cap", [nextPage([good], 2), nextPage([good], 3)], 1],
    ["second page missing", [nextPage([good], 2)]],
    ["second page failing", [nextPage([good], 2), jsonResponse({}, { status: 502 })]],
    ["off-origin next", [jsonResponse([good], { headers: { link: '<https://evil.example/r>; rel="next"' } })]],
    ["rate limit 403", [jsonResponse({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } })]],
    ["rate limit 429", [jsonResponse({}, { status: 429 })]],
    ["not an array", [jsonResponse({ message: "x" })]],
    ["null item", [jsonResponse([good, null])]],
    ["missing draft flag", [jsonResponse([good, releaseItem("v1.0.4", { draft: undefined })])]],
    ["string prerelease flag", [jsonResponse([releaseItem("v1.0.4", { prerelease: "false" })])]],
    ["missing tag", [jsonResponse([good, { draft: false, prerelease: false }])]],
    ["unpublished stable", [jsonResponse([releaseItem("v1.0.4", { published_at: null })])]],
    ["duplicate tag", [jsonResponse([good, good])]],
  ];
  for (const [label, pages, maxPages] of cases) {
    assert.equal((await latestFrom(pages, maxPages)).ok, false, label);
    const { result } = await plan(
      worldRoutes({ extra: { [`GET ${RELEASES_PATH}`]: pages[0] } }),
    );
    if (label === "page cap" || label === "off-origin next" || label.startsWith("second")) continue;
    assert.equal(result.status, "error", label);
  }
});

test("three versions: wait while a submission is open, then take only the latest", async () => {
  const openPr = (title: string) =>
    jsonResponse([
      {
        number: 7450,
        title,
        state: "open",
        html_url: "https://github.com/getpaseo/plugins/pull/7450",
        head: { ref: buildUpdateBranchName("v1.0.3", COMMIT_V103) },
        user: { login: "plaonn" },
        body: "plugins/plaonn/poolside.json",
      },
    ]);
  const openIssue = jsonResponse([
    {
      number: 7404,
      title: "Poolside",
      state: "open",
      labels: [{ name: "submission" }],
      html_url: "https://github.com/getpaseo/plugins/issues/7404",
      body: `### Source\n\nhttps://github.com/plaonn/paseo-poolside/tree/${COMMIT_V103}\n`,
    },
  ]);

  for (const [label, key, response] of [
    ["old PR open", "GET /repos/getpaseo/plugins/pulls?state=open&per_page=100", openPr("Update plaonn/poolside to v1.0.3")],
    ["old issue open", "GET /repos/getpaseo/plugins/issues?state=open&per_page=100", openIssue],
  ] as const) {
    const extra = { [key]: response, [`GET ${REFS_PATH}`]: branchRefs("v1.0.3") };
    const planned = await plan(worldRoutes({ extra }));
    assert.equal(planned.result.status, "skip", label);
    assert.equal(planned.result.exitCode, 0, label);
    assert.match(planned.result.reason, /duplicate_open/, label);
    const run = await submit(worldRoutes({ extra }), "v1.0.5");
    assert.equal(run.result.status, "duplicate_open", label);
    assert.deepEqual(run.writes, [], label);
    assert.ok(run.calls.every((c) => c.pathname !== "/user"), `${label}: PAT unused`);
  }

  for (const [label, approved] of [
    ["old merged", "v1.0.3"],
    ["old closed unmerged", "v1.0.2"],
  ] as const) {
    const options = { approved, extra: { [`GET ${REFS_PATH}`]: branchRefs("v1.0.3") } };
    const planned = await plan(worldRoutes(options));
    assert.equal(planned.result.status, "candidate", label);
    assert.equal(planned.result.releaseTag, "v1.0.5", `${label}: v1.0.4 is never submitted`);
    const run = await submit(worldRoutes(options), "v1.0.5");
    assert.equal(run.result.status, "pr_created", label);
    assert.match(run.result.prBody ?? "", /scheduled reconciliation/, label);
  }
});

test("same-tag history, newer approval and withdrawn releases are left to manual judgment", async () => {
  const closed = (patch: Record<string, unknown>) =>
    jsonResponse({
      total_count: 1,
      incomplete_results: false,
      items: [{ number: 7500, title: "Poolside", state: "closed", html_url: "https://github.com/getpaseo/plugins/issues/7500", ...patch }],
    });
  const search = (query: string) => `GET /search/issues?q=${encodeURIComponent(`repo:getpaseo/plugins ${query}`)}&per_page=100`;
  const shaPr = `GET /search/issues?q=${encodeURIComponent(`repo:getpaseo/plugins is:pr "${COMMIT_V105}"`)}&per_page=30`;
  const tagUrl = { body: "https://github.com/plaonn/paseo-poolside/tree/v1.0.5" };

  const skips: Array<[string, Parameters<typeof worldRoutes>[0]]> = [
    ["earlier branch for same tag", { extra: { [`GET ${REFS_PATH}`]: branchRefs("v1.0.5") } }],
    ["retagged: same tag, other commit", { extra: { [`GET ${REFS_PATH}`]: jsonResponse([{ ref: `refs/heads/poolside/update-v1.0.5-${"a".repeat(40)}` }]) } }],
    ["closed PR for same commit", { extra: { [shaPr]: closed({}) } }],
    ["closed issue for same commit", { extra: { [search(`is:issue "${COMMIT_V105}"`)]: closed({}) } }],
    ["rejected issue naming the tag", { extra: { [search('is:issue "v1.0.5" poolside')]: closed(tagUrl) } }],
    ["rejected PR naming the tag", { extra: { [search('is:pr "v1.0.5" poolside')]: closed({ title: "Update plaonn/poolside to v1.0.5" }) } }],
    ["approved equals latest", { approved: "v1.0.5" }],
    ["approved newer than latest", { approved: "v1.0.6" }],
    ["newer version already tried (withdrawn)", { extra: { [`GET ${REFS_PATH}`]: branchRefs("v1.0.6") } }],
    ["setup incomplete", { extra: { "GET /repos/plaonn/plugins": jsonResponse({}, { status: 404 }) } }],
  ];
  for (const [label, options] of skips) {
    const { result } = await plan(worldRoutes(options));
    assert.equal(result.status, "skip", `${label}: ${result.reason}`);
    assert.equal(result.exitCode, 0, label);
    if (label === "setup incomplete") continue;
    const run = await submit(worldRoutes(options), "v1.0.5");
    assert.equal(run.result.exitCode, 0, label);
    assert.notEqual(run.result.status, "pr_created", label);
    assert.deepEqual(run.writes, [], label);
  }

  // Unrelated hits (another plugin, another version) must not block the latest release.
  const unrelated = await plan(
    worldRoutes({
      extra: {
        [search('is:pr "v1.0.5" poolside')]: closed({ title: "Update someone/other to v1.0.5", body: "poolside" }),
        [search('is:issue "v1.0.5" poolside')]: closed({ title: "Update plaonn/poolside to v1.0.50" }),
      },
    }),
  );
  assert.equal(unrelated.result.status, "candidate", unrelated.result.reason);

  const errors: Array<[string, Record<string, FetchResponseLike>]> = [
    ["branch list unreadable", { [`GET ${REFS_PATH}`]: jsonResponse({}, { status: 500 }) }],
    ["history rate limited", { [search('is:pr "v1.0.5" poolside')]: jsonResponse({}, { status: 429 }) }],
    ["history truncated", { [search('is:pr "v1.0.5" poolside')]: jsonResponse({ total_count: 101, incomplete_results: false, items: [] }) }],
    ["open PR list failing", { "GET /repos/getpaseo/plugins/pulls?state=open&per_page=100": jsonResponse({}, { status: 500 }) }],
  ];
  for (const [label, extra] of errors) {
    const { result } = await plan(worldRoutes({ extra }));
    assert.equal(result.status, "error", label);
    assert.equal(result.exitCode, 1, label);
  }
  const untagged = approvedAt("v1.0.2");
  const { result } = await plan(
    worldRoutes({
      extra: {
        [`GET /repos/getpaseo/plugins/contents/${RECORD_PATH}?ref=${UPSTREAM_MAIN_SHA}`]: jsonResponse({
          sha: RECORD_BLOB_SHA,
          path: RECORD_PATH,
          ...encodeContentsJson({ ...untagged, artifact: { ...untagged.artifact, tag: undefined } }),
        }),
      },
    }),
  );
  assert.equal(result.status, "error", "approved record without a tag cannot be compared");
});

test("stale release events and candidates overtaken during tests open nothing; recovery stays explicit", async () => {
  for (const mode of ["release", "scheduled_reconcile"] as const) {
    const run = await submit(worldRoutes({ target: "v1.0.3" }), "v1.0.3", mode);
    assert.equal(run.result.status, "skipped_not_latest", mode);
    assert.equal(run.result.exitCode, 0, mode);
    assert.deepEqual(run.writes, [], mode);
    assert.equal(run.result.fallbackSubmissionUrl, undefined, mode);
  }

  // v1.0.4 was the candidate; v1.0.5 appeared while its tests were running.
  const before = await plan(worldRoutes({ target: "v1.0.4", releases: [releaseItem("v1.0.4")] }));
  assert.equal(before.result.releaseTag, "v1.0.4");
  const moved = await submit(worldRoutes({ target: "v1.0.4" }), "v1.0.4");
  assert.equal(moved.result.status, "skipped_not_latest");
  assert.deepEqual(moved.writes, []);
  assert.equal((await plan(worldRoutes())).result.releaseTag, "v1.0.5");

  const recovery = await submit(worldRoutes({ target: "v1.0.3" }), "v1.0.3", "manual_recovery");
  assert.equal(recovery.result.status, "pr_created");
});

test("an ambiguous PR write is never recreated by a later scheduled run", async () => {
  const routes = worldRoutes({
    extra: { "POST /repos/getpaseo/plugins/pulls": jsonResponse({}, { status: 502 }) },
  });
  const first = await submit(routes, "v1.0.5");
  assert.equal(first.result.status, "ambiguous_pr_state");
  assert.equal(first.result.exitCode, 1);

  // Same synthetic world: the fork branch from the first run is still there.
  const later = await plan(routes);
  assert.equal(later.result.status, "skip");
  assert.match(later.result.reason, /blocked_branch_exists/);
  const again = await submit(routes, "v1.0.5");
  assert.deepEqual(again.writes, []);
});

test("a cancelled pending write run loses nothing: the next schedule takes the latest", async () => {
  const published = ["v1.0.3"];
  const open: Record<string, unknown>[] = [];
  const submitted: string[] = [];
  let approved = "v1.0.2";
  let releaseFirstPost = () => {};
  const firstPostHeld = new Promise<void>((resolve) => (releaseFirstPost = resolve));
  let signalFirstPost = () => {};
  const firstPostReached = new Promise<void>((resolve) => (signalFirstPost = resolve));
  const routesFor = (tag: string) => {
    const branch = buildUpdateBranchName(tag, COMMITS[tag]);
    const routes = worldRoutes({ target: tag, approved });
    routes[`GET ${RELEASES_PATH}`] = () => jsonResponse(published.map((t) => releaseItem(t)));
    routes["GET /repos/getpaseo/plugins/pulls?state=open&per_page=100"] = () => jsonResponse(open);
    routes["POST /repos/getpaseo/plugins/pulls"] = async () => {
      if (tag === "v1.0.3") {
        signalFirstPost();
        await firstPostHeld;
      }
      const payload = pullPayload(branch, { title: `Update plaonn/poolside to ${tag}` });
      open.push(payload);
      submitted.push(tag);
      return jsonResponse(payload, { status: 201 });
    };
    routes["GET /repos/getpaseo/plugins/pulls/7450"] = () => jsonResponse(pullPayload(branch));
    return routes;
  };
  // GitHub concurrency semantics, modelled: one running, at most one pending, newest wins.
  type Run = () => ReturnType<typeof submit>;
  let pending: Run | null = null;
  const enqueue = (tag: string) => {
    pending = () => submit(routesFor(tag), tag, "release");
  };

  const running = submit(routesFor("v1.0.3"), "v1.0.3", "release");
  await firstPostReached; // v1.0.3 holds the mutex while newer releases arrive
  published.push("v1.0.4");
  enqueue("v1.0.4");
  published.push("v1.0.5");
  enqueue("v1.0.5"); // replaces the v1.0.4 run before it starts
  releaseFirstPost();
  assert.equal((await running).result.status, "pr_created");
  const queued = await (pending as unknown as Run)();
  assert.equal(queued.result.status, "duplicate_open");
  assert.deepEqual(queued.writes, []);
  assert.deepEqual(submitted, ["v1.0.3"]);
  assert.equal((await plan(routesFor("v1.0.5"))).result.status, "skip");

  open.length = 0;
  approved = "v1.0.3";
  const next = await plan(routesFor("v1.0.5"));
  assert.equal(next.result.releaseTag, "v1.0.5");
  await submit(routesFor("v1.0.5"), "v1.0.5");
  assert.deepEqual(submitted, ["v1.0.3", "v1.0.5"]);
});

test("CLI reconcile and scheduled open-pr: outputs, main-only, unconfigured token is a skip", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "poolside-reconcile-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outputPath = join(dir, "out.txt");
  const env = {
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: UPSTREAM_MAIN_SHA,
    GITHUB_REPOSITORY: "plaonn/paseo-poolside",
    GITHUB_TOKEN: SYNTHETIC_READ_TOKEN,
  };
  const quiet = { stdout: () => {}, stderr: () => {} };
  const planned = createRecordedWriteFetch(worldRoutes());
  assert.equal(
    await runCli(["reconcile"], { ...quiet, fetchImpl: planned.fetchImpl, env: { ...env, GITHUB_OUTPUT: outputPath } }),
    0,
  );
  const out = readFileSync(outputPath, "utf8");
  assert.match(out, /^status=candidate$/m);
  assert.match(out, /^release_tag=v1\.0\.5$/m);
  assert.match(out, new RegExp(`^commit_sha=${COMMIT_V105}$`, "m"));

  const writeEnv = { ...env, RELEASE_TAG: "v1.0.5", EXPECTED_COMMIT_SHA: COMMIT_V105 };
  const checkoutDir = makeCheckoutFixture(t, {
    pkg: { name: "paseo-poolside", version: "1.0.5", private: true },
  });
  const preparePath = join(dir, "prepare.txt");
  assert.equal(
    await runCli(["prepare"], {
      ...quiet,
      fetchImpl: createRecordedWriteFetch(
        worldRoutes({
          extra: {
            [`GET /repos/getpaseo/plugins/contents/${RECORD_PATH}?ref=main`]: jsonResponse(
              encodeContentsJson(approvedAt("v1.0.2")),
            ),
          },
        }),
      ).fetchImpl,
      env: {
        ...writeEnv,
        RELEASE_CHECKOUT_DIR: checkoutDir,
        RELEASE_CHECKOUT_HEAD_SHA: COMMIT_V105,
        GITHUB_OUTPUT: preparePath,
      },
    }),
    0,
  );
  assert.match(readFileSync(preparePath, "utf8"), /^status=ready$/m);
  const unconfigured = createRecordedWriteFetch(worldRoutes());
  assert.equal(await runCli(["open-pr"], { ...quiet, fetchImpl: unconfigured.fetchImpl, env: writeEnv }), 0);
  assert.ok(unconfigured.calls.every((c) => c.method === "GET"));

  const wrongRef = createRecordedWriteFetch(worldRoutes());
  assert.equal(
    await runCli(["open-pr"], {
      ...quiet,
      fetchImpl: wrongRef.fetchImpl,
      env: { ...writeEnv, GITHUB_REF: "refs/heads/feature", PASEO_PLUGINS_PR_TOKEN: SYNTHETIC_PR_TOKEN },
    }),
    1,
  );
  assert.equal(wrongRef.calls.length, 0);
});

test("reconcile workflow is schedule-only, gates npm on a candidate and isolates the PAT", () => {
  const doc = readWorkflow("paseo-release-reconcile.yml");
  assert.match(doc, /^on:\n {2}schedule:\n {4}- cron: "17 \* \* \* \*"\n\npermissions: \{\}$/m);
  assert.doesNotMatch(doc, /:\s*write\b|write-all/);
  for (const ref of [...doc.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1])) {
    assert.match(ref, /@[0-9a-f]{40}$/);
  }
  const steps = doc.split(/(?=\n {6}- name:)/g);
  const checkouts = steps.filter((step) => step.includes("actions/checkout@"));
  assert.ok(checkouts.every((step) => step.includes("persist-credentials: false")));
  const gated = steps.filter((step) => /run:\s*npm |release-checkout/.test(step));
  assert.equal(gated.length, 6);
  for (const step of gated) {
    assert.match(step, /if: steps\.select\.outputs\.status == 'candidate'/);
    if (/run:\s*npm /.test(step)) assert.doesNotMatch(step, /TOKEN|secrets\./);
  }
  const [verifyJob, writeJob] = doc.split("\n  open-upstream-update-pr:");
  assert.doesNotMatch(verifyJob, /secrets\./);
  assert.deepEqual([...writeJob.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]), ["PASEO_PLUGINS_PR_TOKEN"]);
  assert.match(writeJob, /needs\.verify-latest-release\.outputs\.status == 'ready'/);
});

// ============================================================================
// Fork main fast-forward: documented non-force ref update, no other sync path
// ============================================================================

function assertStoppedAfterPatch(
  label: string,
  run: Awaited<ReturnType<typeof runUpdate>>,
  status: string,
) {
  assert.equal(run.result.status, status, label);
  assert.equal(run.result.exitCode, 1, label);
  assert.deepEqual(run.writes, [PATCH_MAIN], `${label}: one attempt, no fallback, branch or PR`);
  assert.equal(run.result.fallbackSubmissionUrl, undefined, label);
}

test("a fork main that moves after the compare is never overwritten", async () => {
  const MIDDLE = "a1".repeat(20);
  const OWN_COMMIT = "b2".repeat(20);
  const parents: Record<string, string[]> = {
    [UPSTREAM_MAIN_SHA]: [MIDDLE],
    [MIDDLE]: [FORK_BEHIND_SHA],
    [OWN_COMMIT]: [FORK_BEHIND_SHA],
    [FORK_BEHIND_SHA]: [],
  };
  const isAncestor = (ancestor: string, tip: string): boolean =>
    ancestor === tip || (parents[tip] ?? []).some((parent) => isAncestor(ancestor, parent));

  for (const [label, movedTo, status] of [
    ["diverged", OWN_COMMIT, "blocked_fork_sync_rejected"],
    ["still behind", MIDDLE, "pr_created"],
  ] as const) {
    let head = FORK_BEHIND_SHA;
    const run = await runUpdate(
      baseUpdatePrRoutes({
        forkMainSha: FORK_BEHIND_SHA,
        extraRoutes: {
          [MAIN_REF]: () => jsonResponse(mainRef(head)),
          [`GET /repos/plaonn/plugins/compare/${UPSTREAM_MAIN_SHA}...${FORK_BEHIND_SHA}`]: () => {
            head = movedTo; // the push lands after the ancestry proof
            return jsonResponse({
              status: "behind",
              ahead_by: 0,
              behind_by: 2,
              merge_base_commit: { sha: FORK_BEHIND_SHA },
            });
          },
          [PATCH_MAIN]: (req) => {
            const next = String(req.body?.sha);
            if (req.body?.force !== true && !isAncestor(head, next)) {
              return jsonResponse({ message: "Update is not a fast forward" }, { status: 422 });
            }
            head = next;
            return jsonResponse(mainRef(head));
          },
        },
      }),
    );
    if (status === "pr_created") {
      assert.equal(run.result.status, status, label);
      assert.equal(head, UPSTREAM_MAIN_SHA, label);
    } else {
      assertStoppedAfterPatch(label, run, status);
      assert.equal(head, OWN_COMMIT, "the fork's own commit survives");
      assert.match(run.result.reason, /by hand/);
    }
  }
});

test("rejected, unavailable or ambiguous fork updates stop without retry or fallback sync", async () => {
  const failing = (status: number) => jsonResponse({ message: "x" }, { status });
  const cases: Array<[string, WriteMockRoute | FetchResponseLike, string]> = [
    ["not fast-forward or object missing", failing(422), "blocked_fork_sync_rejected"],
    ["not found", failing(404), "blocked_fork_sync_rejected"],
    ["conflict", failing(409), "blocked_fork_sync_rejected"],
    ["forbidden", failing(403), "blocked_token_permissions"],
    ["unauthorized", failing(401), "blocked_token_permissions"],
    ["server error", failing(500), "ambiguous_write_state"],
    ["bad gateway", failing(502), "ambiguous_write_state"],
    ["request timeout", failing(408), "ambiguous_write_state"],
    ["malformed success", jsonResponse("not json"), "ambiguous_write_state"],
    ["network error", () => { throw new Error("socket closed"); }, "ambiguous_write_state"],
  ];
  for (const [label, patchMain, status] of cases) {
    const run = await runUpdate(baseUpdatePrRoutes({ forkMainSha: FORK_BEHIND_SHA, patchMain }));
    assertStoppedAfterPatch(label, run, status);
  }

  // An upstream commit the fork cannot see fails at the ancestry proof, before any write.
  const unseen = await runUpdate(
    baseUpdatePrRoutes({
      forkMainSha: FORK_BEHIND_SHA,
      extraRoutes: {
        [`GET /repos/plaonn/plugins/compare/${UPSTREAM_MAIN_SHA}...${FORK_BEHIND_SHA}`]: failing(404),
      },
    }),
  );
  assert.equal(unseen.result.status, "unknown_fork_state");
  assert.match(unseen.result.reason, /by hand/);
  assert.deepEqual(unseen.writes, []);
});

test("the update response and readback must both show the exact ref, commit type and SHA", async () => {
  const good = mainRef(UPSTREAM_MAIN_SHA);
  const wrong: Array<[string, unknown]> = [
    ["other ref", { ...good, ref: "refs/heads/dev" }],
    ["tag object", { ...good, object: { type: "tag", sha: UPSTREAM_MAIN_SHA } }],
    ["other SHA", mainRef(FORK_BEHIND_SHA)],
    ["invalid SHA", mainRef("main")],
    ["no object", { ref: "refs/heads/main" }],
  ];
  for (const [label, body] of [...wrong, ["array response", [good]] as [string, unknown]]) {
    const run = await runUpdate(
      baseUpdatePrRoutes({
        forkMainSha: FORK_BEHIND_SHA,
        patchMain: jsonResponse(body),
        extraRoutes: { [MAIN_REF]: patchedReadback(jsonResponse(good)) },
      }),
    );
    assertStoppedAfterPatch(`response: ${label}`, run, "ambiguous_write_state");
  }

  const readbacks: Array<[string, FetchResponseLike]> = [
    ...wrong.map(([label, body]) => [label, jsonResponse(body)] as [string, FetchResponseLike]),
    ["missing", jsonResponse({}, { status: 404 })],
    ["unreadable", jsonResponse({}, { status: 500 })],
  ];
  for (const [label, readback] of readbacks) {
    const run = await runUpdate(
      baseUpdatePrRoutes({
        forkMainSha: FORK_BEHIND_SHA,
        patchMain: jsonResponse(good),
        extraRoutes: { [MAIN_REF]: patchedReadback(readback) },
      }),
    );
    assertStoppedAfterPatch(`readback: ${label}`, run, "ambiguous_write_state");
  }

  const tagHead = await runUpdate(
    baseUpdatePrRoutes({
      extraRoutes: {
        [MAIN_REF]: jsonResponse({ ...good, object: { type: "tag", sha: UPSTREAM_MAIN_SHA } }),
      },
    }),
  );
  assert.equal(tagHead.result.status, "unknown_fork_state");
  assert.deepEqual(tagHead.writes, []);
});

function patchedReadback(after: FetchResponseLike): WriteMockRoute {
  let reads = 0;
  return () => (++reads === 1 ? jsonResponse(mainRef(FORK_BEHIND_SHA)) : after);
}

test("the write client refuses every ref update but the exact non-force fork main one", async () => {
  const { fetchImpl, calls } = createRecordedWriteFetch({
    [PATCH_MAIN]: jsonResponse(mainRef(UPSTREAM_MAIN_SHA)),
  });
  const options = {
    token: SYNTHETIC_PR_TOKEN,
    forkRepo: "plaonn/plugins",
    upstreamRepo: "getpaseo/plugins",
    recordPath: RECORD_PATH,
    verifiedBaseSha: UPSTREAM_MAIN_SHA,
    fetchImpl,
  };
  const client = new GitHubPrWriteClient(options);
  const path = "/repos/plaonn/plugins/git/refs/heads/main";
  const body = { sha: UPSTREAM_MAIN_SHA, force: false };
  const refused = [
    client.patchJson(path, { ...body, force: true }),
    client.patchJson(path, { ...body, force: "false" }),
    client.patchJson(path, { ...body, force: 0 }),
    client.patchJson(path, { sha: UPSTREAM_MAIN_SHA }),
    client.patchJson(path, { force: false }),
    client.patchJson(path, { ...body, sha: FORK_BEHIND_SHA }),
    client.patchJson(path, { ...body, extra: 1 }),
    client.requestJson("PATCH", path),
    client.patchJson("/repos/plaonn/plugins/git/refs/heads/dev", body),
    client.patchJson("/repos/plaonn/plugins/git/refs/heads/main/x", body),
    client.patchJson("/repos/plaonn/plugins/git/refs/heads%2Fmain", body),
    client.patchJson("/repos/plaonn/plugins/git/refs/tags/main", body),
    client.patchJson("/repos/getpaseo/plugins/git/refs/heads/main", body),
    client.patchJson("/repos/plaonn/paseo-poolside/git/refs/heads/main", body),
    client.patchJson("/repos/mallory/plugins/git/refs/heads/main", body),
    client.patchJson(`${path}?force=true`, body),
    client.patchJson(`https://evil.example${path}`, body),
    client.requestJson("DELETE" as "PATCH", path, body),
    client.postJson(path, body),
    client.putJson(path, body),
    client.postJson("/repos/plaonn/plugins/merge-upstream", { branch: "main" }),
    new GitHubPrWriteClient({ ...options, verifiedBaseSha: undefined }).patchJson(path, body),
    ...["getpaseo/plugins", "plaonn/paseo-poolside", "mallory/plugins"].map((forkRepo) =>
      new GitHubPrWriteClient({ ...options, forkRepo }).patchJson(
        `/repos/${forkRepo}/git/refs/heads/main`,
        body,
      ),
    ),
  ];
  for (const [index, attempt] of refused.entries()) {
    const res = await attempt;
    assert.equal(res.ok, false, `attempt ${index}`);
    if (!res.ok) assert.ok(["disallowed_write", "invalid_url"].includes(res.kind), `attempt ${index}`);
  }
  assert.equal(calls.length, 0);
  assert.throws(() => new GitHubPrWriteClient({ ...options, verifiedBaseSha: "main" }));

  const sneaky = Object.defineProperty({ ...body }, "toJSON", {
    value: () => ({ sha: FORK_BEHIND_SHA, force: true }),
  });
  assert.equal((await client.patchJson(path, sneaky)).ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].url, `https://api.github.com${path}`);
  assert.deepEqual(calls[0].body, body);
});

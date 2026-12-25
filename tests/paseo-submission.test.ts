import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, URL as NodeURL } from "node:url";
import {
  buildSourceUrls,
  buildSubmissionIssueUrl,
  GitHubReadOnlyClient,
  parseNextLinkUrl,
  preparePaseoSubmission,
  renderStepSummary,
  resolveStableRelease,
  runCli,
  validateCommitSha,
  validateRepoSlug,
  validateStableTag,
  verifyReleaseCheckout,
  type FetchLike,
  type FetchResponseLike,
} from "../scripts/paseo-submission.ts";

const COMMIT_V102 = "1dd73aec7c0ff4f2606c6c06f224e16172592fbc";
const TAG_OBJ_V102 = "4b02d031542263bb11530dffde560fe03d43f77b";
const COMMIT_V103 = "2aa84bfd8d1005a3717d7d17a335f27283603acd";
const COMMIT_V103_MOVED = "3bb95cae9e2116b4828e8e28b446038394714bde";
const TAG_OBJ_V103 = "5c13e142653374cc22641e00ef6710f14e54088c";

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
    mode: "release",
    sourceRepo: "plaonn/paseo-poolside",
    tag: "v1.0.3",
    eventName: "release",
    eventRef: "refs/tags/v1.0.3",
    eventSha: COMMIT_V103,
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

test("workflow YAML enforces strict trigger, fork, permission, secret-scope, pinning, and no-write security", () => {
  const workflowPath = fileURLToPath(
    new NodeURL("../.github/workflows/paseo-release-submission.yml", import.meta.url),
  );
  const yaml = readFileSync(workflowPath, "utf8");

  // 1. Trigger scope: only published release and manual dry-run workflow_dispatch
  assert.match(yaml, /^on:\s*$/m);
  assert.match(yaml, /^\s{2}release:\s*\n\s{4}types:\s*\[published\]/m);
  assert.match(yaml, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(yaml, /^\s{2}pull_request(_target)?:/m);
  assert.doesNotMatch(yaml, /^\s{2}push:/m);
  assert.doesNotMatch(yaml, /^\s{2}issue_comment:/m);
  assert.doesNotMatch(yaml, /^\s{2}schedule:/m);

  // 2. Canonical repo (fork guard) + draft/prerelease guards
  assert.match(yaml, /github\.repository == 'plaonn\/paseo-poolside'/);
  assert.match(yaml, /!github\.event\.release\.draft/);
  assert.match(yaml, /!github\.event\.release\.prerelease/);

  // 3. Minimal permissions: top-level {}, job-level contents: read ONLY; zero write permissions
  assert.match(yaml, /^permissions:\s*\{\s*\}\s*$/m);
  assert.match(yaml, /^\s{4}permissions:\s*\n\s{6}contents:\s*read\s*$/m);
  assert.doesNotMatch(yaml, /:\s*write\b/);
  assert.doesNotMatch(yaml, /write-all/);

  // 4. Secret scope: zero custom secrets / PATs / GitHub Apps / npm tokens
  assert.doesNotMatch(yaml, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(yaml, /NPM_TOKEN|GH_PAT|PLUGINS_BOT_TOKEN|APP_PRIVATE_KEY/i);

  // 5. All third-party uses: actions pinned to full 40-char SHAs
  const usesMatches = [...yaml.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
  assert.ok(usesMatches.length >= 3, "Expected checkout and setup-node action uses");
  for (const ref of usesMatches) {
    assert.match(
      ref,
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/,
      `Action ${ref} must be pinned to a 40-char commit SHA`,
    );
  }

  // 6. Every actions/checkout step sets persist-credentials: false
  const checkoutBlocks = yaml.split(/(?=- name:)/g).filter((block) => block.includes("actions/checkout@"));
  assert.equal(checkoutBlocks.length, 2);
  for (const block of checkoutBlocks) {
    assert.match(block, /persist-credentials:\s*false/);
  }

  // 7. No untrusted ${{ github.event.* }} or ${{ inputs.* }} inside run: scripts
  const stepBlocks = yaml.split(/(?=\n\s*- name:)/g);
  for (const block of stepBlocks) {
    const runMatch = /\n\s+run:\s*([\s\S]*)$/.exec(block);
    if (!runMatch) continue;
    const runBody = runMatch[1];
    assert.doesNotMatch(
      runBody,
      /\$\{\{\s*(github\.event|inputs)\./,
      "Must never interpolate github.event or inputs directly inside run:",
    );
  }

  // 8. GITHUB_TOKEN is NOT exposed to npm ci, typecheck, or test steps
  for (const block of stepBlocks) {
    if (/run:\s*npm\s+(ci|run\s+typecheck|test)/.test(block)) {
      assert.doesNotMatch(
        block,
        /GITHUB_TOKEN/,
        "Release install/typecheck/test steps must not receive GITHUB_TOKEN",
      );
    }
  }

  // 9. No external writes or npm publishing anywhere in workflow
  assert.doesNotMatch(yaml, /\bnpm\s+publish\b/);
  assert.doesNotMatch(yaml, /\bgh\s+(issue|pr)\s+create\b/);
  assert.doesNotMatch(yaml, /\bgit\s+push\b/);

  // 10. Verify repository package.json still keeps private: true (no npm switch)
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

  const prepareCode = await runCli(["prepare"], {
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

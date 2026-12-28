// Read-only check of the artifact that Paseo clients actually install.
// A merged registry PR is not proof that the public endpoint has been updated.
const [tag, commit] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "") || !/^[0-9a-f]{40}$/.test(commit ?? "")) {
  console.error("Usage: node scripts/verify-registry-pin.mjs vX.Y.Z <40-character commit>");
  process.exit(2);
}
const url = "https://plugins.paseo.sh/plugins/plaonn/poolside.json";
try {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000), cache: "no-store" });
  if (!response.ok) throw new Error(`Registry HTTP ${response.status}`);
  const entry = await response.json();
  const artifact = entry.artifact;
  if (entry.id !== "plaonn/poolside" || artifact?.kind !== "git" ||
      artifact.remote !== "https://github.com/plaonn/paseo-poolside.git" ||
      artifact.commit !== commit || artifact.tag !== tag) {
    console.error("Not yet verified: actual registry artifact", JSON.stringify({ id: entry.id, tag: artifact?.tag, commit: artifact?.commit }));
    process.exitCode = 1;
  } else {
    console.log(`Registry ready: ${tag} ${commit}`);
  }
} catch (error) {
  console.error("Registry verification failed:", error.message);
  process.exitCode = 1;
}

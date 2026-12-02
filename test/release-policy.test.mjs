import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("formal publication separates environments and hands off the verified archive", async () => {
  const y = await readFile(".github/workflows/release-candidate.yml", "utf8");
  const [candidate, remainder] = y.split("\n  publish-npm:");
  assert(remainder);
  const [npm, github] = remainder.split("\n  publish-github:");
  assert(github);
  for (const job of [npm, github]) {
    for (const s of [
      "github.event_name == 'push'",
      "refs/tags/v",
      "actions/download-artifact@v4",
      "dsh-code-auto-debuger-candidate-${{ github.run_id }}",
    ])
      assert(job.includes(s), s);
    assert(!job.includes("npm run build"));
  }
  assert(candidate.includes("include-hidden-files: true"));
  assert(!candidate.includes("environment:"));
  for (const s of [
    "needs: candidate",
    "environment: npm-release",
    "contents: read",
    "secrets.NPM_AUTOMATION_TOKEN",
    "node scripts/ci/publish.mjs",
    "steps.npm.outputs.archive_sha256",
  ])
    assert(npm.includes(s), s);
  assert(!/contents: write|gh release/.test(npm));
  for (const s of [
    "needs: publish-npm",
    "environment: dsh-code-auto-debuger-release",
    "contents: write",
    "needs.publish-npm.outputs.archive-sha256",
    "sha256sum",
    "--verify-tag",
  ])
    assert(github.includes(s), s);
  assert(!/NPM_AUTOMATION_TOKEN|scripts\/ci\/publish/.test(github));
});
test("MIT identity and user README agree", async () => {
  const p = JSON.parse(await readFile("package.json", "utf8"));
  assert.equal(p.license, "MIT");
  const license = await readFile("LICENSE", "utf8");
  assert(license.startsWith("MIT License"));
  assert(license.includes("sublicense, and/or sell"));
  const readme = await readFile("README.md", "utf8");
  assert(readme.includes("允许商业使用"));
  assert(!readme.includes("UNLICENSED"));
});

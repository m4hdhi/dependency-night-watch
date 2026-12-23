import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { audit, classifyDrift, parseVersion } from "../src/agents/auditor.mjs";
import { isReportSaved, saveReport, writeMorningReport } from "../src/agents/reporter.mjs";
import { lookUpLatest, readInventory } from "../src/agents/scout.mjs";

test("parseVersion reads a range prefix and rejects nonsense", () => {
  assert.deepEqual(parseVersion("^4.17.1"), { major: 4, minor: 17, patch: 1 });
  assert.equal(parseVersion("latest"), null);
});

test("an alias, path or URL is not read as a version of the named package", () => {
  for (const range of ["npm:lodash@^4.0.0", "file:../pkg-1.0.0", "workspace:^1.2.3", "owner/repo#v1.2.3"]) {
    assert.equal(classifyDrift(range, "4.1.0"), "unknown", range);
  }
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "crew-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a package listed in both groups is read once, with the dependencies range", (t) => {
  const dir = scratch(t);
  const manifest = { dependencies: { a: "^2.0.0" }, devDependencies: { a: "^1.0.0", b: "^3.0.0" } };
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  assert.deepEqual(readInventory(dir), [
    { name: "a", range: "^2.0.0" },
    { name: "b", range: "^3.0.0" }
  ]);
});

test("a registry answer that is not a version fails the lookup", async () => {
  const registry = (version) => async () => ({ ok: true, status: 200, json: async () => ({ version }) });
  assert.equal(await lookUpLatest("a", registry("1.2.3-rc.1")), "1.2.3-rc.1");
  for (const version of [undefined, 2, "1.2.3; rm -rf ~", "1.2.3\n| x", "1.2.3 $(id)"]) {
    await assert.rejects(lookUpLatest("a", registry(version)), /no usable version/);
  }
});

test("a failed advisory check never makes a package look safe", () => {
  const auditResult = {
    ...audit([{ name: "a", range: "^1.0.0 || ^0.9.0", latest: "1.2.0" }]),
    advisories: [{ name: "a", version: "1.0.0", total: 0, advisories: [], error: "OSV answered 500 for a" }],
    light: "green"
  };
  const report = writeMorningReport({ night: "2026-12-24", auditResult, resumedSteps: 0, totalSteps: 4 });
  assert.doesNotMatch(report, /safe to batch into|npm install/);
  assert.ok(report.includes(String.raw`| a | ^1.0.0 \|\| ^0.9.0 | 1.2.0 | minor | 0 | could not check, look at it by hand |`));
});

test("multi-line advisory and issue text stays on its own line", () => {
  const advisory = { id: "GHSA-x", summary: "first\n## Fake | cell", severity: null, fixedIn: null };
  const auditResult = {
    ...audit([]),
    advisories: [{ name: "a", version: "1.0.0", total: 1, advisories: [advisory], error: null }],
    gate: { projectKey: "p", status: "ERROR", openIssues: 1, issues: [{ file: "f", rule: "r", message: "m\n## Fake" }] },
    light: "red"
  };
  const report = writeMorningReport({ night: "2026-12-24", auditResult, resumedSteps: 0, totalSteps: 4 });
  assert.match(report, /GHSA-x, fixed in \?: first ## Fake \/ cell \|/);
  assert.match(report, /- f r: m ## Fake/);
});

test("a saved report is rewritten only when the Updater's result is missing from it", (t) => {
  const dir = scratch(t);
  const path = join(dir, "report.md");
  const update = { status: "skipped", reason: "x" };
  assert.equal(isReportSaved(path, undefined), false);
  saveReport(path, "# Report");
  assert.deepEqual(readdirSync(dir), ["report.md"]);
  assert.equal(isReportSaved(path, undefined), true);
  assert.equal(isReportSaved(path, update), false);
  saveReport(path, "# Report\n\n## Updater\n\nDid nothing.");
  assert.equal(isReportSaved(path, update), true);
});

test("classifyDrift names the largest gap", () => {
  assert.equal(classifyDrift("^4.17.1", "5.3.0"), "major");
  assert.equal(classifyDrift("^4.17.1", "4.18.0"), "minor");
  assert.equal(classifyDrift("~4.17.1", "4.17.9"), "patch");
  assert.equal(classifyDrift("4.17.1", "4.17.1"), "current");
  assert.equal(classifyDrift("workspace:*", "1.0.0"), "unknown");
});

test("audit counts verdicts and treats failed lookups as unknown", () => {
  const result = audit([
    { name: "a", range: "^1.0.0", latest: "2.0.0" },
    { name: "b", range: "^1.0.0", error: "registry answered 500 for b" }
  ]);
  assert.deepEqual(result.counts, { major: 1, minor: 0, patch: 0, current: 0, unknown: 1 });
});

test("the morning report leads with failures and mentions a restart", () => {
  const auditResult = audit([{ name: "b", range: "^1.0.0", error: "registry answered 500 for b" }]);
  const report = writeMorningReport({ night: "2026-12-23", auditResult, resumedSteps: 3, totalSteps: 9 });
  assert.match(report, /registry answered 500 for b/);
  assert.match(report, /3 of 9 steps were already saved/);
  assert.ok(report.indexOf("What went wrong") < report.indexOf("Every package"));
});

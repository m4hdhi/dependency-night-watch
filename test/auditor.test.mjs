import assert from "node:assert/strict";
import { test } from "node:test";
import { audit, classifyDrift, parseVersion } from "../src/agents/auditor.mjs";
import { writeMorningReport } from "../src/agents/reporter.mjs";

test("parseVersion reads a range prefix and rejects nonsense", () => {
  assert.deepEqual(parseVersion("^4.17.1"), { major: 4, minor: 17, patch: 1 });
  assert.equal(parseVersion("latest"), null);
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

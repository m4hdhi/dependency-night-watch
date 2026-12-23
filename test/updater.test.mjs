import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { writeMorningReport } from "../src/agents/reporter.mjs";
import {
  applySafeBatch,
  buildPrompt,
  buildPullRequestBody,
  chooseSafeBatch,
  parseRawDiff,
  planUpdate,
  verifyDiff
} from "../src/agents/updater.mjs";

const verdicts = [
  { name: "lodash", range: "^4.17.21", latest: "4.18.1", drift: "minor" },
  { name: "dotenv", range: "~16.0.0", latest: "16.0.3", drift: "patch" },
  { name: "express", range: "^4.17.1", latest: "5.3.0", drift: "major" }
];
const gate = { projectKey: "crew", status: "OK", openIssues: 0, issues: [], error: null };
const auditResult = { verdicts, counts: { major: 1, minor: 1, patch: 1, current: 0, unknown: 0 }, light: "green", gate };
const { bumps } = chooseSafeBatch(verdicts);

const before = { name: "sample-app", dependencies: { lodash: "^4.17.21", dotenv: "~16.0.0", express: "^4.17.1" } };
const after = { name: "sample-app", dependencies: { lodash: "^4.18.1", dotenv: "~16.0.3", express: "^4.17.1" } };
const edited = [{ path: "sample-app/package.json", oldMode: "100644", newMode: "100644", status: "M" }];

function check(overrides = {}) {
  return verifyDiff({
    changes: edited,
    untracked: [],
    beforeText: JSON.stringify(before),
    afterText: JSON.stringify(after),
    bumps,
    ...overrides
  });
}

test("the safe batch is minor and patch only, keeping each range prefix", () => {
  assert.deepEqual(bumps, [
    { name: "lodash", from: "^4.17.21", to: "^4.18.1", drift: "minor" },
    { name: "dotenv", from: "~16.0.0", to: "~16.0.3", drift: "patch" }
  ]);
});

test("a range or version that is not plain is held for a human", () => {
  const batch = chooseSafeBatch([
    { name: "a", range: ">=1.0.0 <2.0.0", latest: "1.2.0", drift: "minor" },
    { name: "b", range: "^1.0.0", latest: "1.2.0-beta.1", drift: "minor" }
  ]);
  assert.deepEqual(batch, { bumps: [], held: ["a", "b"] });
});

test("planUpdate gives a reason unless the light is green and the batch has something in it", () => {
  const plan = (result, targetDir = "sample-app") => planUpdate({ auditResult: result, targetDir }).reason;
  assert.equal(plan(auditResult), null);
  for (const light of ["red", "unknown", "off"]) assert.match(plan({ ...auditResult, light }), /not green/);
  assert.match(plan({ ...auditResult, verdicts: [verdicts[2]] }), /safe batch is empty/);
  assert.match(plan(auditResult, "../elsewhere"), /only edits sample-app/);
});

test("unchecked packages and breaking 0.x bumps are left for a human", () => {
  const risky = [
    { name: "zero-minor", range: "^0.27.2", latest: "0.28.0", drift: "minor" },
    { name: "zero-patch", range: "^0.0.3", latest: "0.0.4", drift: "patch" },
    { name: "unchecked", range: "^1.0.0", latest: "1.1.0", drift: "minor" }
  ];
  const advisories = [{ name: "unchecked", error: "OSV answered 500" }];
  const plan = (list) => planUpdate({ auditResult: { ...auditResult, verdicts: list, advisories }, targetDir: "sample-app" });
  assert.match(plan(risky).reason, /needs a human: zero-minor .*zero-patch .*unchecked \(the advisory check failed\)/);
  const mixed = plan([...risky, { name: "ok", range: "^0.2.1", latest: "0.2.2", drift: "patch" }]);
  assert.equal(mixed.reason, null);
  assert.deepEqual(mixed.bumps.map((bump) => bump.name), ["ok"]);
});

test("the prompt names every bump and no major update", () => {
  const prompt = buildPrompt(bumps);
  assert.match(prompt, /lodash: from "\^4\.17\.21" to "\^4\.18\.1"/);
  assert.match(prompt, /dotenv/);
  assert.doesNotMatch(prompt, /express/);
});

test("parseRawDiff reads modes, status and path", () => {
  const output = ":100644 100644 1111111 0000000 M\0sample-app/package.json\0";
  assert.deepEqual(parseRawDiff(output), edited);
  assert.deepEqual(parseRawDiff(""), []);
});

test("verifyDiff accepts exactly the safe batch", () => {
  assert.deepEqual(check(), []);
});

test("verifyDiff rejects other files, new files and a changed file type", () => {
  const other = { path: "README.md", oldMode: "100644", newMode: "100644", status: "M" };
  assert.match(check({ changes: [...edited, other] }).join(), /README\.md/);
  assert.match(check({ untracked: ["notes.txt"] }).join(), /notes\.txt/);
  assert.match(check({ changes: [{ ...edited[0], newMode: "120000", status: "T" }] }).join(), /changed type/);
  assert.match(check({ changes: [] }).join(), /was not changed/);
});

test("verifyDiff rejects wrong versions, extra changes and broken JSON", () => {
  const variant = (change) => check({ afterText: JSON.stringify({ ...after, ...change }) }).join();
  const deps = after.dependencies;
  assert.match(variant({ dependencies: { ...deps, express: "^5.3.0" } }), /express/);
  assert.match(variant({ dependencies: { ...deps, lodash: "^4.19.0" } }), /expected \^4\.18\.1/);
  assert.match(variant({ dependencies: { ...deps, dotenv: "~16.0.0" } }), /dotenv/);
  assert.match(variant({ dependencies: { ...deps, leftpad: "1.0.0" } }), /leftpad/);
  assert.match(variant({ scripts: { postinstall: "true" } }), /besides the safe-batch versions/);
  assert.match(check({ afterText: "{" }).join(), /no longer valid JSON/);
});

test("the pull request body lists bumps, the gate and what needs a human", () => {
  const body = buildPullRequestBody({ bumps, gate });
  assert.match(body, /lodash: \^4\.17\.21 -> \^4\.18\.1/);
  assert.match(body, /\*\*OK\*\*/);
  assert.match(body, /Major updates and security advisories still need a human/);
});

/** Stands in for git, gh and tirion, and records every call. */
function fakeIo({ answers = {}, manifest = after, openPr = false } = {}) {
  const calls = [];
  const lines = [];
  let branch = "";
  const run = async (command, args) => {
    const call = [command, ...args].join(" ");
    calls.push(call);
    const override = Object.entries(answers).find(([start]) => call.startsWith(start));
    if (override) return override[1]();
    if (call.startsWith("git worktree add")) branch = args[3];
    if (call.startsWith("git branch -D")) branch = "";
    if (call.startsWith("git branch --list")) return branch;
    if (call.startsWith("git rev-parse --abbrev-ref")) return `${branch}\n`;
    if (call.startsWith("git diff --raw")) return ":100644 100644 1111111 0000000 M\0sample-app/package.json\0";
    if (call.startsWith("git show")) return JSON.stringify(before);
    if (call.startsWith("gh pr create")) return "https://example.test/pull/1\n";
    return "";
  };
  return {
    calls,
    lines,
    io: {
      root: "/repo",
      night: "2026-12-24",
      targetDir: "sample-app",
      auditResult,
      openPr,
      tirionBin: "tirion",
      tirionTimeoutMs: 1000,
      run,
      makeScratchDir: async (prefix) => `/tmp/${prefix}abc`,
      readText: async () => JSON.stringify(manifest),
      removeDir: async () => {},
      log: (agent, message) => lines.push(`[${agent}] ${message}`)
    }
  };
}

const ran = (calls, start) => calls.some((call) => call.startsWith(start));

test("without OPEN_PR it commits one file and leaves the branch local", async () => {
  const { io, calls, lines } = fakeIo();
  const result = await applySafeBatch(io);
  assert.equal(result.status, "local");
  assert.equal(result.branch, "night-watch/safe-batch-2026-12-24");
  assert.ok(ran(calls, "tirion --mode build"));
  assert.ok(ran(calls, "git commit -m Night watch: apply the safe batch (2026-12-24) -- sample-app/package.json"));
  assert.ok(!ran(calls, "git push"));
  assert.ok(!ran(calls, "gh "));
  assert.ok(lines.every((line) => line.startsWith("[updater]")));
});

test("with OPEN_PR it pushes only its own branch and opens a pull request", async () => {
  const { io, calls } = fakeIo({ openPr: true });
  const result = await applySafeBatch(io);
  assert.equal(result.prUrl, "https://example.test/pull/1");
  const ref = "refs/heads/night-watch/safe-batch-2026-12-24";
  assert.deepEqual(calls.filter((call) => call.startsWith("git push")), [`git push origin ${ref}:${ref}`]);
  assert.ok(!ran(calls, "gh pr merge"));
});

test("a red light runs nothing at all", async () => {
  const { io, calls } = fakeIo();
  const result = await applySafeBatch({ ...io, auditResult: { ...auditResult, light: "red" } });
  assert.equal(result.status, "skipped");
  assert.deepEqual(calls, []);
});

test("a failed verification discards the branch without committing or pushing", async () => {
  const extra = { ...after, dependencies: { ...after.dependencies, express: "^5.3.0" } };
  const { io, calls } = fakeIo({ manifest: extra, openPr: true });
  const result = await applySafeBatch(io);
  assert.equal(result.status, "failed");
  assert.match(result.reason, /express/);
  assert.ok(ran(calls, "git branch -D night-watch/safe-batch-2026-12-24"));
  assert.ok(!ran(calls, "git commit"));
  assert.ok(!ran(calls, "git push"));
});

test("a Tirion failure is reported, not thrown", async () => {
  const { io, calls } = fakeIo({
    answers: {
      "tirion ": () => {
        throw new Error("tirion was stopped after 1s");
      }
    }
  });
  const result = await applySafeBatch(io);
  assert.equal(result.status, "failed");
  assert.ok(ran(calls, "git branch -D"));
});

test("a half-made worktree and branch from a killed attempt are removed first", async () => {
  const rootId = createHash("sha256").update("/repo").digest("hex").slice(0, 8);
  const stale = `/old/tmp/night-watch-${rootId}-2026-12-24-old`;
  let branch = "  night-watch/safe-batch-2026-12-24\n";
  const { io, calls } = fakeIo({
    answers: {
      "git worktree list": () => `worktree /repo\n\nworktree ${stale}\n\nworktree /home/me/review\n`,
      "git branch --list": () => branch,
      "git branch -D": () => {
        branch = "";
        return "";
      },
      "git log": () => "Night watch: apply the safe batch (2026-12-24)\n"
    }
  });
  await applySafeBatch(io);
  const added = calls.findIndex((call) => call.startsWith("git worktree add"));
  const before = calls.slice(0, added);
  assert.ok(before.includes(`git worktree remove --force ${stale}`));
  assert.ok(before.includes("git branch -D night-watch/safe-batch-2026-12-24"));
  assert.ok(!calls.some((call) => call.includes("/home/me/review")));
});

test("a leftover branch with someone else's commits is left alone", async () => {
  const { io, calls } = fakeIo({
    answers: { "git branch --list": () => "  night-watch/safe-batch-2026-12-24\n", "git log": () => "my own fix\n" }
  });
  const result = await applySafeBatch(io);
  assert.equal(result.status, "failed");
  assert.ok(!ran(calls, "git branch -D"));
  assert.ok(!ran(calls, "git worktree add"));
});

test("the report has an Updater section only when the Updater ran", () => {
  const base = { night: "2026-12-24", auditResult, resumedSteps: 0, totalSteps: 9 };
  const plain = writeMorningReport(base);
  assert.doesNotMatch(plain, /Updater/);
  assert.match(plain, /This crew only reads and reports/);
  const report = writeMorningReport({
    ...base,
    updateResult: { status: "pull-request", branch: "night-watch/x", bumps, prUrl: "https://example.test/pull/1" }
  });
  assert.match(report, /## Updater/);
  assert.match(report, /night-watch\/x/);
  assert.match(report, /https:\/\/example\.test\/pull\/1/);
  const skipped = writeMorningReport({ ...base, updateResult: { status: "skipped", reason: "the safe batch is empty" } });
  assert.match(skipped, /Did nothing: the safe batch is empty\./);
  // A failure before the branch was made may leave an older branch of that name in place.
  const failed = writeMorningReport({ ...base, updateResult: { status: "failed", reason: "left alone", bumps } });
  assert.match(failed, /No new branch was kept\./);
});

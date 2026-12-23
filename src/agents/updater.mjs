import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { parseVersion } from "./auditor.mjs";

export const TARGET = "sample-app";
const MANIFEST = `${TARGET}/package.json`;
const GROUPS = ["dependencies", "devDependencies"];
const PREFIXES = new Set(["", "^", "~", ">=", "=", "v"]);
const DIGITS = /^\d+$/;
const BASE_BRANCH = "main";

/** True for "1.2.3"-style text with between `minParts` and three numeric parts. */
function isPlainVersion(text, minParts) {
  const parts = String(text).split(".");
  return parts.length >= minParts && parts.length <= 3 && parts.every((part) => DIGITS.test(part));
}

/** The range to write for `latest`, keeping the old prefix. Null if the range or version is not plain. */
function nextRange(range, latest) {
  const start = [...range].findIndex((char) => DIGITS.test(char));
  if (start === -1) return null;
  const prefix = range.slice(0, start);
  if (!PREFIXES.has(prefix) || !isPlainVersion(range.slice(start), 1) || !isPlainVersion(latest, 3)) return null;
  return prefix + latest;
}

/** Splits the minor and patch updates into bumps we can write exactly and names left for a human. */
export function chooseSafeBatch(verdicts) {
  const bumps = [];
  const held = [];
  for (const { name, range, latest, drift } of verdicts) {
    if (drift !== "minor" && drift !== "patch") continue;
    const to = nextRange(range, latest);
    if (to) bumps.push({ name, from: range, to, drift });
    else held.push(name);
  }
  return { bumps, held };
}

/** Says why a minor or patch update must not be applied unattended, or null when it may be. */
function whyNeedsHuman({ name, range, drift }, unchecked) {
  if (unchecked.has(name)) return "the advisory check failed";
  const have = parseVersion(range);
  // Below 1.0.0 a minor bump may break, and below 0.1.0 so may a patch.
  if (have?.major === 0 && (drift === "minor" || have.minor === 0)) return "may break below 1.0.0";
  return null;
}

/** Sets the minor and patch updates that need a human apart from the ones that may be applied. */
function screenBatch({ verdicts, advisories = [] }) {
  const unchecked = new Set(advisories.filter((entry) => entry.error).map((entry) => entry.name));
  const allowed = [];
  const excluded = [];
  for (const verdict of verdicts) {
    if (verdict.drift !== "minor" && verdict.drift !== "patch") continue;
    const why = whyNeedsHuman(verdict, unchecked);
    if (why) excluded.push(`${verdict.name} (${why})`);
    else allowed.push(verdict);
  }
  return { ...chooseSafeBatch(allowed), excluded };
}

/** Decides whether there is anything to do: returns the batch, plus a `reason` when there is not. */
export function planUpdate({ auditResult, targetDir }) {
  const batch = screenBatch(auditResult);
  const stop = (reason) => ({ ...batch, reason });
  if (targetDir !== TARGET) return stop(`the target is ${targetDir}, and the Updater only edits ${MANIFEST}`);
  if (auditResult.light !== "green") return stop(`the SonarQube light is ${auditResult.light}, not green`);
  if (batch.bumps.length + batch.held.length + batch.excluded.length === 0) return stop("the safe batch is empty");
  if (batch.bumps.length + batch.held.length === 0) {
    return stop(`every minor or patch update needs a human: ${batch.excluded.join(", ")}`);
  }
  if (batch.bumps.length === 0) return stop(`no safe-batch package has a plain version range (${batch.held.join(", ")})`);
  return { ...batch, reason: null };
}

function describeBump({ name, from, to }) {
  return `${name}: ${from} -> ${to}`;
}

/** The instructions handed to Tirion. */
export function buildPrompt(bumps) {
  return [
    `Edit ${MANIFEST} and nothing else.`,
    "Change the version range of exactly these packages to exactly these values:",
    "",
    ...bumps.map((bump) => `- ${bump.name}: from "${bump.from}" to "${bump.to}"`),
    "",
    "Do not change any other package, field, or file. Keep the formatting and key order.",
    "Do not install anything, do not create a lockfile, and do not commit or push."
  ].join("\n");
}

/** Reads the output of `git diff --raw --no-renames -z` into one record per changed path. */
export function parseRawDiff(output) {
  const fields = output.split("\0").filter(Boolean);
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [oldMode, newMode, , , status] = fields[index].slice(1).split(" ");
    entries.push({ path: fields[index + 1], oldMode, newMode, status });
  }
  return entries;
}

function fileProblems(changes, untracked) {
  const problems = untracked.map((path) => `unexpected new file ${path}`);
  for (const { path, oldMode, newMode, status } of changes) {
    if (path !== MANIFEST) problems.push(`unexpected change to ${path}`);
    else if (status !== "M" || oldMode !== newMode) problems.push(`${path} was replaced or changed type, not just edited`);
  }
  if (!changes.some((change) => change.path === MANIFEST)) problems.push(`${MANIFEST} was not changed`);
  return problems;
}

/** Applies the bumps to a copy of the manifest. Only an entry still at the old range is touched. */
function applyBumps(manifest, bumps) {
  const expected = structuredClone(manifest);
  const missing = [];
  for (const bump of bumps) {
    const groups = GROUPS.filter((group) => manifest[group]?.[bump.name] === bump.from);
    for (const group of groups) expected[group][bump.name] = bump.to;
    if (groups.length === 0) missing.push(`${bump.name} is not at ${bump.from} in the committed ${MANIFEST}`);
  }
  return { expected, missing };
}

function packageProblems(expected, actual) {
  const problems = [];
  for (const group of GROUPS) {
    const want = expected[group] ?? {};
    const have = actual?.[group] ?? {};
    for (const name of new Set([...Object.keys(want), ...Object.keys(have)])) {
      if (want[name] !== have[name]) {
        problems.push(`${name} in ${group}: expected ${want[name] ?? "nothing"}, found ${have[name] ?? "nothing"}`);
      }
    }
  }
  return problems;
}

function manifestProblems(beforeText, afterText, bumps) {
  let actual;
  try {
    actual = JSON.parse(afterText);
  } catch {
    return [`${MANIFEST} is no longer valid JSON`];
  }
  const { expected, missing } = applyBumps(JSON.parse(beforeText), bumps);
  const problems = [...missing, ...packageProblems(expected, actual)];
  if (problems.length === 0 && JSON.stringify(expected) !== JSON.stringify(actual)) {
    problems.push(`something besides the safe-batch versions changed in ${MANIFEST}`);
  }
  return problems;
}

/** Checks what the child did. An empty list means the diff is exactly the safe batch. */
export function verifyDiff({ changes, untracked, beforeText, afterText, bumps }) {
  const problems = fileProblems(changes, untracked);
  return problems.length > 0 ? problems : manifestProblems(beforeText, afterText, bumps);
}

export function buildPullRequestBody({ bumps, gate }) {
  return [
    "The night watch Updater asked Tirion to apply the safe batch, then checked the diff.",
    "",
    "## Bumps",
    "",
    ...bumps.map((bump) => `- ${describeBump(bump)} (${bump.drift})`),
    "",
    `SonarQube quality gate for \`${gate.projectKey}\` in this shift: **${gate.status}**.`,
    "",
    "Major updates and security advisories still need a human. Nothing here has been installed or tested."
  ].join("\n");
}

/** Lists the path of every worktree in `git worktree list --porcelain` output. */
function worktreePaths(output) {
  const label = "worktree ";
  return output
    .split("\n")
    .filter((line) => line.startsWith(label))
    .map((line) => line.slice(label.length));
}

function git(ctx, args, cwd = ctx.root) {
  return ctx.run("git", args, { cwd });
}

/** Runs a git command whose failure just means there was nothing to do. */
async function tryGit(ctx, args) {
  try {
    await git(ctx, args);
    return true;
  } catch {
    return false;
  }
}

/** Removes every scratch worktree this shift made, including one a killed attempt left half made. */
async function removeWorktrees(ctx) {
  const listed = await git(ctx, ["worktree", "list", "--porcelain"]);
  for (const path of worktreePaths(listed).filter((entry) => basename(entry).startsWith(ctx.scratchPrefix))) {
    await tryGit(ctx, ["worktree", "unlock", path]);
    await tryGit(ctx, ["worktree", "remove", "--force", path]);
    await ctx.removeDir(path);
    ctx.log("updater", `removed scratch worktree ${path}`);
  }
  await git(ctx, ["worktree", "prune", "--expire", "now"]);
}

async function branchExists(ctx) {
  return (await git(ctx, ["branch", "--list", ctx.branch])).trim() !== "";
}

async function deleteBranch(ctx) {
  if (!(await branchExists(ctx))) return;
  await git(ctx, ["branch", "-D", ctx.branch]);
  ctx.log("updater", `deleted local branch ${ctx.branch}`);
}

/** Clears what an earlier attempt left behind, but never a branch holding someone else's commits. */
async function removeLeftovers(ctx) {
  await removeWorktrees(ctx);
  if (!(await branchExists(ctx))) return;
  const subjects = await git(ctx, ["log", "--format=%s", `HEAD..${ctx.branch}`]);
  if (subjects.split("\n").some((subject) => subject && subject !== ctx.subject)) {
    throw new Error(`branch ${ctx.branch} has commits the Updater did not make, so it was left alone`);
  }
  await deleteBranch(ctx);
}

/** Runs Tirion headlessly in the worktree. It gets no shell, so it can only read and edit files. */
async function askTirion(ctx, worktree) {
  const args = [
    "--mode", "build",
    "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask",
    "--deny-tool", "shell",
    "--deny-tool", "web*",
    "--no-subagents",
    "--no-memory-auto-save",
    "--prompt", buildPrompt(ctx.bumps)
  ];
  ctx.log("updater", `asking Tirion to apply ${ctx.bumps.map(describeBump).join(", ")}`);
  await ctx.run(ctx.tirionBin, args, { cwd: worktree, timeoutMs: ctx.tirionTimeoutMs });
  ctx.log("updater", "Tirion finished, checking its work");
}

async function inspectWorktree(ctx, worktree, base) {
  const branch = (await git(ctx, ["rev-parse", "--abbrev-ref", "HEAD"], worktree)).trim();
  if (branch !== ctx.branch) return [`the worktree was moved off ${ctx.branch}`];
  const changes = parseRawDiff(await git(ctx, ["diff", "--raw", "--no-renames", "-z", base], worktree));
  const others = await git(ctx, ["ls-files", "--others", "--exclude-standard", "-z"], worktree);
  const untracked = others.split("\0").filter(Boolean);
  // Do not read the manifest unless it is still an ordinary edited file.
  const early = fileProblems(changes, untracked);
  if (early.length > 0) return early;
  const beforeText = await git(ctx, ["show", `${base}:${MANIFEST}`], worktree);
  const afterText = await ctx.readText(join(worktree, MANIFEST));
  return verifyDiff({ changes, untracked, beforeText, afterText, bumps: ctx.bumps });
}

/** Makes the branch: scratch worktree, Tirion's edit, our own check, then one commit of one file. */
async function buildBranch(ctx, base) {
  const worktree = await ctx.makeScratchDir(ctx.scratchPrefix);
  await git(ctx, ["worktree", "add", "-b", ctx.branch, worktree, base]);
  ctx.log("updater", `created branch ${ctx.branch} in scratch worktree ${worktree}`);
  await askTirion(ctx, worktree);
  const problems = await inspectWorktree(ctx, worktree, base);
  if (problems.length > 0) throw new Error(`verification failed: ${problems.join("; ")}`);
  ctx.log("updater", "verification passed: only the safe batch changed");
  // Start again from the base, so nothing the child may have committed ends up on the branch.
  await git(ctx, ["reset", "--soft", base], worktree);
  await git(ctx, ["commit", "-m", ctx.subject, "--", MANIFEST], worktree);
  ctx.log("updater", `committed on ${ctx.branch}`);
  await removeWorktrees(ctx);
}

/** Says why the branch must stay local, or null when it may be pushed. */
async function whyNotPublish(ctx, base) {
  if (!ctx.openPr) return "OPEN_PR is not 1";
  if (ctx.gate?.status !== "OK") return "the SonarQube gate is not OK";
  const onMain = await tryGit(ctx, ["merge-base", "--is-ancestor", base, `origin/${BASE_BRANCH}`]);
  return onMain ? null : `this checkout has commits that are not on origin/${BASE_BRANCH}`;
}

/** Pushes the branch, unless an attempt that was killed after pushing already put the same files there. */
async function pushBranch(ctx) {
  const ref = `refs/heads/${ctx.branch}`;
  if ((await git(ctx, ["ls-remote", "origin", ref])).trim() === "") {
    await git(ctx, ["push", "origin", `${ref}:${ref}`]);
    ctx.log("updater", `pushed ${ctx.branch}`);
    return;
  }
  await git(ctx, ["fetch", "origin", ref]);
  if (!(await tryGit(ctx, ["diff", "--quiet", "FETCH_HEAD", ref]))) {
    throw new Error(`origin already has a different ${ctx.branch}`);
  }
  ctx.log("updater", `origin already has ${ctx.branch}, not pushing again`);
}

async function openPullRequest(ctx) {
  const query = ["pr", "list", "--head", ctx.branch, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"];
  const existing = (await ctx.run("gh", query, { cwd: ctx.root })).trim();
  if (existing) {
    ctx.log("updater", `pull request already open: ${existing}`);
    return existing;
  }
  await pushBranch(ctx);
  const body = buildPullRequestBody({ bumps: ctx.bumps, gate: ctx.gate });
  const args = ["pr", "create", "--base", BASE_BRANCH, "--head", ctx.branch, "--title", ctx.subject, "--body", body];
  const url = (await ctx.run("gh", args, { cwd: ctx.root })).trim().split("\n").at(-1);
  ctx.log("updater", `opened pull request ${url}`);
  return url;
}

async function publish(ctx, base) {
  const kept = { branch: ctx.branch, bumps: ctx.bumps };
  try {
    const reason = await whyNotPublish(ctx, base);
    if (reason) {
      ctx.log("updater", `left local branch ${ctx.branch}, no pull request: ${reason}`);
      return { ...kept, status: "local", reason };
    }
    return { ...kept, status: "pull-request", prUrl: await openPullRequest(ctx) };
  } catch (error) {
    ctx.log("updater", `publishing failed, local branch ${ctx.branch} kept: ${error.message}`);
    return { ...kept, status: "failed", reason: error.message };
  }
}

async function discard(ctx) {
  try {
    await removeWorktrees(ctx);
    await deleteBranch(ctx);
  } catch (error) {
    ctx.log("updater", `could not clean up ${ctx.branch}: ${error.message}`);
  }
}

/**
 * Updater: applies the safe batch on its own branch. All side effects go through the injected functions.
 * It always returns a result and never throws, so a failed update does not fail the night shift.
 */
export async function applySafeBatch({ auditResult, night, targetDir, ...io }) {
  const { bumps, held, excluded, reason } = planUpdate({ auditResult, targetDir });
  if (reason) {
    io.log("updater", `doing nothing: ${reason}`);
    return { status: "skipped", reason };
  }
  if (held.length > 0) io.log("updater", `left for a human, range is not a plain version: ${held.join(", ")}`);
  if (excluded.length > 0) io.log("updater", `left for a human: ${excluded.join(", ")}`);
  const rootId = createHash("sha256").update(io.root).digest("hex").slice(0, 8);
  const ctx = {
    ...io,
    bumps,
    gate: auditResult.gate,
    branch: `night-watch/safe-batch-${night}`,
    subject: `Night watch: apply the safe batch (${night})`,
    scratchPrefix: `night-watch-${rootId}-${night}-`
  };
  const failed = (error) => {
    ctx.log("updater", `failed: ${error.message}`);
    return { status: "failed", reason: error.message, bumps };
  };
  let base;
  try {
    await removeLeftovers(ctx);
    base = (await git(ctx, ["rev-parse", "HEAD"])).trim();
  } catch (error) {
    return failed(error);
  }
  try {
    await buildBranch(ctx, base);
  } catch (error) {
    const result = failed(error);
    await discard(ctx);
    return result;
  }
  return publish(ctx, base);
}

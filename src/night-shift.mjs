// Dependency night watch: a small crew that checks a project's npm dependencies overnight.
// Every step is journaled by Omega's durable task runner, so a restarted process replays the
// finished steps from disk and carries on from the first unfinished one.
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FileOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from "@future-agi/omega-core";
import { audit } from "./agents/auditor.mjs";
import { floorVersion, lookUpAdvisories } from "./agents/guard.mjs";
import { writeMorningReport } from "./agents/reporter.mjs";
import { lookUpLatest, readInventory } from "./agents/scout.mjs";
import { gateVerdict, readQualityGate } from "./agents/sentinel.mjs";
import { applySafeBatch } from "./agents/updater.mjs";
import { createRunLog } from "./log.mjs";
import { runCommand } from "./run-command.mjs";

const TASK_ID = "dependency-night-watch";
const ROOT = resolve(import.meta.dirname, "..");
const TARGET_DIR = resolve(ROOT, process.env.TARGET_DIR ?? "sample-app");
const RUNS_DIR = join(ROOT, "runs");
const STATE_FILE = join(ROOT, "state", "journal.jsonl");
const STEP_DELAY_MS = Number(process.env.STEP_DELAY_MS ?? 1500);
const INTERVAL_MINUTES = Number(process.env.INTERVAL_MINUTES ?? 0);
const SONAR_PROJECT_KEY = process.env.SONAR_PROJECT_KEY ?? "m4hdhi_dependency-night-watch";
const SONAR_TOKEN = process.env.SONAR_TOKEN ?? null;
const POLL_MS = 30_000;
const UPDATER_ON = process.env.UPDATER === "tirion";
const OPEN_PR = process.env.OPEN_PR === "1";
const TIRION_BIN = process.env.TIRION_BIN || "tirion";
const TIRION_TIMEOUT_MS = 5 * 60_000;

/** One shift per time slot. Restarting inside the same slot resumes it instead of starting over. */
function shiftId(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (INTERVAL_MINUTES <= 0) return day;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const slot = Math.floor(minutes / INTERVAL_MINUTES);
  return `${day}-slot${String(slot).padStart(3, "0")}`;
}

/** Scout's step: one registry lookup per package. A failed lookup is reported, not fatal. */
function lookupStep(dependency, log) {
  return {
    stepId: `lookup:${dependency.name}`,
    stepKind: "activity",
    input: dependency,
    handler: async () => {
      await sleep(STEP_DELAY_MS);
      try {
        const latest = await lookUpLatest(dependency.name);
        log("scout", `${dependency.name}: have ${dependency.range}, latest is ${latest}`);
        return { result: { ...dependency, latest } };
      } catch (error) {
        log("scout", `${dependency.name}: lookup failed (${error.message})`);
        return { result: { ...dependency, error: error.message } };
      }
    }
  };
}

function describeAdvisories(found) {
  const subject = `${found.name}@${found.version}`;
  if (found.total === 0) return `${subject}: no known advisories`;
  return `${subject}: ${found.total} known advisory(ies), for example ${found.advisories[0].id}`;
}

/** Guard's step: one OSV advisory check per package, on the lowest version its range allows. */
function advisoryStep(dependency, log) {
  const { name } = dependency;
  const version = floorVersion(dependency.range);
  const empty = { name, version, total: 0, advisories: [] };
  return {
    stepId: `advisories:${name}`,
    stepKind: "activity",
    input: { name, version },
    handler: async () => {
      if (!version) return { result: { ...empty, error: "no version to check" } };
      try {
        const found = await lookUpAdvisories({ name, version });
        log("guard", describeAdvisories(found));
        return { result: { ...found, error: null } };
      } catch (error) {
        log("guard", `${name}@${version}: advisory check failed (${error.message})`);
        return { result: { ...empty, error: error.message } };
      }
    }
  };
}

/** Sentinel's step: reads the SonarQube quality gate right before the Auditor decides. */
function gateStep(log) {
  return {
    stepId: "quality-gate",
    stepKind: "activity",
    handler: async () => {
      if (!SONAR_PROJECT_KEY) {
        log("sentinel", "no SonarQube project configured, advice will not be gated");
        return { result: { projectKey: "", status: "OFF", openIssues: null, issues: [], error: null } };
      }
      const gate = await readQualityGate({ projectKey: SONAR_PROJECT_KEY, token: SONAR_TOKEN });
      const summary =
        gate.status === "UNREACHABLE"
          ? `SonarQube unreachable (${gate.error})`
          : `SonarQube quality gate for ${gate.projectKey}: ${gate.status}, ${gate.openIssues} open issue(s)`;
      log("sentinel", summary);
      return { result: gate };
    }
  };
}

/** Auditor's step: grades every package and lets the SonarQube light decide what is safe. */
function auditStep(inventory, log) {
  return {
    stepId: "audit",
    stepKind: "activity",
    handler: ({ priorResults }) => {
      const findings = inventory.map((dependency) => priorResults[`lookup:${dependency.name}`]);
      const advisories = inventory.map((dependency) => priorResults[`advisories:${dependency.name}`]);
      const reading = priorResults["quality-gate"];
      const gate = reading.status === "OFF" ? null : reading;
      const light = gate ? gateVerdict(gate) : "off";
      const result = { ...audit(findings), advisories, gate, light };
      const decision = light === "green" || light === "off" ? "safe updates may be batched" : "every update is on hold";
      log("auditor", `verdicts ${JSON.stringify(result.counts)}; SonarQube light is ${light}: ${decision}`);
      return { result };
    }
  };
}

/** Updater's step: hands the safe batch to Tirion on a scratch branch and checks what comes back. */
function updateStep(night, log) {
  return {
    stepId: "apply-safe-batch",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const result = await applySafeBatch({
        auditResult: priorResults.audit,
        night,
        targetDir: relative(ROOT, TARGET_DIR),
        root: ROOT,
        openPr: OPEN_PR,
        tirionBin: TIRION_BIN,
        tirionTimeoutMs: TIRION_TIMEOUT_MS,
        run: runCommand,
        makeScratchDir: (prefix) => mkdtemp(join(tmpdir(), prefix)),
        readText: (path) => readFile(path, "utf8"),
        removeDir: (path) => rm(path, { recursive: true, force: true }),
        log
      });
      return { result };
    }
  };
}

function buildSteps(inventory, night, log) {
  const perPackage = inventory.flatMap((dependency) => [lookupStep(dependency, log), advisoryStep(dependency, log)]);
  const updates = UPDATER_ON ? [updateStep(night, log)] : [];
  return [...perPackage, gateStep(log), auditStep(inventory, log), ...updates];
}

async function runShift(journal, night) {
  const log = createRunLog(join(RUNS_DIR, `night-shift-${night}.log`));
  const inventory = readInventory(TARGET_DIR);
  const steps = buildSteps(inventory, night, log);

  const saved = await journal.list({ taskId: TASK_ID, epochId: night });
  // Count only this run's steps: the journal may hold an Updater step while UPDATER is now unset.
  const stepIds = new Set(steps.map((step) => step.stepId));
  const done = saved.filter((record) => record.status === "succeeded" && stepIds.has(record.stepId)).length;
  const interrupted = saved.filter((record) => record.status === "started").map((record) => record.stepId);
  if (saved.some((record) => record.status === "failed")) {
    log("system", `shift ${night} has a failed step in its journal and needs a human, not retrying`);
    return { status: "failed" };
  }
  if (saved.length === 0) {
    log("system", `shift ${night} started: ${inventory.length} packages in ${relative(ROOT, TARGET_DIR)}, ${steps.length} steps`);
  } else {
    log("system", `picked up again: ${done} of ${steps.length} steps already saved, continuing`);
  }

  const receipt = await runOmegaDurableTaskEpoch({
    taskId: TASK_ID,
    epochId: night,
    steps,
    journal,
    // This crew is the only driver, so a step left "started" by a killed process is safe to retake.
    takeOverStepIds: interrupted
  });

  const auditResult = receipt.steps.find((step) => step.stepId === "audit")?.result;
  if (receipt.status !== "succeeded" || !auditResult) {
    log("system", `shift ${night} did not finish: ${receipt.summary}`);
    return receipt;
  }

  const reportPath = join(RUNS_DIR, `morning-report-${night}.md`);
  if (receipt.counts.replayed === receipt.counts.total && existsSync(reportPath)) {
    log("system", `shift ${night} was already finished, nothing left to do`);
    return receipt;
  }

  const updateResult = receipt.steps.find((step) => step.stepId === "apply-safe-batch")?.result;
  const report = writeMorningReport({ night, auditResult, updateResult, resumedSteps: done, totalSteps: steps.length });
  writeFileSync(reportPath, `${report}\n`);
  log("reporter", `morning report written to ${relative(ROOT, reportPath)}`);
  const ranNow = receipt.counts.total - receipt.counts.replayed;
  log("system", `shift ${night} finished: ${receipt.counts.replayed} steps replayed from disk, ${ranNow} run now`);
  return receipt;
}

/** Runs one shift and writes a crash to the run log instead of dying without a trace. */
async function safeShift(journal, night) {
  try {
    return await runShift(journal, night);
  } catch (error) {
    const log = createRunLog(join(RUNS_DIR, `night-shift-${night}.log`));
    log("system", `shift ${night} crashed: ${error.message}`);
    return { status: "failed" };
  }
}

const journal = new FileOmegaDurableTaskJournalStore(STATE_FILE);
let current = shiftId();
let receipt = await safeShift(journal, current);
while (INTERVAL_MINUTES > 0) {
  await sleep(POLL_MS);
  const next = shiftId();
  if (next !== current) {
    current = next;
    receipt = await safeShift(journal, current);
  }
}
process.exitCode = receipt.status === "succeeded" ? 0 : 1;

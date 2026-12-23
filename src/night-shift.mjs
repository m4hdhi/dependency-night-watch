// Dependency night watch: a small crew that checks a project's npm dependencies overnight.
// Every step is journaled by Omega's durable task runner, so a restarted process replays the
// finished steps from disk and carries on from the first unfinished one.
import { existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FileOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from "@future-agi/omega-core";
import { audit } from "./agents/auditor.mjs";
import { writeMorningReport } from "./agents/reporter.mjs";
import { lookUpLatest, readInventory } from "./agents/scout.mjs";
import { createRunLog } from "./log.mjs";

const TASK_ID = "dependency-night-watch";
const ROOT = resolve(import.meta.dirname, "..");
const TARGET_DIR = resolve(ROOT, process.env.TARGET_DIR ?? "sample-app");
const RUNS_DIR = join(ROOT, "runs");
const STATE_FILE = join(ROOT, "state", "journal.jsonl");
const STEP_DELAY_MS = Number(process.env.STEP_DELAY_MS ?? 1500);
const INTERVAL_MINUTES = Number(process.env.INTERVAL_MINUTES ?? 0);

/** One shift per time slot. Restarting inside the same slot resumes it instead of starting over. */
function shiftId(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (INTERVAL_MINUTES <= 0) return day;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const slot = Math.floor(minutes / INTERVAL_MINUTES);
  return `${day}-slot${String(slot).padStart(3, "0")}`;
}

function buildSteps(inventory, log) {
  const lookups = inventory.map((dependency) => ({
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
  }));

  const auditStep = {
    stepId: "audit",
    stepKind: "activity",
    handler: ({ priorResults }) => {
      const findings = inventory.map((dependency) => priorResults[`lookup:${dependency.name}`]);
      const result = audit(findings);
      log("auditor", `verdicts: ${JSON.stringify(result.counts)}`);
      return { result };
    }
  };

  return [...lookups, auditStep];
}

async function runShift(journal) {
  const night = shiftId();
  const log = createRunLog(join(RUNS_DIR, `night-shift-${night}.log`));
  const inventory = readInventory(TARGET_DIR);
  const steps = buildSteps(inventory, log);

  const saved = await journal.list({ taskId: TASK_ID, epochId: night });
  const done = saved.filter((record) => record.status === "succeeded").length;
  const interrupted = saved.filter((record) => record.status === "started").map((record) => record.stepId);
  if (saved.length === 0) {
    log("system", `shift ${night} started: ${inventory.length} packages in ${relative(ROOT, TARGET_DIR)}`);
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

  const report = writeMorningReport({
    night,
    auditResult,
    resumedSteps: done,
    totalSteps: steps.length
  });
  writeFileSync(reportPath, `${report}\n`);
  log("reporter", `morning report written to ${relative(ROOT, reportPath)}`);
  log("system", `shift ${night} finished: ${receipt.counts.replayed} steps replayed from disk, ${receipt.counts.total - receipt.counts.replayed} run now`);
  return receipt;
}

const journal = new FileOmegaDurableTaskJournalStore(STATE_FILE);
let receipt = await runShift(journal);
while (INTERVAL_MINUTES > 0) {
  await sleep(60_000);
  receipt = await runShift(journal);
}
process.exitCode = receipt.status === "succeeded" ? 0 : 1;

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const SEVERITY_RANK = ["LOW", "MODERATE", "HIGH", "CRITICAL"];
const PIPE = "|";

/** Says what a human should do about one package, given its advisories and the SonarQube light. */
function adviceFor(verdict, advisoryCount, light, unchecked) {
  const byHand = "could not check, look at it by hand";
  if (verdict.drift === "unknown") return byHand;
  if (advisoryCount > 0) return `update first: ${advisoryCount} known security advisory(ies)`;
  if (verdict.drift === "major") return "needs you: breaking change likely, read the changelog first";
  if (unchecked) return byHand;
  if (verdict.drift === "current") return "nothing to do";
  if (light === "green") return "safe to batch into one pull request";
  if (light === "off") return "safe to batch (no SonarQube gate configured)";
  return "hold: SonarQube gate is not green";
}

function worstSeverity(advisories) {
  const worst = Math.max(-1, ...advisories.map((advisory) => SEVERITY_RANK.indexOf(advisory.severity)));
  return worst === -1 ? "unrated" : SEVERITY_RANK[worst];
}

function withAdvisories(advisories) {
  return advisories.filter((entry) => entry.total > 0);
}

/** Packages whose advisory check failed: no count for them means "unknown", not "none". */
function uncheckedNames(advisories) {
  return new Set(advisories.filter((entry) => entry.error).map((entry) => entry.name));
}

/** Keeps text from outside on one line, so it cannot break out of its table row or list item. */
function oneLine(text) {
  return String(text).replaceAll(/\s+/g, " ");
}

function headline({ verdicts, counts, advisories, gate, resumedSteps }) {
  const gateText = gate ? `SonarQube gate: ${gate.status}.` : "No SonarQube gate configured.";
  const restartText = resumedSteps > 0 ? " Resumed after a restart without repeating saved work." : "";
  return (
    `**In one line:** ${verdicts.length} packages checked, ${withAdvisories(advisories).length} with known ` +
    `security advisories, ${counts.major} a major version behind. ${gateText}${restartText}`
  );
}

function failureLines(verdicts, advisories, gate) {
  const lines = [];
  for (const verdict of verdicts) {
    if (verdict.drift === "unknown") {
      lines.push(`- ${verdict.name}: ${verdict.error ?? "version could not be compared"}`);
    }
  }
  for (const entry of advisories) {
    if (entry.error) lines.push(`- ${entry.name}: advisory check failed (${entry.error})`);
  }
  if (gate?.status === "UNREACHABLE") {
    lines.push(`- SonarQube could not be reached (${gate.error}), so safe updates are on hold`);
  }
  return lines.length > 0 ? lines : ["Nothing failed. Every check got an answer."];
}

function securityLines(advisories) {
  const hit = withAdvisories(advisories);
  if (hit.length === 0) return ["No known advisories for the versions checked (source: OSV)."];
  const lines = [
    "| Package | Version checked | Known advisories | Worst | Example |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const entry of hit) {
    const first = entry.advisories[0];
    const example = oneLine(`${first.id}, fixed in ${first.fixedIn ?? "?"}: ${first.summary}`).split(PIPE).join("/");
    lines.push(
      `| ${entry.name} | ${entry.version} | ${entry.total} | ${worstSeverity(entry.advisories)} | ${example} |`
    );
  }
  lines.push(
    "",
    "Source: OSV. The version checked is the lowest one your declared range allows, so a lockfile may already resolve to a fixed release."
  );
  return lines;
}

function gateLines(gate, light) {
  if (!gate) return ["No SonarQube project is configured, so the crew did not gate its advice."];
  if (gate.status === "UNREACHABLE") {
    return [`SonarQube could not be reached: ${gate.error}. Minor and patch updates are on hold until it can.`];
  }
  const lines = [`Project \`${gate.projectKey}\`: quality gate **${gate.status}**, ${gate.openIssues} open issue(s).`];
  lines.push(
    light === "green"
      ? "The gate is green, so minor and patch updates are marked safe to batch."
      : "The gate is not green, so every update is on hold until it is."
  );
  for (const issue of gate.issues) {
    const where = issue.line ? `${issue.file}:${issue.line}` : issue.file;
    lines.push(`- ${oneLine(`${where} ${issue.rule}: ${issue.message}`)}`);
  }
  return lines;
}

function restartLine(resumedSteps, totalSteps) {
  if (resumedSteps > 0) {
    return `The process was stopped and started again. ${resumedSteps} of ${totalSteps} steps were already saved, so they were not repeated.`;
  }
  return "The process ran straight through with no restart.";
}

function needsYouLines(verdicts, counts, advisories, light) {
  const lines = [
    `- ${withAdvisories(advisories).length} package(s) have known security advisories`,
    `- ${counts.major} package(s) are a major version behind`,
    `- ${counts.minor + counts.patch} package(s) have a minor or patch update waiting`,
    `- ${counts.current} package(s) are current`
  ];
  const unchecked = uncheckedNames(advisories);
  const safe = verdicts.filter(
    (verdict) => (verdict.drift === "minor" || verdict.drift === "patch") && !unchecked.has(verdict.name)
  );
  if (safe.length > 0 && (light === "green" || light === "off")) {
    const packages = safe.map((verdict) => `${verdict.name}@${verdict.latest}`).join(" ");
    lines.push("", "The safe batch, ready to paste:", "", "```sh", `npm install ${packages}`, "```");
  }
  return lines;
}

/** The Updater section, or nothing at all when the Updater did not run. */
function updaterLines(update) {
  if (!update) return [];
  return ["## Updater", "", ...updaterOutcome(update), ""];
}

function updaterOutcome({ status, reason, branch, bumps = [], prUrl }) {
  if (status === "skipped") return [`Did nothing: ${reason}.`];
  const changes = bumps.map((bump) => `- ${bump.name}: ${bump.from} -> ${bump.to}`);
  if (status === "failed") {
    const kept = branch ? `The local branch \`${branch}\` was kept.` : "No new branch was kept.";
    return [`Failed: ${reason}. ${kept}`, "", "It tried to bump:", "", ...changes];
  }
  const where =
    status === "pull-request" ? `Pull request: ${prUrl}` : `No pull request: ${reason}. The branch is local only.`;
  return [`Committed the safe batch on branch \`${branch}\`. ${where}`, "", ...changes];
}

function closingLine(update) {
  if (!update) return "This crew only reads and reports. It did not change any file in the target project.";
  return "The crew did not change any file in your checkout. The Updater never pushes to main and never merges.";
}

function row(verdict, advisoryCount, light, unchecked) {
  const latest = verdict.latest ?? "?";
  // A range such as "^1.0.0 || ^2.0.0" would otherwise add columns to the table.
  const range = oneLine(verdict.range).replaceAll(PIPE, String.raw`\|`);
  const advice = adviceFor(verdict, advisoryCount, light, unchecked);
  return `| ${verdict.name} | ${range} | ${latest} | ${verdict.drift} | ${advisoryCount} | ${advice} |`;
}

/** True when the report on disk already covers this run, including the Updater if it ran. */
export function isReportSaved(path, updateResult) {
  if (!existsSync(path)) return false;
  return !updateResult || readFileSync(path, "utf8").includes("\n## Updater\n");
}

/** Writes the report in one step, so a killed process never leaves half of one behind. */
export function saveReport(path, report) {
  const partial = `${path}.tmp`;
  writeFileSync(partial, `${report}\n`);
  renameSync(partial, path);
}

/** Reporter: writes the morning handover as Markdown. It lists failures before wins. */
export function writeMorningReport({ night, auditResult, updateResult, resumedSteps, totalSteps }) {
  const { verdicts, counts } = auditResult;
  const advisories = auditResult.advisories ?? [];
  const gate = auditResult.gate ?? null;
  const light = auditResult.light ?? "off";
  const advisoryCounts = new Map(advisories.map((entry) => [entry.name, entry.total]));
  const unchecked = uncheckedNames(advisories);
  return [
    `# Morning report: dependency night watch, ${night}`,
    "",
    "Good morning. Here is what happened while you were away.",
    "",
    headline({ verdicts, counts, advisories, gate, resumedSteps }),
    "",
    "## What went wrong",
    "",
    ...failureLines(verdicts, advisories, gate),
    "",
    "## Security first",
    "",
    ...securityLines(advisories),
    "",
    "## SonarQube quality gate",
    "",
    ...gateLines(gate, light),
    "",
    "## Restarts",
    "",
    restartLine(resumedSteps, totalSteps),
    "",
    ...updaterLines(updateResult),
    "## Needs you",
    "",
    ...needsYouLines(verdicts, counts, advisories, light),
    "",
    "## Every package",
    "",
    "| Package | You have | Latest | Behind by | Advisories | What to do |",
    "| --- | --- | --- | --- | --- | --- |",
    ...verdicts.map((verdict) =>
      row(verdict, advisoryCounts.get(verdict.name) ?? 0, light, unchecked.has(verdict.name))
    ),
    "",
    closingLine(updateResult)
  ].join("\n");
}

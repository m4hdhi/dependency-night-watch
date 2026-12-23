const ADVICE = {
  major: "needs you: breaking change likely, read the changelog first",
  minor: "safe to batch into one pull request",
  patch: "safe to batch into one pull request",
  current: "nothing to do",
  unknown: "could not check, look at it by hand"
};

function row(verdict) {
  const latest = verdict.latest ?? "?";
  return `| ${verdict.name} | ${verdict.range} | ${latest} | ${verdict.drift} | ${ADVICE[verdict.drift]} |`;
}

/** Reporter: writes the morning handover as Markdown. It lists failures before wins. */
export function writeMorningReport({ night, auditResult, resumedSteps, totalSteps }) {
  const { verdicts, counts } = auditResult;
  const failed = verdicts.filter((verdict) => verdict.drift === "unknown");
  const lines = [
    `# Morning report: dependency night watch, ${night}`,
    "",
    "Good morning. Here is what happened while you were away.",
    "",
    "## What went wrong",
    ""
  ];
  if (failed.length === 0) {
    lines.push("Nothing failed. Every package was checked against the npm registry.");
  } else {
    for (const verdict of failed) {
      lines.push(`- ${verdict.name}: ${verdict.error ?? "version could not be compared"}`);
    }
  }
  lines.push("", "## Restarts", "");
  if (resumedSteps > 0) {
    lines.push(
      `The process was stopped and started again. ${resumedSteps} of ${totalSteps} steps were already saved, so they were not repeated.`
    );
  } else {
    lines.push("The process ran straight through with no restart.");
  }
  lines.push(
    "",
    "## Needs you",
    "",
    `- ${counts.major} package(s) are a major version behind`,
    `- ${counts.minor + counts.patch} package(s) have a minor or patch update waiting`,
    `- ${counts.current} package(s) are current`,
    "",
    "## Every package",
    "",
    "| Package | You have | Latest | Behind by | What to do |",
    "| --- | --- | --- | --- | --- |",
    ...verdicts.map(row),
    "",
    "This crew only reads and reports. It did not change any file in the target project."
  );
  return lines.join("\n");
}

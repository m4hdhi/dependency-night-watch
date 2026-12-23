/**
 * Parses "1.2.3" (optionally prefixed with ^, ~, >= or v) into numbers. Returns null if it can't.
 * Aliases, paths and URLs ("npm:x@1.0.0", "file:../x-1.0.0") are not versions of the package named.
 */
export function parseVersion(text) {
  const trimmed = String(text).trim();
  const start = [...trimmed].findIndex((char) => char >= "0" && char <= "9");
  if (start === -1 || trimmed.includes(":") || trimmed.includes("/")) return null;
  const [major, minor, patch] = trimmed
    .slice(start)
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  if (![major, minor, patch].every(Number.isInteger)) return null;
  return { major, minor, patch };
}

/** Says how far behind `range` is from `latest`: major, minor, patch, current or unknown. */
export function classifyDrift(range, latest) {
  const have = parseVersion(range);
  const want = parseVersion(latest);
  if (!have || !want) return "unknown";
  if (want.major > have.major) return "major";
  if (want.major === have.major && want.minor > have.minor) return "minor";
  if (want.major === have.major && want.minor === have.minor && want.patch > have.patch) {
    return "patch";
  }
  return "current";
}

/** Auditor: turns the Scout's findings into a verdict per package and an overall count. */
export function audit(findings) {
  const verdicts = findings.map((finding) => ({
    ...finding,
    drift: finding.error ? "unknown" : classifyDrift(finding.range, finding.latest)
  }));
  const counts = { major: 0, minor: 0, patch: 0, current: 0, unknown: 0 };
  for (const verdict of verdicts) counts[verdict.drift] += 1;
  return { verdicts, counts };
}

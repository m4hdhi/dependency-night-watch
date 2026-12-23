import { parseVersion } from "./auditor.mjs";

const OSV_QUERY_URL = "https://api.osv.dev/v1/query";
const MAX_ADVISORIES = 5;
const SUMMARY_LENGTH = 120;

/** Compares two parsed versions: negative when `left` is lower, positive when higher, 0 when equal. */
function compareVersions(left, right) {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

/** Lists every "fixed" version string mentioned anywhere in one OSV vulnerability. */
function listFixedVersions(vuln) {
  return (vuln.affected ?? [])
    .flatMap((entry) => entry.ranges ?? [])
    .flatMap((range) => range.events ?? [])
    .map((event) => event.fixed)
    .filter((fixed) => typeof fixed === "string");
}

/** Finds the lowest fixed version that is higher than the queried one, or null. */
function pickFixedIn(vuln, version) {
  const have = parseVersion(version);
  if (!have) return null;
  const candidates = listFixedVersions(vuln)
    .map((text) => ({ text, parsed: parseVersion(text) }))
    .filter((candidate) => candidate.parsed && compareVersions(candidate.parsed, have) > 0)
    .sort((left, right) => compareVersions(left.parsed, right.parsed));
  return candidates.length > 0 ? candidates[0].text : null;
}

/** Picks the best one-line description OSV gave for a vulnerability. */
function pickSummary(vuln) {
  if (vuln.summary) return String(vuln.summary);
  if (vuln.details) return String(vuln.details).slice(0, SUMMARY_LENGTH);
  return "(no summary)";
}

/** Turns one raw OSV vulnerability into the plain advisory record we journal. */
function toAdvisory(vuln, version) {
  return {
    id: String(vuln.id ?? "(unknown)"),
    summary: pickSummary(vuln),
    severity: vuln.database_specific?.severity ?? null,
    fixedIn: pickFixedIn(vuln, version)
  };
}

/** Returns the lowest version a range allows ("^4.17.1" -> "4.17.1"), or null if it can't be read. */
export function floorVersion(range) {
  const parsed = parseVersion(range);
  if (!parsed) return null;
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/** Guard: asks OSV which known vulnerabilities affect one npm package version. */
export async function lookUpAdvisories({ name, version, fetchImpl = fetch }) {
  const response = await fetchImpl(OSV_QUERY_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ package: { name, ecosystem: "npm" }, version })
  });
  if (!response.ok) throw new Error(`OSV answered ${response.status} for ${name}`);
  const body = await response.json();
  const vulns = Array.isArray(body?.vulns) ? body.vulns : [];
  return {
    name,
    version,
    total: vulns.length,
    advisories: vulns.slice(0, MAX_ADVISORIES).map((vuln) => toAdvisory(vuln, version))
  };
}

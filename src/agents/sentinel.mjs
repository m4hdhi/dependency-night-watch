const MAX_ISSUES = 10;

function buildHeaders(token) {
  const headers = { accept: "application/json" };
  if (typeof token === "string" && token.length > 0) headers.Authorization = "Bearer " + token;
  return headers;
}

async function getJson(url, headers, fetchImpl) {
  const response = await fetchImpl(url, { headers });
  if (!response.ok) throw new Error("HTTP " + response.status + " from SonarQube");
  return response.json();
}

function stripProjectPrefix(component, projectKey) {
  const text = String(component ?? "");
  const prefix = projectKey + ":";
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

function toIssue(raw, projectKey) {
  return {
    rule: String(raw.rule ?? ""),
    file: stripProjectPrefix(raw.component, projectKey),
    line: Number.isInteger(raw.line) ? raw.line : null,
    severity: String(raw.severity ?? ""),
    message: String(raw.message ?? "")
  };
}

function readStatus(body) {
  const status = body?.projectStatus?.status;
  if (typeof status !== "string") throw new Error("Missing projectStatus in SonarQube response");
  return status;
}

function readIssues(body, projectKey) {
  const list = Array.isArray(body?.issues) ? body.issues : [];
  const issues = list.slice(0, MAX_ISSUES).map((raw) => toIssue(raw, projectKey));
  const openIssues = Number.isInteger(body?.total) ? body.total : issues.length;
  return { openIssues, issues };
}

function unreachable(projectKey, error) {
  const message = error instanceof Error ? error.message : String(error);
  return { projectKey, status: "UNREACHABLE", openIssues: null, issues: [], error: message };
}

/** Sentinel: reads the quality gate and open issues of one SonarQube Cloud project. Never throws. */
export async function readQualityGate({
  projectKey,
  host = "https://sonarcloud.io",
  token = null,
  fetchImpl = fetch
}) {
  const key = encodeURIComponent(projectKey);
  const headers = buildHeaders(token);
  try {
    const gateUrl = host + "/api/qualitygates/project_status?projectKey=" + key;
    const issuesUrl = host + "/api/issues/search?componentKeys=" + key + "&resolved=false&ps=10";
    const status = readStatus(await getJson(gateUrl, headers, fetchImpl));
    const found = readIssues(await getJson(issuesUrl, headers, fetchImpl), projectKey);
    return { projectKey, status, openIssues: found.openIssues, issues: found.issues, error: null };
  } catch (error) {
    return unreachable(projectKey, error);
  }
}

/** Turns a quality gate result into a traffic light: green, red or unknown. */
export function gateVerdict(gate) {
  const status = gate?.status;
  if (status === "OK") return "green";
  if (status === "ERROR") return "red";
  return "unknown";
}

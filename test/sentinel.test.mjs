import test from "node:test";
import assert from "node:assert/strict";
import { readQualityGate, gateVerdict } from "../src/agents/sentinel.mjs";

const PROJECT = "crew_night-shift";

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fakeSonar({ gateStatus, issuesBody, calls = [] }) {
  return async (url, options) => {
    calls.push({ url, headers: options.headers });
    if (url.includes("/api/qualitygates/project_status")) {
      return jsonResponse({ projectStatus: { status: gateStatus, conditions: [] } });
    }
    return jsonResponse(issuesBody);
  };
}

const oneIssue = {
  total: 2,
  issues: [
    {
      rule: "javascript:S8786",
      component: PROJECT + ":src/agents/auditor.mjs",
      line: 3,
      severity: "MAJOR",
      message: "Simplify this."
    },
    { rule: "javascript:S1", component: PROJECT + ":README.md", severity: "MINOR", message: "No line." }
  ]
};

test("passing gate returns issues with file prefix removed and null line", async () => {
  const fetchImpl = fakeSonar({ gateStatus: "OK", issuesBody: oneIssue });
  const gate = await readQualityGate({ projectKey: PROJECT, fetchImpl });
  assert.equal(gate.status, "OK");
  assert.equal(gate.openIssues, 2);
  assert.equal(gate.error, null);
  assert.deepEqual(gate.issues[0], {
    rule: "javascript:S8786",
    file: "src/agents/auditor.mjs",
    line: 3,
    severity: "MAJOR",
    message: "Simplify this."
  });
  assert.equal(gate.issues[1].file, "README.md");
  assert.equal(gate.issues[1].line, null);
  assert.deepEqual(JSON.parse(JSON.stringify(gate)), gate);
});

test("failing gate reports ERROR", async () => {
  const fetchImpl = fakeSonar({ gateStatus: "ERROR", issuesBody: { total: 0, issues: [] } });
  const gate = await readQualityGate({ projectKey: PROJECT, fetchImpl });
  assert.equal(gate.status, "ERROR");
  assert.equal(gate.openIssues, 0);
  assert.deepEqual(gate.issues, []);
});

test("keeps at most 10 issues", async () => {
  const issues = Array.from({ length: 14 }, (_, index) => ({ rule: "r" + index, component: "x" }));
  const fetchImpl = fakeSonar({ gateStatus: "OK", issuesBody: { total: 14, issues } });
  const gate = await readQualityGate({ projectKey: PROJECT, fetchImpl });
  assert.equal(gate.issues.length, 10);
  assert.equal(gate.openIssues, 14);
});

test("a 500 response gives UNREACHABLE without throwing", async () => {
  const gate = await readQualityGate({
    projectKey: PROJECT,
    fetchImpl: async () => jsonResponse({}, 500)
  });
  assert.deepEqual(gate, {
    projectKey: PROJECT,
    status: "UNREACHABLE",
    openIssues: null,
    issues: [],
    error: "HTTP 500 from SonarQube"
  });
});

test("a network error gives UNREACHABLE", async () => {
  const gate = await readQualityGate({
    projectKey: PROJECT,
    fetchImpl: async () => {
      throw new Error("socket hang up");
    }
  });
  assert.equal(gate.status, "UNREACHABLE");
  assert.equal(gate.error, "socket hang up");
});

test("missing projectStatus gives UNREACHABLE", async () => {
  const gate = await readQualityGate({ projectKey: PROJECT, fetchImpl: async () => jsonResponse({}) });
  assert.equal(gate.status, "UNREACHABLE");
  assert.equal(gate.openIssues, null);
});

test("Authorization header is sent only when a token is given", async () => {
  const withToken = [];
  const without = [];
  const body = { total: 0, issues: [] };
  await readQualityGate({
    projectKey: PROJECT,
    token: "abc",
    fetchImpl: fakeSonar({ gateStatus: "OK", issuesBody: body, calls: withToken })
  });
  await readQualityGate({
    projectKey: PROJECT,
    fetchImpl: fakeSonar({ gateStatus: "OK", issuesBody: body, calls: without })
  });
  assert.equal(withToken.length, 2);
  assert.equal(withToken[0].headers.Authorization, "Bearer abc");
  assert.equal(withToken[0].headers.accept, "application/json");
  assert.equal("Authorization" in without[0].headers, false);
  assert.equal(without[0].headers.accept, "application/json");
  assert.equal(
    without[0].url,
    "https://sonarcloud.io/api/qualitygates/project_status?projectKey=" + PROJECT
  );
  assert.equal(
    without[1].url,
    "https://sonarcloud.io/api/issues/search?componentKeys=" + PROJECT + "&resolved=false&ps=10"
  );
});

test("gateVerdict maps statuses to a traffic light", () => {
  assert.equal(gateVerdict({ status: "OK" }), "green");
  assert.equal(gateVerdict({ status: "ERROR" }), "red");
  assert.equal(gateVerdict({ status: "NONE" }), "unknown");
  assert.equal(gateVerdict(undefined), "unknown");
  assert.equal(gateVerdict(null), "unknown");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { floorVersion, lookUpAdvisories } from "../src/agents/guard.mjs";

/** Builds a fake fetch that records its calls and answers with the given status and body. */
function fakeFetch(body, status = 200) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

/** Builds an OSV vulnerability whose single range lists the given fixed versions. */
function vulnFixedIn(id, fixedVersions, extra = {}) {
  const events = [{ introduced: "0" }, ...fixedVersions.map((fixed) => ({ fixed }))];
  return { id, affected: [{ ranges: [{ type: "SEMVER", events }] }], ...extra };
}

test("floorVersion returns the lowest version a range allows", () => {
  assert.equal(floorVersion("^4.17.1"), "4.17.1");
  assert.equal(floorVersion("~1.2.3"), "1.2.3");
  assert.equal(floorVersion(">=2.0.0 <3"), "2.0.0");
});

test("floorVersion returns null for unreadable ranges", () => {
  assert.equal(floorVersion("latest"), null);
  assert.equal(floorVersion("workspace:*"), null);
});

test("lookUpAdvisories posts the package and version to OSV", async () => {
  const { fetchImpl, calls } = fakeFetch({});
  await lookUpAdvisories({ name: "lodash", version: "4.17.15", fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.osv.dev/v1/query");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    package: { name: "lodash", ecosystem: "npm" },
    version: "4.17.15"
  });
});

test("an empty body means no advisories", async () => {
  const { fetchImpl } = fakeFetch({});
  const result = await lookUpAdvisories({ name: "left-pad", version: "1.3.0", fetchImpl });
  assert.deepEqual(result, { name: "left-pad", version: "1.3.0", total: 0, advisories: [] });
});

test("two vulns are summarised with fallbacks and the right fixedIn", async () => {
  const longDetails = "d".repeat(200);
  const body = {
    vulns: [
      vulnFixedIn("GHSA-aaaa", ["4.17.12", "4.17.21", "4.17.19"], {
        summary: "Prototype pollution",
        database_specific: { severity: "HIGH" }
      }),
      { id: "GHSA-bbbb", details: longDetails, affected: [{ ranges: [{ events: [{ fixed: "4.0.0" }] }] }] }
    ]
  };
  const { fetchImpl } = fakeFetch(body);
  const result = await lookUpAdvisories({ name: "lodash", version: "4.17.15", fetchImpl });
  assert.equal(result.total, 2);
  assert.deepEqual(result.advisories[0], {
    id: "GHSA-aaaa",
    summary: "Prototype pollution",
    severity: "HIGH",
    fixedIn: "4.17.19"
  });
  assert.deepEqual(result.advisories[1], {
    id: "GHSA-bbbb",
    summary: "d".repeat(120),
    severity: null,
    fixedIn: null
  });
});

test("a vuln with nothing but an id still yields plain JSON", async () => {
  const { fetchImpl } = fakeFetch({ vulns: [{ id: "GHSA-cccc" }] });
  const result = await lookUpAdvisories({ name: "x", version: "1.0.0", fetchImpl });
  assert.deepEqual(result.advisories, [
    { id: "GHSA-cccc", summary: "(no summary)", severity: null, fixedIn: null }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("advisories are capped at 5 while total stays accurate", async () => {
  const vulns = Array.from({ length: 8 }, (_, index) => vulnFixedIn(`GHSA-${index}`, ["2.0.0"]));
  const { fetchImpl } = fakeFetch({ vulns });
  const result = await lookUpAdvisories({ name: "x", version: "1.0.0", fetchImpl });
  assert.equal(result.total, 8);
  assert.equal(result.advisories.length, 5);
  assert.equal(result.advisories[4].id, "GHSA-4");
  assert.equal(result.advisories[0].fixedIn, "2.0.0");
});

test("every page of an OSV answer is counted", async () => {
  const tokens = [];
  const fetchImpl = async (url, options) => {
    const { page_token: token } = JSON.parse(options.body);
    tokens.push(token);
    const body = token ? { vulns: [{ id: "GHSA-b" }] } : { next_page_token: "p2" };
    return { ok: true, status: 200, json: async () => body };
  };
  const result = await lookUpAdvisories({ name: "x", version: "1.0.0", fetchImpl });
  assert.equal(result.total, 1);
  assert.deepEqual(tokens, [undefined, "p2"]);
});

test("endless or unreadable OSV answers are errors, not a clean result", async () => {
  for (const body of [{ next_page_token: "again" }, null, [], { vulns: "many" }]) {
    const { fetchImpl } = fakeFetch(body);
    await assert.rejects(lookUpAdvisories({ name: "x", version: "1.0.0", fetchImpl }), /OSV sent/);
  }
});

test("fixedIn ignores the fixes listed for other packages", async () => {
  const affected = (name, fixed) => ({ package: { name }, ranges: [{ events: [{ fixed }] }] });
  const { fetchImpl } = fakeFetch({ vulns: [{ id: "GHSA-d", affected: [affected("y", "1.0.1"), affected("x", "1.2.0")] }] });
  const result = await lookUpAdvisories({ name: "x", version: "1.0.0", fetchImpl });
  assert.equal(result.advisories[0].fixedIn, "1.2.0");
});

test("a 500 response throws", async () => {
  const { fetchImpl } = fakeFetch({}, 500);
  await assert.rejects(
    lookUpAdvisories({ name: "lodash", version: "4.17.15", fetchImpl }),
    { message: "OSV answered 500 for lodash" }
  );
});

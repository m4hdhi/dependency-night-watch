import { readFileSync } from "node:fs";
import { join } from "node:path";

const REGISTRY = "https://registry.npmjs.org";
// The answer ends up in a command people paste into a shell, so only version characters may pass.
const PUBLISHED_VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/;

/** Scout, part 1: reads the target project's package.json and lists what it depends on. */
export function readInventory(targetDir) {
  const manifest = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8"));
  const groups = [manifest.dependencies ?? {}, manifest.devDependencies ?? {}];
  // One entry per name: each name is one journaled step, and `dependencies` wins over `devDependencies`.
  const ranges = new Map(groups.toReversed().flatMap((group) => Object.entries(group)));
  const names = new Set(groups.flatMap((group) => Object.keys(group)));
  return [...names].map((name) => ({ name, range: ranges.get(name) }));
}

/** Scout, part 2: asks the npm registry for the latest published version of one package. */
export async function lookUpLatest(name, fetchImpl = fetch) {
  const response = await fetchImpl(`${REGISTRY}/${name.replace("/", "%2F")}/latest`, {
    headers: { accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`registry answered ${response.status} for ${name}`);
  }
  const body = await response.json();
  const version = body?.version;
  if (typeof version !== "string" || !PUBLISHED_VERSION.test(version)) {
    throw new Error(`registry sent no usable version for ${name}`);
  }
  return version;
}

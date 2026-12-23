import { readFileSync } from "node:fs";
import { join } from "node:path";

const REGISTRY = "https://registry.npmjs.org";

/** Scout, part 1: reads the target project's package.json and lists what it depends on. */
export function readInventory(targetDir) {
  const manifest = JSON.parse(readFileSync(join(targetDir, "package.json"), "utf8"));
  const groups = [manifest.dependencies ?? {}, manifest.devDependencies ?? {}];
  return groups.flatMap((group) =>
    Object.entries(group).map(([name, range]) => ({ name, range }))
  );
}

/** Scout, part 2: asks the npm registry for the latest published version of one package. */
export async function lookUpLatest(name) {
  const response = await fetch(`${REGISTRY}/${name.replace("/", "%2F")}/latest`, {
    headers: { accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`registry answered ${response.status} for ${name}`);
  }
  const body = await response.json();
  return String(body.version);
}

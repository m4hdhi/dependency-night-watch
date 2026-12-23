import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Creates a logger that writes one timestamped line per event to the console and to a file. */
export function createRunLog(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
  return function log(agent, message) {
    const line = `${new Date().toISOString()} [${agent}] ${message}`;
    appendFileSync(filePath, `${line}\n`);
    console.log(line);
  };
}

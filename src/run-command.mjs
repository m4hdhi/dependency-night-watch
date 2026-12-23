import { execFile } from "node:child_process";
import { basename } from "node:path";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

/** A short reason without the arguments, which can be a whole prompt. */
function describeFailure(command, args, error, stderr, timeoutMs) {
  const label = args[0]?.startsWith("-") ? basename(command) : `${basename(command)} ${args[0]}`;
  if (error.killed) return `${label} was stopped after ${timeoutMs / 1000}s`;
  const lastLine = stderr.trim().split("\n").at(-1);
  return `${label} failed (${error.code}): ${lastLine || "no error output"}`;
}

/** Runs one program with an argument array (no shell) and a timeout, and resolves with its stdout. */
export function runCommand(command, args, { cwd, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const options = {
      cwd,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: MAX_OUTPUT_BYTES,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    };
    const child = execFile(command, args, options, (error, stdout, stderr) => {
      if (error) reject(new Error(describeFailure(command, args, error, stderr, timeoutMs)));
      else resolve(stdout);
    });
    // Headless tirion reads piped stdin before it starts, so it must see the end of it.
    child.stdin?.end();
  });
}

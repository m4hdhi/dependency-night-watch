# Dependency night watch

A small crew of agents that checks a project's npm dependencies while you sleep and leaves a morning report. It runs on [Omega](https://github.com/future-agi/omega), Future AGI's agent framework, and was started for the WeMakeDevs Night Shift hackathon (December 2026).

Every step is saved to disk by Omega's durable task runner. If the process dies at 3 AM, the next start replays the finished steps from the journal and carries on from the first unfinished one.

## What the crew does

| Agent | Role | Code |
| --- | --- | --- |
| Scout | Reads the target `package.json`, then asks the npm registry for the latest version of each package. One saved step per package. | [src/agents/scout.mjs](src/agents/scout.mjs) |
| Auditor | Takes the Scout's findings and decides how far behind each package is: major, minor, patch, current or unknown. | [src/agents/auditor.mjs](src/agents/auditor.mjs) |
| Reporter | Writes the morning report. It lists what went wrong first, then restarts, then what needs a human. | [src/agents/reporter.mjs](src/agents/reporter.mjs) |

The crew only reads and reports. It never changes a file in the target project.

## Run it

You need Node.js 22.18 or later. No API key is needed.

```sh
npm install
npm start
```

By default it inspects the deliberately stale project in [sample-app](sample-app). Point it at another project with `TARGET_DIR`:

```sh
TARGET_DIR=../my-project npm start
```

Settings are listed in [.env.example](.env.example). Set them as environment variables; the program does not read a `.env` file.

Output goes to the `runs/` folder:

- `runs/night-shift-<shift>.log`: one timestamped line per step
- `runs/morning-report-<shift>.md`: the handover

Progress is saved in `state/journal.jsonl`. Delete the `state/` folder to start a shift from scratch.

## Pull the plug

```sh
npm start        # stop it with Ctrl+C, or kill -9, after two or three packages
npm start        # it picks up from the first unfinished step
```

The run committed in [runs/night-shift-2026-12-23.log](runs/night-shift-2026-12-23.log) is a real one: the process was killed with `kill -9` after three lookups and started again. The log shows `picked up again: 3 of 9 steps already saved`, and the three finished lookups do not appear a second time. The [morning report](runs/morning-report-2026-12-23.md) from that run records the restart.

## Keep it running

Set `INTERVAL_MINUTES` to start a new shift on a schedule. Restarting inside the same time slot resumes that slot's shift.

```sh
INTERVAL_MINUTES=60 npm start
```

## Tests

```sh
npm test
```

## How it uses Omega

[src/night-shift.mjs](src/night-shift.mjs) builds one Omega durable task epoch per shift with `runOmegaDurableTaskEpoch` and stores it in a `FileOmegaDurableTaskJournalStore`. Each lookup is an `activity` step, so Omega replays its saved result after a restart instead of calling the registry again. A step that was left `started` by a killed process is taken over on the next start, which is safe here because the crew is the only driver and lookups have no side effects.

## What this is not, yet

This was built in the last 40 minutes of the hackathon, so it does not meet the entry rules. Stated plainly:

- **No 6-hour unattended run.** The committed log covers about 20 seconds. The scheduled mode exists but has not been left running for hours.
- **Not built with Tirion.** The code was written with Claude Code.
- **SonarQube is a check, not a teammate.** [SonarQube Cloud](https://sonarcloud.io/project/overview?id=m4hdhi_dependency-night-watch) analyses every push and the quality gate passes, but the agents do not read its results or act on them.
- **No language model.** The three agents are deterministic roles running as Omega durable steps. Nothing calls an LLM.
- **Report only.** It does not open pull requests or update packages.
- A failed registry lookup is saved as a finished step with an error, so it is reported as "unknown" and not retried within the same shift.

## License

[MIT](LICENSE)

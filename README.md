# Dependency night watch

A small crew of agents that checks a project's npm dependencies while you sleep and leaves a morning report. It runs on [Omega](https://github.com/future-agi/omega), Future AGI's agent framework, and was started for the WeMakeDevs Night Shift hackathon (December 2026).

Every step is saved to disk by Omega's durable task runner. If the process dies at 3 AM, the next start replays the finished steps from the journal and carries on from the first unfinished one.

## What the crew does

| Agent | Role | Code |
| --- | --- | --- |
| Scout | Reads the target `package.json`, then asks the npm registry for the latest version of each package. | [src/agents/scout.mjs](src/agents/scout.mjs) |
| Guard | Checks each package against the [OSV](https://osv.dev) vulnerability database, on the lowest version its declared range allows. | [src/agents/guard.mjs](src/agents/guard.mjs) |
| Sentinel | Reads the SonarQube Cloud quality gate and open issues right before the verdict. | [src/agents/sentinel.mjs](src/agents/sentinel.mjs) |
| Auditor | Grades each package as major, minor, patch, current or unknown, and lets the SonarQube gate decide: minor and patch updates are only marked safe to batch while the gate is green. | [src/agents/auditor.mjs](src/agents/auditor.mjs) |
| Reporter | Writes the morning report. It lists what went wrong first, then security, the quality gate, restarts and what needs a human. | [src/agents/reporter.mjs](src/agents/reporter.mjs) |

Each lookup and each advisory check is its own saved step, so a restart never repeats a finished one. The crew only reads and reports. It never changes a file in the target project.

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

The run committed in [runs/night-shift-2026-12-23.log](runs/night-shift-2026-12-23.log) is a real one: the process was killed with `kill -9` mid-run and started again. The log shows `picked up again: 4 of 18 steps already saved`, and the finished steps do not appear a second time. The [morning report](runs/morning-report-2026-12-23.md) from that run records the restart.

## Keep it running

Set `INTERVAL_MINUTES` to start a new shift on a schedule. Restarting inside the same time slot resumes that slot's shift.

```sh
INTERVAL_MINUTES=60 npm start
```

## Tests

```sh
npm test
```

## How it uses Omega and SonarQube

[src/night-shift.mjs](src/night-shift.mjs) builds one Omega durable task epoch per shift with `runOmegaDurableTaskEpoch` and stores it in a `FileOmegaDurableTaskJournalStore`. Each step is an `activity`, so Omega replays its saved result after a restart instead of calling the network again. A step that was left `started` by a killed process is taken over on the next start, which is safe here because the crew is the only driver and its steps only read. Do not run two copies against the same `state/` folder.

Sentinel reads the project's quality gate from the SonarQube Cloud API (`SONAR_PROJECT_KEY`, plus `SONAR_TOKEN` for a private project). If the gate is failing, not computed or unreachable, the Auditor puts every update on hold and the report says why.

SonarQube Cloud also analyses this repository on every push. Its first analysis found a slow regular expression in the version parser, which was fixed in the next commit.

## The demo video

The demo is a rendering of a real terminal session: the commands were run for real against a fresh clone, their output and timing were captured, and the capture was drawn to video. Nothing in it was typed in by hand afterwards.

## What this is not, yet

This was built in the last hour of the hackathon, so it does not meet the entry rules. Stated plainly:

- **No 6-hour unattended run.** The committed log covers about 20 seconds. The scheduled mode exists but has not been left running for hours.
- **Not built with Tirion.** The code was written with Claude Code.
- **SonarQube gates advice, not merges.** The crew reads the quality gate and holds its advice unless it is green, but nothing is merged or changed, and no code change is handed to Tirion.
- **No language model.** The five agents are deterministic roles running as Omega durable steps. Nothing calls an LLM.
- **Report only.** It does not open pull requests or update packages.
- **Advisories are checked on the range floor.** Without a lockfile the crew checks the lowest version a range allows, so it can report an advisory that an install would already avoid.
- A failed registry lookup is saved as a finished step with an error, so it is reported as "unknown" and not retried within the same shift.

## License

[MIT](LICENSE)

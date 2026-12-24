# Dependency night watch

A small crew of agents that checks a project's npm dependencies while you sleep and leaves a morning report. It runs on [Omega](https://github.com/future-agi/omega), Future AGI's agent framework, reads the [SonarQube Cloud](https://sonarcloud.io/project/overview?id=m4hdhi_dependency-night-watch) quality gate before it marks any update safe to batch, and was built for the WeMakeDevs Night Shift hackathon (December 2026).

Every step is saved to disk by Omega's durable task runner. If the process dies at 3 AM, the next start in the same shift (one UTC day by default) replays the finished steps from the journal and carries on from the first unfinished one.

## What the crew does

| Agent | Role | Code |
| --- | --- | --- |
| Scout | Reads the target `package.json`, then asks the npm registry for the latest version of each package. | [src/agents/scout.mjs](src/agents/scout.mjs) |
| Guard | Checks each package against the [OSV](https://osv.dev) vulnerability database, on the lowest version its declared range allows. | [src/agents/guard.mjs](src/agents/guard.mjs) |
| Sentinel | Reads the SonarQube Cloud quality gate and open issues right before the verdict. | [src/agents/sentinel.mjs](src/agents/sentinel.mjs) |
| Auditor | Grades each package as major, minor, patch, current or unknown, and records the SonarQube verdict with the grades. With a gate configured, minor and patch updates are only marked safe to batch while it is green. | [src/agents/auditor.mjs](src/agents/auditor.mjs) |
| Reporter | Writes the morning report from the saved results once the Omega steps have finished. It lists what went wrong first, then security, the quality gate, restarts and what needs a human. | [src/agents/reporter.mjs](src/agents/reporter.mjs) |
| Updater | Optional, off by default. Hands the safe batch to Tirion on a new branch and checks the result. | [src/agents/updater.mjs](src/agents/updater.mjs) |

Each lookup and each advisory check is its own saved step, so a restart never repeats a finished one. By default the crew only reads and reports, and never changes a file in the target project. The optional [Updater](#updater) is the exception: it commits to a branch of its own.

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

## Updater

The Updater is a sixth agent that runs as one more saved step, `apply-safe-batch`, after the Auditor. It only exists when you ask for it:

```sh
UPDATER=tirion npm start
```

| Variable | Meaning | Default |
| --- | --- | --- |
| `UPDATER` | Set to `tirion` to turn the Updater on. | unset |
| `OPEN_PR` | Set to `1` to let it push its branch and open a pull request. | unset |
| `TIRION_BIN` | The command used to call Tirion. Each call is stopped after 5 minutes. | `tirion` |

The flow:

1. It acts only when the SonarQube light is green, there is at least one minor or patch update, and the target is `sample-app`. Otherwise it says why it did nothing.
2. It makes a scratch git worktree on a new branch, `night-watch/safe-batch-<shift>`, starting from the current commit.
3. It runs `tirion --prompt` there, with no shell or web tools, and asks it to bump exactly those packages in `sample-app/package.json` to the versions Scout found. Major updates are never touched.
4. It checks the result itself: only that file changed, only those packages, each at the expected version. If not, it deletes the branch and reports the failure.
5. It commits on the branch. With `OPEN_PR=1`, an `OK` quality gate and a starting commit that is already on `origin/main`, it pushes the branch and opens a pull request with the [GitHub CLI](https://cli.github.com) (`gh`). Otherwise the branch stays local and the log names it.

It never pushes to `main` and never merges. If the process is killed during this step, the next start removes the half-made worktree and branch and tries again. A range that is not a plain version (such as `>=1.0.0 <2.0.0`) is left for you.

## Pull the plug

```sh
npm start        # stop it with Ctrl+C, or kill -9, after two or three packages
npm start        # it picks up from the first unfinished step
```

The run committed in [runs/night-shift-2026-12-23.log](runs/night-shift-2026-12-23.log) is a real one: the process was killed with `kill -9` mid-run and started again. The log shows `picked up again: 4 of 18 steps already saved`, and the finished steps do not appear a second time. The [morning report](runs/morning-report-2026-12-23.md) from that run records the restart.

A shift is one UTC day, or one time slot when `INTERVAL_MINUTES` is set. A restart resumes the shift it lands in; a start after that shift has ended begins a new one.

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

[src/night-shift.mjs](src/night-shift.mjs) builds one Omega durable task epoch per shift with `runOmegaDurableTaskEpoch` and stores it in a `FileOmegaDurableTaskJournalStore`. Each step is an `activity`, so Omega replays its saved result after a restart instead of calling the network again. A step that was left `started` by a killed process is taken over on the next start, which is safe here because the crew is the only driver, by default it only reads and reports, and with `UPDATER=tirion` the Updater step first removes the half-made worktree and branch of an earlier attempt. Do not run two copies against the same `state/` folder. The Reporter runs after the epoch returns and builds the report from the audit step's saved result.

Sentinel reads one SonarQube Cloud project's quality gate through the API. `SONAR_PROJECT_KEY` names the project and defaults to this repository's own; `SONAR_TOKEN` is only needed for a private project. When you point `TARGET_DIR` at your own project, set `SONAR_PROJECT_KEY` to that project's key. If the gate is failing, not computed or unreachable, the report marks minor and patch updates as hold instead of safe to batch, leaves out the paste-ready batch, and says why. Packages with a security advisory or a major update get the same advice either way.

SonarQube Cloud also analyses this repository on every push. Its first analysis found a slow regular expression in the version parser, which was fixed in the next commit.

## The demo video

[Watch the demo](https://youtu.be/j58zFOIsHtw) (2:39, with a voice-over). It is a rendering of real terminal sessions: the commands were run for real against fresh clones, and the output shown comes from those sessions line by line. The Updater scene is a second run, the one that opened [the first pull request](https://github.com/m4hdhi/dependency-night-watch/pull/1), with its lines taken from that run's log; the setting that picks Tirion's model provider is left out of the command on screen. Pauses are adjusted to fit the voice-over. The two SonarQube Cloud screens are screenshots of this project's public pages. The title cards, the orange `#` caption lines, the subtitles and the synthetic voice-over were added afterwards.

## Design choices and what's next

- **Deterministic by design.** The five default agents are fixed roles. Scout, Guard, Sentinel and Auditor run as Omega durable steps, and the Reporter builds the report from their saved results. By default nothing calls a language model, so a shift needs no API key and no model spend.
- **Read-only by default.** By default the crew only reads and reports, so it is safe to leave running unattended. With `UPDATER=tirion`, the Updater step hands the safe batch to Tirion on its own branch, checks the diff itself, and opens a pull request only with `OPEN_PR=1` and a passing SonarQube gate.
- **SonarQube gates the safe batch.** The crew reads the quality gate and only offers the safe batch of minor and patch updates while the gate is green. Setting `SONAR_PROJECT_KEY` to empty turns the gate off. Nothing is merged, and your checkout is not changed.
- **Advisories are checked on the range floor.** The crew reads `package.json`, not a lockfile, and checks the lowest version a range allows, so it can report an advisory that an install would already avoid.
- **A failed registry lookup is not retried in the same shift.** It is saved as a finished step with an error and reported as "unknown".

A pull request for the safe batch is now available through the optional [Updater](#updater).

## AI tools

AI tools used: Tirion, Claude Code, and Kokoro for the demo's synthetic voice.

## License

[MIT](LICENSE)

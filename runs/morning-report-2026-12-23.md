# Morning report: dependency night watch, 2026-12-23

Good morning. Here is what happened while you were away.

**In one line:** 8 packages checked, 4 with known security advisories, 7 a major version behind. SonarQube gate: OK. Resumed after a restart without repeating saved work.

## What went wrong

Nothing failed. Every check got an answer.

## Security first

| Package | Version checked | Known advisories | Worst | Example |
| --- | --- | --- | --- | --- |
| express | 4.17.1 | 2 | MODERATE | GHSA-qw6h-vgh9-j6wx, fixed in 4.20.0: express vulnerable to XSS via response.redirect() |
| lodash | 4.17.21 | 2 | HIGH | GHSA-r5fr-rjxr-66jc, fixed in 4.18.0: lodash vulnerable to Code Injection via `_.template` imports key names |
| axios | 0.27.2 | 24 | HIGH | GHSA-3g43-6gmg-66jw, fixed in 0.31.1: axios Vulnerable to Credential Theft and Response Hijacking via Prototype Pollution Gadget in Config Merge |
| uuid | 8.3.2 | 1 | MODERATE | GHSA-w5hq-g745-h8pq, fixed in 11.1.1: uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |

Source: OSV. The version checked is the lowest one your declared range allows, so a lockfile may already resolve to a fixed release.

## SonarQube quality gate

Project `m4hdhi_dependency-night-watch`: quality gate **OK**, 0 open issue(s).
The gate is green, so minor and patch updates are marked safe to batch.

## Restarts

The process was stopped and started again. 4 of 18 steps were already saved, so they were not repeated.

## Needs you

- 4 package(s) have known security advisories
- 7 package(s) are a major version behind
- 1 package(s) have a minor or patch update waiting
- 0 package(s) are current

The safe batch, ready to paste:

```sh
npm install lodash@4.18.1
```

## Every package

| Package | You have | Latest | Behind by | Advisories | What to do |
| --- | --- | --- | --- | --- | --- |
| express | ^4.17.1 | 5.3.0 | major | 2 | update first: 2 known security advisory(ies) |
| lodash | ^4.17.21 | 4.18.1 | minor | 2 | update first: 2 known security advisory(ies) |
| chalk | ^4.1.2 | 6.0.1 | major | 0 | needs you: breaking change likely, read the changelog first |
| axios | ^0.27.2 | 1.23.0 | major | 24 | update first: 24 known security advisory(ies) |
| dotenv | ^16.0.0 | 18.0.10 | major | 0 | needs you: breaking change likely, read the changelog first |
| uuid | ^8.3.2 | 14.0.3 | major | 1 | update first: 1 known security advisory(ies) |
| eslint | ^8.20.0 | 10.17.0 | major | 0 | needs you: breaking change likely, read the changelog first |
| prettier | ^2.7.1 | 3.10.3 | major | 0 | needs you: breaking change likely, read the changelog first |

This crew only reads and reports. It did not change any file in the target project.

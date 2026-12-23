# Morning report: dependency night watch, 2026-12-23

Good morning. Here is what happened while you were away.

## What went wrong

Nothing failed. Every package was checked against the npm registry.

## Restarts

The process was stopped and started again. 3 of 9 steps were already saved, so they were not repeated.

## Needs you

- 7 package(s) are a major version behind
- 1 package(s) have a minor or patch update waiting
- 0 package(s) are current

## Every package

| Package | You have | Latest | Behind by | What to do |
| --- | --- | --- | --- | --- |
| express | ^4.17.1 | 5.3.0 | major | needs you: breaking change likely, read the changelog first |
| lodash | ^4.17.21 | 4.18.1 | minor | safe to batch into one pull request |
| chalk | ^4.1.2 | 6.0.1 | major | needs you: breaking change likely, read the changelog first |
| axios | ^0.27.2 | 1.23.0 | major | needs you: breaking change likely, read the changelog first |
| dotenv | ^16.0.0 | 18.0.10 | major | needs you: breaking change likely, read the changelog first |
| uuid | ^8.3.2 | 14.0.3 | major | needs you: breaking change likely, read the changelog first |
| eslint | ^8.20.0 | 10.17.0 | major | needs you: breaking change likely, read the changelog first |
| prettier | ^2.7.1 | 3.10.3 | major | needs you: breaking change likely, read the changelog first |

This crew only reads and reports. It did not change any file in the target project.

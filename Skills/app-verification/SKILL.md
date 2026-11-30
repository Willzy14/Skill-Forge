---
name: app-verification
description: This skill should be used when a project needs Claude to run and check the real app itself, or before claiming a UI change works, when handed a vague bug report, or when asked to create, use or refresh a project's verify-app skill, feature map or driver script.
version: 1
---

# app-verification

Give Claude hands and eyes on one project: a feature map, a driver script and a
refresh step. They live in the project at `.claude/skills/verify-<app>/`.

## Which job is this?

- No `.claude/skills/verify-*` folder in the project: **Create**.
- Folder exists and you changed or are debugging the app: **Use**.
- Features moved, a selector failed, or the map is wrong: **Refresh**.

## Create

1. Search first: existing end-to-end tests, safety guards, run notes and traps.
   Reuse them. Do not build a second harness beside a working one.
2. Run the app from a copy outside synced folders, with the fewest settings that
   let it render. The copy never carries a production database, key or endpoint,
   even if a page stays empty without one: use seeded local data or a read-only
   replica. Add only public settings, and never print a value.
3. List every action that writes data, sends a message or spends money. The
   driver must block these before it is allowed to click anything.
4. Write `FEATURE_MAP.md`: what the user calls each feature, how to reach it,
   stable selectors, source files, what "working" looks like, DO NOT SUBMIT marks.
5. Write one driver script (extend an existing harness; if you must copy its
   guard, say so in both places) with three commands: `check` (load every page, report
   faults, screenshot), `shot` (click and fill, then screenshot) and `selftest`
   (prove the safety guard catches a blocked write). Add `routes.json`.
6. Write the project `SKILL.md`: how to start, stop and drive the app, and every
   trap you hit.
7. Run the Validation steps below.

### Website starting point

`templates/website-drive.mjs` is a tested driver from a Next.js site. Copy it to
the project's skill folder as `drive.mjs`, then change every project value before
the first run: the app folder (`v2`), the blocked paths (`ADMIN_PATHS`), the live
host (`LIVE_SITE_HOST`), the secret names, the allowed public setting prefix and
the self-test addresses. Run `selftest` and see it fail with the guard switched
off. For anything that is not a website, write the driver from the steps above.

## Use

1. Find the feature in the map. Reach it the way a user would.
2. Before changing anything, reproduce the fault and keep the screenshot.
3. Change the code, run the same steps again, and open both screenshots.
4. Report what you saw, and what you could not check locally.

## Refresh

1. Run `check --all`. Compare changed routes, labels and selectors with the map.
2. Fix the map from the source, not from memory. Delete features that are gone.
3. If you worked something out twice by hand, add it to the driver.

## Safety rules (fail closed)

- Local addresses only. Refuse the live site.
- Block writes in code, not by being careful, and check the server side too:
  the browser cannot stop what the server writes.
- Websites: abort every write request in the browser. Other projects (command
  line, library, service, mobile, desktop): mock or block writes where they leave
  the process, refuse destructive commands, and use a sandbox account or folder.
- The driver runs its own guard test before every run.
- Admin, scheduled-job and payment paths stay blocked.
- Run `selftest` before the first click of a session. If it fails, stop.

## Validation

- `selftest` exits 0, and has been seen to FAIL with the guard switched off in a
  scratch copy.
- `check --all` runs to the end and its screenshots have been opened and looked at.
- Break one page on purpose in a scratch copy: `check` must report FAIL.
- A fresh agent, given only a vague report and the project skill, reaches the
  right feature.
- Every selector and file path in the map exists.

## References

- `references/closing-the-verification-loop.md` - why this exists
- `references/feature-map.md` - what the map is for
- `references/driver-script-for-fixed-steps.md` - what goes in code
- `references/keeping-verification-current.md` - refresh and testing the skill

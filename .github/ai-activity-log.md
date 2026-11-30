# AI Activity Log

[2026-05-13 20:25] Claude - DONE: Bootstrap — created project structure, context files, git init, connected to GitHub.
[2026-05-13 21:00] Claude - STARTED: Build full Skill Forge pipeline per approved plan.
[2026-05-13 22:30] Claude - DONE: Pipeline built end-to-end. Source/{forge,utils,parser,writer,validator,extractor}.py + Config/* + Prompts/extract_skills.md + Commands/forge.md. forge doctor 10/10 PASS. End-to-end test on Donut Finale: 2 skills (blender-lighting + blender-rendering), 17 references, validated and promoted to ~/.claude/skills/. /forge synced globally.
[2026-05-15 17:00] Claude - STARTED: Extract skill from Max Hay wet concrete YouTube tutorial via /forge pipeline.
[2026-05-15 17:30] Claude - DONE: Extracted blender-reflective-surfaces (7 refs) from Max Hay tutorial. Promoted to ~/.claude/skills/. Symlinked ~/.claude/skills/ to Dropbox Claude Code Brain/skills/ for cross-machine sync. Created SYMLINK_SETUP.md with Mac instructions.
[2026-11-30 09:48 STUDIO-2] Claude (Opus 4.6) - STARTED: Session start on STUDIO-2, Skill Forge.
[2026-11-30 10:36 STUDIO-2] Claude (Sonnet 5.5) - DONE: Session start; gave view on four Lauren Tan transcripts (two recordings). No files changed.
[2026-11-30 10:36 STUDIO-2] Claude (Sonnet 5.5) - STARTED: A/B test of blender-reflective-surfaces skill: same tasks with and without it, rendered and blind judged.
[2026-11-30 10:43 STUDIO-2] Claude (Sonnet 5.5) - DONE: Skill A/B test (blender-reflective-surfaces, 12 renders, blind judges MiniMax + Opus, Codex capped): tie on two tasks, ahead only on the 80 m floor, sample too small to call. Results in D:\Claude Workspace\Skill Forge\eval-reflective-2026-11-30. No project code changed.
[2026-11-30 10:53 STUDIO-2] Claude (Sonnet 5.5) - STARTED: Build app-verification skill from Lauren Tan talks; trial on samwillsmixing.com locally (no push).
[2026-11-30 11:28 STUDIO-2] Claude (Sonnet 5.5) - CHECKPOINT: Hits title fix made and tested in D:\Worktrees\swm-hits-title-fix (branch fix/hits-record-title, uncommitted, not pushed). check /hits FAIL before, PASS after; test:hits 21/21.
[2026-11-30 11:40 STUDIO-2] Claude (Sonnet 5.5) - CHECKPOINT: Installed app-verification skill globally (forge promote) and added one CLAUDE.md line; fixed stale Home PC paths in Config/local.settings.json. Full-site check of 1279 pages running.
[2026-11-30 11:44 STUDIO-2] Claude (Sonnet 5.5) - STARTED: Website: fix sideways scroll on right-to-left pages; test database pages against a temporary Neon branch only. No push.
[2026-11-30 12:04 STUDIO-2] Claude (Sonnet 5.5) - CHECKPOINT: RTL scroll fix tested in D:\Worktrees\swm-rtl-scroll-fix (uncommitted). Temporary Neon branch verify-site-2026-11-30 (br-bitter-math-abbbd0pt) created, to be deleted after testing. Public and database page checks running. Nothing pushed.
[2026-11-30 12:53 STUDIO-2] Claude (Sonnet 5.5) - DONE: Website checked (1279 public + 1317 database pages). Two fixes tested, uncommitted, not pushed. app-verification skill installed. Test servers stopped, DB address removed from worktree; Neon branch verify-site-2026-11-30 still exists. Findings: Sam-Wills-Mixing-Web-Site/Documentation/Reviews/2026-11-30/site_check.html
[2026-11-30 13:05 STUDIO-2] Claude (Sonnet 5.5) - CHECKPOINT: Website repo (C:\git, outside this folder): pushed on Sam's word, origin/main now 4e66f35f (with b1f391fd), seen in push output. STUDIO-2 clone main has 3 older unpushed notes commits and needs to merge origin/main. Waiting for Vercel. (claims not checked)
[2026-11-30 13:09 STUDIO-2] Claude (Sonnet 5.5) - DONE: Website release live: Vercel deployment READY for 4e66f35f; live /hits has no console errors and the live Dubai page is 375 px wide at phone size. Neon branch verify-site-2026-11-30 still to delete. (claims not checked)
[2026-11-30 13:16 STUDIO-2] Claude (Sonnet 5.5) - DONE: Deleted temporary Neon branch verify-site-2026-11-30 (br-bitter-math-abbbd0pt) on Sam's yes. Production branch untouched. (claims not checked)
[2026-11-30 13:17 STUDIO-2] Claude (Sonnet 5.5) - DONE: app-verification skill staged in Output/ (ignored by git), installed to shared skills; verify-site tool committed on website branch feat/verify-app (local only). (claims not checked)
[2026-11-30 13:19 STUDIO-2] Claude (Sonnet 5.5) - DONE: Added a tracked copy of the installed app-verification skill under Skills/app-verification.

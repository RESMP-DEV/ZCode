# Upstream v4.2.0 local Preview integration receipt

- Recorded: 2026-12-09 (America/Los_Angeles)
- Agent: Antigravity (Claude Opus 5.5 parent, Gemini Hydrogen subagents for conflict resolution, semantic audit, and the upstream baseline)
- Upstream: `zai-org/ZCode` `origin/main` `82a618d43999f50b22115cfba5d602ec2c6b9e8b` ("chore: sync ZCode source v4.2.0", 2026-12-07; single sync commit; no v4.2.0 tag and no v4.1.x source at merge time)
- Merge base: `a4b4445141eb7d3b3e99eada9292775383bfc44e` (v4.0.0)
- Owned fork base: `resmp/main` `ae5dd3cf`
- Integration: merge commit `099af687`; post-merge audit fixes `6af189fa`
- Workspace: `.worktrees/upstream-v4.2.0`, branch `merge/upstream-v4.2.0`

## What changed upstream

- 1315 files, +137,744/−14,719. Five new UI locales (es-ES, pt-BR, tr-TR, id-ID, hi-IN), project-storage startup integrity and task-index file recovery, damaged-release recovery, CLI core/adapters/bootstrap refreshes.
- Migrations: project-storage `0011_task_unarchived_at` (new `tasks.unarchived_at`), session-store `0027_session_owner_project_path`. Ledger union has no duplicate IDs; no settings reads in migrations.
- `request-security-edition` is untouched: the published tree still cannot complete a plan claim, so the fork captcha fix (`2371bc2e`) is still required.

## Conflicts (6 files, predicted exactly by `git merge-tree --write-tree`)

- `batch-runner.ts` (×2): fork options spread kept; upstream `settleBatch()` adopted. Upstream's field copy only added `onFileMutation` and would have dropped `currentTurnAutomationId` / `offPeakTurn`.
- `runtime-tool-allowlist.test.ts`: import union.
- `schema.baseline.sql`: fork `archived_at` plus upstream `unarchived_at`, in the column order the migrations produce.
- `taskIndexRepo.ts`: unarchive (1→0) clears `archived_at` and sets `unarchived_at` in one UPDATE.
- `zcodeAgentService.ts` (×3): upstream `resolveDynamicWorkflowSessionFlags` plus fork `resolveHostToolCapabilities`.
- `ProjectSections.tsx`: fork `tree` plus upstream `revealSection` props.
- Integration-caused: `project-repository.ts` reached 803 lines (cap 800) from a fork comment; compacted.

## Post-merge fixes (`6af189fa`)

- Fork hourly auto-archive sweep (`archiveStaleTasks`) now also requires `coalesce(unarchived_at,0) < cutoff`. Before this, it re-archived a stale task right after the user unarchived it, the same bug upstream fixed for `archiveInactive` (I6). Spec `workspace-attention-lifecycle.md` updated.
- `ToolEntry.prepareApproval` `turnScope` is optional, matching the executor default `{}`.
- Desktop host `disposeHostResources` stops the auto-archive sweep timer.
- SettingsPage auto-archive initial state is true/3, matching the fork defaults.
- `v4-native-commands.test.ts`: the automation denylist expectation is `[CronCreate, CronUpdate]`. The fork keeps `CronDelete` visible for scoped self-cleanup. This test was already failing on fork main.

## Verification (mise Node 24.14.0 / pnpm 10.33.2)

Baseline = pure upstream `82a618d4` in `.worktrees/baseline-v4.2.0`, run the same way.

| check                                                          | merged                    | upstream baseline              |
| -------------------------------------------------------------- | ------------------------- | ------------------------------ |
| `pnpm install --frozen-lockfile`                               | exit 0                    | exit 0                         |
| `pnpm typecheck`                                               | exit 0                    | exit 0                         |
| `pnpm --filter zcode-cli typecheck`                            | 34/34 tasks               | not run                        |
| `pnpm lint`                                                    | 0 errors, 528 warnings    | 0 errors, 525 warnings         |
| `pnpm db:schema:check`                                         | both baselines compatible | compatible                     |
| `pnpm test:architecture`                                       | 61/61                     | 61/61                          |
| `pnpm architecture:check -- --changed`                         | 0 violations              | n/a                            |
| `pnpm docs:stale-phrases:check`, `pnpm test:engineering-tools` | exit 0                    | not run                        |
| CLI turbo build                                                | 25/25                     | 25/25                          |
| core vitest                                                    | 6029 pass / 4 fail        | 6015 pass / 4 fail (same 4)    |
| engineering vitest                                             | 1179 pass / 1 fail        | 1179 pass / 1 fail (same test) |
| adapters vitest                                                | 17 fail in a loaded run   | 22 fail (15 deterministic)     |
| bootstrap vitest                                               | 66 fail in a loaded run   | 74 fail (52 deterministic)     |

- Every adapters/bootstrap failure that appeared only in the merged run was re-run in isolation. All passed except: `v4-native-commands` (fixed above), plus `session-persistence` ×5 and `zcode-protocol` ×1, which fail identically on the upstream baseline when run in isolation.
- The core failures shared with upstream are `io-boundary` (bootstrap endpoint.ts egress), `runtime-memory-drain` (drain timeout), and `tool-contracts` ×2 (Bash adb description drift). The shared engineering failure is `e2eRuntimePaths` (raw /tmp in a pending manual-review test).
- `pnpm verify:pre-push`: every step passed up to `test:engineering:affected`. That step stops with "cannot resolve origin/staging" on a branch with no push target. With `--base ae5dd3cf` it selects all 183 specs and skips by design; the full engineering suite above covers it.
- `pnpm fmt:check` (not a gate): 1557 files on the merged tree vs 1542 on the baseline.

## Non-claims

- Desktop E2E, browser acceptance, and remote/mobile paths were not run.
- The upstream-inherited test failures are not root-caused or fixed.
- The two auto-archivers (upstream `createTaskAutoArchiveScheduler` every 5 minutes and the fork host sweep every hour) were already both running on fork main before this merge. Picking one owner is an open design decision.
- Snapshot build, install, and relaunch status is recorded separately.

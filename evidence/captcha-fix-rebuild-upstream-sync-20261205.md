# Captcha-fix rebuild and upstream sync receipt, 2026-12-05

- Recorded: 2026-12-05 (America/Los_Angeles)
- Agent: Codex (coordination, build, acceptance); three read-only CCR workers (prior-investigation recovery, checkout/build state, promotion trigger path)
- Question: is the Aliyun captcha claim fix deployed in the Preview build, and is there anything upstream to pull before reloading for the weekend GLM-5.4 promotion?
- Answer: the fix was already live in the installed bundle, but from a dirty-tree snapshot; it has now been rebuilt clean from the committed `2371bc2e`. There is nothing to pull: upstream source tops out at v4.0.0, while the shipped production binary is v4.1.2.

## Upstream pull

| surface                          | value                                                                        | newer than our tree?                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `origin/main` (zai-org/ZCode)    | `a4b4445141eb7d3b3e99eada9292775383bfc44e` "chore: sync ZCode source v4.0.0" | no; `git rev-list --count HEAD..origin/main` = 0, and `origin/main` is an ancestor of HEAD |
| tags                             | newest `v4.0.0` -> `a4b44451`                                                | no                                                                                         |
| desktop feed, stable and preview | `version: 4.1.2`, `releaseDate: "2026-11-30T13:28:30.361Z"`                  | **yes, binary only**                                                                       |

`git fetch origin --tags` exited 0 with every ref reported `[up to date]`. The v4.1.2 release notes contain no marketing, promotion, or claim changes, so nothing in 4.1.2 is required for the promotion path.

## Captcha fix deployment

The fix is commit `2371bc2e` "feat(claim): add Aliyun captcha verification for manual plan claim" (14 files, +714/-23), which lives only on `feature/aliyun-manual-claim-captcha`. `main` (`ae5dd3cf`) does not contain it.

| snapshot                                         | gitSha           | app.asar                           | `aliyunCaptcha` / `captchaVerifyParam` / `requestCaptchaVerification` hits |
| ------------------------------------------------ | ---------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `20261127-165517-ae5dd3cf-dirty` (was installed) | `ae5dd3cf-dirty` | 395,651,510 B, 2026-11-27 16:54    | 3 / 8 / 3                                                                  |
| `20261205-022935-2371bc2e` (now installed)       | `2371bc2e`       | 399,001,224 B, 2026-12-05 02:28:12 | 3 / 9 / 3                                                                  |

Both bundles carry the captcha code, so the fix was already deployed; the rebuild replaces a dirty-tree build with a clean, traceable one whose SHA matches the commit exactly.

- `current` -> `packages/20261205-022935-2371bc2e`; `previous-good` -> `packages/20261127-165517-ae5dd3cf-dirty` (rollback point preserved).
- `scripts/smoke-test-zcode-preview.sh --no-launch` exit 0: identity `dev.zcode.app.preview`, version 4.0.0, exe `ZCode Preview`, matches current snapshot, plugin-sandbox outputs present.
- Working tree stayed clean (0 modified) across the build, so the manifest SHA is not `-dirty`.

## Runtime state at handoff

- The running Preview main process PID 96148 started 2026-12-04 18:21:31, before the new `app.asar` (2026-12-05 02:28:12), so the live instance is **STALE**; a reload is required to load `20261205-022935-2371bc2e`.
- Account is authenticated for delivery and claim: `zcodejwttoken` present (383 chars) and `account-provider:coding-plan:account:zai-individual-coding-plan:...:api-key` present in `~/.zcode/v2/credentials.json`.
- The marketing poller is live: `~/.zcode/v2/logs/2026-12-05.log` shows `marketing-touch.query OK` on a 10-minute cadence (00:03, 00:13, ... 02:25).
- What was measured: the client keeps no per-campaign delivery history, so server redelivery is not suppressed by per-campaign history. This does not establish that a redelivered campaign will be shown: local display gates in `marketingTouchController.showPending()` suppress a pending promotion while the controller is disposed, a promotion is already pending, a dialog is open, a claim error is present (`errorAction === "claim_zcode_plan"` with a non-null `error`), or `canOpen()` is false.

## Toolchain repair

The checkout moved to `/Users/kearm/Archives/upstream/ZCode`, so `mise` rejected `mise.toml` as untrusted at the new path. `mise trust` fixed it; `mise exec -- node --version` = v24.14.0 and pnpm 10.33.2. System `node` is v26.14.0, which the build script rejects, so the build must run under `mise exec`.

## Non-claims

- Whether the weekend GLM-5.4 campaign is live, targeted at app_version 4.0.0, or shaped inside the 4.0.0 delivery schema is server-side and was not verified. The client sends `X-ZCode-App-Version: 4.0.0`; a campaign targeted at 4.1.x would never reach this build.
- No live claim was attempted, because that requires a live delivery.
- The v4.1.2 binary was not installed or inspected.
- No unit test covers the captcha claim path (`desktopCaptchaVerification`, `submitRequestVerificationClaim`, `prepareRequestVerificationClaim`); the path is validated only by build, smoke, and bundle content.
- The registered worktree `/Users/kearm/ZCode/.worktrees/cron-selfcleanup-identity` is prunable with a dead gitfile pointer and was left untouched.

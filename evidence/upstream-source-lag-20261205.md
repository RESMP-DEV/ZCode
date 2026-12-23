# Upstream gap record: production binary is ahead of published source

- Recorded: 2026-12-05 (America/Los_Angeles)
- Companion receipt: `evidence/captcha-fix-rebuild-upstream-sync-20261205.md`
- Status: recorded locally. Posting to an upstream channel needs the user's explicit go, per the standing no-upstreaming policy.

## Issue 1: the open-source request-security edition cannot complete a plan claim

The published tree ships a stub, so a client built from it can never claim a Weekend Build pack.

- `packages/shared/src/request-security-edition/verification-policy.ts` `requestVerificationClaimHeaders` returns `{}`.
- `packages/ui/src/request-security-edition/claim.ts` returns an empty proof, so the claim POST carries no `X-Aliyun-Captcha-Verify-Param` and the server rejects it with `captcha verify failed` before any eligibility or stock logic runs.
- Observed three times in retained logs (2026-11-16, 2026-11-20, 2026-11-27).
- Fixed locally in commit `2371bc2e` (genuine Aliyun captcha window in Main, retry-on-rejection), not upstream.

## Issue 2: published source lags the shipped binary

| surface                          | version             | date                                      |
| -------------------------------- | ------------------- | ----------------------------------------- |
| `origin/main` (zai-org/ZCode)    | `a4b44451` = v4.0.0 | source sync 2026-11-23                    |
| newest tag                       | `v4.0.0`            | 2026-11-23                                |
| desktop feed, stable and preview | `4.1.2`             | `releaseDate: "2026-11-30T13:28:30.361Z"` |

There is no 4.1.x commit or tag, so a self-built client cannot reproduce or match production.

## Why it matters for the weekend GLM-5.4 promotion

The inspected installed artifact sends exactly one version signal, `X-ZCode-App-Version: 4.0.0` (`packages/services/src/marketing-touch/marketingTouchService.ts:45`). That value comes from the desktop build's `ZCODE_VERSION` build metadata, so a rebuild can change the header. A changed header alone cannot establish campaign eligibility or compatibility. Whether the weekend campaign is scoped by app version is server-side and unverified.

## Ask

1. Publish the source for each shipped release, or cut a source tag per release, so a self-built distribution can match production.
2. Ship a real request-security implementation in the published tree, or document a sanctioned way for a self-built distribution to complete the plan-claim captcha.

# Weekend GLM-5.4 promotion delivery check, 2026-12-05

- Recorded: 2026-12-05 (America/Los_Angeles)
- Companion receipts: `evidence/captcha-fix-rebuild-upstream-sync-20261205.md`, `evidence/upstream-source-lag-20261205.md`
- Question: the relaunch succeeded, so why is there still no promotion popup, and are we doing something wrong?
- Answer: the relaunch worked and the claim path is deployed. The account holds no weekend-build entitlement, and the community reports the same absence on the newest client. The cause of the missing popup is not established by the two `OK` queries: response parsing can discard a delivery, popup preparation can fail, and local display gates can suppress a pending promotion.

## Relaunch verification

`build/reports/captcha-fix-rebuild-20261205/relaunch.log`:

```
2026-12-05 02:43:44 armed: old_main_pid=96148 grace=45s snapshot=packages/20261205-022935-2371bc2e
2026-12-05 02:44:29 sending SIGTERM to 96148
2026-12-05 02:44:30 old pid alive after termination: 0
2026-12-05 02:44:31 new main pid 78242 lstart='Sat Dec  5 02:44:30 2026'
2026-12-05 02:44:31 verdict: FRESH (running instance started after the installed build)
2026-12-05 02:44:31 current snapshot: packages/20261205-022935-2371bc2e
```

The plist self-removed and the launchd job booted out, so the arming completed exactly as designed. The new instance queried `marketing/touch` at 02:44:33 and 02:45:57, both `OK`.

## Client-side state

- Authenticated: `zcodejwttoken` and `account-provider:coding-plan:account:zai-individual-coding-plan:...:api-key` are present.
- No weekend-build entitlement: `GET /api/v1/zcode-plan/billing/balance?app_version=4.0.0` returns `plans: []`, `balances: []`, `planCount: 0`, `hasActiveStartPlan: false`; `coding-plan-cache.json` marks `builtin:zai-start-plan` `unavailable / coding_plan_not_entitled`.
- Poll cadence is the expected 10 minutes in production.

## 4.1.2 comparison (downloaded and verified, not installed)

`ZCode-4.1.2-mac-arm64.zip` sha512 matched the published manifest exactly. The marketing schema is byte-identical in shape: both bundles carry the same `layout` enum `["","v1"]`, the same `discriminatedUnion("resource_position", [banner, popup])`, and the same `parseMarketingTouchResponse` with `safeParse` plus `rejectedCount`. So a schema-drop is not what separates the two builds; the only client-version difference on the wire is `X-ZCode-App-Version`.

## What the Z.AI Discord community says

Guild `Z.ai` (`1346756824233148527`). Official post in `🎺｜faq` (`1442045587460722768`), message `1578715257797611561`, `2026-12-05T10:10:48Z`:

> "Weekend Bonus: 100M GLM-5.4 Tokens on ZCode ... Claim period: Dec 4, 11:00 UTC - while supplies last ... Usage period: Dec 4, 15:00 - Dec 7, 01:00 UTC ... 1. Update ZCode to the latest version. 2. Open the in-app pop-up and claim your bonus. 3. Switch to the Start Plan provider to use your tokens. One claim per account."

The community performs exactly those three steps; nobody describes an extra URL, API call, or captcha step for this promotion. The dominant report is the same absence we see, including on the newest client:

- `1578401692821749890` `2026-12-04T14:24:48Z` fittweka: "I updated the zcode and restarted it, but there's no pop-up with 100 million."
- `1578395631800549559` `2026-12-04T13:00:43Z` azkacrows1337: "i use the latest version btw, why i didnt get it?"
- `1578422196492046467` `2026-12-04T14:46:17Z` siryadav: "a lot of ppl didt see any banner"
- `1578715880911540245` `2026-12-05T10:13:17Z` zaktmr: "How do I claim the 100m on Zcode? I'm not seeing any pop-ups"
- `1578723250970562645` `2026-12-05T10:42:34Z` thewith3rst0rm: "I didnt get the tokens btw"

Supply is reported as gone, and distribution is dynamic rather than at a fixed time:

- `1578715900495007856` `2026-12-05T10:13:21Z` forsaken11: "because it was claimed yesterday lol, they are a full 1 day late"
- `1578717150829477970` `2026-12-05T10:18:19Z` lactoacid: "they just need to restock the supplies guys"
- `1576983283080626220` `2026-11-30T15:28:33Z` bignavi_x (moderator): "As I understand, it is dynamically distributed, no specific time frame."

No community report ties a captcha to this Dec 4-5 promotion; the captcha failures in the channel are from late October on the previous promotion.

## Conclusion and decision

No client-side claim defect was observed, and the claim path is fixed and deployed. The two `OK` query responses establish only that the client query calls succeeded; they do not establish that the server sent no popup. Without the response bodies and client processing for those queries, the cause of the absence is unknown: a delivery can be discarded by response parsing, popup preparation can fail, or the controller's local display gates can suppress it. The claim window opened Dec 4 11:00 UTC and is capped by supply.

4.1.2 was not installed. Two reasons: the community reports the same absence on 4.1.2, and a normal launch of the official app is unsafe here because it would dispatch seven overdue automations against the shared `~/.zcode` and could migrate the shared database in a way that removing the app afterwards does not revert.

## Non-claims

- Whether any stock remains, or whether this account was ever selected for delivery, is server-side and unverified.
- The 4.1.2 app was extracted and inspected but never launched.
- No live claim was attempted, because no delivery arrived to claim.

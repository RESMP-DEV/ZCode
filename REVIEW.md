<!-- openrabbit:review-template v1 -->
# Review rules for RESMP-DEV/ZCode

## What matters

- One owner per piece of state and one write path; no duplicate state, and no timeout used to hide a synchronization problem.
- UI reaches services through `packages/ui/src/hooks/`, platform operations go through `IPlatformService`, and nothing calls `window.zcode` directly.
- A behavior change updates its spec first and names its E2E, browser acceptance or repeatable runtime scenario.
- Main holds windows, native operations, scheduling and forwarding, never task or session business state.
- `workspaceIdentity?.trim() || workspacePath` is the identity, carried through remote links and never matched by path alone.

## Blocking

- A change that adds a direct `window.zcode` call outside `IPlatformService`.
- A change that adds a UI-to-Repo, Service-to-Runtime implementation or cross-domain implementation import.
- A change that adds a second Agent, Local Host or remote session for the phone path.
- A change that puts task or session business state in the main process.

## Accepted

- Oxlint hook warnings on hooks the change did not touch.
- A new interface that keeps a local-path fallback alongside `workspaceIdentity`.

## Severity calibration

- **critical:** A pairing secret or credential in a log or a renderer bundle.
- **high:** A state-ownership, layering or remote-replay defect; a protocol change without the shared protocol and its runtime validation.
- **medium:** A new or related `react/exhaustive-deps` or `react/rules-of-hooks` diagnostic on a changed hook; a behavior change with no scenario.
- **low:** Comment, naming and organization issues with no behavioral effect.

## Verification

- `pnpm typecheck` and `pnpm lint` pass on the change, with real results in the PR body; existing failures are reported as existing.
- An interaction change runs its E2E; a protocol change runs both the continuous and the replayable path.
- A bug fix states trigger scenario, root-cause evidence, fix mechanism and regression verification in the PR body.

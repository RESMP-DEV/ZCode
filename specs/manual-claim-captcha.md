# 手动领取套餐的人机验证（Aliyun captcha）在自建发行中可用

状态：已实现（2026-11-27；门禁结果见文末）。本文是「营销投放里的 `claim_zcode_plan` 动作为什么在自建发行里需要验证、由谁持有验证窗口、结果如何回到领取请求」的唯一 spec。模型请求的请求安全策略不在本文范围，保持上游桩行为。

## 背景与问题

- 上游把请求安全层做成发行策略桩（`request-security-edition`）：`requestVerificationClaimHeaders` 返回空对象，`prepareRequestVerificationClaim` 返回空证明。服务端 `POST /api/v1/zcode-plan/billing/claim` 要求 `X-Aliyun-Captcha-Verify-Param`，自建 Preview 提交时缺该头，固定失败 `captcha verify failed`（2026-11-16、11-20、11-27 三次留痕）。
- 服务端在公开的 `GET /api/v1/client/configs` 下发 `captcha` 场景配置：`enabled / prefix / region / sceneId / skip_model_request`。本仓库是独立发行，按同一契约补齐：用户在真实验证码里完成校验，不伪造、不绕过，也不从官方二进制移植代码。
- 实测（2026-11-27，Electron 44 沙箱窗口）：该场景为无痕验证（服务端返回 `CaptchaType: TRACELESS`），SDK 在触发后直接给出 `captchaVerifyParam`，不出现滑块；只有服务端校验不通过时才进入二次验证（SDK 重新初始化后呈现交互式验证码）。用该参数请求领取接口（故意传不存在的 plan）返回 `1001 target not found` 而不是 `captcha verify failed`，证明服务端接受了这条校验链路。

## 产品规则

- 配置来源唯一：`codingPlanSubscriptionService.getRequestVerificationConfig()`，只读取 `configs.captcha`；缺失、结构不合法或 `enabled !== true` 时返回 `null`。
- 配置为 `null`：`prepareRequestVerificationClaim` 返回 `{}`，请求不带验证头，由服务端裁决（与上游行为一致）。
- 配置有效：打开验证窗口取本轮参数，返回 `{ captchaVerifyParam, captchaRegion }`，请求头为 `X-Aliyun-Captcha-Verify-Param` 与 `X-Aliyun-Captcha-Verify-Region`。用户关闭验证窗口返回 `undefined`，领取按取消处理，不发请求。
- 服务端驳回验证（ApiError 文本 `captcha verify failed`）：把「未通过」交还 SDK，重新初始化并取下一轮参数后重试，最多 3 轮；仍被驳回则按原失败返回（保留服务端 `code` / `message`，异常原样抛出）。其余失败码不走重试。
- 验证窗口由 Main 持有，同一时刻最多一个，并以发起请求的 renderer `webContents.id` 为 owner：只有 owner 可以 report / close；不同 renderer 在已有验证窗口时发起新请求会被拒绝（`captcha_verification_busy`），不得复用或抢占已有窗口，也不得把已有 waiter 结算为取消。同一 owner 的重试通过无参数 `requestCaptchaVerification()` 复用窗口。
- 验证窗口在页面就绪、SDK 初始化、等待参数或驳回重试期间被用户关闭时，一律按取消返回 `null`；只有真实的页面加载 / SDK 初始化失败才抛错。
- 父窗口为发起请求的窗口，modal。页面是写入私有临时目录的 `file://` 页面：`sandbox` + `contextIsolation`、无 Node、独立内存 session、拒绝全部权限请求与下载；CSP 只放行阿里云验证码实际访问的来源（脚本 `o/g/x.alicdn.com`，样式 `g/x.alicdn.com`，其余仅 https 与 data/blob 图片）。临时目录在窗口关闭、页面创建/加载失败时删除；窗口在 `mkdtemp` 完成前被关闭时，后续异步步骤必须复查窗口状态并删除刚创建的目录。
- 验证码 session 使用固定内存分区，窗口关闭后与下次加载前清理存储，避免每次领取累积新的 Session；页面消息在 waiter 安装前到达时缓存，安装 waiter 时优先投递。
- 页面只通过「导航到保留地址」向 Main 传消息（`ready` / `param` / `error`），Main 用 `will-navigate` 拦截并 `preventDefault`，参数不出本机；Main 用 `executeJavaScript` 下发 `trigger` 与 `settle`。保留地址使用 `.invalid` 顶级域，拦截失效时也不会发出请求。
- Renderer 只经 `IPlatformService` 的可选方法发起、回传、关闭（`requestCaptchaVerification` / `reportCaptchaVerification` / `closeCaptchaVerification`），不直接访问 `window.zcode`；Web 与远端平台没有这些方法，领取退回无验证头提交。
- SDK 要求「加载验证码 JS」与「发起验证」间隔大于 2 秒：页面就绪后 Main 等待 2.5 秒再触发；每轮驳回后同样等待再触发。
- 领取提交成功后先 `platform.reportCaptchaVerification(true)` 再关闭窗口；提交阶段的取消（signal abort / controller lifetime 结束）在整个提交与重试验证期间保持 abort 监听，关闭当前 owner 的验证窗口。

## 所有者与事件顺序

```
用户点击领取
  → marketingTouchController.execute(action, lifetime.signal)        [pending, phase=verifying]
  → prepareRequestVerificationClaim
      → 配置有效且需要验证：phase=verifying（打开窗口前）
      → getRequestVerificationConfig()                               配置所有者：服务端 / client-configs 快照
      → null：返回 {} → claimManualPlan 不带验证头
      → 有效：platform.requestCaptchaVerification({sceneId, prefix, region, language})
          Main：写临时页 → 建 modal 窗口 → 页面加载 SDK → 导航 ready（拦截）
          Main：等 2.5s → executeJavaScript trigger → SDK captchaVerifyCallback(param)
          页面：导航 param（拦截）→ Main 解析 → invoke 返回 { captchaVerifyParam }；窗口保留
      → 返回 { captchaVerifyParam, captchaRegion }
  → submitRequestVerificationClaim(service, { planId }, proof, signal)
      → claimManualPlan({ ...request, ...proof })                    [phase=submitting]
      → 成功：platform.reportCaptchaVerification(true) → 窗口关闭 → 返回结果
      → 验证被驳回：platform.reportCaptchaVerification(false) → SDK 重新初始化
                     → platform.requestCaptchaVerification() 取下一轮（可能出现交互式验证码）
                     → 重试，最多 3 轮
                     → 重试窗口被用户关闭：返回取消（不是服务端失败）
      → 最终仍被驳回：按原结果返回或原异常抛出（保留服务端 code/message）
      → 其余结果：关闭窗口 → 返回
取消：signal abort 或 controller lifetime 结束 → platform.closeCaptchaVerification()（仅当前 owner）→ 挂起的 invoke 以 null 结束
```

## 验收场景

1. 服务端未下发 captcha 配置（或 `enabled` 为 false）：领取请求不带验证头，行为与上游一致。
2. 下发有效配置且服务端接受校验：请求头带 `X-Aliyun-Captcha-Verify-Param` 与 `-Region`，服务端不再返回 `captcha verify failed`。
3. 用户在取到参数前关闭验证窗口：领取按取消处理，不发请求，无悬挂 invoke。
4. 验证进行中关闭领取弹窗：验证窗口随之关闭。
5. 服务端驳回校验：最多重试 3 轮，每轮参数来自重新初始化后的 SDK；最终失败按原错误码返回。
6. 两个 renderer 同时请求验证：第一个请求保持原 waiter；第二个请求被拒绝，不改变第一个请求的窗口、语言或场景参数。
7. 窗口在页面就绪前被关闭：按取消返回，不抛页面加载失败；真实页面加载 / SDK 初始化失败仍抛错。
8. 重试验证窗口被用户关闭：按取消处理，不返回伪造的失败结果；最终服务端驳回保留原 `code` / `message`。
9. 提交成功：先回传 `reportCaptchaVerification(true)`，再关闭窗口并返回成功结果。
10. 提交或重试验证期间 signal abort：关闭当前 owner 的验证窗口，挂起的 invoke 以 null 结束。
11. 可重复运行时场景：Preview 打开含 `claim_zcode_plan` 动作的投放 → 点击领取 → 验证窗口出现 → 完成/关闭；对照 `~/.zcode/v2/logs` 中 `claimManualPlan` 的 RPC 结果与服务端返回码。

## 门禁结果（2026-11-27）

- `pnpm typecheck` 通过（0 error）。`pnpm lint` 0 error、540 warning；本次改动文件中只有 `MarketingTouchProvider.tsx` 依赖数组的 3 条既有 `react/exhaustive-deps` 告警（行 315、319，本次 diff 未触及），新增的 `RequestSecurityHost.tsx` 无 Hooks 诊断。改动文件 `oxfmt --check` 通过。`pnpm architecture:check --changed` 0 违规（四个文件按精确路径准入，见 `architecture-policy.yaml` 的 `fork-manual-claim-captcha-unmanaged-files`）。
- 桌面 renderer 工程（`tsconfig.renderer.json`）不在 `pnpm typecheck` 的构建列表内，整库构建在未改动行上同样报 `Window.zcode` 缺失；`desktopPlatform.ts` 的三处适配只按桥接类型人工核对，未经编译器验证。preload 工程单独 `tsc --noEmit` 通过。
- 独立运行时验证（仓库自带 Electron 加载真实编译后的 Main 模块）：非法 sceneId 与未知语言码被拒绝（`invalid_captcha_request`）；合法请求约 3 秒取得 1770 字符的 `captchaVerifyParam`，用它请求领取接口并故意传不存在的 plan，服务端返回 `1001 target not found` 而非 `captcha verify failed`（两次）；回传「未通过」后同一窗口约 2.5 秒给出新的不同参数；回传「通过」后窗口关闭、后续取参数返回 null；临时页面目录已清除。
- 快照内验证（`20261127-165517-ae5dd3cf-dirty`）：以隔离身份启动已安装的 Preview，经调试协议在真实 renderer 中调用 `window.zcode.requestCaptchaVerification`，约 2.9 秒返回 2166 字符的参数，`reportCaptchaVerification(true)` 与 `closeCaptchaVerification()` 无异常。
- 未验证：投放弹窗内点击「领取」的完整界面链路（需要线上投放）；服务端真实驳回后 SDK 是否呈现交互式验证码。

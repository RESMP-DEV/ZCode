import type { ICodingPlanSubscriptionService } from "@zcode/services";
import type {
  IPlatformService,
  ManualClaimPlanClaimRequest,
  ManualClaimPlanClaimResult,
  RequestVerificationCaptchaConfig,
  RequestVerificationProof,
} from "@zcode/shared";

/**
 * 领取前的人机验证（specs/manual-claim-captcha.md）。服务端在 client/configs 下发验证码场景时，
 * 由 Main 的验证窗口取得用户完成校验后的参数；未下发时按无验证头提交，由服务端裁决。
 */
// 服务端驳回验证码时 ApiError 的稳定文案；其余失败码不走二次验证。
const CAPTCHA_REJECTED_MESSAGE = "captcha verify failed";
// 含首轮在内的最大提交轮数。
const MAX_CAPTCHA_ROUNDS = 3;
const DEFAULT_CAPTCHA_LANGUAGE = "en";

let reporter: IPlatformService | null = null;
let captchaLanguage = DEFAULT_CAPTCHA_LANGUAGE;

/** 由 Root 注入平台服务；验证窗口能力是可选方法，Web 与远端平台没有。 */
export function setRequestSecurityReporter(next: IPlatformService | null): void {
  reporter = next;
}

/** 阿里云验证码支持的语言码（cn / tw / en），由界面语言换算后注入。 */
export function setRequestVerificationLanguage(language: string): void {
  captchaLanguage = language || DEFAULT_CAPTCHA_LANGUAGE;
}

export function useRequestVerificationPrewarm(_visible: boolean): void {}

function isCaptchaRejection(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const message = (value as { message?: unknown }).message;
  return typeof message === "string" && message.trim().toLowerCase() === CAPTCHA_REJECTED_MESSAGE;
}

export async function prepareRequestVerificationClaim(
  service: ICodingPlanSubscriptionService,
  signal: AbortSignal,
  onVerifying: () => void,
): Promise<RequestVerificationProof | undefined> {
  signal.throwIfAborted();
  let captcha: RequestVerificationCaptchaConfig | null = null;
  try {
    captcha = (await service.getRequestVerificationConfig())?.captcha ?? null;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
  // 配置读取期间 controller 可能已经 dispose；不能在 abort 后继续打开验证窗口。
  signal.throwIfAborted();
  const platform = reporter;
  // 服务端未要求验证，或当前平台没有验证窗口能力：按无验证头提交，由服务端裁决。
  if (!captcha || !platform?.requestCaptchaVerification) return {};
  onVerifying();
  const onAbort = () => platform.closeCaptchaVerification?.();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await platform.requestCaptchaVerification({
      sceneId: captcha.sceneId,
      prefix: captcha.prefix,
      region: captcha.region,
      language: captchaLanguage,
    });
    signal.throwIfAborted();
    // null 表示用户关闭了验证窗口。取到参数后窗口保留到提交结束，由 submitRequestVerificationClaim 关闭。
    return result?.captchaVerifyParam
      ? { captchaVerifyParam: result.captchaVerifyParam, captchaRegion: captcha.region }
      : undefined;
  } catch (error) {
    platform.closeCaptchaVerification?.();
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * 带验证证明提交领取。服务端驳回验证码时，把「未通过」交还 SDK 重新初始化并取下一轮参数后重试
 * （此时可能出现需要用户完成的交互式验证码）；其余结果原样返回，异常原样抛出。
 * 返回 undefined 仅表示用户在重试验证窗口关闭了验证（取消），与服务端失败结果区分。
 */
export async function submitRequestVerificationClaim(
  service: ICodingPlanSubscriptionService,
  request: Omit<ManualClaimPlanClaimRequest, keyof RequestVerificationProof>,
  proof: RequestVerificationProof,
  signal: AbortSignal,
): Promise<ManualClaimPlanClaimResult | undefined> {
  signal.throwIfAborted();
  const platform = reporter;
  let current: RequestVerificationProof = proof;
  // 整个提交过程（含驳回后的重试验证）都要响应取消：关闭当前 owner 的验证窗口，
  // 让挂起的 requestCaptchaVerification 以 null 结束。
  const onAbort = () => platform?.closeCaptchaVerification?.();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (let round = 1; ; round += 1) {
      let result: ManualClaimPlanClaimResult | null = null;
      let thrown: unknown = undefined;
      try {
        result = await service.claimManualPlan({ ...request, ...current });
      } catch (error) {
        thrown = error;
      }
      signal.throwIfAborted();
      const rejected =
        thrown !== undefined
          ? isCaptchaRejection(thrown)
          : result !== null && !result.success && isCaptchaRejection(result);
      if (!rejected) {
        // 先处理已经确定的结果/异常，再考虑取消：领取可能已在服务端生效，
        // 不能因 await 期间 signal 被 abort 而把成功结果或真实业务错误换成 AbortError。
        if (thrown !== undefined) throw thrown;
        if (!result) throw new Error("manual_claim_result_missing");
        // 成功分支也必须把「通过」交还 SDK，完成验证确认；窗口随后由 finally 关闭。
        if (result.success) await platform?.reportCaptchaVerification?.(true);
        return result;
      }
      if (round >= MAX_CAPTCHA_ROUNDS || !platform?.requestCaptchaVerification) {
        // 最终驳回按原结果返回/原异常抛出，保留服务端 code/message；不伪造业务码。
        if (thrown !== undefined) throw thrown;
        if (!result) throw new Error("manual_claim_result_missing");
        return result;
      }
      // 只有在还要发起下一轮验证/领取前才检查取消；已确定的结果/异常已在上面处理。
      signal.throwIfAborted();
      await platform.reportCaptchaVerification?.(false);
      const next = await platform.requestCaptchaVerification();
      signal.throwIfAborted();
      if (!next?.captchaVerifyParam) {
        // 用户关闭重试验证窗口：与服务器驳回区分，按取消处理。
        return undefined;
      }
      current = {
        captchaVerifyParam: next.captchaVerifyParam,
        captchaRegion: current.captchaRegion,
      };
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    platform?.closeCaptchaVerification?.();
  }
}

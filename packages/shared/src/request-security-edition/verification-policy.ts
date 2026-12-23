/** 服务端在 client/configs 下发的阿里云验证码场景；本发行只用它完成领取前的人机验证。 */
export interface RequestVerificationCaptchaConfig {
  sceneId: string;
  prefix: string;
  region: string;
}
export type RequestVerificationConfig = Readonly<{ captcha: RequestVerificationCaptchaConfig }>;
/**
 * 领取请求携带的验证证明。字段全部可选：服务端未要求验证时调用方传空对象，
 * 与 `ManualClaimPlanClaimRequest extends RequestVerificationProof` 的既有契约保持兼容。
 */
export interface RequestVerificationProof {
  captchaVerifyParam?: string;
  captchaRegion?: string;
}
export type RequestVerificationClientConfig = Readonly<{ captcha?: unknown }>;
/** Renderer → Main：打开验证码窗口所需的最小参数；language 为阿里云验证码支持的语言码。 */
export interface RequestVerificationCaptchaRequest extends RequestVerificationCaptchaConfig {
  language: string;
}
/** Main → Renderer：用户完成一轮验证后取得的参数。 */
export interface RequestVerificationCaptchaResult {
  captchaVerifyParam: string;
}
const CAPTCHA_VERIFY_PARAM_HEADER = "X-Aliyun-Captcha-Verify-Param";
const CAPTCHA_VERIFY_REGION_HEADER = "X-Aliyun-Captcha-Verify-Region";
const CAPTCHA_HEADER_NAMES = [
  CAPTCHA_VERIFY_PARAM_HEADER.toLowerCase(),
  CAPTCHA_VERIFY_REGION_HEADER.toLowerCase(),
];
export const requestVerificationReasons = ["model-request"] as const;
export type RequestVerificationReason = (typeof requestVerificationReasons)[number];
export const requestVerificationTimeoutMessage =
  "Provider runtime headers request timed out. Please send your message again.";
export const REQUEST_VERIFICATION_REQUIRED = "request_verification_unavailable";
export function readRequestVerificationConfig(
  configs: RequestVerificationClientConfig | null | undefined,
): RequestVerificationConfig | null {
  const captcha = configs?.captcha;
  if (!captcha || typeof captcha !== "object" || Array.isArray(captcha)) return null;
  const record = captcha as Record<string, unknown>;
  // 修复依据：enabled 缺省按未开启处理，客户端不得在服务端未要求验证时自行附加验证头。
  if (record.enabled !== true) return null;
  // 场景参数会被写进验证码页面，只接受短的安全字符，避免把任意文本带入 HTML。
  const sceneId = readCaptchaToken(record.sceneId);
  const prefix = readCaptchaToken(record.prefix);
  const region = readCaptchaToken(record.region);
  if (!sceneId || !prefix || !region) return null;
  return { captcha: { sceneId, prefix, region } };
}
export function readValidatedRequestVerificationConfig(
  configs: RequestVerificationClientConfig | null | undefined,
): RequestVerificationConfig | null {
  return readRequestVerificationConfig(configs);
}
function readCaptchaToken(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
}
export function requestVerificationClaimHeaders(
  proof: RequestVerificationProof,
): Record<string, string> {
  // 证明字段与服务端领取接口约定的请求头一一对应；没有参数时不带任何验证头。
  const captchaVerifyParam = proof.captchaVerifyParam?.trim();
  if (!captchaVerifyParam) return {};
  return {
    [CAPTCHA_VERIFY_PARAM_HEADER]: captchaVerifyParam,
    ...(proof.captchaRegion ? { [CAPTCHA_VERIFY_REGION_HEADER]: proof.captchaRegion } : {}),
  };
}
export function withoutRequestVerificationHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const result = { ...headers };
  // 验证参数只属于发起它的那一次领取请求，不得从供应商静态配置透传到模型请求。
  for (const name of Object.keys(result)) {
    if (CAPTCHA_HEADER_NAMES.includes(name.toLowerCase())) delete result[name];
  }
  return result;
}
export function allowRequestVerificationHeaders(
  _headers: Record<string, string>,
): Record<string, string> {
  return {};
}
export function requiresRequestVerification(
  _access: { mode: string } | undefined,
  _config?: RequestVerificationConfig | null,
): boolean {
  return false;
}
export function isRequestVerificationMessage(_message: string): boolean {
  return false;
}
export function summarizeRequestVerificationHeaders(
  _headers: Record<string, string>,
): Record<string, unknown> {
  return {};
}
export function requestVerificationDiagnostics(
  _input: Record<string, unknown>,
): Record<string, unknown> {
  return {};
}

export const requestVerificationInteractionAvailable = false;

import { useEffect } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { setRequestSecurityReporter, setRequestVerificationLanguage } from "./claim.js";

/** 只传 SDK 文档列出的语言码；其余语言回落英文，避免验证码初始化报 languageError。 */
function resolveCaptchaLanguage(locale: string): string {
  if (locale === "zh-CN") return "cn";
  if (locale === "zh-TW" || locale === "zh-HK") return "tw";
  return "en";
}

/**
 * 把平台服务与界面语言交给领取前的人机验证流程（specs/manual-claim-captcha.md）。
 * 自身不渲染任何内容；验证窗口由 Main 持有。
 */
export function RequestSecurityHost(): null {
  const platform = useOptionalPlatform();
  const { locale } = useZCodeIntl();
  const language = resolveCaptchaLanguage(locale);
  useEffect(() => {
    setRequestSecurityReporter(platform);
    setRequestVerificationLanguage(language);
    return () => setRequestSecurityReporter(null);
  }, [platform, language]);
  return null;
}

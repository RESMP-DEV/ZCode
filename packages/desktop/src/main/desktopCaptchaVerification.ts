import { BrowserWindow, session } from "electron";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequestVerificationCaptchaRequest } from "@zcode/shared";

/**
 * 人机验证窗口（领取套餐前的阿里云验证码），见 specs/manual-claim-captcha.md。
 * Main 是验证窗口与页面消息的唯一所有者：Renderer 只拿到「本轮参数」，不接触页面与 SDK。
 */
// 保留地址只用于 will-navigate 拦截；.invalid 顶级域保证拦截失效时也不会发出请求。
const MESSAGE_ORIGIN = "https://zcode-captcha.invalid";
const SDK_URL = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
/** 固定内存分区：同一进程复用 Session，窗口关闭后清理存储，避免每次领取累积新 Session。 */
const CAPTCHA_SESSION_PARTITION = "zcode-captcha";
/** 用户关闭窗口时 ready 的拒绝原因；与真实页面加载/SDK 初始化失败区分。 */
const CAPTCHA_WINDOW_CLOSED = "captcha_window_closed";
/** SDK 要求「加载验证码 JS」到「发起验证」间隔大于 2 秒；驳回后重新初始化同样遵守。 */
const TRIGGER_INTERVAL_MS = 2_500;
/** 首次触发后没有回调时的重试间隔与次数上限。 */
const TRIGGER_RETRY_MS = 4_000;
const MAX_TRIGGER_ATTEMPTS = 3;
const READY_TIMEOUT_MS = 20_000;
/** 等待一轮验证参数的上限；超过后视为取消并关闭窗口。二次验证可能需要用户完成滑块，故取较宽的值。 */
const PARAM_TIMEOUT_MS = 180_000;
const CAPTCHA_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// 只传 SDK 文档列出的语言码，其余语言回落英文，避免触发 SDK 的 languageError。
const CAPTCHA_LANGUAGES = new Set(["cn", "tw", "en"]);
const CAPTCHA_TITLES: Record<string, string> = {
  cn: "请完成安全验证",
  tw: "請完成安全驗證",
  en: "Security verification",
};

/** 验证窗口控制器：Renderer 经平台频道调用，同一时刻只持有一个窗口。 */
interface CaptchaVerificationController {
  /** 打开（或复用）验证窗口并取回本轮参数；用户关闭窗口时返回 null。 */
  requestCaptchaParam(
    ownerId: number,
    request: RequestVerificationCaptchaRequest | undefined,
    parent: BrowserWindow | null,
  ): Promise<{ captchaVerifyParam: string } | null>;
  /** 回传服务端校验结果：通过则关窗，未通过则 SDK 重新初始化等待二次验证。 */
  reportCaptchaVerification(ownerId: number, accepted: boolean): Promise<void>;
  closeCaptchaVerification(ownerId: number): void;
}

interface ActiveCaptcha {
  win: BrowserWindow;
  /** 发起验证的 renderer webContents.id；report/close 只允许该 owner 操作。 */
  ownerId: number;
  pageDir: string;
  ready: Promise<void>;
  paramWaiter: ((result: { captchaVerifyParam: string } | null) => void) | null;
  /** waiter 安装前页面已送出的参数；安装 waiter 时优先投递，避免消息丢失。 */
  pendingParam: string | null;
  /** 下一次触发不得早于该时刻（SDK 的间隔要求）。 */
  triggerNotBefore: number;
}

type CaptchaPageMessage =
  | { kind: "ready" }
  | { kind: "error"; data: string }
  | { kind: "param"; data: string };

function readCaptchaToken(value: unknown): string | null {
  return typeof value === "string" && CAPTCHA_TOKEN_PATTERN.test(value) ? value : null;
}

/** 校验 Renderer 传入的场景参数；undefined 表示复用已打开的窗口。 */
export function parseCaptchaVerificationRequest(
  raw: unknown,
): RequestVerificationCaptchaRequest | undefined {
  if (raw === undefined || raw === null) return undefined;
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const sceneId = readCaptchaToken(record.sceneId);
  const prefix = readCaptchaToken(record.prefix);
  const region = readCaptchaToken(record.region);
  const language = readCaptchaToken(record.language);
  if (!sceneId || !prefix || !region || !language || !CAPTCHA_LANGUAGES.has(language)) {
    throw new Error("invalid_captcha_request");
  }
  return { sceneId, prefix, region, language };
}

function parseCaptchaPageMessage(url: string): CaptchaPageMessage | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== MESSAGE_ORIGIN || parsed.pathname !== "/msg") return null;
  const data = parsed.searchParams.get("data") ?? "";
  if (parsed.searchParams.get("kind") === "ready") return { kind: "ready" };
  if (parsed.searchParams.get("kind") === "error") return { kind: "error", data };
  if (parsed.searchParams.get("kind") === "param" && data) return { kind: "param", data };
  return null;
}

/** 验证码页面：CSP 只放行 SDK 实测访问的来源；场景参数已按安全字符校验后才写入。 */
function buildCaptchaPageHtml(request: RequestVerificationCaptchaRequest): string {
  const title = CAPTCHA_TITLES[request.language] ?? CAPTCHA_TITLES.en!;
  const config = JSON.stringify({ region: request.region, prefix: request.prefix });
  const sceneId = JSON.stringify(request.sceneId);
  const region = JSON.stringify(request.region);
  const prefix = JSON.stringify(request.prefix);
  const language = JSON.stringify(request.language);
  const messageOrigin = JSON.stringify(MESSAGE_ORIGIN);
  return `<!doctype html>
<html lang="${request.language}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://o.alicdn.com https://g.alicdn.com https://x.alicdn.com 'unsafe-inline' 'unsafe-eval'; style-src https://g.alicdn.com https://x.alicdn.com 'unsafe-inline'; img-src data: blob: https:; font-src data: https:; frame-src https:; connect-src https: data: blob:; base-uri 'none'; form-action 'none'">
<title>${title}</title>
<style>html,body{margin:0;min-height:100%;background:#fff;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1f2329}body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px 16px}h1{margin:0;font-size:15px;font-weight:600}#captcha-element{width:320px;min-height:48px}#captcha-button{display:none}</style>
<script>window.AliyunCaptchaConfig = ${config};</script>
<script src="${SDK_URL}"></script>
</head><body>
<h1>${title}</h1>
<div id="captcha-element"></div><button id="captcha-button" type="button"></button>
<script>
(function () {
  "use strict";
  var settle = null;
  function post(kind, data) {
    location.href = ${messageOrigin} + "/msg?kind=" + kind + "&data=" + encodeURIComponent(data || "");
  }
  window.__zcodeCaptcha = {
    trigger: function () { document.getElementById("captcha-button").click(); },
    settle: function (ok) { var done = settle; settle = null; if (!done) return false; done(Boolean(ok)); return true; }
  };
  try {
    initAliyunCaptcha({
      SceneId: ${sceneId}, region: ${region}, prefix: ${prefix}, mode: "embed",
      element: "#captcha-element", button: "#captcha-button",
      immediate: true, showErrorTip: false, language: ${language},
      slideStyle: { width: 320, height: 40 },
      captchaVerifyCallback: function (captchaVerifyParam) {
        post("param", captchaVerifyParam);
        return new Promise(function (resolve) {
          settle = function (accepted) { resolve({ captchaResult: accepted, bizResult: accepted }); };
        });
      },
      onBizResultCallback: function () {},
      getInstance: function () {}
    });
    post("ready");
  } catch (error) {
    post("error", String((error && error.message) || error));
  }
})();
</script>
</body></html>`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createCaptchaVerificationController(options: {
  logger: { warn(tag: string, fields: Record<string, unknown>): void };
}): CaptchaVerificationController {
  let active: ActiveCaptcha | null = null;
  let captchaSession: ReturnType<typeof session.fromPartition> | null = null;
  let storageClear: Promise<void> = Promise.resolve();
  // 同一时刻只允许一个在途的参数请求：忙检查是同步的，而后续有 await，
  // 没有这个句柄时第二个调用会穿过检查并覆盖第一个 waiter。同一 owner 的
  // 重复请求共享它在途的结果，而不是抛错，因为渲染层对任何错误都会关闭
  // 验证窗口，那会把第一个在途请求按取消打断。
  let paramInFlight: Promise<{ captchaVerifyParam: string } | null> | null = null;

  const getCaptchaSession = (): ReturnType<typeof session.fromPartition> => {
    if (captchaSession) return captchaSession;
    captchaSession = session.fromPartition(CAPTCHA_SESSION_PARTITION);
    captchaSession.setPermissionRequestHandler(() => false);
    captchaSession.setPermissionCheckHandler(() => false);
    captchaSession.setDevicePermissionHandler(() => false);
    captchaSession.on("will-download", (event) => event.preventDefault());
    return captchaSession;
  };

  /** 串行清理固定分区的 Cookie/存储：上一个窗口的 closed 清理不能与下一个窗口的加载并发。 */
  const clearCaptchaStorage = (): Promise<void> => {
    storageClear = storageClear.then(() => getCaptchaSession().clearStorageData()).catch(() => {});
    return storageClear;
  };

  /** 删除验证码页面目录；重复调用安全，失败只记录日志，不阻断窗口收尾。 */
  const cleanupPageDir = (state: ActiveCaptcha): void => {
    if (!state.pageDir) return;
    const pageDir = state.pageDir;
    state.pageDir = "";
    try {
      // 同步删除：验证窗口可能是进程的最后一个窗口，关闭后进程随即退出，异步删除不保证完成。
      rmSync(pageDir, { recursive: true, force: true });
    } catch (error) {
      options.logger.warn("[captcha-verification] 验证码页面目录清理失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const closeActive = (ownerId: number): void => {
    if (active && active.ownerId === ownerId && !active.win.isDestroyed()) active.win.close();
  };

  const open = (
    ownerId: number,
    request: RequestVerificationCaptchaRequest,
    parent: BrowserWindow | null,
  ): ActiveCaptcha => {
    // 固定内存分区不进入应用默认 session；窗口关闭/下次加载前清理存储，保持验证码隔离。
    const captchaSession = getCaptchaSession();
    const title = CAPTCHA_TITLES[request.language] ?? CAPTCHA_TITLES.en!;
    const win = new BrowserWindow({
      width: 440,
      height: 360,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      autoHideMenuBar: true,
      title,
      ...(parent ? { parent, modal: true } : {}),
      webPreferences: {
        session: captchaSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false,
        safeDialogs: true,
      },
    });
    let resolveReady: () => void = () => {};
    let rejectReady: (error: Error) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    ready.catch(() => {});
    const readyTimer = setTimeout(
      () => rejectReady(new Error("captcha_page_unavailable")),
      READY_TIMEOUT_MS,
    );
    const finishReady = (error?: Error): void => {
      clearTimeout(readyTimer);
      if (error) rejectReady(error);
      else resolveReady();
    };
    const state: ActiveCaptcha = {
      win,
      ownerId,
      pageDir: "",
      ready,
      paramWaiter: null,
      pendingParam: null,
      triggerNotBefore: 0,
    };
    const onParentClosed = (): void => closeActive(ownerId);

    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-attach-webview", (event) => event.preventDefault());
    win.webContents.on("will-redirect", (event) => event.preventDefault());
    win.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) finishReady(new Error("captcha_page_load_failed"));
    });
    win.webContents.on("will-navigate", (event, url) => {
      // 页面只允许向保留地址「导航」来传消息，由这里拦截，永远不会真正离开本机。
      event.preventDefault();
      const message = parseCaptchaPageMessage(url);
      if (!message) return;
      // SDK 要求「加载验证码 JS」与「发起验证」间隔大于 2 秒，间隔从页面就绪时起算。
      if (message.kind === "ready") {
        state.triggerNotBefore = Date.now() + TRIGGER_INTERVAL_MS;
        finishReady();
      } else if (message.kind === "error") finishReady(new Error("captcha_init_failed"));
      else {
        const waiter = state.paramWaiter;
        state.paramWaiter = null;
        if (waiter) {
          state.pendingParam = null;
          waiter({ captchaVerifyParam: message.data });
        } else {
          // SDK 可能在 waiter 安装前（2.5s 预等待、驳回后重新初始化）送出参数：缓存而不是丢弃。
          state.pendingParam = message.data;
        }
      }
    });
    win.on("closed", () => {
      if (parent) parent.removeListener("closed", onParentClosed);
      // 窗口先于就绪关闭时也要结束等待，避免取参数的调用悬挂。
      finishReady(new Error(CAPTCHA_WINDOW_CLOSED));
      cleanupPageDir(state);
      state.pendingParam = null;
      const waiter = state.paramWaiter;
      state.paramWaiter = null;
      waiter?.(null);
      if (active === state) active = null;
      void clearCaptchaStorage();
    });
    if (parent) parent.once("closed", onParentClosed);
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) win.show();
    });
    active = state;
    void (async () => {
      const pageDir = await mkdtemp(join(tmpdir(), "zcode-captcha-"));
      state.pageDir = pageDir;
      // 窗口可能在 mkdtemp 完成前被用户/父窗口关闭；closed 清理此时看不到目录，必须在这里补删。
      if (win.isDestroyed() || active !== state) {
        cleanupPageDir(state);
        return;
      }
      await writeFile(join(pageDir, "index.html"), buildCaptchaPageHtml(request), {
        mode: 0o600,
      });
      if (win.isDestroyed() || active !== state) {
        cleanupPageDir(state);
        return;
      }
      await clearCaptchaStorage();
      if (win.isDestroyed() || active !== state) {
        cleanupPageDir(state);
        return;
      }
      await win.loadFile(join(pageDir, "index.html"));
    })().catch((error: unknown) => {
      options.logger.warn("[captcha-verification] 验证码页面加载失败", {
        error: error instanceof Error ? error.message : String(error),
      });
      cleanupPageDir(state);
      finishReady(new Error("captcha_page_load_failed"));
      if (!win.isDestroyed()) win.close();
    });
    return state;
  };

  return {
    async requestCaptchaParam(ownerId, request, parent) {
      if (active && active.win.isDestroyed()) active = null;
      if (active) {
        // 一个验证窗口只属于发起它的 renderer；不同 owner 不得抢占，也不得把已有 waiter 结算为取消。
        if (active.ownerId !== ownerId) throw new Error("captcha_verification_busy");
        // 传入完整 request 表示新开一轮验证；已有窗口不能静默忽略新的 language/scene。
        if (request !== undefined) throw new Error("captcha_verification_busy");
      }
      if (paramInFlight) {
        // 同一 owner 的重复取参数请求复用在途结果；新开一轮或别的 owner 仍然忙。
        // 这个分支必须先于 paramWaiter 忙检查：waiter 装好后仍在途，重复请求
        // 必须共享结果，否则渲染层会把 busy 当成取消并关闭窗口。
        if (request !== undefined || !active || active.ownerId !== ownerId) {
          throw new Error("captcha_verification_busy");
        }
        return paramInFlight;
      }
      if (active?.paramWaiter) throw new Error("captcha_verification_busy");
      const run = async (): Promise<{ captchaVerifyParam: string } | null> => {
        // IPC 入口已校验过一次；这里再校验是因为场景参数会被写进验证码页面，不能依赖调用方。
        const current =
          active ??
          (request ? open(ownerId, parseCaptchaVerificationRequest(request)!, parent) : null);
        if (!current) return null;
        try {
          await current.ready;
        } catch (error) {
          if (isWindowClosedError(error)) {
            if (!current.win.isDestroyed()) current.win.close();
            return null;
          }
          if (!current.win.isDestroyed()) current.win.close();
          throw error;
        }
        const wait = current.triggerNotBefore - Date.now();
        if (wait > 0) await delay(wait);
        if (active !== current || current.win.isDestroyed()) return null;
        if (current.pendingParam) {
          const captchaVerifyParam = current.pendingParam;
          current.pendingParam = null;
          return { captchaVerifyParam };
        }
        current.triggerNotBefore = Date.now() + TRIGGER_INTERVAL_MS;
        try {
          await current.win.webContents.executeJavaScript("window.__zcodeCaptcha.trigger()", true);
        } catch (error) {
          if (active !== current || current.win.isDestroyed()) return null;
          if (!current.win.isDestroyed()) current.win.close();
          throw error;
        }
        if (active !== current || current.win.isDestroyed()) return null;
        if (current.pendingParam) {
          const captchaVerifyParam = current.pendingParam;
          current.pendingParam = null;
          return { captchaVerifyParam };
        }
        // await 使 finally 在 waiter 结算后才清除在途标记；直接 return 会让标记提前释放。
        return await new Promise((resolve) => {
          // SDK 异步初始化完成的时机不可观测：首次触发后迟迟没有回调时按间隔再触发（等同用户再次点击）。
          let attempts = 1;
          const retry = setInterval(() => {
            if (
              current.paramWaiter !== settle ||
              attempts >= MAX_TRIGGER_ATTEMPTS ||
              current.win.isDestroyed()
            ) {
              clearInterval(retry);
              return;
            }
            attempts += 1;
            void current.win.webContents
              .executeJavaScript("window.__zcodeCaptcha.trigger()", true)
              .catch(() => clearInterval(retry));
          }, TRIGGER_RETRY_MS);
          // SDK 始终没有回调（场景失效、网络异常）时不能让「验证中」无限挂起；超时按用户取消处理。
          const timer = setTimeout(() => {
            if (current.paramWaiter !== settle) return;
            current.paramWaiter = null;
            options.logger.warn("[captcha-verification] 等待验证参数超时", {});
            settle(null);
            if (!current.win.isDestroyed()) current.win.close();
          }, PARAM_TIMEOUT_MS);
          const settle = (result: { captchaVerifyParam: string } | null) => {
            clearInterval(retry);
            clearTimeout(timer);
            resolve(result);
          };
          current.paramWaiter = settle;
          if (current.pendingParam) {
            const captchaVerifyParam = current.pendingParam;
            current.pendingParam = null;
            settle({ captchaVerifyParam });
            return;
          }
          // 窗口可能在 executeJavaScript 完成后、waiter 赋值前关闭；赋值后必须复查，避免挂到已销毁窗口。
          if (active !== current || current.win.isDestroyed()) {
            current.paramWaiter = null;
            settle(null);
          }
        });
      };
      paramInFlight = run();
      try {
        return await paramInFlight;
      } finally {
        paramInFlight = null;
      }
    },
    async reportCaptchaVerification(ownerId, accepted) {
      const current = active;
      if (!current || current.ownerId !== ownerId || current.win.isDestroyed()) return;
      if (accepted) {
        current.win.close();
        return;
      }
      current.triggerNotBefore = Date.now() + TRIGGER_INTERVAL_MS;
      current.pendingParam = null;
      try {
        await current.win.webContents.executeJavaScript(
          "window.__zcodeCaptcha.settle(false)",
          true,
        );
      } catch (error) {
        // 用户在 settle 期间关闭窗口：交由下一轮 request 返回 null，按取消处理。
        if (current.win.isDestroyed() || active !== current) return;
        throw error;
      }
    },
    closeCaptchaVerification: closeActive,
  };
}

function isWindowClosedError(error: unknown): boolean {
  return error instanceof Error && error.message === CAPTCHA_WINDOW_CLOSED;
}

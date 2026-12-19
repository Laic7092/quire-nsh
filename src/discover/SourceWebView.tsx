import {
  effect,
  signal,
  Text,
  token,
  View,
  WebView,
  type Accessor,
  type WebViewRef,
} from "nsh";
import type { WebViewCapture } from "../legado/types";
import { Sheet } from "../ui/Sheet";
import { TextButton } from "../ui/TextButton";

export interface WebPage {
  url: string;
  title: string;
  note: string;
  headers?: Record<string, string>;
  html?: string;
  preloadJs?: string;
  webJs?: string;
  auto?: boolean;
  autoDelayMs?: number;
  harvest?: boolean;
  doneLabel?: string;
  onDone?: (capture: WebViewCapture) => void;
}

function looksLikeChallengeTitle(title: string): boolean {
  const lower = title.trim().toLowerCase();
  if (!lower) return true;
  return (
    lower.includes("just a moment") ||
    lower.includes("attention required") ||
    lower.includes("checking your browser") ||
    lower.includes("cloudflare") ||
    title.includes("请稍候") ||
    title.includes("安全验证") ||
    title.includes("人机验证")
  );
}

export function SourceWebView(props: {
  page: Accessor<WebPage | null>;
  onClose: () => void;
}) {
  const loading = signal(false);
  const error = signal("");
  const currentUrl = signal("");
  const currentTitle = signal("");
  const finishing = signal(false);
  let webRef: WebViewRef | null = null;
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  let closing = false;

  function clearTimer() {
    if (finishTimer !== null) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
  }

  effect(() => {
    const page = props.page();
    clearTimer();
    closing = false;
    finishing.set(false);
    if (!page) {
      currentUrl.set("");
      currentTitle.set("");
      error.set("");
      return;
    }
    currentUrl.set(page.url);
    currentTitle.set(page.title);
    if (page.headers && Object.keys(page.headers).length > 0) {
      setTimeout(() => {
        const current = props.page();
        if (current && webRef) {
          try {
            webRef.load({ src: current.url, headers: current.headers });
          } catch {
            // the initial src load is still a usable fallback
          }
        }
      }, 0);
    }
  });

  async function finish() {
    const page = props.page();
    if (!page || closing) return;
    closing = true;
    clearTimer();
    finishing.set(true);
    const capture: WebViewCapture = {
      url: currentUrl() || page.url,
      title: currentTitle() || page.title,
      html: "",
      cookie: "",
    };
    if (webRef) {
      if (page.webJs) {
        try {
          await webRef.evaluate(page.webJs, { timeout: 5000 });
        } catch {
          // a broken webJs must not prevent capturing the page
        }
      }
      try {
        const evaluated = await webRef.evaluate(
          "(() => { var u='', t='', h='', c=''; try { u = location.href; } catch (e) {} try { t = document.title || ''; } catch (e) {} try { h = document.documentElement ? document.documentElement.outerHTML : ''; } catch (e) {} try { c = document.cookie || ''; } catch (e) {} return { url: u, title: t, html: h, cookie: c }; })()",
          { timeout: 8000 },
        );
        const value = evaluated.value;
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const record = value as Record<string, unknown>;
          if (typeof record.url === "string" && record.url && record.url !== "about:blank") {
            capture.url = record.url;
          }
          if (typeof record.title === "string" && record.title) {
            capture.title = record.title;
          }
          if (typeof record.html === "string") capture.html = record.html;
          if (typeof record.cookie === "string") capture.cookie = record.cookie;
        }
      } catch {
        // keep the navigation state captured from onLoad
      }
    }
    finishing.set(false);
    try {
      page.onDone?.(capture);
    } finally {
      props.onClose();
    }
  }

  return (
    <Sheet
      open={props.page() !== null}
      onOpenChange={(open) => {
        if (!open && !closing) void finish();
      }}
      title={props.page()?.title || "书源页面"}
      closeLabel="关闭网页"
      closeTestID="source-webview-close"
      onClose={() => void finish()}
      height="tall"
    >
      <If when={props.page() !== null}>
        <View testID="source-webview-overlay" class="flex-1">
          <Text
            class="px-4 py-2 text-xs text-muted-foreground"
            style={{ numberOfLines: 2 }}
          >
            {error() || (loading() ? "正在加载…" : (props.page()?.note ?? ""))}
          </Text>
          <WebView
            ref={(node) => {
              webRef = node;
            }}
            testID="source-webview"
            src={props.page()?.html ? undefined : (props.page()?.url ?? "about:blank")}
            html={props.page()?.html ?? undefined}
            baseUrl={props.page()?.html ? props.page()?.url : undefined}
            injectedJavaScriptBeforeContentLoaded={props.page()?.preloadJs ?? undefined}
            onLoadStart={() => {
              clearTimer();
              loading.set(true);
              error.set("");
            }}
            onLoad={(event) => {
              loading.set(false);
              if (event.url && event.url !== "about:blank") currentUrl.set(event.url);
              if (event.title) currentTitle.set(event.title);
              const page = props.page();
              if (
                page?.auto &&
                !closing &&
                !looksLikeChallengeTitle(event.title || "")
              ) {
                clearTimer();
                finishTimer = setTimeout(() => {
                  finishTimer = null;
                  void finish();
                }, Math.max(900, page.autoDelayMs ?? 900));
              }
            }}
            onError={(event: { message: string }) => {
              loading.set(false);
              error.set(event.message);
            }}
            style={{ flex: 1 }}
          />
          <If when={props.page()?.harvest ?? false}>
            <View class="flex-row items-center justify-between gap-3 border-t border-border px-4 py-2.5">
              <Text class="flex-1 text-xs text-muted-foreground">
                {finishing()
                  ? "正在读取网页状态…"
                  : "登录或验证完成后点“完成”，状态会同步给书源引擎。"}
              </Text>
              <TextButton
                testID="source-webview-done"
                label={finishing() ? "完成中" : (props.page()?.doneLabel ?? "完成")}
                color={token("primary")}
                disabled={finishing()}
                onPress={() => void finish()}
              />
            </View>
          </If>
        </View>
      </If>
    </Sheet>
  );
}

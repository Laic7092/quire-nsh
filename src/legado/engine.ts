// Thin FFI adapter over the prebuilt legado-engine native module.
// Only JSON strings cross this boundary; no UI or storage here.

import { Legado } from "quire-legado";
import { requestSourceBrowser } from "./browser";
import type {
  EngineBook,
  EngineChapter,
  RssArticle,
  RssPage,
  SourceBook,
  SourceBrowserRequest,
  SourceCookie,
  SourceDownloadResult,
  WebViewCapture,
} from "./types";

let opened = false;

const CALL_TIMEOUT_MS = 20000;
const ERROR_MARKER = "LEGADO_JSON_ERROR:";

export class LegadoCallError extends Error {
  code: string;
  browserRequests: SourceBrowserRequest[];

  constructor(code: string, message: string, browserRequests: SourceBrowserRequest[] = []) {
    super(message);
    this.name = "LegadoCallError";
    this.code = code;
    this.browserRequests = browserRequests;
  }
}

function decodeLegadoError(error: unknown): LegadoCallError {
  if (error instanceof LegadoCallError) return error;
  const raw = error instanceof Error ? error.message : String(error);
  const marker = raw.indexOf(ERROR_MARKER);
  if (marker >= 0) {
    let body = raw.slice(marker + ERROR_MARKER.length).trim();
    const first = body.indexOf("{");
    const last = body.lastIndexOf("}");
    if (first >= 0 && last >= first) body = body.slice(first, last + 1);
    try {
      const parsed = JSON.parse(body) as {
        code?: unknown;
        message?: unknown;
        browserRequests?: unknown;
      };
      const code = typeof parsed.code === "string" ? parsed.code : "";
      const message =
        typeof parsed.message === "string" && parsed.message.length > 0
          ? parsed.message
          : raw;
      const requests = Array.isArray(parsed.browserRequests)
        ? (parsed.browserRequests.filter(
            (item): item is SourceBrowserRequest =>
              !!item &&
              typeof item === "object" &&
              typeof (item as SourceBrowserRequest).url === "string",
          ) as SourceBrowserRequest[])
        : [];
      return new LegadoCallError(code, message, requests);
    } catch {
      // fall through with the raw message
    }
  }
  return new LegadoCallError("", raw);
}

function withTimeout<T>(task: Promise<T>, message: string, ms = CALL_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function invoke<T>(task: Promise<T>): Promise<T> {
  try {
    return await task;
  } catch (error) {
    throw decodeLegadoError(error);
  }
}

function sourceJsonInfo(sourceJson: string): { name: string; loginUrl: string | null } {
  let name = "书源";
  let loginUrl: string | null = null;
  try {
    const parsed = JSON.parse(sourceJson) as Record<string, unknown>;
    const named = typeof parsed.bookSourceName === "string" ? parsed.bookSourceName.trim() : "";
    if (named) name = named;
    const sourceUrl =
      typeof parsed.bookSourceUrl === "string" ? parsed.bookSourceUrl.trim() : "";
    const rawLogin = typeof parsed.loginUrl === "string" ? parsed.loginUrl.trim() : "";
    if (rawLogin) {
      if (/^https?:\/\//i.test(rawLogin)) {
        loginUrl = rawLogin;
      } else if (rawLogin.startsWith("//")) {
        loginUrl = `https:${rawLogin}`;
      } else if (/^https?:\/\//i.test(sourceUrl)) {
        try {
          loginUrl = new URL(rawLogin, sourceUrl).toString();
        } catch {
          loginUrl = sourceUrl;
        }
      } else if (sourceUrl) {
        loginUrl = sourceUrl;
      }
    }
  } catch {
    // keep defaults
  }
  return { name, loginUrl };
}

export function parseDocumentCookies(url: string, cookieText: string): SourceCookie[] {
  let host = "";
  let secure = false;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    secure = parsed.protocol === "https:";
  } catch {
    // host-only cookies cannot be scoped without a valid URL
  }
  const cookies: SourceCookie[] = [];
  for (const part of cookieText.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const name = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!name) continue;
    cookies.push({
      name,
      value,
      domain: host,
      path: "/",
      secure,
      httpOnly: false,
    });
  }
  return cookies;
}

async function retryWithBrowser<T>(
  sourceJson: string,
  action: () => Promise<T>,
): Promise<T> {
  const info = sourceJsonInfo(sourceJson);
  let last: LegadoCallError | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await action();
    } catch (raw) {
      const error = decodeLegadoError(raw);
      last = error;
      if (error.code !== "browser_required" && error.code !== "login") throw error;
      let requests = error.browserRequests.filter(
        (request) => typeof request.url === "string" && request.url.trim().length > 0,
      );
      if (requests.length === 0) {
        if (!info.loginUrl) throw error;
        requests = [
          {
            url: info.loginUrl,
            method: "GET",
            title: `登录 ${info.name}`,
            reason: "login",
            awaitResult: true,
          },
        ];
      }
      for (const request of requests) {
        const capture = await requestSourceBrowser({
          ...request,
          sourceJson,
          sourceName: info.name,
        });
        if (!capture || (!capture.html && !capture.cookie)) {
          throw new Error("网页没有加载完成，已取消");
        }
        const cookies = parseDocumentCookies(capture.url || request.url, capture.cookie);
        const body =
          request.reason === "login" && error.code === "login" ? "" : capture.html;
        await invoke(
          Legado.webviewResult(
            sourceJson,
            JSON.stringify({
              requestUrl: request.url,
              finalUrl: capture.url || request.url,
              body,
              status: 200,
              cookies,
            }),
          ),
        );
      }
    }
  }
  throw last ?? new Error("书源请求失败");
}

export function engineAvailable(): boolean {
  try {
    return Legado.available();
  } catch {
    return false;
  }
}

export async function openEngine(): Promise<void> {
  if (!engineAvailable()) throw new Error("当前平台暂不支持书源引擎");
  if (opened) return;
  try {
    Legado.open(process.dataDir ?? "");
  } catch {
    // An already-open engine is still usable.
  }
  opened = true;
}

export function cancelEngine(): void {
  try {
    Legado.cancel();
  } catch {
    // nothing to cancel
  }
}

export async function importSourceText(
  text: string,
): Promise<{
  bookSources: Record<string, unknown>[];
  rssSources: Record<string, unknown>[];
  unknown: number;
}> {
  await openEngine();
  const parsed = JSON.parse(await invoke(Legado.import(text))) as {
    bookSources?: Record<string, unknown>[];
    rssSources?: Record<string, unknown>[];
    unknown?: number;
  };
  return {
    bookSources: parsed.bookSources ?? [],
    rssSources: parsed.rssSources ?? [],
    unknown: parsed.unknown ?? 0,
  };
}

export async function searchSource(
  sourceJson: string,
  key: string,
  page: number,
): Promise<Record<string, unknown>[]> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    const parsed = JSON.parse(
      await invoke(
        withTimeout(Legado.search(sourceJson, key, page), "搜索超时，已跳过这个书源"),
      ),
    ) as unknown;
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  });
}

export async function exploreSource(
  sourceJson: string,
  url: string,
): Promise<SourceBook[]> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    const parsed = JSON.parse(await invoke(Legado.explore(sourceJson, url))) as unknown;
    return Array.isArray(parsed) ? (parsed as SourceBook[]) : [];
  });
}

export async function exploreSourcePage(
  sourceJson: string,
  url: string,
  key: string,
  page: number,
): Promise<SourceBook[]> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    const parsed = JSON.parse(
      await invoke(
        withTimeout(
          Legado.explorePage(sourceJson, url, key, page),
          "发现页加载超时，请换一个书源或稍后重试",
        ),
      ),
    ) as unknown;
    return Array.isArray(parsed) ? (parsed as SourceBook[]) : [];
  });
}

export async function fetchRssArticles(
  sourceJson: string,
  sortUrl: string,
): Promise<RssPage> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    const parsed = JSON.parse(
      await invoke(
        withTimeout(
          Legado.rssArticles(sourceJson, sortUrl),
          "订阅加载超时，请稍后重试",
        ),
      ),
    ) as Partial<RssPage>;
    return {
      articles: Array.isArray(parsed.articles) ? (parsed.articles as RssArticle[]) : [],
      nextUrl: typeof parsed.nextUrl === "string" ? parsed.nextUrl : "",
    };
  });
}

export async function fetchRssContent(
  sourceJson: string,
  article: RssArticle,
): Promise<string> {
  await openEngine();
  return retryWithBrowser(sourceJson, () =>
    invoke(
      withTimeout(
        Legado.rssContent(sourceJson, JSON.stringify(article)),
        "文章正文加载超时，请稍后重试",
      ),
    ),
  );
}

export async function getCookieHeader(sourceJson: string, url: string): Promise<string> {
  await openEngine();
  try {
    return await invoke(Legado.cookieHeader(sourceJson, url));
  } catch {
    return "";
  }
}

export async function setCookieHeader(
  sourceJson: string,
  url: string,
  cookie: string,
): Promise<void> {
  await openEngine();
  await invoke(Legado.setCookie(sourceJson, url, cookie));
}

export async function sourceCookies(sourceJson: string): Promise<SourceCookie[]> {
  await openEngine();
  try {
    const parsed = JSON.parse(await invoke(Legado.cookies(sourceJson))) as unknown;
    return Array.isArray(parsed) ? (parsed as SourceCookie[]) : [];
  } catch {
    return [];
  }
}

export async function clearSourceCookies(sourceJson: string): Promise<void> {
  await openEngine();
  await invoke(Legado.clearCookies(sourceJson));
}

export async function evalSource(
  sourceJson: string,
  script: string,
  input = "",
  baseUrl = "",
): Promise<string> {
  await openEngine();
  return invoke(Legado.eval(sourceJson, script, input, baseUrl));
}

export async function fetchInfo(sourceJson: string, bookUrl: string): Promise<EngineBook> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    return JSON.parse(await invoke(Legado.info(sourceJson, bookUrl))) as EngineBook;
  });
}

export async function fetchToc(sourceJson: string, book: EngineBook): Promise<EngineChapter[]> {
  await openEngine();
  return retryWithBrowser(sourceJson, async () => {
    const parsed = JSON.parse(
      await invoke(Legado.toc(sourceJson, JSON.stringify(book))),
    ) as unknown;
    return Array.isArray(parsed) ? (parsed as EngineChapter[]) : [];
  });
}

export async function fetchChapterText(
  sourceJson: string,
  book: EngineBook,
  chapter: EngineChapter,
): Promise<string> {
  await openEngine();
  return retryWithBrowser(sourceJson, () =>
    invoke(Legado.content(sourceJson, JSON.stringify(book), JSON.stringify(chapter))),
  );
}

export async function downloadSourceFile(
  sourceJson: string,
  url: string,
  destPath: string,
): Promise<SourceDownloadResult> {
  await openEngine();
  const parsed = JSON.parse(
    await invoke(Legado.download(sourceJson, url, destPath)),
  ) as Partial<SourceDownloadResult>;
  return {
    path: typeof parsed.path === "string" ? parsed.path : destPath,
    size: typeof parsed.size === "number" ? parsed.size : 0,
    ...(typeof parsed.contentType === "string" || parsed.contentType === null
      ? { contentType: parsed.contentType }
      : {}),
    charset: typeof parsed.charset === "string" ? parsed.charset : "",
    url: typeof parsed.url === "string" ? parsed.url : url,
  };
}

/** Syncs cookies and (optionally) the captured page from the session WebView. */
export async function importWebViewCapture(
  sourceJson: string,
  requestUrl: string,
  capture: WebViewCapture,
  cacheBody = false,
): Promise<void> {
  await openEngine();
  const cookies = parseDocumentCookies(capture.url || requestUrl, capture.cookie);
  await invoke(
    Legado.webviewResult(
      sourceJson,
      JSON.stringify({
        requestUrl,
        finalUrl: capture.url || requestUrl,
        body: cacheBody ? capture.html : "",
        status: 200,
        cookies,
      }),
    ),
  );
}

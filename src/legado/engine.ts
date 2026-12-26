import { Legado } from "quire-legado";
import { requestSourceBrowser } from "./browser";
import { requestVerificationCode } from "./verify";
import { parseSourceJson } from "./sourceJson";
import type {
  EngineBook,
  EngineChapter,
  RssArticle,
  RssPage,
  SourceBook,
  MediaContent,
  SourceCookie,
  SourceDownloadResult,
  WebViewCapture,
} from "./types";

let opened = false;

const CALL_TIMEOUT_MS = 20000;

export class LegadoCallError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "LegadoCallError";
    this.code = code;
  }
}

function decodeLegadoError(error: unknown): LegadoCallError {
  if (error instanceof LegadoCallError) return error;
  const raw = error instanceof Error ? error.message : String(error);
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

function invokeSync<T>(task: () => T): T {
  try {
    return task();
  } catch (error) {
    throw decodeLegadoError(error);
  }
}

interface TaskBrowserRequest {
  url: string;
  method?: string | null;
  headers?: Record<string, string>;
  body?: string | null;
  script?: string | null;
  title?: string | null;
  html?: string | null;
  waitForUser?: boolean;
}

interface TaskRequestPayload {
  type: string;
  requestId: string;
  taskId?: string;
  request?: TaskBrowserRequest;
  imageUrl?: string;
}

interface TaskReply {
  status: string;
  request?: TaskRequestPayload;
  value?: string;
  error?: { code?: string; message?: string };
}

function sourceNameOf(sourceJson: string): string {
  const parsed = parseSourceJson(sourceJson);
  const named = typeof parsed.bookSourceName === "string" ? parsed.bookSourceName.trim() : "";
  if (named) return named;
  const api = Legado as unknown as {
    describeSource?: (text: string) => string;
  };
  if (typeof api.describeSource === "function") {
    try {
      const described = JSON.parse(api.describeSource(sourceJson)) as { name?: string };
      const value = typeof described.name === "string" ? described.name.trim() : "";
      if (value) return value;
    } catch {
    }
  }
  return "书源";
}

export function parseDocumentCookies(url: string, cookieText: string): SourceCookie[] {
  let host = "";
  let secure = false;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    secure = parsed.protocol === "https:";
  } catch {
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

async function completeTask(
  requestId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await invoke(
    Promise.resolve().then(() => Legado.completeTask(requestId, JSON.stringify(payload))),
  );
}

async function handleTaskRequest(
  sourceJson: string,
  request: TaskRequestPayload,
): Promise<Record<string, unknown> | null> {
  if (request.type === "browser" && request.request) {
    const browser = request.request;
    const marker =
      browser.title === "login" || browser.title === "challenge" ? browser.title : null;
    const reason = marker ?? (browser.waitForUser ? "browser" : "webView");
    const url = browser.url || "";
    const capture = await requestSourceBrowser({
      url,
      method: browser.method ?? undefined,
      headers: browser.headers,
      body: browser.body ?? undefined,
      title: marker ? undefined : browser.title ?? undefined,
      html: browser.html ?? undefined,
      webJs: browser.script ?? undefined,
      awaitResult: true,
      reason,
      sourceJson,
      sourceName: sourceNameOf(sourceJson),
    });
    const captureUrl = capture?.url || url;
    if (!capture || (!capture.html && !capture.cookie)) {
      return {
        type: "browser_error",
        message: "网页没有加载完成，已取消",
      };
    }
    const cookies = parseDocumentCookies(captureUrl, capture.cookie).map(
      (cookie) => `${cookie.name}=${cookie.value}`,
    );
    return {
      type: "browser",
      response: {
        finalUrl: captureUrl,
        html: reason === "login" ? "" : capture.html,
        status: 200,
        headers: {},
        cookies,
      },
    };
  }
  if (request.type === "verification_code") {
    try {
      const code = await requestVerificationCode(request.imageUrl ?? "");
      return {
        type: "verification_code",
        code,
      };
    } catch (error) {
      return {
        type: "verification_error",
        message: decodeLegadoError(error).message,
      };
    }
  }
  return null;
}

async function answerTaskRequest(sourceJson: string, request: TaskRequestPayload): Promise<void> {
  const payload = await handleTaskRequest(sourceJson, request);
  if (payload) await completeTask(request.requestId, payload);
}

async function executeDirect(
  sourceJson: string,
  action: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  onRequest: (requestJson: string) => Promise<string>,
): Promise<string> {
  const api = Legado as unknown as {
    execute?: (
      sourceJson: string,
      action: string,
      argsJson: string,
      timeoutMs: number,
      onRequest: (requestJson: string) => Promise<string> | string,
    ) => Promise<string>;
  };
  if (typeof api.execute !== "function") throw new Error("direct execution unavailable");
  return await api.execute(sourceJson, action, JSON.stringify(args), timeoutMs, onRequest);
}

async function taskResponse(sourceJson: string, requestJson: string): Promise<string> {
  const request = JSON.parse(requestJson) as TaskRequestPayload;
  const payload = await handleTaskRequest(sourceJson, request);
  return JSON.stringify(payload ?? {});
}

async function runTask<T>(
  sourceJson: string,
  action: string,
  args: Record<string, unknown>,
  timeoutMessage: string,
  parse: (text: string) => T,
): Promise<T> {
  const api = Legado as unknown as { execute?: unknown; DIRECT_TASKS?: boolean };
  if (api.DIRECT_TASKS !== false && typeof api.execute === "function") {
    try {
      const raw = await invoke(
        executeDirect(sourceJson, action, args, CALL_TIMEOUT_MS, (requestJson) =>
          taskResponse(sourceJson, requestJson),
        ),
      );
      return parse(raw);
    } catch (error) {
      const decoded = decodeLegadoError(error);
      if (decoded.message.includes("timed out") || decoded.message.includes("超时")) {
        throw new Error(timeoutMessage);
      }
      throw decoded;
    }
  }
  const taskId = await invoke(
    Promise.resolve().then(() => Legado.startTask(sourceJson, action, JSON.stringify(args))),
  );
  let deadline = Date.now() + CALL_TIMEOUT_MS;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(timeoutMessage);
      const raw = await invoke(
        withTimeout(Legado.nextTask(taskId), timeoutMessage, remaining),
      );
      const reply = JSON.parse(raw) as TaskReply;
      if (reply.status === "request" && reply.request) {
        await answerTaskRequest(sourceJson, reply.request);
        deadline = Date.now() + CALL_TIMEOUT_MS;
        continue;
      }
      if (reply.status === "done") return parse(reply.value ?? "");
      throw new LegadoCallError(
        reply.error?.code ?? "",
        reply.error?.message ?? "书源请求失败",
      );
    }
  } catch (error) {
    try {
      Legado.cancelTask(taskId);
    } catch {
    }
    throw decodeLegadoError(error);
  }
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
  }
  opened = true;
}

export function cancelEngine(): void {
  try {
    Legado.cancel();
  } catch {
  }
}

export async function drainEngineEvents(): Promise<Record<string, unknown>[]> {
  await openEngine();
  const api = Legado as unknown as { events?: () => string };
  if (typeof api.events !== "function") return [];
  try {
    const parsed = JSON.parse(invokeSync(() => api.events!())) as unknown;
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

export interface NativeSourceImport {
  script: string;
  meta: Record<string, unknown>;
}

export async function importSourceText(
  text: string,
): Promise<{
  bookSources: Record<string, unknown>[];
  nativeSources: NativeSourceImport[];
  rssSources: Record<string, unknown>[];
  replaceRules: Record<string, unknown>[];
  unknown: number;
}> {
  await openEngine();
  const parsed = JSON.parse(await invoke(Legado.import(text))) as {
    bookSources?: Record<string, unknown>[];
    bookScripts?: unknown[];
    rssSources?: Record<string, unknown>[];
    replaceRules?: Record<string, unknown>[];
    unknown?: number;
  };
  const bookSources = parsed.bookSources ?? [];
  const nativeSources: NativeSourceImport[] = [];
  if (bookSources.length === 0 && Array.isArray(parsed.bookScripts)) {
    const api = Legado as unknown as { describeSource?: (text: string) => string };
    if (typeof api.describeSource === "function") {
      for (const item of parsed.bookScripts) {
        if (typeof item !== "string" || !item.trim()) continue;
        const meta = JSON.parse(invokeSync(() => api.describeSource!(item))) as Record<
          string,
          unknown
        >;
        nativeSources.push({ script: item, meta });
      }
    }
  }
  return {
    bookSources,
    nativeSources,
    rssSources: parsed.rssSources ?? [],
    replaceRules: parsed.replaceRules ?? [],
    unknown: parsed.unknown ?? 0,
  };
}

export function applyReplaceRules(
  text: string,
  rulesJson: string,
  contextJson: string,
  target: "title" | "content",
): string {
  if (!engineAvailable()) return text;
  const api = Legado as unknown as {
    applyReplace?: (
      text: string,
      rulesJson: string,
      contextJson: string,
      target: string,
    ) => string;
  };
  if (typeof api.applyReplace !== "function") return text;
  try {
    return api.applyReplace.call(Legado, text, rulesJson, contextJson, target);
  } catch {
    return text;
  }
}

function parseBookList(text: string): Record<string, unknown>[] {
  const parsed = JSON.parse(text) as unknown;
  return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
}

function parseSourceBooks(text: string): SourceBook[] {
  const parsed = JSON.parse(text) as unknown;
  return Array.isArray(parsed) ? (parsed as SourceBook[]) : [];
}

function parseRssPage(text: string): RssPage {
  const parsed = JSON.parse(text) as Partial<RssPage>;
  return {
    articles: Array.isArray(parsed.articles) ? (parsed.articles as RssArticle[]) : [],
    nextUrl: typeof parsed.nextUrl === "string" ? parsed.nextUrl : "",
  };
}

export async function searchSource(
  sourceJson: string,
  key: string,
  page: number,
): Promise<Record<string, unknown>[]> {
  await openEngine();
  return runTask(
    sourceJson,
    "search",
    { key, page },
    "搜索超时，已跳过这个书源",
    parseBookList,
  );
}

export async function exploreSourcePage(
  sourceJson: string,
  url: string,
  key: string,
  page: number,
): Promise<SourceBook[]> {
  await openEngine();
  return runTask(
    sourceJson,
    "explorePage",
    { url, key, page },
    "书源页面加载超时，请换一个书源或稍后重试",
    parseSourceBooks,
  );
}

export async function fetchRssArticles(
  sourceJson: string,
  sortUrl: string,
): Promise<RssPage> {
  await openEngine();
  return runTask(
    sourceJson,
    "rssArticles",
    { sortUrl },
    "订阅加载超时，请稍后重试",
    parseRssPage,
  );
}

export async function fetchRssContent(
  sourceJson: string,
  article: RssArticle,
): Promise<string> {
  await openEngine();
  return runTask(
    sourceJson,
    "rssContent",
    { article },
    "文章正文加载超时，请稍后重试",
    (text) => text,
  );
}

export async function getCookieHeader(sourceUrl: string, url: string): Promise<string> {
  await openEngine();
  try {
    return invokeSync(() => Legado.cookieHeader(sourceUrl, url));
  } catch {
    return "";
  }
}

export async function setCookieHeader(
  sourceUrl: string,
  url: string,
  cookie: string,
): Promise<void> {
  await openEngine();
  invokeSync(() => Legado.setCookie(sourceUrl, url, cookie));
}

export async function clearSourceCookies(sourceUrl: string): Promise<void> {
  await openEngine();
  invokeSync(() => Legado.clearCookies(sourceUrl));
}

export async function getSourceVariable(sourceUrl: string): Promise<string> {
  await openEngine();
  return invokeSync(() => Legado.sourceVariable(sourceUrl));
}

export async function setSourceVariable(sourceUrl: string, value: string): Promise<void> {
  await openEngine();
  invokeSync(() => Legado.setSourceVariable(sourceUrl, value));
}

export async function fetchInfo(sourceJson: string, bookUrl: string): Promise<EngineBook> {
  await openEngine();
  return runTask(
    sourceJson,
    "info",
    { bookUrl },
    "书源请求失败",
    (text) => JSON.parse(text) as EngineBook,
  );
}

export async function fetchToc(sourceJson: string, book: EngineBook): Promise<EngineChapter[]> {
  await openEngine();
  return runTask(
    sourceJson,
    "toc",
    { book },
    "目录加载超时",
    (text) => {
      const parsed = JSON.parse(text) as unknown;
      return Array.isArray(parsed) ? (parsed as EngineChapter[]) : [];
    },
  );
}

export async function fetchChapterText(
  sourceJson: string,
  book: EngineBook,
  chapter: EngineChapter,
): Promise<string> {
  await openEngine();
  return runTask(
    sourceJson,
    "content",
    { book, chapter },
    "正文加载超时",
    (text) => text,
  );
}

export async function fetchMediaContent(
  sourceJson: string,
  book: EngineBook,
  chapter: EngineChapter,
): Promise<MediaContent> {
  await openEngine();
  return runTask(
    sourceJson,
    "mediaContent",
    { book, chapter },
    "媒体加载超时",
    (text) => JSON.parse(text) as MediaContent,
  );
}

function parseDownloadResult(
  raw: string,
  url: string,
  destPath: string,
): SourceDownloadResult {
  const parsed = JSON.parse(raw) as Partial<SourceDownloadResult>;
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

export async function downloadSourceFile(
  sourceJson: string,
  url: string,
  destPath: string,
): Promise<SourceDownloadResult> {
  await openEngine();
  const api = Legado as unknown as {
    DIRECT_TASKS?: boolean;
    downloadInteractive?: (
      sourceJson: string,
      url: string,
      destPath: string,
      onRequest: (requestJson: string) => Promise<string> | string,
    ) => Promise<string>;
  };
  if (api.DIRECT_TASKS !== false && typeof api.downloadInteractive === "function") {
    const raw = await invoke(
      api.downloadInteractive(sourceJson, url, destPath, (requestJson) =>
        taskResponse(sourceJson, requestJson),
      ),
    );
    return parseDownloadResult(raw, url, destPath);
  }
  return parseDownloadResult(await invoke(Legado.download(sourceJson, url, destPath)), url, destPath);
}

export async function importWebViewCapture(
  sourceUrl: string,
  capture: WebViewCapture,
): Promise<void> {
  await openEngine();
  const url = capture.url || sourceUrl;
  const cookies = parseDocumentCookies(url, capture.cookie)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("\n");
  if (cookies) invokeSync(() => Legado.setCookie(sourceUrl, url, cookies));
}

export async function probeSearchSource(
  sourceJson: string,
  key: string,
): Promise<Record<string, unknown>[]> {
  await openEngine();
  return runTask(
    sourceJson,
    "search",
    { key, page: 1 },
    "测试超时，已跳过",
    parseBookList,
  );
}

export async function probeExploreSource(
  sourceJson: string,
  url: string,
  key: string,
): Promise<SourceBook[]> {
  await openEngine();
  return runTask(
    sourceJson,
    "explorePage",
    { url, key, page: 1 },
    "测试超时，已跳过",
    parseSourceBooks,
  );
}

export async function probeRssSource(
  sourceJson: string,
  sortUrl: string,
): Promise<RssPage> {
  await openEngine();
  return runTask(
    sourceJson,
    "rssArticles",
    { sortUrl },
    "测试超时，已跳过",
    parseRssPage,
  );
}

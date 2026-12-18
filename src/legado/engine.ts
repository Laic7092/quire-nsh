// Thin FFI adapter over the prebuilt legado-engine native module.
// Only JSON strings cross this boundary; no UI or storage here.

import { Legado } from "quire-legado";
import type {
  EngineBook,
  EngineChapter,
  RssArticle,
  RssPage,
  SourceBook,
} from "./types";

let opened = false;

const CALL_TIMEOUT_MS = 20000;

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
  const parsed = JSON.parse(await Legado.import(text)) as {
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
  const parsed = JSON.parse(
    await withTimeout(Legado.search(sourceJson, key, page), "搜索超时，已跳过这个书源"),
  ) as unknown;
  return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
}

export async function exploreSource(
  sourceJson: string,
  url: string,
): Promise<SourceBook[]> {
  await openEngine();
  const parsed = JSON.parse(await Legado.explore(sourceJson, url)) as unknown;
  return Array.isArray(parsed) ? (parsed as SourceBook[]) : [];
}

export async function exploreSourcePage(
  sourceJson: string,
  url: string,
  key: string,
  page: number,
): Promise<SourceBook[]> {
  await openEngine();
  const parsed = JSON.parse(
    await withTimeout(
      Legado.explorePage(sourceJson, url, key, page),
      "发现页加载超时，请换一个书源或稍后重试",
    ),
  ) as unknown;
  return Array.isArray(parsed) ? (parsed as SourceBook[]) : [];
}

export async function fetchRssArticles(
  sourceJson: string,
  sortUrl: string,
): Promise<RssPage> {
  await openEngine();
  const parsed = JSON.parse(
    await withTimeout(
      Legado.rssArticles(sourceJson, sortUrl),
      "订阅加载超时，请稍后重试",
    ),
  ) as Partial<RssPage>;
  return {
    articles: Array.isArray(parsed.articles) ? (parsed.articles as RssArticle[]) : [],
    nextUrl: typeof parsed.nextUrl === "string" ? parsed.nextUrl : "",
  };
}

export async function fetchRssContent(
  sourceJson: string,
  article: RssArticle,
): Promise<string> {
  await openEngine();
  return withTimeout(
    Legado.rssContent(sourceJson, JSON.stringify(article)),
    "文章正文加载超时，请稍后重试",
  );
}

export async function getCookieHeader(sourceJson: string, url: string): Promise<string> {
  await openEngine();
  try {
    return await Legado.cookieHeader(sourceJson, url);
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
  await Legado.setCookie(sourceJson, url, cookie);
}

export async function evalSource(
  sourceJson: string,
  script: string,
  input = "",
  baseUrl = "",
): Promise<string> {
  await openEngine();
  return Legado.eval(sourceJson, script, input, baseUrl);
}

export async function fetchInfo(sourceJson: string, bookUrl: string): Promise<EngineBook> {
  await openEngine();
  return JSON.parse(await Legado.info(sourceJson, bookUrl)) as EngineBook;
}

export async function fetchToc(sourceJson: string, book: EngineBook): Promise<EngineChapter[]> {
  await openEngine();
  const parsed = JSON.parse(await Legado.toc(sourceJson, JSON.stringify(book))) as unknown;
  return Array.isArray(parsed) ? (parsed as EngineChapter[]) : [];
}

export async function fetchChapterText(
  sourceJson: string,
  book: EngineBook,
  chapter: EngineChapter,
): Promise<string> {
  await openEngine();
  return Legado.content(sourceJson, JSON.stringify(book), JSON.stringify(chapter));
}

// The UI side of the engine's browser bridge: engine calls queue a task, the
// root browser host renders it in a real WebView, and the captured page/cookies
// resolve the waiting call.

import { signal } from "nsh";
import type { SourceBrowserTaskRequest, WebViewCapture } from "./types";

export interface BrowserTask {
  id: number;
  request: SourceBrowserTaskRequest;
  resolve: (capture: WebViewCapture) => void;
}

let nextId = 1;

const tasks = signal<BrowserTask[]>([]);

export function pendingBrowserTasks() {
  return tasks();
}

export function requestSourceBrowser(
  request: SourceBrowserTaskRequest,
): Promise<WebViewCapture> {
  return new Promise((resolve) => {
    const id = nextId++;
    tasks.set([...tasks(), { id, request, resolve }]);
  });
}

export function finishBrowserTask(id: number, capture: WebViewCapture): void {
  const current = tasks();
  const task = current.find((item) => item.id === id);
  if (!task) return;
  tasks.set(current.filter((item) => item.id !== id));
  task.resolve(capture);
}

export function browserTaskPage(
  task: BrowserTask,
): {
  url: string;
  title: string;
  note: string;
  headers?: Record<string, string>;
  html?: string;
  preloadJs?: string;
  webJs?: string;
  auto?: boolean;
  autoDelayMs?: number;
  harvest: true;
} {
  const request = task.request;
  const name = request.sourceName || "书源";
  const interactive = request.reason === "login" || request.reason === "browser";
  const challenge = request.reason === "challenge";
  return {
    url: request.url,
    title:
      request.title ||
      (interactive
        ? `登录 · ${name}`
        : challenge
          ? `验证 · ${name}`
          : `网页 · ${name}`),
    note: interactive
      ? "完成登录或验证后点“完成”，登录状态会同步给书源引擎。"
      : "正在等待网页加载完成…",
    ...(request.headers && Object.keys(request.headers).length > 0
      ? { headers: request.headers }
      : {}),
    ...(request.html ? { html: request.html } : {}),
    ...(request.preloadJs ? { preloadJs: request.preloadJs } : {}),
    ...(request.webJs ? { webJs: request.webJs } : {}),
    auto: challenge || request.reason === "webView",
    autoDelayMs: Math.max(900, request.delayMs ?? 0),
    harvest: true,
  };
}

import { computed } from "nsh";
import { browserTaskPage, finishBrowserTask, pendingBrowserTasks } from "../legado/browser";
import type { WebViewCapture } from "../legado/types";
import { SourceWebView, type WebPage } from "./SourceWebView";

/** Renders whichever browser request the book-source engine is waiting on. */
export function SourceBrowserHost() {
  const task = computed(() => pendingBrowserTasks()[0] ?? null);
  const page = computed<WebPage | null>(() => {
    const current = task();
    if (!current) return null;
    return {
      ...browserTaskPage(current),
      doneLabel: "完成",
      onDone: (capture: WebViewCapture) => finishBrowserTask(current.id, capture),
    };
  });

  return <SourceWebView page={page} onClose={() => {}} />;
}

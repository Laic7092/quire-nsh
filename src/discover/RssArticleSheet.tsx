import { effect, fontScale, signal, Scroll, Text, token, View, type Accessor } from "nsh";
import { TextView } from "nsh/base";
import { loadRssArticleContent, rssContentHtml } from "../legado/rss";
import type { RssArticle, RssSourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import globeIcon from "../icons/globe.svg";
import { IconButton } from "../ui/IconButton";
import { LoadingBar } from "../ui/Loading";
import { Sheet } from "../ui/Sheet";

import { SourceWebView, type WebPage } from "./SourceWebView";

export function RssArticleSheet(props: {
  open: Accessor<boolean>;
  source: Accessor<RssSourceEntry | null>;
  article: Accessor<RssArticle | null>;
  onOpenChange: (open: boolean) => void;
}) {
  const content = signal("");
  const busy = signal(false);
  const error = signal("");
  const web = signal<WebPage | null>(null);

  effect(() => {
    let active = true;
    const open = props.open();
    const source = props.source();
    const article = props.article();
    if (!open || !source || !article) {
      content.set("");
      busy.set(false);
      error.set("");
      return () => {
        active = false;
      };
    }
    content.set("");
    error.set("");
    busy.set(true);
    void loadRssArticleContent(source, article)
      .then((value) => {
        if (active) content.set(value);
      })
      .catch((reason) => {
        if (active) error.set(messageOf(reason));
      })
      .finally(() => {
        if (active) busy.set(false);
      });
    return () => {
      active = false;
    };
  });

  return (
    <>
      <Sheet
        open={props.open()}
        onOpenChange={props.onOpenChange}
        title={props.article()?.title || "文章"}
        closeLabel="关闭"
        closeTestID="rss-article-close"
        onClose={() => props.onOpenChange(false)}
        height="tall"
      >
        <View testID="rss-article-sheet" class="flex-1">
          <If when={busy()}>
            <View class="flex-row items-center gap-2 p-4">
              <LoadingBar label="正在读取正文" width={96} />
              <Text class="text-sm text-muted-foreground">正在读取正文…</Text>
            </View>
          </If>
          <If when={error().length > 0}>
            <Text testID="rss-article-error" class="p-4 text-sm text-destructive">
              {error()}
            </Text>
          </If>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-3 p-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
              <Text class="text-xs text-muted-foreground">
                {props.article()?.pubDate || props.article()?.sort || ""}
              </Text>
              <If when={content().length > 0}>
                <TextView
                  testID="rss-article-content"
                  class="w-full"
                  html={rssContentHtml(content())}
                  selectable
                  links="open"
                  styles={{
                    root: {
                      fontSize: 16 * fontScale(),
                      lineHeight: 26 * fontScale(),
                      color: token("foreground"),
                    },
                  }}
                />
              </If>
              <If when={content().length === 0 && !busy() && error().length === 0}>
                <Text class="text-sm text-muted-foreground">
                  {props.article()?.description || "这篇订阅文章没有正文"}
                </Text>
              </If>
            </View>
          </Scroll>
          <If
            when={
              !busy() &&
              content().length === 0 &&
              (props.article()?.link ?? "").length > 0
            }
          >
            <View class="flex-row justify-end border-t border-border p-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
              <IconButton
                testID="rss-article-web"
                icon={globeIcon}
                label="在网页中打开"
                tone="muted"
                onPress={() => {
                  const article = props.article();
                  if (!article?.link) return;
                  props.onOpenChange(false);
                  web.set({ url: article.link, title: article.title || "文章", note: "订阅文章" });
                }}
              />
            </View>
          </If>
        </View>
      </Sheet>
      <SourceWebView page={web} onClose={() => web.set(null)} />
    </>
  );
}

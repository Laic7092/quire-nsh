import { Image, signal, Text, token, View } from "nsh";
import { ContextMenu, MenuItem, type MenuButtonItem } from "nsh/base";
import globeIcon from "../icons/globe.svg";
import { sourceTypeLabel } from "../legado/sources";
import type { RssArticle, SourceSearchHit } from "../legado/types";
import { htmlSummary } from "../text";

export const MENU_POPUP = "min-w-44 rounded-xl border border-border bg-card p-1 shadow-lg";


function hitMenuItems(): MenuButtonItem[] {
  return [
    { id: "open", label: "查看详情", icon: "chevron.right" },
    { id: "copyTitle", label: "复制书名", icon: "doc.on.doc" },
    { id: "copyUrl", label: "复制链接", icon: "link" },
  ];
}

function rssMenuItems(hasLink: boolean): MenuButtonItem[] {
  return [
    { id: "open", label: "阅读文章", icon: "book" },
    ...(hasLink
      ? [
          { id: "openWeb", label: "在网页中打开", icon: "safari" },
          { id: "copyLink", label: "复制链接", icon: "link" },
        ]
      : []),
  ];
}

export function SearchHitCard(props: {
  hit: SourceSearchHit;
  testID: string;
  onPress: () => void;
  onAction: (id: string, hit: SourceSearchHit) => void;
}) {
  const items = () => hitMenuItems();
  const run = (id: string) => props.onAction(id, props.hit);
  const failedCover = signal<string | null>(null);
  const coverSrc = () => {
    const url = props.hit.coverUrl ?? undefined;
    return url && failedCover() !== url ? url : undefined;
  };
  return (
    <ContextMenu
      items={items()}
      onSelect={(event) => run(event.id)}
      popupClass={MENU_POPUP}
      trigger={
        <View
          testID={props.testID}
          role="button"
          accessibilityLabel={`查看《${props.hit.name}》`}
          accessibilityActions={items().map((item) => ({ name: item.id, label: item.label }))}
          onAccessibilityAction={(event) => run(event.actionName)}
          onPress={props.onPress}
          class="w-full flex-row items-center gap-3 px-4 py-3 active:bg-muted"
        >
          <View
            class="items-center justify-center overflow-hidden rounded-xs bg-muted"
            style={{ width: 52, height: 72 }}
          >
            <If
              when={coverSrc()}
              else={
                <Image
                  src={globeIcon}
                  style={{ width: 20, height: 20, tintColor: token("muted-foreground") }}
                  fadeDuration={0}
                />
              }
            >
              {(src) => (
                <Image
                  src={src()}
                  fadeDuration={0}
                  onError={() => failedCover.set(src())}
                  style={{ width: 52, height: 72, objectFit: "cover" }}
                />
              )}
            </If>
          </View>
          <View class="flex-1 gap-1.5">
            <View class="gap-0.5">
              <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {props.hit.name}
              </Text>
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                {props.hit.author || "佚名"} · {sourceTypeLabel(props.hit.sourceType)} · {
                  props.hit.sourceName
                }
              </Text>
            </View>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
              {htmlSummary(props.hit.intro || props.hit.lastChapter || "") || "没有简介"}
            </Text>
          </View>
        </View>
      }
    >
      <Each of={items()} key={(item) => item.id}>
        {(item) => (
          <MenuItem
            onSelect={() => run(item().id)}
            class="rounded-lg px-3 py-2 active:bg-muted"
          >
            <Text class="text-sm text-foreground">{item().label}</Text>
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}

export function RssArticleCard(props: {
  article: RssArticle;
  testID: string;
  sourceName?: string;
  onPress: () => void;
  onAction: (id: string, article: RssArticle) => void;
}) {
  const items = () => rssMenuItems((props.article.link ?? "").length > 0);
  const run = (id: string) => props.onAction(id, props.article);
  return (
    <ContextMenu
      items={items()}
      onSelect={(event) => run(event.id)}
      popupClass={MENU_POPUP}
      trigger={
        <View
          testID={props.testID}
          role="button"
          accessibilityLabel={`阅读 ${props.article.title}`}
          accessibilityActions={items().map((item) => ({ name: item.id, label: item.label }))}
          onAccessibilityAction={(event) => run(event.actionName)}
          onPress={props.onPress}
          class="w-full flex-row gap-3 px-4 py-2 active:bg-muted"
        >
          <View class="flex-1">
            <View>
              <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 2 }}>
                {props.article.title || "未命名文章"}
              </Text>
              <If when={(props.article.description ?? "").length > 0}>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                  {props.article.description ?? ""}
                </Text>
              </If>
            </View>
            <Text class="mt-1 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {[props.article.pubDate || props.article.sort || "订阅文章", props.sourceName]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
          <If when={props.article.image ?? undefined}>
            {(src) => (
              <Image
                src={src()}
                fadeDuration={0}
                class="size-16 rounded-xs"
                style={{ objectFit: "cover" }}
              />
            )}
          </If>
        </View>
      }
    >
      <Each of={items()} key={(item) => item.id}>
        {(item) => (
          <MenuItem
            onSelect={() => run(item().id)}
            class="rounded-lg px-3 py-2 active:bg-muted"
          >
            <Text class="text-sm text-foreground">{item().label}</Text>
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}

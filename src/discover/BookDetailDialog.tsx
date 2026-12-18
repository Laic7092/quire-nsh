import { Image, Scroll, Text, View, type Accessor } from "nsh";
import checkIcon from "../icons/check.svg";
import globeIcon from "../icons/globe.svg";
import plusIcon from "../icons/plus.svg";
import type { SourceDetail, SourceSearchHit } from "../legado/types";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";

export function BookDetailDialog(props: {
  open: Accessor<boolean>;
  hit: Accessor<SourceSearchHit | null>;
  detail: Accessor<SourceDetail | null>;
  busy: Accessor<boolean>;
  error: Accessor<string>;
  added: Accessor<boolean>;
  onOpenChange: (open: boolean) => void;
  onAdd: () => void;
  onOpenWeb: () => void;
}) {
  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title={props.detail()?.book.name || props.hit()?.name || "书籍详情"}
      closeLabel="关闭"
      closeTestID="book-detail-close"
      onClose={() => props.onOpenChange(false)}
      height="tall"
    >
      <View testID="book-detail-sheet" class="flex-1 gap-3 p-4">
        <If when={props.busy()}>
          <Text class="text-sm text-muted-foreground">正在读取详情…</Text>
        </If>
        <If when={props.error().length > 0}>
          <Text testID="book-detail-error" class="text-sm text-destructive">
            {props.error()}
          </Text>
        </If>
        <If when={props.detail()}>
          <Scroll class="flex-1">
            <View class="gap-3">
              <View class="flex-row gap-3">
                <If when={props.detail()?.book.coverUrl ?? props.hit()?.coverUrl ?? undefined}>
                  {(src) => (
                    <Image
                      src={src()}
                      fadeDuration={0}
                      style={{ width: 80, height: 108, borderRadius: 8, objectFit: "cover" }}
                    />
                  )}
                </If>
                <View class="flex-1 gap-1">
                  <Text class="text-sm text-muted-foreground">
                    {props.detail()?.book.author || props.hit()?.author || "佚名"}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    共 {props.detail()?.chapters.length ?? 0} 章
                  </Text>
                </View>
              </View>
              <Text class="text-sm leading-5 text-foreground">
                {props.detail()?.book.intro || props.hit()?.intro || "没有简介"}
              </Text>
            </View>
          </Scroll>
        </If>
        <Text testID="book-detail-note" class="text-xs text-muted-foreground">
          {props.added() ? "已加入书架" : " "}
        </Text>
        <View class="flex-row items-center justify-end gap-2">
          <If when={props.detail()}>
            <IconButton
              testID="book-detail-web"
              icon={globeIcon}
              label="在网页中打开书源页面"
              tone="muted"
              onPress={props.onOpenWeb}
            />
            <IconButton
              testID="book-detail-add"
              icon={props.added() ? checkIcon : plusIcon}
              label={props.added() ? "已加入书架" : "加入书架"}
              tone="primary"
              disabled={props.added() || props.busy()}
              onPress={props.onAdd}
            />
          </If>
        </View>
      </View>
    </Sheet>
  );
}

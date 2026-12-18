import { Image, platform, Scroll, Text, token, View, type Accessor } from "nsh";
import { Dialog } from "nsh/base";
import checkIcon from "../icons/check.svg";
import closeIcon from "../icons/close.svg";
import globeIcon from "../icons/globe.svg";
import plusIcon from "../icons/plus.svg";
import type { SourceDetail, SourceSearchHit } from "../legado/types";
import { ActionIcon } from "./ActionIcon";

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
    <Dialog
      open={props.open()}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      animation="slide"
      presentation="pageSheet"
      grabber
      detents={["large"]}
      class="overflow-hidden rounded-2xl"
      style={
        platform.os === "ios"
          ? { flex: 1, backgroundColor: token("background") }
          : {
              width: "88%",
              maxWidth: 560,
              height: "70%",
              maxHeight: 640,
              marginHorizontal: "auto",
              marginVertical: "auto",
              backgroundColor: token("background"),
            }
      }
      backdropStyle={{ backgroundColor: "rgba(0,0,0,0.35)" }}
    >
      <View testID="book-detail-sheet" class="flex-1 gap-3 p-4">
        <View class="flex-row items-center justify-between">
          <Text class="flex-1 text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
            {props.detail()?.book.name || props.hit()?.name || "书籍详情"}
          </Text>
          <ActionIcon
            testID="book-detail-close"
            icon={closeIcon}
            label="关闭"
            muted
            onPress={() => props.onOpenChange(false)}
          />
        </View>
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
            <ActionIcon
              testID="book-detail-web"
              icon={globeIcon}
              label="在网页中打开书源页面"
              muted
              onPress={props.onOpenWeb}
            />
            <ActionIcon
              testID="book-detail-add"
              icon={props.added() ? checkIcon : plusIcon}
              label={props.added() ? "已加入书架" : "加入书架"}
              primary
              disabled={props.added() || props.busy()}
              onPress={props.onAdd}
            />
          </If>
        </View>
      </View>
    </Dialog>
  );
}

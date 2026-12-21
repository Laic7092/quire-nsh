import { safeArea, Text, View, type Accessor } from "nsh";
import arrowBackIcon from "../icons/arrow-back.svg";
import arrowForwardIcon from "../icons/arrow-forward.svg";
import bookmarkIcon from "../icons/bookmark.svg";
import backIcon from "../icons/back.svg";
import searchIcon from "../icons/search.svg";
import settingsIcon from "../icons/settings.svg";
import tocIcon from "../icons/toc.svg";
import type { Palette } from "../theme";
import { IconButton } from "../ui/IconButton";
import { glassSurface } from "../ui/surface";
import type { ReaderSearchState } from "./searchState";

export function ReaderTopChrome(props: {
  visible: Accessor<boolean>;
  palette: Accessor<Palette>;
  historyCanBack: Accessor<boolean>;
  historyCanForward: Accessor<boolean>;
  search: Accessor<ReaderSearchState>;
  onBack: () => void;
  onOpenSearch: () => void;
  onOpenNotes: () => void;
  onOpenToc: () => void;
  onOpenSettings: () => void;
  onHistory: (delta: number) => void;
  onStepSearch: (delta: number) => void;
  onClearSearch: () => void;
}) {
  const p = () => props.palette();
  return (
    <If when={props.visible()}>
      <View
        testID="reader-chrome-top"
        class="absolute top-0 left-0 right-0 z-20"
        style={{ paddingTop: safeArea().top + 8, pointerEvents: "box-none" }}
      >
        <View
          class="flex-row items-center justify-between"
          style={{
            height: 44,
            paddingHorizontal: 16,
            pointerEvents: "box-none",
          }}
        >
          <IconButton
            icon={backIcon}
            label="返回书架"
            color={p().accent}
            surface={glassSurface(true, p())}
            onPress={props.onBack}
            testID="reader-back"
          />
          <View
            class="flex-row items-center gap-2"
            style={{ pointerEvents: "box-none" }}
          >
            <IconButton
              icon={searchIcon}
              label="全文搜索"
              color={p().foreground}
              surface={glassSurface(true, p())}
              onPress={props.onOpenSearch}
              testID="reader-search"
            />
            <IconButton
              icon={bookmarkIcon}
              label="书签与笔记"
              color={p().foreground}
              surface={glassSurface(true, p())}
              onPress={props.onOpenNotes}
              testID="reader-notes"
            />
            <IconButton
              icon={tocIcon}
              label="目录"
              color={p().foreground}
              surface={glassSurface(true, p())}
              onPress={props.onOpenToc}
              testID="reader-toc"
            />
            <IconButton
              icon={settingsIcon}
              label="阅读设置"
              color={p().foreground}
              surface={glassSurface(true, p())}
              onPress={props.onOpenSettings}
              testID="reader-settings"
            />
          </View>
        </View>
        <If when={props.historyCanBack() || props.historyCanForward()}>
          <View class="items-center" style={{ paddingTop: 8, pointerEvents: "box-none" }}>
            <View
              testID="reader-history"
              class="flex-row items-center"
              style={{
                gap: 2,
                padding: 4,
                borderRadius: 21,
                ...glassSurface(false, p()),
              }}
            >
              <IconButton
                icon={arrowBackIcon}
                label="后退"
                color={p().foreground}
                size={34}
                iconSize={16}
                surface={{}}
                onPress={() => props.onHistory(-1)}
                disabled={!props.historyCanBack()}
                testID="reader-history-back"
              />
              <IconButton
                icon={arrowForwardIcon}
                label="前进"
                color={p().foreground}
                size={34}
                iconSize={16}
                surface={{}}
                onPress={() => props.onHistory(1)}
                disabled={!props.historyCanForward()}
                testID="reader-history-forward"
              />
            </View>
          </View>
        </If>
        <If when={props.search().results.length > 0 && props.search().query.trim().length > 0}>
          <View class="items-center" style={{ paddingTop: 8, pointerEvents: "box-none" }}>
            <View
              testID="search-nav"
              class="flex-row items-center"
              style={{
                height: 40,
                gap: 12,
                paddingHorizontal: 14,
                borderRadius: 20,
                ...glassSurface(false, p()),
              }}
            >
              <Text
                testID="search-nav-count"
                class="text-xs"
                style={{ color: p().muted }}
              >
                {props.search().hitIndex >= 0
                  ? `${props.search().hitIndex + 1} / ${props.search().results.length}`
                  : `${props.search().results.length} 条`}
              </Text>
              <Text
                testID="search-nav-prev"
                role="button"
                accessibilityLabel="上一个搜索结果"
                onPress={() => props.onStepSearch(-1)}
                class="text-xs active:opacity-70"
                style={{ color: p().accent }}
              >
                上一个
              </Text>
              <Text
                testID="search-nav-next"
                role="button"
                accessibilityLabel="下一个搜索结果"
                onPress={() => props.onStepSearch(1)}
                class="text-xs active:opacity-70"
                style={{ color: p().accent }}
              >
                下一个
              </Text>
              <Text
                testID="search-nav-close"
                role="button"
                accessibilityLabel="清除搜索"
                onPress={props.onClearSearch}
                class="text-xs active:opacity-70"
                style={{ color: p().muted }}
              >
                清除
              </Text>
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}

export function ReaderBottomChrome(props: {
  visible: Accessor<boolean>;
  palette: Accessor<Palette>;
  title: Accessor<string>;
  percent: Accessor<number>;
}) {
  const p = () => props.palette();
  return (
    <If when={props.visible()}>
      <View
        testID="reader-chrome-bottom"
        class="absolute bottom-0 left-0 right-0 z-10 pb-[env(safe-area-inset-bottom)]"
      >
        <View class="items-center px-4" style={{ paddingBottom: 8 }}>
          <View
            class="flex-row items-center justify-center gap-2"
            style={{
              height: 44,
              maxWidth: "100%",
              borderRadius: 22,
              paddingHorizontal: 16,
              ...glassSurface(false, p()),
            }}
          >
            <Text
              class="text-xs"
              allowFontScaling={false}
              style={{ color: p().muted, flexShrink: 1, numberOfLines: 1 }}
            >
              {props.title()}
            </Text>
            <Text
              testID="reader-percent"
              class="text-xs"
              allowFontScaling={false}
              style={{ color: p().muted }}
            >
              {props.percent()}%
            </Text>
          </View>
        </View>
      </View>
    </If>
  );
}

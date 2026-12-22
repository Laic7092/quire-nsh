import { safeArea, Text, View, type Accessor } from "nsh";
import arrowBackIcon from "../icons/arrow-back.svg";
import arrowForwardIcon from "../icons/arrow-forward.svg";
import backIcon from "../icons/back.svg";
import bookmarkIcon from "../icons/bookmark.svg";
import closeIcon from "../icons/close.svg";
import searchIcon from "../icons/search.svg";
import settingsIcon from "../icons/settings.svg";
import tocIcon from "../icons/toc.svg";
import type { Palette } from "../theme";
import { IconButton } from "../ui/IconButton";
import { glassSurface, isMobile } from "../ui/surface";
import type { ReaderSearchState } from "./searchState";

export function ReaderTopChrome(props: {
  visible: Accessor<boolean>;
  palette: Accessor<Palette>;
  onBack: () => void;
  onOpenSearch: () => void;
  onOpenNotes: () => void;
  onOpenToc: () => void;
  onOpenSettings: () => void;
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
          class={`h-11 flex-row items-center gap-2 ${isMobile() ? "justify-end" : "justify-between"}`}
          style={{
            pointerEvents: "box-none",
            paddingLeft: safeArea().left + 16,
            paddingRight: safeArea().right + 16,
          }}
        >
          <If when={!isMobile()}>
            <IconButton
              icon={backIcon}
              label="返回书架"
              color={p().accent}
              surface={glassSurface(true, p())}
              onPress={props.onBack}
              testID="reader-back"
            />
          </If>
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
      </View>
    </If>
  );
}

export function ReaderBottomChrome(props: {
  visible: Accessor<boolean>;
  palette: Accessor<Palette>;
  mode: Accessor<string>;
  title: Accessor<string>;
  percent: Accessor<number>;
  historyCanBack: Accessor<boolean>;
  historyCanForward: Accessor<boolean>;
  onHistory: (delta: number) => void;
  search: Accessor<ReaderSearchState>;
  onStepSearch: (delta: number) => void;
  onClearSearch: () => void;
}) {
  const p = () => props.palette();
  return (
    <If when={props.visible()}>
      <View
        testID="reader-chrome-bottom"
        class="absolute bottom-0 left-0 right-0 z-10 pb-[env(safe-area-inset-bottom)]"
        style={{ pointerEvents: "box-none" }}
      >
        <View
          class="flex-row items-center"
          style={{
            paddingBottom: 8,
            paddingLeft: safeArea().left + 16,
            paddingRight: safeArea().right + 16,
            pointerEvents: "box-none",
          }}
        >
          <View
            class="flex-1 flex-row justify-start"
            style={{ pointerEvents: "box-none" }}
          >
            <If when={props.historyCanBack() || props.historyCanForward()}>
              <View
                testID="reader-history"
                class="h-11 flex-row items-center gap-0.5 rounded-full p-1"
                style={glassSurface(false, p())}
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
            </If>
          </View>
          <View
            class="flex-row justify-center"
            style={{ pointerEvents: "box-none" }}
          >
            <If
              when={
                props.search().results.length > 0 &&
                props.search().query.trim().length > 0
              }
              else={
                <If when={props.mode() === "scroll"}>
                  <View
                    class="h-11 max-w-full flex-row items-center justify-center gap-2 rounded-full px-4"
                    style={glassSurface(false, p())}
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
                </If>
              }
            >
              <View
                testID="search-nav"
                class="h-11 flex-row items-center gap-0.5 rounded-full p-1"
                style={glassSurface(false, p())}
              >
                <IconButton
                  testID="search-nav-prev"
                  icon={arrowBackIcon}
                  label="上一个搜索结果"
                  color={p().foreground}
                  size={34}
                  iconSize={16}
                  surface={{}}
                  onPress={() => props.onStepSearch(-1)}
                />
                <Text
                  testID="search-nav-count"
                  class="px-1 text-xs"
                  style={{ color: p().muted }}
                >
                  {props.search().hitIndex >= 0
                    ? `${props.search().hitIndex + 1} / ${props.search().results.length}`
                    : `${props.search().results.length} 条`}
                </Text>
                <IconButton
                  testID="search-nav-next"
                  icon={arrowForwardIcon}
                  label="下一个搜索结果"
                  color={p().foreground}
                  size={34}
                  iconSize={16}
                  surface={{}}
                  onPress={() => props.onStepSearch(1)}
                />
                <IconButton
                  testID="search-nav-close"
                  icon={closeIcon}
                  label="清除搜索"
                  color={p().muted}
                  size={34}
                  iconSize={16}
                  surface={{}}
                  onPress={props.onClearSearch}
                />
              </View>
            </If>
          </View>
          <View class="flex-1" />
        </View>
      </View>
    </If>
  );
}

// One book: the text itself (seamless, chapter after chapter, or a page at a
// time), the table of contents, the reading settings, and the place the
// reader left off.

import {
  cleanup,
  computed,
  effect,
  Image,
  lifecycle,
  List,
  platform,
  safeArea,
  Scroll,
  setColorScheme,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
  type ImageAsset,
  type ViewStyle,
} from "nsh";
import { Dialog, NavPage } from "nsh/base";
import closeIcon from "./icons/close.svg";
import backIcon from "./icons/back.svg";
import settingsIcon from "./icons/settings.svg";
import tocIcon from "./icons/toc.svg";
import { PagedReader } from "./Paged";
import { SeamlessReader } from "./Seamless";
import {
  clamp,
  type ChapterSource,
  type JumpRequest,
  type PagedApi,
  type PositionReport,
} from "./reading";
import { loadChapter } from "./store";
import { PALETTES, THEME_LABELS } from "./theme";
import type {
  BookMeta,
  BookText,
  PageAnimation,
  ReaderMode,
  ReaderSettings,
  ReaderTheme,
  ReadingProgress,
} from "./types";

export interface ReaderProps {
  meta: BookMeta;
  content: BookText;
  initial: ReadingProgress;
  /** The chapter the reader opens on, already read from the store. */
  initialHtml?: string;
  settings: Accessor<ReaderSettings>;
  onSettings: (settings: ReaderSettings) => void;
  onProgress: (progress: ReadingProgress) => void;
  onBack: () => void;
  /** The system popped the page (a swipe back or the back key), already handled by the stack. */
  onDismiss: () => void;
}

const MODE_LABELS: { mode: ReaderMode; label: string }[] = [
  { mode: "scroll", label: "无缝滚动" },
  { mode: "paged", label: "分页" },
];

const PAGE_ANIMATION_LABELS: { animation: PageAnimation; label: string }[] = [
  { animation: "slide", label: "滑动" },
  { animation: "fade", label: "淡入淡出" },
];

export function Reader(props: ReaderProps) {
  const chapterCount = props.content.chapters.length;
  const startChapter = clamp(Math.round(props.initial.chapter), 0, chapterCount - 1);

  const chapter = signal(startChapter);
  const fraction = signal(clamp(props.initial.fraction, 0, 1));
  const jump = signal<JumpRequest>({ chapter: startChapter, fraction: fraction(), seq: 0 });
  const tocOpen = signal(false);
  const settingsOpen = signal(false);
  const preview = signal<{ src: string; alt?: string } | null>(null);
  const viewerHeight = signal(0);
  // Immersive reading: one tap on the text brings the chrome back.
  const chrome = signal(true);
  const surfaceWidth = signal(0);
  // A press on a link must not also turn the page or toggle the chrome.
  let tapSuppressedUntil = 0;

  // Chapter text arrives on demand: a row asks for it when the list shows it.
  const chapterTexts = new Map<number, string>();
  if (props.initialHtml !== undefined) chapterTexts.set(startChapter, props.initialHtml);
  const chapterPending = new Set<number>();
  const chapterRevision = signal(0);
  const source: ChapterSource = {
    revision: chapterRevision,
    text: (index) => chapterTexts.get(index),
    ensure: (index) => {
      if (chapterTexts.has(index) || chapterPending.has(index)) return;
      chapterPending.add(index);
      void loadChapter(props.meta.id, index)
        .then((html) => {
          chapterPending.delete(index);
          chapterTexts.set(index, html);
          chapterRevision.set(chapterRevision() + 1);
        })
        .catch(() => chapterPending.delete(index));
    },
  };

  const mode = computed(() => props.settings().mode);
  // Liquid Glass is iOS 26's; earlier systems get the plain card pill.
  const liquidGlass = platform.os === "ios" && parseInt(platform.version, 10) >= 26;
  const palette = computed(() => PALETTES[props.settings().theme]);
  // The chrome floats: glass capsules and 44pt round buttons instead of bars.
  // iOS 26 gets the real system material; elsewhere a translucent blur keeps
  // the same glass-like surface.
  function chromeSurface(interactive = false): ViewStyle {
    const p = palette();
    const dark = props.settings().theme === "dark";
    const fallback = {
      borderWidth: liquidGlass ? 0 : 1,
      borderColor: dark ? "rgba(255, 255, 255, 0.14)" : p.border,
      backgroundColor: liquidGlass
        ? "transparent"
        : dark
          ? "rgba(26, 26, 30, 0.82)"
          : "rgba(255, 255, 255, 0.80)",
      backdropFilter: "blur(18px)",
      boxShadow: liquidGlass
        ? []
        : [
            {
              x: 0,
              y: 2,
              blur: 12,
              color: dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.12)",
            },
          ],
    };
    if (!liquidGlass) return fallback;
    return {
      ...fallback,
      glassEffect: interactive ? "regular interactive" : "regular",
    };
  }
  const overallPercent = computed(() => {
    const value = ((chapter() + fraction()) / chapterCount) * 100;
    return Math.min(100, Math.max(0, Math.round(value)));
  });
  const chapterTitle = computed(() => props.content.chapters[chapter()]?.title ?? "");

  let pagedApi: PagedApi | null = null;
  let saveTimer: number | undefined;

  function percentOf(index: number, value: number): number {
    const share = ((index + clamp(value, 0, 1)) / chapterCount) * 100;
    return Math.min(100, Math.max(0, Math.round(share * 10) / 10));
  }

  function saveNow(index = chapter(), value = fraction()) {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    props.onProgress({
      chapter: index,
      fraction: clamp(value, 0, 1),
      percent: percentOf(index, value),
      updatedAt: Date.now(),
    });
  }

  function scheduleSave() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      saveNow();
    }, 400);
  }

  cleanup(() => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
  });

  // iOS and Android draw their controls, alerts and status bar for the
  // appearance in place: follow the reading theme, not just the palette.
  const mobile = platform.os === "ios" || platform.os === "android";
  effect(() => {
    if (mobile) setColorScheme(props.settings().theme === "dark" ? "dark" : "light");
  });
  cleanup(() => {
    if (mobile) setColorScheme("system");
  });

  // A phone can end the app while it sits in the background: keep the last
  // place before it may never come back.
  effect(() => {
    if (lifecycle() === "background") untracked(() => saveNow());
  });

  /** A reading view moved the reader (scrolling, a page turn). */
  function reportPosition(update: PositionReport) {
    if (update.chapter !== undefined && update.chapter !== chapter()) {
      chapter.set(update.chapter);
    }
    if (update.fraction !== undefined) {
      const value = clamp(update.fraction, 0, 1);
      if (Math.abs(value - fraction()) > 0.0005) fraction.set(value);
    }
    scheduleSave();
  }

  function jumpTo(index: number, value: number) {
    const target = clamp(Math.round(index), 0, chapterCount - 1);
    const place = clamp(value, 0, 1);
    jump.set({ chapter: target, fraction: place, seq: jump().seq + 1 });
    chapter.set(target);
    fraction.set(place);
    saveNow(target, place);
  }

  function handleBack() {
    saveNow();
    props.onBack();
  }

  function stepNext() {
    if (mode() === "paged" && pagedApi && pagedApi.next()) return;
    if (chapter() < chapterCount - 1) jumpTo(chapter() + 1, 0);
  }

  function stepPrev() {
    if (mode() === "paged" && pagedApi && pagedApi.prev()) return;
    if (chapter() > 0) jumpTo(chapter() - 1, 1);
  }

  /** An in-text link: jump there, and swallow the press that opened it. */
  function handleLink(target: number) {
    tapSuppressedUntil = Date.now() + 350;
    jumpTo(target, 0);
  }

  function turn(delta: 1 | -1) {
    if (delta > 0) stepNext();
    else stepPrev();
    chrome.set(false);
  }

  /**
   * A tap on the text: the outer quarters turn the page (paged mode), the
   * middle hides or shows the chrome; scroll mode toggles it anywhere.
   */
  function handleTap(x: number) {
    if (Date.now() < tapSuppressedUntil) return;
    if (mode() === "paged") {
      const width = surfaceWidth();
      if (width > 0) {
        if (x < width * 0.25) return turn(-1);
        if (x > width * 0.75) return turn(1);
      }
    }
    chrome.set(!chrome());
  }

  function changeSettings(patch: Partial<ReaderSettings>) {
    props.onSettings({ ...props.settings(), ...patch });
  }

  function stepFontSize(delta: number) {
    const next = Math.min(28, Math.max(13, props.settings().fontSize + delta));
    changeSettings({ fontSize: next });
  }

  function cycleLineHeight() {
    const steps = [1.5, 1.75, 2.0, 2.3];
    const current = props.settings().lineHeight;
    const index = steps.findIndex((value) => Math.abs(value - current) < 0.01);
    changeSettings({ lineHeight: steps[(index + 1) % steps.length] });
  }

  function stepLineHeight(delta: number) {
    const steps = [1.5, 1.75, 2.0, 2.3];
    const current = props.settings().lineHeight;
    const index = steps.findIndex((value) => Math.abs(value - current) < 0.01);
    const next = steps[clamp((index < 0 ? 0 : index) + delta, 0, steps.length - 1)];
    changeSettings({ lineHeight: next });
  }

  function stepPageMargin(delta: number) {
    changeSettings({ pageMargin: clamp(props.settings().pageMargin + delta, 8, 48) });
  }

  function stepParagraphSpacing(delta: number) {
    const next = Math.round((props.settings().paragraphSpacing + delta) * 100) / 100;
    changeSettings({ paragraphSpacing: clamp(next, 0, 2) });
  }

  /** TOC and settings sheets share one header: title on the left, a glass
      round icon button on the right. */
  function sheetHeader(
    title: string,
    closeLabel: string,
    closeTestID: string,
    onClose: () => void,
  ) {
    return (
      <View
        class="flex-row items-center justify-between"
        style={{
          height: 56,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: palette().border,
        }}
      >
        <Text class="text-base font-semibold" style={{ color: palette().foreground }}>
          {title}
        </Text>
        <IconButton
          icon={closeIcon}
          accessibilityLabel={closeLabel}
          color={palette().foreground}
          surface={chromeSurface(true)}
          onPress={onClose}
          testID={closeTestID}
        />
      </View>
    );
  }

  return (
    <NavPage
      title={props.meta.title}
      headerVisible={false}
      onDismiss={() => {
        saveNow();
        props.onDismiss();
      }}
      statusBar={{
        foreground: props.settings().theme === "dark" ? "light" : "dark",
        animated: true,
      }}
      style={{ flex: 1, backgroundColor: palette().background }}
      testID="reader-nav"
    >
    <View
      class="flex-1"
      style={{ backgroundColor: palette().background }}
      testID="reader"
    >
      <View
        class="flex-1 overflow-hidden"
        testID="reader-surface"
        onLayout={(event) => {
          const width = event.bounds.size.width;
          if (Math.abs(width - surfaceWidth()) > 0.5) surfaceWidth.set(width);
        }}
        onPress={(event) => handleTap(event.position.x)}
      >
        <If
          when={mode() === "scroll"}
          else={
            <PagedReader
              chapters={props.content.chapters}
              source={source}
              title={props.meta.title}
              format={props.content.format}
              start={() => ({ chapter: chapter(), fraction: fraction() })}
              jump={jump}
              settings={props.settings}
              palette={palette}
              onPosition={reportPosition}
              onLink={handleLink}
              onImage={(image) => preview.set(image)}
              onTurn={() => chrome.set(false)}
              register={(api) => {
                pagedApi = api;
              }}
            />
          }
        >
          <SeamlessReader
            chapters={props.content.chapters}
            source={source}
            format={props.content.format}
            start={() => ({ chapter: chapter(), fraction: fraction() })}
            jump={jump}
            settings={props.settings}
            palette={palette}
            onPosition={reportPosition}
            onLink={handleLink}
            onImage={(image) => preview.set(image)}
          />
        </If>
      </View>

      <If when={chrome()}>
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
              accessibilityLabel="返回书架"
              color={palette().accent}
              surface={chromeSurface(true)}
              onPress={handleBack}
              testID="reader-back"
            />
            <View
              class="flex-row items-center gap-2"
              style={{ pointerEvents: "box-none" }}
            >
              <IconButton
                icon={tocIcon}
                accessibilityLabel="目录"
                color={palette().foreground}
                surface={chromeSurface(true)}
                onPress={() => tocOpen.set(true)}
                testID="reader-toc"
              />
              <IconButton
                icon={settingsIcon}
                accessibilityLabel="阅读设置"
                color={palette().foreground}
                surface={chromeSurface(true)}
                onPress={() => settingsOpen.set(true)}
                testID="reader-settings"
              />
            </View>
          </View>
        </View>
      </If>

      <If when={chrome() && mode() === "scroll"}>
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
                ...chromeSurface(),
              }}
            >
              <Text
                class="text-xs"
                allowFontScaling={false}
                style={{ color: palette().muted, flexShrink: 1, numberOfLines: 1 }}
              >
                {chapterTitle()}
              </Text>
              <Text
                testID="reader-percent"
                class="text-xs"
                allowFontScaling={false}
                style={{ color: palette().muted }}
              >
                {overallPercent()}%
              </Text>
            </View>
          </View>
        </View>
      </If>

      <Dialog
        open={tocOpen()}
        onOpenChange={(event) => tocOpen.set(event.open)}
        animation="slide"
        presentation="pageSheet"
        grabber
        detents={["large"]}
        class={platform.os === "ios" ? "overflow-hidden" : "overflow-hidden rounded-2xl"}
        style={
          platform.os === "ios"
            ? { flex: 1, backgroundColor: palette().bar }
            : {
                width: "88%",
                height: "72%",
                backgroundColor: palette().bar,
                marginHorizontal: "auto",
                marginVertical: "auto",
              }
        }
        backdropStyle={platform.os === "ios" ? undefined : { backgroundColor: palette().overlay }}
      >
        <If when={tocOpen()}>
          {sheetHeader("目录", "关闭目录", "toc-close", () => tocOpen.set(false))}
          <List
            each={props.content.toc}
            keyExtractor={(item, index) => `${index}`}
            initialScrollIndex={Math.max(
              0,
              props.content.toc.findIndex((entry) => entry.chapter === chapter()),
            )}
            class="flex-1"
            testID="toc-list"
          >
            {(item, index) => (
              <View
                testID={`toc-item-${index()}`}
                role="button"
                onPress={() => {
                  tocOpen.set(false);
                  jumpTo(item().chapter, 0);
                }}
                class="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
                style={{
                  borderBottomWidth: 1,
                  borderColor: palette().border,
                  backgroundColor:
                    item().chapter === chapter() ? `${palette().accent}14` : "transparent",
                }}
              >
                <Text class="text-xs" style={{ width: 34, textAlign: "right", color: palette().muted }}>
                  {item().chapter + 1}
                </Text>
                <Text
                  class="flex-1 text-sm"
                  style={{
                    color: item().chapter === chapter() ? palette().accent : palette().foreground,
                    fontWeight: item().chapter === chapter() ? "600" : "normal",
                    numberOfLines: 2,
                  }}
                >
                  {item().title}
                </Text>
              </View>
            )}
          </List>
        </If>
      </Dialog>

      <Dialog
        open={settingsOpen()}
        onOpenChange={(event) => settingsOpen.set(event.open)}
        animation="slide"
        presentation="pageSheet"
        grabber
        detents={["medium", "large"]}
        defaultDetent="large"
        class={platform.os === "ios" ? "overflow-hidden" : "overflow-hidden rounded-2xl"}
        style={
          platform.os === "ios"
            ? { flex: 1, backgroundColor: palette().bar }
            : {
                width: "86%",
                backgroundColor: palette().bar,
                marginHorizontal: "auto",
                marginVertical: "auto",
              }
        }
        backdropStyle={platform.os === "ios" ? undefined : { backgroundColor: palette().overlay }}
      >
        <If when={settingsOpen()}>
          <View testID="settings-sheet">
            {sheetHeader("阅读设置", "关闭设置", "settings-close", () => settingsOpen.set(false))}
            <View style={{ padding: 16, gap: 14 }}>
              <View class="flex-row" style={{ gap: 10 }}>
                <View class="flex-1" style={{ gap: 6 }}>
                  <Text class="text-xs" style={{ color: palette().muted }}>
                    翻页方式
                  </Text>
                  <View
                    class="flex-row"
                    style={{
                      height: 36,
                      borderWidth: 1,
                      borderColor: palette().border,
                      borderRadius: 10,
                      overflow: "hidden",
                    }}
                  >
                    <Each of={MODE_LABELS} key={(entry) => entry.mode}>
                      {(entry) => (
                        <View
                          testID={`mode-${entry().mode}`}
                          role="button"
                          onPress={() => changeSettings({ mode: entry().mode })}
                          class="flex-1 items-center justify-center active:opacity-75"
                          style={{
                            backgroundColor:
                              props.settings().mode === entry().mode
                                ? palette().accent
                                : "transparent",
                          }}
                        >
                          <Text
                            class="text-sm"
                            style={{
                              color:
                                props.settings().mode === entry().mode
                                  ? palette().accentForeground
                                  : palette().foreground,
                            }}
                          >
                            {entry().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>

                <If when={props.settings().mode === "paged"}>
                  <View class="flex-1" style={{ gap: 6 }}>
                    <Text class="text-xs" style={{ color: palette().muted }}>
                      翻页动画
                    </Text>
                    <View
                      class="flex-row"
                      style={{
                        height: 36,
                        borderWidth: 1,
                        borderColor: palette().border,
                        borderRadius: 10,
                        overflow: "hidden",
                      }}
                    >
                      <Each of={PAGE_ANIMATION_LABELS} key={(entry) => entry.animation}>
                        {(entry) => (
                          <View
                            testID={`page-animation-${entry().animation}`}
                            role="button"
                            onPress={() => changeSettings({ pageAnimation: entry().animation })}
                            class="flex-1 items-center justify-center active:opacity-75"
                            style={{
                              backgroundColor:
                                props.settings().pageAnimation === entry().animation
                                  ? palette().accent
                                  : "transparent",
                            }}
                          >
                            <Text
                              class="text-sm"
                              style={{
                                color:
                                  props.settings().pageAnimation === entry().animation
                                    ? palette().accentForeground
                                    : palette().foreground,
                              }}
                            >
                              {entry().label}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>
              </View>

              <View class="flex-row items-center" style={{ gap: 10 }}>
                <Text class="text-xs" style={{ color: palette().muted, width: 28 }}>
                  背景
                </Text>
                <View class="flex-1 flex-row" style={{ gap: 8 }}>
                  <Each of={THEME_LABELS} key={(entry) => entry.theme}>
                    {(entry) => (
                      <View
                        testID={`theme-${entry().theme}`}
                        role="button"
                        onPress={() => changeSettings({ theme: entry().theme as ReaderTheme })}
                        class="flex-1 flex-row items-center justify-center gap-1.5 active:opacity-75"
                        style={{
                          height: 40,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor:
                            props.settings().theme === entry().theme
                              ? palette().accent
                              : palette().border,
                          backgroundColor:
                            props.settings().theme === entry().theme
                              ? `${palette().accent}14`
                              : "transparent",
                        }}
                      >
                        <View
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 8,
                            backgroundColor: PALETTES[entry().theme].background,
                            borderWidth: 1,
                            borderColor: PALETTES[entry().theme].border,
                          }}
                        />
                        <Text
                          class="text-xs"
                          style={{
                            color:
                              props.settings().theme === entry().theme
                                ? palette().accent
                                : palette().foreground,
                          }}
                        >
                          {entry().label}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </View>

              <View style={{ gap: 8 }}>
                <View class="flex-row" style={{ gap: 10 }}>
                  <View
                    class="flex-1"
                    style={{
                      padding: 10,
                      gap: 8,
                      borderRadius: 12,
                      backgroundColor: palette().card,
                      borderWidth: 1,
                      borderColor: palette().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: palette().muted }}>
                      字号
                    </Text>
                    <View class="flex-row items-center justify-between">
                      <BarButton
                        label="A−"
                        accessibilityLabel="缩小字号"
                        color={palette().foreground}
                        onPress={() => stepFontSize(-1)}
                        testID="font-smaller"
                      />
                      <Text
                        class="text-sm font-medium"
                        style={{ color: palette().foreground, width: 28, textAlign: "center" }}
                      >
                        {props.settings().fontSize}
                      </Text>
                      <BarButton
                        label="A＋"
                        accessibilityLabel="放大字号"
                        color={palette().foreground}
                        onPress={() => stepFontSize(1)}
                        testID="font-larger"
                      />
                    </View>
                  </View>

                  <View
                    class="flex-1"
                    style={{
                      padding: 10,
                      gap: 8,
                      borderRadius: 12,
                      backgroundColor: palette().card,
                      borderWidth: 1,
                      borderColor: palette().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: palette().muted }}>
                      行距
                    </Text>
                    <View class="flex-row items-center justify-between">
                      <BarButton
                        label="−"
                        accessibilityLabel="减小行距"
                        color={palette().foreground}
                        onPress={() => stepLineHeight(-1)}
                        testID="line-height-smaller"
                      />
                      <BarButton
                        label={`${props.settings().lineHeight.toFixed(2).replace(/0$/, "")} 倍`}
                        accessibilityLabel="行距"
                        color={palette().foreground}
                        onPress={cycleLineHeight}
                        testID="line-height"
                      />
                      <BarButton
                        label="＋"
                        accessibilityLabel="增大行距"
                        color={palette().foreground}
                        onPress={() => stepLineHeight(1)}
                        testID="line-height-larger"
                      />
                    </View>
                  </View>
                </View>

                <View class="flex-row" style={{ gap: 10 }}>
                  <View
                    class="flex-1"
                    style={{
                      padding: 10,
                      gap: 8,
                      borderRadius: 12,
                      backgroundColor: palette().card,
                      borderWidth: 1,
                      borderColor: palette().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: palette().muted }}>
                      页边距
                    </Text>
                    <View class="flex-row items-center justify-between">
                      <BarButton
                        label="−"
                        accessibilityLabel="减小页边距"
                        color={palette().foreground}
                        onPress={() => stepPageMargin(-2)}
                        testID="margin-smaller"
                      />
                      <Text
                        class="text-sm font-medium"
                        style={{ color: palette().foreground, width: 32, textAlign: "center" }}
                      >
                        {props.settings().pageMargin}
                      </Text>
                      <BarButton
                        label="＋"
                        accessibilityLabel="增大页边距"
                        color={palette().foreground}
                        onPress={() => stepPageMargin(2)}
                        testID="margin-larger"
                      />
                    </View>
                  </View>

                  <View
                    class="flex-1"
                    style={{
                      padding: 10,
                      gap: 8,
                      borderRadius: 12,
                      backgroundColor: palette().card,
                      borderWidth: 1,
                      borderColor: palette().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: palette().muted }}>
                      段间距
                    </Text>
                    <View class="flex-row items-center justify-between">
                      <BarButton
                        label="−"
                        accessibilityLabel="减小段间距"
                        color={palette().foreground}
                        onPress={() => stepParagraphSpacing(-0.25)}
                        testID="spacing-smaller"
                      />
                      <Text
                        class="text-sm font-medium"
                        style={{ color: palette().foreground, width: 50, textAlign: "center" }}
                      >
                        {props.settings().paragraphSpacing.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} 行
                      </Text>
                      <BarButton
                        label="＋"
                        accessibilityLabel="增大段间距"
                        color={palette().foreground}
                        onPress={() => stepParagraphSpacing(0.25)}
                        testID="spacing-larger"
                      />
                    </View>
                  </View>
                </View>
              </View>
            </View>
          </View>
        </If>
      </Dialog>

      <Dialog
        open={preview() !== null}
        onOpenChange={(event) => {
          if (!event.open) preview.set(null);
        }}
        presentation="fullScreen"
        statusBar={{ hidden: true }}
        class="bg-black"
      >
        <If when={preview() !== null}>
          <View
            class="flex-1 bg-black"
            onLayout={(event) => viewerHeight.set(event.bounds.size.height)}
          >
            <Scroll
              class="flex-1"
              contentStyle={{ flexGrow: 1, justifyContent: "center" }}
              maximumZoomScale={4}
              centerContent
              bouncesZoom
              scrollbar={false}
            >
              <Image
                src={preview()?.src ?? ""}
                style={{
                  width: "100%",
                  height: Math.max(1, viewerHeight()),
                  objectFit: "contain",
                }}
              />
            </Scroll>
            <View
              class="absolute top-0 right-0"
              style={{ paddingTop: safeArea().top + 12, paddingRight: 12 }}
            >
              <View
                role="button"
                accessibilityLabel="关闭图片"
                onPress={() => preview.set(null)}
                hitSlop={8}
                class="rounded-full bg-white/15 px-4 py-2 active:bg-white/25"
              >
                <Text class="text-sm text-white" allowFontScaling={false}>
                  完成
                </Text>
              </View>
            </View>
          </View>
        </If>
      </Dialog>
    </View>
    </NavPage>
  );
}

function IconButton(props: {
  icon: ImageAsset;
  accessibilityLabel: string;
  color: string;
  onPress: () => void;
  surface?: ViewStyle;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      hitSlop={6}
      class="items-center justify-center active:opacity-60"
      style={{ width: 44, height: 44, borderRadius: 22, ...props.surface }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{ width: 22, height: 22, tintColor: props.color }}
        fadeDuration={0}
      />
    </View>
  );
}

function BarButton(props: {
  label: string;
  accessibilityLabel?: string;
  color: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center rounded-lg active:opacity-70"
      style={{
        minWidth: 30,
        height: 30,
        paddingHorizontal: 6,
        backgroundColor: "rgba(127, 127, 127, 0.12)",
      }}
    >
      <Text
        class="text-sm font-medium"
        allowFontScaling={false}
        style={{ color: props.color }}
      >
        {props.label}
      </Text>
    </View>
  );
}

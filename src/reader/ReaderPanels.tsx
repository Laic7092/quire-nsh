import {
  effect,
  Image,
  Keyboard,
  List,
  safeArea,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type Accessor,
} from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import closeIcon from "../icons/close.svg";
import searchIcon from "../icons/search.svg";
import type { BookAnnotation } from "../annotations";
import type { SearchHit } from "../search";
import { PALETTES, type Palette } from "../theme";
import type { TocEntry } from "../types";
import { IconButton } from "../ui/IconButton";
import { CenterDialog, FullscreenDialog } from "../ui/Overlay";
import { Sheet } from "../ui/Sheet";
import { glassSurface, glassTintSurface } from "../ui/surface";
import { TextButton } from "../ui/TextButton";
import type { ReaderSearchState } from "./searchState";

function snippetParts(hit: SearchHit): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;
  for (const range of hit.ranges) {
    const start = Math.max(cursor, Math.min(hit.snippet.length, range.start));
    const end = Math.max(start, Math.min(hit.snippet.length, range.end));
    if (start > cursor) parts.push({ text: hit.snippet.slice(cursor, start), match: false });
    if (end > start) parts.push({ text: hit.snippet.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < hit.snippet.length) {
    parts.push({ text: hit.snippet.slice(cursor), match: false });
  }
  return parts;
}

export function TocSheet(props: {
  open: Accessor<boolean>;
  toc: TocEntry[];
  chapter: Accessor<number>;
  palette: Accessor<Palette>;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onSelect: (entry: TocEntry) => void;
}) {
  const p = () => props.palette();
  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title="目录"
      closeLabel="关闭目录"
      closeTestID="toc-close"
      onClose={props.onClose}
      height="tall"
      background={p().bar}
      foreground={p().foreground}
      border={p().border}
      overlay={p().overlay}
      closeSurface={glassSurface(true, p())}
    >
      <If when={props.open()}>
        <List
          keyboardDismissMode="interactive"
          each={props.toc}
          keyExtractor={(_, index) => `${index}`}
          initialScrollIndex={Math.max(
            0,
            props.toc.findIndex((entry) => entry.chapter === props.chapter()),
          )}
          class="flex-1"
          testID="toc-list"
        >
          {(item, index) => (
            <View
              testID={`toc-item-${index()}`}
              role="button"
              accessibilityLabel={`跳转到 ${item().title}`}
              onPress={() => props.onSelect(item())}
              class="flex-row items-center gap-3 px-4 py-3.5 active:opacity-70"
              style={{
                borderBottomWidth: 1,
                borderColor: p().border,
                backgroundColor:
                  item().chapter === props.chapter() ? `${p().accent}14` : "transparent",
              }}
            >
              <Text class="text-xs" style={{ width: 34, textAlign: "right", color: p().muted }}>
                {item().chapter + 1}
              </Text>
              <Text
                class="flex-1 text-sm"
                style={{
                  color: item().chapter === props.chapter() ? p().accent : p().foreground,
                  fontWeight: item().chapter === props.chapter() ? "600" : "normal",
                  numberOfLines: 2,
                }}
              >
                {item().title}
              </Text>
            </View>
          )}
        </List>
      </If>
    </Sheet>
  );
}

export function AnnotationsSheet(props: {
  open: Accessor<boolean>;
  chapters: { title: string }[];
  bookmarks: Accessor<BookAnnotation[]>;
  marks: Accessor<BookAnnotation[]>;
  bookmarkHere: Accessor<boolean>;
  palette: Accessor<Palette>;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onAddBookmark: () => void;
  onRemove: (id: string) => void;
  onJump: (chapter: number, fraction: number) => void;
}) {
  const p = () => props.palette();
  const tab = signal<"bookmarks" | "marks">("bookmarks");
  let wasOpen = false;
  effect(() => {
    const open = props.open();
    if (open && !wasOpen) {
      untracked(() => {
        tab.set(
          props.bookmarks().length === 0 && props.marks().length > 0
            ? "marks"
            : "bookmarks",
        );
      });
    }
    wasOpen = open;
  });
  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title="书签与笔记"
      closeLabel="关闭书签与笔记"
      closeTestID="notes-close"
      onClose={props.onClose}
      height="tall"
      background={p().bar}
      foreground={p().foreground}
      border={p().border}
      overlay={p().overlay}
      closeSurface={glassSurface(true, p())}
    >
      <If when={props.open()}>
        <View testID="notes-sheet" class="flex-1">
          <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
            <Tabs
              orientation="horizontal"
              class="flex-row rounded-xl border border-border bg-muted p-1"
              indicatorClass="inset-y-1 rounded-lg bg-card"
              accessibilityLabel="书签与笔记"
            >
              <Tab
                testID="notes-tab-bookmarks"
                selected={tab() === "bookmarks"}
                onPress={() => tab.set("bookmarks")}
                class="flex-1 items-center justify-center rounded-lg py-1.5"
              >
                <Text class="text-sm font-medium text-foreground">
                  {`书签 ${props.bookmarks().length}`}
                </Text>
              </Tab>
              <Tab
                testID="notes-tab-marks"
                selected={tab() === "marks"}
                onPress={() => tab.set("marks")}
                class="flex-1 items-center justify-center rounded-lg py-1.5"
              >
                <Text class="text-sm font-medium text-foreground">
                  {`高亮与笔记 ${props.marks().length}`}
                </Text>
              </Tab>
            </Tabs>
          </View>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View style={{ padding: 16, gap: 12 }}>
              <If when={tab() === "bookmarks"}>
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-muted-foreground">
                    {props.bookmarkHere() ? "当前页已添加书签" : "给当前页添加书签"}
                  </Text>
                  <TextButton
                    testID="bookmark-add"
                    label={props.bookmarkHere() ? "已添加" : "添加书签"}
                    color={p().accent}
                    disabled={props.bookmarkHere()}
                    onPress={props.onAddBookmark}
                  />
                </View>
                <If
                  when={props.bookmarks().length > 0}
                  else={
                    <Text class="text-sm" style={{ color: p().muted }}>
                      还没有书签
                    </Text>
                  }
                >
                  <Each of={props.bookmarks()} key={(item) => item.id}>
                    {(item) => (
                      <View
                        class="flex-row items-center"
                        style={{
                          gap: 8,
                          paddingVertical: 8,
                          borderBottomWidth: 1,
                          borderColor: p().border,
                        }}
                      >
                        <View
                          testID={`annotation-${item().id}`}
                          role="button"
                          accessibilityLabel="书签"
                          onPress={() => {
                            props.onClose();
                            props.onJump(item().chapter, item().fraction);
                          }}
                          class="flex-1 active:opacity-70"
                          style={{ gap: 2 }}
                        >
                          <Text
                            class="text-sm"
                            style={{ color: p().foreground, numberOfLines: 1 }}
                          >
                            {props.chapters[item().chapter]?.title ||
                              `第 ${item().chapter + 1} 章`}
                          </Text>
                          <Text class="text-xs" style={{ color: p().muted }}>
                            {`${Math.round(item().fraction * 100)}%`}
                          </Text>
                        </View>
                        <IconButton
                          testID={`annotation-delete-${item().id}`}
                          icon={closeIcon}
                          label="删除书签"
                          color={p().muted}
                          onPress={() => props.onRemove(item().id)}
                          size={32}
                        />
                      </View>
                    )}
                  </Each>
                </If>
              </If>

              <If when={tab() === "marks"}>
                <If
                  when={props.marks().length > 0}
                  else={
                    <Text class="text-sm" style={{ color: p().muted }}>
                      还没有高亮或笔记
                    </Text>
                  }
                >
                  <Each of={props.marks()} key={(item) => item.id}>
                    {(item) => (
                      <View
                        class="flex-row"
                        style={{
                          gap: 8,
                          paddingVertical: 8,
                          borderBottomWidth: 1,
                          borderColor: p().border,
                        }}
                      >
                        <View
                          testID={`annotation-${item().id}`}
                          role="button"
                          accessibilityLabel={item().kind === "note" ? "笔记" : "高亮"}
                          onPress={() => {
                            props.onClose();
                            props.onJump(item().chapter, item().fraction);
                          }}
                          class="flex-1 active:opacity-70"
                          style={{ gap: 3 }}
                        >
                          <Text class="text-xs" style={{ color: p().accent }}>
                            {item().kind === "note" ? "笔记" : "高亮"}
                          </Text>
                          <Text
                            class="text-sm"
                            style={{ color: p().foreground, numberOfLines: 3 }}
                          >
                            {item().text}
                          </Text>
                          <If when={!!item().note}>
                            <Text
                              testID={`annotation-note-${item().id}`}
                              class="text-xs"
                              style={{ color: p().muted, numberOfLines: 3 }}
                            >
                              {item().note ?? ""}
                            </Text>
                          </If>
                        </View>
                        <IconButton
                          testID={`annotation-delete-${item().id}`}
                          icon={closeIcon}
                          label="删除标注"
                          color={p().muted}
                          onPress={() => props.onRemove(item().id)}
                          size={32}
                        />
                      </View>
                    )}
                  </Each>
                </If>
              </If>
            </View>
          </Scroll>
        </View>
      </If>
    </Sheet>
  );
}

export function SearchSheet(props: {
  open: Accessor<boolean>;
  search: Accessor<ReaderSearchState>;
  results: Accessor<SearchHit[]>;
  summary: Accessor<string>;
  palette: Accessor<Palette>;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  onRun: () => void;
  onStop: () => void;
  onStep: (delta: number) => void;
  onJump: (hit: SearchHit, index: number) => void;
  onShowMore: () => void;
}) {
  const p = () => props.palette();
  const s = () => props.search();
  return (
    <Sheet
      open={props.open()}
      onOpenChange={(open) => {
        props.onOpenChange(open);
      }}
      title="全文搜索"
      closeLabel="关闭搜索"
      closeTestID="search-close"
      onClose={props.onClose}
      height="tall"
      background={p().bar}
      foreground={p().foreground}
      border={p().border}
      overlay={p().overlay}
      closeSurface={glassSurface(true, p())}
    >
      <If when={props.open()}>
        <View testID="search-sheet" style={{ flex: 1 }}>
          <View
            style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}
            onPress={() => Keyboard.dismiss()}
          >
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <Input
                testID="search-input"
                value={s().query}
                placeholder="输入要查找的文字"
                onChange={(event) => props.onQueryChange(event.value)}
                onSubmit={props.onSubmit}
                class="flex-1 rounded-xl border px-3 py-2 text-sm"
                style={{
                  color: p().foreground,
                  borderColor: p().border,
                  backgroundColor: p().card,
                }}
              />
              <IconButton
                testID="search-submit"
                icon={searchIcon}
                label={s().searching ? "重新搜索" : "搜索"}
                color={p().accentForeground}
                onPress={props.onRun}
                disabled={s().query.trim().length === 0}
                size={40}
                surface={glassTintSurface(p().accent, true, p())}
              />
            </View>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <Text
                testID="search-summary"
                class="flex-1 text-xs"
                style={{ color: p().muted }}
              >
                {props.summary()}
              </Text>
              <If when={s().searching}>
                <Text
                  testID="search-stop"
                  role="button"
                  accessibilityLabel="停止搜索"
                  onPress={props.onStop}
                  class="text-xs active:opacity-70"
                  style={{ color: p().accent }}
                >
                  停止
                </Text>
              </If>
            </View>
            <If when={s().results.length > 0}>
              <View class="flex-row items-center" style={{ gap: 12 }}>
                <Text
                  testID="search-position"
                  class="flex-1 text-xs"
                  style={{ color: p().muted }}
                >
                  {s().hitIndex >= 0
                    ? `${s().hitIndex + 1} / ${s().results.length}`
                    : `${s().results.length} 条`}
                </Text>
                <Text
                  testID="search-prev"
                  role="button"
                  accessibilityLabel="上一个结果"
                  onPress={() => props.onStep(-1)}
                  class="text-xs active:opacity-70"
                  style={{ color: p().accent }}
                >
                  上一个
                </Text>
                <Text
                  testID="search-next"
                  role="button"
                  accessibilityLabel="下一个结果"
                  onPress={() => props.onStep(1)}
                  class="text-xs active:opacity-70"
                  style={{ color: p().accent }}
                >
                  下一个
                </Text>
              </View>
            </If>
          </View>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View testID="search-results" style={{ paddingHorizontal: 16, paddingBottom: 24 }}>
              <Each
                of={props.results()}
                key={(hit, index) => `${hit.chapter}:${hit.offset}:${index}`}
              >
                {(hit, index) => (
                  <View
                    testID={`search-result-${index()}`}
                    role="button"
                    accessibilityLabel="搜索结果"
                    onPress={() => props.onJump(hit(), index())}
                    class="active:opacity-70"
                    style={{
                      gap: 3,
                      paddingVertical: 10,
                      borderBottomWidth: 1,
                      borderColor: p().border,
                    }}
                  >
                    <Text class="text-xs" style={{ color: p().accent, numberOfLines: 1 }}>
                      {`${hit().chapter + 1} · ${Math.round(hit().fraction * 100)}% · ${
                        hit().title || `第 ${hit().chapter + 1} 章`
                      }`}
                    </Text>
                    <Text
                      class="text-sm"
                      style={{ color: p().foreground, numberOfLines: 2 }}
                    >
                      {snippetParts(hit()).map((part) =>
                        part.match ? (
                          <Text
                            style={{
                              color: p().foreground,
                              fontWeight: "600",
                              backgroundColor: `${p().accent}33`,
                            }}
                          >
                            {part.text}
                          </Text>
                        ) : (
                          part.text
                        ),
                      )}
                    </Text>
                  </View>
                )}
              </Each>
              <If when={props.results().length < s().results.length}>
                <View
                  testID="search-more"
                  role="button"
                  accessibilityLabel="显示更多结果"
                  onPress={props.onShowMore}
                  class="items-center active:opacity-70"
                  style={{ paddingVertical: 14 }}
                >
                  <Text class="text-xs" style={{ color: p().accent }}>
                    {`显示更多（还有 ${
                      s().results.length - props.results().length
                    } 条）`}
                  </Text>
                </View>
              </If>
            </View>
          </Scroll>
        </View>
      </If>
    </Sheet>
  );
}

export function NoteSheet(props: {
  open: Accessor<boolean>;
  target: Accessor<{ text: string } | null>;
  draft: Accessor<string>;
  palette: Accessor<Palette>;
  onOpenChange: (open: boolean) => void;
  onClose: () => void;
  onDraftChange: (value: string) => void;
  onSave: () => void;
}) {
  const p = () => props.palette();
  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title="笔记"
      closeLabel="关闭笔记"
      closeTestID="note-close"
      onClose={props.onClose}
      onConfirm={() => {
        if (props.draft().trim().length === 0) props.onClose();
        else props.onSave();
      }}
      confirmLabel="保存笔记"
      confirmTestID="note-save"
      detents={["medium", "large"]}
      background={p().bar}
      foreground={p().foreground}
      border={p().border}
      overlay={p().overlay}
      closeSurface={glassSurface(true, p())}
    >
      <If when={props.open()}>
        <View testID="note-sheet" onPress={() => Keyboard.dismiss()}>
          <View style={{ padding: 16, gap: 12 }}>
            <If when={props.target() !== null}>
              <Text
                class="text-sm"
                style={{ color: p().muted, numberOfLines: 3 }}
              >
                {`“${props.target()?.text.trim() ?? ""}”`}
              </Text>
            </If>
            <Input
              testID="note-input"
              multiline
              value={props.draft()}
              placeholder="写点笔记…"
              onChange={(event) => props.onDraftChange(event.value)}
              class="rounded-xl border px-3 py-2 text-sm"
              style={{
                minHeight: 120,
                color: p().foreground,
                borderColor: p().border,
                backgroundColor: p().card,
              }}
            />

          </View>
        </View>
      </If>
    </Sheet>
  );
}

export function ReaderNotice(props: {
  message: Accessor<string | null>;
  palette: Accessor<Palette>;
  onClose: () => void;
}) {
  const p = () => props.palette();
  return (
    <CenterDialog open={props.message() !== null} testID="reader-notice">
      <View class="items-center" style={{ gap: 14 }}>
        <Text
          testID="reader-notice-text"
          class="text-sm"
          style={{ color: p().foreground, textAlign: "center" }}
        >
          {props.message() ?? ""}
        </Text>
        <View
          testID="reader-notice-close"
          role="button"
          onPress={props.onClose}
          class="rounded-lg px-4 py-2 active:opacity-70"
          style={{ backgroundColor: p().accent }}
        >
          <Text class="text-sm font-medium" style={{ color: p().accentForeground }}>
            知道了
          </Text>
        </View>
      </View>
    </CenterDialog>
  );
}

export function ImagePreview(props: {
  image: Accessor<{ src: string; alt?: string } | null>;
  height: Accessor<number>;
  onHeightChange: (height: number) => void;
  onClose: () => void;
}) {
  return (
    <FullscreenDialog
      open={props.image() !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      background="#000000"
      statusBarHidden
    >
      <If when={props.image() !== null}>
        <View
          class="flex-1 bg-black"
          onLayout={(event) => props.onHeightChange(event.bounds.size.height)}
        >
          <Scroll
            keyboardDismissMode="interactive"
            class="flex-1"
            contentStyle={{ flexGrow: 1, justifyContent: "center" }}
            maximumZoomScale={4}
            centerContent
            bouncesZoom
            scrollbar={false}
          >
            <Image
              src={props.image()?.src ?? ""}
              style={{
                width: "100%",
                height: Math.max(1, props.height()),
                objectFit: "contain",
              }}
            />
          </Scroll>
          <View
            class="absolute top-0 right-0"
            style={{ paddingTop: safeArea().top + 12, paddingRight: 12 }}
          >
            <IconButton
              icon={closeIcon}
              label="关闭图片"
              color="#ffffff"
              onPress={props.onClose}
              surface={glassSurface(true, PALETTES.dark)}
            />
          </View>
        </View>
      </If>
    </FullscreenDialog>
  );
}

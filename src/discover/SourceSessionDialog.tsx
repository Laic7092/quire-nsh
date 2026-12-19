// Editing a book source's stored variable (as key/value pairs) and cookie jar.

import { effect, Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import checkIcon from "../icons/check.svg";
import closeIcon from "../icons/close.svg";
import {
  clearSourceCookies,
  getCookieHeader,
  importWebViewCapture,
} from "../legado/engine";
import {
  saveSourceSession,
  sourceLoginUrl,
  sourceSessionSupport,
  sourceVariableHint,
  sourceVariableOf,
} from "../legado/sources";
import type { BookSourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import { IconButton } from "../ui/IconButton";
import { Sheet } from "../ui/Sheet";
import { TextButton } from "../ui/TextButton";
import { SourceWebView, type WebPage } from "./SourceWebView";

interface PairRow {
  id: number;
  key: string;
  value: string;
}

let rowSeq = 0;

function nextRow(key = "", value = ""): PairRow {
  rowSeq += 1;
  return { id: rowSeq, key, value };
}

function parseVariable(raw: string): {
  mode: "pairs" | "raw";
  rows: PairRow[];
  raw: string;
} {
  const text = raw.trim();
  if (!text) return { mode: "pairs", rows: [], raw: "" };
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const rows = Object.entries(value as Record<string, unknown>).map(([key, item]) =>
        nextRow(key, typeof item === "string" ? item : JSON.stringify(item)),
      );
      return { mode: "pairs", rows, raw: text };
    }
  } catch {
    // not JSON; edit as raw text
  }
  return { mode: "raw", rows: [], raw: text };
}

function parseCookie(raw: string): PairRow[] {
  return raw
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const sep = part.indexOf("=");
      if (sep < 0) return nextRow(part.trim(), "");
      return nextRow(part.slice(0, sep).trim(), part.slice(sep + 1).trim());
    });
}

export function SourceSessionDialog(props: {
  open: Accessor<boolean>;
  source: Accessor<BookSourceEntry | null>;
  onOpenChange: (open: boolean) => void;
  onSaved: (sources: BookSourceEntry[]) => void;
}) {
  const showVariable = signal(false);
  const showCookie = signal(false);
  const variableHint = signal("");
  const variableMode = signal<"pairs" | "raw">("pairs");
  const variableRows = signal<PairRow[]>([]);
  const variableRaw = signal("");
  const cookieRows = signal<PairRow[]>([]);
  const busy = signal(false);
  const note = signal("");
  const web = signal<WebPage | null>(null);
  let loadedId = "";

  effect(() => {
    const source = props.source();
    if (!source) return;
    if (loadedId !== source.id) {
      loadedId = source.id;
      const support = sourceSessionSupport(source);
      showVariable.set(support.variable);
      showCookie.set(support.cookie);
      variableHint.set(sourceVariableHint(source));
      const parsed = parseVariable(sourceVariableOf(source));
      variableMode.set(parsed.mode);
      variableRows.set(parsed.rows);
      variableRaw.set(parsed.raw);
      cookieRows.set([]);
      note.set("");
      web.set(null);
    }
    if (showCookie()) {
      void getCookieHeader(source.json, source.url).then((value) => {
        if (props.source()?.id === source.id) cookieRows.set(parseCookie(value));
      });
    }
  });

  function updateVariableRow(id: number, patch: Partial<PairRow>) {
    variableRows.set(
      variableRows().map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }

  function removeVariableRow(id: number) {
    variableRows.set(variableRows().filter((row) => row.id !== id));
  }

  function updateCookieRow(id: number, patch: Partial<PairRow>) {
    cookieRows.set(cookieRows().map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function removeCookieRow(id: number) {
    cookieRows.set(cookieRows().filter((row) => row.id !== id));
  }

  function serializeVariable(): string {
    if (variableMode() === "raw") return variableRaw().trim();
    const value: Record<string, string> = {};
    for (const row of variableRows()) {
      const key = row.key.trim();
      if (key) value[key] = row.value;
    }
    return Object.keys(value).length > 0 ? JSON.stringify(value) : "";
  }

  function serializeCookie(): string {
    return cookieRows()
      .filter((row) => row.key.trim().length > 0)
      .map((row) => `${row.key.trim()}=${row.value.trim()}`)
      .join("; ");
  }

  function canWebLogin(): boolean {
    const source = props.source();
    return !!source && sourceLoginUrl(source) !== null;
  }

  async function syncWebLogin(
    source: BookSourceEntry,
    capture: { url: string; title: string; html: string; cookie: string },
  ) {
    note.set("正在同步网页登录状态…");
    try {
      await importWebViewCapture(source.json, source.url, capture, false);
      if (props.source()?.id === source.id) {
        const value = await getCookieHeader(source.json, source.url);
        const rows = parseCookie(value);
        cookieRows.set(rows);
        note.set(
          rows.length > 0
            ? `已同步网页登录状态（${rows.length} 个 Cookie），可以关闭后重试。`
            : "已读取网页 Cookie，但引擎中没有可用的 Cookie。",
        );
      }
    } catch (error) {
      note.set(messageOf(error));
    }
  }

  function openWebLogin() {
    const source = props.source();
    if (!source) return;
    const url = sourceLoginUrl(source);
    if (!url) return;
    note.set("");
    web.set({
      url,
      title: `登录 ${source.name}`,
      note: "在网页里完成登录或验证，然后点“完成”。Cookie 会同步给这个书源。",
      harvest: true,
      onDone: (capture) => {
        void syncWebLogin(source, capture);
      },
    });
  }

  async function clearCookies() {
    const source = props.source();
    if (!source || busy()) return;
    busy.set(true);
    note.set("");
    try {
      await clearSourceCookies(source.json);
      cookieRows.set([]);
      note.set("已清除这个书源的 Cookie。");
    } catch (error) {
      note.set(messageOf(error));
    }
    busy.set(false);
  }

  async function save() {
    const source = props.source();
    if (!source || busy()) return;
    busy.set(true);
    note.set("");
    try {
      const variable = showVariable() ? serializeVariable() : null;
      const cookie = showCookie() ? serializeCookie() : null;
      const list = await saveSourceSession(source, variable, cookie);
      props.onSaved(list);
      props.onOpenChange(false);
    } catch (error) {
      note.set(messageOf(error));
    }
    busy.set(false);
  }

  const title = () => {
    const name = props.source()?.name || "书源";
    if (showVariable() && showCookie()) return `${name} · 变量与 Cookie`;
    if (showVariable()) return `${name} · 变量`;
    if (showCookie()) return `${name} · Cookie`;
    return name;
  };

  return (
    <>
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title={title()}
      closeLabel="关闭"
      closeTestID="source-session-close"
      onClose={() => props.onOpenChange(false)}
      height="tall"
    >
      <View testID="source-session-sheet" class="flex-1">
        <Scroll class="flex-1" keyboardDismissMode="interactive">
          <View class="gap-4 p-4">
            <If when={!showVariable() && !showCookie()}>
              <Text class="text-sm text-muted-foreground">
                这个书源不需要设置变量或 Cookie。
              </Text>
            </If>

            <If when={showVariable()}>
              <View class="gap-2">
                <View class="gap-0.5">
                  <Text class="text-xs font-medium text-muted-foreground">书源变量</Text>
                  <Text class="text-xs text-muted-foreground">
                    {variableHint() || "给书源脚本保存的一些配置值，按名称和值填写即可。"}
                  </Text>
                </View>
                <If when={variableMode() === "raw"}>
                  <Input
                    testID="source-variable-input"
                    value={variableRaw()}
                    placeholder="变量文本"
                    multiline
                    onChange={(event: { value: string }) => variableRaw.set(event.value)}
                    class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                    style={{ minHeight: 80 }}
                  />
                  <Text class="text-xs text-muted-foreground">
                    当前变量不是键值对象，按原文本编辑。
                  </Text>
                </If>
                <If when={variableMode() === "pairs"}>
                  <View testID="source-variable-editor" class="gap-2">
                    <If when={variableRows().length === 0}>
                      <Text class="text-sm text-muted-foreground">还没有变量。</Text>
                    </If>
                    <Each of={variableRows()} key={(row) => String(row.id)}>
                      {(row, index) => (
                        <View class="flex-row items-center gap-1.5">
                          <Input
                            testID={`source-variable-key-${index()}`}
                            value={row().key}
                            placeholder="名称"
                            onChange={(event: { value: string }) =>
                              updateVariableRow(row().id, { key: event.value })
                            }
                            class="flex-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                          />
                          <Input
                            testID={`source-variable-value-${index()}`}
                            value={row().value}
                            placeholder="值"
                            onChange={(event: { value: string }) =>
                              updateVariableRow(row().id, { value: event.value })
                            }
                            class="flex-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                          />
                          <IconButton
                            testID={`source-variable-remove-${index()}`}
                            icon={closeIcon}
                            label="删除这个变量"
                            tone="muted"
                            size={32}
                            iconSize={14}
                            surface={{ backgroundColor: "transparent" }}
                            onPress={() => removeVariableRow(row().id)}
                          />
                        </View>
                      )}
                    </Each>
                    <View class="flex-row">
                      <TextButton
                        testID="source-variable-add"
                        label="添加变量"
                        color={token("primary")}
                        onPress={() => variableRows.set([...variableRows(), nextRow()])}
                      />
                    </View>
                  </View>
                </If>
              </View>
            </If>

            <If when={showCookie()}>
              <View class="gap-2">
                <View class="gap-0.5">
                  <Text class="text-xs font-medium text-muted-foreground">Cookie</Text>
                  <Text class="text-xs text-muted-foreground">
                    保存后会随这个书源的请求自动带上。
                  </Text>
                </View>
                <If when={canWebLogin() || cookieRows().length > 0}>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <If when={canWebLogin()}>
                      <TextButton
                        testID="source-cookie-web-login"
                        label="网页登录 / 验证"
                        color={token("primary")}
                        onPress={openWebLogin}
                      />
                    </If>
                    <If when={cookieRows().length > 0}>
                      <TextButton
                        testID="source-cookie-clear"
                        label="清除 Cookie"
                        color={token("muted-foreground")}
                        disabled={busy()}
                        onPress={() => void clearCookies()}
                      />
                    </If>
                  </View>
                </If>
                <View testID="source-cookie-editor" class="gap-2">
                  <If when={cookieRows().length === 0}>
                    <Text class="text-sm text-muted-foreground">还没有 Cookie。</Text>
                  </If>
                  <Each of={cookieRows()} key={(row) => String(row.id)}>
                    {(row, index) => (
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          testID={`source-cookie-key-${index()}`}
                          value={row().key}
                          placeholder="名称"
                          onChange={(event: { value: string }) =>
                            updateCookieRow(row().id, { key: event.value })
                          }
                          class="flex-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                        />
                        <Input
                          testID={`source-cookie-value-${index()}`}
                          value={row().value}
                          placeholder="值"
                          onChange={(event: { value: string }) =>
                            updateCookieRow(row().id, { value: event.value })
                          }
                          class="flex-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                        />
                        <IconButton
                          testID={`source-cookie-remove-${index()}`}
                          icon={closeIcon}
                          label="删除这个 Cookie"
                          tone="muted"
                          size={32}
                          iconSize={14}
                          surface={{ backgroundColor: "transparent" }}
                          onPress={() => removeCookieRow(row().id)}
                        />
                      </View>
                    )}
                  </Each>
                  <View class="flex-row">
                    <TextButton
                      testID="source-cookie-add"
                      label="添加 Cookie"
                      color={token("primary")}
                      onPress={() => cookieRows.set([...cookieRows(), nextRow()])}
                    />
                  </View>
                </View>
              </View>
            </If>
          </View>
        </Scroll>
        <View class="gap-2 border-t border-border p-4">
          <Text testID="source-session-note" class="text-xs text-muted-foreground">
            {note() || "修改只影响当前书源"}
          </Text>
          <View class="flex-row items-center justify-end">
            <IconButton
              testID="source-session-save"
              icon={checkIcon}
              label={busy() ? "正在保存" : "保存"}
              tone="primary"
              disabled={busy()}
              onPress={() => void save()}
            />
          </View>
        </View>
      </View>
    </Sheet>
    <SourceWebView page={web} onClose={() => web.set(null)} />
    </>
  );
}

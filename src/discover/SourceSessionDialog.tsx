import { effect, Scroll, signal, Text, token, untracked, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import closeIcon from "../icons/close.svg";
import {
  clearSourceCookies,
  getCookieHeader,
  importWebViewCapture,
} from "../legado/engine";
import {
  saveSourceSession,
  sourceLoginUrl,
  sourceRequirementLabels,
  sourceSessionSupport,
  sourceVariableFields,
  sourceVariableHint,
  sourceVariableOf,
} from "../legado/sources";
import type { BookSourceEntry } from "../legado/types";
import { messageOf } from "../theme";
import { IconButton } from "../ui/IconButton";
import { LoadingBar } from "../ui/Loading";
import { Sheet } from "../ui/Sheet";
import { showToast } from "../ui/toast";
import { TextButton } from "../ui/TextButton";
import { KEYBOARD_INSET } from "../ui/tokens";
import { SourceWebView, type WebPage } from "./SourceWebView";

interface PairRow {
  id: number;
  key: string;
  value: string;
  placeholder?: string;
}

let rowSeq = 0;

function nextRow(key = "", value = "", placeholder = ""): PairRow {
  rowSeq += 1;
  return { id: rowSeq, key, value, placeholder };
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
  const cookieLoading = signal(false);
  const busy = signal(false);
  const web = signal<WebPage | null>(null);
  let loadedKey = "";

  effect(() => {
    const source = props.source();
    if (!source) return;
    const key = `${source.id}\n${source.json}`;
    if (loadedKey === key) return;
    loadedKey = key;
    const support = sourceSessionSupport(source);
    const parsed = parseVariable(sourceVariableOf(source));
    const fields = sourceVariableFields(source);
    let rows = parsed.rows;
    if (parsed.mode === "pairs") {
      if (rows.length === 0) {
        rows = fields.map((field) => nextRow(field.key, field.value, field.placeholder));
      } else {
        rows = rows.map((row) => {
          const field = fields.find((item) => item.key === row.key);
          return field?.placeholder ? { ...row, placeholder: field.placeholder } : row;
        });
      }
    }
    untracked(() => {
      showVariable.set(support.variable);
      showCookie.set(support.cookie);
      variableHint.set(sourceVariableHint(source));
      variableMode.set(parsed.mode);
      variableRows.set(rows);
      variableRaw.set(parsed.raw);
      cookieRows.set([]);
      cookieLoading.set(false);
      web.set(null);
    });
    if (support.cookie) {
      untracked(() => cookieLoading.set(true));
      const sourceId = source.id;
      void getCookieHeader(source.url, source.url)
        .then((value) => {
          const current = props.source();
          if (current?.id === sourceId) cookieRows.set(parseCookie(value));
        })
        .finally(() => {
          const current = props.source();
          if (current?.id === sourceId) cookieLoading.set(false);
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

  function hasLoginUrl(): boolean {
    const source = props.source();
    return !!source && sourceLoginUrl(source) !== null;
  }

  function loginUrl(): string {
    const source = props.source();
    if (!source) return "";
    return sourceLoginUrl(source) ?? source.url.trim();
  }

  function canWebLogin(): boolean {
    const source = props.source();
    return !!source && loginUrl().length > 0;
  }

  function webLoginLabel(): string {
    if (!hasLoginUrl()) return "打开书源网页";
    return cookieRows().length > 0 ? "重新登录 / 验证" : "网页登录 / 验证";
  }

  function requirementLabels(): string[] {
    const source = props.source();
    return source ? sourceRequirementLabels(source) : [];
  }

  async function syncWebLogin(
    source: BookSourceEntry,
    capture: { url: string; title: string; html: string; cookie: string },
  ) {
    showToast("正在同步网页登录状态…", { testID: "source-session-note", timeout: null });
    try {
      await importWebViewCapture(source.url, capture);
      if (props.source()?.id === source.id) {
        const value = await getCookieHeader(source.url, source.url);
        const rows = parseCookie(value);
        cookieRows.set(rows);
        showToast(
          rows.length > 0
            ? `已同步网页登录状态（${rows.length} 个 Cookie），可以关闭后重试。`
            : "已读取网页 Cookie，但引擎中没有可用的 Cookie。",
          { testID: "source-session-note" },
        );
      }
    } catch (error) {
      showToast(messageOf(error), { testID: "source-session-note" });
    }
  }

  function openWebLogin() {
    const source = props.source();
    if (!source) return;
    const url = loginUrl();
    if (!url) return;
    web.set({
      url,
      title: hasLoginUrl() ? `登录 ${source.name}` : `打开 ${source.name}`,
      note: hasLoginUrl() ? "在网页中完成登录或验证" : "在书源网页中完成登录或验证",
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
    try {
      await clearSourceCookies(source.url);
      cookieRows.set([]);
      showToast("已清除这个书源的 Cookie。", { testID: "source-session-note" });
    } catch (error) {
      showToast(messageOf(error), { testID: "source-session-note" });
    }
    busy.set(false);
  }

  async function save() {
    const source = props.source();
    if (!source || busy() || cookieLoading()) return;
    busy.set(true);
    try {
      const variable = showVariable() ? serializeVariable() : null;
      const cookie = showCookie() ? serializeCookie() : null;
      const list = await saveSourceSession(source, variable, cookie);
      props.onSaved(list);
      props.onOpenChange(false);
    } catch (error) {
      showToast(messageOf(error), { testID: "source-session-note" });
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
        onConfirm={() => void save()}
        confirmLabel={busy() ? "正在保存" : "保存"}
        confirmTestID="source-session-save"
        confirmDisabled={busy() || cookieLoading()}
        height="tall"
        detents={["medium"]}
      >
        <View testID="source-session-sheet" class="flex-1" style={{ paddingBottom: KEYBOARD_INSET }}>
          <Scroll class="flex-1" keyboardDismissMode="interactive">
            <View class="gap-4 p-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
              <View
                testID="source-session-header"
                class="gap-2 rounded-2xl border border-border bg-card p-3"
              >
                <View class="gap-0.5">
                  <Text class="text-base font-medium text-foreground" style={{ numberOfLines: 1 }}>
                    {props.source()?.name || "书源"}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {props.source()?.url || ""}
                  </Text>
                </View>
                <If when={requirementLabels().length > 0}>
                  <View class="flex-row flex-wrap gap-1.5">
                    <Each of={requirementLabels()} key={(label) => label}>
                      {(label) => (
                        <View class="rounded-full bg-muted px-2.5 py-1">
                          <Text class="text-xs text-muted-foreground">{label()}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>

              <If when={!showVariable() && !showCookie()}>
                <View class="rounded-2xl border border-border bg-card p-4">
                  <Text class="text-sm text-muted-foreground">
                    这个书源不需要设置变量或 Cookie。
                  </Text>
                </View>
              </If>

              <If when={showVariable()}>
                <View
                  testID="source-variable-section"
                  class="gap-3 rounded-2xl border border-border bg-card p-3"
                >
                  <View class="gap-0.5">
                    <Text class="text-sm font-medium text-foreground">书源变量</Text>
                    <Text class="text-xs text-muted-foreground">
                      每个变量会保存为一项键值，规则里通过 source.getVariable() 读取。
                    </Text>
                  </View>
                  <If when={variableHint().length > 0}>
                    <View class="rounded-xl bg-muted px-3 py-2">
                      <Text class="text-xs text-foreground">{variableHint()}</Text>
                    </View>
                  </If>
                  <If
                    when={variableMode() === "raw"}
                    else={
                      <View testID="source-variable-editor" class="gap-2">
                        <If when={variableRows().length === 0}>
                          <Text class="rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">
                            还没有变量。如果这个书源需要登录令牌或其他状态，可以在这里添加字段。
                          </Text>
                        </If>
                        <Each of={variableRows()} key={(row) => String(row.id)}>
                          {(row, index) => (
                            <View class="gap-1.5 rounded-xl border border-border bg-background p-2">
                              <View class="flex-row items-center gap-1.5">
                                <Input
                                  testID={`source-variable-key-${index()}`}
                                  accessibilityLabel="变量名"
                                  value={row().key}
                                  placeholder="变量名，例如 token"
                                  onChange={(event: { value: string }) =>
                                    updateVariableRow(row().id, { key: event.value })
                                  }
                                  class="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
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
                              <Input
                                testID={`source-variable-value-${index()}`}
                                accessibilityLabel="变量值"
                                value={row().value}
                                placeholder={row().placeholder || "变量值"}
                                onChange={(event: { value: string }) =>
                                  updateVariableRow(row().id, { value: event.value })
                                }
                                class="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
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
                    }
                  >
                    <View class="gap-2">
                      <Text class="rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">
                        变量内容不是 JSON 键值格式，已切换为原始文本编辑。
                      </Text>
                      <View testID="source-variable-editor">
                        <Input
                          testID="source-variable-input"
                          accessibilityLabel="变量文本"
                          value={variableRaw()}
                          placeholder="变量文本"
                          multiline
                          onChange={(event: { value: string }) => variableRaw.set(event.value)}
                          class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                          style={{ minHeight: 96 }}
                        />
                      </View>
                    </View>
                  </If>
                </View>
              </If>

              <If when={showCookie()}>
                <View
                  testID="source-cookie-section"
                  class="gap-3 rounded-2xl border border-border bg-card p-3"
                >
                  <View class="flex-row items-start justify-between gap-2">
                    <View class="flex-1 gap-0.5">
                      <Text class="text-sm font-medium text-foreground">网页登录 Cookie</Text>
                      <Text class="text-xs text-muted-foreground">
                        登录或验证完成后会自动读取 Cookie，也可以手动补充。
                      </Text>
                    </View>
                    <If when={cookieRows().length > 0}>
                      <View class="rounded-full bg-muted px-2.5 py-1">
                        <Text class="text-xs text-muted-foreground">
                          {`${cookieRows().length} 项`}
                        </Text>
                      </View>
                    </If>
                  </View>
                  <If when={canWebLogin()}>
                    <View class="gap-1 rounded-xl bg-muted px-3 py-2">
                      <Text class="text-xs font-medium text-foreground">
                        {hasLoginUrl() ? "登录地址" : "书源网页"}
                      </Text>
                      <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                        {loginUrl()}
                      </Text>
                    </View>
                  </If>
                  <If when={canWebLogin() || cookieRows().length > 0}>
                    <View class="flex-row flex-wrap items-center gap-2">
                      <If when={canWebLogin()}>
                        <TextButton
                          testID="source-cookie-web-login"
                          label={webLoginLabel()}
                          color={token("primary")}
                          onPress={openWebLogin}
                        />
                      </If>
                      <If when={cookieRows().length > 0}>
                        <TextButton
                          testID="source-cookie-clear"
                          label="清除 Cookie"
                          color={token("destructive")}
                          disabled={busy()}
                          onPress={() => void clearCookies()}
                        />
                      </If>
                    </View>
                  </If>
                  <If when={cookieLoading()}>
                    <View class="flex-row items-center gap-2">
                      <LoadingBar label="正在读取 Cookie" width={96} />
                      <Text class="text-xs text-muted-foreground">正在读取 Cookie…</Text>
                    </View>
                  </If>
                  <View testID="source-cookie-editor" class="gap-2">
                    <If when={cookieRows().length === 0 && !cookieLoading()}>
                      <Text class="rounded-xl bg-muted px-3 py-2 text-xs text-muted-foreground">
                        {canWebLogin()
                          ? `还没有 Cookie。点击上方${hasLoginUrl() ? "网页登录 / 验证" : "打开书源网页"}，在网页中完成后再回来查看。`
                          : "还没有 Cookie。"}
                      </Text>
                    </If>
                    <Each of={cookieRows()} key={(row) => String(row.id)}>
                      {(row, index) => (
                        <View class="gap-1.5 rounded-xl border border-border bg-background p-2">
                          <View class="flex-row items-center gap-1.5">
                            <Input
                              testID={`source-cookie-key-${index()}`}
                              accessibilityLabel="Cookie 名称"
                              value={row().key}
                              placeholder="Cookie 名称"
                              onChange={(event: { value: string }) =>
                                updateCookieRow(row().id, { key: event.value })
                              }
                              class="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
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
                          <Input
                            testID={`source-cookie-value-${index()}`}
                            accessibilityLabel="Cookie 值"
                            value={row().value}
                            placeholder="Cookie 值"
                            onChange={(event: { value: string }) =>
                              updateCookieRow(row().id, { value: event.value })
                            }
                            class="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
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
        </View>
      </Sheet>
      <SourceWebView page={web} onClose={() => web.set(null)} />
    </>
  );
}

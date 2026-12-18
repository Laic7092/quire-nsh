// The sync page: where the cloud sync stands now and what it is doing, with
// connection details in the same page but below the action.

import { Image, platform, Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Input, NavPage, Switch } from "nsh/base";
import backIcon from "./icons/back.svg";
import {
  syncErrorMessage,
  type SyncConfig,
  type SyncProblem,
  type SyncStore,
} from "./sync";

export interface SyncPageProps {
  store: Accessor<SyncStore>;
  supported: boolean;
  busy: Accessor<boolean>;
  stopping: Accessor<boolean>;
  done: Accessor<number>;
  total: Accessor<number>;
  message: Accessor<string>;
  problems: Accessor<SyncProblem[]>;
  onConfig: (patch: Partial<SyncConfig>) => void;
  onAuto: (auto: boolean) => void;
  onSync: () => void;
  onStop: () => void;
  onTest: () => Promise<string>;
  onBack: () => void;
}

function syncWhen(at: number): string {
  if (!at) return "还没同步过";
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function problemLine(problem: SyncProblem): string {
  const book = problem.book ? `《${problem.book}》` : "";
  return `${book}${problem.step}：${problem.reason}`;
}

function Field(props: {
  label: string;
  value: string;
  placeholder?: string;
  masked?: boolean;
  testID?: string;
  onChange: (value: string) => void;
}) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Input
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        masked={props.masked ?? false}
        onChange={(event) => props.onChange(event.value)}
        class="rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
      />
    </View>
  );
}

function ActionButton(props: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  primary?: boolean;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      class={
        props.primary
          ? "items-center justify-center rounded-xl px-4 py-3 active:opacity-80"
          : "items-center justify-center rounded-xl border border-border px-4 py-3 active:bg-muted"
      }
      style={
        props.primary
          ? {
              backgroundColor: token("primary"),
              opacity: props.disabled ? 0.45 : 1,
            }
          : { opacity: props.disabled ? 0.45 : 1 }
      }
    >
      <Text
        class="text-sm font-medium"
        style={{ color: props.primary ? token("primary-foreground") : token("foreground") }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function SyncPage(props: SyncPageProps) {
  const testing = signal(false);
  const testNote = signal("");
  const mobile = platform.os === "ios" || platform.os === "android";

  async function testConnection() {
    if (testing() || props.busy()) return;
    testing.set(true);
    testNote.set("");
    try {
      testNote.set(await props.onTest());
    } catch (error) {
      testNote.set(syncErrorMessage(error));
    }
    testing.set(false);
  }

  function statusLine(): string {
    const store = props.store();
    if (props.busy()) {
      const total = props.total();
      return total > 0 ? `正在同步 · ${props.done()} / ${total}` : "正在同步…";
    }
    if (props.message()) return props.message();
    if (store.lastMessage) return store.lastMessage;
    return "还没同步过";
  }

  const canSync =
    props.supported &&
    props.store().config.account.trim().length > 0 &&
    props.store().config.password.length > 0;

  return (
    <NavPage
      title="同步"
      headerVisible={mobile}
      header={
        mobile ? undefined : (
          <View class="flex-row items-center gap-3 border-b border-border px-5 py-3">
            <View
              testID="sync-back"
              role="button"
              accessibilityLabel="返回书架"
              onPress={props.onBack}
              hitSlop={8}
              class="items-center justify-center active:opacity-55"
              style={{ width: 36, height: 36, borderRadius: 18 }}
            >
              <Image
                src={backIcon}
                accessibilityElementsHidden
                style={{ width: 22, height: 22, tintColor: token("primary") }}
                fadeDuration={0}
              />
            </View>
            <Text class="text-xl font-semibold text-foreground">同步</Text>
          </View>
        )
      }
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="sync-page">
        <Scroll class="flex-1">
          <View class="gap-4 px-5 py-4" style={{ paddingBottom: 36 }}>
            <If when={!props.supported}>
              <View class="rounded-xl border border-border bg-card p-4">
                <Text class="text-sm leading-5 text-foreground">
                  这个平台暂时用不了 WebDAV 同步：Web 端受浏览器跨域限制，Android 版尚未开放；桌面和 iOS 上可以正常使用。
                </Text>
              </View>
            </If>

            <View class="gap-2 rounded-xl border border-border bg-card p-4">
              <View class="flex-row items-center justify-between">
                <Text class="text-sm font-medium text-foreground">云端同步</Text>
                <Text class="text-xs text-muted-foreground">
                  上次同步 {syncWhen(props.store().lastSync)}
                </Text>
              </View>
              <Text testID="sync-status" class="text-xs leading-5 text-muted-foreground">
                {statusLine()}
              </Text>
              <If when={props.busy()}>
                <View class="gap-2">
                  <View
                    class="overflow-hidden rounded-full bg-border"
                    style={{ height: 4 }}
                  >
                    <View
                      style={{
                        height: 4,
                        width:
                          props.total() > 0
                            ? `${Math.min(100, Math.round((props.done() / props.total()) * 100))}%`
                            : "0%",
                        backgroundColor: token("primary"),
                      }}
                    />
                  </View>
                  <ActionButton
                    testID="sync-stop"
                    label={props.stopping() ? "正在停止…" : "停止"}
                    disabled={props.stopping()}
                    onPress={props.onStop}
                  />
                </View>
              </If>
              <If when={!props.busy()}>
                <ActionButton
                  testID="sync-now"
                  label="立即同步"
                  primary
                  disabled={!canSync}
                  onPress={props.onSync}
                />
              </If>
            </View>

            <If when={props.problems().length > 0}>
              <View testID="sync-problems" class="gap-1.5 rounded-xl border border-border bg-card p-4">
                <Text class="text-sm font-medium text-foreground">这次没有做完的</Text>
                <Each of={props.problems()} key={(problem, index) => `${index}`}>
                  {(problem) => (
                    <Text class="text-xs leading-5 text-muted-foreground">
                      {problemLine(problem())}
                    </Text>
                  )}
                </Each>
              </View>
            </If>

            <If when={props.supported}>
              <View class="gap-3 rounded-xl border border-border bg-card p-4">
                <Text class="text-sm font-medium text-foreground">云端位置</Text>
                <Field
                  testID="sync-server"
                  label="服务器地址"
                  value={props.store().config.server}
                  placeholder="https://dav.jianguoyun.com/dav/"
                  onChange={(value) => props.onConfig({ server: value })}
                />
                <Field
                  testID="sync-account"
                  label="账号"
                  value={props.store().config.account}
                  placeholder="坚果云邮箱或 WebDAV 用户名"
                  onChange={(value) => props.onConfig({ account: value })}
                />
                <Field
                  testID="sync-password"
                  label="密码 / 应用密码"
                  masked
                  value={props.store().config.password}
                  placeholder="WebDAV 应用密码"
                  onChange={(value) => props.onConfig({ password: value })}
                />
                <Field
                  testID="sync-folder"
                  label="文件夹"
                  value={props.store().config.folder}
                  placeholder="quire-nsh"
                  onChange={(value) => props.onConfig({ folder: value })}
                />
                <ActionButton
                  testID="sync-test"
                  label={testing() ? "正在测试…" : "测试连接"}
                  disabled={
                    testing() ||
                    props.busy() ||
                    props.store().config.account.trim().length === 0 ||
                    props.store().config.password.length === 0
                  }
                  onPress={() => void testConnection()}
                />
                <If when={testNote().length > 0}>
                  <Text testID="sync-test-note" class="text-xs leading-5 text-muted-foreground">
                    {testNote()}
                  </Text>
                </If>
                <Text class="text-xs leading-5 text-muted-foreground">
                  默认是坚果云，也可以填自己的 WebDAV 服务器地址。文件夹需要先在 WebDAV 里建好（默认「quire-nsh」），同步只往这个文件夹里写文件。账号和密码只保存在这台设备上。
                </Text>
                <Text class="text-xs leading-5 text-muted-foreground">
                  默认只同步书架、阅读进度和封面；正文在书架上长按「备份到云端」，也可以用「释放本机内容」删掉本机副本（云端保留，打开时再下载）。
                </Text>
              </View>

              <View class="flex-row items-center justify-between rounded-xl border border-border bg-card p-4">
                <View class="flex-1 pr-3">
                  <Text class="text-sm text-foreground">启动时自动同步</Text>
                  <Text class="text-xs text-muted-foreground">打开应用后自动对齐云端书架和进度</Text>
                </View>
                <Switch
                  testID="sync-auto"
                  checked={props.store().auto}
                  onChange={(event) => props.onAuto(event.checked)}
                  trackClass="h-7 w-12 rounded-full bg-muted checked:bg-primary"
                  thumbClass="h-6 w-6 rounded-full bg-white checked:translate-x-5"
                />
              </View>
            </If>
          </View>
        </Scroll>
      </View>
    </NavPage>
  );
}

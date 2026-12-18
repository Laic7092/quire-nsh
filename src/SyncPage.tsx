// The sync page: where the cloud sync stands now and what it is doing, with
// connection details in the same page but below the action.

import {
  Image,
  platform,
  Scroll,
  signal,
  Text,
  token,
  View,
  type Accessor,
  type ImageAsset,
} from "nsh";
import { Input, NavPage, Switch } from "nsh/base";
import backIcon from "./icons/back.svg";
import cloudIcon from "./icons/cloud.svg";
import stopIcon from "./icons/stop.svg";
import syncIcon from "./icons/sync.svg";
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

function IconAction(props: {
  icon: ImageAsset;
  accessibilityLabel: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  primary?: boolean;
  small?: boolean;
}) {
  const size = props.small ? 32 : 44;
  const iconSize = props.small ? 18 : 22;
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={props.small ? 8 : 0}
      class="items-center justify-center active:opacity-80"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: props.primary ? 0 : 1,
        borderColor: token("border"),
        backgroundColor: props.primary ? token("primary") : undefined,
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{
          width: iconSize,
          height: iconSize,
          tintColor: props.primary ? token("primary-foreground") : token("foreground"),
        }}
        fadeDuration={0}
      />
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
          <View class="gap-3 px-5 py-4" style={{ paddingBottom: 32 }}>
            <If when={!props.supported}>
              <View class="rounded-xl border border-border bg-card p-4">
                <Text class="text-sm leading-5 text-foreground">
                  当前平台暂不支持 WebDAV 同步。
                </Text>
              </View>
            </If>

            <View class="gap-3 rounded-xl border border-border bg-card p-4">
              <View class="flex-row items-center justify-between">
                <Text class="text-sm font-medium text-foreground">云端同步</Text>
                <If when={props.store().lastSync > 0}>
                  <Text class="text-xs text-muted-foreground">
                    上次 {syncWhen(props.store().lastSync)}
                  </Text>
                </If>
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
                  <View class="items-center">
                    <IconAction
                      testID="sync-stop"
                      icon={stopIcon}
                      accessibilityLabel={props.stopping() ? "正在停止" : "停止同步"}
                      disabled={props.stopping()}
                      onPress={props.onStop}
                    />
                  </View>
                </View>
              </If>
              <If when={!props.busy()}>
                <View class="items-center">
                  <IconAction
                    testID="sync-now"
                    icon={syncIcon}
                    accessibilityLabel="立即同步"
                    primary
                    disabled={!canSync}
                    onPress={props.onSync}
                  />
                </View>
              </If>
            </View>

            <If when={props.problems().length > 0}>
              <View testID="sync-problems" class="gap-1.5 rounded-xl border border-border bg-card p-4">
                <Text class="text-sm font-medium text-foreground">未完成</Text>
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
              <View class="gap-2.5 rounded-xl border border-border bg-card p-4">
                <View class="flex-row items-center justify-between">
                  <Text class="text-sm font-medium text-foreground">云端位置</Text>
                  <IconAction
                    testID="sync-test"
                    small
                    icon={cloudIcon}
                    accessibilityLabel={testing() ? "正在测试连接" : "测试连接"}
                    disabled={
                      testing() ||
                      props.busy() ||
                      props.store().config.account.trim().length === 0 ||
                      props.store().config.password.length === 0
                    }
                    onPress={() => void testConnection()}
                  />
                </View>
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
                <If when={testNote().length > 0}>
                  <Text testID="sync-test-note" class="text-xs leading-5 text-muted-foreground">
                    {testNote()}
                  </Text>
                </If>
              </View>

              <View class="flex-row items-center justify-between rounded-xl border border-border bg-card px-4 py-3">
                <Text class="text-sm text-foreground">启动时自动同步</Text>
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

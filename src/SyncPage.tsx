// The sync page: where the cloud sync stands now and what it is doing, with
// connection details in the same page but below the action.

import { Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Switch } from "nsh/base";
import cloudIcon from "./icons/cloud.svg";
import stopIcon from "./icons/stop.svg";
import syncIcon from "./icons/sync.svg";
import {
  syncErrorMessage,
  type SyncConfig,
  type SyncProblem,
  type SyncStore,
} from "./sync";
import { Card } from "./ui/Card";
import { Field } from "./ui/Field";
import { IconButton } from "./ui/IconButton";
import { Page } from "./ui/Page";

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

export function SyncPage(props: SyncPageProps) {
  const testing = signal(false);
  const testNote = signal("");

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
    <Page
      title="同步"
      largeTitle
      desktopBack={{ label: "返回书架", testID: "sync-back", onPress: props.onBack }}
      style={{ flex: 1 }}
    >
      <View class="flex-1 bg-background" testID="sync-page">
        <Scroll class="flex-1">
          <View class="gap-3 px-5 py-4" style={{ paddingBottom: 32 }}>
            <If when={!props.supported}>
              <Card style={{ padding: 16 }}>
                <Text class="text-sm leading-5 text-foreground">
                  当前平台暂不支持 WebDAV 同步。
                </Text>
              </Card>
            </If>

            <Card style={{ padding: 16, gap: 12 }}>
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
                    <IconButton
                      testID="sync-stop"
                      icon={stopIcon}
                      label={props.stopping() ? "正在停止" : "停止同步"}
                      disabled={props.stopping()}
                      onPress={props.onStop}
                    />
                  </View>
                </View>
              </If>
              <If when={!props.busy()}>
                <View class="items-center">
                  <IconButton
                    testID="sync-now"
                    icon={syncIcon}
                    label="立即同步"
                    tone="primary"
                    disabled={!canSync}
                    onPress={props.onSync}
                  />
                </View>
              </If>
            </Card>

            <If when={props.problems().length > 0}>
              <Card testID="sync-problems" style={{ padding: 16, gap: 6 }}>
                <Text class="text-sm font-medium text-foreground">未完成</Text>
                <Each of={props.problems()} key={(problem, index) => `${index}`}>
                  {(problem) => (
                    <Text class="text-xs leading-5 text-muted-foreground">
                      {problemLine(problem())}
                    </Text>
                  )}
                </Each>
              </Card>
            </If>

            <If when={props.supported}>
              <Card style={{ padding: 16, gap: 10 }}>
                <View class="flex-row items-center justify-between">
                  <Text class="text-sm font-medium text-foreground">云端位置</Text>
                  <IconButton
                    testID="sync-test"
                    icon={cloudIcon}
                    label={testing() ? "正在测试连接" : "测试连接"}
                    size={36}
                    iconSize={18}
                    tone="muted"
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
              </Card>

              <Card
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                }}
              >
                <Text class="text-sm text-foreground">启动时自动同步</Text>
                <Switch
                  testID="sync-auto"
                  checked={props.store().auto}
                  onChange={(event) => props.onAuto(event.checked)}
                  trackClass="h-7 w-12 rounded-full bg-muted checked:bg-primary"
                  thumbClass="h-6 w-6 rounded-full bg-white checked:translate-x-5"
                />
              </Card>
            </If>
          </View>
        </Scroll>
      </View>
    </Page>
  );
}

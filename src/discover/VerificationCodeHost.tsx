import { computed, effect, Image, Keyboard, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Input } from "nsh/base";
import {
  cancelVerificationTask,
  finishVerificationTask,
  pendingVerificationTasks,
} from "../legado/verify";
import { Sheet } from "../ui/Sheet";
import { KEYBOARD_INSET } from "../ui/tokens";

export function VerificationCodeHost() {
  const task = computed(() => pendingVerificationTasks()[0] ?? null);
  const code = signal("");
  const failedImage = signal("");
  let loadedId = 0;

  effect(() => {
    const current = task();
    if (!current || loadedId === current.id) return;
    loadedId = current.id;
    untracked(() => {
      code.set("");
      failedImage.set("");
    });
  });

  const imageSrc = () => {
    const url = task()?.imageUrl.trim() ?? "";
    if (!url || failedImage() === url) return "";
    if (/^(?:https?:|data:)/i.test(url)) return url;
    return `data:image/jpeg;base64,${url}`;
  };

  function submit() {
    const current = task();
    const value = code().trim();
    if (!current || !value) return;
    finishVerificationTask(current.id, value);
    code.set("");
    Keyboard.dismiss();
  }

  function cancel() {
    const current = task();
    if (!current) return;
    cancelVerificationTask(current.id, "已取消验证码输入");
    code.set("");
    Keyboard.dismiss();
  }

  return (
    <Sheet
      open={task() !== null}
      onOpenChange={(open) => {
        if (!open && task()) cancel();
      }}
      title="输入验证码"
      closeLabel="取消"
      closeTestID="verification-code-cancel"
      onClose={cancel}
      onConfirm={submit}
      confirmLabel="提交"
      confirmTestID="verification-code-save"
      confirmDisabled={code().trim().length === 0}
      height="tall"
      detents={["medium"]}
    >
      <View class="flex-1" style={{ paddingBottom: KEYBOARD_INSET }}>
      <Scroll class="flex-1" keyboardDismissMode="interactive">
        <View
          testID="verification-code-sheet"
          class="gap-3 p-4"
          style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}
        >
          <View class="gap-1">
            <Text class="text-sm font-medium text-foreground">需要输入图片验证码</Text>
            <Text class="text-xs text-muted-foreground">
              这个书源要求验证码才能继续，请输入图片中的字符。
            </Text>
          </View>
          <View
            class="items-center justify-center overflow-hidden rounded-xl border border-border bg-muted"
            style={{ minHeight: 112 }}
          >
            <If
              when={imageSrc().length > 0}
              else={
                <Text class="px-4 py-6 text-xs text-muted-foreground">
                  验证码图片无法显示，请取消后重试
                </Text>
              }
            >
              <Image
                testID="verification-code-image"
                src={imageSrc()}
                fadeDuration={0}
                onError={() => {
                  const current = task();
                  if (current) failedImage.set(current.imageUrl.trim());
                }}
                style={{
                  width: "100%",
                  maxHeight: 180,
                  objectFit: "contain",
                  backgroundColor: token("muted"),
                }}
              />
            </If>
          </View>
          <Input
            testID="verification-code-input"
            accessibilityLabel="验证码"
            value={code()}
            placeholder="输入图片中的验证码"
            autoCapitalize="none"
            autoCorrect={false}
            onChange={(event: { value: string }) => code.set(event.value)}
            onSubmit={submit}
            class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
        </View>
      </Scroll>
      </View>
    </Sheet>
  );
}

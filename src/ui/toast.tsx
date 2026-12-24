import { computed, effect, signal, Text, token, untracked, View } from "nsh";
import { Toast, ToastManager, ToastStack, type ToastTransitionStatus } from "nsh/base";
import { isMobile } from "./surface";

interface ToastValue {
  message: string;
  testID?: string;
}

interface ToastItem extends ToastValue {
  id: string;
  status: ToastTransitionStatus;
}

const manager = new ToastManager({
  duration: 2600,
  exitDuration: 160,
  collapsedVisible: 3,
});
const revision = signal(0);
const expanded = signal(false);
const activeModals = signal<number[]>([]);
let nextId = 0;
let nextHost = 1;

function bump() {
  revision.set(revision() + 1);
}

export function nextToastHostId(): number {
  return nextHost++;
}

export function activateToastHost(id: number) {
  untracked(() => activeModals.set([...activeModals(), id]));
}

export function deactivateToastHost(id: number) {
  untracked(() => activeModals.set(activeModals().filter((item) => item !== id)));
}

export function showToast(
  message: string,
  options?: { id?: string; testID?: string; timeout?: number | null },
) {
  const text = message.trim();
  if (!text) return;
  const id = options?.id ?? `toast-${++nextId}`;
  manager.push(
    id,
    { message: text, testID: options?.testID ?? "toast" } satisfies ToastValue,
    { timeout: options?.timeout ?? 2600 },
  );
  bump();
}

export function dismissToast(id: string) {
  if (manager.dismiss(id)) bump();
}

export function ToastHost(props: { modalId?: number }) {
  const visible = () => {
    const modals = activeModals();
    if (props.modalId === undefined) return modals.length === 0;
    return modals[modals.length - 1] === props.modalId;
  };
  const items = computed<ToastItem[]>(() => {
    revision();
    return manager.visible(4).map((entry) => {
      const value = (entry.value ?? {}) as ToastValue;
      return {
        id: entry.id,
        status: entry.status,
        message: value.message ?? "",
        testID: value.testID ?? "toast",
      };
    });
  });
  effect(() => {
    const timer = setInterval(() => {
      const result = manager.advance(expanded());
      if (result.changed) bump();
    }, 60);
    return () => clearInterval(timer);
  });
  return (
    <If when={visible()}>
      <View
        style={{
          position: "fixed",
          left: 0,
          right: 0,
          bottom: 0,
          paddingBottom:
            isMobile() && props.modalId === undefined
              ? "calc(env(safe-area-inset-bottom) + 72px)"
              : "calc(env(safe-area-inset-bottom) + 16px)",
          alignItems: "center",
          pointerEvents: "box-none",
        }}
      >
        <ToastStack
          placement="bottomCenter"
          onExpandedChange={(event) => expanded.set(event.expanded)}
          onCancel={() => {
            const list = items();
            const top = list[list.length - 1];
            if (top) dismissToast(top.id);
          }}
          style={{ width: 340, maxWidth: "90%", pointerEvents: "box-none" }}
        >
          <Each of={items()} key={(item) => item.id}>
            {(item) => (
              <Toast
                testID={item().testID}
                transitionStatus={item().status}
                role="status"
                accessibilityLabel={item().message}
                swipeDirection="down"
                onDismissRequest={() => dismissToast(item().id)}
                class="rounded-full border border-border px-4 py-2.5"
                style={{
                  maxWidth: 340,
                  backgroundColor: token("card"),
                  boxShadow: [{ x: 0, y: 4, blur: 16, color: "rgba(0, 0, 0, 0.24)" }],
                }}
              >
                <Text class="text-sm" style={{ color: token("foreground") }}>
                  {item().message}
                </Text>
              </Toast>
            )}
          </Each>
        </ToastStack>
      </View>
    </If>
  );
}

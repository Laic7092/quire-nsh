import { effect, platform, Text, token, View, windowSize, type ColorValue, type JSX, type ViewStyle } from "nsh";
import { Dialog } from "nsh/base";
import checkIcon from "../icons/check.svg";
import closeIcon from "../icons/close.svg";
import { IconButton } from "./IconButton";
import { glassSurface, isIOS } from "./surface";
import { RADIUS } from "./tokens";
import { activateToastHost, deactivateToastHost, nextToastHostId, ToastHost } from "./toast";

export function Sheet(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  closeLabel?: string;
  closeTestID?: string;
  onClose?: () => void;
  onConfirm?: () => void;
  confirmLabel?: string;
  confirmTestID?: string;
  confirmDisabled?: boolean;
  detents?: ("medium" | "large")[];
  defaultDetent?: "medium" | "large";
  height?: "auto" | "tall";
  testID?: string;
  background?: ColorValue;
  foreground?: ColorValue;
  border?: ColorValue;
  overlay?: ColorValue;
  closeSurface?: ViewStyle;
  children: JSX.Element;
}) {
  const ios = isIOS();
  const toastHost = nextToastHostId();
  effect(() => {
    if (!props.open) return;
    activateToastHost(toastHost);
    return () => deactivateToastHost(toastHost);
  });
  const background = () => props.background ?? token("background");
  const foreground = () => props.foreground ?? token("foreground");
  const border = () => props.border ?? token("border");
  const overlay = () => props.overlay ?? "rgba(0, 0, 0, 0.35)";
  const close = () => {
    if (props.onClose) props.onClose();
    else props.onOpenChange(false);
  };
  const desktopStyle = (): ViewStyle =>
    props.height === "tall"
      ? {
          width: "92%",
          maxWidth: 560,
          height: "78%",
          maxHeight: 700,
          marginHorizontal: "auto",
          marginVertical: "auto",
          backgroundColor: background(),
        }
      : {
          width: "92%",
          maxWidth: 560,
          marginHorizontal: "auto",
          marginVertical: "auto",
          backgroundColor: background(),
        };
  return (
    <Dialog
      testID={props.testID}
      open={props.open}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      animation="slide"
      presentation="pageSheet"
      detents={props.detents ?? ["large"]}
      defaultDetent={props.defaultDetent}
      class={ios ? "overflow-hidden" : `overflow-hidden ${RADIUS.card}`}
      style={ios ? { flex: 1, backgroundColor: background() } : desktopStyle()}
      backdropStyle={ios ? undefined : { backgroundColor: overlay() }}
    >
      <View
        class="min-h-16 flex-row items-center justify-between gap-3 border-b py-3"
        style={{
          borderColor: border(),
          paddingLeft: "calc(env(safe-area-inset-left) + 20px)",
          paddingRight: "calc(env(safe-area-inset-right) + 20px)",
        }}
      >
        <Text
          class="flex-1 text-lg font-semibold"
          style={{ color: foreground(), numberOfLines: 1 }}
        >
          {props.title}
        </Text>
        <If
          when={!!props.onConfirm}
          else={
            <IconButton
              testID={props.closeTestID}
              icon={closeIcon}
              label={props.closeLabel ?? "关闭"}
              color={foreground()}
              surface={props.closeSurface ?? glassSurface(true)}
              onPress={close}
            />
          }
        >
          <IconButton
            testID={props.confirmTestID ?? props.closeTestID}
            icon={checkIcon}
            label={props.confirmLabel ?? "完成"}
            color={token("primary")}
            surface={props.closeSurface ?? glassSurface(true)}
            disabled={props.confirmDisabled}
            onPress={() => props.onConfirm?.()}
          />
        </If>
      </View>
      <View
        style={{
          ...(platform.idiom === "terminal" && props.height === "tall"
            ? {
                height: Math.max(160, Math.min(700, windowSize().height * 0.78) - 32),
                flexGrow: 0,
                flexShrink: 0,
              }
            : { flexGrow: 1, flexShrink: 1 }),
          paddingLeft: "env(safe-area-inset-left)",
          paddingRight: "env(safe-area-inset-right)",
        }}
      >
        {props.children}
      </View>
      <ToastHost modalId={toastHost} />
    </Dialog>
  );
}

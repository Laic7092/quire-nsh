import { Image, Text, token, type ColorValue, type ImageAsset, type ViewRef, type ViewStyle } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { glassSurface, isApple } from "./surface";
import { CONTROL_SIZE, touchHitSlop } from "./tokens";

export function IconButton(props: {
  icon: ImageAsset;
  label: string;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
  size?: number;
  iconSize?: number;
  tone?: "plain" | "primary" | "muted";
  color?: ColorValue;
  surface?: ViewStyle;
  hitSlop?: number;
  ref?: ViewRef | ((ref: ViewRef) => void);
}) {
  const size = () => props.size ?? CONTROL_SIZE.icon;
  const iconSize = () => props.iconSize ?? (size() < 36 ? 16 : size() < 44 ? 18 : 22);
  const tone = () => props.tone ?? "plain";
  const primary = () => tone() === "primary";
  const surface = (): ViewStyle | undefined => {
    if (props.surface) return props.surface;
    if (isApple()) {
      return primary()
        ? { ...glassSurface(true), glassTintColor: token("primary") }
        : glassSurface(true);
    }
    return primary() ? { backgroundColor: token("primary") } : undefined;
  };
  const iconColor = (): ColorValue =>
    props.color ??
    (primary()
      ? token("primary-foreground")
      : tone() === "muted"
        ? token("muted-foreground")
        : token("foreground"));
  return (
    <Button
      ref={props.ref}
      testID={props.testID}
      accessibilityLabel={props.label}
      tooltip={
        <Tooltip class="rounded-md border border-border bg-card px-2 py-1">
          <Text class="text-xs text-foreground">{props.label}</Text>
        </Tooltip>
      }
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={props.hitSlop ?? touchHitSlop(size())}
      class="items-center justify-center rounded-full transition-transform duration-150 ease-spring-[620,36] active:scale-[0.94] active:opacity-80 disabled:opacity-40 motion-reduce:active:scale-100"
      style={{
        width: size(),
        height: size(),
        ...surface(),
      }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{ width: iconSize(), height: iconSize(), tintColor: iconColor() }}
        fadeDuration={0}
      />
    </Button>
  );
}

// The app's one round icon button: same size, press target, tone and
// accessibility on every screen.

import { Image, token, View, type ColorValue, type ImageAsset, type ViewStyle } from "nsh";
import { glassSurface, isApple } from "./surface";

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
}) {
  const size = props.size ?? 44;
  const iconSize = props.iconSize ?? (size < 36 ? 16 : size < 44 ? 18 : 22);
  const tone = props.tone ?? "plain";
  const primary = tone === "primary";
  const apple = isApple();
  const defaultSurface: ViewStyle | undefined =
    props.surface ??
    (apple
      ? primary
        ? { ...glassSurface(true), glassTintColor: token("primary") }
        : glassSurface(true)
      : primary
        ? { backgroundColor: token("primary") }
        : undefined);
  const iconColor =
    props.color ??
    (primary
      ? token("primary-foreground")
      : tone === "muted"
        ? token("muted-foreground")
        : token("foreground"));
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={props.hitSlop ?? 8}
      class="items-center justify-center transition-transform duration-150 ease-spring-[620,36] active:scale-[0.94] active:opacity-80 disabled:opacity-40 motion-reduce:active:scale-100"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        ...defaultSurface,
      }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{ width: iconSize, height: iconSize, tintColor: iconColor }}
        fadeDuration={0}
      />
    </View>
  );
}

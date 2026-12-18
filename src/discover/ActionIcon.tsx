import { Image, token, View, type ImageAsset } from "nsh";

export function ActionIcon(props: {
  icon: ImageAsset;
  label: string;
  testID?: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  muted?: boolean;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center active:opacity-70"
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: props.primary ? token("primary") : undefined,
        opacity: props.disabled ? 0.4 : 1,
      }}
    >
      <Image
        src={props.icon}
        accessibilityElementsHidden
        style={{
          width: 22,
          height: 22,
          tintColor: props.primary
            ? token("primary-foreground")
            : props.muted
              ? token("muted-foreground")
              : token("foreground"),
        }}
        fadeDuration={0}
      />
    </View>
  );
}

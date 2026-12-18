// A small text button for inline controls over reading content.

import { Text, View, type ColorValue } from "nsh";
import { SOFT_CONTROL_SURFACE } from "../theme";
import { glassSurface, isApple } from "./surface";

export function TextButton(props: {
  label: string;
  accessibilityLabel?: string;
  color: ColorValue;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center rounded-xl active:opacity-70"
      style={{
        minWidth: 32,
        height: 32,
        paddingHorizontal: 8,
        borderRadius: 12,
        ...(isApple() ? glassSurface(true) : { backgroundColor: SOFT_CONTROL_SURFACE }),
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <Text class="text-sm font-medium" allowFontScaling={false} style={{ color: props.color }}>
        {props.label}
      </Text>
    </View>
  );
}

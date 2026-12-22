import { Text, type ColorValue } from "nsh";
import { Button } from "nsh/base";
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
    <Button
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={8}
      class="items-center justify-center rounded-xl transition-transform duration-150 ease-spring-[620,36] active:scale-[0.96] active:opacity-80 disabled:opacity-45 motion-reduce:active:scale-100"
      style={{
        minWidth: 32,
        height: 32,
        paddingHorizontal: 8,
        borderRadius: 12,
        ...(isApple() ? glassSurface(true) : { backgroundColor: SOFT_CONTROL_SURFACE }),
      }}
    >
      <Text class="text-sm font-medium" allowFontScaling={false} style={{ color: props.color }}>
        {props.label}
      </Text>
    </Button>
  );
}

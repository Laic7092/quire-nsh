import { Text, type ColorValue } from "nsh";
import { Button } from "nsh/base";
import { SOFT_CONTROL_SURFACE } from "../theme";
import { glassSurface, isApple } from "./surface";
import { CONTROL_SIZE, touchHitSlop } from "./tokens";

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
      hitSlop={touchHitSlop(CONTROL_SIZE.textButton, 8)}
      class="h-8 min-w-8 items-center justify-center rounded-xl px-2 transition-transform duration-150 ease-spring-[620,36] active:scale-[0.96] active:opacity-80 disabled:opacity-45 motion-reduce:active:scale-100"
      style={{
        ...(isApple() ? glassSurface(true) : { backgroundColor: SOFT_CONTROL_SURFACE }),
      }}
    >
      <Text class="text-sm font-medium" allowFontScaling={false} style={{ color: props.color }}>
        {props.label}
      </Text>
    </Button>
  );
}

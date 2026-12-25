import { Text, token, type ColorValue } from "nsh";
import { Button } from "nsh/base";
import { glassSurface, isApple } from "./surface";
import { CONTROL_SIZE, touchHitSlop } from "./tokens";

export function TextButton(props: {
  label: string;
  accessibilityLabel?: string;
  color: ColorValue;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
  primary?: boolean;
  large?: boolean;
}) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled ?? false}
      onPress={props.onPress}
      hitSlop={touchHitSlop(props.large ? 44 : CONTROL_SIZE.textButton, 8)}
      class={`${props.large ? "min-h-11 px-4" : "h-9 px-2.5"} min-w-9 items-center justify-center rounded-xl transition-transform duration-150 ease-spring-[620,36] active:scale-[0.96] active:opacity-80 hover:opacity-85 focus-visible:opacity-85 disabled:opacity-45 motion-reduce:active:scale-100`}
      style={{
        ...(props.primary
          ? { backgroundColor: token("primary") }
          : isApple()
            ? glassSurface(true)
            : { backgroundColor: "rgba(127, 127, 127, 0.12)" }),
      }}
    >
      <Text
        class="text-sm font-medium"
        style={{ color: props.primary ? token("primary-foreground") : props.color }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

import { Image, token } from "nsh";
import { Checkbox } from "nsh/base";
import checkIcon from "../icons/check.svg";
import minusIcon from "../icons/minus.svg";
import { CONTROL_SIZE, touchHitSlop } from "./tokens";

export function CheckMark(props: {
  checked: boolean;
  mixed?: boolean;
  label?: string;
  testID?: string;
  size?: number;
  onPress?: () => void;
}) {
  const size = () => props.size ?? CONTROL_SIZE.checkbox;
  const marked = () => Boolean(props.checked || props.mixed);
  return (
    <Checkbox
      testID={props.testID}
      checked={props.checked}
      indeterminate={Boolean(props.mixed && !props.checked)}
      disabled={!props.onPress}
      accessibilityLabel={props.onPress ? props.label : undefined}
      accessibilityElementsHidden={!props.onPress}
      hitSlop={props.onPress ? touchHitSlop(size(), 8) : undefined}
      onChange={() => props.onPress?.()}
      class={
        props.onPress
          ? "items-center justify-center rounded-md border-[1.5px] transition-transform duration-150 active:scale-[0.94] active:opacity-80"
          : "items-center justify-center rounded-md border-[1.5px]"
      }
      style={{
        width: size(),
        height: size(),
        borderColor: marked() ? token("primary") : token("border"),
        backgroundColor: marked() ? token("primary") : token("background"),
        alignItems: "center",
        justifyContent: "center",
      }}
      indicator={
        <Image
          src={props.mixed && !props.checked ? minusIcon : checkIcon}
          accessibilityElementsHidden
          fadeDuration={0}
          style={{
            width: size() * 0.66,
            height: size() * 0.66,
            tintColor: token("primary-foreground"),
            opacity: marked() ? 1 : 0,
          }}
        />
      }
    />
  );
}

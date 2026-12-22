import { Image, token } from "nsh";
import { Checkbox } from "nsh/base";
import checkIcon from "../icons/check.svg";
import minusIcon from "../icons/minus.svg";

export function CheckMark(props: {
  checked: boolean;
  mixed?: boolean;
  label?: string;
  testID?: string;
  size?: number;
  onPress?: () => void;
}) {
  const size = () => props.size ?? 22;
  const marked = () => Boolean(props.checked || props.mixed);
  return (
    <Checkbox
      testID={props.testID}
      checked={props.checked}
      indeterminate={Boolean(props.mixed && !props.checked)}
      disabled={!props.onPress}
      accessibilityLabel={props.onPress ? props.label : undefined}
      accessibilityElementsHidden={!props.onPress}
      hitSlop={props.onPress ? 8 : undefined}
      onChange={() => props.onPress?.()}
      class={
        props.onPress
          ? "items-center justify-center transition-transform duration-150 active:scale-[0.94] active:opacity-80"
          : "items-center justify-center"
      }
      style={{
        width: size(),
        height: size(),
        borderRadius: 6,
        borderWidth: 1.5,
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

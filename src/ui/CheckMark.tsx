import { Image, token, View } from "nsh";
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
    <View
      testID={props.testID}
      role={props.onPress ? "checkbox" : undefined}
      accessibilityLabel={props.onPress ? props.label : undefined}
      accessibilityState={
        props.onPress ? { checked: props.mixed ? "mixed" : props.checked } : undefined
      }
      accessibilityElementsHidden={!props.onPress}
      hitSlop={8}
      onPress={props.onPress}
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
      }}
    >
      <If when={marked()}>
        <Image
          src={props.mixed && !props.checked ? minusIcon : checkIcon}
          accessibilityElementsHidden
          fadeDuration={0}
          style={{
            width: size() * 0.66,
            height: size() * 0.66,
            tintColor: token("primary-foreground"),
          }}
        />
      </If>
    </View>
  );
}

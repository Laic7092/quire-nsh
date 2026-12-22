import { View, type JSX, type ViewStyle } from "nsh";
import { RADIUS, SURFACE } from "./tokens";

export function Card(props: {
  testID?: string;
  style?: ViewStyle;
  onPress?: () => void;
  role?: "button";
  accessibilityLabel?: string;
  children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      role={props.role}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      class={`${RADIUS.card} ${SURFACE.card} active:opacity-80`}
      style={props.style}
    >
      {props.children}
    </View>
  );
}

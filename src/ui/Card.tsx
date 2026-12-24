import { View, type JSX, type ViewStyle } from "nsh";
import { RADIUS } from "./tokens";

export function Card(props: {
  testID?: string;
  class?: string;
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
      class={`${RADIUS.card} border border-border bg-card active:opacity-80 ${props.class ?? ""}`}
      style={props.style}
    >
      {props.children}
    </View>
  );
}

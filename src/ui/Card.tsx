// The app's standard card surface.

import { View, type JSX, type ViewStyle } from "nsh";

export const CARD_RADIUS = 16;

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
      class="border border-border bg-card active:opacity-80"
      style={{ borderRadius: CARD_RADIUS, ...props.style }}
    >
      {props.children}
    </View>
  );
}

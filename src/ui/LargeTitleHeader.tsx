import { fontScale, safeArea, Text, View, type AnimatedValue, type JSX } from "nsh";
import { TYPE } from "./tokens";
import { screenEdge } from "./surface";

const HIDE_DISTANCE = 44;

export function largeTitleHeaderHeight(): number {
  return safeArea().top + 16 + 44 * fontScale();
}

export function LargeTitleHeader(props: {
  title: string;
  scroll: AnimatedValue;
  actions?: JSX.Element;
  testID?: string;
  titleTestID?: string;
  onHeightChange?: (height: number) => void;
}) {
  const opacity = props.scroll.interpolate({
    inputRange: [0, HIDE_DISTANCE],
    outputRange: [1, 0],
  });
  return (
    <View
      testID={props.testID}
      class="absolute top-0 left-0 right-0 z-20 flex-row items-center pb-2"
      style={{
        paddingTop: safeArea().top + 8,
        paddingLeft: screenEdge(16, "left"),
        paddingRight: screenEdge(16, "right"),
        pointerEvents: "box-none",
      }}
      onLayout={(event) => props.onHeightChange?.(event.bounds.size.height)}
    >
      <View class="flex-1" style={{ pointerEvents: "none" }}>
        <Text
          testID={props.titleTestID}
          allowFontScaling
          class={`${TYPE.largeTitle} text-foreground`}
          style={{ opacity }}
        >
          {props.title}
        </Text>
      </View>
      {props.actions}
    </View>
  );
}

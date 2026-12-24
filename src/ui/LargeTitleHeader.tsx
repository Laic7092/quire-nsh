import { fontScale, Text, View, type AnimatedValue, type JSX } from "nsh";

const HIDE_DISTANCE = 44;

export function largeTitleHeaderHeight(): number {
  return 16 + 44 * fontScale();
}

export function LargeTitleHeader(props: {
  title: string;
  scroll: AnimatedValue;
  leading?: JSX.Element;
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
        paddingTop: "calc(env(safe-area-inset-top) + 8px)",
        paddingLeft: 16,
        paddingRight: 16,
        pointerEvents: "box-none",
      }}
      onLayout={(event) => props.onHeightChange?.(event.bounds.size.height)}
    >
      {props.leading}
      <View class="flex-1" style={{ pointerEvents: "none" }}>
        <Text
          testID={props.titleTestID}
          allowFontScaling
          class="text-[34px] leading-[44px] font-bold text-foreground"
          style={{ opacity }}
        >
          {props.title}
        </Text>
      </View>
      {props.actions}
    </View>
  );
}

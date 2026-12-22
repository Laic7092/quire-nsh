import { Text, View, type JSX, type ViewStyle } from "nsh";

export function EmptyState(props: {
  icon?: JSX.Element;
  title?: string;
  note?: string;
  action?: JSX.Element;
  testID?: string;
  class?: string;
  style?: ViewStyle;
}) {
  return (
    <View
      testID={props.testID}
      class={`items-center justify-center gap-3 px-8 ${props.class ?? ""}`}
      style={props.style}
    >
      {props.icon}
      <If when={!!props.title || !!props.note}>
        <View class="items-center gap-1.5">
          <If when={!!props.title}>
            <Text class="text-base font-medium text-foreground">{props.title ?? ""}</Text>
          </If>
          <If when={!!props.note}>
            <Text class="text-center text-sm text-muted-foreground">{props.note ?? ""}</Text>
          </If>
        </View>
      </If>
      {props.action}
    </View>
  );
}

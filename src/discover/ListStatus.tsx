import { Text, View, type Accessor } from "nsh";
import { LoadingBar } from "../ui/Loading";

export function ListNote(props: {
  testID: string;
  note: Accessor<string>;
  busy: Accessor<boolean>;
  hasItems: Accessor<boolean>;
  loadingLabel: string;
}) {
  return (
    <If when={(props.hasItems() || props.busy()) && props.note().length > 0}>
      <View class="gap-1.5 px-4 pb-1">
        <Text
          testID={props.testID}
          class="text-xs text-muted-foreground"
          style={{ numberOfLines: 1 }}
        >
          {props.note()}
        </Text>
        <If when={props.busy()}>
          <LoadingBar label={props.loadingLabel} />
        </If>
      </View>
    </If>
  );
}

export function LoadMoreFooter(props: {
  visible: Accessor<boolean>;
  busy: Accessor<boolean>;
  hasMore: Accessor<boolean>;
  loadingLabel?: string;
}) {
  return (
    <If when={props.visible()}>
      <View class="items-center justify-center py-4">
        <If
          when={props.busy()}
          else={
            <Text class="text-xs text-muted-foreground">
              {props.hasMore() ? "继续上滑加载更多" : "没有更多了"}
            </Text>
          }
        >
          <LoadingBar label={props.loadingLabel ?? "正在加载更多"} width={140} />
        </If>
      </View>
    </If>
  );
}

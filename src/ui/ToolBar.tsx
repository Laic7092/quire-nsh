import { platform } from "nsh";
import { Icon as TabBarIcon, TabBar, type TabBarItem } from "nsh/mobile";
import { isIOS } from "./surface";

export interface ToolBarAction {
  title: string;
  symbol: string;
  svg: string;
  onPress: () => void;
}

function tabItems(actions: ToolBarAction[]): TabBarItem[] {
  return actions.map((item) => ({
    title: item.title,
    icon: isIOS() ? (
      <TabBarIcon symbol={item.symbol} />
    ) : (
      <TabBarIcon svg={item.svg} />
    ),
  }));
}

export function ToolBar(props: {
  testID: string;
  actions: ToolBarAction[];
}) {
  return (
    <TabBar
      testID={props.testID}
      items={tabItems(props.actions)}
      selectedIndex={-1}
      onChange={(event) => props.actions[event.index]?.onPress()}
      class={
        platform.os === "android"
          ? "absolute inset-x-0 bottom-0 bg-background"
          : "absolute inset-x-0 bottom-0"
      }
    />
  );
}

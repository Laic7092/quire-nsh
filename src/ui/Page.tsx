// One page skeleton: the native NavPage on iOS/Android and one shared
// desktop header, so every screen has the same title, actions and spacing.

import {
  Text,
  token,
  View,
  type Accessor,
  type HeaderItem,
  type JSX,
  type ScreenAnimation,
  type ViewStyle,
} from "nsh";
import { NavPage } from "nsh/base";
import backIcon from "../icons/back.svg";
import { IconButton } from "./IconButton";
import { isIOS, isMobile } from "./surface";

export interface DesktopBack {
  label: string;
  testID: string;
  onPress: () => void;
}

export function Page(props: {
  title: string;
  testID?: string;
  largeTitle?: boolean;
  headerVisible?: boolean;
  animation?: ScreenAnimation;
  iosHeaderItems?: HeaderItem[];
  /** The same actions on Android and as the iOS fallback; also shown on the desktop header. */
  actions?: JSX.Element;
  /** Desktop header left side. */
  desktopSubtitle?: Accessor<string> | string;
  desktopTitle?: string;
  desktopBack?: DesktopBack;
  /** Set false for pages that draw their own immersive chrome. */
  desktopHeader?: boolean | JSX.Element;
  style?: ViewStyle;
  onDismiss?: () => void;
  statusBar?: { foreground?: "auto" | "light" | "dark"; hidden?: boolean; animated?: boolean };
  children: JSX.Element;
}) {
  const mobile = isMobile();
  const subtitle =
    typeof props.desktopSubtitle === "function"
      ? props.desktopSubtitle()
      : (props.desktopSubtitle ?? "");
  const desktopTitle = props.desktopTitle ?? (props.desktopBack ? props.title : "");
  const showDesktopHeader = !mobile && props.desktopHeader !== false;
  const header =
    typeof props.desktopHeader === "object"
      ? props.desktopHeader
      : showDesktopHeader
        ? (
          <View
            class="flex-row items-center gap-2 border-b border-border px-5"
            style={{ minHeight: 44, paddingVertical: 6 }}
          >
            <If when={!!props.desktopBack}>
              <IconButton
                testID={props.desktopBack?.testID}
                icon={backIcon}
                label={props.desktopBack?.label ?? "返回"}
                size={36}
                iconSize={22}
                onPress={() => props.desktopBack?.onPress()}
              />
            </If>
            <View class="flex-1">
              <If when={!!desktopTitle} else={
                <Text class="text-xs text-muted-foreground">{subtitle}</Text>
              }>
                <Text class="text-base font-semibold text-foreground">{desktopTitle}</Text>
              </If>
            </View>
            {props.actions}
          </View>
        )
        : undefined;
  const nativeHeaderItems = isIOS() && (props.iosHeaderItems?.length ?? 0) > 0;
  const ios = nativeHeaderItems
    ? { headerRightItems: props.iosHeaderItems }
    : undefined;
  return (
    <NavPage
      title={props.title}
      testID={props.testID}
      headerLargeTitle={props.largeTitle ?? true}
      headerVisible={props.headerVisible ?? true}
      headerShadowVisible={false}
      animation={props.animation}
      ios={ios}
      headerRight={mobile && !nativeHeaderItems ? props.actions : undefined}
      header={header}
      onDismiss={props.onDismiss}
      statusBar={props.statusBar}
      style={{ flex: 1, backgroundColor: token("background"), ...props.style }}
    >
      {props.children}
    </NavPage>
  );
}

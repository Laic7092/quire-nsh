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
  headerTransparent?: boolean;
  headerTitle?: JSX.Element;
  headerBackTitle?: string;
  animation?: ScreenAnimation;
  iosHeaderItems?: HeaderItem[];
  iosHeaderLeftItems?: HeaderItem[];
  leading?: JSX.Element;
  actions?: JSX.Element;
  desktopSubtitle?: Accessor<string> | string;
  desktopTitle?: string;
  desktopBack?: DesktopBack;
  desktopHeader?: boolean | JSX.Element;
  style?: ViewStyle;
  onDismiss?: () => void;
  onBackPress?: () => void;
  statusBar?: { foreground?: "auto" | "light" | "dark"; hidden?: boolean; animated?: boolean };
  children: JSX.Element;
}) {
  const mobile = isMobile();
  const showDesktopHeader = !mobile && props.desktopHeader !== false;
  const header =
    typeof props.desktopHeader === "object"
      ? props.desktopHeader
      : showDesktopHeader
        ? (
          <View
            class="min-h-11 flex-row items-center gap-2 border-b border-border px-5 py-1.5"
          >
            {props.leading}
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
              <If when={!!(props.desktopTitle ?? (props.desktopBack ? props.title : ""))} else={
                <Text class="text-xs text-muted-foreground">
                  {typeof props.desktopSubtitle === "function"
                    ? props.desktopSubtitle()
                    : (props.desktopSubtitle ?? "")}
                </Text>
              }>
                <Text class="text-base font-semibold text-foreground">
                  {props.desktopTitle ?? (props.desktopBack ? props.title : "")}
                </Text>
              </If>
            </View>
            {props.actions}
          </View>
        )
        : undefined;
  const hasNativeHeaderItems = () =>
    isIOS() && (props.iosHeaderItems?.length ?? 0) > 0;
  const hasNativeHeaderLeftItems = () =>
    isIOS() && (props.iosHeaderLeftItems?.length ?? 0) > 0;
  const iosHost = () =>
    hasNativeHeaderItems() || hasNativeHeaderLeftItems()
      ? {
          ...(hasNativeHeaderLeftItems()
            ? { headerLeftItems: props.iosHeaderLeftItems }
            : {}),
          ...(hasNativeHeaderItems() ? { headerRightItems: props.iosHeaderItems } : {}),
        }
      : undefined;
  return (
    <NavPage
      title={props.title}
      testID={props.testID}
      headerLargeTitle={(props.largeTitle ?? true) && (props.headerVisible ?? true)}
      headerVisible={props.headerVisible ?? true}
      headerTransparent={props.headerTransparent}
      headerTitle={props.headerTitle}
      headerBackTitle={props.headerBackTitle}
      headerShadowVisible={false}
      animation={props.animation}
      ios={iosHost()}
      headerLeft={mobile && !hasNativeHeaderLeftItems() ? props.leading : undefined}
      headerRight={mobile && !hasNativeHeaderItems() ? props.actions : undefined}
      header={header}
      onDismiss={props.onDismiss}
      onBackPress={props.onBackPress}
      statusBar={props.statusBar}
      style={{
        flex: 1,
        backgroundColor: token("background"),
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
        paddingBottom: "env(safe-area-inset-bottom)",
        ...props.style,
      }}
    >
      {props.children}
    </NavPage>
  );
}

import { token, type ColorValue, type JSX } from "nsh";
import { Dialog } from "nsh/base";
import { OVERLAY, RADIUS } from "./tokens";

export function CenterDialog(props: {
  open: boolean;
  testID?: string;
  children: JSX.Element;
}) {
  return (
    <Dialog
      testID={props.testID}
      open={props.open}
      animation="fade"
      class={`${RADIUS.card} border border-border bg-card px-6 py-5`}
      style={{ minWidth: 200, marginHorizontal: "auto", marginVertical: "auto" }}
      backdropStyle={{ backgroundColor: OVERLAY.dialog }}
    >
      {props.children}
    </Dialog>
  );
}

export function FullscreenDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testID?: string;
  background?: ColorValue;
  statusBarHidden?: boolean;
  children: JSX.Element;
}) {
  const background = props.background ?? token("background");
  return (
    <Dialog
      testID={props.testID}
      open={props.open}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      presentation="fullScreen"
      statusBar={{ hidden: props.statusBarHidden ?? false }}
      class="flex-1"
      style={{ flex: 1, backgroundColor: background }}
    >
      {props.children}
    </Dialog>
  );
}

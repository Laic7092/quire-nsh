// Shared modal shells for the two cases a page sheet doesn't cover:
// a small centered status card and a full-screen viewer.

import { token, type ColorValue, type JSX } from "nsh";
import { Dialog } from "nsh/base";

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
      class="rounded-2xl border border-border bg-card px-6 py-5"
      style={{ minWidth: 200, marginHorizontal: "auto", marginVertical: "auto" }}
      backdropStyle={{ backgroundColor: "rgba(0, 0, 0, 0.30)" }}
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

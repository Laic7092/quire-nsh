import { token } from "nsh";
import { Progress } from "nsh/base";

export function LoadingBar(props: { label: string; width?: number }) {
  return (
    <Progress
      indeterminate
      accessibilityLabel={props.label}
      style={{ height: 3, ...(props.width !== undefined ? { width: props.width } : {}) }}
      trackStyle={{ height: 3, borderRadius: 2, backgroundColor: token("muted") }}
      indicatorClass="w-1/3 animate-pulse"
      indicatorStyle={{ height: 3, borderRadius: 2, backgroundColor: token("primary") }}
    />
  );
}

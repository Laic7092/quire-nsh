// One labelled form field, shared by every settings-like page.

import { Text, View } from "nsh";
import { Input } from "nsh/base";

export function Field(props: {
  label: string;
  value: string;
  placeholder?: string;
  masked?: boolean;
  testID?: string;
  onChange: (value: string) => void;
}) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Input
        testID={props.testID}
        value={props.value}
        placeholder={props.placeholder}
        masked={props.masked ?? false}
        onChange={(event: { value: string }) => props.onChange(event.value)}
        class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
      />
    </View>
  );
}

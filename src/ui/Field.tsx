import { Text, View, type AutoCapitalize, type KeyboardType, type ReturnKeyType } from "nsh";
import { Input } from "nsh/base";

export function Field(props: {
  label: string;
  value: string;
  placeholder?: string;
  masked?: boolean;
  testID?: string;
  keyboardType?: KeyboardType;
  autoCapitalize?: AutoCapitalize;
  autoCorrect?: boolean;
  returnKeyType?: ReturnKeyType;
  onChange: (value: string) => void;
}) {
  return (
    <View class="gap-1.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Input
        testID={props.testID}
        accessibilityLabel={props.label}
        value={props.value}
        placeholder={props.placeholder}
        masked={props.masked ?? false}
        keyboardType={props.keyboardType}
        autoCapitalize={props.autoCapitalize}
        autoCorrect={props.autoCorrect}
        returnKeyType={props.returnKeyType}
        onChange={(event: { value: string }) => props.onChange(event.value)}
        class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
      />
    </View>
  );
}

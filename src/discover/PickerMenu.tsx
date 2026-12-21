import { Image, Text, token, View } from "nsh";
import { MenuButton, Select, type MenuButtonItem } from "nsh/base";
import chevronDownIcon from "../icons/chevron-down.svg";
import { isMobile } from "../ui/surface";

export interface PickerOption {
  id: string;
  label: string;
}

export function PickerMenu(props: {
  testID?: string;
  label: string;
  value: string;
  options: PickerOption[];
  onChange: (id: string) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  const selectedLabel = () =>
    props.options.find((option) => option.id === props.value)?.label ??
    props.placeholder ??
    "未选择";

  const trigger = props.compact ? (
    <View
      class="flex-row items-center gap-1 rounded-full border px-2.5 active:opacity-70"
      style={{
        height: 32,
        maxWidth: 170,
        borderColor: token("border"),
        backgroundColor: token("card"),
      }}
    >
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="flex-1 text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
        {selectedLabel()}
      </Text>
      <Image
        src={chevronDownIcon}
        accessibilityElementsHidden
        style={{ width: 12, height: 12, tintColor: token("muted-foreground") }}
        fadeDuration={0}
      />
    </View>
  ) : (
    <View
      class="w-full flex-row items-center gap-2 rounded-lg bg-muted px-2.5 active:opacity-70"
      style={{ height: 34 }}
    >
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>
        {selectedLabel()}
      </Text>
    </View>
  );

  if (isMobile()) {
    const items = (): MenuButtonItem[] =>
      props.options.map((option) => ({
        id: option.id,
        label: option.label,
        checked: option.id === props.value,
      }));
    return (
      <MenuButton
        testID={props.testID}
        items={items()}
        title={props.label}
        accessibilityLabel={`${props.label}：${selectedLabel()}`}
        disabled={props.disabled || props.options.length === 0}
        class={props.compact ? "" : "flex-1"}
        onSelect={(event) => props.onChange(event.id)}
      >
        {trigger}
      </MenuButton>
    );
  }

  return (
    <Select
      testID={props.testID}
      class={props.compact ? "" : "flex-1"}
      items={props.options.map((option) => ({
        value: option.id,
        title: option.label,
      }))}
      value={props.value === "" ? null : props.value}
      placeholder={props.placeholder ?? "未选择"}
      searchable={props.options.length > 8}
      searchPlaceholder={`搜索${props.label}`}
      accessibilityLabel={props.label}
      disabled={props.disabled || props.options.length === 0}
      trigger={trigger}
      popupClass={
        isMobile()
          ? "rounded-t-2xl border-t border-border bg-card p-1"
          : "min-w-56 rounded-xl border border-border bg-card p-1 shadow-lg"
      }
      itemClass="rounded-lg px-3 py-2.5 text-sm text-foreground focus:bg-muted selected:bg-muted"
      onChange={(event) => {
        if (event.value !== null) props.onChange(event.value);
      }}
    />
  );
}

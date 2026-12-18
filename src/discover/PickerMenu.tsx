// A compact dropdown for choosing a source or category. On iOS/Android it is
// the system menu (UIMenu / popup menu); desktops and the web get the drawn
// popup menu.

import { Text, View } from "nsh";
import { Menu, MenuButton, MenuItem, type MenuButtonItem } from "nsh/base";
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
}) {
  const selectedLabel = () =>
    props.options.find((option) => option.id === props.value)?.label ??
    props.placeholder ??
    "未选择";

  const trigger = (
    <View
      class="flex-row items-center gap-2 rounded-xl border border-border bg-card px-3"
      style={{ height: 40, width: "100%" }}
    >
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>
        {selectedLabel()}
      </Text>
      <Text class="text-xs text-muted-foreground">▾</Text>
    </View>
  );

  if (isMobile()) {
    const items: MenuButtonItem[] = props.options.map((option) => ({
      id: option.id,
      label: option.label,
      checked: option.id === props.value,
    }));
    return (
      <MenuButton
        testID={props.testID}
        items={items}
        title={props.label}
        accessibilityLabel={`${props.label}：${selectedLabel()}`}
        disabled={props.disabled || props.options.length === 0}
        class="flex-1"
        onSelect={(event) => props.onChange(event.id)}
      >
        {trigger}
      </MenuButton>
    );
  }

  return (
    <View class="flex-1" testID={props.testID}>
      <Menu
        trigger={trigger}
        popupClass="min-w-56 rounded-xl border border-border bg-card p-1 shadow-lg"
      >
        <Each of={props.options} key={(option) => option.id}>
          {(option) => (
            <MenuItem
              checked={option().id === props.value}
              onSelect={() => props.onChange(option().id)}
              class="rounded-lg px-3 py-2 active:bg-muted"
            >
              <Text class="text-sm text-foreground">{option().label}</Text>
            </MenuItem>
          )}
        </Each>
      </Menu>
    </View>
  );
}

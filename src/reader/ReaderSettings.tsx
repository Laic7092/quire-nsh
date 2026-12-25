import { Scroll, Text, View, type Accessor } from "nsh";
import minusIcon from "../icons/minus.svg";
import plusIcon from "../icons/plus.svg";
import { PALETTES, THEME_LABELS, type Palette } from "../theme";
import type { PageAnimation, ReaderMode, ReaderSettings, ReaderTheme } from "../types";
import { READER_LIMITS, clampSetting } from "../settings";
import { IconButton } from "../ui/IconButton";
import { glassSurface, isApple } from "../ui/surface";
import { TextButton } from "../ui/TextButton";
import { RADIUS, touchHitSlop } from "../ui/tokens";

const MODE_LABELS: { mode: ReaderMode; label: string }[] = [
  { mode: "scroll", label: "无缝滚动" },
  { mode: "paged", label: "分页" },
];

const PAGE_ANIMATION_LABELS: { animation: PageAnimation; label: string }[] = [
  { animation: "slide", label: "滑动" },
  { animation: "fade", label: "淡入淡出" },
];

const LINE_HEIGHT_STEPS = [1.5, 1.75, 2.0, 2.3];

const FONT_LABELS: { font: "book" | "serif" | "sans-serif"; label: string }[] = [
  { font: "book", label: "原书" },
  { font: "serif", label: "衬线" },
  { font: "sans-serif", label: "无衬线" },
];

function swatchBorder(theme: ReaderTheme, palette: Palette): string {
  if (theme === "auto") return palette.border;
  return PALETTES[theme].border;
}

function swatchHalf(theme: ReaderTheme, half: 0 | 1): string {
  if (theme === "auto") {
    return half === 0 ? PALETTES.light.background : PALETTES.dark.background;
  }
  return PALETTES[theme].background;
}

function SegmentedControl<T extends string>(props: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  testIDPrefix: string;
  palette: Palette;
  onChange: (value: T) => void;
}) {
  return (
    <View class="flex-1" style={{ gap: 6 }}>
      <Text class="text-xs" style={{ color: props.palette.muted }}>
        {props.label}
      </Text>
      <View
        class="h-9 flex-row overflow-hidden rounded-[10px] border"
        style={{ borderColor: props.palette.border }}
      >
        <Each of={props.options} key={(entry) => entry.value}>
          {(entry) => (
            <View
              testID={`${props.testIDPrefix}-${entry().value}`}
              role="button"
              accessibilityLabel={`${props.label} ${entry().label}`}
              accessibilityState={{ selected: props.value === entry().value }}
              onPress={() => props.onChange(entry().value)}
              class="flex-1 items-center justify-center transition-transform duration-150 ease-spring-[620,36] active:scale-[0.97] active:opacity-80 hover:opacity-90 motion-reduce:active:scale-100"
              hitSlop={touchHitSlop(36)}
              style={{
                backgroundColor:
                  props.value === entry().value ? props.palette.accent : "transparent",
              }}
            >
              <Text
                class={`text-sm ${props.value === entry().value ? "font-semibold" : ""}`}
                style={{
                  color:
                    props.value === entry().value
                      ? props.palette.accentForeground
                      : props.palette.foreground,
                }}
              >
                {entry().label}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

function SettingCard(props: {
  label: string;
  value: string;
  decreaseLabel: string;
  increaseLabel: string;
  onDecrease: () => void;
  onIncrease: () => void;
  testIDPrefix: string;
  palette: Palette;
  valueWidth?: number;
  valueTestID?: string;
  onValuePress?: () => void;
}) {
  const p = () => props.palette;
  return (
    <View
      class={`flex-1 gap-2 p-2.5 ${RADIUS.panel} border`}
      style={{
        backgroundColor: p().card,
        borderColor: p().border,
      }}
    >
      <Text class="text-xs" style={{ color: p().muted }}>
        {props.label}
      </Text>
      <View class="flex-row items-center justify-between">
        <IconButton
          icon={minusIcon}
          label={props.decreaseLabel}
          color={p().foreground}
          onPress={props.onDecrease}
          size={30}
          surface={
            isApple() ? glassSurface(true, p()) : { backgroundColor: p().card }
          }
          testID={`${props.testIDPrefix}-smaller`}
        />
        <If
          when={props.onValuePress}
          else={
            <Text
              testID={props.valueTestID}
              class="text-sm font-medium"
              style={{
                color: p().foreground,
                width: props.valueWidth,
                textAlign: "center",
              }}
            >
              {props.value}
            </Text>
          }
        >
          {(press) => (
            <TextButton
              label={props.value}
              accessibilityLabel={props.label}
              color={p().foreground}
              onPress={press()}
              testID={props.valueTestID}
            />
          )}
        </If>
        <IconButton
          icon={plusIcon}
          label={props.increaseLabel}
          color={p().foreground}
          onPress={props.onIncrease}
          size={30}
          surface={
            isApple() ? glassSurface(true, p()) : { backgroundColor: p().card }
          }
          testID={`${props.testIDPrefix}-larger`}
        />
      </View>
    </View>
  );
}

export function ReaderSettingsPanel(props: {
  settings: Accessor<ReaderSettings>;
  palette: Accessor<Palette>;
  onChange: (patch: Partial<ReaderSettings>) => void;
}) {
  const p = () => props.palette();
  const settings = () => props.settings();

  function change(patch: Partial<ReaderSettings>) {
    props.onChange(patch);
  }

  function stepFontSize(delta: number) {
    const next = clampSetting(settings().fontSize + delta, READER_LIMITS.fontSize.min, READER_LIMITS.fontSize.max);
    change({ fontSize: next });
  }

  function cycleLineHeight() {
    const current = settings().lineHeight;
    const index = LINE_HEIGHT_STEPS.findIndex((value) => Math.abs(value - current) < 0.01);
    change({ lineHeight: LINE_HEIGHT_STEPS[(index + 1) % LINE_HEIGHT_STEPS.length] });
  }

  function stepLineHeight(delta: number) {
    const current = settings().lineHeight;
    const index = LINE_HEIGHT_STEPS.findIndex((value) => Math.abs(value - current) < 0.01);
    const next = LINE_HEIGHT_STEPS[
      Math.min(LINE_HEIGHT_STEPS.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta))
    ];
    change({ lineHeight: next });
  }

  function stepPageMargin(delta: number) {
    change({ pageMargin: clampSetting(settings().pageMargin + delta, READER_LIMITS.pageMargin.min, READER_LIMITS.pageMargin.max) });
  }

  function stepParagraphSpacing(delta: number) {
    const next = Math.round((settings().paragraphSpacing + delta) * 100) / 100;
    change({ paragraphSpacing: clampSetting(next, READER_LIMITS.paragraphSpacing.min, READER_LIMITS.paragraphSpacing.max) });
  }

  return (
    <Scroll class="flex-1" keyboardDismissMode="interactive" contentStyle={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
    <View testID="settings-sheet">
      <View class="gap-3.5 p-4">
        <View class="flex-row gap-2.5">
          <SegmentedControl
            label="翻页方式"
            options={MODE_LABELS.map((entry) => ({ value: entry.mode, label: entry.label }))}
            value={settings().mode}
            testIDPrefix="mode"
            palette={p()}
            onChange={(mode) => change({ mode })}
          />

          <If when={settings().mode === "paged"}>
            <SegmentedControl
              label="翻页动画"
              options={PAGE_ANIMATION_LABELS.map((entry) => ({
                value: entry.animation,
                label: entry.label,
              }))}
              value={settings().pageAnimation}
              testIDPrefix="page-animation"
              palette={p()}
              onChange={(pageAnimation) => change({ pageAnimation })}
            />
          </If>
        </View>

        <View class="flex-row items-center gap-2.5">
          <Text class="text-xs" style={{ color: p().muted, width: 28 }}>
            背景
          </Text>
          <View class="flex-1 flex-row gap-2">
            <Each of={THEME_LABELS} key={(entry) => entry.theme}>
              {(entry) => (
                <View
                  testID={`theme-${entry().theme}`}
                  role="button"
                  accessibilityLabel={`背景 ${entry().label}`}
                  accessibilityState={{ selected: settings().theme === entry().theme }}
                  onPress={() => change({ theme: entry().theme })}
                  class="h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-[10px] border transition-transform duration-150 ease-spring-[620,36] active:scale-[0.96] active:opacity-80 hover:opacity-90 motion-reduce:active:scale-100"
                  hitSlop={touchHitSlop(40)}
                  style={{
                    borderColor:
                      settings().theme === entry().theme ? p().accent : p().border,
                    backgroundColor:
                      settings().theme === entry().theme ? `${p().accent}14` : "transparent",
                  }}
                >
                  <View
                    class="flex-row"
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 8,
                      overflow: "hidden",
                      borderWidth: 1,
                      borderColor: swatchBorder(entry().theme, p()),
                    }}
                  >
                    <View
                      class="flex-1"
                      style={{ backgroundColor: swatchHalf(entry().theme, 0) }}
                    />
                    <View
                      class="flex-1"
                      style={{ backgroundColor: swatchHalf(entry().theme, 1) }}
                    />
                  </View>
                  <Text
                    class={`text-xs ${settings().theme === entry().theme ? "font-semibold" : ""}`}
                    style={{
                      color:
                        settings().theme === entry().theme
                          ? p().accent
                          : p().foreground,
                    }}
                  >
                    {entry().label}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>

        <SegmentedControl
          label="字体"
          options={FONT_LABELS.map((entry) => ({ value: entry.font, label: entry.label }))}
          value={settings().fontFamily ?? "book"}
          testIDPrefix="font-family"
          palette={p()}
          onChange={(fontFamily) => change({ fontFamily })}
        />

        <View class="gap-2">
          <View class="flex-row gap-2.5">
            <SettingCard
              label="字号"
              value={`${settings().fontSize}`}
              valueWidth={28}
              decreaseLabel="缩小字号"
              increaseLabel="放大字号"
              onDecrease={() => stepFontSize(-1)}
              onIncrease={() => stepFontSize(1)}
              testIDPrefix="font"
              palette={p()}
            />
            <SettingCard
              label="行距"
              value={`${settings().lineHeight.toFixed(2).replace(/0$/, "")} 倍`}
              decreaseLabel="减小行距"
              increaseLabel="增大行距"
              onDecrease={() => stepLineHeight(-1)}
              onIncrease={() => stepLineHeight(1)}
              onValuePress={cycleLineHeight}
              valueTestID="line-height"
              testIDPrefix="line-height"
              palette={p()}
            />
          </View>

          <View class="flex-row gap-2.5">
            <SettingCard
              label="页边距"
              value={`${settings().pageMargin}`}
              valueWidth={32}
              decreaseLabel="减小页边距"
              increaseLabel="增大页边距"
              onDecrease={() => stepPageMargin(-2)}
              onIncrease={() => stepPageMargin(2)}
              testIDPrefix="margin"
              palette={p()}
            />
            <SettingCard
              label="段间距"
              value={`${settings().paragraphSpacing.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} 行`}
              valueWidth={50}
              decreaseLabel="减小段间距"
              increaseLabel="增大段间距"
              onDecrease={() => stepParagraphSpacing(-0.25)}
              onIncrease={() => stepParagraphSpacing(0.25)}
              testIDPrefix="spacing"
              palette={p()}
            />
          </View>
        </View>
      </View>
    </View>
    </Scroll>
  );
}

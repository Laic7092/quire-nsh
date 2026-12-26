import { Keyboard, Scroll, signal, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import { importBookSources } from "../legado/sources";
import { messageOf } from "../theme";
import { Sheet } from "../ui/Sheet";
import { showToast } from "../ui/toast";
import { KEYBOARD_INSET } from "../ui/tokens";

export function SourceImportDialog(props: {
  open: Accessor<boolean>;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}) {
  const text = signal("");
  const busy = signal(false);

  async function submit() {
    if (busy()) return;
    const value = text().trim();
    if (!value) {
      props.onOpenChange(false);
      return;
    }
    busy.set(true);
    try {
      const result = await importBookSources(value);
      const imported = result.added > 0 || result.rssAdded > 0 || result.replaceAdded > 0;
      if (imported) {
        text.set("");
        const parts: string[] = [];
        if (result.added > 0) parts.push(`${result.added} 个书源`);
        if (result.rssAdded > 0) parts.push(`${result.rssAdded} 个订阅源`);
        if (result.replaceAdded > 0) parts.push(`${result.replaceAdded} 条净化规则`);
        showToast(`已导入 ${parts.join("、")}`);
        props.onImported();
        props.onOpenChange(false);
      } else {
        const skipped = result.skipped + result.rssSkipped + result.replaceSkipped;
        showToast(
          skipped > 0
            ? `这 ${skipped} 个来源或规则已经导入过了`
            : "没有找到书源、订阅源或净化规则",
          { testID: "source-import-note" },
        );
      }
    } catch (error) {
      showToast(messageOf(error), { testID: "source-import-note" });
    }
    busy.set(false);
  }

  return (
    <Sheet
      open={props.open()}
      onOpenChange={props.onOpenChange}
      title="导入书源"
      closeLabel="关闭"
      closeTestID="source-import-close"
      onClose={() => props.onOpenChange(false)}
      onConfirm={() => void submit()}
      confirmLabel={busy() ? "正在导入" : "导入"}
      confirmTestID="source-import-save"
      confirmDisabled={busy()}
      height="tall"
    >
      <Scroll class="flex-1" keyboardDismissMode="interactive" contentStyle={{ paddingBottom: KEYBOARD_INSET }}>
      <View testID="source-import-sheet" class="gap-3 p-4" onPress={() => Keyboard.dismiss()} style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
        <Input
          testID="source-import-input"
          accessibilityLabel="书源或订阅源内容"
          value={text()}
          placeholder="粘贴书源/订阅源 JSON、JS 书源、链接或分享文本"
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          onChange={(event: { value: string }) => text.set(event.value)}
          class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          style={{ minHeight: 140, maxHeight: 240 }}
        />
      </View>
      </Scroll>
    </Sheet>
  );
}

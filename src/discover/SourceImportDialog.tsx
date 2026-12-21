import { Keyboard, signal, Text, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import { importBookSources } from "../legado/sources";
import { messageOf } from "../theme";
import { Sheet } from "../ui/Sheet";

export function SourceImportDialog(props: {
  open: Accessor<boolean>;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}) {
  const text = signal("");
  const busy = signal(false);
  const note = signal("");

  async function submit() {
    if (busy()) return;
    const value = text().trim();
    if (!value) {
      props.onOpenChange(false);
      return;
    }
    busy.set(true);
    note.set("");
    try {
      const result = await importBookSources(value);
      const imported = result.added > 0 || result.rssAdded > 0;
      if (imported) {
        text.set("");
        note.set("");
        props.onImported();
        props.onOpenChange(false);
      } else {
        const skipped = result.skipped + result.rssSkipped;
        note.set(
          skipped > 0
            ? `这 ${skipped} 个来源已经导入过了`
            : "没有找到书源或订阅源规则",
        );
      }
    } catch (error) {
      note.set(messageOf(error));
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
      detents={["medium", "large"]}
      defaultDetent="medium"
    >
      <View testID="source-import-sheet" class="gap-3 p-4" onPress={() => Keyboard.dismiss()}>
        <Input
          testID="source-import-input"
          value={text()}
          placeholder="粘贴书源/订阅源 JSON、链接或分享文本"
          multiline
          onChange={(event: { value: string }) => text.set(event.value)}
          class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          style={{ minHeight: 140, maxHeight: 240 }}
        />
        <If when={note().length > 0}>
          <Text testID="source-import-note" class="text-xs text-muted-foreground">
            {note()}
          </Text>
        </If>
      </View>
    </Sheet>
  );
}

import { Keyboard, signal, Text, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import checkIcon from "../icons/check.svg";
import { importBookSources } from "../legado/sources";
import { messageOf } from "../theme";
import { IconButton } from "../ui/IconButton";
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
      note.set("先粘贴书源/订阅源 JSON 或分享链接");
      return;
    }
    busy.set(true);
    note.set("");
    try {
      const result = await importBookSources(value);
      if (result.added > 0 || result.rssAdded > 0) props.onImported();
      const parts: string[] = [];
      if (result.added > 0) parts.push(`${result.added} 个书源`);
      if (result.rssAdded > 0) parts.push(`${result.rssAdded} 个订阅源`);
      const skipped = result.skipped + result.rssSkipped;
      note.set(
        parts.length > 0
          ? `导入 ${parts.join("、")}${skipped > 0 ? `，跳过 ${skipped} 个已有` : ""}`
          : skipped > 0
            ? `这 ${skipped} 个来源已经导入过了`
            : "没有找到书源或订阅源规则",
      );
      if (result.added > 0 || result.rssAdded > 0) text.set("");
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
    >
      <View testID="source-import-sheet" class="gap-3 p-4" onPress={() => Keyboard.dismiss()}>
        <Input
          testID="source-import-input"
          value={text()}
          placeholder="粘贴书源/订阅源 JSON、链接或分享文本"
          multiline
          onChange={(event: { value: string }) => text.set(event.value)}
          class="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
          style={{ minHeight: 140 }}
        />
        <Text testID="source-import-note" class="text-xs text-muted-foreground">
          {note() || "支持书源、订阅源、数组和带 src 的分享链接"}
        </Text>
        <View class="flex-row items-center justify-end gap-2">
          <IconButton
            testID="source-import-save"
            icon={checkIcon}
            label={busy() ? "正在导入" : "导入"}
            tone="primary"
            disabled={busy()}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Sheet>
  );
}

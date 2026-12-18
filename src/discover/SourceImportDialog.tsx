import { signal, Text, View, type Accessor } from "nsh";
import { Dialog, Input } from "nsh/base";
import checkIcon from "../icons/check.svg";
import closeIcon from "../icons/close.svg";
import { importBookSources } from "../legado/sources";
import { messageOf } from "../theme";
import { ActionIcon } from "./ActionIcon";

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
      note.set("先粘贴书源 JSON 或分享链接");
      return;
    }
    busy.set(true);
    note.set("");
    try {
      const result = await importBookSources(value);
      if (result.added > 0) props.onImported();
      note.set(
        result.added > 0
          ? `导入 ${result.added} 个书源${result.skipped > 0 ? `，跳过 ${result.skipped} 个已有` : ""}`
          : result.skipped > 0
            ? `这 ${result.skipped} 个书源已经导入过了`
            : "没有找到书源规则",
      );
      if (result.added > 0) text.set("");
    } catch (error) {
      note.set(messageOf(error));
    }
    busy.set(false);
  }

  return (
    <Dialog
      open={props.open()}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      animation="fade"
      class="rounded-2xl bg-card p-4"
      style={{ width: "90%", maxWidth: 520, marginHorizontal: "auto", marginVertical: "auto" }}
      backdropStyle={{ backgroundColor: "rgba(0,0,0,0.35)" }}
    >
      <View testID="source-import-sheet" class="gap-3">
        <View class="flex-row items-center justify-between">
          <Text class="text-base font-semibold text-foreground">导入书源</Text>
          <ActionIcon
            testID="source-import-close"
            icon={closeIcon}
            label="关闭"
            muted
            onPress={() => props.onOpenChange(false)}
          />
        </View>
        <Input
          testID="source-import-input"
          value={text()}
          placeholder="粘贴书源 JSON、链接或分享文本"
          multiline
          onChange={(event) => text.set(event.value)}
          class="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          style={{ minHeight: 140 }}
        />
        <Text testID="source-import-note" class="text-xs text-muted-foreground">
          {note() || "支持单个书源、书源数组和带 src 的分享链接"}
        </Text>
        <View class="flex-row items-center justify-end gap-2">
          <ActionIcon
            testID="source-import-save"
            icon={checkIcon}
            label={busy() ? "正在导入" : "导入"}
            primary
            disabled={busy()}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}

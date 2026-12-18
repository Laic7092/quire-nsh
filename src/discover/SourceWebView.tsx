import { signal, Text, View, WebView, type Accessor } from "nsh";
import { Sheet } from "../ui/Sheet";

export interface WebPage {
  url: string;
  title: string;
  note: string;
}

export function SourceWebView(props: {
  page: Accessor<WebPage | null>;
  onClose: () => void;
}) {
  const loading = signal(false);
  const error = signal("");

  return (
    <Sheet
      open={props.page() !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={props.page()?.title || "书源页面"}
      closeLabel="关闭网页"
      closeTestID="source-webview-close"
      onClose={props.onClose}
      height="tall"
    >
      <If when={props.page() !== null}>
        <View testID="source-webview-overlay" class="flex-1">
          <Text
            class="px-4 py-2 text-xs text-muted-foreground"
            style={{ numberOfLines: 1 }}
          >
            {error() || (loading() ? "正在加载…" : (props.page()?.note ?? ""))}
          </Text>
          <WebView
            testID="source-webview"
            src={props.page()?.url ?? "about:blank"}
            onLoadStart={() => {
              loading.set(true);
              error.set("");
            }}
            onLoad={() => loading.set(false)}
            onError={(event: { message: string }) => {
              loading.set(false);
              error.set(event.message);
            }}
            style={{ flex: 1 }}
          />
        </View>
      </If>
    </Sheet>
  );
}

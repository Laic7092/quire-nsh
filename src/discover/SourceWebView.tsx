import { signal, Text, token, View, WebView, type Accessor } from "nsh";
import closeIcon from "../icons/close.svg";
import { ActionIcon } from "./ActionIcon";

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
    <If when={props.page() !== null}>
      <View
        testID="source-webview-overlay"
        class="absolute inset-0 z-50"
        style={{ backgroundColor: token("background") }}
      >
        <View class="flex-row items-center gap-2 border-b border-border px-3 py-1">
          <ActionIcon
            testID="source-webview-close"
            icon={closeIcon}
            label="关闭网页"
            onPress={props.onClose}
          />
          <View class="flex-1">
            <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
              {props.page()?.title ?? ""}
            </Text>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {error() || (loading() ? "正在加载…" : (props.page()?.note ?? ""))}
            </Text>
          </View>
        </View>
        <WebView
          testID="source-webview"
          src={props.page()?.url ?? "about:blank"}
          onLoadStart={() => {
            loading.set(true);
            error.set("");
          }}
          onLoad={() => loading.set(false)}
          onError={(event) => {
            loading.set(false);
            error.set(event.message);
          }}
          style={{ flex: 1 }}
        />
      </View>
    </If>
  );
}

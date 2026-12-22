import { Clipboard, type ViewRef } from "nsh";
import { Share } from "nsh-extra";
import { showToast } from "./toast";

export interface SharePayload {
  title?: string;
  text?: string;
  url?: string;
  anchor?: ViewRef;
}

export async function shareContent(payload: SharePayload): Promise<boolean> {
  const text = payload.text?.trim() ?? "";
  const url = payload.url?.trim() ?? "";
  if (!text && !url) return false;
  try {
    if (await Share.available()) {
      await Share.show({
        ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
        ...(text ? { text } : {}),
        ...(url ? { url } : {}),
        ...(payload.anchor ? { anchor: payload.anchor } : {}),
      });
      return true;
    }
  } catch {
  }
  const fallback = [payload.title?.trim(), text, url].filter(Boolean).join("\n");
  if (!fallback) return false;
  try {
    const status = await Clipboard.writeText(fallback);
    if (status === "failed") {
      showToast("分享失败");
      return false;
    }
    showToast("已复制内容，可粘贴分享");
    return true;
  } catch {
    showToast("分享失败");
    return false;
  }
}

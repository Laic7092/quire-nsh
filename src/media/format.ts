import type { MediaEntry } from "./store";

export function formatMediaTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0:00";
  const total = Math.floor(value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function mediaKindLabel(sourceType: number): string {
  return sourceType === 1 ? "音频" : "视频";
}

export function mediaEntryProgressText(entry: MediaEntry): string {
  const progress = entry.progress;
  const kind = mediaKindLabel(entry.sourceType);
  if (!progress) return kind;
  const current = formatMediaTime(progress.seconds);
  const total =
    typeof progress.duration === "number" && progress.duration > 0
      ? ` / ${formatMediaTime(progress.duration)}`
      : "";
  return `${kind} · 第 ${progress.chapter + 1} 集 · ${current}${total}`;
}

export function mediaProgressPercent(progress: MediaEntry["progress"]): number {
  if (!progress || !progress.duration || progress.duration <= 0) return 0;
  return Math.max(0, Math.min(100, (progress.seconds / progress.duration) * 100));
}

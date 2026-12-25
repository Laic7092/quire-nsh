import {
  AudioPlayer,
  signal,
  type AudioPlayerState,
} from "nsh";
import { fetchOnlineMedia, mediaUrlsOf } from "../legado/search";
import type { EngineBook, EngineChapter } from "../legado/types";
import { htmlToText } from "../text";
import { messageOf } from "../theme";
import { findMediaEntry, mediaEntryId, saveMediaProgress } from "./store";

export interface AudioSession {
  entryId: string;
  sourceId: string;
  sourceName: string;
  sourceType: number;
  book: EngineBook;
  chapters: EngineChapter[];
}

export const audioSession = signal<AudioSession | null>(null);
export const audioChapter = signal(0);
export const audioUrls = signal<string[]>([]);
export const audioUrlIndex = signal(0);
export const audioSubContent = signal("");
export const audioBusy = signal(false);
export const audioError = signal("");
export const audioPosition = signal(0);
export const audioDuration = signal(0);
export const audioState = signal<AudioPlayerState>("idle");
export const audioRate = signal(1);
export const audioBuffering = signal(false);

let player: AudioPlayer | null = null;
let loadSeq = 0;
let loaded = false;
let resumeSeconds = 0;
let resumePending = false;
let savedAt = 0;

function disposePlayer(): void {
  const current = player;
  player = null;
  if (!current) return;
  try {
    current.dispose();
  } catch {}
}

export function persistAudioProgress(force = false): void {
  const session = audioSession();
  if (!session || !loaded) return;
  const seconds = audioPosition();
  if (!force && seconds <= 0) return;
  const now = Date.now();
  if (!force && now - savedAt < 3000) return;
  savedAt = now;
  const duration = audioDuration();
  void saveMediaProgress(
    session.entryId,
    audioChapter(),
    seconds,
    duration > 0 ? duration : undefined,
  );
}

function attachPlayer(seq: number, next: AudioPlayer): void {
  next.on("load", (event) => {
    if (seq !== loadSeq || player !== next) return;
    if (Number.isFinite(event.duration) && event.duration > 0) {
      audioDuration.set(event.duration);
    }
    if (resumePending) {
      resumePending = false;
      const target = resumeSeconds;
      resumeSeconds = 0;
      const duration = Number.isFinite(event.duration) ? event.duration : Number.POSITIVE_INFINITY;
      if (target > 0 && target < duration - 1) {
        try {
          next.seek(target);
          audioPosition.set(target);
        } catch {}
      }
    }
  });
  next.on("progress", (progress) => {
    if (seq !== loadSeq || player !== next) return;
    audioPosition.set(progress.currentTime);
    if (Number.isFinite(progress.duration) && progress.duration > 0) {
      audioDuration.set(progress.duration);
    }
    audioState.set(next.state);
    persistAudioProgress();
  });
  next.on("buffer", (buffer) => {
    if (seq !== loadSeq || player !== next) return;
    audioBuffering.set(buffer.buffering);
  });
  next.on("end", () => {
    if (seq !== loadSeq || player !== next) return;
    audioBuffering.set(false);
    audioState.set("ended");
    const duration = audioDuration();
    if (duration > 0) audioPosition.set(duration);
    persistAudioProgress(true);
    const session = audioSession();
    if (session && audioChapter() < session.chapters.length - 1) {
      void loadAudioChapter(audioChapter() + 1);
    }
  });
  next.on("error", (error) => {
    if (seq !== loadSeq || player !== next) return;
    audioBuffering.set(false);
    audioState.set("idle");
    audioError.set(error.message || "音频播放失败");
  });
}

function playCurrent(seq: number, next: AudioPlayer): void {
  audioState.set("loading");
  void next
    .play()
    .then(() => {
      if (seq !== loadSeq || player !== next) return;
      audioState.set("playing");
    })
    .catch((reason: unknown) => {
      if (seq !== loadSeq || player !== next) return;
      audioState.set("idle");
      audioError.set(messageOf(reason));
    });
}

function createPlayer(seq: number, urls: string[], index: number): void {
  disposePlayer();
  const url = urls[index];
  if (!url) return;
  audioUrlIndex.set(index);
  let next: AudioPlayer;
  try {
    next = new AudioPlayer(url, { rate: audioRate() });
  } catch (reason) {
    audioState.set("idle");
    audioError.set(messageOf(reason));
    return;
  }
  player = next;
  loaded = true;
  attachPlayer(seq, next);
  playCurrent(seq, next);
}

export async function loadAudioChapter(index: number): Promise<void> {
  const session = audioSession();
  if (!session) return;
  const chapter = session.chapters[index];
  if (!chapter) {
    audioBusy.set(false);
    audioError.set("没有可播放的章节");
    audioState.set("idle");
    return;
  }
  if (loaded) persistAudioProgress(true);
  const seq = ++loadSeq;
  loaded = false;
  resumePending = false;
  resumeSeconds = 0;
  savedAt = 0;
  disposePlayer();
  audioChapter.set(index);
  audioBusy.set(true);
  audioError.set("");
  audioBuffering.set(false);
  audioUrls.set([]);
  audioUrlIndex.set(0);
  audioSubContent.set("");
  audioPosition.set(0);
  audioDuration.set(0);
  audioState.set("loading");
  try {
    const [entry, content] = await Promise.all([
      findMediaEntry(session.entryId).catch(() => null),
      fetchOnlineMedia(
        {
          sourceId: session.sourceId,
          bookUrl: session.book.bookUrl,
          ...(session.book.tocUrl ? { tocUrl: session.book.tocUrl } : {}),
          ...(session.book.coverUrl ? { coverUrl: session.book.coverUrl } : {}),
          ...(session.book.intro ? { intro: session.book.intro } : {}),
        },
        session.book.name,
        session.book.author,
        index,
        chapter.title,
        chapter.url,
      ),
    ]);
    if (seq !== loadSeq) return;
    const list = mediaUrlsOf(content);
    if (list.length === 0) throw new Error("没有解析到可播放的媒体地址");
    audioSubContent.set(htmlToText(content.subContent ?? ""));
    audioUrls.set(list);
    const saved = entry?.progress;
    if (saved && saved.chapter === index && saved.seconds > 1) {
      resumeSeconds = saved.seconds;
      resumePending = true;
      audioPosition.set(saved.seconds);
    }
    audioBusy.set(false);
    createPlayer(seq, list, 0);
  } catch (reason) {
    if (seq !== loadSeq) return;
    audioBusy.set(false);
    loaded = false;
    audioState.set("idle");
    audioError.set(messageOf(reason));
  }
}

export function openAudioSession(input: Omit<AudioSession, "entryId">, index: number): void {
  const entryId = mediaEntryId(input.sourceId, input.book.bookUrl);
  const session: AudioSession = { ...input, entryId };
  const current = audioSession();
  const same =
    current?.entryId === entryId &&
    player !== null &&
    audioChapter() === index &&
    audioError().length === 0;
  if (same) {
    audioSession.set(session);
    return;
  }
  if (current?.entryId === entryId && loaded) persistAudioProgress(true);
  audioSession.set(session);
  void loadAudioChapter(index);
}

export function toggleAudio(): void {
  const next = player;
  if (!next) {
    const session = audioSession();
    if (session) void loadAudioChapter(audioChapter());
    return;
  }
  if (next.state === "playing" || next.state === "loading") {
    next.pause();
    audioState.set("paused");
    persistAudioProgress(true);
    return;
  }
  if (next.state === "ended" || audioState() === "ended") {
    try {
      next.seek(0);
      audioPosition.set(0);
    } catch {}
  }
  const seq = loadSeq;
  playCurrent(seq, next);
}

export function seekAudio(seconds: number): void {
  const next = player;
  if (!next) return;
  const duration = audioDuration();
  const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
  try {
    next.seek(target);
    audioPosition.set(target);
  } catch (reason) {
    audioError.set(messageOf(reason));
  }
}

export function setAudioRate(rate: number): void {
  const next = player;
  if (next) {
    try {
      next.rate = rate;
    } catch {
      return;
    }
  }
  audioRate.set(rate);
}

export function selectAudioUrl(index: number): void {
  const session = audioSession();
  const urls = audioUrls();
  if (!session || index < 0 || index >= urls.length) return;
  if (index === audioUrlIndex() && player) return;
  if (loaded) persistAudioProgress(true);
  const position = audioPosition();
  resumeSeconds = position > 1 ? position : 0;
  resumePending = resumeSeconds > 0;
  savedAt = 0;
  const seq = ++loadSeq;
  audioError.set("");
  audioBuffering.set(false);
  loaded = false;
  audioPosition.set(0);
  audioDuration.set(0);
  audioState.set("loading");
  createPlayer(seq, urls, index);
}

export function retryAudio(): void {
  const session = audioSession();
  if (!session) return;
  void loadAudioChapter(audioChapter());
}

export function stopAudio(): void {
  if (loaded) persistAudioProgress(true);
  loadSeq++;
  loaded = false;
  disposePlayer();
  audioSession.set(null);
  audioBusy.set(false);
  audioError.set("");
  audioBuffering.set(false);
  audioUrls.set([]);
  audioUrlIndex.set(0);
  audioSubContent.set("");
  audioPosition.set(0);
  audioDuration.set(0);
  audioState.set("idle");
}

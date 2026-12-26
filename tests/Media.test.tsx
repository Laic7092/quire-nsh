import { expect, open, test } from "nsh/test";

function taskModules(handler: (sourceJson: string, action: string, args: Record<string, unknown>) => string) {
  let next = 1;
  const values = new Map<string, string>();
  return {
    "Legado.available": () => true,
    "Legado.open": () => null,
    "Legado.startTask": (sourceJson: string, action: string, argsJson: string) => {
      const id = String(next++);
      values.set(id, handler(sourceJson, action, JSON.parse(argsJson) as Record<string, unknown>));
      return id;
    },
    "Legado.nextTask": (id: string) => {
      const value = values.get(id) ?? "";
      values.delete(id);
      return JSON.stringify({ status: "done", value });
    },
    "Legado.completeTask": () => true,
    "Legado.cancelTask": () => true,
    "Legado.execute": async (sourceJson: string, action: string, argsJson: string) =>
      handler(sourceJson, action, JSON.parse(argsJson) as Record<string, unknown>),
    "Legado.describeSource": "{}",
    "Legado.events": () => "[]",
  };
}


function sourceStorage(sourceType = 4): Record<string, string> {
  const audio = sourceType === 1;
  const json = JSON.stringify({
    bookSourceName: audio ? "音频测试源" : "视频测试源",
    bookSourceUrl: "https://video.test",
    bookSourceType: sourceType,
    enabled: true,
    exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
  });
  return {
    "quire.sources": JSON.stringify([
      {
        id: "https://video.test",
        name: audio ? "音频测试源" : "视频测试源",
        url: "https://video.test",
        group: "",
        enabled: true,
        json,
        addedAt: 1,
      },
    ]),
  };
}

test("opens a video source from discover and plays an episode", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage(),
    modules: {
      "quire-legado": taskModules((_sourceJson, action) => {
        if (action === "explorePage") {
          return JSON.stringify([
            {
              name: "测试视频",
              author: "导演",
              bookUrl: "https://video.test/book/1",
              coverUrl: "",
              intro: "简介",
            },
          ]);
        }
        if (action === "info") {
          return JSON.stringify({
            name: "测试视频",
            author: "导演",
            bookUrl: "https://video.test/book/1",
            coverUrl: "",
            intro: "简介",
            sourceType: 4,
          });
        }
        if (action === "toc") {
          return JSON.stringify([
            { title: "第一集", url: "https://video.test/book/1/1" },
            { title: "第二集", url: "https://video.test/book/1/2" },
          ]);
        }
        if (action === "mediaContent") {
          return JSON.stringify({
            text: "",
            subContent: "<p>这是一条弹幕</p>",
            media: [{ url: "https://cdn.test/video.mp4", kind: "video" }],
            nextUrl: "",
          });
        }
        return "[]";
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-media");
  await app.waitFor("id:media-page");
  await app.waitFor("id:media-empty");
  expect(app.texts().join("\n")).toContain("还没有媒体");
  await app.press("id:media-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.waitFor("id:discover-explore-result-0");
  await app.press("id:discover-explore-result-0");
  await app.waitFor("id:media-detail-page");
  await app.waitFor("id:media-episode-0");
  await app.press("id:media-episode-0");
  await app.waitFor("id:media-player-page");
  await app.waitFor("id:media-video");
  await app.waitFor("id:media-subcontent");
  expect(app.texts().join("\n")).toContain("这是一条弹幕");
  expect(app.texts().join("\n")).toContain("第一集");

  await app.press("id:media-player-back");
  await app.waitFor("id:media-detail-page");
  await app.press("id:media-detail-back");
  await app.waitFor("id:discover-page");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-media");
  await app.waitFor("id:media-page");
  await app.waitFor("text:测试视频");
});


test("manages and deletes media entries from the media list", async () => {
  const entries = [
    {
      id: "s1|u1",
      title: "音频一",
      author: "",
      sourceId: "s1",
      sourceName: "源",
      sourceType: 1,
      bookUrl: "u1",
      chapters: [],
      addedAt: 1,
      openedAt: 2,
    },
    {
      id: "s1|u2",
      title: "视频二",
      author: "",
      sourceId: "s1",
      sourceName: "源",
      sourceType: 4,
      bookUrl: "u2",
      chapters: [],
      addedAt: 1,
      openedAt: 1,
    },
  ];
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: { "quire.media": JSON.stringify(entries) },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-media");
  await app.waitFor("id:media-page");
  await app.waitFor("text:音频一");
  app.onDialog((dialog) => (dialog.buttons.includes("删除") ? "删除" : null));
  await app.rightClick("id:media-item-s1|u1");
  await app.press("text:删除");
  await app.waitUntil(() => !app.texts().includes("音频一"));
  await app.press("id:media-actions");
  await app.waitFor("id:media-select-s1|u2");
  await app.press("id:media-item-s1|u2");
  await app.press("id:media-selection-menu");
  await app.press("id:media-batch-delete");
  await app.waitFor("id:media-empty");
});


test("plays an audio source with a dedicated player and mini player", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage(1),
    modules: {
      "quire-legado": taskModules((_sourceJson, action, args) => {
        if (action === "explorePage") {
          return JSON.stringify([
            {
              name: "测试音乐",
              author: "歌手",
              bookUrl: "https://video.test/album/1",
              coverUrl: "",
              intro: "专辑简介",
            },
          ]);
        }
        if (action === "info") {
          return JSON.stringify({
            name: "测试音乐",
            author: "歌手",
            bookUrl: "https://video.test/album/1",
            coverUrl: "",
            intro: "专辑简介",
            sourceType: 1,
          });
        }
        if (action === "toc") {
          return JSON.stringify([
            { title: "第一首", url: "https://video.test/album/1/1" },
            { title: "第二首", url: "https://video.test/album/1/2" },
          ]);
        }
        if (action === "mediaContent") {
          const chapter = args.chapter as { title?: string; url?: string };
          const second = String(chapter.url ?? "").endsWith("/2");
          return JSON.stringify({
            text: "",
            subContent: `<p>歌词：${chapter.title ?? ""}</p>`,
            media: [
              {
                url: second
                  ? "https://cdn.test/audio-2.mp3"
                  : "https://cdn.test/audio-1.mp3",
                kind: "audio",
              },
            ],
            nextUrl: "",
          });
        }
        return "[]";
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-explore-result-0");
  await app.press("id:discover-explore-result-0");
  await app.waitFor("id:media-detail-page");
  await app.waitFor("id:media-detail-play");
  expect(app.texts().join("\n")).toContain("开始播放");
  await app.press("id:media-detail-play");
  await app.waitFor("id:media-audio-player");
  await app.waitFor("id:media-player-title");
  await app.waitFor("id:media-subcontent");
  expect(app.texts().join("\n")).toContain("第一首");
  expect(app.texts().join("\n")).toContain("歌词：第一首");
  await app.waitUntil(() =>
    app.audio().some(
      (call) => call.command === "open" && call.src === "https://cdn.test/audio-1.mp3",
    ),
  );

  await app.press("id:media-player-toggle");
  await app.waitUntil(() => app.audio().some((call) => call.command === "pause"));
  await app.press("id:media-player-toggle");
  await app.waitUntil(
    () => app.audio().filter((call) => call.command === "resume").length >= 2,
  );
  await app.press("id:media-rate");
  expect(app.texts().join("\n")).toContain("1.25x");

  await app.endAudio();
  await app.waitFor("text:第二首");
  await app.waitUntil(() =>
    app.audio().some(
      (call) => call.command === "open" && call.src === "https://cdn.test/audio-2.mp3",
    ),
  );
  await app.press("id:media-prev");
  await app.waitFor("text:第一首");
  await app.press("id:media-next");
  await app.waitFor("text:第二首");

  await app.press("id:media-episodes-open");
  await app.waitFor("id:media-episodes-list");
  await app.press("id:media-sheet-episode-0");
  await app.waitFor("text:第一首");

  await app.press("id:media-player-back");
  await app.waitFor("id:media-detail-page");
  await app.waitFor("id:media-mini-player");
  expect(app.texts().join("\n")).toContain("第一首");

  await app.press("id:media-mini-open");
  await app.waitFor("id:media-audio-player");
  await app.press("id:media-player-back");
  await app.waitFor("id:media-mini-player");
  await app.press("id:media-mini-close");
  await app.waitUntil(() => app.layout("id:media-mini-player") === null);
  const media = JSON.parse(app.storage()["quire.media"] ?? "[]") as {
    progress?: { chapter?: number };
  }[];
  expect(media[0]?.progress?.chapter).toBe(0);
});


test("resumes a media from detail and filters the media library", async () => {
  const entries = [
    {
      id: "https://video.test|https://video.test/book/1",
      title: "测试视频",
      author: "导演",
      sourceId: "https://video.test",
      sourceName: "视频测试源",
      sourceType: 4,
      bookUrl: "https://video.test/book/1",
      chapters: [
        { title: "第一集", url: "https://video.test/book/1/1" },
        { title: "第二集", url: "https://video.test/book/1/2" },
      ],
      addedAt: 1,
      openedAt: 2,
      progress: { chapter: 1, seconds: 25, duration: 60, updatedAt: 3 },
    },
    {
      id: "s1|u2",
      title: "音频一",
      author: "",
      sourceId: "s1",
      sourceName: "源",
      sourceType: 1,
      bookUrl: "u2",
      chapters: [],
      addedAt: 1,
      openedAt: 1,
    },
  ];
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: {
      ...sourceStorage(4),
      "quire.media": JSON.stringify(entries),
    },
    modules: {
      "quire-legado": taskModules((_sourceJson, action, args) => {
        if (action === "explorePage") {
          return JSON.stringify([
            {
              name: "测试视频",
              author: "导演",
              bookUrl: "https://video.test/book/1",
              coverUrl: "",
              intro: "简介",
            },
          ]);
        }
        if (action === "info") {
          return JSON.stringify({
            name: "测试视频",
            author: "导演",
            bookUrl: "https://video.test/book/1",
            coverUrl: "",
            intro: "简介",
            sourceType: 4,
          });
        }
        if (action === "toc") {
          return JSON.stringify([
            { title: "第一集", url: "https://video.test/book/1/1" },
            { title: "第二集", url: "https://video.test/book/1/2" },
          ]);
        }
        if (action === "mediaContent") {
          const chapter = args.chapter as { url?: string };
          return JSON.stringify({
            text: "",
            subContent: "",
            media: [
              {
                url: String(chapter.url ?? "").endsWith("/2")
                  ? "https://cdn.test/video-2.mp4"
                  : "https://cdn.test/video-1.mp4",
                kind: "video",
              },
            ],
            nextUrl: "",
          });
        }
        return "[]";
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-media");
  await app.waitFor("id:media-page");
  await app.waitFor("text:测试视频");
  await app.press("id:media-filter-audio");
  await app.waitUntil(() => !app.texts().join("\n").includes("测试视频"));
  expect(app.texts().join("\n")).toContain("音频一");
  await app.press("id:media-filter-video");
  await app.waitUntil(() => !app.texts().join("\n").includes("音频一"));
  expect(app.texts().join("\n")).toContain("测试视频");
  await app.press("id:media-filter-all");
  await app.press("id:media-item-https://video.test|https://video.test/book/1");
  await app.waitFor("id:media-detail-page");
  await app.waitFor("id:media-detail-progress");
  expect(app.texts().join("\n")).toContain("上次播放到 第 2 集");
  expect(app.texts().join("\n")).toContain("继续播放 · 第 2 集");
  await app.press("id:media-detail-play");
  await app.waitFor("id:media-video-player");
  await app.waitFor("id:media-video");
  await app.waitFor("text:第二集");
});

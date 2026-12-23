import { expect, open, test } from "nsh/test";

function sourceStorage(): Record<string, string> {
  const json = JSON.stringify({
    bookSourceName: "视频测试源",
    bookSourceUrl: "https://video.test",
    bookSourceType: 4,
    enabled: true,
    exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
  });
  return {
    "quire.sources": JSON.stringify([
      {
        id: "https://video.test",
        name: "视频测试源",
        url: "https://video.test",
        group: "",
        enabled: true,
        json,
        addedAt: 1,
      },
    ]),
  };
}

test("opens a video source in the media tab and plays an episode", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage(),
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.explorePage": () =>
          JSON.stringify([
            {
              name: "测试视频",
              author: "导演",
              bookUrl: "https://video.test/book/1",
              coverUrl: "",
              intro: "简介",
            },
          ]),
        "Legado.info": () =>
          JSON.stringify({
            name: "测试视频",
            author: "导演",
            bookUrl: "https://video.test/book/1",
            coverUrl: "",
            intro: "简介",
            sourceType: 4,
          }),
        "Legado.toc": () =>
          JSON.stringify([
            { title: "第一集", url: "https://video.test/book/1/1" },
            { title: "第二集", url: "https://video.test/book/1/2" },
          ]),
        "Legado.mediaContent": () =>
          Promise.resolve(
            JSON.stringify({
              text: "",
              media: [{ url: "https://cdn.test/video.mp4", kind: "video" }],
              nextUrl: "",
            }),
          ),
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-media");
  await app.waitFor("id:media-page");
  await app.waitFor("id:media-empty");
  expect(app.texts().join("\n")).toContain("还没有媒体");

  await app.press("id:tab-discover");
  await app.waitFor("id:discover-explore-result-0");
  await app.press("id:discover-explore-result-0");
  await app.waitFor("id:media-detail-page");
  await app.waitFor("id:media-episode-0");
  await app.press("id:media-episode-0");
  await app.waitFor("id:media-player-page");
  await app.waitFor("id:media-video");
  expect(app.texts().join("\n")).toContain("第一集");

  await app.press("id:media-player-back");
  await app.waitFor("id:media-detail-page");
  await app.press("id:media-detail-back");
  await app.waitFor("id:discover-page");
  await app.press("id:tab-media");
  await app.waitFor("id:media-page");
  await app.waitFor("text:测试视频");
  const stored = JSON.parse(app.storage()["quire.media"] ?? "[]") as { title?: string }[];
  expect(stored[0]?.title).toBe("测试视频");
});

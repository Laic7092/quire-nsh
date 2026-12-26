import { expect, open, test } from "nsh/test";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAADwAAAB4CAIAAAAhVwZfAAAAgklEQVR4nO3OAQkAIBAAMSMZyUhGNob3MFiArX3uOOv7QDpMWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpaOkBaWjpAWlo6QFpa";

function comicValue(action: string): string {
  if (action === "search" || action === "explorePage") {
    return JSON.stringify([
      {
        name: "漫画书",
        author: "作者",
        bookUrl: "https://comic.test/book/1",
        coverUrl: "",
      },
    ]);
  }
  if (action === "info") {
    return JSON.stringify({
      name: "漫画书",
      author: "作者",
      bookUrl: "https://comic.test/book/1",
      coverUrl: "",
      sourceType: 2,
    });
  }
  if (action === "toc") {
    return JSON.stringify([
      { title: "第一话", url: "https://comic.test/book/1/1" },
    ]);
  }
  if (action === "mediaContent") {
    return JSON.stringify({
      text: "",
      media: [
        { url: `data:image/png;base64,${PNG}` },
        { url: "https://comic.test/page-2.png" },
      ],
    });
  }
  return "[]";
}

function taskModules() {
  let next = 1;
  const values = new Map<string, string>();
  return {
    "Legado.available": () => true,
    "Legado.open": () => null,
    "Legado.startTask": (_sourceJson: string, action: string) => {
      const id = String(next++);
      values.set(id, comicValue(action));
      return id;
    },
    "Legado.nextTask": (id: string) => {
      const value = values.get(id) ?? "";
      values.delete(id);
      return JSON.stringify({ status: "done", value });
    },
    "Legado.completeTask": () => true,
    "Legado.cancelTask": () => true,
    "Legado.execute": async (_sourceJson: string, action: string) => comicValue(action),
    "Legado.describeSource": "{}",
    "Legado.events": () => "[]",
  };
}

test("opens a comic chapter preview and reads it from the shelf", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: {
      "quire.sources": JSON.stringify([
        {
          id: "https://comic.test",
          name: "漫画源",
          url: "https://comic.test",
          group: "",
          enabled: true,
          json: JSON.stringify({
            bookSourceName: "漫画源",
            bookSourceUrl: "https://comic.test",
            bookSourceType: 2,
            exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
          }),
          addedAt: 10,
        },
      ]),
    },
    modules: { "quire-legado": taskModules() },
  });

  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-explore-result-0");
  await app.press("id:discover-explore-result-0");
  await app.waitFor("id:book-detail-page");
  await app.waitFor("id:book-detail-chapter-0");
  await app.press("id:book-detail-chapter-0");
  await app.waitFor("id:chapter-preview-page");
  await app.waitFor("id:chapter-preview-image-0");
  await app.waitFor("id:chapter-preview-image-1");
  await app.press("id:chapter-preview-back");
  await app.waitFor("id:book-detail-page");
  await app.press("id:book-detail-add");
  await app.waitUntil(() => JSON.parse(app.storage()["quire.index"] ?? "[]").length === 1);
  await app.press("id:book-detail-back");
  await app.waitFor("id:discover-page");
  await app.press("id:tab-library");
  await app.waitFor("text:漫画书");
  await app.press("text:漫画书");
  await app.waitFor("id:reader");
  await app.wait(400);
  expect(app.texts().join("\n")).not.toContain("章节加载失败");
});

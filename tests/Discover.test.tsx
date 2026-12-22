import { expect, open, test } from "nsh/test";

function sourceStorage(): Record<string, string> {
  const source = (
    id: string,
    name: string,
    group: string,
    enabled: boolean,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    name,
    url: `https://${id}.test`,
    group,
    enabled,
    json: JSON.stringify({
      bookSourceName: name,
      bookSourceUrl: `https://${id}.test`,
      exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
      ...extra,
    }),
    addedAt: 10,
  });
  return {
    "quire.sources": JSON.stringify([
      source("s1", "源一", "A", true),
      source("s2", "源二", "A", false),
      source("s3", "源三", "B", true),
    ]),
    "quire.rssSources": JSON.stringify([
      {
        id: "r1",
        name: "订阅一",
        url: "https://r1.test",
        group: "R",
        enabled: true,
        json: JSON.stringify({
          sourceName: "订阅一",
          sourceUrl: "https://r1.test",
          sortUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
        }),
        addedAt: 10,
      },
    ]),
  };
}

async function openManage(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.press("id:discover-more");
  await app.press("text:管理书源");
  await app.waitFor("id:source-manage-page");
  await app.waitFor("id:source-row-0");
}

test("manages sources by group and batch operations", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: sourceStorage() });
  await openManage(app);

  expect(app.texts()).toContain("A · 2");
  expect(app.texts()).toContain("B · 1");

  await app.press("id:source-toggle-1");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      enabled: boolean;
    }[];
    return rows.find((row) => row.id === "s2")?.enabled === true;
  });
  await app.press("id:source-toggle-2");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      enabled: boolean;
    }[];
    return rows.find((row) => row.id === "s3")?.enabled === false;
  });

  await app.press("id:source-group-menu-0");
  await app.press("text:禁用本组");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      enabled: boolean;
    }[];
    return rows
      .filter((row) => row.id === "s1" || row.id === "s2")
      .every((row) => !row.enabled);
  });

  await app.press("id:source-group-menu-0");
  await app.press("text:启用本组");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      enabled: boolean;
    }[];
    return rows
      .filter((row) => row.id === "s1" || row.id === "s2")
      .every((row) => row.enabled);
  });

  await app.press("id:source-select-toggle");
  await app.press("id:source-row-0");
  await app.press("id:source-row-2");
  await app.waitFor("id:source-batch-bar");
  await app.waitFor("text:已选 2");
  expect(app.accessibility("id:source-row-0")?.checked).toBeTruthy();

  await app.press("id:source-batch-disable");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      enabled: boolean;
    }[];
    return rows.filter((row) => row.id === "s1" || row.id === "s3").every((row) => !row.enabled);
  });

  await app.press("id:source-batch-delete");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as { id: string }[];
    return rows.length === 1 && rows[0].id === "s2";
  });
  const removed = JSON.parse(app.storage()["quire.sources.removed"] ?? "{}") as Record<
    string,
    number
  >;
  expect(removed.s1).toBeGreaterThan(0);
  expect(removed.s3).toBeGreaterThan(0);

  await app.press("id:source-tab-rss");
  await app.waitFor("id:rss-source-row-0");
  expect(app.texts()).toContain("R · 1");
});

test("tests a source group and enables or disables it by result", async () => {
  const responses = new Map<string, string>([
    ["https://s1.test", JSON.stringify([{ name: "书一", bookUrl: "https://s1.test/book/1" }])],
    ["https://s2.test", JSON.stringify([])],
    ["https://s3.test", JSON.stringify([{ name: "书三", bookUrl: "https://s3.test/book/3" }])],
  ]);
  const storage = sourceStorage();
  const seeded = JSON.parse(storage["quire.sources"] ?? "[]") as {
    id: string;
    enabled: boolean;
  }[];
  seeded[0].enabled = false;
  seeded[1].enabled = true;
  storage["quire.sources"] = JSON.stringify(seeded);
  const app = await open("../App.tsx", {
    platform: "linux",
    storage,
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.explorePage": (sourceJson: string) => {
          const parsed = JSON.parse(sourceJson) as { bookSourceUrl?: string };
          return responses.get(parsed.bookSourceUrl ?? "") ?? JSON.stringify([]);
        },
      },
    },
  });
  await openManage(app);

  await app.press("id:source-group-menu-0");
  await app.press("text:测试连接");
  await app.waitFor("id:source-test-note");
  await app.waitUntil(() => {
    const notes = app.texts().join("\n");
    return notes.includes("测试完成");
  });
  const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
    id: string;
    enabled: boolean;
  }[];
  expect(rows.find((row) => row.id === "s1")?.enabled).toBe(true);
  expect(rows.find((row) => row.id === "s2")?.enabled).toBe(false);
  expect(rows.find((row) => row.id === "s3")?.enabled).toBe(true);
  expect(app.texts()).toContain("测试完成：有效 1 · 无效 1");
});

test("focuses the source search field on open", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: sourceStorage() });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.press("id:discover-search-open");
  await app.waitFor("id:discover-search-page");
  await app.waitFor("id:discover-search-cancel");
  expect(app.shows("id:discover-search-input")).toBe(true);
  await app.keyboard.press("mod+f");
  await app.type("id:discover-search-input", "书");
  expect(app.value("id:discover-search-input")).toBe("书");
});

test("creates, assigns, renames and deletes source groups", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: sourceStorage() });
  await openManage(app);

  await app.press("id:source-groups");
  await app.waitFor("id:source-groups-sheet");
  await app.type("id:source-new-group-input", "C");
  await app.press("id:source-new-group-add");
  await app.waitUntil(() => {
    const names = JSON.parse(app.storage()["quire.sourceGroups"] ?? "[]") as string[];
    return names.includes("C");
  });
  expect(app.texts()).toContain("C");
  await app.press("id:source-groups-close");

  await app.press("id:source-row-menu-0");
  await app.press("text:设置分组");
  await app.waitFor("id:source-group-sheet");
  await app.clear("id:source-group-input");
  await app.type("id:source-group-input", "新组");
  await app.press("id:source-group-save");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      group: string;
    }[];
    const saved = JSON.parse(app.storage()["quire.sourceGroups"] ?? "[]") as string[];
    return rows.find((row) => row.id === "s1")?.group === "新组" && saved.includes("新组");
  });

  await app.press("id:source-groups");
  await app.waitFor("id:source-groups-sheet");
  const groups = JSON.parse(app.storage()["quire.sourceGroups"] ?? "[]") as string[];
  expect(groups).toContain("C");
  expect(groups).toContain("新组");
  const renameIndex = app.texts().indexOf("新组") >= 0 ? 1 : 0;
  await app.press(`id:source-group-rename-${renameIndex}`);
  await app.waitFor("id:source-group-sheet");
  await app.clear("id:source-group-input");
  await app.type("id:source-group-input", "D");
  await app.press("id:source-group-save");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      group: string;
    }[];
    const saved = JSON.parse(app.storage()["quire.sourceGroups"] ?? "[]") as string[];
    return rows.find((row) => row.id === "s1")?.group === "D" && saved.includes("D") && !saved.includes("新组");
  });

  await app.waitFor("id:source-groups-sheet");
  await app.press("id:source-group-delete-2");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      group: string;
    }[];
    return rows.find((row) => row.id === "s2")?.group === "";
  });
});

test("imports a source and refreshes discover without reopening the page", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.import": (text: string) => {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          return JSON.stringify({
            bookSources: Array.isArray(parsed) ? parsed : [parsed],
            rssSources: [],
            unknown: 0,
          });
        },
        "Legado.explorePage": () =>
          JSON.stringify([
            {
              name: "导入书",
              author: "作者",
              bookUrl: "https://new.test/book/1",
              coverUrl: "",
            },
          ]),
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.press("id:discover-more");
  await app.press("text:导入书源");
  await app.waitFor("id:source-import-sheet");
  const source = JSON.stringify({
    bookSourceName: "新书源",
    bookSourceUrl: "https://new.test",
    exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
  });
  await app.type("id:source-import-input", source);
  await app.press("id:source-import-save");
  await app.waitUntil(() => app.texts().join("\n").includes("导入书"));
  const stored = JSON.parse(app.storage()["quire.sources"] ?? "[]") as { id: string }[];
  expect(stored.some((item) => item.id === "https://new.test")).toBe(true);
  expect(app.accessibility("id:explore-source-menu")?.label).toBe("选择书源：新书源");
});

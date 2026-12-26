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
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-sources");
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

  await app.press("id:source-options");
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
      "quire-legado": taskModules((sourceJson) => {
        const parsed = JSON.parse(sourceJson) as { bookSourceUrl?: string };
        return responses.get(parsed.bookSourceUrl ?? "") ?? JSON.stringify([]);
      }),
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

test("creates, assigns, renames and deletes source groups", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: sourceStorage() });
  await openManage(app);

  await app.press("id:source-options");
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

  await app.press("id:source-options");
  await app.press("id:source-groups");
  await app.waitFor("id:source-groups-sheet");
  const groups = JSON.parse(app.storage()["quire.sourceGroups"] ?? "[]") as string[];
  expect(groups).toContain("C");
  expect(groups).toContain("新组");
  await app.press("label:重命名 新组");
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
  await app.press("label:删除分组 A");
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
        ...taskModules((_sourceJson, action) =>
          action === "explorePage"
            ? JSON.stringify([
                {
                  name: "导入书",
                  author: "作者",
                  bookUrl: "https://new.test/book/1",
                  coverUrl: "",
                },
              ])
            : "[]",
        ),
        "Legado.import": (text: string) => {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          return JSON.stringify({
            bookSources: Array.isArray(parsed) ? parsed : [parsed],
            rssSources: [],
            replaceRules: [
              {
                id: 7,
                name: "导入净化",
                pattern: "广告",
                replacement: "",
                scopeTitle: false,
                scopeContent: true,
                isEnabled: true,
                isRegex: false,
                timeoutMillisecond: 3000,
                order: 2,
              },
            ],
            unknown: 0,
          });
        },
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-sources");
  await app.waitFor("id:source-manage-page");
  await app.press("id:source-import-open");
  await app.waitFor("id:source-import-sheet");
  const source = JSON.stringify({
    bookSourceName: "新书源",
    bookSourceUrl: "https://new.test",
    exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
  });
  await app.type("id:source-import-input", source);
  await app.press("id:source-import-save");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()["quire.sources"] ?? "[]") as { id: string }[];
    return stored.some((item) => item.id === "https://new.test");
  });
  await app.press("id:source-manage-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.waitUntil(() => app.texts().join("\n").includes("导入书"));
  const stored = JSON.parse(app.storage()["quire.sources"] ?? "[]") as { id: string }[];
  expect(stored.some((item) => item.id === "https://new.test")).toBe(true);
  const rules = JSON.parse(app.storage()["quire.replaceRules"] ?? "[]") as {
    id: number;
    name: string;
  }[];
  expect(rules.some((rule) => rule.id === 7 && rule.name === "导入净化")).toBe(true);
  expect(app.accessibility("id:explore-source-menu")?.label).toBe("选择书源：新书源");
});

test("searches by content scope and opens the visible subscription entry", async () => {
  const makeSource = (id: string, name: string, type: number) => ({
    id,
    name,
    url: `https://${id}.test`,
    group: "",
    enabled: true,
    json: JSON.stringify({
      bookSourceName: name,
      bookSourceUrl: `https://${id}.test`,
      bookSourceType: type,
      exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
    }),
    addedAt: 10,
  });
  const storage = {
    "quire.sources": JSON.stringify([
      makeSource("s1", "文本源", 0),
      makeSource("s2", "音频源", 1),
      makeSource("s3", "视频源", 4),
    ]),
    "quire.rssSources": JSON.stringify([
      {
        id: "r1",
        name: "订阅一",
        url: "https://r1.test",
        group: "",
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
  const searched: string[] = [];
  const app = await open("../App.tsx", {
    platform: "linux",
    storage,
    modules: {
      "quire-legado": taskModules((sourceJson, action) => {
        if (action === "search") {
          const parsed = JSON.parse(sourceJson) as { bookSourceName?: string; bookSourceUrl?: string };
          searched.push(parsed.bookSourceName ?? "");
          return JSON.stringify([
            {
              name: `${parsed.bookSourceName ?? "源"}结果`,
              author: "作者",
              bookUrl: `${parsed.bookSourceUrl ?? "https://x.test"}/book/1`,
              coverUrl: "",
            },
          ]);
        }
        if (action === "rssArticles") {
          return JSON.stringify({
            articles: [
              {
                title: "订阅文章 书",
                link: "https://r1.test/a1",
                description: "摘要",
              },
            ],
            nextUrl: "",
          });
        }
        if (action === "rssContent") return "<p>文章正文</p>";
        return "[]";
      }),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-rss");
  await app.waitFor("id:discover-rss-page");
  await app.press("id:discover-rss-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");

  await app.press("id:discover-search-open");
  await app.waitFor("id:discover-search-page");
  await app.type("id:discover-search-input", "书");
  await app.press("id:discover-search-submit");
  await app.waitFor("id:discover-result-0");
  expect(app.texts().join("\n")).toContain("文本源结果");
  expect(app.texts().join("\n")).not.toContain("音频源结果");
  expect(searched).toEqual(["文本源"]);

  await app.press("id:discover-search-scope-audio");
  await app.waitUntil(() => app.texts().join("\n").includes("音频源结果"));
  expect(app.texts().join("\n")).not.toContain("文本源结果");
  expect(searched).toEqual(["文本源", "音频源"]);

  await app.press("id:discover-search-scope-rss");
  await app.waitFor("id:discover-search-rss-result-0");
  await app.press("id:discover-search-rss-result-0");
  await app.waitFor("id:rss-article-sheet");
  await app.waitFor("id:rss-article-content");
  await app.press("id:rss-article-close");
});

test("manages purification rules in the source manager", async () => {
  const app = await open("../App.tsx", { platform: "linux", storage: sourceStorage() });
  await openManage(app);
  await app.press("id:source-tab-replace");
  await app.waitFor("id:replace-rules-empty");

  await app.press("id:replace-add");
  await app.waitFor("id:replace-rule-sheet");
  await app.type("id:replace-rule-name", "去广告");
  await app.type("id:replace-rule-pattern", "广告");
  await app.press("id:replace-sheet-save");
  await app.waitUntil(() => app.texts().join("\n").includes("去广告"));
  const stored = JSON.parse(app.storage()["quire.replaceRules"] ?? "[]") as {
    name: string;
    pattern: string;
    isEnabled: boolean;
  }[];
  expect(stored.length).toBe(1);
  expect(stored[0]?.name).toBe("去广告");
  expect(stored[0]?.pattern).toBe("广告");
  expect(stored[0]?.isEnabled).toBe(true);

  await app.press("id:replace-toggle-0");
  await app.waitUntil(() => {
    const list = JSON.parse(app.storage()["quire.replaceRules"] ?? "[]") as {
      isEnabled: boolean;
    }[];
    return list[0]?.isEnabled === false;
  });

  await app.type("id:source-manage-search", "去广告");
  await app.waitUntil(() => app.shows("id:replace-row-0"));
  await app.clear("id:source-manage-search");
  await app.type("id:source-manage-search", "不存在");
  await app.waitUntil(() => !app.shows("id:replace-row-0"));
  await app.clear("id:source-manage-search");

  await app.press("id:replace-row-info-0");
  await app.waitFor("id:replace-rule-sheet");
  await app.clear("id:replace-rule-name");
  await app.type("id:replace-rule-name", "过滤广告");
  await app.press("id:replace-sheet-save");
  await app.waitUntil(() => {
    const list = JSON.parse(app.storage()["quire.replaceRules"] ?? "[]") as { name: string }[];
    return list[0]?.name === "过滤广告";
  });

  await app.press("id:replace-delete-0");
  await app.waitFor("id:replace-rules-empty");
});

test("imports a native JavaScript source with its declared metadata", async () => {
  const script = 'defineSource({ meta: { name: "原生源", url: "https://native.test", type: "comic", group: "测试" }, variables: [{ name: "token", label: "令牌", defaultValue: "abc" }], async search() { return []; } })';
  const seeded: string[] = [];
  const app = await open("../App.tsx", {
    platform: "linux",
    modules: {
      "quire-legado": {
        ...taskModules((_sourceJson, action) => (action === "search" ? "[]" : "[]")),
        "Legado.import": () =>
          JSON.stringify({
            bookSources: [],
            bookScripts: [script],
            rssSources: [],
            replaceRules: [],
            unknown: 0,
          }),
        "Legado.describeSource": JSON.stringify({
          kind: "native",
          name: "原生源",
          url: "https://native.test",
          group: "测试",
          sourceType: 2,
          exploreUrl: [{ title: "全部", url: "/all" }],
          variables: [{ name: "token", label: "令牌", defaultValue: "abc" }],
          functions: ["search"],
        }),
        "Legado.setSourceVariable": (_url: string, value: string) => {
          seeded.push(value);
          return "";
        },
        "Legado.sourceVariable": () => "",
        "Legado.cookieHeader": () => "",
        "Legado.setCookie": () => "",
        "Legado.clearCookies": () => "",
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.press("id:my-sources");
  await app.waitFor("id:source-manage-page");
  await app.press("id:source-import-open");
  await app.waitFor("id:source-import-sheet");
  await app.type("id:source-import-input", script);
  await app.press("id:source-import-save");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()["quire.sources"] ?? "[]") as {
      id: string;
      json: string;
      meta?: { kind?: string; sourceType?: number; variables?: { name?: string }[] };
    }[];
    const entry = stored.find((item) => item.id === "https://native.test");
    return (
      entry?.json === script &&
      entry.meta?.kind === "native" &&
      entry.meta.sourceType === 2 &&
      entry.meta.variables?.[0]?.name === "token"
    );
  });
  await app.waitUntil(() => seeded.includes(JSON.stringify({ token: "abc" })));
  expect(app.texts().join("\n")).toContain("原生源");
});

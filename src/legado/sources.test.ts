import { expect, test } from "nsh/test";
import {
  groupSources,
  parseDownloadOptions,
  parseSourceEntries,
  sourceExploreCategories,
  sourceKindOf,
  sourceKindLabel,
  sourceLoginUrl,
  sourceNeedsSession,
  sourceSessionSupport,
  sourceTypeOf,
  sourceVariableFields,
  sourceVariableHint,
  sourceVariableOf,
} from "./sources";
import type { BookSourceEntry } from "./types";

function source(json: Record<string, unknown>): BookSourceEntry {
  const url = `https://example.test/${String(json.bookSourceName ?? "x")}`;
  return {
    id: url,
    name: String(json.bookSourceName ?? "x"),
    url,
    group: "",
    enabled: true,
    json: JSON.stringify(json),
    addedAt: 0,
  };
}

test("parses exploreUrl JSON, lenient JSON and Legado line lists", () => {
  const json = source({
    bookSourceName: "json",
    exploreUrl: JSON.stringify([
      { title: "玄幻", url: "/sort1/{{page}}/" },
      { title: "都市", url: "/sort2/{{page}}/" },
    ]),
  });
  expect(sourceExploreCategories(json).map((item) => item.title)).toEqual(["玄幻", "都市"]);

  const trailing = source({
    bookSourceName: "trailing",
    exploreUrl: '[\n{"title":"科幻","url":"/kehuan/{{page}}.html"},\n]',
  });
  expect(sourceExploreCategories(trailing)).toEqual([
    { title: "科幻", url: "/kehuan/{{page}}.html" },
  ]);

  const lines = source({
    bookSourceName: "lines",
    exploreUrl: "全部::/category/all/\n武侠::/category/wuxia/",
  });
  expect(sourceExploreCategories(lines)).toEqual([
    { title: "全部", url: "/category/all/" },
    { title: "武侠", url: "/category/wuxia/" },
  ]);
});

test("only exposes variable and cookie editors when the source needs them", () => {
  expect(sourceSessionSupport(source({ bookSourceName: "plain", searchUrl: "/s?q={{key}}" }))).toEqual({
    variable: false,
    cookie: false,
  });
  expect(sourceNeedsSession(source({ bookSourceName: "plain", searchUrl: "/s?q={{key}}" }))).toBe(false);

  expect(
    sourceSessionSupport(
      source({
        bookSourceName: "var",
        variable: '{"token":"x"}',
        ruleSearch: { bookList: "@js:source.getVariable('x')" },
      }),
    ),
  ).toEqual({ variable: true, cookie: false });

  expect(
    sourceSessionSupport(
      source({
        bookSourceName: "cookie",
        enabledCookieJar: true,
      }),
    ),
  ).toEqual({ variable: false, cookie: true });

  expect(
    sourceNeedsSession(
      source({
        bookSourceName: "both",
        variableComment: "登录后填写 token",
        enabledCookieJar: true,
      }),
    ),
  ).toBe(true);
});

test("reads variable fields from variableComment when variable is absent", () => {
  expect(
    sourceVariableFields(
      source({
        bookSourceName: "comment",
        variableComment: '填写 {"user":"账号","pass":"密码"} 即可登录',
      }),
    ),
  ).toEqual([
    { key: "user", value: "", placeholder: "账号" },
    { key: "pass", value: "", placeholder: "密码" },
  ]);
  expect(
    sourceVariableFields(
      source({
        bookSourceName: "explicit",
        variable: '{"user":"filled","pass":""}',
        variableComment: '填写 {"user":"账号","pass":"密码"}',
      }),
    ),
  ).toEqual([
    { key: "user", value: "filled", placeholder: "账号" },
    { key: "pass", value: "", placeholder: "密码" },
  ]);
});

test("parses downloadUrls and identifies file sources", () => {
  expect(
    parseDownloadOptions(
      "简体(G)::https://dl.example.com/down?type=txt&id=1\n简体(U)::https://dl.example.com/down?type=utf8&id=1",
    ),
  ).toEqual([
    { name: "简体(G)", url: "https://dl.example.com/down?type=txt&id=1" },
    { name: "简体(U)", url: "https://dl.example.com/down?type=utf8&id=1" },
  ]);
  expect(parseDownloadOptions("https://example.com/book.txt")).toEqual([
    { name: "下载", url: "https://example.com/book.txt" },
  ]);
  expect(parseDownloadOptions("")).toEqual([]);

  expect(sourceTypeOf(source({ bookSourceType: 3 }))).toBe(3);
  expect(sourceTypeOf(source({ bookSourceType: 0 }))).toBe(0);
  expect(sourceTypeOf(source({}))).toBe(0);
  expect(sourceKindOf(source({ bookSourceType: 1 }))).toBe("audio");
  expect(sourceKindOf(source({ bookSourceType: 4 }))).toBe("video");
  expect(sourceKindOf(source({ bookSourceType: 2 }))).toBe("comic");
  expect(sourceKindOf(source({ bookSourceType: 3 }))).toBe("text");
  expect(sourceKindLabel("audio")).toBe("音频");
  expect(sourceKindLabel("comic")).toBe("漫画");
});

test("resolves the source login browser URL", () => {
  expect(
    sourceLoginUrl(
      source({
        bookSourceName: "login",
        bookSourceUrl: "https://example.test",
        loginUrl: "https://example.test/login.php",
      }),
    ),
  ).toBe("https://example.test/login.php");
  expect(
    sourceLoginUrl(
      source({
        bookSourceName: "relative",
        bookSourceUrl: "https://example.test",
        loginUrl: "/user/login",
      }),
    ),
  ).toBe("https://example.test/user/login");
  expect(sourceLoginUrl(source({ bookSourceName: "none" }))).toBeNull();
});

test("groups sources by their group label with original indexes", () => {
  const base = {
    url: "u",
    enabled: true,
    json: "{}",
    addedAt: 1,
  };
  const groups = groupSources([
    { ...base, id: "a", name: "A", group: "小说" },
    { ...base, id: "b", name: "B", group: "" },
    { ...base, id: "c", name: "C", group: "小说" },
  ]);
  expect(groups.map((group) => group.name)).toEqual(["小说", "未分组"]);
  expect(groups[0].items.map((entry) => [entry.source.id, entry.index])).toEqual([
    ["a", 0],
    ["c", 2],
  ]);
  expect(groups[1].items.map((entry) => [entry.source.id, entry.index])).toEqual([["b", 1]]);
});

test("reads metadata for native JavaScript sources", () => {
  const native: BookSourceEntry = {
    id: "https://native.test",
    name: "原生书源",
    url: "https://native.test",
    group: "测试",
    enabled: true,
    json: 'defineSource({ meta: { name: "原生书源", url: "https://native.test" } })',
    addedAt: 1,
    meta: {
      kind: "native",
      name: "原生书源",
      url: "https://native.test",
      group: "测试",
      sourceType: 2,
      loginUrl: "https://native.test/login",
      exploreUrl: [{ title: "全部", url: "/all" }],
      variableComment: "填写登录令牌",
      variables: [
        { name: "token", label: "令牌", secret: true, defaultValue: "abc" },
        { name: "uid", label: "用户 ID", defaultValue: "" },
      ],
      functions: ["search", "explore"],
    },
  };
  expect(sourceExploreCategories(native)).toEqual([{ title: "全部", url: "/all" }]);
  expect(sourceTypeOf(native)).toBe(2);
  expect(sourceKindOf(native)).toBe("comic");
  expect(sourceLoginUrl(native)).toBe("https://native.test/login");
  expect(sourceSessionSupport(native)).toEqual({ variable: true, cookie: true });
  expect(sourceVariableHint(native)).toBe("填写登录令牌");
  expect(sourceVariableOf(native)).toBe(JSON.stringify({ token: "abc", uid: "" }));
  expect(sourceVariableFields(native)).toEqual([
    { key: "token", value: "abc", placeholder: "令牌" },
    { key: "uid", value: "", placeholder: "用户 ID" },
  ]);
  const parsed = parseSourceEntries([native]);
  expect(parsed[0]?.meta).toEqual(native.meta);
});

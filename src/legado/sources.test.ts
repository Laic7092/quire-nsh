import { expect, test } from "nsh/test";
import { sourceExploreCategories, sourceNeedsSession, sourceSessionSupport } from "./sources";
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

import { expect, test } from "nsh/test";
import { cssImports, mediaMatches, parseStyleSheet, type StyleNode } from "./css";
import { parseChapter } from "./htmlcss";

function elements(node: StyleNode, tag?: string): StyleNode[] {
  const out: StyleNode[] = [];
  const visit = (item: StyleNode) => {
    if (item.type === "element" && (!tag || item.tag === tag)) out.push(item);
    for (const child of item.children) visit(child);
  };
  visit(node);
  return out;
}

function textOf(node: StyleNode): string {
  if (node.type === "text") return node.text ?? "";
  return node.children.map(textOf).join("");
}

test("collects inline and linked stylesheets, dropping scripts and comments", () => {
  const parsed = parseChapter(`<html><head>
    <style media="print">.print { color: black; }</style>
    <style>.hidden { display: none; } p { font-family: serif; }</style>
    <link rel="stylesheet" href="css/book.css"/>
    <link rel="stylesheet" href="print.css" media="print"/>
    <script>alert("x")</script>
  </head><body>
    <!-- comment -->
    <p>hello &amp; <span style="visibility:hidden">secret</span>world</p>
    <p>tail</p>
  </body></html>`);
  expect(parsed.sources).toEqual([
    { kind: "inline", text: ".hidden { display: none; } p { font-family: serif; }" },
    { kind: "link", href: "css/book.css" },
  ]);
  const paragraphs = elements(parsed.root, "p");
  expect(paragraphs.length).toBe(2);
  expect(textOf(paragraphs[0])).toBe("hello & secretworld");
  expect(textOf(paragraphs[1])).toBe("tail");
});

test("updates sources when the same chapter is parsed again", () => {
  const xhtml = `<html><head><link rel="stylesheet" href="css/book.css"/></head>
    <body><p class="book">Linked</p></body></html>`;
  const parsed = parseChapter(xhtml);
  expect(parsed.sources).toEqual([{ kind: "link", href: "css/book.css" }]);
  expect(elements(parsed.root, "p").map((node) => textOf(node).trim())).toEqual(["Linked"]);
});

test("normalizes messy HTML and keeps attributes the reader needs", () => {
  const parsed = parseChapter(`<html><body>
    <P CLASS=lead>one<P class=next>two
    <ul><li>a<li>b</ul>
    <p><img src="pic.png" alt="A &amp; B"><br>line</p>
    <ol start=3><li>three</ol>
    <a href="next.xhtml#top" title="Next">go</a>
  </body></html>`);
  const paragraphs = elements(parsed.root, "p");
  expect(paragraphs.map((node) => textOf(node).trim())).toEqual(["one", "two", "line"]);
  const lists = elements(parsed.root);
  const ul = lists.find((node) => node.tag === "ul")!;
  expect(elements(ul, "li").map(textOf)).toEqual(["a", "b"]);
  const ol = lists.find((node) => node.tag === "ol")!;
  expect(ol.attrs.start).toBe("3");
  expect(elements(ol, "li").map(textOf)).toEqual(["three"]);
  const img = lists.find((node) => node.tag === "img")!;
  expect(img.attrs).toMatchObject({ src: "pic.png", alt: "A & B" });
  expect(lists.some((node) => node.tag === "br")).toBe(true);
  const link = lists.find((node) => node.tag === "a")!;
  expect(link.attrs).toMatchObject({ href: "next.xhtml#top", title: "Next" });
  expect(textOf(link)).toBe("go");
});

test("supports @media and @import parsing", () => {
  const css = `@import url("base.css") screen;
    @import "print.css" print;
    .box > p:first-child { font-weight: bold; }
    @media print { .only-screen { display: none; } }
    @media screen and (max-width: 600px) { .narrow { font-style: italic; } }`;
  const sheet = parseStyleSheet(css);
  expect(sheet.imports).toEqual(["base.css"]);
  expect(mediaMatches("print")).toBe(false);
  expect(mediaMatches("screen and (max-width: 600px)")).toBe(true);
  expect(cssImports(css)).toEqual(["base.css"]);
  expect(sheet.rules.length).toBe(2);
});

import { expect, test } from "nsh/test";
import { cssImports, parseStyleSheet, mediaMatches } from "./css";
import { parseChapter, renderChapter, renderChapterHtml } from "./htmlcss";

test("drops hidden elements and scripts, keeps the body text", () => {
  const html = `<html><head>
    <style>.hidden { display: none; } p { font-family: serif; }</style>
    <script>alert("x")</script>
  </head><body>
    <!-- comment -->
    <div class="hidden">not shown</div>
    <p>hello &amp; <span style="visibility:hidden">secret</span>world</p>
    <p>tail</p>
  </body></html>`;
  const out = renderChapterHtml(html);
  expect(out).toContain("hello &amp; world");
  expect(out).toContain("<p>tail</p>");
  expect(out).not.toContain("not shown");
  expect(out).not.toContain("secret");
  expect(out).not.toContain("alert");
  expect(out).not.toContain("<style");
  expect(out).not.toContain("<!--");
});

test("maps the CSS subset to TextView's semantic tags", () => {
  const html = `<html><head><style>
    .b { font-weight: bold; }
    .i { font-style: italic; }
    .u { text-decoration: underline; }
    .s { text-decoration: line-through; }
    .sup { vertical-align: super; font-size: 70%; }
    .sub { vertical-align: sub; }
    .small { font-size: 0.8em; }
    .red { color: red; }
    .hi { background-color: #00ff00; }
    .center { text-align: center; }
  </style></head><body>
    <p class="center"><span class="b">B</span><span class="i">I</span><span class="u">U</span><span class="s">S</span><span class="sup">2</span><span class="sub">3</span><span class="small">sm</span><span class="red">red</span><span class="hi">hi</span></p>
  </body></html>`;
  const out = renderChapterHtml(html);
  expect(out).toContain('align="center"');
  expect(out).toContain("<strong>B</strong>");
  expect(out).toContain("<em>I</em>");
  expect(out).toContain("<u>U</u>");
  expect(out).toContain("<s>S</s>");
  expect(out).toContain("<sup><small>2</small></sup>");
  expect(out).toContain("<sub>3</sub>");
  expect(out).toContain("<small>sm</small>");
  expect(out).toContain('<span style="color:red">red</span>');
  expect(out).toContain('<mark style="background-color:#00ff00">hi</mark>');
});

test("follows the cascade: specificity, source order, !important and inline", () => {
  const html = `<html><head><style>
    p { font-weight: normal; }
    #x { font-weight: bold; }
    .loud { color: blue !important; }
    .quiet { color: green; }
  </style></head><body>
    <p id="x">id beats tag</p>
    <p class="loud quiet" style="color: red; font-style: italic">important beats inline normal</p>
    <p class="quiet" style="color: yellow !important">inline important wins</p>
  </body></html>`;
  const out = renderChapterHtml(html);
  expect(out).toContain("<strong>id beats tag</strong>");
  expect(out).toContain('<em><span style="color:blue">important beats inline normal</span></em>');
  expect(out).toContain('<span style="color:yellow">inline important wins</span>');
});

test("supports common selectors, @media print and @import", () => {
  const css = `@import url("base.css") screen;
    @import "print.css" print;
    .box > p:first-child { font-weight: bold; }
    p + p { font-style: italic; }
    [data-role="note"] { text-decoration: underline; }
    p:not(.plain) { color: navy; }
    @media print { .only-screen { display: none; } }
    @media screen and (max-width: 600px) { .narrow { font-style: italic; } }`;
  const sheet = parseStyleSheet(css);
  expect(sheet.imports).toEqual(["base.css"]);
  expect(mediaMatches("print")).toBe(false);
  expect(mediaMatches("screen and (max-width: 600px)")).toBe(true);
  expect(cssImports(css)).toEqual(["base.css"]);

  const html = `<html><head><style>${css}</style></head><body>
    <div class="box"><p>first</p><p>second</p></div>
    <p data-role="note">under</p>
    <p class="plain">plain</p>
    <p>navy</p>
    <p class="only-screen">stay</p>
    <p class="narrow">narrow</p>
  </body></html>`;
  const out = renderChapterHtml(html);
  expect(out).toContain("<strong><span style=\"color:navy\">first</span></strong>");
  expect(out).toContain("<em><span style=\"color:navy\">second</span></em>");
  expect(out).toContain('<u><span style="color:navy">under</span></u>');
  expect(out).toContain("<em>plain</em>");
  expect(out).toContain('<span style="color:navy">navy</span>');
  expect(out).toContain("stay");
  expect(out).toContain("<em><span style=\"color:navy\">narrow</span></em>");
});

test("renders linked stylesheet text passed by the EPUB loader", () => {
  const xhtml = `<html><head><link rel="stylesheet" href="css/book.css"/></head>
    <body><p class="book">Linked</p></body></html>`;
  const parsed = parseChapter(xhtml);
  expect(parsed.sources).toEqual([{ kind: "link", href: "css/book.css" }]);
  const out = renderChapter(parsed, [".book { font-style: italic; }"]);
  expect(out).toBe("<p><em>Linked</em></p>");
});

test("normalizes messy HTML and keeps attributes the reader needs", () => {
  const html = `<html><body>
    <P CLASS=lead>one<P class=next>two
    <ul><li>a<li>b</ul>
    <p><img src="pic.png" alt="A &amp; B"><br>line</p>
    <ol start=3><li>three</ol>
    <a href="next.xhtml#top" title="Next">go</a>
  </body></html>`;
  const out = renderChapterHtml(html);
  expect(out).toContain("<p>one</p>");
  expect(out).toContain(">two");
  expect(out).toContain("<ul><li>a</li><li>b</li></ul>");
  expect(out).toContain('<img src="pic.png" alt="A &amp; B">');
  expect(out).toContain("<br>line");
  expect(out).toContain('<ol start="3"><li>three</li></ol>');
  expect(out).toContain('<a href="next.xhtml#top" title="Next">go</a>');
});

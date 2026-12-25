import { expect, open, test } from "nsh/test";
import { QuireContent } from "quire-content";
import "./testStorage";

const dataDir = process.dataDir ?? ".quire-data";
const benchDir = `${dataDir}/bench`;

interface RealBook {
  file: string;
  query: string;
  highlight: string;
}

const BOOKS: RealBook[] = [
  { file: "xiyouji.epub", query: "孙悟空", highlight: "西游记" },
  { file: "guangzhizi.txt", query: "长弓", highlight: "一个懒惰的少年" },
];

function readBook(name: string): { name: string; data: Uint8Array } {
  return { name, data: QuireContent.readBytesFile(`${benchDir}/${name}`) };
}

function indexOf(app: { storage(): Record<string, string> }): { id: string; title: string; chapters?: number }[] {
  return JSON.parse(app.storage()["quire.index"] ?? "[]") as { id: string; title: string; chapters?: number }[];
}

function now(): number {
  return performance.now();
}

async function readLinear(app: any): Promise<number> {
  const steps = 10;
  for (let index = 0; index < steps; index++) {
    await app.wheel("id:reader-scroll", { y: 1200 });
  }
  return steps;
}

test("e2e real import, reading, search, jump, highlight", async () => {
  const app = await open("../App.tsx", { platform: "linux", width: 390, height: 844 });
  await app.waitFor("id:library");
  const lines: string[] = [];
  for (const bookSpec of BOOKS) {
    const beforeIds = new Set(indexOf(app).map((item) => item.id));
    const book = readBook(bookSpec.file);
    const t0 = now();
    app.onPick(() => [book]);
    await app.press("id:import");
    await app.waitUntil(() => indexOf(app).some((item) => !beforeIds.has(item.id)));
    const meta = indexOf(app).find((item) => !beforeIds.has(item.id))!;
    await app.waitFor(`id:book-${meta.id}`);
    const t1 = now();
    const baseStorage = app.storage();

    const t2 = now();
    await app.press(`id:book-${meta.id}`);
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().some((text) => text.length > 20));
    const t3 = now();

    const t4 = now();
    const steps = await readLinear(app);
    const t5 = now();

    await app.press("id:reader-toc");
    await app.waitFor("id:toc-list");
    const t6 = now();
    await app.press("id:toc-item-1");
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().some((text) => text.length > 20));
    const t7 = now();

    await app.press("id:reader-search");
    await app.waitFor("id:search-sheet");
    await app.type("id:search-input", bookSpec.query);
    const t8 = now();
    await app.press("id:search-submit");
    await app.waitFor("id:search-result-0");
    const t9 = now();
    await app.press("id:search-result-0");
    await app.waitFor("id:reader");
    await app.waitUntil(() => app.texts().join("").includes(bookSpec.query));
    const t10 = now();

    await app.back();
    await app.waitFor("id:library");
    const stored = {
      ...baseStorage,
      [`quire.annotations.${meta.id}`]: JSON.stringify([
      {
        id: "bench-h1",
        kind: "highlight",
        chapter: 0,
        fraction: 0,
        text: bookSpec.highlight,
        createdAt: 1,
      },
      ]),
    };
    const highlighted = await open("../App.tsx", {
      platform: "linux",
      width: 390,
      height: 844,
      storage: stored,
    });
    await highlighted.waitFor("id:library");
    const t11 = now();
    await highlighted.press(`id:book-${meta.id}`);
    await highlighted.waitFor("id:reader");
    await highlighted.waitFor("id:reader");
    await highlighted.waitUntil(() => highlighted.texts().some((text) => text.length > 20));
    await highlighted.waitUntil(
      () => !!highlighted.spanStyle(`id:chapter-row-0 >> text:${bookSpec.highlight}`)?.backgroundColor,
    );
    const t12 = now();

    lines.push(
      [
        `${bookSpec.file}: size=${(book.data.length / 1024 / 1024).toFixed(2)}MB chapters=${meta.chapters ?? "?"}`,
        `import=${(t1 - t0).toFixed(1)}ms`,
        `open=${(t3 - t2).toFixed(1)}ms`,
        `scroll=${(t5 - t4).toFixed(1)}ms(${steps} steps)`,
        `toc-jump=${(t7 - t6).toFixed(1)}ms`,
        `search=${(t9 - t8).toFixed(1)}ms`,
        `search-jump=${(t10 - t9).toFixed(1)}ms`,
        `highlight=${(t12 - t11).toFixed(1)}ms`,
        `total=${(t12 - t0).toFixed(1)}ms`,
      ].join(" "),
    );
  }
  const report = lines.join("\n") + "\n";
  console.log(report);
  QuireContent.writeText(`${benchDir}/e2e_report.txt`, report);
  expect(lines.length).toBe(BOOKS.length);
}, 120000);

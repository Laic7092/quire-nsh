import { expect, test } from "nsh/test";
import { QuireEpub } from "quire-epub";
import { SAMPLE_EPUB_BASE64 } from "./fixtures/sample-epub";
import { fromBase64 } from "./text";
import { extractEpubImages, importEpubFiles, nativeEpubAvailable } from "./nativeEpub";

test("native archive reads metadata by path, writes chapters and extracts images lazily", async () => {
  if (!nativeEpubAvailable()) return;
  const root = `/tmp/quire-native-epub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const source = `${root}/sample.epub`;
  const bookDir = `${root}/book`;
  try {
    QuireEpub.writeBytes(`${root}/chunks.txt`, new TextEncoder().encode("a"));
    QuireEpub.appendBytes(`${root}/chunks.txt`, new TextEncoder().encode("b"));
    expect(QuireEpub.readTextFile(`${root}/chunks.txt`)).toBe("ab");
    QuireEpub.writeBytes(source, fromBase64(SAMPLE_EPUB_BASE64));
    const result = await importEpubFiles(source, bookDir, "fallback");
    expect(result.title).toBe("星海拾遗");
    expect(result.author).toBe("林晚");
    expect(result.chapters).toHaveLength(2);
    expect(result.chapters[0].title).toBe("第一章 出发");
    expect(result.chapters[0].src).toBe("OEBPS/text/ch1.xhtml");
    expect(result.toc).toEqual([
      { title: "第一章 出发", chapter: 0 },
      { title: "第二章 归来", chapter: 1, anchor: "sec2" },
    ]);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]).toMatchObject({
      mime: "image/png",
      width: 1,
      height: 1,
      path: "OEBPS/images/dot.png",
    });
    expect(result.cover).toEqual({ key: result.images[0].key, mime: "image/png" });
    expect(result.sourceHash).toHaveLength(64);

    // Stored chapter source stays raw; CSS is extracted separately.
    expect(QuireEpub.readTextFile(`${bookDir}/0.html`)).toContain("<script>");
    expect(QuireEpub.readTextFile(`${bookDir}/0.html`)).toContain("../images/dot.png");
    expect(QuireEpub.readTextFile(`${bookDir}/0.css`)).toContain("color:red");
    expect(QuireEpub.sha256File(`${bookDir}/source.epub`)).toBe(result.sourceHash);

    // The cover is written eagerly, and extraction can fetch any entry later.
    const coverDest = `${bookDir}/img/${result.cover!.key}`;
    const coverHash = QuireEpub.sha256File(coverDest);
    const lazyDest = `${bookDir}/img/lazy-dot.png`;
    await extractEpubImages(`${bookDir}/source.epub`, `${bookDir}/img`, [
      { key: "lazy-dot.png", path: "OEBPS/images/dot.png" },
    ]);
    expect(QuireEpub.sha256File(lazyDest)).toBe(coverHash);
  } finally {
    QuireEpub.removeDir(root);
  }
});

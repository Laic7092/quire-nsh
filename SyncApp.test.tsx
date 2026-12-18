import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { packBook, sha256Hex } from "./src/sync";
import { DEFAULT_SETTINGS } from "./src/types";

const PREFIX = "/dav/quire-nsh/";

/** A flat WebDAV folder driven by GET/PUT/DELETE only. */
function fakeDav(files: Map<string, string>, folders: Set<string>) {
  return (request: StubRequest): StubResponse => {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    if (!path.startsWith(PREFIX)) return { status: 404 };
    const rel = path.slice(PREFIX.length);
    if (request.method === "GET") {
      const value = files.get(rel);
      if (value === undefined) return { status: 404 };
      return { status: 200, body: value };
    }
    if (request.method === "PUT") {
      if (!folders.has("")) return { status: 409 };
      files.set(rel, request.body ?? "");
      return { status: 201 };
    }
    if (request.method === "DELETE") {
      return files.delete(rel) ? { status: 204 } : { status: 404 };
    }
    return { status: 405 };
  };
}

function syncStorage(): Record<string, string> {
  const content = {
    title: "旧书",
    author: "某人",
    format: "txt",
    chapters: [{ title: "第一章", html: "<p>风从海上来。</p>" }],
    toc: [{ title: "第一章", chapter: 0 }],
  };
  return {
    "quire.index": JSON.stringify([
      {
        id: "seed1",
        title: "旧书",
        author: "某人",
        format: "txt",
        chapters: 1,
        addedAt: 1000,
        openedAt: 2000,
        percent: 44,
      },
    ]),
    "quire.book.seed1.meta": JSON.stringify({
      title: "旧书",
      author: "某人",
      format: "txt",
      toc: content.toc,
      chapters: [{ title: "第一章" }],
    }),
    "quire.book.seed1.ch.0": "<p>风从海上来。</p>",
    "quire.progress.seed1": JSON.stringify({
      chapter: 0,
      fraction: 0.5,
      percent: 44,
      updatedAt: 3000,
    }),
    "quire.settings": JSON.stringify({ ...DEFAULT_SETTINGS, fontSize: 19 }),
    "quire.sync": JSON.stringify({
      config: {
        server: "https://dav.example.com/dav/",
        account: "me@example.com",
        password: "secret",
        folder: "quire-nsh",
      },
      auto: false,
      removed: {},
      settingsUpdatedAt: 5000,
      lastSync: 0,
      lastMessage: "",
    }),
  };
}

test("syncs a local shelf to WebDAV and is a no-op on the second pass", async () => {
  const files = new Map<string, string>();
  const folders = new Set<string>([""]);
  const app = await open("./App.tsx", {
    platform: "linux",
    storage: syncStorage(),
    network: {
      "GET *": fakeDav(files, folders),
      "PUT *": fakeDav(files, folders),
      "DELETE *": fakeDav(files, folders),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:sync-open");
  await app.waitFor("id:sync-page");
  const page = app.texts().join("\n");
  expect(page).toContain("云端位置");
  expect(page).toContain("还没同步过");

  await app.press("id:sync-test");
  await app.waitFor("id:sync-test-note");
  expect(app.texts().join("\n")).toContain("连接成功");

  await app.press("id:sync-now");
  await app.waitFor("text:已同步 · 没有要改的");

  const catalogText = files.get("catalog.json");
  expect(catalogText).toBeDefined();
  const catalog = JSON.parse(catalogText!) as {
    shelf: { id: string; hash?: string; cloud?: boolean }[];
  };
  expect(catalog.shelf[0].id).toBe("seed1");
  expect(catalog.shelf[0].hash).toBeUndefined();
  expect(catalog.shelf[0].cloud).toBeUndefined();
  expect(Array.from(files.keys()).some((name) => name.startsWith("blob-"))).toBe(false);

  const storedSync = JSON.parse(app.storage()["quire.sync"] ?? "{}") as { lastSync?: number };
  expect(storedSync.lastSync).toBeGreaterThan(0);

  // Back up one book by hand from the shelf menu.
  await app.press("id:sync-back");
  await app.waitFor("id:library");
  expect(app.accessibility("id:book-state-seed1")?.label).toBe("仅本机");
  await app.rightClick("id:book-seed1");
  await app.press("text:备份到云端");
  await app.waitFor("label:本机·云");
  expect(Array.from(files.keys()).some((name) => name.startsWith("blob-"))).toBe(true);
  const backedUp = JSON.parse(app.storage()["quire.index"] ?? "[]") as {
    hash?: string;
    cloud?: boolean;
    local?: boolean;
  }[];
  expect(backedUp[0].hash?.length).toBe(64);
  expect(backedUp[0].cloud).toBe(true);

  // The next sync writes the cloud flag into the catalog.
  await app.press("id:sync-open");
  await app.waitFor("id:sync-page");
  await app.press("id:sync-now");
  await app.waitFor("text:已同步 · 没有要改的");
  const synced = JSON.parse(files.get("catalog.json")!) as {
    shelf: { hash?: string; cloud?: boolean }[];
  };
  expect(synced.shelf[0].hash?.length).toBe(64);
  expect(synced.shelf[0].cloud).toBe(true);

  // Release the local copy, keep progress, then download it again on open.
  await app.press("id:sync-back");
  await app.waitFor("id:library");
  await app.rightClick("id:book-seed1");
  await app.press("text:释放本机内容");
  await app.waitFor("label:云端");
  const released = JSON.parse(app.storage()["quire.index"] ?? "[]") as {
    local?: boolean;
    cloud?: boolean;
  }[];
  expect(released[0].local).toBe(false);
  expect(released[0].cloud).toBe(true);
  expect(app.storage()["quire.book.seed1.meta"]).toBeUndefined();
  expect(app.storage()["quire.progress.seed1"]).toContain("44");

  await app.press("id:book-seed1");
  await app.waitFor("id:reader");
  expect(app.texts().join("\n")).toContain("风从海上来");
  const reopened = JSON.parse(app.storage()["quire.index"] ?? "[]") as { local?: boolean }[];
  expect(reopened[0].local).toBe(true);

  const requests = app.requests();
  expect(requests.every((r) => ["GET", "PUT", "DELETE"].includes(r.method))).toBe(true);
  expect(requests.some((r) => r.headers.authorization?.startsWith("Basic "))).toBe(true);
});

test("adds a cloud book and downloads it when opened", async () => {
  const content = {
    title: "云端书",
    author: "",
    format: "txt" as const,
    chapters: [{ title: "第一章", html: "<p>云上的风。</p>" }],
    toc: [{ title: "第一章", chapter: 0 }],
  };
  const packed = packBook(content);
  const hash = await sha256Hex(packed);
  const files = new Map<string, string>([
    [`blob-${hash}`, new TextDecoder().decode(packed)],
    [
      "catalog.json",
      JSON.stringify({
        version: 1,
        updated: 1,
        shelf: [
          {
            id: "cloud1",
            title: "云端书",
            author: "",
            format: "txt",
            chapters: 1,
            addedAt: 1000,
            openedAt: 0,
            percent: 0,
            hash,
            bytes: packed.byteLength,
            cloud: true,
          },
        ],
        progress: [],
        removed: {},
        settings: DEFAULT_SETTINGS,
        settingsUpdatedAt: 1000,
      }),
    ],
  ]);
  const folders = new Set([""]);
  const app = await open("./App.tsx", {
    platform: "linux",
    storage: {
      "quire.sync": JSON.stringify({
        config: {
          server: "https://dav.example.com/dav/",
          account: "me@example.com",
          password: "secret",
          folder: "quire-nsh",
        },
        auto: false,
        removed: {},
        settingsUpdatedAt: 0,
        lastSync: 0,
        lastMessage: "",
      }),
    },
    network: {
      "GET *": fakeDav(files, folders),
      "PUT *": fakeDav(files, folders),
      "DELETE *": fakeDav(files, folders),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:sync-open");
  await app.waitFor("id:sync-page");
  await app.press("id:sync-now");
  await app.waitFor("text:已同步 · 新增 1 本");
  await app.press("id:sync-back");
  await app.waitFor("id:library");
  await app.waitFor("text:云端书");
  const cloudRow = JSON.parse(app.storage()["quire.index"] ?? "[]") as {
    local?: boolean;
    cloud?: boolean;
  }[];
  expect(cloudRow[0].local).toBe(false);
  expect(cloudRow[0].cloud).toBe(true);

  await app.press("text:云端书");
  await app.waitFor("id:reader");
  expect(app.texts().join("\n")).toContain("云上的风");
  const localRow = JSON.parse(app.storage()["quire.index"] ?? "[]") as { local?: boolean }[];
  expect(localRow[0].local).toBe(true);
});

test("explains a missing cloud folder when the server refuses PUT", async () => {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  const app = await open("./App.tsx", {
    platform: "linux",
    storage: syncStorage(),
    network: {
      "GET *": fakeDav(files, folders),
      "PUT *": fakeDav(files, folders),
      "DELETE *": fakeDav(files, folders),
    },
  });
  await app.waitFor("id:library");
  await app.press("id:sync-open");
  await app.waitFor("id:sync-page");
  await app.press("id:sync-test");
  await app.waitFor("id:sync-test-note");
  expect(app.texts().join("\n")).toContain("连接成功");
  expect(app.texts().join("\n")).toContain("还没找到书库");

  await app.press("id:sync-now");
  await app.waitFor("text:云端文件夹「quire-nsh」不存在，请先在 WebDAV 里新建这个文件夹");
});

import { expect, open, test, type StubRequest, type StubResponse } from "nsh/test";
import { QuireContent } from "quire-content";
import { sha256Hex } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { bookStorage, testBookDir, testRoot } from "./testStorage";

const PREFIX = "/dav/quire-nsh/";

async function openSync(app: Awaited<ReturnType<typeof open>>) {
  await app.press("id:tab-my");
  await app.waitFor("id:my-page");
  await app.waitUntil(() => !app.shows("id:sync-test-note"));
  await app.press("id:my-sync");
  await app.waitFor("id:sync-page");
}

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

async function syncStorage(): Promise<Record<string, string>> {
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
    ...(await bookStorage("seed1", content)),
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
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: await syncStorage(),
    network: {
      "GET *": fakeDav(files, folders),
      "PUT *": fakeDav(files, folders),
      "DELETE *": fakeDav(files, folders),
    },
  });
  await app.waitFor("id:library");
  await openSync(app);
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

  await app.press("id:sync-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-library");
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

  await openSync(app);
  await app.press("id:sync-now");
  await app.waitFor("text:已同步 · 没有要改的");
  const synced = JSON.parse(files.get("catalog.json")!) as {
    shelf: { hash?: string; cloud?: boolean }[];
  };
  expect(synced.shelf[0].hash?.length).toBe(64);
  expect(synced.shelf[0].cloud).toBe(true);

  await app.press("id:sync-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-library");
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
  expect(() => QuireContent.readTextFile(`${testBookDir("seed1")}/meta.json`)).toThrow();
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
  const source = new TextEncoder().encode("第一章\n云上的风。");
  const metaJson = JSON.stringify({
    title: "云端书",
    author: "",
    format: "txt",
    chapters: [{ title: "第一章", start: 0, end: source.length }],
    toc: [{ title: "第一章", chapter: 0 }],
    encoding: "utf-8",
  });
  const packed = QuireContent.packBook(metaJson, source);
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
  const app = await open("../App.tsx", {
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
  await openSync(app);
  await app.press("id:sync-now");
  await app.waitFor("text:已同步 · 新增 1 本");
  await app.press("id:sync-back");
  await app.waitFor("id:my-page");
  await app.press("id:tab-library");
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
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: await syncStorage(),
    network: {
      "GET *": fakeDav(files, folders),
      "PUT *": fakeDav(files, folders),
      "DELETE *": fakeDav(files, folders),
    },
  });
  await app.waitFor("id:library");
  await openSync(app);
  await app.press("id:sync-test");
  await app.waitFor("id:sync-test-note");
  expect(app.texts().join("\n")).toContain("连接成功");
  expect(app.texts().join("\n")).toContain("还没找到书库");

  await app.press("id:sync-now");
  await app.waitFor("text:云端文件夹「quire-nsh」不存在，请先在 WebDAV 里新建这个文件夹");
});

function syncConfigStorage(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "quire.content.root": testRoot(),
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
    ...extra,
  };
}

test("syncs annotations, sources, stats and online books across devices", async () => {
  const files = new Map<string, string>();
  const folders = new Set<string>([""]);
  const network = {
    "GET *": fakeDav(files, folders),
    "PUT *": fakeDav(files, folders),
    "DELETE *": fakeDav(files, folders),
  };
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const source = {
    id: "https://source.test/s1",
    name: "测试书源",
    url: "https://source.test/s1",
    group: "测试",
    enabled: true,
    json: JSON.stringify({ bookSourceName: "测试书源" }),
    addedAt: 10,
  };
  const rss = {
    id: "https://rss.test/r1",
    name: "测试订阅",
    url: "https://rss.test/r1",
    group: "",
    enabled: true,
    json: JSON.stringify({ sourceName: "测试订阅" }),
    addedAt: 10,
  };
  const annotation = {
    id: "h1",
    kind: "highlight",
    chapter: 0,
    fraction: 0.1,
    text: "海风",
    createdAt: 10,
  };
  const statsSeed = (seconds: number) => ({
    version: 1,
    goalMinutes: 30,
    days: { [key]: { seconds, pages: 1, chapters: 0 } },
    books: {},
    hours: Array.from({ length: 24 }, () => 0),
    updatedAt: 100,
  });
  const appA = await open("../App.tsx", {
    platform: "linux",
    network,
    storage: syncConfigStorage({
      "quire.index": JSON.stringify([
        {
          id: "book1",
          title: "旧书",
          author: "",
          format: "txt",
          chapters: 1,
          addedAt: 100,
          openedAt: 0,
          percent: 0,
        },
        {
          id: "online1",
          title: "在线书",
          author: "作者",
          format: "txt",
          chapters: 2,
          addedAt: 200,
          openedAt: 0,
          percent: 0,
          local: true,
          cloud: false,
          online: {
            sourceId: source.id,
            bookUrl: "https://source.test/book/1",
            chapters: [
              { title: "第一章", url: "https://source.test/book/1/1" },
              { title: "第二章", url: "https://source.test/book/1/2" },
            ],
          },
        },
      ]),
      "quire.sources": JSON.stringify([source]),
      "quire.rssSources": JSON.stringify([rss]),
      "quire.annotations.book1": JSON.stringify([annotation]),
      "quire.stats": JSON.stringify(statsSeed(100)),
    }),
  });
  await appA.waitFor("id:library");
  await openSync(appA);
  await appA.press("id:sync-now");
  await appA.waitUntil(() => {
    const sync = JSON.parse(appA.storage()["quire.sync"] ?? "{}") as { lastSync?: number };
    return (sync.lastSync ?? 0) > 0;
  });
  const catalog = JSON.parse(files.get("catalog.json") ?? "{}") as {
    annotations?: Record<string, { id: string }[]>;
    sources?: { id: string }[];
    rssSources?: { id: string }[];
    stats?: { devices?: Record<string, unknown> };
    shelf?: { id: string; online?: { chapters?: unknown[] } }[];
  };
  expect(catalog.annotations?.book1?.[0]?.id).toBe("h1");
  expect(catalog.sources?.[0]?.id).toBe(source.id);
  expect(catalog.rssSources?.[0]?.id).toBe(rss.id);
  expect(Object.keys(catalog.stats?.devices ?? {}).length).toBe(1);
  expect(catalog.shelf?.find((row) => row.id === "online1")?.online?.chapters).toHaveLength(2);

  const appB = await open("../App.tsx", {
    platform: "linux",
    network,
    storage: syncConfigStorage({
      "quire.stats": JSON.stringify(statsSeed(50)),
    }),
  });
  await appB.waitFor("id:library");
  await openSync(appB);
  await appB.press("id:sync-now");
  await appB.waitUntil(() => {
    const sync = JSON.parse(appB.storage()["quire.sync"] ?? "{}") as { lastSync?: number };
    return (sync.lastSync ?? 0) > 0;
  });
  const syncedSources = JSON.parse(appB.storage()["quire.sources"] ?? "[]") as { id: string }[];
  expect(syncedSources[0].id).toBe(source.id);
  const syncedRss = JSON.parse(appB.storage()["quire.rssSources"] ?? "[]") as { id: string }[];
  expect(syncedRss[0].id).toBe(rss.id);
  const syncedAnnotations = JSON.parse(
    appB.storage()["quire.annotations.book1"] ?? "[]",
  ) as { id: string }[];
  expect(syncedAnnotations[0].id).toBe("h1");
  const syncedStats = JSON.parse(appB.storage()["quire.stats"] ?? "{}") as {
    days: Record<string, { seconds: number }>;
    devices?: Record<string, unknown>;
  };
  expect(syncedStats.days[key].seconds).toBe(150);
  expect(Object.keys(syncedStats.devices ?? {}).length).toBe(2);
  const syncedIndex = JSON.parse(appB.storage()["quire.index"] ?? "[]") as {
    id: string;
    local?: boolean;
  }[];
  expect(syncedIndex.find((row) => row.id === "online1")?.local).toBe(true);
  const onlineMeta = JSON.parse(
    QuireContent.readTextFile(`${testBookDir("online1")}/meta.json`),
  ) as {
    chapters?: { src?: string }[];
    online?: { sourceId?: string };
  };
  expect(onlineMeta.chapters?.[0]?.src).toBe("https://source.test/book/1/1");
  expect(onlineMeta.online?.sourceId).toBe(source.id);

  await appB.press("id:sync-now");
  await appB.waitFor("text:已同步 · 没有要改的");
  const settled = JSON.parse(files.get("catalog.json") ?? "{}") as {
    stats?: { days: Record<string, { seconds: number }> };
  };
  expect(settled.stats?.days[key].seconds).toBe(150);
});

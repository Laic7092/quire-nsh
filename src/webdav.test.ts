import { expect, test } from "nsh/test";
import { davBlobPath, davCoverPath, davURLFor, type DavConfig } from "./webdav";

const CONFIG: DavConfig = {
  server: "https://dav.jianguoyun.com/dav/",
  account: "me@example.com",
  password: "app-password",
  folder: "quire-nsh",
};

test("builds URLs under the configured folder", () => {
  expect(davURLFor(CONFIG, "")).toBe("https://dav.jianguoyun.com/dav/quire-nsh/");
  expect(davURLFor(CONFIG, "catalog.json")).toBe(
    "https://dav.jianguoyun.com/dav/quire-nsh/catalog.json",
  );
  expect(davURLFor(CONFIG, davBlobPath("abc123"))).toBe(
    "https://dav.jianguoyun.com/dav/quire-nsh/blob-abc123",
  );
  expect(davURLFor(CONFIG, davCoverPath("book-1"))).toBe(
    "https://dav.jianguoyun.com/dav/quire-nsh/cover-book-1",
  );
  expect(davURLFor({ ...CONFIG, folder: "/我的 书/" }, davCoverPath("b1"))).toBe(
    "https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%20%E4%B9%A6/cover-b1",
  );
  expect(davURLFor({ ...CONFIG, folder: "" }, "catalog.json")).toBe(
    "https://dav.jianguoyun.com/dav/catalog.json",
  );
  expect(davURLFor({ ...CONFIG, server: "https://dav.example.com/dav" }, "catalog.json")).toBe(
    "https://dav.example.com/dav/quire-nsh/catalog.json",
  );
});

test("encodes spaces in cover file names", () => {
  expect(davURLFor(CONFIG, davCoverPath("a b"))).toBe(
    "https://dav.jianguoyun.com/dav/quire-nsh/cover-a%20b",
  );
});

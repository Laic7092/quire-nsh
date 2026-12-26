import { expect, open, test } from "nsh/test";

function sourceStorage(extra: Record<string, unknown> = {}): Record<string, string> {
  const json = JSON.stringify({
    bookSourceName: "需要登录源",
    bookSourceUrl: "https://needs.test",
    exploreUrl: JSON.stringify([{ title: "全部", url: "/all" }]),
    variable: JSON.stringify({ token: "abc", uid: "" }),
    variableComment: "登录网页后复制 token 填到这里",
    loginUrl: "https://needs.test/login",
    enabledCookieJar: true,
    ...extra,
  });
  return {
    "quire.sources": JSON.stringify([
      {
        id: "https://needs.test",
        name: "需要登录源",
        url: "https://needs.test",
        group: "",
        enabled: true,
        json,
        addedAt: 1,
      },
    ]),
  };
}

test("shows an actionable source session prompt and reads variable fields", async () => {
  const savedVariables: string[] = [];
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage(),
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.startTask": () => "task-1",
        "Legado.nextTask": () =>
          JSON.stringify({
            status: "error",
            error: { code: "host", message: "需要先登录这个书源" },
          }),
        "Legado.completeTask": () => true,
        "Legado.cancelTask": () => true,
        "Legado.execute": async () => {
          throw new Error("需要先登录这个书源");
        },
        "Legado.cookieHeader": () => "sid=secret",
        "Legado.setCookie": () => "",
        "Legado.clearCookies": () => "",
        "Legado.sourceVariable": () => "",
        "Legado.setSourceVariable": (_url: string, value: string) => {
          savedVariables.push(value);
          return "";
        },
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.waitFor("id:discover-explore-empty");
  expect(app.texts().join("\n")).toContain("需要先登录这个书源");
  expect(app.texts().join("\n")).toContain("此源需要处理：变量 / 网页登录");
  expect(app.shows("id:discover-session-banner")).toBe(true);

  await app.press("id:discover-explore-session");
  await app.waitFor("id:source-session-sheet");
  await app.waitFor("id:source-variable-key-0");
  expect(app.value("id:source-variable-key-0")).toBe("token");
  expect(app.value("id:source-variable-value-0")).toBe("abc");
  expect(app.value("id:source-variable-key-1")).toBe("uid");
  expect(app.texts().join("\n")).toContain("登录网页后复制 token 填到这里");
  await app.waitFor("id:source-cookie-key-0");
  expect(app.value("id:source-cookie-key-0")).toBe("sid");
  expect(app.value("id:source-cookie-value-0")).toBe("secret");

  await app.clear("id:source-variable-value-0");
  await app.type("id:source-variable-value-0", "new-token");
  await app.press("id:source-session-save");
  await app.waitUntil(() => {
    const rows = JSON.parse(app.storage()["quire.sources"] ?? "[]") as { json: string }[];
    const parsed = JSON.parse(rows[0]?.json ?? "{}") as { variable?: string };
    const variable = JSON.parse(parsed.variable ?? "{}") as { token?: string; uid?: string };
    return variable.token === "new-token" && variable.uid === "";
  });
  expect(savedVariables).toContain(JSON.stringify({ token: "new-token", uid: "" }));
});

test("asks for a verification code through the host and resumes the task", async () => {
  const completed: { requestId: string; payload: Record<string, unknown> }[] = [];
  const actions = new Map<string, string>();
  let nextTaskId = 1;
  let verifyRequested = false;
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage({
      variable: "",
      variableComment: "",
      loginUrl: "",
      enabledCookieJar: false,
    }),
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.DIRECT_TASKS": false,
        "Legado.execute": false,
        "Legado.startTask": (_sourceJson: string, action: string) => {
          const id = `task-${nextTaskId++}`;
          actions.set(id, action);
          return id;
        },
        "Legado.nextTask": (id: string) => {
          if (actions.get(id) === "explorePage") {
            return JSON.stringify({ status: "done", value: "[]" });
          }
          if (!verifyRequested) {
            verifyRequested = true;
            return JSON.stringify({
              status: "request",
              request: {
                type: "verification_code",
                requestId: "verify-1",
                imageUrl: "data:image/png;base64,AAAA",
              },
            });
          }
          return JSON.stringify({
            status: "done",
            value: JSON.stringify([
              {
                name: "验证书",
                author: "作者",
                bookUrl: "https://needs.test/book/1",
              },
            ]),
          });
        },
        "Legado.completeTask": (requestId: string, responseJson: string) => {
          completed.push({ requestId, payload: JSON.parse(responseJson) as Record<string, unknown> });
          return true;
        },
        "Legado.cancelTask": () => true,
        "Legado.cookieHeader": () => "",
        "Legado.setCookie": () => "",
        "Legado.clearCookies": () => "",
        "Legado.sourceVariable": () => "",
        "Legado.setSourceVariable": () => "",
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.press("id:discover-search-open");
  await app.waitFor("id:discover-search-page");
  await app.type("id:discover-search-input", "验证");
  await app.press("id:discover-search-submit");
  await app.waitFor("id:verification-code-sheet");
  await app.type("id:verification-code-input", "ABCD");
  await app.press("id:verification-code-save");
  await app.waitFor("id:discover-result-0");
  expect(app.texts().join("\n")).toContain("验证书");
  expect(completed).toEqual([
    {
      requestId: "verify-1",
      payload: { type: "verification_code", code: "ABCD" },
    },
  ]);
});

test("falls back to the source page when a cookie source has no loginUrl", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage({
      variable: "",
      variableComment: "",
      loginUrl: "",
      enabledCookieJar: true,
    }),
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.startTask": () => "task-1",
        "Legado.nextTask": () => JSON.stringify({ status: "done", value: "[]" }),
        "Legado.completeTask": () => true,
        "Legado.cancelTask": () => true,
        "Legado.execute": async () => "[]",
        "Legado.cookieHeader": () => "",
        "Legado.setCookie": () => "",
        "Legado.clearCookies": () => "",
        "Legado.sourceVariable": () => "",
        "Legado.setSourceVariable": () => "",
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.waitFor("id:discover-session-banner");
  await app.press("id:discover-session-configure");
  await app.waitFor("id:source-cookie-section");
  expect(app.texts().join("\n")).toContain("书源网页");
  expect(app.texts().join("\n")).toContain("https://needs.test");
  expect(app.accessibility("id:source-cookie-web-login")?.label).toBe("打开书源网页");
  await app.press("id:source-cookie-web-login");
  await app.waitFor("id:source-webview-overlay");
});

test("reads variable fields from variableComment when the source has no variable field", async () => {
  const app = await open("../App.tsx", {
    platform: "linux",
    storage: sourceStorage({
      variable: undefined,
      variableComment: '填写 {"user":"账号","pass":"密码"} 后登录',
      loginUrl: "",
      enabledCookieJar: true,
    }),
    modules: {
      "quire-legado": {
        "Legado.available": () => true,
        "Legado.open": () => null,
        "Legado.startTask": () => "task-1",
        "Legado.nextTask": () => JSON.stringify({ status: "done", value: "[]" }),
        "Legado.completeTask": () => true,
        "Legado.cancelTask": () => true,
        "Legado.execute": async () => "[]",
        "Legado.cookieHeader": () => "",
        "Legado.setCookie": () => "",
        "Legado.clearCookies": () => "",
        "Legado.sourceVariable": () => "",
        "Legado.setSourceVariable": () => "",
      },
    },
  });
  await app.waitFor("id:library");
  await app.press("id:tab-discover");
  await app.waitFor("id:discover-page");
  await app.press("id:discover-session-configure");
  await app.waitFor("id:source-variable-section");
  expect(app.value("id:source-variable-key-0")).toBe("user");
  expect(app.value("id:source-variable-key-1")).toBe("pass");
  expect(app.value("id:source-variable-value-0")).toBe("");
  expect(app.value("id:source-variable-value-1")).toBe("");
});

// The small slice of WebDAV that sync needs: read, write and remove files
// inside one folder. Only standard HTTP methods (GET / PUT / DELETE) are used,
// so it also works through the app runtime's fetch bridge that rejects
// WebDAV's own methods; the folder itself is created in the server's UI once.

import { toBase64 } from "./text";

export const NUTSTORE_SERVER = "https://dav.jianguoyun.com/dav/";

export interface DavConfig {
  server: string;
  account: string;
  password: string;
  /** The folder under the server's root that Quire keeps its files in. */
  folder: string;
}

export class WebDAVError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebDAVError";
  }
}

function folderOf(config: DavConfig): string {
  return config.folder
    .trim()
    .split("/")
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function rootOf(config: DavConfig): string {
  let server = config.server.trim() || NUTSTORE_SERVER;
  if (!server.endsWith("/")) server += "/";
  const folder = folderOf(config);
  return folder ? `${server}${folder}/` : server;
}

/** The URL of a file in the configured folder. */
export function davURLFor(config: DavConfig, path: string): string {
  const base = rootOf(config);
  const trimmed = path.trim().replace(/^\/+/, "");
  if (!trimmed) return base;
  return (
    base +
    trimmed
      .split("/")
      .filter((part) => part.length > 0)
      .map((part) => encodeURIComponent(part))
      .join("/")
  );
}

/** Flat file names inside the configured folder; no sub-folders are needed. */
export function davBlobPath(hash: string): string {
  return `blob-${hash}`;
}

export function davCoverPath(bookId: string): string {
  return `cover-${bookId}`;
}

function folderLabel(config: DavConfig): string {
  return config.folder.trim().replace(/^\/+|\/+$/g, "") || "/";
}

function authHeader(config: DavConfig): string {
  return "Basic " + toBase64(new TextEncoder().encode(`${config.account}:${config.password}`));
}

async function send(
  config: DavConfig,
  method: string,
  path: string,
  body?: BodyInit,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: authHeader(config),
    "User-Agent": "Quire",
  };
  if (method === "PUT") {
    headers["Content-Type"] =
      body instanceof Uint8Array || body instanceof ArrayBuffer
        ? "application/octet-stream"
        : "application/json; charset=utf-8";
  }
  return fetch(davURLFor(config, path), {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(method === "PUT" ? 300_000 : 60_000),
  });
}

function failStatus(method: string, path: string, status: number): never {
  if (status === 401) throw new WebDAVError("账号或密码不对");
  if (status === 403) throw new WebDAVError("没有权限，检查账号、应用密码或文件夹权限");
  throw new WebDAVError(`${method} ${path || "/"}：服务器回答 ${status}`);
}

/** Checks the account and whether the folder already holds a sync catalog. */
export async function davTest(config: DavConfig): Promise<string> {
  const response = await send(config, "GET", "catalog.json");
  if (response.status === 401 || response.status === 403) {
    failStatus("GET", "catalog.json", response.status);
  }
  if (response.status === 404) {
    return `连接成功 · 还没找到书库（先在 WebDAV 里建好文件夹「${folderLabel(config)}」；如果已经建好，检查服务器地址）`;
  }
  if (!response.ok) failStatus("GET", "catalog.json", response.status);
  return "连接成功 · 云端已有书库";
}

/** A file's text, or null when the server does not have it. */
export async function davReadText(config: DavConfig, path: string): Promise<string | null> {
  const response = await send(config, "GET", path);
  if (response.status === 404) return null;
  if (!response.ok) failStatus("GET", path, response.status);
  return response.text();
}

/** A file's bytes, or null when the server does not have it. */
export async function davReadBytes(config: DavConfig, path: string): Promise<Uint8Array | null> {
  const response = await send(config, "GET", path);
  if (response.status === 404) return null;
  if (!response.ok) failStatus("GET", path, response.status);
  return new Uint8Array(await response.arrayBuffer());
}

/** Writes bytes to a path, replacing the file when it exists. */
export async function davPut(config: DavConfig, path: string, body: Uint8Array | string): Promise<void> {
  const response = await send(config, "PUT", path, body as BodyInit);
  if (response.status === 404 || response.status === 409) {
    throw new WebDAVError(
      `云端文件夹「${folderLabel(config)}」不存在，请先在 WebDAV 里新建这个文件夹`,
    );
  }
  if (!response.ok) failStatus("PUT", path, response.status);
}

export async function davPutText(config: DavConfig, path: string, text: string): Promise<void> {
  await davPut(config, path, text);
}

/** Removes a file; a path that is already gone is not an error. */
export async function davRemove(config: DavConfig, path: string): Promise<void> {
  const response = await send(config, "DELETE", path);
  if (response.status === 404 || response.ok) return;
  failStatus("DELETE", path, response.status);
}

import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";

const CERT_HEADER = "X-Forwarded-Tls-Client-Cert-Info";
export const personal = (role, name) => encodeURIComponent(`Subject="OU=${role},CN=${name}"`);
export const NOW = "2026-12-21T15:00:00.000Z";

export function closeServer(server) {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

export async function startApp(t, { env = {}, maxAttachmentBytes } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "travel-"));
  const clock = { now: new Date(NOW) };
  const server = createApp({
    dbPath: join(directory, "travel.sqlite"),
    env: { IDENTITY_REQUIRED: "true", PEOPLE: "alice,bob", ...env },
    attachmentsDirectory: join(directory, "attachments"),
    clock: () => clock.now,
    maxAttachmentBytes
  });
  t.after(async () => {
    await closeServer(server);
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server, base, clock, directory,
    alice: as(base, personal("admin", "alice")),
    bob: as(base, personal("member", "bob")),
    eve: as(base, personal("member", "eve")),
    nobody: as(base, null)
  };
}

export function as(base, certificate) {
  return async (path, { method = "GET", body, action = true, raw, headers: extra = {} } = {}) => {
    const headers = certificate ? { [CERT_HEADER]: certificate } : {};
    if (method !== "GET" && action) headers["X-Travel-Action"] = "1";
    if (body !== undefined) headers["Content-Type"] = "application/json";
    Object.assign(headers, extra);
    const response = await fetch(`${base}${path}`, {
      method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
    });
    const type = response.headers.get("content-type") ?? "";
    return {
      status: response.status,
      headers: response.headers,
      body: type.includes("json") ? await response.json() : Buffer.from(await response.arrayBuffer())
    };
  };
}

export const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2000, 32), Buffer.from("\n%%EOF\n")]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);

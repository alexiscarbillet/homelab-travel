// Tickets and bookings on disk: ATTACHMENTS_DIR/<id>, written to a temporary file first and
// renamed once complete. Only PDF, JPEG, PNG and WebP, recognised by their first bytes (the name
// and the type the browser sends are not trusted), at most 10 MB each.
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, statSync } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { InputError } from "./trips.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export function fileType(head) {
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const EXTENSIONS = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };

// A file name to show and to download as: no folder, no control character, the right extension.
export function fileName(raw, type) {
  let name = "";
  try {
    name = decodeURIComponent(String(raw ?? ""));
  } catch {
    name = "";
  }
  name = name.split(/[\\/]/).pop().normalize("NFC").replace(/[\p{Cc}\p{Cf}"<>]/gu, "").replace(/\s+/g, " ").trim();
  const extension = EXTENSIONS[type];
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").slice(0, 100) || "ticket";
  return `${base}${extension}`;
}

export function createAttachmentStore({ directory, maxTotalBytes = 1536 * 1024 * 1024 }) {
  mkdirSync(directory, { recursive: true });
  const path = (id) => join(directory, String(id));

  // Leftovers of an upload cut off by a restart.
  for (const name of readdirSync(directory)) {
    if (name.startsWith("upload-")) rm(join(directory, name), { force: true }).catch(() => {});
  }

  function totalBytes() {
    let total = 0;
    for (const name of readdirSync(directory)) {
      if (/^\d+$/.test(name)) total += statSync(join(directory, name)).size;
    }
    return total;
  }

  // Reads the request body to a temporary file. Returns { temp, size, sha256, type }.
  function receive(request) {
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > MAX_FILE_BYTES) {
      request.resume();
      return Promise.reject(new InputError("The file is larger than 10 MB.", 413));
    }
    if (totalBytes() + declared > maxTotalBytes) {
      request.resume();
      return Promise.reject(new InputError("The space for tickets is full: delete old ones first.", 507));
    }
    const temp = join(directory, `upload-${randomUUID()}`);
    const out = createWriteStream(temp, { flags: "wx", mode: 0o600 });
    const hash = createHash("sha256");
    let size = 0;
    let head = Buffer.alloc(0);
    return new Promise((resolve, reject) => {
      let failed = false;
      const fail = (error) => {
        if (failed) return;
        failed = true;
        request.unpipe?.(out);
        request.resume();
        out.destroy();
        rm(temp, { force: true }).finally(() => reject(error));
      };
      request.on("data", (chunk) => {
        if (failed) return;
        size += chunk.length;
        if (size > MAX_FILE_BYTES) return fail(new InputError("The file is larger than 10 MB.", 413));
        if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
        hash.update(chunk);
        if (!out.write(chunk)) {
          request.pause();
          out.once("drain", () => request.resume());
        }
      });
      request.on("end", () => {
        if (failed) return;
        out.end(() => {
          if (failed) return;
          const type = fileType(head);
          if (size === 0) return fail(new InputError("The file is empty."));
          if (!type) return fail(new InputError("Only PDF files and JPEG, PNG or WebP images.", 415));
          resolve({ temp, size, sha256: hash.digest("hex"), type });
        });
      });
      request.on("error", fail);
      out.on("error", fail);
    });
  }

  return {
    directory,
    receive,
    totalBytes,
    async keep(temp, id) {
      await rename(temp, path(id));
    },
    async discard(temp) {
      await rm(temp, { force: true });
    },
    async read(id) {
      return readFile(path(id));
    },
    async exists(id) {
      try {
        await (await open(path(id), "r")).close();
        return true;
      } catch {
        return false;
      }
    },
    async remove(ids) {
      await Promise.all(ids.map((id) => rm(path(id), { force: true })));
    }
  };
}

// api/_lib/local-redis.js
// Minimal zero-dependency RESP2 client for local Redis (127.0.0.1:6379).
// Supports get, set (with { ex }), and atomic rate-limiting (INCR + EXPIRE + PTTL)
// matching the subset of @upstash/redis and @upstash/ratelimit used by the app.

import net from "node:net";

function encodeCommand(args) {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const buf = Buffer.from(String(arg), "utf8");
    parts.push(`$${buf.length}\r\n`, buf, "\r\n");
  }
  return Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, "utf8"))));
}

function parseResp(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const type = String.fromCharCode(buf[offset]);
  const crlf = buf.indexOf("\r\n", offset + 1);
  if (crlf === -1) return null;

  if (type === "+") {
    return { value: buf.toString("utf8", offset + 1, crlf), next: crlf + 2 };
  }
  if (type === "-") {
    return { error: new Error(buf.toString("utf8", offset + 1, crlf)), next: crlf + 2 };
  }
  if (type === ":") {
    return { value: Number(buf.toString("utf8", offset + 1, crlf)), next: crlf + 2 };
  }
  if (type === "$") {
    const len = Number(buf.toString("utf8", offset + 1, crlf));
    if (len === -1) return { value: null, next: crlf + 2 };
    const start = crlf + 2;
    const end = start + len;
    if (buf.length < end + 2) return null;
    return { value: buf.toString("utf8", start, end), next: end + 2 };
  }
  if (type === "*") {
    const count = Number(buf.toString("utf8", offset + 1, crlf));
    if (count === -1) return { value: null, next: crlf + 2 };
    const arr = [];
    let cursor = crlf + 2;
    for (let i = 0; i < count; i++) {
      const item = parseResp(buf, cursor);
      if (!item) return null;
      if (item.error) return item;
      arr.push(item.value);
      cursor = item.next;
    }
    return { value: arr, next: cursor };
  }
  return { error: new Error(`Unknown RESP type: ${type}`), next: buf.length };
}

export function createLocalRedis(redisUrl) {
  const parsed = new URL(redisUrl);
  const host = parsed.hostname || "127.0.0.1";
  const port = Number(parsed.port || 6379);

  let socket = null;
  let recvBuf = Buffer.alloc(0);
  const pending = [];

  function failAll(err) {
    while (pending.length > 0) {
      const item = pending.shift();
      item.reject(err);
    }
  }

  function ensureSocket() {
    if (socket && !socket.destroyed) return socket;
    recvBuf = Buffer.alloc(0);
    socket = net.createConnection({ host, port });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);

    socket.on("data", (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      while (pending.length > 0) {
        const res = parseResp(recvBuf, 0);
        if (!res) break;
        recvBuf = recvBuf.subarray(res.next);
        const item = pending.shift();
        if (res.error) item.reject(res.error);
        else item.resolve(res.value);
      }
    });

    socket.on("error", (err) => {
      failAll(err);
      socket = null;
    });

    socket.on("close", () => {
      failAll(new Error("Redis connection closed"));
      socket = null;
    });

    return socket;
  }

  function send(args) {
    return new Promise((resolve, reject) => {
      try {
        const sock = ensureSocket();
        pending.push({ resolve, reject });
        sock.write(encodeCommand(args));
      } catch (err) {
        reject(err);
      }
    });
  }

  return {
    async get(key) {
      return send(["GET", key]);
    },
    async set(key, value, opts = {}) {
      const args = ["SET", key, String(value)];
      if (opts && typeof opts.ex === "number" && opts.ex > 0) {
        args.push("EX", String(Math.floor(opts.ex)));
      }
      return send(args);
    },
    async limit(prefix, key, max, windowSec) {
      const fullKey = `${prefix}:${key}`;
      const count = await send(["INCR", fullKey]);
      let pttl;
      if (count === 1) {
        await send(["EXPIRE", fullKey, String(windowSec)]);
        pttl = windowSec * 1000;
      } else {
        pttl = await send(["PTTL", fullKey]);
        if (pttl < 0) {
          await send(["EXPIRE", fullKey, String(windowSec)]);
          pttl = windowSec * 1000;
        }
      }
      return {
        success: count <= max,
        reset: Date.now() + Math.max(1000, pttl),
      };
    },
  };
}

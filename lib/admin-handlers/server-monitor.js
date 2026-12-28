// lib/admin-handlers/server-monitor.js
// Telemetría en vivo del servidor Oracle Always Free para la pestaña
// «Servidor» del Taller: CPU, RAM real (MemAvailable), disco, caché Nginx,
// servicios systemd, latencia de Supabase/Redis/Control Flotas, preload diario
// y caducidad real de certificados SSL.

import os from "node:os";
import fs from "node:fs";
import tls from "node:tls";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { requireAdmin } from "../../api/_lib/auth.js";
import { getSupabaseAdmin } from "../../api/_lib/supabase.js";
import { methodGuard } from "../../api/_lib/http.js";

const execFileAsync = promisify(execFile);

async function runCmd(cmd, args, timeoutMs = 3000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: timeoutMs });
    return { ok: true, stdout: stdout.trim() };
  } catch (err) {
    return { ok: false, stdout: String(err?.stdout || "").trim(), error: err?.message || "failed" };
  }
}

function readLinuxMemory() {
  const totalBytes = os.totalmem();
  let availBytes = os.freemem();
  try {
    if (fs.existsSync("/proc/meminfo")) {
      const raw = fs.readFileSync("/proc/meminfo", "utf8");
      const m = raw.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
      if (m) availBytes = Number(m[1]) * 1024;
    }
  } catch {
    // Fallback to os.freemem()
  }
  const usedBytes = Math.max(0, totalBytes - availBytes);
  return {
    totalGb: Number((totalBytes / 1024 ** 3).toFixed(2)),
    usedGb: Number((usedBytes / 1024 ** 3).toFixed(2)),
    availGb: Number((availBytes / 1024 ** 3).toFixed(2)),
    pct: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
  };
}

async function readDiskInfo() {
  const df = await runCmd("df", ["-B1", "/"]);
  let root = null;
  if (df.ok) {
    const lines = df.stdout.split("\n");
    const last = lines[lines.length - 1]?.trim().split(/\s+/);
    if (last && last.length >= 5) {
      const total = Number(last[1]);
      const used = Number(last[2]);
      const avail = Number(last[3]);
      if (Number.isFinite(total) && total > 0) {
        root = {
          totalGb: Number((total / 1024 ** 3).toFixed(2)),
          usedGb: Number((used / 1024 ** 3).toFixed(2)),
          availGb: Number((avail / 1024 ** 3).toFixed(2)),
          pct: Math.round((used / total) * 100),
        };
      }
    }
  }

  let nginxCacheMb = null;
  const du = await runCmd("du", ["-sb", "/var/cache/nginx/coche-del-dia"]);
  if (du.ok) {
    const bytes = Number(du.stdout.split(/\s+/)[0]);
    if (Number.isFinite(bytes)) {
      nginxCacheMb = Number((bytes / 1024 ** 2).toFixed(1));
    }
  }

  return { root, nginxCacheMb };
}

async function checkService(name) {
  const res = await runCmd("systemctl", ["is-active", name]);
  const state = res.stdout || (res.ok ? "active" : "inactive");
  return { name, active: state === "active", state };
}

async function checkRedis() {
  const t0 = Date.now();
  const ping = await runCmd("redis-cli", ["ping"]);
  if (!ping.ok || ping.stdout !== "PONG") {
    return { ok: false, ms: Date.now() - t0, keys: null, memory: null };
  }
  const [dbsize, info] = await Promise.all([
    runCmd("redis-cli", ["dbsize"]),
    runCmd("redis-cli", ["info", "memory"]),
  ]);
  const keysMatch = dbsize.stdout.match(/(\d+)/);
  const memMatch = info.stdout.match(/^used_memory_human:([^\r\n]+)/m);
  return {
    ok: true,
    ms: Date.now() - t0,
    keys: keysMatch ? Number(keysMatch[1]) : 0,
    memory: memMatch ? memMatch[1].trim() : null,
  };
}

async function checkSupabase() {
  const t0 = Date.now();
  try {
    const sb = getSupabaseAdmin();
    if (!sb) return { ok: false, ms: 0, error: "Sin credenciales" };
    const { error } = await sb.from("cars").select("id").limit(1);
    return { ok: !error, ms: Date.now() - t0, error: error?.message || null };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: err?.message || "Error" };
  }
}

async function checkHttpEndpoint(url) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(url, { method: "HEAD", signal: controller.signal });
    return { ok: res.ok, status: res.status, ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, status: null, ms: Date.now() - t0, error: err?.message || "Timeout" };
  } finally {
    clearTimeout(timer);
  }
}

function checkSslCert(hostname) {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: hostname, port: 443, servername: hostname, rejectUnauthorized: false, timeout: 4000 },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          socket.end();
          if (!cert || !cert.valid_to) {
            resolve({ hostname, ok: false, daysLeft: null, validTo: null });
            return;
          }
          const expiresAt = new Date(cert.valid_to);
          const daysLeft = Math.floor((expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
          resolve({
            hostname,
            ok: daysLeft > 7,
            daysLeft,
            validTo: expiresAt.toISOString().slice(0, 10),
          });
        } catch {
          socket.destroy();
          resolve({ hostname, ok: false, daysLeft: null, validTo: null });
        }
      }
    );
    socket.on("timeout", () => {
      socket.destroy();
      resolve({ hostname, ok: false, daysLeft: null, validTo: null });
    });
    socket.on("error", () => {
      resolve({ hostname, ok: false, daysLeft: null, validTo: null });
    });
  });
}

function readDailyPreload() {
  const localPath = process.env.LOCAL_EDGE_CONFIG_PATH;
  if (!localPath) return null;
  try {
    if (!fs.existsSync(localPath)) return null;
    const data = JSON.parse(fs.readFileSync(localPath, "utf8"));
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const p = data?.daily_preload || null;
    return p ? { date: p.date || null, img: p.img || null, isToday: p.date === today } : null;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (methodGuard(req, res, "GET")) return;

  const { error: authError } = await requireAdmin(req);
  if (authError) {
    return res.status(authError.status).json({ error: authError.message });
  }

  const cpus = os.cpus();
  const load = os.loadavg();
  const cores = cpus.length || 1;
  const memory = readLinuxMemory();

  const [disk, services, redis, supabaseCheck, flotasCheck, sslCdd, sslFlotas] = await Promise.all([
    readDiskInfo(),
    Promise.all([
      checkService("coche-del-dia"),
      checkService("control-flotas"),
      checkService("redis-server"),
      checkService("nginx"),
    ]),
    checkRedis(),
    checkSupabase(),
    checkHttpEndpoint("https://control-flotas.duckdns.org/"),
    checkSslCert("cochedeldia.com"),
    checkSslCert("control-flotas.duckdns.org"),
  ]);

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      arch: os.arch(),
      nodeVersion: process.version,
      uptimeSec: Math.floor(os.uptime()),
      processUptimeSec: Math.floor(process.uptime()),
      nodeRssMb: Number((process.memoryUsage().rss / 1024 ** 2).toFixed(1)),
    },
    cpu: {
      cores,
      load1: Number(load[0].toFixed(2)),
      load5: Number(load[1].toFixed(2)),
      load15: Number(load[2].toFixed(2)),
      pct: Math.min(100, Math.round((load[0] / cores) * 100)),
    },
    memory,
    disk,
    services,
    checks: {
      supabase: supabaseCheck,
      redis,
      controlFlotas: flotasCheck,
      dailyPreload: readDailyPreload(),
    },
    ssl: [sslCdd, sslFlotas],
  });
}

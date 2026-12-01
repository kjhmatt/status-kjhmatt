/**
 * status.kjhmatt.com - Cloudflare Worker (Static Assets + 1-min Cron + D1)
 *
 * - scheduled() : runs every 1 minute via Cron Trigger (* * * * *),
 *                 probes all 6 endpoints in parallel, stores results in D1,
 *                 and prunes records older than 7 days.
 * - fetch()     : GET /api/status is strictly READ-ONLY from D1 (returns latest
 *                 snapshot + 7-day fixed-interval vertical bar buckets).
 *                 Unauthenticated visitors can never trigger live probes.
 */

const TIMEOUT_MS = 4500;
const UA = "KJHMatt-Status-Monitor/2.0";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const BUCKET_COUNT = 56; // 7 days / 56 = 3-hour fixed interval per vertical bar
const BUCKET_MS = SEVEN_DAYS_MS / BUCKET_COUNT; // 10,800,000 ms (3 hours)

const PROBES = [
  {
    id: "menu-web",
    group: "menu",
    name: "Web Frontend",
    domain: "menu.kjhmatt.com",
    url: "https://menu.kjhmatt.com/",
    method: "GET",
    kind: "web",
  },
  {
    id: "menu-api",
    group: "menu",
    name: "Recommend API",
    domain: "menu.kjhmatt.com/api/recommend",
    url: "https://menu.kjhmatt.com/api/recommend",
    method: "OPTIONS",
    kind: "api",
  },
  {
    id: "aistudy-iap",
    group: "aistudy",
    name: "Edge IAP (Google OAuth)",
    domain: "aistudy.kjhmatt.com",
    url: "https://aistudy.kjhmatt.com/login",
    method: "GET",
    kind: "web",
  },
  {
    id: "stream-tunnel",
    group: "aistudy",
    name: "Streaming Origin",
    domain: "stream-tunnel.kjhmatt.com",
    url: "https://stream-tunnel.kjhmatt.com/",
    method: "GET",
    kind: "tunnel",
  },
  {
    id: "kingogpt-win",
    group: "kingogpt",
    name: "Windows Host Node",
    domain: "kingogpt.kjhmatt.com",
    url: "https://kingogpt.kjhmatt.com/health",
    method: "GET",
    kind: "health",
  },
  {
    id: "mkingogpt-mac",
    group: "kingogpt",
    name: "M1 MacBook Air Node",
    domain: "mkingogpt.kjhmatt.com",
    url: "https://mkingogpt.kjhmatt.com/health",
    method: "GET",
    kind: "health",
  },
];

const GROUPS = [
  { id: "menu", title: "메뉴랜덤 (Food Picker)", primary_url: "https://menu.kjhmatt.com" },
  { id: "aistudy", title: "AI Study (Moonlight Web Stream)", primary_url: "https://aistudy.kjhmatt.com" },
  { id: "kingogpt", title: "KingoGPT v2 API Gateway", primary_url: "https://kingogpt.kjhmatt.com" },
];

const STATUS_SEVERITY = {
  operational: 0,
  degraded: 1,
  process_down: 1,
  host_offline: 1,
  outage: 2,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/status") {
      if (request.method !== "GET") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      return handleStatusRead(env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runAndPersistProbes(env));
  },
};

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS probe_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        checked_at INTEGER NOT NULL,
        endpoint_id TEXT NOT NULL,
        status TEXT NOT NULL,
        http_code INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        detail TEXT NOT NULL,
        model TEXT
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_probe_checks_time
      ON probe_checks (checked_at)
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_probe_checks_endpoint_time
      ON probe_checks (endpoint_id, checked_at)
    `),
  ]);
}

async function runAndPersistProbes(env) {
  const db = env.STATUS_DB;
  await ensureSchema(db);

  const checkedAt = Date.now();
  const results = await Promise.all(PROBES.map((p) => runProbe(p)));
  const cutoff = checkedAt - SEVEN_DAYS_MS;

  const insertStmt = db.prepare(`
    INSERT INTO probe_checks (checked_at, endpoint_id, status, http_code, latency_ms, detail, model)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const statements = results.map((r) =>
    insertStmt.bind(
      checkedAt,
      r.id,
      r.status,
      r.http_code,
      r.latency_ms,
      r.detail,
      r.meta.model || null
    )
  );
  statements.push(db.prepare("DELETE FROM probe_checks WHERE checked_at < ?").bind(cutoff));

  await db.batch(statements);
  return { checkedAt, results };
}

async function handleStatusRead(env) {
  const headers = {
    "Content-Type": "application/json; charset=UTF-8",
    "Cache-Control": "public, max-age=15",
  };

  try {
    const db = env.STATUS_DB;
    await ensureSchema(db);

    const now = Date.now();
    // Align the 56 fixed 3-hour buckets to clean 3-hour boundaries
    const windowEnd = Math.floor(now / BUCKET_MS) * BUCKET_MS + BUCKET_MS;
    const windowStart = windowEnd - SEVEN_DAYS_MS;

    // Check latest timestamp; seed once only if DB is completely empty (initial boot)
    let latestRow = await db
      .prepare("SELECT MAX(checked_at) AS max_ts FROM probe_checks")
      .first();

    if (!latestRow || !latestRow.max_ts) {
      await runAndPersistProbes(env);
      latestRow = await db
        .prepare("SELECT MAX(checked_at) AS max_ts FROM probe_checks")
        .first();
    }

    const latestTs = latestRow ? latestRow.max_ts : now;

    const latestRes = await db
      .prepare(
        `SELECT endpoint_id, status, http_code, latency_ms, detail, model
         FROM probe_checks
         WHERE checked_at = ?`
      )
      .bind(latestTs)
      .all();

    const latestById = Object.fromEntries(
      (latestRes.results || []).map((row) => [row.endpoint_id, row])
    );

    // Aggregate 7 days of checks into 56 equal 3-hour buckets per endpoint
    const bucketRes = await db
      .prepare(
        `SELECT
           endpoint_id,
           CAST((checked_at - ?) / ? AS INTEGER) AS bucket_idx,
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'operational' THEN 1 ELSE 0 END) AS ok_count,
           SUM(CASE WHEN status = 'outage' THEN 1 ELSE 0 END) AS outage_count,
           SUM(CASE WHEN status IN ('process_down', 'degraded') THEN 1 ELSE 0 END) AS warn_count,
           SUM(CASE WHEN status = 'host_offline' THEN 1 ELSE 0 END) AS offline_count,
           ROUND(AVG(latency_ms)) AS avg_latency,
           MAX(http_code) AS last_http_code
         FROM probe_checks
         WHERE checked_at >= ? AND checked_at < ?
         GROUP BY endpoint_id, bucket_idx`
      )
      .bind(windowStart, BUCKET_MS, windowStart, windowEnd)
      .all();

    const bucketMap = new Map();
    for (const row of bucketRes.results || []) {
      if (row.bucket_idx < 0 || row.bucket_idx >= BUCKET_COUNT) continue;
      bucketMap.set(`${row.endpoint_id}:${row.bucket_idx}`, row);
    }

    const endpointResults = PROBES.map((p) => {
      const latest = latestById[p.id];
      const bars = [];
      let totalChecks = 0;
      let okChecks = 0;

      for (let i = 0; i < BUCKET_COUNT; i++) {
        const start = windowStart + i * BUCKET_MS;
        const end = start + BUCKET_MS;
        const b = bucketMap.get(`${p.id}:${i}`);
        if (!b || b.total === 0) {
          bars.push({
            start,
            end,
            status: "empty",
            total: 0,
            ok: 0,
            http_code: null,
            avg_latency_ms: null,
          });
        } else {
          totalChecks += b.total;
          okChecks += b.ok_count;
          let barStatus = "operational";
          if (b.outage_count > 0) barStatus = "outage";
          else if (b.warn_count > 0) barStatus = "process_down";
          else if (b.offline_count > 0 && b.ok_count === 0) barStatus = "host_offline";
          else if (b.offline_count > 0) barStatus = "degraded";

          bars.push({
            start,
            end,
            status: barStatus,
            total: b.total,
            ok: b.ok_count,
            http_code: b.last_http_code || null,
            avg_latency_ms: b.avg_latency != null ? Math.round(b.avg_latency) : null,
          });
        }
      }

      const uptimePct =
        totalChecks > 0 ? Number(((okChecks / totalChecks) * 100).toFixed(2)) : null;

      return {
        id: p.id,
        group: p.group,
        name: p.name,
        domain: p.domain,
        url: p.url,
        status: latest ? latest.status : "empty",
        http_code: latest ? latest.http_code : 0,
        latency_ms: latest ? latest.latency_ms : 0,
        detail: latest ? latest.detail : "수집된 데이터 없음",
        meta: { model: latest ? latest.model : null },
        uptime_7d_pct: uptimePct,
        bars,
      };
    });

    const payload = buildPayload(endpointResults, latestTs, windowStart, windowEnd);
    return new Response(JSON.stringify(payload), { headers });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "STATUS_READ_FAILED", message: err.message }),
      { status: 500, headers }
    );
  }
}

async function runProbe(p) {
  const started = Date.now();
  const out = {
    id: p.id,
    group: p.group,
    name: p.name,
    domain: p.domain,
    url: p.url,
    status: "outage",
    http_code: 0,
    latency_ms: 0,
    detail: "",
    meta: { model: null },
  };
  try {
    const res = await fetch(p.url, {
      method: p.method,
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "application/json, text/html" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    out.latency_ms = Date.now() - started;
    out.http_code = res.type === "opaqueredirect" ? 302 : res.status || 302;
    await classify(p, res, out);
  } catch (err) {
    out.latency_ms = Date.now() - started;
    out.status = "outage";
    out.detail =
      err && err.name === "TimeoutError"
        ? `응답 시간 초과 (${TIMEOUT_MS}ms)`
        : `연결 실패: ${err.message}`;
  }
  return out;
}

async function classify(p, res, out) {
  const code = out.http_code;
  if (code === 530) {
    out.status = "host_offline";
    out.detail = "호스트 오프라인 또는 터널 종료 (530)";
    return;
  }
  if (code === 502 || code === 503 || code === 504) {
    if (p.kind === "tunnel" || p.kind === "health") {
      out.status = "process_down";
      out.detail = `호스트 켜짐 / 서버 프로세스 미실행 (${code})`;
    } else {
      out.status = "outage";
      out.detail = `서버 오류 (${code})`;
    }
    return;
  }
  switch (p.kind) {
    case "web": {
      if (code === 200 || code === 302) {
        out.status = "operational";
        out.detail = code === 200 ? "정상 (200 OK)" : "정상 (302)";
      } else {
        out.detail = `비정상 응답 (${code})`;
      }
      break;
    }
    case "api": {
      if (code === 204 || code === 200) {
        out.status = "operational";
        out.detail = `Function 라우팅 정상 (${code})`;
      } else {
        out.detail = `API 응답 이상 (${code})`;
      }
      break;
    }
    case "tunnel": {
      if (code >= 200 && code < 500) {
        out.status = "operational";
        out.detail = `오리진 응답 (${code})`;
      } else {
        out.detail = `비정상 응답 (${code})`;
      }
      break;
    }
    case "health": {
      if (code === 200) {
        try {
          const j = await res.json();
          if (j.status === "ok") {
            out.status = "operational";
            out.meta.model = j.model || null;
            out.detail = `FastAPI 정상${j.model ? ` (${j.model})` : ""}`;
          } else {
            out.detail = "health status가 ok가 아님";
          }
        } catch (_) {
          out.detail = "health JSON 파싱 실패";
        }
      } else {
        out.detail = `비정상 응답 (${code})`;
      }
      break;
    }
  }
}

function buildPayload(results, checkedAt, windowStart, windowEnd) {
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));

  const groups = GROUPS.map((g) => {
    const endpoints = results.filter((r) => r.group === g.id);
    let status;
    let label;

    if (g.id === "menu") {
      const w = byId["menu-web"];
      const a = byId["menu-api"];
      if (w.status !== "operational") {
        status = "outage";
        label = "접속 불가";
      } else if (a.status !== "operational") {
        status = "degraded";
        label = "웹 정상 / API 폴백";
      } else {
        status = "operational";
        label = "정상 가동";
      }
    } else if (g.id === "aistudy") {
      const i = byId["aistudy-iap"];
      const t = byId["stream-tunnel"];
      if (i.status !== "operational") {
        status = "outage";
        label = "Edge 장애";
      } else if (t.status === "operational") {
        status = "operational";
        label = "정상 가동";
      } else if (t.status === "process_down") {
        status = "process_down";
        label = "대기 · 프로세스 꺼짐";
      } else if (t.status === "host_offline") {
        status = "host_offline";
        label = "대기 · 호스트 오프라인";
      } else {
        status = "outage";
        label = "오리진 장애";
      }
    } else {
      const active = endpoints.filter((e) => e.status === "operational").length;
      const total = endpoints.length;
      if (active > 0) {
        status = "operational";
        label = `정상 가동 (${active}/${total} Active)`;
      } else if (
        endpoints.every((e) => e.status === "host_offline" || e.status === "process_down")
      ) {
        status = "host_offline";
        label = `오프라인 (0/${total})`;
      } else {
        status = "outage";
        label = `장애 (0/${total})`;
      }
    }

    return { ...g, status, status_label: label, endpoints };
  });

  const worst = Math.max(...groups.map((g) => STATUS_SEVERITY[g.status] ?? 2));
  const overall_status =
    worst === 0 ? "operational" : worst === 1 ? "degraded" : "outage";
  const overall_label =
    worst === 0
      ? "All Systems Operational"
      : worst === 1
      ? "Partial Standby / Degraded"
      : "Service Disruption";

  return {
    timestamp: new Date(checkedAt).toISOString(),
    interval_seconds: 60,
    retention_days: 7,
    bucket_count: BUCKET_COUNT,
    bucket_hours: 3,
    window_start: windowStart,
    window_end: windowEnd,
    overall_status,
    overall_label,
    maintenance: null, // Reserved slot for future admin maintenance notices
    groups,
  };
}

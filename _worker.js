/**
 * status.kjhmatt.com - Cloudflare Pages Advanced Worker
 * GET /api/status[?deep=1][&refresh=1]  -> probes 6 endpoints in parallel
 * Everything else -> static assets (env.ASSETS)
 */

const TIMEOUT_MS = 4500;
const CACHE_TTL = 15;
const UA = "KJHMatt-Status-Monitor/1.0";

const PROBES = [
  { id: "menu-web", group: "menu", name: "Web Frontend", domain: "menu.kjhmatt.com",
    url: "https://menu.kjhmatt.com/", kind: "web" },
  { id: "menu-api", group: "menu", name: "Kakao Recommend API", domain: "menu.kjhmatt.com/api/recommend",
    url: "https://menu.kjhmatt.com/api/recommend", kind: "api" },
  { id: "aistudy-iap", group: "aistudy", name: "Edge IAP (Google OAuth)", domain: "aistudy.kjhmatt.com",
    url: "https://aistudy.kjhmatt.com/login", kind: "web" },
  { id: "stream-tunnel", group: "aistudy", name: "Streaming Origin (:1755)", domain: "stream-tunnel.kjhmatt.com",
    url: "https://stream-tunnel.kjhmatt.com/", kind: "tunnel" },
  { id: "kingogpt-win", group: "kingogpt", name: "Windows Host Node (:8000)", domain: "kingogpt.kjhmatt.com",
    url: "https://kingogpt.kjhmatt.com/health", kind: "health" },
  { id: "mkingogpt-mac", group: "kingogpt", name: "M1 MacBook Air Node (:8000)", domain: "mkingogpt.kjhmatt.com",
    url: "https://mkingogpt.kjhmatt.com/health", kind: "health" },
];

const GROUPS = [
  { id: "menu", title: "메뉴랜덤 (Food Picker)", primary_url: "https://menu.kjhmatt.com" },
  { id: "aistudy", title: "AI Study (Moonlight Web Stream)", primary_url: "https://aistudy.kjhmatt.com" },
  { id: "kingogpt", title: "KingoGPT v2 API Gateway", primary_url: "https://kingogpt.kjhmatt.com" },
];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/status") return handleStatus(request, url, ctx);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not Found", { status: 404 });
  },
};

async function handleStatus(request, url, ctx) {
  const deep = url.searchParams.get("deep") === "1";
  const refresh = url.searchParams.get("refresh") === "1";
  const headers = {
    "Content-Type": "application/json; charset=UTF-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  };
  const cacheable = !deep && !refresh;
  const cacheKey = new Request(new URL("/api/status?cache=1", url.origin).toString());
  if (cacheable) {
    const hit = await caches.default.match(cacheKey);
    if (hit) {
      const data = await hit.json();
      data.cached = true;
      return new Response(JSON.stringify(data), { headers });
    }
  }

  const results = await Promise.all(PROBES.map((p) => runProbe(p, deep)));
  const payload = buildPayload(results);
  payload.deep = deep;

  if (cacheable) {
    const toCache = new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${CACHE_TTL}` },
    });
    ctx.waitUntil(caches.default.put(cacheKey, toCache));
  }
  return new Response(JSON.stringify(payload), { headers });
}

async function runProbe(p, deep) {
  let method = "GET";
  let target = p.url;
  if (p.id === "menu-api") {
    if (deep) target += "?lat=37.29595&lng=126.97415&radius=1500";
    else method = "OPTIONS";
  }
  const started = Date.now();
  const out = {
    id: p.id, group: p.group, name: p.name, domain: p.domain, url: p.url,
    status: "outage", http_code: 0, latency_ms: 0, detail: "", meta: {},
  };
  try {
    const res = await fetch(target, {
      method,
      redirect: "manual",
      headers: { "User-Agent": UA, Accept: "application/json, text/html" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    out.latency_ms = Date.now() - started;
    out.http_code = res.status || 302; // opaqueredirect -> status 0
    if (res.type === "opaqueredirect") out.http_code = 302;
    await classify(p, res, out, deep, method);
  } catch (err) {
    out.latency_ms = Date.now() - started;
    out.status = "outage";
    out.detail = err && err.name === "TimeoutError" ? `응답 시간 초과 (${TIMEOUT_MS}ms)` : `연결 실패: ${err.message}`;
  }
  return out;
}

async function classify(p, res, out, deep, method) {
  const code = out.http_code;
  if (code === 530) {
    out.status = "host_offline";
    out.detail = "호스트 PC 오프라인 또는 cloudflared 터널 종료 (530)";
    return;
  }
  if (code === 502 || code === 503 || code === 504) {
    if (p.kind === "tunnel" || p.kind === "health") {
      out.status = "process_down";
      out.detail = "호스트는 켜져 있으나 서버 프로세스가 꺼져 있습니다 (" + code + ")";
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
        out.detail = code === 200 ? "정상 (200 OK)" : "정상 (302 리다이렉트)";
      } else out.detail = `비정상 응답 (${code})`;
      break;
    }
    case "api": {
      if (method === "OPTIONS") {
        if (code === 204 || code === 200) { out.status = "operational"; out.detail = `Function 라우팅 정상 (${code})`; }
        else out.detail = `/api/recommend 응답 이상 (${code})`;
      } else {
        if (code === 200) {
          let name = null;
          try { name = (await res.json()).name; } catch (_) {}
          if (name) { out.status = "operational"; out.detail = `카카오 API 정상 (샘플: ${name})`; }
          else out.detail = "200이지만 추천 결과 없음";
        } else if (code === 500) out.detail = "KAKAO_REST_API_KEY 미설정/오류 (500)";
        else out.detail = `카카오 API 응답 이상 (${code})`;
      }
      break;
    }
    case "tunnel": {
      if (code >= 200 && code < 500) { out.status = "operational"; out.detail = `web-server.exe 응답 (${code})`; }
      else out.detail = `비정상 응답 (${code})`;
      break;
    }
    case "health": {
      if (code === 200) {
        try {
          const j = await res.json();
          if (j.status === "ok") {
            out.status = "operational";
            out.meta.model = j.model || null;
            out.detail = `FastAPI 게이트웨이 정상${j.model ? " (기본 모델: " + j.model + ")" : ""}`;
          } else out.detail = "health 응답 status가 ok가 아님";
        } catch (_) { out.detail = "health JSON 파싱 실패"; }
      } else out.detail = `비정상 응답 (${code})`;
      break;
    }
  }
}

function buildPayload(results) {
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  const groups = GROUPS.map((g) => {
    const endpoints = results.filter((r) => r.group === g.id);
    let status, label;
    if (g.id === "menu") {
      const w = byId["menu-web"], a = byId["menu-api"];
      if (w.status !== "operational") { status = "outage"; label = "접속 불가"; }
      else if (a.status !== "operational") { status = "degraded"; label = "웹 정상 / 추천 API 폴백 모드"; }
      else { status = "operational"; label = "정상 가동"; }
    } else if (g.id === "aistudy") {
      const i = byId["aistudy-iap"], t = byId["stream-tunnel"];
      if (i.status !== "operational") { status = "outage"; label = "Edge Worker 장애"; }
      else if (t.status === "operational") { status = "operational"; label = "스트리밍 가능"; }
      else if (t.status === "process_down") { status = "process_down"; label = "대기: web-server.exe 꺼짐"; }
      else if (t.status === "host_offline") { status = "host_offline"; label = "대기: 호스트 PC 꺼짐"; }
      else { status = "outage"; label = "스트리밍 서버 장애"; }
    } else {
      const active = endpoints.filter((e) => e.status === "operational").length;
      const total = endpoints.length;
      if (active === total) { status = "operational"; label = `정상 가동 (${active}/${total} Nodes Active)`; }
      else if (active > 0) { status = "operational"; label = `정상 가동 (${active}/${total} Nodes Active)`; }
      else if (endpoints.every((e) => e.status === "host_offline" || e.status === "process_down")) {
        status = "host_offline"; label = `모든 노드 오프라인 (0/${total})`;
      } else { status = "outage"; label = `장애 (0/${total} Nodes Active)`; }
    }
    return { ...g, status, status_label: label, endpoints };
  });

  const rank = { operational: 0, degraded: 1, process_down: 1, host_offline: 1, outage: 2 };
  const worst = Math.max(...groups.map((g) => rank[g.status] ?? 2));
  const overall_status = worst === 0 ? "operational" : worst === 1 ? "degraded" : "outage";
  const overall_label =
    worst === 0 ? "모든 서비스 정상 가동 중"
    : worst === 1 ? "일부 서비스 대기/제한 상태"
    : "일부 서비스 장애 발생";

  return {
    timestamp: new Date().toISOString(),
    cached: false,
    overall_status,
    overall_label,
    groups,
  };
}

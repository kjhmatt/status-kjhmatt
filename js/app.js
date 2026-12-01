(() => {
  const REFRESH_SEC = 30;
  const HIST_KEY = "status_kjhmatt_history_v1";
  const HIST_MAX = 60;
  const $ = (id) => document.getElementById(id);
  let remaining = REFRESH_SEC;
  let loading = false;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const loadHist = () => { try { return JSON.parse(localStorage.getItem(HIST_KEY)) || {}; } catch { return {}; } };
  const saveHist = (h) => { try { localStorage.setItem(HIST_KEY, JSON.stringify(h)); } catch {} };

  function pushHist(groups) {
    const h = loadHist();
    for (const g of groups) for (const e of g.endpoints) {
      const arr = (h[e.id] = h[e.id] || []);
      arr.push({ s: e.status, l: e.latency_ms });
      if (arr.length > HIST_MAX) arr.splice(0, arr.length - HIST_MAX);
    }
    saveHist(h);
    return h;
  }

  function kst(iso) {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, "0");
    const k = new Date(d.getTime() + 9 * 3600 * 1000);
    return `${k.getUTCFullYear()}-${p(k.getUTCMonth() + 1)}-${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}:${p(k.getUTCSeconds())} KST`;
  }

  function avgLatency(arr) {
    const v = (arr || []).filter((x) => x.s === "operational").map((x) => x.l);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  }

  function render(data, hist) {
    $("banner").dataset.status = data.overall_status;
    $("overall-label").textContent = data.overall_label;
    $("updated").textContent = `${kst(data.timestamp)}${data.cached ? " · cached" : ""}${data.deep ? " · deep" : ""}`;
    $("groups").innerHTML = data.groups.map((g) => {
      const eps = g.endpoints.map((e) => {
        const arr = hist[e.id] || [];
        const avg = avgLatency(arr);
        const bars = arr.map((x) => `<i data-s="${esc(x.s)}"></i>`).join("");
        return `<div class="ep">
          <span class="dot" data-status="${esc(e.status)}"></span>
          <div>
            <div class="ep-name">${esc(e.name)}${e.meta && e.meta.model ? `<span class="model">${esc(e.meta.model)}</span>` : ""}</div>
            <div class="ep-domain">${esc(e.domain)}</div>
            <div class="ep-detail">${esc(e.detail)}</div>
          </div>
          <div class="ep-right"><div class="code">${e.http_code || "—"}</div><div>${e.latency_ms} ms${avg ? ` · avg ${avg}` : ""}</div></div>
          <div class="hist">${bars}</div>
        </div>`;
      }).join("");
      return `<article class="group">
        <div class="group-head">
          <div class="group-title"><a href="${esc(g.primary_url)}" target="_blank" rel="noopener">${esc(g.title)}</a></div>
          <span class="badge" data-status="${esc(g.status)}">${esc(g.status_label)}</span>
        </div>${eps}</article>`;
    }).join("");
  }

  async function load(opts = {}) {
    if (loading) return;
    loading = true;
    const btns = [$("btn-refresh"), $("btn-deep")];
    btns.forEach((b) => (b.disabled = true));
    try {
      const qs = new URLSearchParams();
      if (opts.refresh) qs.set("refresh", "1");
      if (opts.deep) { qs.set("deep", "1"); qs.set("refresh", "1"); }
      const res = await fetch("/api/status" + (qs.toString() ? "?" + qs : ""), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      render(data, pushHist(data.groups));
    } catch (err) {
      $("banner").dataset.status = "outage";
      $("overall-label").textContent = "상태 API에 연결할 수 없습니다";
      $("updated").textContent = String(err.message || err);
    } finally {
      loading = false;
      btns.forEach((b) => (b.disabled = false));
      remaining = REFRESH_SEC;
    }
  }

  $("btn-refresh").addEventListener("click", () => load({ refresh: true }));
  $("btn-deep").addEventListener("click", () => load({ deep: true }));
  setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) load();
    $("countdown").textContent = Math.max(remaining, 0);
  }, 1000);
  load();
})();

(() => {
  const POLL_MS = 60 * 1000; // 1 minute
  const $ = (id) => document.getElementById(id);
  const tooltip = $("bar-tooltip");

  const STATUS_TEXT = {
    operational: "Operational",
    degraded: "Degraded",
    process_down: "Process Off (502)",
    host_offline: "Host Offline (530)",
    outage: "Outage",
    empty: "No Data",
  };

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );

  function fmtKstFull(msOrIso) {
    const d = new Date(msOrIso);
    const k = new Date(d.getTime() + 9 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return `${k.getUTCFullYear()}-${p(k.getUTCMonth() + 1)}-${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}:${p(k.getUTCSeconds())} KST`;
  }

  function fmtKstRange(startMs, endMs) {
    const ks = new Date(startMs + 9 * 3600 * 1000);
    const ke = new Date(endMs + 9 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, "0");
    const date = `${p(ks.getUTCMonth() + 1)}/${p(ks.getUTCDate())}`;
    const t1 = `${p(ks.getUTCHours())}:00`;
    const t2 = `${p(ke.getUTCHours())}:00`;
    return `${date} ${t1}–${t2} KST`;
  }

  function updateFavicon(overallStatus) {
    const color =
      overallStatus === "operational"
        ? "#22c55e"
        : overallStatus === "outage"
        ? "#ef4444"
        : "#f59e0b";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="#09090b" stroke="#27272a" stroke-width="1.5"/><path d="M5.5 16.5H10.5L13 10.5L16.5 22L19.5 14L21.5 16.5H26.5" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const link = document.querySelector('link[rel="icon"]');
    if (link) {
      link.href = "data:image/svg+xml," + encodeURIComponent(svg);
    }
  }

  function render(data) {
    $("summary-card").dataset.status = data.overall_status;
    $("overall-label").textContent = data.overall_label;
    $("updated").textContent = `Last checked ${fmtKstFull(data.timestamp)}`;
    updateFavicon(data.overall_status);

    $("groups").innerHTML = data.groups
      .map((g) => {
        const endpointsHtml = g.endpoints
          .map((e) => {
            const barsHtml = (e.bars || [])
              .map(
                (b) =>
                  `<i class="bar" data-s="${esc(b.status)}" data-start="${b.start}" data-end="${b.end}" data-total="${b.total}" data-ok="${b.ok}" data-lat="${b.avg_latency_ms ?? ""}"></i>`
              )
              .join("");

            const uptimeLabel =
              e.uptime_7d_pct != null ? `${e.uptime_7d_pct}% uptime` : "Collecting";

            return `<div class="endpoint">
              <div class="ep-top">
                <div class="ep-info">
                  <span class="status-dot" data-status="${esc(e.status)}"></span>
                  <div>
                    <div class="ep-title-row">
                      <span class="ep-name">${esc(e.name)}</span>
                      ${e.meta && e.meta.model ? `<span class="model-tag">${esc(e.meta.model)}</span>` : ""}
                    </div>
                    <div class="ep-sub">${esc(e.domain)} · ${esc(e.detail)}</div>
                  </div>
                </div>
                <div class="ep-stats">
                  <div class="ep-code">${e.http_code || "—"}</div>
                  <div class="ep-latency">${e.latency_ms} ms</div>
                </div>
              </div>
              <div class="bars" role="img" aria-label="7 day uptime history for ${esc(e.name)}">${barsHtml}</div>
              <div class="bars-meta">
                <span>7 days ago</span>
                <span class="bars-uptime">${esc(uptimeLabel)}</span>
                <span>Now</span>
              </div>
            </div>`;
          })
          .join("");

        return `<article class="card group-card">
          <div class="group-header">
            <h2 class="group-title">
              <a href="${esc(g.primary_url)}" target="_blank" rel="noopener">${esc(g.title)}</a>
            </h2>
            <span class="badge" data-status="${esc(g.status)}">${esc(g.status_label)}</span>
          </div>
          <div>${endpointsHtml}</div>
        </article>`;
      })
      .join("");
  }

  function showTooltip(bar, clientX, clientY) {
    const start = Number(bar.dataset.start);
    const end = Number(bar.dataset.end);
    const status = bar.dataset.s;
    const total = Number(bar.dataset.total || 0);
    const ok = Number(bar.dataset.ok || 0);
    const lat = bar.dataset.lat;

    const lines = [
      `<div class="tooltip-time">${esc(fmtKstRange(start, end))}</div>`,
      `<div class="tooltip-status">${esc(STATUS_TEXT[status] || status)}</div>`,
    ];
    if (total > 0) {
      lines.push(`<div>Checks: ${ok}/${total} ok${lat ? ` · ${lat} ms` : ""}</div>`);
    }
    tooltip.innerHTML = lines.join("");
    tooltip.hidden = false;

    const rect = tooltip.getBoundingClientRect();
    const x = Math.min(Math.max(12, clientX - rect.width / 2), window.innerWidth - rect.width - 12);
    const y = Math.max(12, clientY - rect.height - 14);
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  }

  document.addEventListener("pointerover", (ev) => {
    const bar = ev.target.closest(".bar");
    if (bar) showTooltip(bar, ev.clientX, ev.clientY);
  });

  document.addEventListener("pointermove", (ev) => {
    const bar = ev.target.closest(".bar");
    if (bar && !tooltip.hidden) showTooltip(bar, ev.clientX, ev.clientY);
  });

  document.addEventListener("pointerout", (ev) => {
    if (ev.target.closest(".bar")) tooltip.hidden = true;
  });

  async function load() {
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      render(data);
    } catch (err) {
      $("summary-card").dataset.status = "outage";
      $("overall-label").textContent = "Unable to load status";
      $("updated").textContent = String(err.message || err);
    }
  }

  load();
  setInterval(load, POLL_MS);
})();

(() => {
  const LIVE_STORAGE_KEY = "ssw_live_cache_v1";
  const INSTALL_DISMISS_KEY = "ssw_install_dismissed_v1";

  const PANEL_META = {
    ural: {
      divId: "plot-ural",
      label: "Ural 500 hPa",
      unit: "m",
      yrange: [-220, 320],
      refLines: [{ y: 0, color: "#94a3b8", dash: "solid", width: 1 }],
      fmt: (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${Math.round(v)} m`),
    },
    ehf: {
      divId: "plot-ehf",
      label: "100 hPa EHF",
      unit: "K·m/s",
      yrange: [-15, 75],
      refLines: [
        { y: 0, color: "#94a3b8", dash: "solid", width: 1 },
        { y: 20, color: "#d97706", dash: "dash", width: 1.3 },
      ],
      fmt: (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)} K·m/s`),
    },
    u10: {
      divId: "plot-u10",
      label: "10 hPa Wind",
      unit: "m/s",
      yrange: [-30, 55],
      refLines: [{ y: 0, color: "#dc2626", dash: "dash", width: 1.5 }],
      fmt: (v) => (v == null ? "—" : `${v.toFixed(1)} m/s`),
    },
    cet: {
      divId: "plot-cet",
      label: "UK Temp",
      unit: "°C",
      yrange: [-8.5, 5.5],
      refLines: [{ y: 0, color: "#94a3b8", dash: "solid", width: 1 }],
      coldWindow: true,
      fmt: (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)} °C`),
    },
  };

  const state = {
    baseline: null,
    live: null,
    visible: { "2018": true, "2019": true, live: true, fcst: true },
    viewMode: "all", // "all" | "focus"
    focusPanel: "ural",
    maxDay: 45,
    selectedDay: null,
    playTimer: null,
    deferredInstallPrompt: null,
    lastRefreshClick: 0,
  };

  const isDark = () => window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;

  function themeColors() {
    if (isDark()) {
      return {
        bg: "#111827",
        grid: "#1f2937",
        font: "#cbd5e1",
        c2018: "#f87171",
        c2019: "#fb923c",
        clive: "#f8fafc",
        day0: "#ef4444",
        selLine: "#38bdf8",
        coldBand: "rgba(56, 189, 248, 0.10)",
      };
    }
    return {
      bg: "#ffffff",
      grid: "#e2e8f0",
      font: "#334155",
      c2018: "#dc2626",
      c2019: "#ea580c",
      clive: "#0f172a",
      day0: "#dc2626",
      selLine: "#0284c7",
      coldBand: "rgba(59, 130, 246, 0.08)",
    };
  }

  function showToast(msg, isWarn = false, ms = 3600) {
    const bar = document.getElementById("toast-bar");
    bar.textContent = msg;
    bar.classList.toggle("warn", isWarn);
    bar.classList.remove("hidden");
    clearTimeout(bar._t);
    if (ms > 0) {
      bar._t = setTimeout(() => bar.classList.add("hidden"), ms);
    }
  }

  function fmtShortDate(isoStr) {
    if (!isoStr) return "—";
    const d = new Date(isoStr + "T00:00:00Z");
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
  }

  function fmtUtcStamp(isoUtc) {
    if (!isoUtc) return "—";
    const d = new Date(isoUtc);
    const dd = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    return `${dd} ${hh}:${mm} UTC`;
  }

  function addDaysIso(anchorIso, relDay) {
    const d = new Date(anchorIso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + relDay);
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
  }

  function updateHeaderAndSignals() {
    if (!state.live) return;
    const m = state.live.meta;
    const s = state.live.summary || {};

    document.getElementById("meta-line").textContent =
      `ECMWF 0.25° (${fmtUtcStamp(m.generated_utc)}) · HadCET to ${fmtShortDate(m.hadcet_latest_date)}`;
    document.getElementById("live-pill-lbl").textContent = `Live ${m.season_label}`;
    document.getElementById("sources-meta").textContent =
      `Anchor ${m.anchor_date} · Forecast to ${m.forecast_end_date} · HadCET to ${m.hadcet_latest_date} · Feed generated ${fmtUtcStamp(m.generated_utc)}.`;

    const uralCls = (s.ural_fcst_max ?? 0) >= 120 ? "sig-hot" : (s.ural_fcst_max ?? 0) >= 50 ? "sig-warm" : "sig-ok";
    const uralNote = (s.ural_fcst_max ?? 0) >= 120 ? "Strong ridge" : (s.ural_fcst_max ?? 0) >= 50 ? "Ridge building" : "Neutral";

    const ehfCls = (s.ehf_fcst_max ?? 0) >= 20 ? "sig-hot" : (s.ehf_fcst_max ?? 0) >= 10 ? "sig-warm" : "sig-ok";
    const ehfNote = (s.ehf_fcst_max ?? 0) >= 20 ? "Wave pulse active" : (s.ehf_fcst_max ?? 0) >= 10 ? "Moderate flux" : "Quiet";

    const u10Cls = (s.u10_fcst_min ?? 99) <= 0 ? "sig-hot" : (s.u10_fcst_min ?? 99) <= 15 ? "sig-warm" : "sig-ok";
    const u10Note = (s.u10_fcst_min ?? 99) <= 0 ? "SSW reversal!" : (s.u10_fcst_min ?? 99) <= 15 ? "Weakening" : "Strong westerly";

    const cetCls = (s.cet_fcst_min ?? 99) <= -2 ? "sig-cold" : "sig-ok";
    const cetNote = (s.cet_fcst_min ?? 99) <= -2 ? "Cold spell fcst" : "Near/above avg";

    const strip = document.getElementById("signal-strip");
    strip.innerHTML = `
      <div class="sig-chip ${uralCls}">
        <span class="sig-k">Ural 500 hPa</span>
        <span class="sig-v">${s.ural_today != null ? (s.ural_today >= 0 ? "+" : "") + Math.round(s.ural_today) : "—"} → ${s.ural_fcst_max != null ? (s.ural_fcst_max >= 0 ? "+" : "") + Math.round(s.ural_fcst_max) : "—"} m</span>
        <span class="sig-note">${uralNote}</span>
      </div>
      <div class="sig-chip ${ehfCls}">
        <span class="sig-k">100 hPa EHF</span>
        <span class="sig-v">${s.ehf_today != null ? s.ehf_today.toFixed(1) : "—"} (pk ${s.ehf_fcst_max != null ? s.ehf_fcst_max.toFixed(1) : "—"})</span>
        <span class="sig-note">${ehfNote}</span>
      </div>
      <div class="sig-chip ${u10Cls}">
        <span class="sig-k">10 hPa Wind</span>
        <span class="sig-v">${s.u10_today != null ? s.u10_today.toFixed(1) : "—"} → ${s.u10_fcst_min != null ? s.u10_fcst_min.toFixed(1) : "—"} m/s</span>
        <span class="sig-note">${u10Note}</span>
      </div>
      <div class="sig-chip ${cetCls}">
        <span class="sig-k">UK Temp</span>
        <span class="sig-v">${s.cet_latest != null ? (s.cet_latest >= 0 ? "+" : "") + s.cet_latest.toFixed(1) : "—"} → ${s.cet_fcst_min != null ? (s.cet_fcst_min >= 0 ? "+" : "") + s.cet_fcst_min.toFixed(1) : "—"} °C</span>
        <span class="sig-note">${cetNote}</span>
      </div>
    `;
  }

  function renderReadout() {
    const box = document.getElementById("readout-bar");
    if (state.selectedDay === null || !state.baseline || !state.live) {
      box.innerHTML = `<span class="readout-hint">Tap any chart to inspect values across all 4 panels (Day 0 = SSW onset / Today).</span>`;
      return;
    }
    const idx = state.baseline.rel_days.indexOf(state.selectedDay);
    if (idx === -1) return;

    const dayStr = state.selectedDay === 0 ? "Day 0 (Today / SSW Onset)" : `Day ${state.selectedDay > 0 ? "+" : ""}${state.selectedDay}`;
    const calStr =
      state.selectedDay >= -20 && state.selectedDay <= 10
        ? ` · Live date: ${addDaysIso(state.live.meta.anchor_date, state.selectedDay)}`
        : "";

    const rows = ["ural", "ehf", "u10", "cet"].map((key) => {
      const pm = PANEL_META[key];
      const v18 = state.baseline.events["2018-02-12"][key][idx];
      const v19 = state.baseline.events["2019-01-02"][key][idx];
      const obs = state.live.series[key].obs[idx];
      const fcst = state.live.series[key].fcst[idx];
      const liveVal = obs != null ? pm.fmt(obs) : fcst != null ? `${pm.fmt(fcst)} (fcst)` : "—";
      return `<div><b>${pm.label}:</b> 18: ${pm.fmt(v18)} · 19: ${pm.fmt(v19)} · <b>Live: ${liveVal}</b></div>`;
    });

    box.innerHTML = `
      <span class="readout-title">${dayStr}${calStr}</span>
      <div class="readout-grid">${rows.join("")}</div>
    `;
  }

  function buildPanelTraces(key) {
    const tc = themeColors();
    const xAll = state.baseline.rel_days;
    const cutIdx = xAll.indexOf(state.maxDay) + 1;
    const x = xAll.slice(0, cutIdx);
    const traces = [];

    if (state.visible["2018"]) {
      traces.push({
        x,
        y: state.baseline.events["2018-02-12"][key].slice(0, cutIdx),
        mode: "lines",
        name: "Feb 2018",
        line: { color: tc.c2018, width: 2.2 },
        hoverinfo: "none",
      });
    }
    if (state.visible["2019"]) {
      traces.push({
        x,
        y: state.baseline.events["2019-01-02"][key].slice(0, cutIdx),
        mode: "lines",
        name: "Jan 2019",
        line: { color: tc.c2019, width: 2.0 },
        hoverinfo: "none",
      });
    }
    if (state.visible.live && state.live) {
      traces.push({
        x,
        y: state.live.series[key].obs.slice(0, cutIdx),
        mode: "lines+markers",
        name: "Live Obs",
        line: { color: tc.clive, width: 3.1 },
        marker: { size: 3.5, color: tc.clive },
        hoverinfo: "none",
      });
    }
    if (state.visible.fcst && state.live) {
      traces.push({
        x,
        y: state.live.series[key].fcst.slice(0, cutIdx),
        mode: "lines",
        name: "10d Fcst",
        line: { color: tc.clive, width: 2.6, dash: "dot" },
        hoverinfo: "none",
      });
    }
    return traces;
  }

  function buildPanelLayout(key) {
    const pm = PANEL_META[key];
    const tc = themeColors();
    const shapes = [
      {
        type: "line",
        x0: 0, x1: 0, y0: pm.yrange[0], y1: pm.yrange[1],
        line: { color: tc.day0, width: 1.5, dash: "dot" },
      },
    ];

    for (const rl of pm.refLines) {
      shapes.push({
        type: "line",
        x0: -20, x1: 45, y0: rl.y, y1: rl.y,
        line: { color: rl.color, width: rl.width, dash: rl.dash },
      });
    }

    if (pm.coldWindow) {
      shapes.push({
        type: "rect",
        x0: 10, x1: 25, y0: pm.yrange[0], y1: pm.yrange[1],
        fillcolor: tc.coldBand,
        line: { width: 0 },
        layer: "below",
      });
    }

    if (state.selectedDay !== null) {
      shapes.push({
        type: "line",
        x0: state.selectedDay, x1: state.selectedDay,
        y0: pm.yrange[0], y1: pm.yrange[1],
        line: { color: tc.selLine, width: 1.6 },
      });
    }

    const showXTitle = state.viewMode === "focus" || key === "cet";
    return {
      paper_bgcolor: tc.bg,
      plot_bgcolor: tc.bg,
      font: { color: tc.font, size: 11, family: "system-ui, sans-serif" },
      showlegend: false,
      dragmode: false,
      hovermode: "x",
      margin: { l: 38, r: 10, t: 6, b: showXTitle ? 34 : 22 },
      xaxis: {
        range: [-20, 45],
        dtick: 10,
        fixedrange: true,
        gridcolor: tc.grid,
        zeroline: false,
        title: showXTitle ? { text: "Days Relative to SSW Onset (Day 0 = Today)", font: { size: 10 } } : undefined,
      },
      yaxis: {
        range: pm.yrange,
        fixedrange: true,
        gridcolor: tc.grid,
        zeroline: false,
      },
      shapes,
    };
  }

  function renderCharts() {
    if (!state.baseline || !window.Plotly) return;
    const config = {
      responsive: true,
      displayModeBar: false,
      scrollZoom: false,
      doubleClick: false,
      showTips: false,
    };

    const stack = document.getElementById("charts-stack");
    stack.classList.toggle("focus-mode", state.viewMode === "focus");

    document.querySelectorAll(".chart-card").forEach((card) => {
      const key = card.dataset.panel;
      const isVisible = state.viewMode === "all" || key === state.focusPanel;
      card.classList.toggle("hidden", !isVisible);
      if (!isVisible) return;

      const el = document.getElementById(PANEL_META[key].divId);
      Plotly.react(el, buildPanelTraces(key), buildPanelLayout(key), config);

      if (!el._clickWired) {
        el.on("plotly_click", (ev) => {
          if (ev && ev.points && ev.points.length) {
            state.selectedDay = Math.round(ev.points[0].x);
            renderReadout();
            renderCharts();
          }
        });
        el._clickWired = true;
      }
    });
  }

  async function fetchLiveData(isManual = false) {
    const btn = document.getElementById("btn-refresh");
    const lbl = document.getElementById("refresh-label");
    const now = Date.now();
    if (isManual && now - state.lastRefreshClick < 3000) return;
    state.lastRefreshClick = now;

    btn.disabled = true;
    btn.classList.add("spinning");
    lbl.textContent = "Checking…";

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const prevStamp = state.live?.meta?.generated_utc || null;

    try {
      const resp = await fetch(`./data/live_data.json?t=${Date.now()}`, {
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const fresh = await resp.json();
      state.live = fresh;
      try {
        localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(fresh));
      } catch (_) {}

      updateHeaderAndSignals();
      renderCharts();
      renderReadout();

      if (isManual) {
        const stamp = fmtUtcStamp(fresh.meta.generated_utc);
        if (prevStamp && prevStamp === fresh.meta.generated_utc) {
          showToast(`Already on latest ECMWF run (${stamp}). New runs post every 6h.`);
        } else {
          showToast(`Updated to latest ECMWF run (${stamp}).`);
        }
      }
    } catch (err) {
      if (state.live) {
        showToast("Offline or unreachable — showing cached snapshot.", true, 4500);
      } else {
        showToast("Could not load live data. Check connection and tap Update.", true, 6000);
      }
    } finally {
      clearTimeout(timer);
      btn.disabled = false;
      btn.classList.remove("spinning");
      lbl.textContent = "Update";
    }
  }

  function wireUI() {
    // Bottom tabs
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === target));
        if (target === "tab-tracker") {
          setTimeout(renderCharts, 30);
        }
      });
    });

    // Series toggles
    document.querySelectorAll(".pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const key = pill.dataset.series;
        state.visible[key] = !state.visible[key];
        pill.classList.toggle("active", state.visible[key]);
        renderCharts();
      });
    });

    // All 4 vs Focus switch
    const btnAll = document.getElementById("mode-all");
    const btnFocus = document.getElementById("mode-focus");
    const focusTabs = document.getElementById("focus-tabs");

    btnAll.addEventListener("click", () => {
      state.viewMode = "all";
      btnAll.classList.add("active");
      btnFocus.classList.remove("active");
      focusTabs.classList.add("hidden");
      renderCharts();
    });

    btnFocus.addEventListener("click", () => {
      state.viewMode = "focus";
      btnFocus.classList.add("active");
      btnAll.classList.remove("active");
      focusTabs.classList.remove("hidden");
      renderCharts();
    });

    document.querySelectorAll(".focus-pill").forEach((fp) => {
      fp.addEventListener("click", () => {
        state.focusPanel = fp.dataset.panel;
        document.querySelectorAll(".focus-pill").forEach((b) => b.classList.toggle("active", b === fp));
        renderCharts();
      });
    });

    // Update Data button
    document.getElementById("btn-refresh").addEventListener("click", () => fetchLiveData(true));

    // Optional Timeline Scrubber
    const slider = document.getElementById("day-slider");
    const sliderOut = document.getElementById("slider-readout");
    const btnPlay = document.getElementById("btn-play");

    function setScrubDay(d) {
      state.maxDay = d;
      slider.value = d;
      sliderOut.textContent = d === 0 ? "Day 0" : `Day ${d > 0 ? "+" : ""}${d}`;
      renderCharts();
    }

    slider.addEventListener("input", () => {
      if (state.playTimer) {
        clearInterval(state.playTimer);
        state.playTimer = null;
        btnPlay.textContent = "▶ Play";
      }
      setScrubDay(parseInt(slider.value, 10));
    });

    btnPlay.addEventListener("click", () => {
      if (state.playTimer) {
        clearInterval(state.playTimer);
        state.playTimer = null;
        btnPlay.textContent = "▶ Play";
        return;
      }
      if (state.maxDay >= 45) setScrubDay(-18);
      btnPlay.textContent = "⏸ Pause";
      state.playTimer = setInterval(() => {
        if (state.maxDay >= 45) {
          clearInterval(state.playTimer);
          state.playTimer = null;
          btnPlay.textContent = "▶ Play";
          return;
        }
        setScrubDay(Math.min(45, state.maxDay + 2));
      }, 170);
    });

    // Android install banner & Chrome WebAPK prompt
    const banner = document.getElementById("install-banner");
    const btnInstall = document.getElementById("btn-install-pwa");
    const btnDismiss = document.getElementById("btn-dismiss-install");
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    const dismissed = localStorage.getItem(INSTALL_DISMISS_KEY) === "1";

    if (!isStandalone && !dismissed && /Android/i.test(navigator.userAgent)) {
      banner.classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      if (!isStandalone) {
        document.getElementById("install-text").textContent = "Install SSW Tracker as an Android app:";
        btnInstall.classList.remove("hidden");
        banner.classList.remove("hidden");
      }
    });

    btnInstall.addEventListener("click", async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      banner.classList.add("hidden");
    });

    btnDismiss.addEventListener("click", () => {
      banner.classList.add("hidden");
      try { localStorage.setItem(INSTALL_DISMISS_KEY, "1"); } catch (_) {}
    });

    // Re-render on theme change or orientation change
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderCharts);
    let resizeT;
    window.addEventListener("resize", () => {
      clearTimeout(resizeT);
      resizeT = setTimeout(renderCharts, 140);
    });
  }

  async function init() {
    wireUI();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    // 1. Load static historical baseline (2018 & 2019)
    const baseResp = await fetch("./data/baseline.json");
    state.baseline = await baseResp.json();

    // 2. Instantly hydrate cached live snapshot for zero-wait offline startup
    try {
      const cached = localStorage.getItem(LIVE_STORAGE_KEY);
      if (cached) {
        state.live = JSON.parse(cached);
        updateHeaderAndSignals();
        renderCharts();
      }
    } catch (_) {}

    // 3. Fetch latest live_data.json from CDN
    await fetchLiveData(false);
  }

  init();
})();

// YouTube Wait - content script. Shows the wait screen on the homepage and on each new video.
(() => {
  if (window.top !== window) return;
  if (window.__ytWaitLoaded) return;
  window.__ytWaitLoaded = true;

  const UNLOCK_KEY = "ytwait-unlocked";
  const MIN_INTENT = 3;

  let navigatedInSite = false;
  let activeSinceUnlock = 0;   // seconds of active YouTube time since the last unlock
  let checkinMinutes = 20;
  let lastHref = location.href;
  let gate = null;          // active gate state, or null
  let gateToken = 0;        // bumps on each new gate so stale async replies are ignored
  const mutedByUs = new WeakSet();

  // ---------- messaging ----------
  function send(msg) {
    return new Promise((resolve) => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) return resolve(null);
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(res || null);
        });
      } catch (_) { resolve(null); }
    });
  }

  // ---------- page classification ----------
  function classify(href) {
    let u;
    try { u = new URL(href); } catch (_) { return null; }
    const path = u.pathname.replace(/\/+$/, "") || "/";
    if (path === "/") return { key: "home", kind: "home", label: "Homepage" };
    if (path.startsWith("/feed")) return { key: "feed:" + path, kind: "home", label: "Feed" };
    if (path === "/watch") {
      const v = u.searchParams.get("v");
      if (!v) return null;
      const fromOutside = !navigatedInSite && !/(^|\.)youtube\.com/.test(safeHost(document.referrer));
      return fromOutside
        ? { key: "watch:" + v, kind: "direct", label: "Video link" }
        : { key: "watch:" + v, kind: "video", label: "Video" };
    }
    return null; // search, channels, settings etc. are not gated
  }

  function safeHost(ref) {
    try { return ref ? new URL(ref).hostname : ""; } catch (_) { return ""; }
  }

  function getUnlocked() {
    try { return sessionStorage.getItem(UNLOCK_KEY) || ""; } catch (_) { return ""; }
  }
  function setUnlocked(key) {
    try { sessionStorage.setItem(UNLOCK_KEY, key); } catch (_) {}
  }

  // ---------- formatting ----------
  function fmtClock(s) {
    s = Math.max(0, Math.ceil(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  function fmtDur(s) {
    s = Math.round(s || 0);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    if (h) return `${h}h ${m}m`;
    if (m) return `${m}m`;
    return `${s}s`;
  }
  function dayName(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { weekday: "short" });
  }
  function esc(t) {
    return String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------- overlay ----------
  const CSS = `
    :host { all: initial; }
    .wrap {
      position: fixed; inset: 0; z-index: 2147483647;
      background: #0d0e10; color: #e9e9ea;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      display: flex; overflow-y: auto; -webkit-font-smoothing: antialiased;
    }
    .col { margin: auto; width: min(520px, 88vw); padding: 48px 0; display: flex; flex-direction: column; gap: 28px; }
    .tag { font-size: 12px; letter-spacing: .14em; text-transform: uppercase; color: #75777d; }
    .clock { font-size: 112px; font-weight: 200; letter-spacing: -.03em; line-height: 1; font-variant-numeric: tabular-nums; }
    .clock.done { color: #5e6066; }
    .bar { height: 2px; background: #1f2125; border-radius: 2px; overflow: hidden; }
    .bar > i { display: block; height: 100%; width: 0%; background: #e9e9ea; transition: width .25s linear; }
    .note { font-size: 13px; color: #75777d; min-height: 18px; }
    .stats { display: flex; gap: 36px; }
    .stat b { display: block; font-size: 22px; font-weight: 400; font-variant-numeric: tabular-nums; }
    .stat span { font-size: 12px; color: #75777d; }
    .warn { color: #d9a35b; }
    .ask { display: flex; flex-direction: column; gap: 12px; opacity: .25; pointer-events: none; transition: opacity .3s; }
    .ask.on { opacity: 1; pointer-events: auto; }
    label { font-size: 15px; color: #b9bbc0; }
    .row { display: flex; gap: 10px; }
    input {
      flex: 1; background: #16171a; border: 1px solid #26282d; border-radius: 10px;
      color: #e9e9ea; font: inherit; font-size: 16px; padding: 14px 16px; outline: none;
    }
    input:focus { border-color: #4a4d55; }
    button {
      background: #e9e9ea; color: #0d0e10; border: 0; border-radius: 10px;
      font: inherit; font-size: 15px; font-weight: 600; padding: 0 20px; cursor: pointer;
    }
    button:disabled { background: #26282d; color: #5e6066; cursor: default; }
    .ghost { background: none; color: #75777d; font-weight: 400; padding: 0; font-size: 13px; text-align: left; }
    .ghost:hover { color: #b9bbc0; }
    .recent { font-size: 13px; color: #5e6066; line-height: 1.7; }
    .recent em { font-style: normal; color: #8d8f95; }
    .recap { border: 1px solid #1f2125; border-radius: 14px; padding: 20px 22px; display: flex; flex-direction: column; gap: 16px; background: #111215; }
    .recap h3 { margin: 0; font-size: 15px; font-weight: 500; }
    .recap .big { font-size: 34px; font-weight: 300; }
    .recap .sub { font-size: 13px; color: #75777d; }
    .chart { display: flex; align-items: flex-end; gap: 8px; height: 90px; }
    .chart div { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 6px; height: 100%; justify-content: flex-end; }
    /* 24px is room for the day label */
    .chart s { display: block; flex: none; height: calc((100% - 24px) * var(--h)); width: 100%; background: #3a3d44; border-radius: 4px 4px 1px 1px; min-height: 2px; }
    .chart s.max { background: #e9e9ea; }
    .chart span { font-size: 11px; color: #5e6066; }
    .cardSlot:empty, .recapSlot:empty { display: none; }
    .split { display: flex; gap: 32px; }
    .split b { display: block; font-size: 26px; font-weight: 300; font-variant-numeric: tabular-nums; }
    .split span { font-size: 12px; color: #8d8f95; }
    .key { display: inline-block; width: 9px; height: 9px; border-radius: 3px; margin-right: 6px; }
    .phone { background: #3987e5; }
    .computer { background: #b98a2f; }
    .stack { display: flex; gap: 8px; height: 124px; }
    .stack div { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 2px; }
    .stack i { display: block; width: 100%; border-radius: 3px; }
    .stack em { font-style: normal; font-size: 11px; color: #8d8f95; white-space: nowrap; }
    .stack span { font-size: 11px; color: #8d8f95; }
    .continue { padding: 14px 20px; }
  `;

  function buildOverlay() {
    const host = document.createElement("ytwait-overlay");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="wrap">
        <div class="col">
          <div class="cardSlot"></div>
          <div class="recapSlot"></div>
          <div class="tag"></div>
          <div class="clock">0:00</div>
          <div class="bar"><i></i></div>
          <div class="note"></div>
          <div class="stats">
            <div class="stat"><b class="sTime">–</b><span>on YouTube today</span></div>
            <div class="stat"><b class="sOpens">–</b><span>opens today</span></div>
          </div>
          <div class="ask">
            <label for="intent">What are you here to watch?</label>
            <div class="row">
              <input id="intent" type="text" autocomplete="off" spellcheck="false" maxlength="200" placeholder="e.g. lecture on gear trains" />
              <button class="go" disabled>Open</button>
            </div>
          </div>
          <div class="recent"></div>
          <button class="ghost leave">Not now, take me back</button>
        </div>
      </div>`;
    // Keep YouTube's keyboard shortcuts from firing while typing.
    for (const t of ["keydown", "keyup", "keypress"]) host.addEventListener(t, (e) => e.stopPropagation());
    const $ = (s) => root.querySelector(s);
    return {
      host,
      tag: $(".tag"), clock: $(".clock"), bar: $(".bar > i"), note: $(".note"),
      sTime: $(".sTime"), sOpens: $(".sOpens"), ask: $(".ask"), input: $("input"),
      go: $(".go"), recent: $(".recent"), leave: $(".leave"), recapSlot: $(".recapSlot"), cardSlot: $(".cardSlot")
    };
  }

  function renderRecap(ui, r) {
    if (!r) { ui.recapSlot.innerHTML = ""; return; }
    const max = Math.max(1, ...r.days.map((d) => d.seconds));
    const change = r.prevTotalSeconds > 0
      ? Math.round(((r.totalSeconds - r.prevTotalSeconds) / r.prevTotalSeconds) * 100)
      : null;
    const changeTxt = change === null ? "" :
      change === 0 ? "Same as the week before" :
      `${Math.abs(change)}% ${change < 0 ? "less" : "more"} than the week before`;
    const bars = r.days.map((d) => {
      const h = Math.round((d.seconds / max) * 100);
      return `<div><s class="${d.seconds === max && d.seconds > 0 ? "max" : ""}" style="--h:${h / 100}"></s><span>${dayName(d.key).slice(0, 2)}</span></div>`;
    }).join("");
    const top = r.topIntentions.length
      ? `<div class="sub">Most typed: ${r.topIntentions.map((t) => `"${esc(t.text)}"${t.count > 1 ? ` ×${t.count}` : ""}`).join(", ")}</div>`
      : "";
    ui.recapSlot.innerHTML = `
      <div class="recap">
        <h3>Last week's recap</h3>
        <div><div class="big">${fmtDur(r.totalSeconds)}</div>
        <div class="sub">${r.totalOpens} opens · avg ${fmtDur(r.totalSeconds / 7)} a day${changeTxt ? " · " + changeTxt : ""}</div></div>
        <div class="chart">${bars}</div>
        <div class="sub">Busiest day: ${dayName(r.busiest.key)} (${fmtDur(r.busiest.seconds)})</div>
        ${top}
      </div>`;
  }

  // Phone and computer time: yesterday's on the first wait screen of the day, today's at 1h 30m.
  function cardHtml(c) {
    const limit = c.kind === "limit";
    const day = c.week[limit ? 6 : 5];
    const sum = (k) => c.week.reduce((n, d) => n + d[k], 0);
    const max = Math.max(60, ...c.week.map((d) => d.phone + d.computer));
    const bar = (d, k) => (d[k] ? `<i class="${k}" style="height:${Math.max(2, Math.round((d[k] / max) * 80))}px"></i>` : "");
    const split = (d) => `phone ${fmtDur(d.phone)}, computer ${fmtDur(d.computer)}`;
    return `
      <div class="recap">
        <h3>${limit ? "You've hit 1h 30m today" : "Your time so far"}</h3>
        <div class="split">
          <div><b>${fmtDur(day.phone)}</b><span><i class="key phone"></i>Phone</span></div>
          <div><b>${fmtDur(day.computer)}</b><span><i class="key computer"></i>Computer</span></div>
          <div><b>${fmtDur(day.phone + day.computer)}</b><span>${limit ? "Total today" : "Yesterday"}</span></div>
        </div>
        <div class="stack">${c.week.map((d) => `<div role="img" title="${dayName(d.key)}: ${split(d)}" aria-label="${dayName(d.key)}: ${split(d)}"><em>${d.phone + d.computer ? fmtDur(d.phone + d.computer) : ""}</em>${bar(d, "computer")}${bar(d, "phone")}<span>${dayName(d.key).slice(0, 2)}</span></div>`).join("")}</div>
        <div class="sub">Last 7 days: ${fmtDur(sum("phone"))} on phone, ${fmtDur(sum("computer"))} on computer.${c.connected ? "" : " This computer only, until you connect Feed from the toolbar icon."}</div>
      </div>`;
  }

  // ---------- 1h 30m pop-up ----------
  let popup = null; // overlay shown over a video, without a wait
  function showPopup(card) {
    const host = document.createElement("ytwait-overlay");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${CSS}</style><div class="wrap"><div class="col">${cardHtml(card)}<button class="continue">Continue</button></div></div>`;
    for (const t of ["keydown", "keyup", "keypress"]) host.addEventListener(t, (e) => e.stopPropagation());
    popup = { host };
    root.querySelector("button").addEventListener("click", () => {
      send({ type: "cardSeen", kind: card.kind, key: card.key });
      closePopup();
      unmuteOurs();
    });
    mountHost(host);
    root.querySelector("button").focus();
  }
  function closePopup() {
    if (popup) popup.host.remove();
    popup = null;
  }

  function mountHost(host) {
    const parent = document.documentElement;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
  }

  // ---------- gate lifecycle ----------
  async function startGate(page) {
    const token = ++gateToken;
    if (gate) gate.ui.host.remove();
    closePopup(); // the wait screen shows the same card
    const ui = buildOverlay();
    gate = { page, ui, wait: null, elapsed: 0, done: false, recapWeek: null, token, checkin: !!page.checkin };
    activeSinceUnlock = 0;
    mountHost(ui.host);
    ui.tag.textContent = page.checkin ? `${page.label} · ${checkinMinutes} min check-in` : page.label;
    if (page.checkin) ui.ask.querySelector("label").textContent = "Still worth it? What are you watching now?";
    ui.clock.textContent = "…";
    ui.leave.style.display = history.length > 1 ? "" : "none";

    ui.leave.addEventListener("click", () => {
      if (history.length > 1) history.back();
    });
    ui.input.addEventListener("input", () => {
      ui.go.disabled = !(gate && gate.done && ui.input.value.trim().length >= MIN_INTENT);
    });
    ui.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !ui.go.disabled) unlock();
    });
    ui.go.addEventListener("click", () => { if (!ui.go.disabled) unlock(); });

    const res = await send({ type: "gate", kind: page.kind });
    if (!gate || gate.token !== token) return;
    if (res && res.paused) { endGate(false); return; }

    const info = res || { wait: 30, today: { seconds: 0, opens: 0, intentions: [] }, heavy: false, heavyAfterMin: 90 };
    gate.wait = info.wait;
    gate.recapWeek = info.recap ? info.recap.weekOf : null;
    ui.sTime.textContent = fmtDur(info.today.seconds);
    ui.sOpens.textContent = String(info.today.opens);
    if (info.heavy) {
      ui.sTime.classList.add("warn");
      ui.note.innerHTML = `<span class="warn">You're past ${fmtDur(info.heavyAfterMin * 60)} today, so waits are longer now.</span>`;
    } else {
      const left = info.heavyAfterMin * 60 - info.today.seconds;
      ui.note.textContent = `${fmtDur(left)} until waits jump to the long version.`;
    }
    gate.baseNote = ui.note.innerHTML;
    if (info.today.intentions.length) {
      ui.recent.innerHTML = "Earlier today: " + info.today.intentions
        .map((i) => `<em>${esc(i.text)}</em>`).join(" · ");
    }
    renderRecap(ui, info.recap);
    gate.card = info.card || null;
    if (gate.card) ui.cardSlot.innerHTML = cardHtml(gate.card);
    ui.clock.textContent = fmtClock(gate.wait);
  }

  function tickGate(dt) {
    if (!gate || gate.wait === null || gate.done) return;
    const ui = gate.ui;
    if (document.visibilityState !== "visible") {
      ui.note.textContent = "Timer is paused while this tab is hidden.";
      gate.wasHidden = true;
      return;
    }
    if (gate.wasHidden) { ui.note.innerHTML = gate.baseNote || ""; gate.wasHidden = false; }
    gate.elapsed += dt;
    const left = gate.wait - gate.elapsed;
    ui.clock.textContent = fmtClock(left);
    ui.bar.style.width = Math.min(100, (gate.elapsed / Math.max(1, gate.wait)) * 100) + "%";
    if (left <= 0) {
      gate.done = true;
      ui.clock.classList.add("done");
      ui.clock.textContent = "0:00";
      ui.ask.classList.add("on");
      ui.go.disabled = ui.input.value.trim().length < MIN_INTENT;
      ui.input.focus();
    }
  }

  async function unlock() {
    if (!gate || !gate.done) return;
    const text = gate.ui.input.value.trim();
    if (text.length < MIN_INTENT) return;
    const g = gate;
    g.ui.go.disabled = true;
    await send({ type: "unlock", kind: g.page.kind, text, waited: g.wait, url: location.href, recapWeek: g.recapWeek, checkin: g.checkin });
    if (g.card) send({ type: "cardSeen", kind: g.card.kind, key: g.card.key });
    if (gate !== g) return;
    setUnlocked(g.page.key);
    endGate(true);
    activeSinceUnlock = 0;
  }

  function endGate(restoreSound) {
    if (!gate) return;
    gate.ui.host.remove();
    gate = null;
    gateToken++;
    if (restoreSound) unmuteOurs();
  }

  function unmuteOurs() {
    document.querySelectorAll("video").forEach((v) => {
      if (mutedByUs.has(v)) { v.muted = false; mutedByUs.delete(v); }
    });
  }

  function suppressVideos() {
    document.querySelectorAll("video").forEach((v) => {
      if (!v.paused) { try { v.pause(); } catch (_) {} }
      if (!v.muted) { v.muted = true; mutedByUs.add(v); }
    });
  }

  // ---------- navigation ----------
  function evaluate() {
    const page = classify(location.href);
    if (!page) { if (gate) endGate(true); return; }
    if (getUnlocked() === page.key) { if (gate) endGate(true); return; }
    if (gate && gate.page.key === page.key) return;
    activeSinceUnlock = 0;
    startGate(page);
  }

  function onUrlMaybeChanged() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    navigatedInSite = true;
    evaluate();
  }

  window.addEventListener("yt-navigate-finish", onUrlMaybeChanged, true);
  window.addEventListener("yt-navigate-start", onUrlMaybeChanged, true);
  window.addEventListener("popstate", onUrlMaybeChanged, true);

  // ---------- no hover previews ----------
  // Hides YouTube's inline/hover preview player and pauses any video that isn't
  // the main player on a /watch page (feeds, search, channel trailers, previews).
  const NO_PREVIEW_CSS = `
    ytd-video-preview, #video-preview, #inline-preview-player,
    .ytdVideoPreviewPlayerContainer, .ytdVideoPreviewPlayerContainerWrapper,
    ytd-moving-thumbnail-renderer, ytm-inline-playback-renderer,
    .ytp-inline-preview-mode, #mouseover-overlay ytd-moving-thumbnail-renderer
    { display: none !important; }`;
  function ensureNoPreviewStyle() {
    if (document.getElementById("ytwait-nopreview")) return;
    const s = document.createElement("style");
    s.id = "ytwait-nopreview";
    s.textContent = NO_PREVIEW_CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  const PREVIEW_SEL = "ytd-video-preview, #video-preview, #inline-preview-player, [class*='ytdVideoPreview'], #masthead-player";
  function isMainWatchVideo(v) {
    if (!location.pathname.startsWith("/watch")) return false;
    if (v.closest(PREVIEW_SEL)) return false;
    return !!v.closest("#movie_player") && !!v.closest("ytd-watch-flexy, ytd-watch-grid, #player-container, #player");
  }
  // Pause previews the instant they start, not just on the next loop tick.
  document.addEventListener("play", (e) => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    if (gate || popup || !isMainWatchVideo(v)) { try { v.pause(); } catch (_) {} }
  }, true);
  function stopPreviews() {
    ensureNoPreviewStyle();
    document.querySelectorAll("video").forEach((v) => {
      if (!v.paused && !isMainWatchVideo(v)) { try { v.pause(); } catch (_) {} }
    });
  }

  // Main loop: countdown, URL polling, keeping video paused under the overlay.
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;
    onUrlMaybeChanged();
    if (gate || popup) {
      // Fullscreen draws the player above everything, which would hide the wait screen.
      if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (_) {} }
      mountHost(gate ? gate.ui.host : popup.host);
      suppressVideos();
      tickGate(Math.min(dt, 1));
    } else {
      stopPreviews();
    }
  }, 250);

  // Time tracking: counts real elapsed time while YouTube is visible and you're using it
  // or a video is playing. The background dedupes across tabs so time is never double counted.
  let lastTrack = Date.now();
  setInterval(() => {
    const now = Date.now();
    const elapsed = (now - lastTrack) / 1000;
    lastTrack = now;
    if (elapsed <= 0 || elapsed > 30) return; // computer slept or tab was frozen
    if (gate || popup) return;
    if (document.visibilityState !== "visible") return;
    const playing = Array.from(document.querySelectorAll("video")).some((v) => !v.paused && !v.ended);
    if (!document.hasFocus() && !playing) return;
    send({ type: "addTime", seconds: elapsed, at: now }).then((r) => {
      if (r && r.checkinMinutes !== undefined) checkinMinutes = r.checkinMinutes;
      if (r && r.paused) return;
      activeSinceUnlock += elapsed;
      if (!gate && checkinMinutes > 0 && activeSinceUnlock >= checkinMinutes * 60) {
        const page = classify(location.href);
        if (page) { setUnlocked(""); startGate({ ...page, checkin: true }); }
      }
      if (r && r.card && !gate && !popup) showPopup(r.card);
    });
  }, 5000);

  evaluate();
})();

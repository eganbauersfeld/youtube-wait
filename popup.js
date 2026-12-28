const PHRASE = "I am choosing to loosen the limits I set for myself on YouTube. I set them to protect my time and attention, and I understand that changing them is my own decision.";

const $ = (id) => document.getElementById(id);
let data = null;

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r || null)));
}
function fmtDur(s) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}
function shortDur(s) {
  const m = Math.round((s || 0) / 60);
  if (m >= 60) return (m / 60).toFixed(m >= 600 ? 0 : 1).replace(/\.0$/, "") + "h";
  return m + "m";
}
function dayName(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { weekday: "short" });
}
function esc(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function load() {
  data = await send({ type: "stats" });
  if (!data) return;
  const { today, settings, week, thisWeek, lastWeek, nextWait } = data;
  const heavySecs = settings.heavyAfterMin * 60;
  const heavy = today.seconds >= heavySecs;

  $("todayTime").textContent = fmtDur(today.seconds);
  const opens = today.homeOpens + today.videoOpens + today.directOpens;
  $("todaySub").textContent = `${opens} opens · ${fmtDur(today.waitedSeconds)} spent waiting · next wait ${nextWait.full}s`;
  const meter = $("meter");
  meter.style.width = Math.min(100, (today.seconds / Math.max(1, heavySecs)) * 100) + "%";
  meter.classList.toggle("warn", heavy);
  $("meterNote").innerHTML = heavy
    ? `<span class="warn">Past ${fmtDur(heavySecs)}. Waits are ${settings.heavyFull / 60} min now.</span>`
    : `${fmtDur(heavySecs - today.seconds)} until waits jump to ${settings.heavyFull / 60} min`;

  const max = Math.max(1, ...week.map((d) => d.seconds));
  $("chart").innerHTML = week.map((d, i) => {
    const h = Math.round((d.seconds / max) * 100);
    return `<div><b>${d.seconds ? shortDur(d.seconds) : ""}</b><s class="${i === 6 ? "today" : ""}" style="--h:${h / 100}"></s><span>${dayName(d.key).slice(0, 2)}</span></div>`;
  }).join("");

  const tw = thisWeek.totalSeconds, lw = lastWeek.totalSeconds;
  let note = `This week so far: ${fmtDur(tw)}`;
  if (lw > 0) note += ` · last week: ${fmtDur(lw)}`;
  $("weekNote").textContent = note;

  const list = today.intentions.slice().reverse();
  $("intents").innerHTML = list.length
    ? list.map((i) => {
        const t = new Date(i.t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
        return `<li><time>${t}</time>${esc(i.text)}</li>`;
      }).join("")
    : `<li class="sub">Nothing yet today.</li>`;

  fillSettings();
}

// ---------- phone and computer together ----------
let connecting = false;
function renderCombined(c) {
  const box = $("combined");
  if (!c || c.error === "bad") return;
  if (c.off) {
    box.innerHTML = connecting
      ? `<div class="tag gap">Phone and computer</div>
         <form class="row" id="connectForm"><input id="code" type="text" placeholder="Paste your sync code" aria-label="Sync code" autocomplete="off" spellcheck="false" /><button>Connect</button></form>
         <div class="sub" id="connectNote"></div>`
      : `<button class="ghost" id="startConnect">Show phone and computer together</button>`;
    if (!connecting) {
      $("startConnect").addEventListener("click", () => { connecting = true; renderCombined(c); $("code").focus(); });
      return;
    }
    $("connectForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await send({ type: "connect", text: $("code").value });
      if (!r || r.error === "bad") { $("connectNote").textContent = "That isn't a sync code. It starts with https:// and has a # in it."; return; }
      connecting = false;
      renderCombined(r);
    });
    return;
  }
  const now = c.week[6];
  const sum = (k) => c.week.reduce((n, d) => n + d[k], 0);
  const max = Math.max(60, ...c.week.map((d) => d.phone + d.computer));
  const bar = (d, k) => (d[k] ? `<i class="${k}" style="height:${Math.max(2, Math.round((d[k] / max) * 56))}px"></i>` : "");
  box.innerHTML = `
    <div class="tag gap">Phone and computer</div>
    <div class="split">
      <div><b>${fmtDur(now.phone)}</b><span><i class="key phone"></i>Phone</span></div>
      <div><b>${fmtDur(now.computer)}</b><span><i class="key computer"></i>Computer</span></div>
      <div><b>${fmtDur(now.phone + now.computer)}</b><span>Total today</span></div>
    </div>
    <div class="stack">${c.week.map((d) => `<div role="img" title="${dayName(d.key)}: phone ${fmtDur(d.phone)}, computer ${fmtDur(d.computer)}" aria-label="${dayName(d.key)}: phone ${fmtDur(d.phone)}, computer ${fmtDur(d.computer)}">
      <b>${d.phone + d.computer ? shortDur(d.phone + d.computer) : ""}</b>${bar(d, "computer")}${bar(d, "phone")}<span>${dayName(d.key).slice(0, 2)}</span></div>`).join("")}</div>
    <div class="sub">Last 7 days: ${fmtDur(sum("phone"))} on phone, ${fmtDur(sum("computer"))} on computer. Phone counts Feed only. Computer counts Feed and YouTube.</div>
    ${c.error ? `<div class="sub">${esc(c.error)}</div>` : ""}
    <button class="ghost" id="disconnect">Disconnect</button>`;
  $("disconnect").addEventListener("click", async () => renderCombined(await send({ type: "disconnect" })));
}
async function loadCombined() {
  renderCombined(await send({ type: "combined" })); // last known numbers right away
  const c = await send({ type: "combined", refresh: true });
  if (c && !c.off) renderCombined(c);
}

// ---------- phrase lock ----------
function showOnly(id) {
  for (const s of ["stats", "lock", "settings"]) $(s).hidden = s !== id;
}

$("openSettings").addEventListener("click", () => {
  $("phrase").textContent = PHRASE;
  $("phraseInput").value = "";
  $("phraseStatus").textContent = "";
  showOnly("lock");
  $("phraseInput").focus();
});
$("cancelLock").addEventListener("click", () => showOnly("stats"));

const pi = $("phraseInput");
for (const ev of ["paste", "drop"]) pi.addEventListener(ev, (e) => {
  e.preventDefault();
  $("phraseStatus").textContent = "No pasting. Type it out.";
});
pi.addEventListener("input", () => {
  const typed = pi.value;
  if (typed === PHRASE) { showOnly("settings"); return; }
  if (PHRASE.startsWith(typed)) {
    $("phraseStatus").textContent = `${typed.length} / ${PHRASE.length}`;
  } else {
    $("phraseStatus").innerHTML = `<span class="warn">Typo. Fix it to keep going.</span>`;
  }
});

// ---------- settings ----------
function fillSettings() {
  if (!data) return;
  document.querySelectorAll("[data-k]").forEach((inp) => {
    inp.value = data.settings[inp.dataset.k];
  });
  const p = data.settings.pausedUntil;
  $("pauseStatus").textContent = p && p > Date.now()
    ? `Paused until ${new Date(p).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
    : "Not paused.";
}

function endOfDay(resetHour) {
  const d = new Date();
  const r = new Date(d);
  r.setHours(resetHour, 0, 0, 0);
  if (r <= d) r.setDate(r.getDate() + 1);
  return r.getTime();
}

document.querySelectorAll("[data-pause]").forEach((b) => b.addEventListener("click", async () => {
  const v = b.dataset.pause;
  let until = 0;
  if (v === "day") until = endOfDay(data.settings.resetHour);
  else if (Number(v) > 0) until = Date.now() + Number(v) * 60000;
  await send({ type: "saveSettings", settings: { pausedUntil: until } });
  await load();
}));

$("save").addEventListener("click", async () => {
  const s = {};
  document.querySelectorAll("[data-k]").forEach((inp) => { s[inp.dataset.k] = inp.value; });
  await send({ type: "saveSettings", settings: s });
  $("saveStatus").innerHTML = `<span class="ok">Saved.</span>`;
  await load();
});
$("defaults").addEventListener("click", async () => {
  const d = { ...data.defaults };
  delete d.pausedUntil;
  await send({ type: "saveSettings", settings: d });
  $("saveStatus").innerHTML = `<span class="ok">Back to defaults.</span>`;
  await load();
});
$("closeSettings").addEventListener("click", () => showOnly("stats"));

load();
loadCombined();

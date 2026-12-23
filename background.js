// YouTube Wait - background service worker.
// All storage writes go through here so multiple YouTube tabs never overwrite each other.

const DEFAULT_SETTINGS = {
  fullStart: 30,      // seconds, homepage / videos clicked inside YouTube
  fullStep: 10,       // added per open that day
  fullMax: 60,
  shortStart: 10,     // seconds, video links opened from outside YouTube
  shortStep: 5,
  shortMax: 20,
  heavyAfterMin: 90,  // after this many minutes on YouTube today...
  heavyFull: 300,     // ...homepage wait becomes this
  heavyShort: 60,     // ...direct link wait becomes this
  resetHour: 4,       // the "day" starts at 4am
  checkinMinutes: 20, // wait screen comes back after this much watching
  pausedUntil: 0
};

const KEEP_DAYS = 70;

// ---------- date helpers ----------
function pad(n) { return String(n).padStart(2, "0"); }

function dayKeyFor(ts, resetHour) {
  const d = new Date(ts - resetHour * 3600 * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDay(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d, 12); // noon avoids DST edge cases
}

function addDays(key, n) {
  const d = parseDay(key);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function mondayOf(key) {
  const d = parseDay(key);
  const dow = (d.getDay() + 6) % 7; // Mon=0 ... Sun=6
  return addDays(key, -dow);
}

function emptyDay() {
  return { seconds: 0, homeOpens: 0, videoOpens: 0, directOpens: 0, waitedSeconds: 0, intentions: [] };
}

// ---------- storage with a simple lock ----------
let queue = Promise.resolve();
function withState(fn) {
  const run = queue.then(async () => {
    const data = await chrome.storage.local.get(["settings", "days", "recapShownFor", "countedUntil"]);
    const state = {
      settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
      days: data.days || {},
      recapShownFor: data.recapShownFor || "",
      countedUntil: data.countedUntil || 0
    };
    const result = await fn(state);
    if (state._dirty) {
      prune(state);
      await chrome.storage.local.set({
        settings: state.settings,
        days: state.days,
        recapShownFor: state.recapShownFor,
        countedUntil: state.countedUntil
      });
    }
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

function prune(state) {
  const today = dayKeyFor(Date.now(), state.settings.resetHour);
  const cutoff = addDays(today, -KEEP_DAYS);
  for (const k of Object.keys(state.days)) {
    if (k < cutoff) delete state.days[k];
  }
}

function today(state) {
  const key = dayKeyFor(Date.now(), state.settings.resetHour);
  if (!state.days[key]) { state.days[key] = emptyDay(); state._dirty = true; }
  return { key, day: state.days[key] };
}

// ---------- wait logic ----------
function computeWait(settings, day, kind) {
  const heavy = day.seconds >= settings.heavyAfterMin * 60;
  if (kind === "direct") {
    if (heavy) return settings.heavyShort;
    return Math.min(settings.shortStart + day.directOpens * settings.shortStep, settings.shortMax);
  }
  if (heavy) return settings.heavyFull;
  const n = day.homeOpens + day.videoOpens;
  return Math.min(settings.fullStart + n * settings.fullStep, settings.fullMax);
}

function weekSummary(state, mondayKey) {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const k = addDays(mondayKey, i);
    const d = state.days[k] || emptyDay();
    days.push({
      key: k,
      seconds: d.seconds,
      opens: d.homeOpens + d.videoOpens + d.directOpens,
      intentions: d.intentions.length
    });
  }
  const totalSeconds = days.reduce((a, d) => a + d.seconds, 0);
  const totalOpens = days.reduce((a, d) => a + d.opens, 0);
  const busiest = days.reduce((a, d) => (d.seconds > a.seconds ? d : a), days[0]);
  const intents = [];
  for (let i = 0; i < 7; i++) {
    const d = state.days[addDays(mondayKey, i)];
    if (d) for (const it of d.intentions) intents.push(it.text.toLowerCase().trim());
  }
  const counts = {};
  for (const t of intents) counts[t] = (counts[t] || 0) + 1;
  const topIntentions = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([text, count]) => ({ text, count }));
  return { mondayKey, days, totalSeconds, totalOpens, busiest, topIntentions };
}

function last7(state, todayKey) {
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const k = addDays(todayKey, -i);
    const d = state.days[k] || emptyDay();
    out.push({ key: k, seconds: d.seconds, opens: d.homeOpens + d.videoOpens + d.directOpens });
  }
  return out;
}

// ---------- message handlers ----------
const handlers = {
  async gate({ kind }) {
    return withState((state) => {
      const s = state.settings;
      if (s.pausedUntil && s.pausedUntil > Date.now()) return { paused: true, pausedUntil: s.pausedUntil };
      const { key, day } = today(state);
      const wait = computeWait(s, day, kind);
      const thisMonday = mondayOf(key);
      let recap = null;
      if (state.recapShownFor !== thisMonday) {
        const lastWeek = weekSummary(state, addDays(thisMonday, -7));
        if (lastWeek.totalSeconds > 0 || lastWeek.totalOpens > 0) {
          const before = weekSummary(state, addDays(thisMonday, -14));
          recap = { ...lastWeek, prevTotalSeconds: before.totalSeconds, weekOf: thisMonday };
        }
      }
      return {
        paused: false,
        wait,
        heavy: day.seconds >= s.heavyAfterMin * 60,
        heavyAfterMin: s.heavyAfterMin,
        today: {
          seconds: day.seconds,
          opens: day.homeOpens + day.videoOpens + day.directOpens,
          intentions: day.intentions.slice(-3)
        },
        recap
      };
    });
  },

  async unlock({ kind, text, waited, url, recapWeek, checkin }) {
    return withState((state) => {
      const { day } = today(state);
      if (checkin) day.checkins = (day.checkins || 0) + 1;
      else if (kind === "home") day.homeOpens++;
      else if (kind === "direct") day.directOpens++;
      else day.videoOpens++;
      day.waitedSeconds += Math.max(0, Math.round(waited || 0));
      day.intentions.push({ t: Date.now(), kind: checkin ? "checkin" : kind, text: String(text || "").slice(0, 200), url: String(url || "").slice(0, 300) });
      if (day.intentions.length > 200) day.intentions = day.intentions.slice(-200);
      if (recapWeek) state.recapShownFor = recapWeek;
      state._dirty = true;
      return { ok: true };
    });
  },

  async addTime({ seconds }) {
    const secs = Math.max(0, Math.min(30, Number(seconds) || 0));
    return withState((state) => {
      // Each report covers [now - secs, now]. Only credit the part not already
      // counted by another tab, so two open YouTube windows don't double count.
      const now = Date.now();
      const start = Math.max(now - secs * 1000, state.countedUntil || 0);
      const credit = Math.max(0, (now - start) / 1000);
      state.countedUntil = Math.max(state.countedUntil || 0, now);
      const { day } = today(state);
      day.seconds = Math.round((day.seconds + credit) * 10) / 10;
      state._dirty = true;
      const s = state.settings;
      return { seconds: day.seconds, credited: credit, checkinMinutes: s.checkinMinutes,
               paused: !!(s.pausedUntil && s.pausedUntil > Date.now()) };
    });
  },

  async stats() {
    return withState((state) => {
      const { key, day } = today(state);
      const s = state.settings;
      return {
        todayKey: key,
        today: day,
        week: last7(state, key),
        thisWeek: weekSummary(state, mondayOf(key)),
        lastWeek: weekSummary(state, addDays(mondayOf(key), -7)),
        settings: s,
        nextWait: { full: computeWait(s, day, "home"), direct: computeWait(s, day, "direct") },
        defaults: DEFAULT_SETTINGS
      };
    });
  },

  async saveSettings({ settings }) {
    return withState((state) => {
      const clean = { ...state.settings };
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (k in settings) {
          const v = Number(settings[k]);
          if (Number.isFinite(v) && v >= 0) clean[k] = v;
        }
      }
      clean.resetHour = Math.min(23, Math.round(clean.resetHour));
      state.settings = clean;
      state._dirty = true;
      return { settings: clean };
    });
  }
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  h(msg).then(sendResponse, (err) => sendResponse({ error: String(err) }));
  return true; // async response
});

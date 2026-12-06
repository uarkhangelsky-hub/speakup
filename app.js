"use strict";
// SpeakUp front-end: speech in (Web Speech API), speech out (speechSynthesis), lessons, feedback, notebook.

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SCENARIOS = [
  { id: "casual", em: "☕", title: "Свабодная гутарка", desc: "Пра дзень, хобі, планы" },
  { id: "interview", em: "💼", title: "Сумоўе на працу", desc: "Інтэрв'ю на пасаду, якую выберыце" },
  { id: "meeting", em: "📊", title: "Рабочая нарада", desc: "Статус праекта, дэдлайны" },
  { id: "smalltalk", em: "🤝", title: "Small talk", desc: "Нэтворкінг, канферэнцыя" },
  { id: "travel", em: "✈️", title: "Падарожжа", desc: "Аэрапорт, гатэль, дарога" },
  { id: "restaurant", em: "🍝", title: "Рэстаран", desc: "Заказ, пытанні афіцыянту" },
  { id: "doctor", em: "🩺", title: "У доктара", desc: "Апісаць сімптомы" },
  { id: "shop", em: "🛍️", title: "Крама", desc: "Пакупка і вяртанне" },
  { id: "ielts1", em: "📝", title: "IELTS Part 1", desc: "Кароткія пытанні экзаменатара" },
  { id: "ielts2", em: "🗒️", title: "IELTS Part 2", desc: "Маналог па картцы" },
  { id: "ielts3", em: "🎓", title: "IELTS Part 3", desc: "Абстрактная дыскусія" },
  { id: "debate", em: "⚖️", title: "Дэбаты", desc: "Аргументуйце сваю пазіцыю" },
];
const scenarioById = (id) => SCENARIOS.find((s) => s.id === id);

const APP_VERSION = "5 · 06.12.2026";

// ---------- storage ----------
const store = {
  get(key, def) { try { return JSON.parse(localStorage.getItem("speakup." + key)) ?? def; } catch { return def; } },
  set(key, val) {
    try { localStorage.setItem("speakup." + key, JSON.stringify(val)); return true; }
    catch { toast("Не атрымалася захаваць: сховішча браўзера поўнае. Выдаліце старыя ўрокі ў Гісторыі."); return false; }
  },
};
let settings = Object.assign(
  { level: "B1", explainLang: "be", voice: "", rate: 0.95, autoSpeak: true, showTutorText: true, apiKey: "", model: "claude-opus-5-5", pauseSec: 3, handsFree: true },
  store.get("settings", {}),
);

// ---------- state ----------
let lesson = null; // { scenario, topic, title, history:[{role,text,feedback?}], startedAt, busy }
let timerId = null;

// ---------- navigation ----------
function go(view) {
  if (view !== "lesson" && lesson && !lesson.ended) {
    if (!confirm("Скончыць урок без разбору? Размова не захаваецца.")) return;
    stopLesson();
  }
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  $("#view-" + view).classList.remove("hidden");
  document.querySelectorAll(".topbar nav button").forEach((b) => b.classList.toggle("active", b.dataset.go === view));
  if (view === "home") renderHome();
  if (view === "notebook") renderNotebook("words");
  if (view === "history") renderHistory();
  window.scrollTo(0, 0);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (b) go(b.dataset.go);
});

function toast(msg, ms = 3500) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), ms);
}

// ---------- API ----------
// Two backends: "server" (server.mjs on this PC holds the key) or "direct" (PWA: the browser calls
// the Claude API itself with the key from settings). Chosen at boot by probing /api/status.
let backend = "direct";
let booted = false; // backend known
function configureDirect() {
  window.speakupDirect?.configure({ apiKey: settings.apiKey, model: settings.model });
}
async function api(path, body) {
  if (backend === "direct") {
    if (!window.speakupDirect) throw new Error("Модуль Claude не загрузіўся — абнавіце старонку");
    return window.speakupDirect.call(path, body);
  }
  const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- TTS ----------
let voices = [];
function loadVoices() {
  voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"));
  const sel = $("#voice");
  sel.innerHTML = voices.length
    ? voices.map((v) => `<option value="${esc(v.name)}">${esc(v.name)} (${esc(v.lang)})</option>`).join("")
    : `<option value="">Па змаўчанні</option>`;
  const preferred = voices.find((v) => v.name === settings.voice) ||
    voices.find((v) => /natural|online|google/i.test(v.name) && v.lang === "en-US") ||
    voices.find((v) => v.lang === "en-US") || voices[0];
  if (preferred) sel.value = preferred.name;
}
if ("speechSynthesis" in window) {
  loadVoices();
  speechSynthesis.onvoiceschanged = loadVoices;
}
function speak(text, { rate } = {}) {
  if (!("speechSynthesis" in window) || !text) return Promise.resolve();
  speechSynthesis.cancel();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = voices.find((x) => x.name === $("#voice").value);
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-US";
    u.rate = rate ?? settings.rate;
    const guard = setTimeout(resolve, 3000 + (text.length * 110) / u.rate); // Android may never fire onend
    u.onend = u.onerror = () => { clearTimeout(guard); resolve(); };
    speechSynthesis.speak(u);
  });
}

// ---------- speech recognition ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// Chrome on Android ends recognition after a very short silence and handles continuous mode badly,
// so there we run one utterance at a time and silently restart it until the learner has been
// quiet for settings.pauseSec seconds. Tapping the mic sends immediately.
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const FIRST_WORD_WAIT_MS = 15000; // time to think before saying anything at all
let rec = null, recording = false;
let chat = null; // active chat dictation: { committed, lastHeard, startedAt, done, send, finalized, timer }

function pauseMs() { return Math.max(1, Number(settings.pauseSec) || 3) * 1000; }

function startChatListening(auto = false) {
  if (!SR) { toast("Распазнаванне маўлення не падтрымліваецца. Выкарыстоўвайце Chrome або Edge."); return; }
  if (recording) return;
  speechSynthesis.cancel();
  $("#micBtn").classList.remove("nudge");
  const c = chat = { committed: "", pending: "", lastHeard: 0, startedAt: Date.now(), done: false, send: false, finalized: false, auto };
  recording = true;
  $("#micBtn").classList.add("rec");
  $("#interim").textContent = auto ? "🎙 Слухаю… (уключыўся сам)" : "🎙 Слухаю…";
  c.timer = setInterval(checkChatPause, 200);
  try {
    openChatRec(c);
  } catch (err) {
    clearInterval(c.timer);
    c.done = true;
    finalizeChat(c);
    autoListenFailed(auto, err && (err.name || err.message));
  }
}

// When the phone refuses to open the mic without a tap, say so and point at the button.
function autoListenFailed(auto, code) {
  $("#micBtn").classList.add("nudge");
  toast(auto
    ? `Тэлефон не дазволіў уключыць мікрафон без націску (${code || "?"}). Націсніце 🎤.`
    : `Мікрафон не ўключыўся (${code || "?"}).`, 7000);
}

function openChatRec(c) {
  const r = new SR();
  r.lang = "en-US";
  r.interimResults = true;
  r.continuous = !IS_ANDROID;
  let sessionFinal = "";
  r.onresult = (e) => {
    if (r.dead) return;
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) sessionFinal += res[0].transcript + " ";
      else interim += res[0].transcript;
    }
    if (!(sessionFinal + interim).trim()) return; // noise: doesn't count as speech
    c.pending = sessionFinal + interim;
    c.lastHeard = Date.now();
    if (c.done || c.hinting) return;
    if (HINT_WORD.test(c.committed + c.pending)) { requestHint(c); return; }
    $("#interim").textContent = (c.committed + c.pending).trim();
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      if (c.auto && !c.lastHeard) autoListenFailed(true, e.error);
      else toast("Няма доступу да мікрафона — дазвольце яго ў браўзеры.");
      finishChat(c, false);
    } else if (e.error !== "no-speech" && e.error !== "aborted" && !c.errorShown) {
      c.errorShown = true;
      toast("Памылка мікрафона: " + e.error);
    }
  };
  r.onend = () => {
    if (r.dead) return;
    r.dead = true;
    // Keep only what this instance recognised as final; an unfinished interim survives in c.pending.
    c.committed += sessionFinal;
    c.pending = c.pending.slice(sessionFinal.length);
    if (c.suspended) { c.suspended = false; const resume = c.onSuspended; c.onSuspended = null; resume?.(); return; }
    if (c.done) return finalizeChat(c);
    try { openChatRec(c); } // learner is still within the pause window: keep listening
    catch { finishChat(c, c.lastHeard > 0); finalizeChat(c); }
  };
  rec = r;
  r.start();
}

function checkChatPause() {
  const c = chat;
  if (!c || c.done || c.hinting) return;
  const now = Date.now();
  if (c.lastHeard) {
    const left = pauseMs() - (now - c.lastHeard);
    if (left <= 0) return finishChat(c, true);
    if (left < pauseMs() - 600) $("#interim").textContent = `${(c.committed + c.pending).trim()}  ⏳ ${Math.ceil(left / 1000)} с`;
  } else if (now - c.startedAt >= FIRST_WORD_WAIT_MS) {
    toast("Нічога не пачута. Націсніце 🎤, калі будзеце гатовыя.");
    finishChat(c, false);
  }
}

// Saying "prompt" mid-sentence asks for the word you can't remember.
const HINT_WORD = /\bprompt\b[.!?,]*\s*$/i;
// Remove the last spoken "prompt" (more words may have been recognised after it while stopping).
function stripLastPrompt(text) {
  const m = [...text.matchAll(/\bprompt\b[.!?,]*/gi)].pop();
  return m ? text.slice(0, m.index) + text.slice(m.index + m[0].length) : text;
}

function suspendChatRec(c) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const r = rec;
    c.suspended = true;
    c.onSuspended = finish;
    try { r?.stop(); } catch { finish(); }
    setTimeout(() => {
      if (done) return;
      // onend never came: detach the old recogniser so its late events can't touch the text
      if (r) r.dead = true;
      c.suspended = false;
      c.onSuspended = null;
      c.committed += c.pending;
      c.pending = "";
      finish();
    }, 1500);
  });
}

async function requestHint(c) {
  c.hinting = true;
  await suspendChatRec(c);
  if (c.done || !lesson) return; // finalizeChat strips the trigger word itself
  const partial = stripLastPrompt(c.committed + c.pending).replace(/\s+/g, " ").trim();
  c.committed = partial ? partial + " " : "";
  c.pending = "";
  $("#interim").textContent = partial;
  const box = $("#hintBox");
  box.classList.remove("hidden");
  box.textContent = "💡 шукаю слова…";
  try {
    const h = await api("/api/hint", { ...payload(lesson), partial });
    if (c.done) return;
    box.innerHTML = `💡 <b>${esc(h.best)}</b>${h.meaning ? ` — ${esc(h.meaning)}` : ""}` +
      (h.options?.length ? `<span class="muted"> · ${h.options.map(esc).join(" · ")}</span>` : "");
    await speak(h.best, { rate: Math.min(settings.rate, 0.9) });
  } catch (err) {
    box.textContent = "💡 Падказка не атрымалася: " + err.message;
  }
  if (c.done) return;
  c.hinting = false;
  c.lastHeard = Date.now(); // the pause timer starts again after the hint
  try { openChatRec(c); } catch { finishChat(c, true); }
}

// Stop listening; the text is sent from finalizeChat once the recogniser has flushed its last result.
function finishChat(c, send) {
  if (!c || c.done) return;
  c.done = true;
  c.send = send;
  clearInterval(c.timer);
  try { rec?.stop(); } catch { /* already stopped */ }
  setTimeout(() => finalizeChat(c), 1500); // safety net if onend never fires
}

function finalizeChat(c) {
  if (c.finalized) return;
  c.finalized = true;
  if (chat === c) chat = null;
  recording = false;
  $("#micBtn").classList.remove("rec");
  $("#interim").textContent = "";
  let text = (c.committed + c.pending).replace(/\s+/g, " ").trim();
  if (c.hinting) text = stripLastPrompt(text).replace(/\s+/g, " ").trim();
  if (!c.send || !text) return;
  if (lesson && !lesson.ended && lesson.busy) {
    // a typed message is still being answered: keep the dictation instead of losing it
    $("#textInput").value = text;
    toast("Тэкст з мікрафона ў полі ўводу — адпраўце яго пасля адказу.");
    return;
  }
  sendUser(text);
}

// Single-shot recognition for "repeat after me": returns what was heard.
function listenOnce(onResult) {
  if (!SR || recording) return;
  speechSynthesis.cancel();
  const r = new SR();
  r.lang = "en-US";
  r.interimResults = false;
  r.continuous = false;
  let heard = "";
  r.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) heard += e.results[i][0].transcript + " "; };
  r.onerror = (e) => { if (e.error === "not-allowed") toast("Няма доступу да мікрафона — дазвольце яго ў браўзеры."); };
  r.onend = () => { recording = false; onResult(heard.trim()); };
  rec = r;
  recording = true;
  r.start();
}

function toggleChatMic() {
  if (chat) finishChat(chat, true);        // tap while listening = send now
  else if (!recording && !lesson?.busy) startChatListening();
}
function stopRecognition() {
  if (chat) finishChat(chat, false);
  else if (rec && recording) rec.stop();
}

// ---------- HOME ----------
function renderHome() {
  const sessions = store.get("sessions", []);
  const minutes = Math.round(sessions.reduce((a, s) => a + (s.durationSec || 0), 0) / 60);
  const words = sessions.reduce((a, s) => a + (s.wordsSpoken || 0), 0);
  $("#stats").innerHTML = [
    [sessions.length, "урокаў"], [minutes, "хвілін практыкі"], [words, "слоў сказана"], [streak(sessions), "дзён запар"],
  ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join("");

  $("#scenarios").innerHTML = SCENARIOS.map((s) =>
    `<button class="scenario" data-scenario="${s.id}"><div class="em">${s.em}</div><b>${esc(s.title)}</b><span>${esc(s.desc)}</span></button>`).join("");

  $("#level").value = settings.level;
  $("#explainLang").value = settings.explainLang;
  $("#rate").value = settings.rate;
  $("#rateVal").textContent = "×" + Number(settings.rate).toFixed(2);
  $("#autoSpeak").checked = settings.autoSpeak;
  $("#showTutorText").checked = settings.showTutorText;
  if ($("#handsFree")) $("#handsFree").checked = settings.handsFree !== false;
  if ($("#appVersion")) $("#appVersion").textContent = "Версія " + APP_VERSION;
  if ($("#pause")) $("#pause").value = settings.pauseSec ?? 3;
  if ($("#pauseVal")) $("#pauseVal").textContent = `${settings.pauseSec ?? 3} с`;
  $("#apiKey").value = settings.apiKey || "";
  $("#model").value = settings.model || "claude-opus-5-5";
  $("#apiCard").classList.toggle("hidden", !booted || backend !== "direct");
}
function streak(sessions) {
  const days = new Set(sessions.map((s) => new Date(s.date).toDateString()));
  let n = 0;
  const d = new Date();
  if (!days.has(d.toDateString())) d.setDate(d.getDate() - 1); // streak still alive if you practised yesterday
  while (days.has(d.toDateString())) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function saveSettings() {
  settings = {
    level: $("#level").value, explainLang: $("#explainLang").value, voice: $("#voice").value,
    rate: Number($("#rate").value), autoSpeak: $("#autoSpeak").checked, showTutorText: $("#showTutorText").checked,
    apiKey: $("#apiKey").value.trim(), model: $("#model").value, pauseSec: Number($("#pause")?.value || settings.pauseSec || 3), handsFree: $("#handsFree") ? $("#handsFree").checked : settings.handsFree !== false,
  };
  store.set("settings", settings);
  $("#rateVal").textContent = "×" + settings.rate.toFixed(2);
  if ($("#pauseVal")) $("#pauseVal").textContent = `${settings.pauseSec} с`;
}
["#level", "#explainLang", "#voice", "#rate", "#autoSpeak", "#showTutorText", "#handsFree"].forEach((s) => $(s)?.addEventListener("change", saveSettings));
["#apiKey", "#model"].forEach((s) => $(s).addEventListener("change", () => { saveSettings(); configureDirect(); updateBadge(); }));
$("#toggleKey").addEventListener("click", () => { const i = $("#apiKey"); i.type = i.type === "password" ? "text" : "password"; });
$("#rate").addEventListener("input", saveSettings);
$("#pause")?.addEventListener("input", saveSettings);
$("#pause")?.addEventListener("change", saveSettings);
$("#testVoice").addEventListener("click", () => speak("Hi! I'm your English speaking partner. Ready to practise?"));
$("#scenarios").addEventListener("click", (e) => {
  const b = e.target.closest("[data-scenario]");
  if (b) startLesson(b.dataset.scenario);
});
$("#startCustom").addEventListener("click", () => {
  const topic = $("#customTopic").value.trim();
  if (!topic) { toast("Увядзіце тэму"); $("#customTopic").focus(); return; }
  startLesson("custom", topic);
});

// ---------- LESSON ----------
async function startLesson(scenario, topic = "") {
  saveSettings();
  const s = scenarioById(scenario);
  lesson = { scenario, topic, title: s ? `${s.em} ${s.title}` : `💬 ${topic}`, history: [], startedAt: Date.now(), busy: false, ended: false };
  $("#lessonTitle").textContent = lesson.title;
  $("#lessonMeta").textContent = `Узровень ${settings.level}`;
  $("#chat").innerHTML = "";
  $("#textInput").value = "";
  $("#micBtn").disabled = !SR;
  $("#micHint").textContent = SR
    ? `${settings.handsFree ? "Мікрафон уключаецца сам пасля адказу тутара." : "Націсніце 🎤 і гаварыце."} Адпраўка — пасля паўзы ${settings.pauseSec} с або націскам 🎤. Забылі слова — скажыце «prompt».`
    : "Ваш браўзер не распазнае маўленне — пішыце тэкстам або адкрыйце ў Chrome/Edge.";
  go("lesson");
  clearInterval(timerId);
  timerId = setInterval(() => {
    const sec = Math.floor((Date.now() - lesson.startedAt) / 1000);
    $("#timer").textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  }, 1000);
  await requestTurn();
}

function stopLesson() {
  clearInterval(timerId);
  stopRecognition();
  speechSynthesis.cancel();
  if (lesson) lesson.ended = true;
}

function payload(l = lesson) {
  return {
    scenario: l.scenario, topic: l.topic, level: settings.level, explainLang: settings.explainLang,
    history: l.history.map((m) => ({ role: m.role, text: m.text })),
  };
}

async function requestTurn() {
  const current = lesson;
  const turnId = current.turnId = (current.turnId || 0) + 1;
  current.busy = true;
  setBusy(true);
  const typing = addTyping();
  try {
    const data = await api("/api/turn", payload(current));
    typing.remove();
    if (lesson !== current || current.ended) return; // lesson was closed while waiting
    const lastUser = [...current.history].reverse().find((m) => m.role === "user");
    if (lastUser && data.feedback && !lastUser.feedback) {
      lastUser.feedback = data.feedback;
      renderFeedback(lastUser);
      collectMistakes(lastUser);
    }
    current.history.push({ role: "assistant", text: data.reply });
    addTutorMessage(data.reply);
    afterTutorReply(current, turnId, data.feedback?.quick_fix, data.reply);
  } catch (err) {
    typing.remove();
    // Roll back the unanswered learner message so the user can resend it.
    const last = current.history[current.history.length - 1];
    if (last && last.role === "user") {
      current.history.pop();
      last.el?.remove();
      $("#textInput").value = last.text;
    }
    toast("Памылка: " + err.message, 6000);
  } finally {
    current.busy = false;
    setBusy(false);
  }
}

// Read the short correction (if any) and the reply aloud, then start listening again (hands-free).
async function afterTutorReply(l, turnId, quickFix, reply) {
  const quick = (quickFix || "").trim();
  const stale = () => lesson !== l || l.ended || l.turnId !== turnId; // a newer turn took over
  if (settings.autoSpeak) {
    if (quick) await speak(quick + ".", { rate: Math.min(settings.rate, 0.9) });
    if (stale() || recording) return;
    await speak(reply);
  }
  await new Promise((r) => setTimeout(r, 150)); // let l.busy settle and the speaker go quiet
  if (!settings.handsFree || !SR) return;
  const why = stale() ? "stale turn" : l.busy ? "busy" : recording ? "already recording" : document.hidden ? "page hidden"
    : $("#view-lesson").classList.contains("hidden") ? "not in lesson" : "";
  if (why) { console.info("hands-free skipped:", why); return; }
  startChatListening(true);
}

function setBusy(b) {
  $("#sendBtn").disabled = b;
  $("#micBtn").disabled = b || !SR;
}

function sendUser(text) {
  text = text.trim();
  if (!text || !lesson || lesson.busy || lesson.ended) return;
  $("#hintBox")?.classList.add("hidden");
  const msg = { role: "user", text };
  lesson.history.push(msg);
  addUserMessage(msg);
  $("#textInput").value = "";
  requestTurn();
}

function addTyping() {
  const el = document.createElement("div");
  el.className = "msg tutor";
  el.innerHTML = `<div class="bubble typing">думаю…</div>`;
  $("#chat").appendChild(el);
  scrollDown();
  return el;
}
function addTutorMessage(text) {
  const el = document.createElement("div");
  el.className = "msg tutor";
  const hidden = !settings.showTutorText;
  el.innerHTML = `<div class="bubble ${hidden ? "hidden-text" : ""}">${hidden ? "🔊 (тэкст схаваны — слухайце)" : esc(text)}</div>
    <div class="msg-tools"><button data-a="play">🔊 Паўтарыць</button><button data-a="slow">🐢 Павольна</button>${hidden ? `<button data-a="show">👁 Паказаць тэкст</button>` : ""}</div>`;
  el.querySelector('[data-a="play"]').onclick = () => speak(text);
  el.querySelector('[data-a="slow"]').onclick = () => speak(text, { rate: 0.7 });
  const show = el.querySelector('[data-a="show"]');
  if (show) show.onclick = () => { const b = el.querySelector(".bubble"); b.textContent = text; b.classList.remove("hidden-text"); show.remove(); };
  $("#chat").appendChild(el);
  scrollDown();
}
function addUserMessage(msg) {
  const el = document.createElement("div");
  el.className = "msg user";
  el.innerHTML = `<div class="bubble">${esc(msg.text)}</div><div class="fb-slot"></div>`;
  msg.el = el;
  $("#chat").appendChild(el);
  scrollDown();
}
function scrollDown() { window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); }

// word-level diff (LCS) -> HTML with <del>/<ins>
function diffWords(a, b) {
  const A = a.split(/\s+/).filter(Boolean), B = b.split(/\s+/).filter(Boolean);
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = norm(A[i]) === norm(B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (norm(A[i]) === norm(B[j])) { out.push(esc(B[j])); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(`<del>${esc(A[i++])}</del>`);
    else out.push(`<ins>${esc(B[j++])}</ins>`);
  }
  while (i < n) out.push(`<del>${esc(A[i++])}</del>`);
  while (j < m) out.push(`<ins>${esc(B[j++])}</ins>`);
  return out.join(" ");
}

const ISSUE_LABEL = { grammar: "граматыка", vocabulary: "лексіка", word_choice: "выбар слова", phrasing: "фармулёўка", pronunciation_hint: "вымаўленне" };

function renderFeedback(msg) {
  const f = msg.feedback;
  const slot = msg.el?.querySelector(".fb-slot");
  if (!slot || !f) return;
  const quick = (f.quick_fix || "").trim();
  if (quick) {
    const q = document.createElement("div");
    q.className = "quickfix";
    q.textContent = "✏️ " + quick;
    slot.appendChild(q);
  }
  const box = document.createElement("div");
  const natural = f.natural_version && f.natural_version.trim();
  const sameAsSaid = natural && natural.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "") === msg.text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "");
  if (!f.has_issues) {
    box.className = "fb ok";
    box.innerHTML = `✅ ${esc(f.praise || "Добра сказана!")}` +
      (natural && !sameAsSaid ? `<div class="label">Яшчэ натуральней</div><div>${esc(natural)}</div>` : "");
  } else {
    box.className = "fb issues";
    box.innerHTML = `<div class="label">Выпраўлена</div><div>${diffWords(msg.text, f.corrected || msg.text)}</div>` +
      (f.issues?.length ? `<ul>${f.issues.map((i) => `<li><b>${esc(ISSUE_LABEL[i.type] || i.type)}:</b> <del>${esc(i.original)}</del> → <ins>${esc(i.correction)}</ins> — ${esc(i.explanation)}</li>`).join("")}</ul>` : "") +
      (natural ? `<div class="label">Як сказаў бы носьбіт</div><div>${esc(natural)}</div>` : "") +
      (f.praise ? `<div class="label">Што добра</div><div>${esc(f.praise)}</div>` : "");
  }
  const target = natural || f.corrected;
  if (target && (f.has_issues || !sameAsSaid)) {
    const tools = document.createElement("div");
    tools.className = "tools";
    tools.innerHTML = `<button data-a="listen">🔊 Паслухаць</button><button data-a="repeat">🎙 Паўтарыць услых</button><button data-a="save">⭐ У сшытак</button>`;
    const result = document.createElement("div");
    result.className = "repeat-result";
    tools.querySelector('[data-a="listen"]').onclick = () => speak(target);
    tools.querySelector('[data-a="repeat"]').onclick = () => repeatAfter(target, result);
    tools.querySelector('[data-a="save"]').onclick = (e) => {
      addWord({ phrase: target, meaning: "", example: "" });
      e.target.textContent = "✓ Захавана";
      e.target.disabled = true;
    };
    box.appendChild(tools);
    box.appendChild(result);
  }
  if (f.has_issues) {
    // Details stay folded: only gross errors are shown (and spoken) right away as a short fix.
    const more = document.createElement("details");
    more.className = "fb-more";
    more.innerHTML = `<summary>${quick ? "Падрабязней" : "ℹ️ Дробныя заўвагі"}</summary>`;
    more.appendChild(box);
    slot.appendChild(more);
  } else slot.appendChild(box);
}

// "Repeat after me": compare what the recogniser heard with the target sentence word by word.
function repeatAfter(target, resultEl) {
  if (!SR) { toast("Распазнаванне маўлення недаступнае ў гэтым браўзеры."); return; }
  if (!target || recording || lesson?.busy) return;
  resultEl.innerHTML = `<span class="muted">🎙 Слухаю… скажыце фразу</span>`;
  listenOnce((heard) => {
      if (!heard) { resultEl.innerHTML = `<span class="muted">Нічога не пачута — паспрабуйце яшчэ.</span>`; return; }
      const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
      const heardSet = heard.split(/\s+/).map(norm);
      const words = target.split(/\s+/).filter(Boolean);
      if (!words.length) { resultEl.textContent = ""; return; }
      let ok = 0;
      const html = words.map((w) => {
        const hit = heardSet.includes(norm(w));
        if (hit) ok++;
        return `<span class="${hit ? "w-ok" : "w-miss"}">${esc(w)}</span>`;
      }).join(" ");
      const pct = Math.round((ok / words.length) * 100);
      resultEl.innerHTML = `<div>${html}</div><div class="muted">Пачута: «${esc(heard)}» · супадзенне ${pct}%${pct < 100 ? " — падкрэсленыя словы варта прамовіць выразней" : " 🎉"}</div>`;
  });
}

$("#micBtn").addEventListener("click", (e) => {
  e.currentTarget.blur(); // otherwise Space would also "click" the focused button and toggle twice
  toggleChatMic();
});
function sendTyped() {
  if (chat) finishChat(chat, false); // typed text replaces the dictation in progress
  speechSynthesis.cancel();
  sendUser($("#textInput").value);
}
$("#sendBtn").addEventListener("click", sendTyped);
$("#textInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendTyped(); });
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || $("#view-lesson").classList.contains("hidden")) return;
  if (document.activeElement === $("#textInput")) return;
  e.preventDefault();
  if (e.repeat) return;
  toggleChatMic();
});

$("#endLesson").addEventListener("click", async () => {
  if (!lesson) return;
  const learner = lesson.history.filter((m) => m.role === "user");
  if (!learner.length) { stopLesson(); lesson = null; go("home"); return; }
  if (lesson.busy) { toast("Пачакайце адказу тутара…"); return; }
  const finished = lesson;
  stopLesson();
  const durationSec = Math.round((Date.now() - finished.startedAt) / 1000);
  const wordsSpoken = learner.reduce((a, m) => a + m.text.split(/\s+/).filter(Boolean).length, 0);
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  $("#view-summary").classList.remove("hidden");
  $("#summaryBody").innerHTML = `<div class="card"><p class="typing">Рыхтую разбор урока…</p></div>`;
  let summary = null;
  try {
    summary = await api("/api/summary", payload(finished));
  } catch (err) {
    $("#summaryBody").innerHTML = `<div class="card"><p>Не атрымалася зрабіць разбор: ${esc(err.message)}</p></div>`;
  }
  const session = {
    id: Date.now(), date: new Date().toISOString(), title: finished.title, level: settings.level,
    durationSec, wordsSpoken, turns: learner.length, summary,
    transcript: finished.history.map((m) => ({ role: m.role, text: m.text, feedback: m.feedback || null })),
  };
  const sessions = store.get("sessions", []);
  sessions.unshift(session);
  store.set("sessions", sessions.slice(0, 200));
  if (summary) {
    (summary.new_words || []).forEach(addWord);
    renderSummary(session);
  }
  if (lesson === finished) lesson = null;
});

// ---------- SUMMARY ----------
function renderSummary(session) {
  const s = session.summary;
  const list = (arr) => (arr?.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted">—</p>`);
  $("#summaryBody").innerHTML = `
    <h2>Разбор урока: ${esc(session.title)}</h2>
    <p class="muted">${Math.max(1, Math.round(session.durationSec / 60))} хв · ${session.turns} рэплік · ${session.wordsSpoken} слоў</p>
    <div class="card">${esc(s.overview)}</div>
    <div class="scores">
      <div class="score"><b>${esc(s.scores?.grammar)}</b>граматыка</div>
      <div class="score"><b>${esc(s.scores?.vocabulary)}</b>лексіка</div>
      <div class="score"><b>${esc(s.scores?.fluency)}</b>плыннасць</div>
    </div>
    <div class="summary-section"><h2>👍 Што атрымалася</h2>${list(s.strengths)}</div>
    <div class="summary-section"><h2>🎯 Над чым працаваць</h2>${list(s.focus_areas)}</div>
    <div class="summary-section"><h2>🔁 Паўтаральныя памылкі</h2>${
      s.recurring_mistakes?.length
        ? s.recurring_mistakes.map((m) => `<div class="item"><div><del>${esc(m.wrong)}</del> → <ins>${esc(m.right)}</ins><div class="ex">${esc(m.rule)}</div></div></div>`).join("")
        : `<p class="muted">Сістэмных памылак не знойдзена 🎉</p>`}</div>
    <div class="summary-section"><h2>📚 Новыя словы (дададзены ў сшытак)</h2>${
      (s.new_words || []).map((w) => `<div class="item"><div><b>${esc(w.phrase)}</b> — ${esc(w.meaning)}<div class="ex">${esc(w.example)}</div></div><div class="acts"><button data-say="${esc(w.phrase)}">🔊</button></div></div>`).join("")}</div>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-say]");
  if (b) speak(b.dataset.say);
});

// ---------- NOTEBOOK ----------
function addWord(w) {
  if (!w?.phrase) return;
  const words = store.get("words", []);
  if (words.some((x) => x.phrase.toLowerCase() === w.phrase.toLowerCase())) return;
  words.unshift({ phrase: w.phrase, meaning: w.meaning || "", example: w.example || "", added: Date.now(), known: 0 });
  store.set("words", words);
}
function collectMistakes(msg) {
  const issues = msg.feedback?.issues || [];
  if (!issues.length) return;
  const mistakes = store.get("mistakes", []);
  for (const i of issues) {
    if (mistakes.some((m) => m.original.toLowerCase() === i.original.toLowerCase() && m.correction.toLowerCase() === i.correction.toLowerCase())) continue;
    mistakes.unshift({ ...i, said: msg.text, added: Date.now() });
  }
  store.set("mistakes", mistakes.slice(0, 500));
}

let drillState = null;
function renderNotebook(tab) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  const body = $("#notebookBody");
  if (tab === "words") {
    const words = store.get("words", []);
    body.innerHTML = words.length
      ? words.map((w, i) => `<div class="item"><div><b>${esc(w.phrase)}</b>${w.meaning ? ` — ${esc(w.meaning)}` : ""}${w.example ? `<div class="ex">${esc(w.example)}</div>` : ""}</div>
          <div class="acts"><button data-say="${esc(w.phrase)}">🔊</button><button data-del-word="${i}" title="Выдаліць">✕</button></div></div>`).join("")
      : `<div class="empty">Тут з'явяцца словы і фразы з разбораў урокаў.</div>`;
  } else if (tab === "mistakes") {
    const ms = store.get("mistakes", []);
    body.innerHTML = ms.length
      ? ms.map((m, i) => `<div class="item"><div><del>${esc(m.original)}</del> → <ins>${esc(m.correction)}</ins><div class="ex">${esc(m.explanation)}</div><div class="muted">«${esc(m.said)}»</div></div>
          <div class="acts"><button data-say="${esc(m.correction)}">🔊</button><button data-del-mistake="${i}" title="Засвоена">✓</button></div></div>`).join("")
      : `<div class="empty">Памылак пакуль няма — або вы яшчэ не гаварылі 🙂</div>`;
  } else {
    renderDrill();
  }
}
function renderDrill() {
  const ms = store.get("mistakes", []);
  const words = store.get("words", []).filter((w) => w.meaning);
  const pool = [
    ...ms.map((m) => ({ q: m.original, hint: "Як правільна?", a: m.correction, note: m.explanation })),
    ...words.map((w) => ({ q: w.meaning, hint: "Як гэта па-англійску?", a: w.phrase, note: w.example })),
  ];
  const body = $("#notebookBody");
  if (!pool.length) { body.innerHTML = `<div class="empty">Правядзіце хоць адзін урок — і тут з'явяцца карткі для паўтарэння.</div>`; return; }
  drillState = pool[Math.floor(Math.random() * pool.length)];
  body.innerHTML = `<div class="card drill"><div class="muted">${esc(drillState.hint)}</div><div class="q">${esc(drillState.q)}</div>
    <div class="a hidden" id="drillA"><ins>${esc(drillState.a)}</ins><div class="ex">${esc(drillState.note)}</div></div>
    <div class="row" style="justify-content:center"><button class="secondary" id="drillShow">Паказаць адказ</button><button class="secondary" id="drillSay">🎙 Сказаць</button><button class="primary" id="drillNext">Наступная</button></div>
    <div class="repeat-result" id="drillRes"></div></div>`;
  $("#drillShow").onclick = () => { $("#drillA").classList.remove("hidden"); speak(drillState.a); };
  $("#drillNext").onclick = renderDrill;
  $("#drillSay").onclick = () => repeatAfter(drillState.a, $("#drillRes"));
}
document.addEventListener("click", (e) => {
  const t = e.target.closest(".tab");
  if (t) return renderNotebook(t.dataset.tab);
  const dw = e.target.closest("[data-del-word]");
  if (dw) { const w = store.get("words", []); w.splice(+dw.dataset.delWord, 1); store.set("words", w); return renderNotebook("words"); }
  const dm = e.target.closest("[data-del-mistake]");
  if (dm) { const m = store.get("mistakes", []); m.splice(+dm.dataset.delMistake, 1); store.set("mistakes", m); return renderNotebook("mistakes"); }
});

// ---------- HISTORY ----------
function renderHistory() {
  const sessions = store.get("sessions", []);
  $("#historyBody").innerHTML = sessions.length
    ? sessions.map((s) => `<div class="item"><div><b>${esc(s.title)}</b> <span class="muted">· ${new Date(s.date).toLocaleString()} · ${Math.max(1, Math.round(s.durationSec / 60))} хв · ${esc(s.level)}</span>
        ${s.summary ? `<div class="ex">${esc(s.summary.overview)}</div>` : ""}</div>
        <div class="acts">${s.summary ? `<button data-open-session="${s.id}">Адкрыць</button>` : ""}</div></div>`).join("")
    : `<div class="empty">Яшчэ няма скончаных урокаў.</div>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-open-session]");
  if (!b) return;
  const s = store.get("sessions", []).find((x) => String(x.id) === b.dataset.openSession);
  if (!s) return;
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  $("#view-summary").classList.remove("hidden");
  renderSummary(s);
});

// ---------- boot ----------
function updateBadge(serverStatus) {
  const b = $("#modeBadge");
  b.classList.remove("live");
  if (backend === "server") {
    if (serverStatus?.mock) { b.textContent = "ДЭМА: няма API-ключа"; b.title = "Дадайце ANTHROPIC_API_KEY у файл .env і перазапусціце сервер"; }
    else { b.textContent = "● " + (serverStatus?.model || "сервер"); b.classList.add("live"); }
  } else if (!settings.apiKey) {
    b.textContent = "ДЭМА: устаўце ключ"; b.title = "Устаўце API-ключ у наладах";
  } else { b.textContent = "● " + settings.model.replace("claude-", ""); b.classList.add("live"); b.title = ""; }
}

// Render the form from saved settings right away, so an early change can't overwrite them with HTML defaults.
go("home");
(async () => {
  let status = null;
  try {
    const res = await fetch("api/status", { cache: "no-store" });
    if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) status = await res.json();
  } catch { /* no server: static hosting */ }
  backend = status ? "server" : "direct";
  booted = true;
  if (backend === "direct") configureDirect();
  updateBadge(status);
  go("home");
  if (backend === "direct" && !settings.apiKey) toast("Каб размаўляць з сапраўдным тутарам, устаўце API-ключ у наладах. Пакуль працуе дэма.", 6000);
})();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !lesson) location.reload();
  });
}
